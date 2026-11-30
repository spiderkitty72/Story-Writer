import { and, asc, count, desc, eq, gt, inArray, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { bookMembers, books, chapters, scenes, users } from '../db/schema.js';
import { requireBook, requireChapter, touchBook } from '../lib/access.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { authed, requireAuth } from '../plugins/auth.js';
import { deleteLinksFor, ensureEntityTypes } from '../lib/planning.js';

const id = z.string().uuid();
const bookParams = z.object({ id });
const titleSchema = z.string().trim().min(1, 'Title is required.').max(200);
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();
export const statusSchema = z.string().trim().min(1).max(40);

export async function bookRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const auth = { preHandler: requireAuth() };

  // ---- Books ----
  app.get('/api/books', auth, async (req) => {
    const { user } = authed(req);
    const memberRows = await db.select().from(bookMembers).where(eq(bookMembers.userId, user.id));
    const sharedIds = memberRows.map((m) => m.bookId);
    const rows = await db
      .select({
        book: books,
        ownerName: users.displayName,
        words: sql<number>`coalesce((select sum(${scenes.wordCount}) from ${scenes} where ${scenes.bookId} = ${books.id}), 0)::int`,
        chapterCount: sql<number>`(select count(*) from ${chapters} where ${chapters.bookId} = ${books.id})::int`,
      })
      .from(books)
      .innerJoin(users, eq(users.id, books.ownerId))
      .where(sharedIds.length ? or(eq(books.ownerId, user.id), inArray(books.id, sharedIds)) : eq(books.ownerId, user.id))
      .orderBy(desc(books.updatedAt));
    const roleOf = new Map(memberRows.map((m) => [m.bookId, m.role]));
    return {
      books: rows.map((r) => ({
        ...bookView(r.book),
        role: r.book.ownerId === user.id ? 'owner' : roleOf.get(r.book.id),
        ownerName: r.ownerName,
        wordCount: Number(r.words),
        chapterCount: Number(r.chapterCount),
      })),
    };
  });

  app.post('/api/books', auth, async (req) => {
    const { user } = authed(req);
    const input = z
      .object({ title: titleSchema, subtitle: optionalText(200), authorName: optionalText(120), description: optionalText(2000) })
      .parse(req.body);
    const book = await db.transaction(async (tx) => {
      const [b] = await tx
        .insert(books)
        .values({ ...input, ownerId: user.id, authorName: input.authorName ?? user.displayName })
        .returning();
      // Every new book starts with one chapter and one scene so you can start typing straight away.
      const [c] = await tx.insert(chapters).values({ bookId: b!.id, title: 'Chapter 1', position: 0 }).returning();
      await tx.insert(scenes).values({ bookId: b!.id, chapterId: c!.id, title: 'Scene 1', position: 0, updatedBy: user.id });
      await ensureEntityTypes(tx, b!.id);
      return b!;
    });
    return { book: { ...bookView(book), role: 'owner' } };
  });

  app.get('/api/books/:id', auth, async (req) => {
    const { book, role } = await requireBook(db, req, bookParams.parse(req.params).id);
    return { book: { ...bookView(book), role }, chapters: await outline(ctx, book.id) };
  });

  app.patch('/api/books/:id', auth, async (req) => {
    const { book, role } = await requireBook(db, req, bookParams.parse(req.params).id, 'editor');
    const input = z
      .object({
        title: titleSchema,
        subtitle: optionalText(200),
        authorName: optionalText(120),
        description: optionalText(2000),
        settings: z.record(z.string(), z.unknown()),
      })
      .partial()
      .parse(req.body);
    const [b] = await db
      .update(books)
      .set({ ...input, ...(input.settings ? { settings: { ...(book.settings as object), ...input.settings } } : {}), updatedAt: new Date() })
      .where(eq(books.id, book.id))
      .returning();
    return { book: { ...bookView(b!), role } };
  });

  app.delete('/api/books/:id', auth, async (req) => {
    const { book } = await requireBook(db, req, bookParams.parse(req.params).id, 'owner');
    const { confirmTitle } = z.object({ confirmTitle: z.string() }).parse(req.body ?? {});
    if (confirmTitle.trim() !== book.title.trim()) throw badRequest('Type the book title exactly to confirm.', 'confirm');
    await db.delete(books).where(eq(books.id, book.id));
    return { ok: true };
  });

  // ---- Sharing ----
  app.get('/api/books/:id/members', auth, async (req) => {
    const { book } = await requireBook(db, req, bookParams.parse(req.params).id);
    const [owner] = await db.select().from(users).where(eq(users.id, book.ownerId));
    const rows = await db
      .select({ userId: users.id, username: users.username, displayName: users.displayName, role: bookMembers.role })
      .from(bookMembers)
      .innerJoin(users, eq(users.id, bookMembers.userId))
      .where(eq(bookMembers.bookId, book.id))
      .orderBy(asc(users.displayName));
    return {
      members: [{ userId: owner!.id, username: owner!.username, displayName: owner!.displayName, role: 'owner' }, ...rows],
    };
  });

  app.post('/api/books/:id/members', auth, async (req) => {
    const { book } = await requireBook(db, req, bookParams.parse(req.params).id, 'owner');
    const input = z.object({ username: z.string().trim().min(1).max(64), role: z.enum(['editor', 'viewer']) }).parse(req.body);
    const [u] = await db
      .select()
      .from(users)
      .where(sql`lower(${users.username}) = ${input.username.toLowerCase()}`);
    if (!u || u.disabled) throw notFound('No active user with that username.');
    if (u.id === book.ownerId) throw badRequest('You already own this book.', 'owner');
    await db
      .insert(bookMembers)
      .values({ bookId: book.id, userId: u.id, role: input.role })
      .onConflictDoUpdate({ target: [bookMembers.bookId, bookMembers.userId], set: { role: input.role } });
    return { ok: true };
  });

  app.patch('/api/books/:id/members/:userId', auth, async (req) => {
    const p = z.object({ id, userId: id }).parse(req.params);
    const { book } = await requireBook(db, req, p.id, 'owner');
    const { role } = z.object({ role: z.enum(['editor', 'viewer']) }).parse(req.body);
    const res = await db
      .update(bookMembers)
      .set({ role })
      .where(and(eq(bookMembers.bookId, book.id), eq(bookMembers.userId, p.userId)))
      .returning();
    if (!res.length) throw notFound('That person is not on this book.');
    return { ok: true };
  });

  app.delete('/api/books/:id/members/:userId', auth, async (req) => {
    const p = z.object({ id, userId: id }).parse(req.params);
    const { user } = authed(req);
    // Owners can remove anyone; members can remove themselves ("leave book").
    const { book } = await requireBook(db, req, p.id, p.userId === user.id ? 'viewer' : 'owner');
    await db.delete(bookMembers).where(and(eq(bookMembers.bookId, book.id), eq(bookMembers.userId, p.userId)));
    return { ok: true };
  });

  // ---- Chapters ----
  app.post('/api/books/:id/chapters', auth, async (req) => {
    const { book, user } = await requireBook(db, req, bookParams.parse(req.params).id, 'editor');
    const input = z.object({ title: titleSchema.optional(), afterId: id.optional() }).parse(req.body ?? {});
    const chapter = await db.transaction(async (tx) => {
      let position: number;
      if (input.afterId) {
        const [after] = await tx.select().from(chapters).where(and(eq(chapters.id, input.afterId), eq(chapters.bookId, book.id)));
        if (!after) throw notFound('Chapter not found.');
        position = after.position + 1;
        await tx
          .update(chapters)
          .set({ position: sql`${chapters.position} + 1` })
          .where(and(eq(chapters.bookId, book.id), gt(chapters.position, after.position)));
      } else {
        const [m] = await tx.select({ max: sql<number>`coalesce(max(${chapters.position}), -1)` }).from(chapters).where(eq(chapters.bookId, book.id));
        position = Number(m?.max ?? -1) + 1;
      }
      const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(chapters).where(eq(chapters.bookId, book.id));
      const [c] = await tx
        .insert(chapters)
        .values({ bookId: book.id, title: input.title ?? `Chapter ${n + 1}`, position })
        .returning();
      await tx.insert(scenes).values({ bookId: book.id, chapterId: c!.id, title: 'Scene 1', position: 0, updatedBy: user.id });
      return c!;
    });
    await touchBook(db, book.id);
    return { chapter };
  });

  app.patch('/api/chapters/:id', auth, async (req) => {
    const { chapter } = await requireChapter(db, req, bookParams.parse(req.params).id, 'editor');
    const input = z.object({ title: titleSchema, status: statusSchema }).partial().parse(req.body);
    const [c] = await db.update(chapters).set({ ...input, updatedAt: new Date() }).where(eq(chapters.id, chapter.id)).returning();
    await touchBook(db, chapter.bookId);
    return { chapter: c };
  });

  app.delete('/api/chapters/:id', auth, async (req) => {
    const { chapter } = await requireChapter(db, req, bookParams.parse(req.params).id, 'editor');
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(chapters).where(eq(chapters.bookId, chapter.bookId));
    if (n <= 1) throw badRequest('A book needs at least one chapter.', 'last_chapter');
    const sceneIds = (await db.select({ id: scenes.id }).from(scenes).where(eq(scenes.chapterId, chapter.id))).map((s) => s.id);
    await deleteLinksFor(db, [chapter.id, ...sceneIds]);
    await db.delete(chapters).where(eq(chapters.id, chapter.id));
    await touchBook(db, chapter.bookId);
    return { ok: true };
  });

  /** Replace the whole order in one go: chapters in order, each with its scenes in order. */
  app.put('/api/books/:id/outline', auth, async (req) => {
    const { book } = await requireBook(db, req, bookParams.parse(req.params).id, 'editor');
    const input = z.object({ chapters: z.array(z.object({ id, scenes: z.array(id) })).min(1) }).parse(req.body);
    const existingChapters = await db.select({ id: chapters.id }).from(chapters).where(eq(chapters.bookId, book.id));
    const existingScenes = await db.select({ id: scenes.id }).from(scenes).where(eq(scenes.bookId, book.id));
    const sentChapters = input.chapters.map((c) => c.id);
    const sentScenes = input.chapters.flatMap((c) => c.scenes);
    const same = (a: string[], b: string[]) => a.length === b.length && new Set(a).size === a.length && a.every((x) => b.includes(x));
    if (!same(sentChapters, existingChapters.map((c) => c.id)) || !same(sentScenes, existingScenes.map((s) => s.id)))
      throw conflict('The outline changed while you were editing. Reload and try again.', 'outline_changed');
    await db.transaction(async (tx) => {
      for (const [ci, c] of input.chapters.entries()) {
        await tx.update(chapters).set({ position: ci }).where(eq(chapters.id, c.id));
        for (const [si, s] of c.scenes.entries()) {
          await tx.update(scenes).set({ position: si, chapterId: c.id }).where(eq(scenes.id, s));
        }
      }
    });
    await touchBook(db, book.id);
    return { chapters: await outline(ctx, book.id) };
  });
}

export function bookView(b: typeof books.$inferSelect) {
  return {
    id: b.id,
    ownerId: b.ownerId,
    title: b.title,
    subtitle: b.subtitle,
    authorName: b.authorName,
    description: b.description,
    settings: b.settings,
    createdAt: b.createdAt.toISOString(),
    updatedAt: b.updatedAt.toISOString(),
  };
}

export async function outline(ctx: AppContext, bookId: string) {
  const { db } = ctx;
  const chs = await db.select().from(chapters).where(eq(chapters.bookId, bookId)).orderBy(asc(chapters.position));
  const scs = await db
    .select({
      id: scenes.id,
      chapterId: scenes.chapterId,
      title: scenes.title,
      synopsis: scenes.synopsis,
      status: scenes.status,
      wordCount: scenes.wordCount,
      version: scenes.version,
      povEntityId: scenes.povEntityId,
      fields: scenes.fields,
      position: scenes.position,
      updatedAt: scenes.updatedAt,
    })
    .from(scenes)
    .where(eq(scenes.bookId, bookId))
    .orderBy(asc(scenes.position));
  return chs.map((c) => ({
    id: c.id,
    title: c.title,
    status: c.status,
    scenes: scs
      .filter((s) => s.chapterId === c.id)
      .map(({ chapterId: _c, position: _p, updatedAt, ...s }) => ({ ...s, updatedAt: updatedAt.toISOString() })),
  }));
}
