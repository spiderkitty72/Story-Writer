import { and, count, desc, eq, gt, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { entities, sceneRevisions, scenes, users, type Scene } from '../db/schema.js';
import { deleteLinksFor } from '../lib/planning.js';
import { requireChapter, requireRevision, requireScene, touchBook } from '../lib/access.js';
import { badRequest, HttpError } from '../lib/http.js';
import { countWords } from '../lib/words.js';
import { requireAuth } from '../plugins/auth.js';
import { statusSchema } from './books.js';

const id = z.string().uuid();
const params = z.object({ id });
const MAX_SCENE_CHARS = 2_000_000;
/** Take an automatic snapshot of the previous text at most this often while someone types. */
const AUTO_SNAPSHOT_MS = 10 * 60_000;

export function sceneView(s: Scene, updatedByName?: string | null) {
  return {
    id: s.id,
    bookId: s.bookId,
    chapterId: s.chapterId,
    title: s.title,
    contentMd: s.contentMd,
    synopsis: s.synopsis,
    status: s.status,
    wordCount: s.wordCount,
    version: s.version,
    povEntityId: s.povEntityId,
    fields: s.fields as Record<string, Record<string, string>>,
    updatedAt: s.updatedAt.toISOString(),
    updatedByName: updatedByName ?? null,
  };
}

export async function sceneRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const auth = { preHandler: requireAuth() };

  app.post('/api/chapters/:id/scenes', auth, async (req) => {
    const { chapter, user } = await requireChapter(db, req, params.parse(req.params).id, 'editor');
    const input = z.object({ title: z.string().trim().min(1).max(200).optional(), afterId: id.optional() }).parse(req.body ?? {});
    const scene = await db.transaction(async (tx) => {
      let position: number;
      if (input.afterId) {
        const [after] = await tx.select().from(scenes).where(and(eq(scenes.id, input.afterId), eq(scenes.chapterId, chapter.id)));
        position = after ? after.position + 1 : 0;
        if (after)
          await tx
            .update(scenes)
            .set({ position: sql`${scenes.position} + 1` })
            .where(and(eq(scenes.chapterId, chapter.id), gt(scenes.position, after.position)));
      } else {
        const [m] = await tx.select({ max: sql<number>`coalesce(max(${scenes.position}), -1)` }).from(scenes).where(eq(scenes.chapterId, chapter.id));
        position = Number(m?.max ?? -1) + 1;
      }
      const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(scenes).where(eq(scenes.chapterId, chapter.id));
      const [s] = await tx
        .insert(scenes)
        .values({ bookId: chapter.bookId, chapterId: chapter.id, title: input.title ?? `Scene ${n + 1}`, position, updatedBy: user.id })
        .returning();
      return s!;
    });
    await touchBook(db, chapter.bookId);
    return { scene: sceneView(scene) };
  });

  app.get('/api/scenes/:id', auth, async (req) => {
    const { scene } = await requireScene(db, req, params.parse(req.params).id);
    return { scene: sceneView(scene, await nameOf(ctx, scene.updatedBy)) };
  });

  /**
   * Save a scene. Content saves must send `baseVersion` (the version the editor started from).
   * If someone else saved in between, the server answers 409 with the current text so the
   * client can let the writer choose; `force: true` keeps theirs as a revision and saves ours.
   */
  app.patch('/api/scenes/:id', { ...auth, bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    const { scene, user } = await requireScene(db, req, params.parse(req.params).id, 'editor');
    const input = z
      .object({
        title: z.string().trim().min(1).max(200),
        synopsis: z.string().max(5000),
        status: statusSchema,
        povEntityId: id.nullable(),
        /** Per-method scene fields, e.g. { "scene-sequel": { goal, conflict, ... } }; merged per method. */
        fields: z.record(z.string().max(60), z.record(z.string().max(60), z.string().max(20_000))),
        contentMd: z.string().max(MAX_SCENE_CHARS),
        baseVersion: z.number().int().positive(),
        force: z.boolean(),
      })
      .partial()
      .parse(req.body);
    if (input.povEntityId) {
      const [e] = await db.select({ id: entities.id }).from(entities).where(and(eq(entities.id, input.povEntityId), eq(entities.bookId, scene.bookId)));
      if (!e) throw badRequest('That point-of-view character is not in this book.', 'bad_pov');
    }
    if (input.fields) input.fields = { ...(scene.fields as Record<string, Record<string, string>>), ...input.fields };

    if (input.contentMd === undefined) {
      const { contentMd: _c, baseVersion: _b, force: _f, ...meta } = input;
      const [s] = await db.update(scenes).set({ ...meta, updatedAt: new Date() }).where(eq(scenes.id, scene.id)).returning();
      await touchBook(db, scene.bookId);
      return { scene: sceneView(s!, user.displayName) };
    }

    if (input.baseVersion === undefined) throw badRequest('baseVersion is required when saving text.', 'base_version');
    const result = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(scenes).where(eq(scenes.id, scene.id)).for('update');
      if (!current) throw new HttpError(404, 'Scene not found.', 'not_found');
      if (current.version !== input.baseVersion && !input.force) {
        return { conflict: current };
      }
      if (current.contentMd !== input.contentMd) {
        const [last] = await tx
          .select({ createdAt: sceneRevisions.createdAt })
          .from(sceneRevisions)
          .where(eq(sceneRevisions.sceneId, scene.id))
          .orderBy(desc(sceneRevisions.createdAt))
          .limit(1);
        const conflictOverwrite = current.version !== input.baseVersion;
        const stale = !last || Date.now() - last.createdAt.getTime() > AUTO_SNAPSHOT_MS;
        if ((conflictOverwrite || stale) && current.contentMd.trim() !== '') {
          await tx.insert(sceneRevisions).values({
            sceneId: scene.id,
            contentMd: current.contentMd,
            wordCount: current.wordCount,
            reason: conflictOverwrite ? 'conflict' : 'auto',
            sceneVersion: current.version,
            createdBy: current.updatedBy,
          });
        }
      }
      const { baseVersion: _b, force: _f, ...fields } = input;
      const [s] = await tx
        .update(scenes)
        .set({
          ...fields,
          wordCount: countWords(input.contentMd!),
          version: current.version + 1,
          updatedAt: new Date(),
          updatedBy: user.id,
        })
        .where(eq(scenes.id, scene.id))
        .returning();
      return { saved: s! };
    });

    if ('conflict' in result && result.conflict) {
      return reply.code(409).send({
        error: 'This scene was changed somewhere else since you opened it.',
        code: 'conflict',
        scene: sceneView(result.conflict, await nameOf(ctx, result.conflict.updatedBy)),
      });
    }
    await touchBook(db, scene.bookId);
    return { scene: sceneView(result.saved!, user.displayName) };
  });

  app.delete('/api/scenes/:id', auth, async (req) => {
    const { scene } = await requireScene(db, req, params.parse(req.params).id, 'editor');
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(scenes).where(eq(scenes.chapterId, scene.chapterId));
    if (n <= 1) throw badRequest('A chapter needs at least one scene. Delete the chapter instead.', 'last_scene');
    await deleteLinksFor(db, [scene.id]);
    await db.delete(scenes).where(eq(scenes.id, scene.id));
    await touchBook(db, scene.bookId);
    return { ok: true };
  });

  // ---- Revisions ----
  app.get('/api/scenes/:id/revisions', auth, async (req) => {
    const { scene } = await requireScene(db, req, params.parse(req.params).id);
    const rows = await db
      .select({
        id: sceneRevisions.id,
        reason: sceneRevisions.reason,
        wordCount: sceneRevisions.wordCount,
        createdAt: sceneRevisions.createdAt,
        createdByName: users.displayName,
      })
      .from(sceneRevisions)
      .leftJoin(users, eq(users.id, sceneRevisions.createdBy))
      .where(eq(sceneRevisions.sceneId, scene.id))
      .orderBy(desc(sceneRevisions.createdAt))
      .limit(200);
    return { revisions: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) };
  });

  /** Snapshot now: the current text, or text the client supplies (e.g. its copy after a conflict). */
  app.post('/api/scenes/:id/revisions', { ...auth, bodyLimit: 8 * 1024 * 1024 }, async (req) => {
    const { scene, user } = await requireScene(db, req, params.parse(req.params).id, 'editor');
    const input = z
      .object({ contentMd: z.string().max(MAX_SCENE_CHARS).optional(), reason: z.enum(['manual', 'conflict']).default('manual') })
      .parse(req.body ?? {});
    const text = input.contentMd ?? scene.contentMd;
    const [r] = await db
      .insert(sceneRevisions)
      .values({ sceneId: scene.id, contentMd: text, wordCount: countWords(text), reason: input.reason, sceneVersion: scene.version, createdBy: user.id })
      .returning({ id: sceneRevisions.id });
    return { id: r!.id };
  });

  app.get('/api/revisions/:id', auth, async (req) => {
    const { revision } = await requireRevision(db, req, params.parse(req.params).id);
    return { revision: { id: revision.id, contentMd: revision.contentMd, wordCount: revision.wordCount, reason: revision.reason, createdAt: revision.createdAt.toISOString() } };
  });

  app.post('/api/revisions/:id/restore', auth, async (req) => {
    const { revision, scene, user } = await requireRevision(db, req, params.parse(req.params).id, 'editor');
    const saved = await db.transaction(async (tx) => {
      await tx.insert(sceneRevisions).values({
        sceneId: scene.id,
        contentMd: scene.contentMd,
        wordCount: scene.wordCount,
        reason: 'before_restore',
        sceneVersion: scene.version,
        createdBy: user.id,
      });
      const [s] = await tx
        .update(scenes)
        .set({ contentMd: revision.contentMd, wordCount: revision.wordCount, version: sql`${scenes.version} + 1`, updatedAt: new Date(), updatedBy: user.id })
        .where(eq(scenes.id, scene.id))
        .returning();
      return s!;
    });
    await touchBook(db, scene.bookId);
    return { scene: sceneView(saved, user.displayName) };
  });
}

async function nameOf(ctx: AppContext, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const [u] = await ctx.db.select({ n: users.displayName }).from(users).where(eq(users.id, userId));
  return u?.n ?? null;
}
