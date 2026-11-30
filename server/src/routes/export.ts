import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { assets, beats, books, chapters, entities, entityTypes, knowledgeNodes, links, notes, plans, plotlines, sceneRevisions, scenes, timelineEvents } from '../db/schema.js';
import { ensureEntityTypes } from '../lib/planning.js';
import { checkImage } from './codex.js';
import { requireBook } from '../lib/access.js';
import { badRequest } from '../lib/http.js';
import { bookToBackup, bookToChapterZip, bookToMarkdown, readBackup, type ExportChapter, type ExportPlanning } from '../lib/bookfiles.js';
import { countWords, slugify } from '../lib/words.js';
import { authed, requireAuth } from '../plugins/auth.js';

const id = z.string().uuid();
const flag = (d: boolean) =>
  z
    .enum(['0', '1', 'true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? d : v === '1' || v === 'true'));

const MAX_IMPORT_BYTES = 50 * 1024 * 1024;

export async function exportRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const auth = { preHandler: requireAuth() };

  app.addContentTypeParser(['application/zip', 'application/x-zip-compressed', 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: MAX_IMPORT_BYTES }, (_req, body, done) =>
    done(null, body),
  );

  const load = async (bookId: string, chapterIds?: string[]): Promise<ExportChapter[]> => {
    const chs = await db.select().from(chapters).where(eq(chapters.bookId, bookId)).orderBy(asc(chapters.position));
    const scs = await db.select().from(scenes).where(eq(scenes.bookId, bookId)).orderBy(asc(scenes.position));
    return chs
      .filter((c) => !chapterIds?.length || chapterIds.includes(c.id))
      .map((c) => ({
        id: c.id,
        title: c.title,
        status: c.status,
        scenes: scs
          .filter((s) => s.chapterId === c.id)
          .map((s) => ({ id: s.id, title: s.title, contentMd: s.contentMd, synopsis: s.synopsis, status: s.status, fields: s.fields, povEntityId: s.povEntityId })),
      }));
  };

  const loadPlanning = async (bookId: string): Promise<ExportPlanning> => {
    const types = await db.select().from(entityTypes).where(eq(entityTypes.bookId, bookId)).orderBy(asc(entityTypes.position));
    const ents = await db.select().from(entities).where(eq(entities.bookId, bookId)).orderBy(asc(entities.name));
    const imgs = ents.some((e) => e.imageId) ? await db.select().from(assets).where(eq(assets.bookId, bookId)) : [];
    const ps = await db.select().from(plans).where(eq(plans.bookId, bookId)).orderBy(asc(plans.position));
    const bs = await db.select().from(beats).where(eq(beats.bookId, bookId)).orderBy(asc(beats.position));
    const pls = await db.select().from(plotlines).where(eq(plotlines.bookId, bookId)).orderBy(asc(plotlines.position));
    const evs = await db.select().from(timelineEvents).where(eq(timelineEvents.bookId, bookId)).orderBy(asc(timelineEvents.position));
    const ns = await db.select().from(notes).where(eq(notes.bookId, bookId)).orderBy(asc(notes.createdAt));
    const ls = await db.select().from(links).where(eq(links.bookId, bookId));
    const kn = await db.select().from(knowledgeNodes).where(eq(knowledgeNodes.bookId, bookId));
    return {
      knowledge: kn.map((k) => ({ kind: k.kind, ref: k.kind === 'book' ? 'book' : k.refId, summary: k.summary, facts: k.facts as Record<string, unknown>, sourceHash: k.sourceHash, edited: k.edited, model: k.model })),
      codex: {
        entityTypes: types.map((t) => ({ ref: t.id, key: t.key, name: t.name, icon: t.icon, fields: t.fields as never })),
        entities: ents.map((e) => {
          const img = imgs.find((a) => a.id === e.imageId);
          return {
            ref: e.id,
            typeRef: e.typeId,
            name: e.name,
            aliases: e.aliases,
            summary: e.summary,
            fields: e.fields as Record<string, string>,
            includeInAi: e.includeInAi,
            image: img ? { mime: img.mime, data: new Uint8Array(img.data) } : null,
          };
        }),
      },
      plans: ps.map((p) => ({
        ref: p.id,
        templateKey: p.templateKey,
        title: p.title,
        data: p.data as Record<string, unknown>,
        beats: bs.filter((b) => b.planId === p.id).map((b) => ({ ref: b.id, key: b.key, title: b.title, description: b.description, notesMd: b.notesMd, targetPct: b.targetPct })),
      })),
      timeline: pls.map((pl) => ({
        ref: pl.id,
        title: pl.title,
        color: pl.color,
        events: evs.filter((e) => e.plotlineId === pl.id).map((e) => ({ ref: e.id, title: e.title, notesMd: e.notesMd, storyDate: e.storyDate, chapterRef: e.chapterId })),
      })),
      notes: ns.map((n) => ({ ref: n.id, title: n.title, contentMd: n.contentMd, tags: n.tags })),
      links: ls.map((l) => ({ fromKind: l.fromKind, fromRef: l.fromId, toKind: l.toKind, toRef: l.toId, label: l.label })),
    };
  };

  const send = (reply: FastifyReply, body: string | Uint8Array, type: string, filename: string) =>
    reply
      .header('Content-Type', type)
      .header('Content-Disposition', `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`)
      .header('Cache-Control', 'no-store')
      .send(typeof body === 'string' ? body : Buffer.from(body));

  app.get('/api/books/:id/export', auth, async (req, reply) => {
    const { book } = await requireBook(db, req, z.object({ id }).parse(req.params).id);
    const q = z
      .object({
        format: z.enum(['single', 'chapters']).default('single'),
        chapters: z.string().optional(),
        titlePage: flag(true),
        toc: flag(false),
        sceneTitles: flag(false),
        synopses: flag(false),
        sceneBreak: z.string().max(40).default('* * *'),
      })
      .parse(req.query);
    const chapterIds = q.chapters ? z.array(id).parse(q.chapters.split(',')) : undefined;
    const chs = await load(book.id, chapterIds);
    if (!chs.length) throw badRequest('Pick at least one chapter to export.', 'no_chapters');
    const opts = { titlePage: q.titlePage, toc: q.toc, sceneTitles: q.sceneTitles, synopses: q.synopses, sceneBreak: q.sceneBreak };
    const base = slugify(book.title, 'book');
    if (q.format === 'chapters') return send(reply, bookToChapterZip(book, chs, opts), 'application/zip', `${base}-chapters.zip`);
    return send(reply, bookToMarkdown(book, chs, opts), 'text/markdown; charset=utf-8', `${base}.md`);
  });

  app.get('/api/books/:id/backup', auth, async (req, reply) => {
    const { book } = await requireBook(db, req, z.object({ id }).parse(req.params).id);
    const zip = bookToBackup(book, await load(book.id), await loadPlanning(book.id));
    const date = new Date().toISOString().slice(0, 10);
    return send(reply, zip, 'application/zip', `${slugify(book.title, 'book')}-backup-${date}.zip`);
  });

  /** Restore a backup zip as a new book owned by the importer (never overwrites an existing book). */
  app.post('/api/books/import', { ...auth, bodyLimit: MAX_IMPORT_BYTES }, async (req) => {
    const { user } = authed(req);
    if (!Buffer.isBuffer(req.body)) throw badRequest('Upload the backup .zip file.', 'no_file');
    const { manifest, text, bytes, planning } = readBackup(new Uint8Array(req.body));
    const created = await db.transaction(async (tx) => {
      /** Old ref -> new id, per kind, so links and placements reconnect. */
      const ids: Record<string, Map<string, string>> = { entity: new Map(), scene: new Map(), chapter: new Map(), beat: new Map(), note: new Map(), event: new Map(), type: new Map() };
      const povs: { sceneId: string; ref: string }[] = [];
      const [b] = await tx
        .insert(books)
        .values({
          ownerId: user.id,
          title: `${manifest.book.title} (restored)`.slice(0, 200),
          subtitle: manifest.book.subtitle ?? null,
          authorName: manifest.book.authorName ?? null,
          description: manifest.book.description ?? null,
          settings: manifest.book.settings ?? {},
        })
        .returning();
      for (const [ci, c] of manifest.chapters.entries()) {
        const [ch] = await tx.insert(chapters).values({ bookId: b!.id, title: c.title, status: c.status, position: ci }).returning();
        if (c.ref) ids.chapter!.set(c.ref, ch!.id);
        for (const [si, s] of c.scenes.entries()) {
          const md = text(s.file);
          const [sc] = await tx
            .insert(scenes)
            .values({
              bookId: b!.id,
              chapterId: ch!.id,
              title: s.title,
              synopsis: s.synopsis,
              status: s.status,
              fields: s.fields ?? {},
              position: si,
              contentMd: md,
              wordCount: countWords(md),
              updatedBy: user.id,
            })
            .returning();
          if (s.ref) ids.scene!.set(s.ref, sc!.id);
          if (s.pov) povs.push({ sceneId: sc!.id, ref: s.pov });
          if (md.trim()) {
            await tx.insert(sceneRevisions).values({ sceneId: sc!.id, contentMd: md, wordCount: sc!.wordCount, reason: 'import', sceneVersion: 1, createdBy: user.id });
          }
        }
      }
      if (planning) {
        const bookId = b!.id;
        for (const [i, t] of planning.codex.entityTypes.entries()) {
          const [row] = await tx.insert(entityTypes).values({ bookId, key: t.key ?? null, name: t.name, icon: t.icon, fields: t.fields, position: i }).returning();
          ids.type!.set(t.ref, row!.id);
        }
        for (const e of planning.codex.entities) {
          const typeId = ids.type!.get(e.typeRef);
          if (!typeId) continue;
          let imageId: string | null = null;
          const img = e.image ? bytes(e.image.file) : undefined;
          if (e.image && img) {
            const buf = Buffer.from(img);
            try {
              checkImage(e.image.mime, buf);
              const [a] = await tx.insert(assets).values({ bookId, filename: e.image.file.split('/').pop()!, mime: e.image.mime, size: buf.length, data: buf, createdBy: user.id }).returning();
              imageId = a!.id;
            } catch {
              /* skip a bad picture rather than failing the whole restore */
            }
          }
          const [row] = await tx
            .insert(entities)
            .values({ bookId, typeId, name: e.name, aliases: e.aliases, summary: e.summary, fields: e.fields, includeInAi: e.includeInAi, imageId })
            .returning();
          ids.entity!.set(e.ref, row!.id);
        }
        for (const [i, p] of planning.plans.entries()) {
          const [row] = await tx.insert(plans).values({ bookId, templateKey: p.templateKey, title: p.title, data: p.data, position: i }).returning();
          for (const [bi, bt] of p.beats.entries()) {
            const [br] = await tx
              .insert(beats)
              .values({ planId: row!.id, bookId, key: bt.key ?? null, position: bi, title: bt.title, description: bt.description, notesMd: bt.notesMd, targetPct: bt.targetPct ?? null })
              .returning();
            ids.beat!.set(bt.ref, br!.id);
          }
        }
        for (const [i, pl] of planning.timeline.entries()) {
          const [row] = await tx.insert(plotlines).values({ bookId, title: pl.title, color: pl.color, position: i }).returning();
          for (const [ei, ev] of pl.events.entries()) {
            const [er] = await tx
              .insert(timelineEvents)
              .values({ bookId, plotlineId: row!.id, chapterId: (ev.chapterRef && ids.chapter!.get(ev.chapterRef)) || null, title: ev.title, notesMd: ev.notesMd, storyDate: ev.storyDate, position: ei })
              .returning();
            ids.event!.set(ev.ref, er!.id);
          }
        }
        for (const n of planning.notes) {
          const [row] = await tx.insert(notes).values({ bookId, title: n.title, contentMd: text(n.file), tags: n.tags }).returning();
          ids.note!.set(n.ref, row!.id);
        }
        const seen = new Set<string>();
        for (const l of planning.links) {
          const from = ids[l.fromKind]?.get(l.fromRef);
          const to = ids[l.toKind]?.get(l.toRef);
          if (!from || !to || l.fromKind === 'type' || l.toKind === 'type' || seen.has(`${from}:${to}`)) continue;
          seen.add(`${from}:${to}`);
          await tx.insert(links).values({ bookId, fromKind: l.fromKind, fromId: from, toKind: l.toKind, toId: to, label: l.label });
        }
        for (const k of planning.knowledge ?? []) {
          const refId = k.kind === 'book' ? bookId : ids[k.kind]?.get(k.ref);
          if (!refId) continue;
          await tx
            .insert(knowledgeNodes)
            .values({ bookId, kind: k.kind, refId, summary: k.summary, facts: k.facts, sourceHash: k.sourceHash, edited: k.edited, model: k.model })
            .onConflictDoNothing();
        }
        for (const p of povs) {
          const e = ids.entity!.get(p.ref);
          if (e) await tx.update(scenes).set({ povEntityId: e }).where(eq(scenes.id, p.sceneId));
        }
      } else {
        await ensureEntityTypes(tx, b!.id);
      }
      return b!;
    });
    return { book: { id: created.id, title: created.title } };
  });
}
