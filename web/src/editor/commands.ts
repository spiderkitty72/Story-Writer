import { EditorSelection, type ChangeSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/** Wrap (or unwrap) each selection in a marker like ** or _. */
export function toggleWrap(view: EditorView, marker: string): boolean {
  const { state } = view;
  const tr = state.changeByRange((range) => {
    const before = state.sliceDoc(range.from - marker.length, range.from);
    const after = state.sliceDoc(range.to, range.to + marker.length);
    if (before === marker && after === marker) {
      return {
        changes: [
          { from: range.from - marker.length, to: range.from },
          { from: range.to, to: range.to + marker.length },
        ],
        range: EditorSelection.range(range.from - marker.length, range.to - marker.length),
      };
    }
    return {
      changes: [
        { from: range.from, insert: marker },
        { from: range.to, insert: marker },
      ],
      range: EditorSelection.range(range.from + marker.length, range.to + marker.length),
    };
  });
  view.dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input' }));
  view.focus();
  return true;
}

/** Toggle a line prefix (e.g. "# ", "> ", "- ") on every selected line. Headings replace each other. */
export function toggleLinePrefix(view: EditorView, prefix: string): boolean {
  const { state } = view;
  const changes: ChangeSpec[] = [];
  const seen = new Set<number>();
  for (const r of state.selection.ranges) {
    for (let pos = r.from; pos <= r.to; ) {
      const line = state.doc.lineAt(pos);
      if (!seen.has(line.number)) {
        seen.add(line.number);
        const existing = /^(#{1,6} |> |- |\d+\. )/.exec(line.text)?.[0] ?? '';
        if (existing === prefix) changes.push({ from: line.from, to: line.from + existing.length });
        else changes.push({ from: line.from, to: line.from + existing.length, insert: prefix });
      }
      pos = line.to + 1;
    }
  }
  view.dispatch({ changes, userEvent: 'input' });
  view.focus();
  return true;
}

export function insertBlock(view: EditorView, text: string): boolean {
  const { state } = view;
  const pos = state.selection.main.to;
  const line = state.doc.lineAt(pos);
  const insert = `${line.length ? '\n\n' : ''}${text}\n\n`;
  const at = line.length ? line.to : pos;
  view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, scrollIntoView: true, userEvent: 'input' });
  view.focus();
  return true;
}

export function insertLink(view: EditorView): boolean {
  const { state } = view;
  const r = state.selection.main;
  const label = state.sliceDoc(r.from, r.to) || 'link text';
  const insert = `[${label}](https://)`;
  view.dispatch({
    changes: { from: r.from, to: r.to, insert },
    selection: { anchor: r.from + label.length + 3, head: r.from + insert.length - 1 },
    userEvent: 'input',
  });
  view.focus();
  return true;
}
