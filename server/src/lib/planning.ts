import { and, asc, eq, inArray, or } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { beats, chapters, entities, entityTypes, links, notes, plans, scenes, timelineEvents } from '../db/schema.js';
import { badRequest } from './http.js';
import { ENTITY_TYPES } from './templates.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type DbLike = Db | Tx;

export const LINK_KINDS = ['entity', 'scene', 'chapter', 'beat', 'note', 'event'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

/** Gives a book editable copies of the built-in codex types, if it has none yet. */
export async function ensureEntityTypes(db: DbLike, bookId: string) {
  const existing = await db.select({ id: entityTypes.id }).from(entityTypes).where(eq(entityTypes.bookId, bookId)).limit(1);
  if (existing.length) return;
  await db.insert(entityTypes).values(ENTITY_TYPES.map((t, i) => ({ bookId, key: t.key, name: t.name, icon: t.icon, fields: t.fields, position: i })));
}

// ---------------------------------------------------------------- [[Wikilinks]]

/** [[Name]] or [[Name|shown text]]. */
export const WIKILINK_RE = /\[\[([^[\]|\n]{1,200})(?:\|([^[\]\n]{0,200}))?\]\]/g;

/** For export: [[Name|text]] becomes "text" and [[Name]] becomes "Name". */
export function stripWikilinks(md: string): string {
  return md.replace(WIKILINK_RE, (_m, target: string, shown?: string) => (shown?.trim() ? shown : target).trim());
}

export const norm = (s: string) => s.trim().toLocaleLowerCase();

/** Every wikilink target in a text, normalized, with counts. */
export function wikilinkTargets(md: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of md.matchAll(WIKILINK_RE)) {
    const k = norm(m[1]!);
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

// ---------------------------------------------------------------- Links

/** Checks that a thing of this kind exists in this book. */
export async function assertInBook(db: DbLike, bookId: string, kind: LinkKind, id: string) {
  const table = { entity: entities, scene: scenes, chapter: chapters, beat: beats, note: notes, event: timelineEvents }[kind];
  const [row] = await db
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.id, id), eq(table.bookId, bookId)));
  if (!row) throw badRequest(`That ${kind} is not in this book.`, 'bad_link');
}

export async function deleteLinksFor(db: DbLike, ids: string[]) {
  if (!ids.length) return;
  await db.delete(links).where(or(inArray(links.fromId, ids), inArray(links.toId, ids)));
}

export type LinkRef = { kind: LinkKind; id: string; title: string; sub: string };

/** Looks up display titles for things in a book. Missing ones (deleted) are left out. */
export async function describe(db: DbLike, bookId: string, refs: { kind: string; id: string }[]): Promise<Map<string, LinkRef>> {
  const ids = (k: string) => [...new Set(refs.filter((r) => r.kind === k).map((r) => r.id))];
  const out = new Map<string, LinkRef>();
  const put = (kind: LinkKind, id: string, title: string, sub: string) => out.set(`${kind}:${id}`, { kind, id, title, sub });
  const e = ids('entity');
  if (e.length)
    for (const r of await db
      .select({ id: entities.id, name: entities.name, type: entityTypes.name })
      .from(entities)
      .innerJoin(entityTypes, eq(entityTypes.id, entities.typeId))
      .where(and(eq(entities.bookId, bookId), inArray(entities.id, e))))
      put('entity', r.id, r.name, r.type);
  const s = ids('scene');
  if (s.length)
    for (const r of await db
      .select({ id: scenes.id, title: scenes.title, ch: chapters.title })
      .from(scenes)
      .innerJoin(chapters, eq(chapters.id, scenes.chapterId))
      .where(and(eq(scenes.bookId, bookId), inArray(scenes.id, s))))
      put('scene', r.id, r.title, r.ch);
  const c = ids('chapter');
  if (c.length)
    for (const r of await db.select().from(chapters).where(and(eq(chapters.bookId, bookId), inArray(chapters.id, c)))) put('chapter', r.id, r.title, 'Chapter');
  const bt = ids('beat');
  if (bt.length)
    for (const r of await db
      .select({ id: beats.id, title: beats.title, plan: plans.title })
      .from(beats)
      .innerJoin(plans, eq(plans.id, beats.planId))
      .where(and(eq(beats.bookId, bookId), inArray(beats.id, bt))))
      put('beat', r.id, r.title, r.plan);
  const n = ids('note');
  if (n.length) for (const r of await db.select().from(notes).where(and(eq(notes.bookId, bookId), inArray(notes.id, n)))) put('note', r.id, r.title, 'Note');
  const ev = ids('event');
  if (ev.length)
    for (const r of await db.select().from(timelineEvents).where(and(eq(timelineEvents.bookId, bookId), inArray(timelineEvents.id, ev))))
      put('event', r.id, r.title, 'Timeline');
  return out;
}

/** All links touching one thing, each with the thing on the other end described. */
export async function linksFor(db: DbLike, bookId: string, id: string) {
  const rows = await db
    .select()
    .from(links)
    .where(and(eq(links.bookId, bookId), or(eq(links.fromId, id), eq(links.toId, id))))
    .orderBy(asc(links.createdAt));
  const others = rows.map((l) => (l.fromId === id ? { kind: l.toKind, id: l.toId } : { kind: l.fromKind, id: l.fromId }));
  const info = await describe(db, bookId, others);
  return rows.flatMap((l, i) => {
    const o = info.get(`${others[i]!.kind}:${others[i]!.id}`);
    return o ? [{ id: l.id, label: l.label, direction: l.fromId === id ? ('out' as const) : ('in' as const), other: o }] : [];
  });
}
