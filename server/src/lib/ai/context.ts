import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { beats, chapters, entities, entityTypes, knowledgeNodes, links, plans, scenes, type Book } from '../../db/schema.js';
import { badRequest } from '../http.js';
import { norm, WIKILINK_RE } from '../planning.js';
import { templateByKey, type FieldDef } from '../templates.js';
import { estimateTokens, fill, usedPlaceholders } from './prompts.js';

export type Pack = { summary?: boolean; chapters?: string[]; scenes?: string[]; entities?: string[] };

export type ContextInput = {
  sceneId?: string;
  chapterId?: string;
  entityId?: string;
  planId?: string;
  targetTemplate?: string;
  /** The editor's current text (may include unsaved typing). */
  sceneText?: string;
  /** Selection (or cursor when from === to) in sceneText. */
  from?: number;
  to?: number;
  instruction?: string;
  pack?: Pack;
  promptKey?: string;
};

type EntityRow = { id: string; name: string; aliases: string[]; summary: string; fields: unknown; includeInAi: boolean; typeName: string; typeFields: unknown };

/** Placeholders that can be shortened, in the order they give way when the text is too long for the model. */
const TRIMMABLE = ['codex', 'knowledge', 'previous', 'mentions', 'characters', 'chapter', 'before', 'after'] as const;
const KEEP_TAIL = new Set(['before', 'previous']);

const NONE = '(none)';

export async function bookOutline(db: Db, bookId: string) {
  const chs = await db.select().from(chapters).where(eq(chapters.bookId, bookId)).orderBy(asc(chapters.position));
  const scs = await db.select().from(scenes).where(eq(scenes.bookId, bookId)).orderBy(asc(scenes.position));
  return chs.map((c) => ({ ...c, scenes: scs.filter((s) => s.chapterId === c.id) }));
}

async function bookEntities(db: Db, bookId: string): Promise<EntityRow[]> {
  return db
    .select({
      id: entities.id,
      name: entities.name,
      aliases: entities.aliases,
      summary: entities.summary,
      fields: entities.fields,
      includeInAi: entities.includeInAi,
      typeName: entityTypes.name,
      typeFields: entityTypes.fields,
    })
    .from(entities)
    .innerJoin(entityTypes, eq(entityTypes.id, entities.typeId))
    .where(eq(entities.bookId, bookId))
    .orderBy(asc(entities.name));
}

export function describeEntity(e: EntityRow, maxChars = 700): string {
  const defs = (e.typeFields as FieldDef[]) ?? [];
  const vals = (e.fields as Record<string, unknown>) ?? {};
  const parts = defs
    .filter((d) => d.group !== 'Interview')
    .map((d) => [d.label, vals[d.key]] as const)
    .filter(([, v]) => v !== undefined && v !== null && String(v).trim())
    .map(([l, v]) => `${l}: ${String(v).replace(/\s+/g, ' ').trim()}`);
  const head = `${e.name} (${e.typeName}${e.aliases.length ? `; also called ${e.aliases.join(', ')}` : ''})`;
  const body = [e.summary.trim(), ...parts].filter(Boolean).join('. ');
  const out = body ? `- ${head}: ${body}` : `- ${head}`;
  return out.length > maxChars ? `${out.slice(0, maxChars - 1)}…` : out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Entities named in a text, by [[link]], name or alias. */
export function entitiesIn(text: string, all: EntityRow[]): EntityRow[] {
  const linked = new Set([...text.matchAll(WIKILINK_RE)].map((m) => norm(m[1]!)));
  return all.filter((e) =>
    [e.name, ...e.aliases].some((n) => n.trim().length > 1 && (linked.has(norm(n)) || new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(n.trim())}($|[^\\p{L}\\p{N}])`, 'iu').test(text))),
  );
}

/** Book summary and chapter summaries (or a context pack) as Markdown. */
export async function assembleKnowledge(db: Db, book: Book, pack?: Pack): Promise<{ text: string; empty: boolean }> {
  const nodes = await db.select().from(knowledgeNodes).where(eq(knowledgeNodes.bookId, book.id));
  const byRef = new Map(nodes.map((n) => [`${n.kind}:${n.refId}`, n]));
  const outline = await bookOutline(db, book.id);
  const out: string[] = [];
  const bookNode = byRef.get(`book:${book.id}`);
  const wantSummary = pack ? pack.summary !== false : true;
  if (wantSummary && bookNode?.summary) out.push(`Book summary:\n${bookNode.summary}`);
  const chapterIds = pack ? new Set(pack.chapters ?? []) : null;
  const sceneIds = pack ? new Set(pack.scenes ?? []) : null;
  const chapterLines: string[] = [];
  for (const [i, c] of outline.entries()) {
    const n = byRef.get(`chapter:${c.id}`);
    if ((!chapterIds || chapterIds.has(c.id)) && n?.summary) chapterLines.push(`Chapter ${i + 1}, ${c.title}: ${n.summary}`);
    for (const s of c.scenes) {
      if (!sceneIds?.has(s.id)) continue;
      const sn = byRef.get(`scene:${s.id}`);
      if (sn?.summary) chapterLines.push(`Scene "${s.title}" (chapter ${i + 1}): ${sn.summary}`);
    }
  }
  if (chapterLines.length) out.push(`Chapter summaries:\n${chapterLines.join('\n')}`);
  if (pack?.entities?.length) {
    const ents = (await bookEntities(db, book.id)).filter((e) => pack.entities!.includes(e.id));
    if (ents.length) out.push(`Codex:\n${ents.map((e) => describeEntity(e, 2000)).join('\n')}`);
  }
  return { text: out.join('\n\n'), empty: out.length === 0 };
}

/** Paragraphs of the book that mention an entry, newest chapter last. */
function mentionPassages(outline: Awaited<ReturnType<typeof bookOutline>>, e: EntityRow): string {
  const names = [e.name, ...e.aliases].filter((n) => n.trim().length > 1);
  const re = new RegExp(`(\\[\\[(${names.map(escapeRe).join('|')})(\\|[^\\]]*)?\\]\\])|(^|[^\\p{L}\\p{N}])(${names.map(escapeRe).join('|')})($|[^\\p{L}\\p{N}])`, 'iu');
  const out: string[] = [];
  for (const c of outline)
    for (const s of c.scenes) {
      const paras = s.contentMd.split(/\n\s*\n/).filter((p) => re.test(p));
      if (paras.length) out.push(`[${c.title} / ${s.title}]\n${paras.join('\n\n')}`);
    }
  return out.join('\n\n') || NONE;
}

export type Rendered = { system: string; user: string; tokens: number; trimmed: string[]; warnings: string[] };

/**
 * Fills a prompt's placeholders from the book, then shortens the least important parts until it
 * fits the model's context. What was shortened is reported, never hidden.
 */
export async function renderPrompt(
  db: Db,
  book: Book,
  prompt: { key?: string; system: string; template: string },
  input: ContextInput,
  budgetTokens: number,
): Promise<Rendered> {
  const used = usedPlaceholders(prompt.system, prompt.template);
  const v: Record<string, string> = { book_title: book.title, instruction: input.instruction?.trim() ?? '' };
  const warnings: string[] = [];
  const outline = used.size ? await bookOutline(db, book.id) : [];
  const allScenes = outline.flatMap((c) => c.scenes.map((s) => ({ ...s, chapter: c })));
  const scene = input.sceneId ? allScenes.find((s) => s.id === input.sceneId) : undefined;
  if (input.sceneId && !scene) throw badRequest('That scene is not in this book.');
  const chapter = input.chapterId ? outline.find((c) => c.id === input.chapterId) : scene?.chapter;
  if (input.chapterId && !chapter) throw badRequest('That chapter is not in this book.');

  const text = input.sceneText ?? scene?.contentMd ?? '';
  const from = Math.max(0, Math.min(input.from ?? text.length, text.length));
  const to = Math.max(from, Math.min(input.to ?? from, text.length));
  v.selection = text.slice(from, to);
  v.before = text.slice(Math.max(0, from - 12_000), from) || NONE;
  v.after = text.slice(to, to + 3_000) || NONE;
  v.scene = text || '(empty)';
  v.scene_title = scene?.title ?? '';
  v.chapter_title = chapter?.title ?? '';
  if (used.has('chapter') && chapter)
    v.chapter = chapter.scenes.map((s) => `## ${s.title}\n\n${s.id === scene?.id ? text : s.contentMd}`).join('\n\n') || '(empty)';

  const needEntities = ['characters', 'codex', 'pov', 'entity', 'entity_fields', 'mentions'].some((k) => used.has(k));
  const ents = needEntities ? await bookEntities(db, book.id) : [];
  const aiEnts = ents.filter((e) => e.includeInAi);
  if (used.has('characters')) {
    const focus = [v.selection, text, used.has('chapter') ? (v.chapter ?? '') : ''].join('\n');
    const found = entitiesIn(focus, aiEnts);
    v.characters = found.map((e) => describeEntity(e)).join('\n') || NONE;
  }
  if (used.has('codex')) v.codex = aiEnts.map((e) => describeEntity(e, 500)).join('\n') || NONE;
  if (used.has('pov')) {
    const pov = scene?.povEntityId ? ents.find((e) => e.id === scene.povEntityId) : undefined;
    v.pov = pov ? describeEntity(pov, 400).slice(2) : 'not set';
  }
  if (used.has('knowledge')) {
    const k = await assembleKnowledge(db, book, input.pack);
    v.knowledge = k.empty ? '' : k.text;
    if (k.empty && (prompt.key === 'plot-holes' || prompt.key === 'arcs' || prompt.key === 'ask'))
      warnings.push('The knowledge tree is empty, so the model knows very little about the book. Build it from the AI tab first.');
  }
  if (used.has('previous') && scene) {
    const nodes = await db.select().from(knowledgeNodes).where(eq(knowledgeNodes.bookId, book.id));
    const byRef = new Map(nodes.map((n) => [`${n.kind}:${n.refId}`, n.summary]));
    const lines: string[] = [];
    for (const c of outline) {
      if (c.id === scene.chapter.id) {
        for (const s of c.scenes) {
          if (s.id === scene.id) break;
          const sum = byRef.get(`scene:${s.id}`) || s.synopsis;
          if (sum) lines.push(`${s.title}: ${sum}`);
        }
        break;
      }
      const sum = byRef.get(`chapter:${c.id}`);
      if (sum) lines.push(`${c.title}: ${sum}`);
    }
    v.previous = lines.join('\n') || NONE;
  } else v.previous = NONE;
  if (used.has('beats')) {
    const lines: string[] = [];
    if (scene?.synopsis) lines.push(`Synopsis: ${scene.synopsis}`);
    if (scene) {
      const ls = await db.select().from(links).where(and(eq(links.bookId, book.id), eq(links.toKind, 'scene'), eq(links.toId, scene.id), eq(links.fromKind, 'beat')));
      const ls2 = await db.select().from(links).where(and(eq(links.bookId, book.id), eq(links.fromKind, 'scene'), eq(links.fromId, scene.id), eq(links.toKind, 'beat')));
      const ids = [...ls.map((l) => l.fromId), ...ls2.map((l) => l.toId)];
      if (ids.length)
        for (const b of await db.select().from(beats).where(inArray(beats.id, ids)).orderBy(asc(beats.position)))
          lines.push(`- ${b.title}${b.notesMd.trim() ? `: ${b.notesMd.trim()}` : ''}`);
      const sf = (scene.fields as Record<string, Record<string, string>>)['scene-sequel'];
      if (sf) for (const [k, val] of Object.entries(sf)) if (val?.trim()) lines.push(`${k}: ${val.trim()}`);
    }
    v.beats = lines.join('\n') || NONE;
  }
  if (used.has('entity') || used.has('entity_fields') || used.has('mentions')) {
    const e = ents.find((x) => x.id === input.entityId);
    if (!e) throw badRequest('Pick a codex entry for this action.');
    v.entity = describeEntity(e, 4000).slice(2);
    const defs = ((e.typeFields as FieldDef[]) ?? []).filter((d) => (prompt.key === 'interview' ? d.group === 'Interview' : prompt.key === 'fill-sheet' ? d.group !== 'Interview' : true));
    v.entity_fields = defs.map((d) => `${d.key}: ${d.label}${d.kind === 'select' && d.options ? ` (one of: ${d.options.join(', ')})` : ''}${d.help ? ` — ${d.help}` : ''}`).join('\n') || NONE;
    v.mentions = mentionPassages(outline, e);
    if (v.mentions === NONE) warnings.push(`Nothing in the prose mentions ${e.name} yet, so answers will be guesses.`);
  }
  if (used.has('plan') || used.has('target')) {
    const [plan] = input.planId ? await db.select().from(plans).where(and(eq(plans.id, input.planId), eq(plans.bookId, book.id))) : [];
    if (!plan) throw badRequest('Pick a plan to convert.');
    const src = templateByKey(plan.templateKey);
    const lines = [`${plan.title} (${src?.name ?? 'custom beats'})`];
    const bs = await db.select().from(beats).where(eq(beats.planId, plan.id)).orderBy(asc(beats.position));
    for (const b of bs) lines.push(`- ${b.title}: ${b.notesMd.trim() || '(no notes)'}`);
    const steps = (plan.data as { steps?: Record<string, string> }).steps ?? {};
    if (src?.shape === 'steps') for (const s of src.steps) lines.push(`- ${s.title}: ${steps[s.key]?.trim() || '(empty)'}`);
    v.plan = lines.join('\n');
    const tgt = input.targetTemplate ? templateByKey(input.targetTemplate) : undefined;
    if (!tgt || tgt.shape === 'scene_fields') throw badRequest('Pick a beat or step method to convert to.');
    const items = tgt.shape === 'beats' ? tgt.beats : tgt.steps;
    v.target = `${tgt.name}\n${items.map((i) => `- key "${i.key}": ${i.title} — ${i.description}`).join('\n')}`;
  }
  if (used.has('selection') && !v.selection.trim()) throw badRequest('Select some text in the editor first.', 'no_selection');

  // Fit the budget.
  const trimmed: string[] = [];
  const render = () => ({ system: fill(prompt.system, v), user: fill(prompt.template, v) });
  let r = render();
  let tokens = estimateTokens(r.system + r.user);
  for (const key of TRIMMABLE) {
    if (tokens <= budgetTokens) break;
    if (!used.has(key) || !v[key] || v[key] === NONE) continue;
    const over = (tokens - budgetTokens) * 4 + 400;
    const cur = v[key]!;
    const keep = Math.max(0, cur.length - over);
    v[key] = keep < 200 ? '(left out to fit the model)' : KEEP_TAIL.has(key) ? `[…] ${cur.slice(cur.length - keep)}` : `${cur.slice(0, keep)} […]`;
    trimmed.push(key);
    r = render();
    tokens = estimateTokens(r.system + r.user);
  }
  if (tokens > budgetTokens)
    throw badRequest(`This is about ${tokens.toLocaleString('en')} tokens, more than this model's limit of ${budgetTokens.toLocaleString('en')}. Select less text or raise the context size in your AI settings.`, 'too_long');
  return { ...r, tokens, trimmed, warnings };
}
