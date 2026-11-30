import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { useMemo, type MouseEvent } from 'react';
import { useNavigate } from 'react-router';
import { WIKILINK_RE, type NameIndex } from '../lib/names';

marked.setOptions({ gfm: true, breaks: false });

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Turns [[links]] into links to codex entries (or a dashed span when there is no entry yet). */
export function renderWikilinks(md: string, names?: NameIndex, bookId?: string): string {
  if (!names || !bookId) return md.replace(WIKILINK_RE, (_m, t: string, shown?: string) => esc((shown?.trim() || t).trim()));
  return md.replace(WIKILINK_RE, (_m, target: string, shown?: string) => {
    const text = esc((shown?.trim() || target).trim());
    const e = names.get(target);
    return e ? `<a class="wikilink" href="/books/${bookId}/plan/codex/${e.id}">${text}</a>` : `<span class="wikilink-missing">${text}</span>`;
  });
}

export function markdownHtml(text: string, names?: NameIndex, bookId?: string) {
  return DOMPurify.sanitize(marked.parse(renderWikilinks(text, names, bookId), { async: false }) as string);
}

export function Preview({ text, names, bookId }: { text: string; names?: NameIndex; bookId?: string }) {
  const html = useMemo(() => markdownHtml(text, names, bookId), [text, names, bookId]);
  const navigate = useNavigate();
  const onClick = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a.wikilink') as HTMLAnchorElement | null;
    if (!a || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    navigate(new URL(a.href).pathname);
  };
  return (
    <div className="h-full overflow-auto">
      <article className="prose-sw mx-auto max-w-[42rem] px-5 pt-10 pb-[40vh]" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
