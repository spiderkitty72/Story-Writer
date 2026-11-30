import { and, asc, count, eq, ilike, or } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { assets, chapters, entities, entityTypes, links, notes, scenes, type Entity } from '../db/schema.js';
import { requireBook, touchBook, type BookRole } from '../lib/access.js';
import { badRequest, notFound } from '../lib/http.js';
import { assertInBook, deleteLinksFor, ensureEntityTypes, LINK_KINDS, linksFor, norm, WIKILINK_RE, wikilinkTargets } from '../lib/planning.js';
import { ENTITY_TYPES, PLAN_TEMPLATES } from '../lib/templates.js';
import { requireAuth } from '../plugins/auth.js';

const id = z.string().uuid();
const params = z.object({ id });
const name = z.string().trim().min(1, 'Name is required.').max(200);

export const fieldDefSchema = z.object({
  key: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[a-z0-9_-]+$/i, 'Field keys use letters, numbers, - and _.'),
  label: z.string().trim().min(1).max(200),
  kind: z.enum(['text', 'longtext', 'number', 'select']),
  group: z.string().trim().max(60).optional(),
  options: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  help: z.string().trim().max(300).optional(),
});
const fieldDefs = z
  .array(fieldDefSchema)
  .max(100)
  .refine((f) => new Set(f.map((x) => x.key)).size === f.length, 'Each field needs a different key.');
export const fieldValues = z.record(z.string().max(60), z.string().max(20_000)).refine((v) => Object.keys(v).length <= 200, 'Too many fields.');
const aliases = z.array(z.string().trim().min(1).max(200)).max(30);

const IMAGE_TYPES: Record<string, (b: Buffer) => boolean> = {
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/gif': (b) => b.subarray(0, 4).toString('latin1') === 'GIF8',
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const imageExt: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
export function checkImage(mime: string, data: Buffer) {
  const check = IMAGE_TYPES[mime];
  if (!check) throw badRequest('Images must be PNG, JPEG, GIF or WebP.', 'bad_image');
  if (data.length > MAX_IMAGE_BYTES) throw badRequest('Images can be up to 5 MB.', 'too_big');
  if (!check(data)) throw badRequest('That file does not look like the image type it claims to be.', 'bad_image');
}

export function entityView(e: Entity) {
  return {
    id: e.id,
    typeId: e.typeId,
    name: e.name,
    aliases: e.aliases,
    summary: e.summary,
    fields: e.fields as Record<string, string>,
    includeInAi: e.includeInAi,
    imageId: e.imageId,
    updatedAt: e.updatedAt.toISOString(),
  };
}

export async function codexRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const auth = { preHandler: requireAuth() };

  const loadType = async (req: FastifyRequest, typeId: string, min: BookRole = 'viewer') => {
    const [t] = await db.select().from(entityTypes).where(eq(entityTypes.id, typeId));
    if (!t) throw notFound('Entry type not found.');
    return { type: t, ...(await requireBook(db, req, t.bookId, min)) };
  };
  const loadEntity = async (req: FastifyRequest, entityId: string, min: BookRole = 'viewer') => {
    const [e] = await db.select().from(entities).where(eq(entities.id, entityId));
    if (!e) throw notFound('Codex entry not found.');
    return { entity: e, ...(await requireBook(db, req, e.bookId, min)) };
  };

  app.addContentTypeParser(Object.keys(IMAGE_TYPES), { parseAs: 'buffer', bodyLimit: MAX_IMAGE_BYTES + 1024 }, (_req, body, done) => done(null, body));

  app.get('/api/plan-templates', auth, async () => ({ entityTypes: ENTITY_TYPES, plans: PLAN_TEMPLATES }));

  // ---- Codex overview: every type and a light list of entries (for pickers, [[links]] and hover cards) ----
  app.get('/api/books/:id/codex', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id);
    await ensureEntityTypes(db, book.id);
    const types = await db.select().from(entityTypes).where(eq(entityTypes.bookId, book.id)).orderBy(asc(entityTypes.position), asc(entityTypes.createdAt));
    const rows = await db.select().from(entities).where(eq(entities.bookId, book.id)).orderBy(asc(entities.name));
    return {
      types: types.map((t) => ({ id: t.id, key: t.key, name: t.name, icon: t.icon, fields: t.fields, position: t.position })),
      entities: rows.map(entityView),
    };
  });

  // ---- Entry types ----
  app.post('/api/books/:id/entity-types', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id, 'editor');
    const input = z.object({ name, icon: z.string().max(40).optional(), fields: fieldDefs.optional() }).parse(req.body);
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(entityTypes).where(eq(entityTypes.bookId, book.id));
    if (n >= 50) throw badRequest('A book can have up to 50 entry types.', 'limit');
    const [t] = await db
      .insert(entityTypes)
      .values({ bookId: book.id, name: input.name, icon: input.icon ?? 'file', fields: input.fields ?? [{ key: 'description', label: 'Description', kind: 'longtext' }], position: n })
      .returning();
    return { type: t };
  });

  app.patch('/api/entity-types/:id', auth, async (req) => {
    const { type } = await loadType(req, params.parse(req.params).id, 'editor');
    const input = z.object({ name, icon: z.string().max(40), fields: fieldDefs, position: z.number().int().min(0).max(1000) }).partial().parse(req.body);
    const [t] = await db.update(entityTypes).set(input).where(eq(entityTypes.id, type.id)).returning();
    return { type: t };
  });

  app.delete('/api/entity-types/:id', auth, async (req) => {
    const { type } = await loadType(req, params.parse(req.params).id, 'editor');
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(entities).where(eq(entities.typeId, type.id));
    if (n > 0) throw badRequest(`Move or delete the ${n} ${n === 1 ? 'entry' : 'entries'} of this type first.`, 'not_empty');
    await db.delete(entityTypes).where(eq(entityTypes.id, type.id));
    return { ok: true };
  });

  // ---- Entries ----
  app.post('/api/books/:id/entities', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id, 'editor');
    const input = z.object({ typeId: id, name, summary: z.string().max(5000).optional(), fields: fieldValues.optional(), aliases: aliases.optional() }).parse(req.body);
    const [t] = await db.select().from(entityTypes).where(and(eq(entityTypes.id, input.typeId), eq(entityTypes.bookId, book.id)));
    if (!t) throw badRequest('Pick an entry type from this book.', 'bad_type');
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(entities).where(eq(entities.bookId, book.id));
    if (n >= 5000) throw badRequest('A book can have up to 5,000 codex entries.', 'limit');
    const [e] = await db.insert(entities).values({ bookId: book.id, ...input }).returning();
    await touchBook(db, book.id);
    return { entity: entityView(e!) };
  });

  /** One entry with its relationships and everywhere it is mentioned with [[its name]]. */
  app.get('/api/entities/:id', auth, async (req) => {
    const { entity, book } = await loadEntity(req, params.parse(req.params).id);
    const names = new Set([entity.name, ...entity.aliases].map(norm));
    const sceneRows = await db
      .select({ id: scenes.id, title: scenes.title, contentMd: scenes.contentMd, chapterTitle: chapters.title, povEntityId: scenes.povEntityId })
      .from(scenes)
      .innerJoin(chapters, eq(chapters.id, scenes.chapterId))
      .where(and(eq(scenes.bookId, book.id), or(ilike(scenes.contentMd, '%[[%'), eq(scenes.povEntityId, entity.id))))
      .orderBy(asc(chapters.position), asc(scenes.position));
    const mentions = sceneRows.flatMap((s) => {
      let n = 0;
      let first: { from: number; to: number } | null = null;
      for (const m of s.contentMd.matchAll(WIKILINK_RE)) {
        if (!names.has(norm(m[1]!))) continue;
        n++;
        first ??= { from: m.index!, to: m.index! + m[0].length };
      }
      const pov = s.povEntityId === entity.id;
      return n || pov ? [{ sceneId: s.id, sceneTitle: s.title, chapterTitle: s.chapterTitle, count: n, pov, first }] : [];
    });
    const noteRows = await db.select({ id: notes.id, title: notes.title, contentMd: notes.contentMd }).from(notes).where(and(eq(notes.bookId, book.id), ilike(notes.contentMd, '%[[%')));
    const noteMentions = noteRows.flatMap((n) => ([...wikilinkTargets(n.contentMd).keys()].some((k) => names.has(k)) ? [{ noteId: n.id, title: n.title }] : []));
    return { entity: entityView(entity), links: await linksFor(db, book.id, entity.id), mentions, noteMentions };
  });

  app.patch('/api/entities/:id', auth, async (req) => {
    const { entity, book } = await loadEntity(req, params.parse(req.params).id, 'editor');
    const input = z
      .object({
        typeId: id,
        name,
        aliases,
        summary: z.string().max(5000),
        fields: fieldValues,
        includeInAi: z.boolean(),
        imageId: id.nullable(),
      })
      .partial()
      .parse(req.body);
    if (input.typeId) {
      const [t] = await db.select().from(entityTypes).where(and(eq(entityTypes.id, input.typeId), eq(entityTypes.bookId, book.id)));
      if (!t) throw badRequest('Pick an entry type from this book.', 'bad_type');
    }
    if (input.imageId) {
      const [a] = await db.select({ id: assets.id }).from(assets).where(and(eq(assets.id, input.imageId), eq(assets.bookId, book.id)));
      if (!a) throw badRequest('That image is not in this book.', 'bad_image');
    }
    const [e] = await db
      .update(entities)
      .set({ ...input, ...(input.fields ? { fields: { ...(entity.fields as object), ...input.fields } } : {}), updatedAt: new Date() })
      .where(eq(entities.id, entity.id))
      .returning();
    // Drop the old picture when it is replaced or removed.
    if (input.imageId !== undefined && entity.imageId && entity.imageId !== input.imageId) await db.delete(assets).where(eq(assets.id, entity.imageId));
    await touchBook(db, book.id);
    return { entity: entityView(e!) };
  });

  app.delete('/api/entities/:id', auth, async (req) => {
    const { entity, book } = await loadEntity(req, params.parse(req.params).id, 'editor');
    await db.transaction(async (tx) => {
      await deleteLinksFor(tx, [entity.id]);
      await tx.delete(entities).where(eq(entities.id, entity.id));
      if (entity.imageId) await tx.delete(assets).where(eq(assets.id, entity.imageId));
    });
    await touchBook(db, book.id);
    return { ok: true };
  });

  // ---- Images ----
  app.post('/api/books/:id/assets', { ...auth, bodyLimit: MAX_IMAGE_BYTES + 1024 }, async (req) => {
    const { book, user } = await requireBook(db, req, params.parse(req.params).id, 'editor');
    const mime = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (!Buffer.isBuffer(req.body)) throw badRequest('Upload an image file.', 'no_file');
    checkImage(mime, req.body);
    const filename = z.string().max(200).catch('image').parse(req.headers['x-filename'] ? decodeURIComponent(String(req.headers['x-filename'])) : 'image');
    const [a] = await db
      .insert(assets)
      .values({ bookId: book.id, filename, mime, size: req.body.length, data: req.body, createdBy: user.id })
      .returning({ id: assets.id, mime: assets.mime, size: assets.size });
    return { asset: a };
  });

  app.get('/api/assets/:id', auth, async (req, reply) => {
    const [a] = await db.select().from(assets).where(eq(assets.id, params.parse(req.params).id));
    if (!a) throw notFound('Image not found.');
    await requireBook(db, req, a.bookId);
    return reply
      .header('Content-Type', imageExt[a.mime] ? a.mime : 'application/octet-stream')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('Cache-Control', 'private, max-age=86400, immutable')
      .header('Content-Disposition', 'inline')
      .send(a.data);
  });

  // ---- Links ----
  const kind = z.enum(LINK_KINDS);
  app.get('/api/books/:id/links', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id);
    const q = z.object({ item: id }).parse(req.query);
    return { links: await linksFor(db, book.id, q.item) };
  });

  app.post('/api/books/:id/links', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id, 'editor');
    const input = z.object({ fromKind: kind, fromId: id, toKind: kind, toId: id, label: z.string().trim().max(200).default('') }).parse(req.body);
    if (input.fromId === input.toId) throw badRequest('Link two different things.', 'self_link');
    await assertInBook(db, book.id, input.fromKind, input.fromId);
    await assertInBook(db, book.id, input.toKind, input.toId);
    // A link is the same whichever way round it was made.
    const [existing] = await db
      .select()
      .from(links)
      .where(
        or(
          and(eq(links.fromId, input.fromId), eq(links.toId, input.toId)),
          and(eq(links.fromId, input.toId), eq(links.toId, input.fromId)),
        ),
      );
    if (existing) {
      const [l] = await db.update(links).set({ label: input.label }).where(eq(links.id, existing.id)).returning();
      return { link: l };
    }
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(links).where(eq(links.bookId, book.id));
    if (n >= 50_000) throw badRequest('This book has too many links.', 'limit');
    const [l] = await db.insert(links).values({ bookId: book.id, ...input }).returning();
    return { link: l };
  });

  const loadLink = async (req: FastifyRequest, linkId: string) => {
    const [l] = await db.select().from(links).where(eq(links.id, linkId));
    if (!l) throw notFound('Link not found.');
    await requireBook(db, req, l.bookId, 'editor');
    return l;
  };
  app.patch('/api/links/:id', auth, async (req) => {
    const l = await loadLink(req, params.parse(req.params).id);
    const { label } = z.object({ label: z.string().trim().max(200) }).parse(req.body);
    const [u] = await db.update(links).set({ label }).where(eq(links.id, l.id)).returning();
    return { link: u };
  });
  app.delete('/api/links/:id', auth, async (req) => {
    const l = await loadLink(req, params.parse(req.params).id);
    await db.delete(links).where(eq(links.id, l.id));
    return { ok: true };
  });

}
