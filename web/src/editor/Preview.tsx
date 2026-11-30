import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { useMemo } from 'react';

marked.setOptions({ gfm: true, breaks: false });

export function Preview({ text }: { text: string }) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(text, { async: false }) as string), [text]);
  return (
    <div className="h-full overflow-auto">
      <article className="prose-sw mx-auto max-w-[42rem] px-5 pt-10 pb-[40vh]" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
