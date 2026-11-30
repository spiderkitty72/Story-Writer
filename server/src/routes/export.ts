import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { books, chapters, sceneRevisions, scenes } from '../db/schema.js';
import { requireBook } from '../lib/access.js';
import { badRequest } from '../lib/http.js';
import { bookToBackup, bookToChapterZip, bookToMarkdown, readBackup, type ExportChapter } from '../lib/bookfiles.js';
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
          .map((s) => ({ title: s.title, contentMd: s.contentMd, synopsis: s.synopsis, status: s.status, fields: s.fields })),
      }));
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
    const zip = bookToBackup(book, await load(book.id));
    const date = new Date().toISOString().slice(0, 10);
    return send(reply, zip, 'application/zip', `${slugify(book.title, 'book')}-backup-${date}.zip`);
  });

  /** Restore a backup zip as a new book owned by the importer (never overwrites an existing book). */
  app.post('/api/books/import', { ...auth, bodyLimit: MAX_IMPORT_BYTES }, async (req) => {
    const { user } = authed(req);
    if (!Buffer.isBuffer(req.body)) throw badRequest('Upload the backup .zip file.', 'no_file');
    const { manifest, text } = readBackup(new Uint8Array(req.body));
    const created = await db.transaction(async (tx) => {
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
          if (md.trim()) {
            await tx.insert(sceneRevisions).values({ sceneId: sc!.id, contentMd: md, wordCount: sc!.wordCount, reason: 'import', sceneVersion: 1, createdBy: user.id });
          }
        }
      }
      return b!;
    });
    return { book: { id: created.id, title: created.title } };
  });
}
