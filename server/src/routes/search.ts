import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { beats, chapters, entities, entityTypes, notes, plans, sceneRevisions, scenes, timelineEvents } from '../db/schema.js';
import { requireBook, touchBook } from '../lib/access.js';
import { badRequest } from '../lib/http.js';
import { buildPattern, findMatches, replaceAll, type Match } from '../lib/search.js';
import { countWords } from '../lib/words.js';
import { requireAuth } from '../plugins/auth.js';

const id = z.string().uuid();
const searchBody = z.object({
  query: z.string().min(1).max(500),
  caseSensitive: z.boolean().default(false),
  wholeWord: z.boolean().default(false),
  regex: z.boolean().default(false),
  /** Limit to these chapters; omit for the whole book. */
  chapterIds: z.array(id).max(1000).optional(),
  /** Also look through the codex, notes, beats and timeline cards (find only, never replaced). */
  includePlanning: z.boolean().default(false),
});
const MAX_MATCHES = 2000;

export async function searchRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const auth = { preHandler: requireAuth() };

  const loadScenes = async (bookId: string, chapterIds?: string[]) =>
    db
      .select({ scene: scenes, chapterTitle: chapters.title })
      .from(scenes)
      .innerJoin(chapters, eq(chapters.id, scenes.chapterId))
      .where(and(eq(scenes.bookId, bookId), chapterIds?.length ? inArray(scenes.chapterId, chapterIds) : undefined))
      .orderBy(asc(chapters.position), asc(scenes.position));

  app.post('/api/books/:id/search', auth, async (req) => {
    const { book } = await requireBook(db, req, z.object({ id }).parse(req.params).id);
    const input = searchBody.parse(req.body);
    const re = buildPattern(input);
    let total = 0;
    const results = [];
    for (const { scene, chapterTitle } of await loadScenes(book.id, input.chapterIds)) {
      const matches = findMatches(scene.contentMd, re, MAX_MATCHES - total);
      const titleHit = re.test(scene.title);
      re.lastIndex = 0;
      if (!matches.length && !titleHit) continue;
      total += matches.length;
      results.push({ sceneId: scene.id, sceneTitle: scene.title, chapterId: scene.chapterId, chapterTitle, version: scene.version, matches });
      if (total >= MAX_MATCHES) break;
    }
    const planning: { kind: string; id: string; title: string; sub: string; field: string; matches: Match[] }[] = [];
    if (input.includePlanning) {
      const look = (kind: string, rowId: string, title: string, sub: string, fields: [string, string][]) => {
        for (const [field, text] of fields) {
          if (total >= MAX_MATCHES || !text) continue;
          const m = findMatches(text, re, Math.min(20, MAX_MATCHES - total));
          if (!m.length) continue;
          total += m.length;
          planning.push({ kind, id: rowId, title, sub, field, matches: m });
        }
      };
      const types = new Map((await db.select().from(entityTypes).where(eq(entityTypes.bookId, book.id))).map((t) => [t.id, t]));
      for (const e of await db.select().from(entities).where(eq(entities.bookId, book.id)).orderBy(asc(entities.name))) {
        const t = types.get(e.typeId);
        const labels = new Map(((t?.fields ?? []) as { key: string; label: string }[]).map((f) => [f.key, f.label]));
        look('entity', e.id, e.name, t?.name ?? 'Codex', [
          ['Name', [e.name, ...e.aliases].join(', ')],
          ['Summary', e.summary],
          ...Object.entries(e.fields as Record<string, string>).map(([k, v]) => [labels.get(k) ?? k, v] as [string, string]),
        ]);
      }
      for (const n of await db.select().from(notes).where(eq(notes.bookId, book.id))) look('note', n.id, n.title, 'Note', [['Title', n.title], ['Text', n.contentMd]]);
      for (const b of await db
        .select({ id: beats.id, title: beats.title, notesMd: beats.notesMd, plan: plans.title })
        .from(beats)
        .innerJoin(plans, eq(plans.id, beats.planId))
        .where(eq(beats.bookId, book.id)))
        look('beat', b.id, b.title, b.plan, [['Beat', b.title], ['Notes', b.notesMd]]);
      for (const ev of await db.select().from(timelineEvents).where(eq(timelineEvents.bookId, book.id)))
        look('event', ev.id, ev.title, 'Timeline', [['Card', ev.title], ['Notes', ev.notesMd]]);
    }
    return { total, truncated: total >= MAX_MATCHES, results, planning };
  });

  /** Replace in prose across the book. Every changed scene is snapshotted under one batch id for undo. */
  app.post('/api/books/:id/replace', auth, async (req) => {
    const { book, user } = await requireBook(db, req, z.object({ id }).parse(req.params).id, 'editor');
    const input = searchBody.extend({ replacement: z.string().max(5000), sceneIds: z.array(id).max(5000).optional() }).parse(req.body);
    const re = buildPattern(input);
    const batchId = randomUUID();
    let replacements = 0;
    const changed: string[] = [];
    await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(scenes)
        .where(
          and(
            eq(scenes.bookId, book.id),
            input.chapterIds?.length ? inArray(scenes.chapterId, input.chapterIds) : undefined,
            input.sceneIds?.length ? inArray(scenes.id, input.sceneIds) : undefined,
          ),
        )
        .for('update');
      for (const s of rows) {
        const r = replaceAll(s.contentMd, re, input.replacement, input.regex);
        if (!r.count || r.text === s.contentMd) continue;
        await tx.insert(sceneRevisions).values({
          sceneId: s.id,
          contentMd: s.contentMd,
          wordCount: s.wordCount,
          reason: 'before_replace',
          batchId,
          sceneVersion: s.version,
          createdBy: user.id,
        });
        await tx
          .update(scenes)
          .set({ contentMd: r.text, wordCount: countWords(r.text), version: s.version + 1, updatedAt: new Date(), updatedBy: user.id })
          .where(eq(scenes.id, s.id));
        replacements += r.count;
        changed.push(s.id);
      }
    });
    if (changed.length) await touchBook(db, book.id);
    return { batchId: changed.length ? batchId : null, replacements, scenesChanged: changed.length, sceneIds: changed };
  });

  /** Undo a replace. Scenes edited since are left alone and reported. */
  app.post('/api/books/:id/replace/undo', auth, async (req) => {
    const { book, user } = await requireBook(db, req, z.object({ id }).parse(req.params).id, 'editor');
    const { batchId } = z.object({ batchId: id }).parse(req.body);
    const restored: string[] = [];
    const skipped: string[] = [];
    await db.transaction(async (tx) => {
      const revs = await tx
        .select({ rev: sceneRevisions, scene: scenes })
        .from(sceneRevisions)
        .innerJoin(scenes, eq(scenes.id, sceneRevisions.sceneId))
        .where(and(eq(sceneRevisions.batchId, batchId), eq(scenes.bookId, book.id)));
      if (!revs.length) throw badRequest('Nothing to undo for that replace.', 'nothing');
      for (const { rev, scene } of revs) {
        if (scene.version !== (rev.sceneVersion ?? -1) + 1) {
          skipped.push(scene.id);
          continue;
        }
        await tx
          .update(scenes)
          .set({ contentMd: rev.contentMd, wordCount: rev.wordCount, version: scene.version + 1, updatedAt: new Date(), updatedBy: user.id })
          .where(eq(scenes.id, scene.id));
        restored.push(scene.id);
      }
      // A batch can only be undone once.
      await tx.update(sceneRevisions).set({ batchId: null }).where(eq(sceneRevisions.batchId, batchId));
    });
    await touchBook(db, book.id);
    return { restored: restored.length, skipped: skipped.length, sceneIds: restored };
  });
}
