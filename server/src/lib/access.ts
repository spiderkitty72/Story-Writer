import { and, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { Db } from '../db/index.js';
import { bookMembers, books, chapters, sceneRevisions, scenes, type Book, type Chapter, type Scene } from '../db/schema.js';
import { forbidden, notFound } from './http.js';
import { authed } from '../plugins/auth.js';

export type BookRole = 'owner' | 'editor' | 'viewer';
const RANK: Record<BookRole, number> = { viewer: 1, editor: 2, owner: 3 };

export async function bookRole(db: Db, userId: string, book: Book): Promise<BookRole | null> {
  if (book.ownerId === userId) return 'owner';
  const [m] = await db
    .select({ role: bookMembers.role })
    .from(bookMembers)
    .where(and(eq(bookMembers.bookId, book.id), eq(bookMembers.userId, userId)));
  return m?.role ?? null;
}

/**
 * Loads a book the signed-in user can access with at least `min` role.
 * Books the user can't see are reported as "not found" so their existence doesn't leak.
 * Admins get no special access to other people's books.
 */
export async function requireBook(db: Db, req: FastifyRequest, bookId: string, min: BookRole = 'viewer') {
  const { user } = authed(req);
  const [book] = await db.select().from(books).where(eq(books.id, bookId));
  if (!book) throw notFound('Book not found.');
  const role = await bookRole(db, user.id, book);
  if (!role) throw notFound('Book not found.');
  if (RANK[role] < RANK[min]) throw forbidden(min === 'owner' ? 'Only the book owner can do that.' : 'You have read-only access to this book.');
  return { book, role, user };
}

export async function requireChapter(db: Db, req: FastifyRequest, chapterId: string, min: BookRole = 'viewer') {
  const [chapter] = await db.select().from(chapters).where(eq(chapters.id, chapterId));
  if (!chapter) throw notFound('Chapter not found.');
  return { chapter: chapter as Chapter, ...(await requireBook(db, req, chapter.bookId, min)) };
}

export async function requireScene(db: Db, req: FastifyRequest, sceneId: string, min: BookRole = 'viewer') {
  const [scene] = await db.select().from(scenes).where(eq(scenes.id, sceneId));
  if (!scene) throw notFound('Scene not found.');
  return { scene: scene as Scene, ...(await requireBook(db, req, scene.bookId, min)) };
}

export async function requireRevision(db: Db, req: FastifyRequest, revisionId: string, min: BookRole = 'viewer') {
  const [rev] = await db.select().from(sceneRevisions).where(eq(sceneRevisions.id, revisionId));
  if (!rev) throw notFound('Revision not found.');
  return { revision: rev, ...(await requireScene(db, req, rev.sceneId, min)) };
}

export async function touchBook(db: Db, bookId: string) {
  await db.update(books).set({ updatedAt: new Date() }).where(eq(books.id, bookId));
}
