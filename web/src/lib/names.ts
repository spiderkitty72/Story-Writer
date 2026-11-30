import type { Entity } from './types';

/** [[Name]] or [[Name|shown text]] (same rule as the server). */
export const WIKILINK_RE = /\[\[([^[\]|\n]{1,200})(?:\|([^[\]\n]{0,200}))?\]\]/g;

export const norm = (s: string) => s.trim().toLocaleLowerCase();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export type NameHit = { entity: Entity; from: number; to: number; link: boolean };

export type NameIndex = {
  get: (name: string) => Entity | undefined;
  /** Every plain-text mention of an entry's name or alias (whole words, longest name first). */
  plain: RegExp | null;
  /** The [[link]] or plain name covering `pos` in `text`, if any. */
  at: (text: string, pos: number) => NameHit | null;
};

export function buildNameIndex(entities: Entity[]): NameIndex {
  const map = new Map<string, Entity>();
  for (const e of entities) {
    for (const n of [e.name, ...e.aliases]) {
      const k = norm(n);
      if (k && !map.has(k)) map.set(k, e);
    }
  }
  const keys = [...map.keys()].filter((k) => k.length >= 2).sort((a, b) => b.length - a.length);
  const plain = keys.length ? new RegExp(`(?<![\\p{L}\\p{N}_])(?:${keys.map(escapeRe).join('|')})(?![\\p{L}\\p{N}_])`, 'giu') : null;
  const get = (name: string) => map.get(norm(name));
  return {
    get,
    plain,
    at(text, pos) {
      for (const m of text.matchAll(WIKILINK_RE)) {
        const from = m.index!;
        const to = from + m[0].length;
        if (pos >= from && pos <= to) {
          const e = get(m[1]!);
          return e ? { entity: e, from, to, link: true } : null;
        }
        if (from > pos) break;
      }
      if (!plain) return null;
      plain.lastIndex = 0;
      for (const m of text.matchAll(plain)) {
        const from = m.index!;
        const to = from + m[0].length;
        if (pos >= from && pos <= to) {
          const e = get(m[0]);
          return e ? { entity: e, from, to, link: false } : null;
        }
        if (from > pos) break;
      }
      return null;
    },
  };
}

/** Distinct entries linked with [[...]] in a text, in order of first appearance. */
export function linkedEntities(text: string, names: NameIndex): Entity[] {
  const seen = new Set<string>();
  const out: Entity[] = [];
  for (const m of text.matchAll(WIKILINK_RE)) {
    const e = names.get(m[1]!);
    if (e && !seen.has(e.id)) {
      seen.add(e.id);
      out.push(e);
    }
  }
  return out;
}
