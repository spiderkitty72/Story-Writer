import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { z } from 'zod';
import { badRequest } from './http.js';
import { pad, slugify } from './words.js';

export type ExportBook = {
  title: string;
  subtitle: string | null;
  authorName: string | null;
  description: string | null;
  settings: unknown;
};
export type ExportChapter = { id: string; title: string; status: string; scenes: ExportScene[] };
export type ExportScene = { title: string; contentMd: string; synopsis: string; status: string; fields?: unknown };

export type ExportOptions = {
  titlePage: boolean;
  toc: boolean;
  sceneTitles: boolean;
  synopses: boolean;
  sceneBreak: string;
};

function chapterBody(ch: ExportChapter, o: ExportOptions): string {
  const parts = ch.scenes.map((s) => {
    const head = [o.sceneTitles ? `### ${s.title}` : '', o.synopses && s.synopsis.trim() ? `> ${s.synopsis.trim().replace(/\n/g, '\n> ')}` : '']
      .filter(Boolean)
      .join('\n\n');
    return [head, s.contentMd.trim()].filter(Boolean).join('\n\n');
  });
  return parts.filter(Boolean).join(o.sceneTitles ? '\n\n' : `\n\n${o.sceneBreak}\n\n`);
}

function titlePage(book: ExportBook): string {
  return [`# ${book.title}`, book.subtitle ? `*${book.subtitle}*` : '', book.authorName ? `by ${book.authorName}` : '']
    .filter(Boolean)
    .join('\n\n');
}

/** Whole book as one Markdown file: book title is H1, chapters are H2. */
export function bookToMarkdown(book: ExportBook, chs: ExportChapter[], o: ExportOptions): string {
  const out: string[] = [];
  if (o.titlePage) out.push(titlePage(book));
  if (o.toc) out.push(['## Contents', ...chs.map((c, i) => `${i + 1}. [${c.title}](#${slugify(c.title, `chapter-${i + 1}`)})`)].join('\n'));
  for (const c of chs) out.push(`## ${c.title}\n\n${chapterBody(c, o)}`.trim());
  return out.join('\n\n---\n\n').trim() + '\n';
}

/** One Markdown file per chapter (chapter title is H1), zipped with numbered names. */
export function bookToChapterZip(book: ExportBook, chs: ExportChapter[], o: ExportOptions): Uint8Array {
  const files: Zippable = {};
  const folder = slugify(book.title, 'book');
  if (o.titlePage) files[`${folder}/00-title.md`] = strToU8(titlePage(book) + '\n');
  chs.forEach((c, i) => {
    files[`${folder}/${pad(i + 1)}-${slugify(c.title, 'chapter')}.md`] = strToU8(`# ${c.title}\n\n${chapterBody(c, o)}`.trim() + '\n');
  });
  return zipSync(files, { level: 6 });
}

// ---------------------------------------------------------------- Backup / restore

export const BACKUP_FORMAT = 'story-writer-backup';
export const BACKUP_VERSION = 1;

const manifestSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.number().int().min(1).max(BACKUP_VERSION),
  exportedAt: z.string(),
  book: z.object({
    title: z.string().min(1).max(200),
    subtitle: z.string().max(200).nullable().optional(),
    authorName: z.string().max(120).nullable().optional(),
    description: z.string().max(2000).nullable().optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
  }),
  chapters: z
    .array(
      z.object({
        dir: z.string().max(200),
        title: z.string().min(1).max(200),
        status: z.string().max(40).default('draft'),
        scenes: z
          .array(
            z.object({
              file: z.string().max(300),
              title: z.string().min(1).max(200),
              synopsis: z.string().max(5000).default(''),
              status: z.string().max(40).default('draft'),
              fields: z.record(z.string(), z.unknown()).optional(),
            }),
          )
          .min(1)
          .max(2000),
      }),
    )
    .min(1)
    .max(2000),
});
export type BackupManifest = z.infer<typeof manifestSchema>;

/**
 * Backup layout (prose stays readable Markdown; structure lives in JSON):
 *   manifest.json                      format, version, book metadata, order of everything
 *   chapters/01-slug/chapter.json      chapter metadata
 *   chapters/01-slug/01-slug.md        scene prose
 *   chapters/01-slug/01-slug.json      scene metadata (title, synopsis, status, fields)
 * Later phases add entities/, plans/, notes/, knowledge/ and assets/ alongside.
 */
export function bookToBackup(book: ExportBook, chs: ExportChapter[]): Uint8Array {
  const files: Zippable = {};
  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    book: {
      title: book.title,
      subtitle: book.subtitle,
      authorName: book.authorName,
      description: book.description,
      settings: (book.settings ?? {}) as Record<string, unknown>,
    },
    chapters: chs.map((c, ci) => {
      const dir = `chapters/${pad(ci + 1)}-${slugify(c.title, 'chapter')}`;
      files[`${dir}/chapter.json`] = strToU8(JSON.stringify({ title: c.title, status: c.status }, null, 2));
      return {
        dir,
        title: c.title,
        status: c.status,
        scenes: c.scenes.map((s, si) => {
          const base = `${dir}/${pad(si + 1)}-${slugify(s.title, 'scene')}`;
          files[`${base}.md`] = strToU8(s.contentMd);
          const meta = { title: s.title, synopsis: s.synopsis, status: s.status, fields: (s.fields ?? {}) as Record<string, unknown> };
          files[`${base}.json`] = strToU8(JSON.stringify(meta, null, 2));
          return { file: `${base}.md`, ...meta };
        }),
      };
    }),
  };
  files['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
  files['README.txt'] = strToU8(
    `Story Writer backup of "${book.title}"\nExported ${manifest.exportedAt}\n\nRestore it from the Library page with "Import backup".\nEach scene's text is a plain Markdown file under chapters/.\n`,
  );
  return zipSync(files, { level: 6 });
}

const MAX_UNZIPPED = 200 * 1024 * 1024;
const MAX_FILES = 20_000;

/** Reads and validates a backup zip. Guards against zip bombs and path tricks. */
export function readBackup(data: Uint8Array): { manifest: BackupManifest; text: (path: string) => string } {
  let total = 0;
  let n = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data, {
      filter: (f) => {
        n++;
        total += f.originalSize;
        if (n > MAX_FILES || total > MAX_UNZIPPED) throw new Error('too_big');
        return !f.name.endsWith('/') && !f.name.includes('..');
      },
    });
  } catch (err) {
    if ((err as Error).message === 'too_big') throw badRequest('That backup is too large to import.', 'too_big');
    throw badRequest('That file is not a valid zip backup.', 'bad_zip');
  }
  const raw = files['manifest.json'];
  if (!raw) throw badRequest('That zip has no manifest.json, so it is not a Story Writer backup.', 'no_manifest');
  let json: unknown;
  try {
    json = JSON.parse(strFromU8(raw));
  } catch {
    throw badRequest('The backup manifest is not valid JSON.', 'bad_manifest');
  }
  const parsed = manifestSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw badRequest(`The backup manifest is not valid (${issue?.path.join('.')}: ${issue?.message}).`, 'bad_manifest');
  }
  return {
    manifest: parsed.data,
    text: (path) => {
      const f = files[path];
      if (!f) throw badRequest(`The backup is missing ${path}.`, 'missing_file');
      return strFromU8(f);
    },
  };
}
