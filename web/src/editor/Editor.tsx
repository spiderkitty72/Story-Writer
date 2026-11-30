import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState } from '@codemirror/state';
import { drawSelection, EditorView, keymap, placeholder } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { insertBlock, insertLink, toggleLinePrefix, toggleWrap } from './commands';
import { wikilinkExtension, type WikiHandlers } from './wikilinks';
import type { NameIndex } from '../lib/names';
import type { Entity, EntityType } from '../lib/types';

const highlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: '1.6em', fontWeight: '700', fontFamily: 'var(--font-serif)' },
  { tag: t.heading2, fontSize: '1.35em', fontWeight: '700', fontFamily: 'var(--font-serif)' },
  { tag: t.heading3, fontSize: '1.15em', fontWeight: '700' },
  { tag: [t.heading4, t.heading5, t.heading6], fontWeight: '700' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.quote, color: 'var(--muted)', fontStyle: 'italic' },
  { tag: [t.link, t.url], color: 'var(--accent)' },
  { tag: t.monospace, fontFamily: 'var(--font-mono)', fontSize: '0.9em' },
  // The Markdown syntax characters themselves (#, *, >, etc.) fade back so the prose reads clean.
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: 'var(--muted)', opacity: '0.55' },
  { tag: t.list, color: 'var(--accent)' },
]);

const theme = EditorView.theme({
  '&': { color: 'var(--text)', backgroundColor: 'transparent', fontSize: 'var(--editor-size, 19px)', height: '100%' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-serif)', lineHeight: '1.75', overflow: 'auto' },
  '.cm-content': {
    maxWidth: '42rem',
    margin: '0 auto',
    padding: '2.5rem 1.25rem 40vh',
    caretColor: 'var(--accent)',
  },
  '.cm-line': { padding: '0' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'var(--accent-soft) !important' },
  '.cm-selectionMatch': { backgroundColor: 'var(--accent-soft)' },
  '.cm-searchMatch': { backgroundColor: 'rgb(250 204 21 / 0.35)', borderRadius: '2px' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'rgb(250 204 21 / 0.7)' },
  '.cm-placeholder': { color: 'var(--muted)', fontStyle: 'italic' },
  '.cm-panels': { backgroundColor: 'var(--surface)', color: 'var(--text)', borderColor: 'var(--border)' },
  '.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-search': { fontFamily: 'var(--font-sans)', fontSize: '14px', padding: '8px 12px', display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' },
  '.cm-search input, .cm-search button': { fontFamily: 'var(--font-sans)', fontSize: '14px' },
  '.cm-textfield': { backgroundColor: 'var(--bg)', border: '1px solid var(--border)', borderRadius: '6px', padding: '4px 8px', color: 'var(--text)' },
  '.cm-button': { backgroundImage: 'none', backgroundColor: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: '6px', color: 'var(--text)', padding: '4px 10px' },
  '.cm-search label': { display: 'inline-flex', gap: '4px', alignItems: 'center' },
  '.cm-search [name=close]': { fontSize: '20px', color: 'var(--muted)' },
  '.cm-wikilink': { color: 'var(--accent)', textDecoration: 'underline', textDecorationStyle: 'dotted', textUnderlineOffset: '3px', cursor: 'pointer' },
  '.cm-wikilink-missing': { color: 'var(--muted)', textDecorationStyle: 'dashed' },
  '.cm-tooltip': { backgroundColor: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: '10px', boxShadow: 'var(--shadow)', fontFamily: 'var(--font-sans)' },
  '.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--font-sans)', fontSize: '14px', maxHeight: '16em' },
  '.cm-tooltip-autocomplete > ul > li': { padding: '4px 10px !important' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--accent-soft)', color: 'var(--text)' },
  '.cm-completionDetail': { color: 'var(--muted)', fontStyle: 'normal', marginLeft: '8px' },
  '.cm-completionInfo': { backgroundColor: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '8px', padding: '6px 10px', maxWidth: '18rem', fontSize: '13px' },
});

export type EditorHandle = {
  view: () => EditorView | null;
  setText: (text: string) => void;
  wrap: (marker: string) => void;
  prefix: (p: string) => void;
  block: (text: string) => void;
  link: () => void;
  undo: () => void;
  redo: () => void;
  find: () => void;
  focus: () => void;
  replaceRange: (from: number, to: number, text: string) => void;
  selection: () => string;
};

export type EditorCodex = { names: NameIndex; types: EntityType[]; entities: Entity[] };

type Props = {
  initialText: string;
  readOnly?: boolean;
  onChange: (text: string) => void;
  initialSelection?: { from: number; to: number };
  /** Codex entries for [[link]] highlighting, autocomplete, hover cards and right-click. */
  codex?: EditorCodex;
  handlers?: WikiHandlers;
  ariaLabel?: string;
  placeholderText?: string;
};

export const Editor = forwardRef<EditorHandle, Props>(function Editor({ initialText, readOnly, onChange, initialSelection, codex, handlers, ariaLabel = 'Scene text', placeholderText = 'Start writing…' }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const ro = useRef(new Compartment());
  const wiki = useRef(new Compartment());
  const handlersRef = useRef<WikiHandlers>(handlers ?? {});
  handlersRef.current = handlers ?? {};
  const wikiExt = () => (codex ? wikilinkExtension(codex.names, codex.types, codex.entities, handlersRef) : []);
  // Set while we replace the doc programmatically, so it isn't reported as a user edit.
  const silent = useRef(false);

  useEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: initialText,
        selection: initialSelection ? { anchor: initialSelection.from, head: initialSelection.to } : undefined,
        extensions: [
          history(),
          drawSelection(),
          EditorView.lineWrapping,
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(highlight),
          highlightSelectionMatches(),
          search({ top: true }),
          placeholder(placeholderText),
          wiki.current.of(wikiExt()),
          keymap.of([
            { key: 'Mod-b', run: (v) => toggleWrap(v, '**') },
            { key: 'Mod-i', run: (v) => toggleWrap(v, '*') },
            { key: 'Mod-k', run: insertLink },
            ...searchKeymap,
            ...historyKeymap,
            ...defaultKeymap,
            indentWithTab,
          ]),
          theme,
          ro.current.of([EditorState.readOnly.of(!!readOnly), EditorView.editable.of(!readOnly)]),
          EditorView.contentAttributes.of({ spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences', 'aria-label': ariaLabel }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !silent.current) onChangeRef.current(u.state.doc.toString());
          }),
        ],
      }),
    });
    viewRef.current = view;
    if (initialSelection) view.dispatch({ effects: EditorView.scrollIntoView(initialSelection.from, { y: 'center' }) });
    return () => view.destroy();
    // The editor is created once per scene; the parent remounts it with a key when the scene changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: ro.current.reconfigure([EditorState.readOnly.of(!!readOnly), EditorView.editable.of(!readOnly)]) });
  }, [readOnly]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: wiki.current.reconfigure(wikiExt()) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codex?.names, codex?.types, codex?.entities]);

  useImperativeHandle(ref, () => ({
    view: () => viewRef.current,
    setText: (text) => {
      const v = viewRef.current;
      if (!v || v.state.doc.toString() === text) return;
      silent.current = true;
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
      silent.current = false;
    },
    wrap: (m) => viewRef.current && toggleWrap(viewRef.current, m),
    prefix: (p) => viewRef.current && toggleLinePrefix(viewRef.current, p),
    block: (text) => viewRef.current && insertBlock(viewRef.current, text),
    link: () => viewRef.current && insertLink(viewRef.current),
    undo: () => viewRef.current && undo(viewRef.current),
    redo: () => viewRef.current && redo(viewRef.current),
    find: () => viewRef.current && openSearchPanel(viewRef.current),
    focus: () => viewRef.current?.focus(),
    replaceRange: (from, to, text) => {
      const v = viewRef.current;
      if (!v) return;
      v.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input' });
      v.focus();
    },
    selection: () => {
      const v = viewRef.current;
      if (!v) return '';
      const r = v.state.selection.main;
      return v.state.sliceDoc(r.from, r.to);
    },
  }));

  return <div ref={host} className="h-full min-h-0" />;
});
