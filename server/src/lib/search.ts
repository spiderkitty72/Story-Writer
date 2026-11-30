import { badRequest } from './http.js';

export type SearchOptions = { query: string; caseSensitive?: boolean; wholeWord?: boolean; regex?: boolean };

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Builds the matcher for find/replace. Whole-word works for any language (Unicode letters). */
export function buildPattern(o: SearchOptions): RegExp {
  if (!o.query) throw badRequest('Enter something to search for.', 'empty');
  let source = o.regex ? o.query : escapeRegex(o.query);
  if (o.wholeWord) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  try {
    const re = new RegExp(source, `gu${o.caseSensitive ? '' : 'i'}`);
    if (re.test('')) throw badRequest('That pattern matches empty text. Make it more specific.', 'empty_match');
    re.lastIndex = 0;
    return re;
  } catch (err) {
    if (err instanceof SyntaxError) throw badRequest(`That regular expression is not valid: ${err.message}`, 'bad_regex');
    throw err;
  }
}

export type Match = { index: number; length: number; before: string; match: string; after: string };

export function findMatches(text: string, re: RegExp, limit: number): Match[] {
  const out: Match[] = [];
  re.lastIndex = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    out.push({
      index: i,
      length: m[0].length,
      before: text.slice(Math.max(0, i - 60), i).replace(/^\S*\s/, ''),
      match: m[0],
      after: text.slice(i + m[0].length, i + m[0].length + 60).replace(/\s\S*$/, ''),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** In plain-text mode `$` in the replacement is literal; in regex mode $&, $1.. and $<name> refer to the match. */
export function replaceAll(text: string, re: RegExp, replacement: string, regex: boolean): { text: string; count: number } {
  let count = 0;
  re.lastIndex = 0;
  const out = text.replace(re, (...args: unknown[]) => {
    count++;
    if (!regex) return replacement;
    const hasGroups = typeof args[args.length - 1] === 'object' && args[args.length - 1] !== null;
    const groups = (hasGroups ? args[args.length - 1] : {}) as Record<string, string | undefined>;
    const captures = args.slice(1, hasGroups ? -3 : -2) as (string | undefined)[];
    return expand(replacement, args[0] as string, captures, groups);
  });
  return { text: out, count };
}

function expand(tpl: string, match: string, captures: (string | undefined)[], groups: Record<string, string | undefined>): string {
  return tpl.replace(/\$(\$|&|<([^>]+)>|(\d{1,2}))/g, (whole, tok: string, name?: string, num?: string) => {
    if (tok === '$') return '$';
    if (tok === '&') return match;
    if (name !== undefined) return groups[name] ?? '';
    const n = Number(num);
    if (n >= 1 && n <= captures.length) return captures[n - 1] ?? '';
    return whole;
  });
}
