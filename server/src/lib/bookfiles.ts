import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { z } from 'zod';
import { badRequest } from './http.js';
import { pad, slugify } from './words.js';
import { stripWikilinks } from './planning.js';

export type ExportBook = {
  title: string;
  subtitle: string | null;
  authorName: string | null;
  description: string | null;
  settings: unknown;
};
export type ExportChapter = { id: string; title: string; status: string; scenes: ExportScene[] };
export type ExportScene = { id?: string; title: string; contentMd: string; synopsis: string; status: string; fields?: unknown; povEntityId?: string | null };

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
    return [head, stripWikilinks(s.contentMd).trim()].filter(Boolean).join('\n\n');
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
export const BACKUP_VERSION = 2;

const ref = z.string().min(1).max(64);
const fieldDef = z.object({
  key: z.string().max(60),
  label: z.string().max(200),
  kind: z.enum(['text', 'longtext', 'number', 'select']),
  group: z.string().max(60).optional(),
  options: z.array(z.string().max(100)).max(50).optional(),
  help: z.string().max(300).optional(),
});
const strRecord = z.record(z.string().max(60), z.string().max(20_000));
const codexSchema = z.object({
  entityTypes: z.array(z.object({ ref, key: z.string().max(60).nullable().optional(), name: z.string().min(1).max(200), icon: z.string().max(40).default('file'), fields: z.array(fieldDef).max(100) })).max(50),
  entities: z
    .array(
      z.object({
        ref,
        typeRef: ref,
        name: z.string().min(1).max(200),
        aliases: z.array(z.string().max(200)).max(30).default([]),
        summary: z.string().max(5000).default(''),
        fields: strRecord.default({}),
        includeInAi: z.boolean().default(true),
        image: z.object({ file: z.string().max(300), mime: z.string().max(40) }).nullable().optional(),
      }),
    )
    .max(5000),
});
const plansSchema = z.array(
  z.object({
    ref,
    templateKey: z.string().max(60),
    title: z.string().min(1).max(200),
    data: z.record(z.string(), z.unknown()).default({}),
    beats: z
      .array(z.object({ ref, key: z.string().max(60).nullable().optional(), title: z.string().min(1).max(200), description: z.string().max(2000).default(''), notesMd: z.string().max(100_000).default(''), targetPct: z.number().min(0).max(100).nullable().optional() }))
      .max(300),
  }),
).max(30);
const timelineSchema = z.array(
  z.object({
    ref,
    title: z.string().min(1).max(200),
    color: z.string().max(20).default('accent'),
    events: z.array(z.object({ ref, title: z.string().min(1).max(200), notesMd: z.string().max(100_000).default(''), storyDate: z.string().max(100).default(''), chapterRef: ref.nullable().optional() })).max(10_000),
  }),
).max(50);
const notesSchema = z.array(z.object({ ref, title: z.string().min(1).max(200), file: z.string().max(300), tags: z.array(z.string().max(40)).max(30).default([]) })).max(5000);
const knowledgeSchema = z
  .array(
    z.object({
      kind: z.enum(['book', 'chapter', 'scene']),
      ref: ref,
      summary: z.string().max(100_000),
      facts: z.record(z.string(), z.unknown()).default({}),
      sourceHash: z.string().max(100),
      edited: z.boolean().default(false),
      model: z.string().max(200).default(''),
    }),
  )
  .max(20_000);
const linksSchema = z.array(z.object({ fromKind: z.string().max(20), fromRef: ref, toKind: z.string().max(20), toRef: ref, label: z.string().max(200).default('') })).max(50_000);

export type BackupPlanning = {
  codex: z.infer<typeof codexSchema>;
  plans: z.infer<typeof plansSchema>;
  timeline: z.infer<typeof timelineSchema>;
  notes: z.infer<typeof notesSchema>;
  links: z.infer<typeof linksSchema>;
  /** The AI knowledge tree; optional so older backups still import. */
  knowledge?: z.infer<typeof knowledgeSchema>;
};
/** What the exporter hands in: like BackupPlanning, but with note text and image bytes instead of file paths. */
export type ExportPlanning = {
  codex: { entityTypes: BackupPlanning['codex']['entityTypes']; entities: (Omit<BackupPlanning['codex']['entities'][number], 'image'> & { image?: { mime: string; data: Uint8Array } | null })[] };
  plans: BackupPlanning['plans'];
  timeline: BackupPlanning['timeline'];
  notes: { ref: string; title: string; contentMd: string; tags: string[] }[];
  links: BackupPlanning['links'];
  knowledge?: BackupPlanning['knowledge'];
};
const PLANNING_FILES = { codex: 'planning/codex.json', plans: 'planning/plans.json', timeline: 'planning/timeline.json', notes: 'planning/notes.json', links: 'planning/links.json', knowledge: 'planning/knowledge.json' } as const;
const IMAGE_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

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
  /** Version 2+: planning data lives in planning/*.json. */
  planning: z.boolean().optional(),
  chapters: z
    .array(
      z.object({
        ref: ref.optional(),
        dir: z.string().max(200),
        title: z.string().min(1).max(200),
        status: z.string().max(40).default('draft'),
        scenes: z
          .array(
            z.object({
              ref: ref.optional(),
              pov: ref.nullable().optional(),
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
 *   planning/codex.json                entry types and codex entries (version 2+)
 *   planning/plans.json                planning methods with their beats
 *   planning/timeline.json             plotlines and timeline cards
 *   planning/notes.json, notes/*.md    research notes (text as Markdown)
 *   planning/links.json                links between any of the above, by ref
 *   planning/knowledge.json            AI summaries and facts (the knowledge tree), by ref
 *   assets/<ref>.<ext>                 codex pictures
 * Refs are the original ids, used only to reconnect things on restore.
 */
export function bookToBackup(book: ExportBook, chs: ExportChapter[], planning?: ExportPlanning): Uint8Array {
  const files: Zippable = {};
  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    planning: !!planning,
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
        ref: c.id,
        dir,
        title: c.title,
        status: c.status,
        scenes: c.scenes.map((s, si) => {
          const base = `${dir}/${pad(si + 1)}-${slugify(s.title, 'scene')}`;
          files[`${base}.md`] = strToU8(s.contentMd);
          const meta = { title: s.title, synopsis: s.synopsis, status: s.status, fields: (s.fields ?? {}) as Record<string, unknown> };
          files[`${base}.json`] = strToU8(JSON.stringify(meta, null, 2));
          return { ref: s.id, pov: s.povEntityId ?? null, file: `${base}.md`, ...meta };
        }),
      };
    }),
  };
  if (planning) {
    const json = (v: unknown) => strToU8(JSON.stringify(v, null, 2));
    const codex: BackupPlanning['codex'] = {
      entityTypes: planning.codex.entityTypes,
      entities: planning.codex.entities.map(({ image, ...e }) => {
        if (!image) return { ...e, image: null };
        const file = `assets/${e.ref}.${IMAGE_EXT[image.mime] ?? 'bin'}`;
        files[file] = image.data;
        return { ...e, image: { file, mime: image.mime } };
      }),
    };
    const noteList: BackupPlanning['notes'] = planning.notes.map((n, i) => {
      const file = `notes/${pad(i + 1)}-${slugify(n.title, 'note')}.md`;
      files[file] = strToU8(n.contentMd);
      return { ref: n.ref, title: n.title, file, tags: n.tags };
    });
    files[PLANNING_FILES.codex] = json(codex);
    files[PLANNING_FILES.plans] = json(planning.plans);
    files[PLANNING_FILES.timeline] = json(planning.timeline);
    files[PLANNING_FILES.notes] = json(noteList);
    files[PLANNING_FILES.links] = json(planning.links);
    if (planning.knowledge?.length) files[PLANNING_FILES.knowledge] = json(planning.knowledge);
  }
  files['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
  files['README.txt'] = strToU8(
    `Story Writer backup of "${book.title}"\nExported ${manifest.exportedAt}\n\nRestore it from the Library page with "Import backup".\nEach scene's text is a plain Markdown file under chapters/.\n`,
  );
  return zipSync(files, { level: 6 });
}

const MAX_UNZIPPED = 200 * 1024 * 1024;
const MAX_FILES = 20_000;

/** Reads and validates a backup zip. Guards against zip bombs and path tricks. */
export function readBackup(data: Uint8Array): {
  manifest: BackupManifest;
  text: (path: string) => string;
  bytes: (path: string) => Uint8Array | undefined;
  planning: BackupPlanning | null;
} {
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
  const text = (path: string) => {
    const f = files[path];
    if (!f) throw badRequest(`The backup is missing ${path}.`, 'missing_file');
    return strFromU8(f);
  };
  const readJson = <T>(path: string, schema: z.ZodType<T>): T => {
    let v: unknown;
    try {
      v = JSON.parse(text(path));
    } catch (err) {
      if (err instanceof SyntaxError) throw badRequest(`${path} in the backup is not valid JSON.`, 'bad_manifest');
      throw err;
    }
    const r = schema.safeParse(v);
    if (!r.success) {
      const issue = r.error.issues[0];
      throw badRequest(`${path} in the backup is not valid (${issue?.path.join('.')}: ${issue?.message}).`, 'bad_manifest');
    }
    return r.data;
  };
  const planning = parsed.data.planning
    ? {
        codex: readJson(PLANNING_FILES.codex, codexSchema),
        plans: readJson(PLANNING_FILES.plans, plansSchema),
        timeline: readJson(PLANNING_FILES.timeline, timelineSchema),
        notes: readJson(PLANNING_FILES.notes, notesSchema),
        links: readJson(PLANNING_FILES.links, linksSchema),
        knowledge: files[PLANNING_FILES.knowledge] ? readJson(PLANNING_FILES.knowledge, knowledgeSchema) : undefined,
      }
    : null;
  return { manifest: parsed.data, text, bytes: (path) => files[path], planning };
}
