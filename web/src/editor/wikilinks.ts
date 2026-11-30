import { autocompletion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { type Extension, RangeSetBuilder } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, hoverTooltip, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { WIKILINK_RE, type NameHit, type NameIndex } from '../lib/names';
import { assetUrl, type Entity, type EntityType } from '../lib/types';

export type EntityMenuEvent = { hit: NameHit; x: number; y: number };
export type WikiHandlers = {
  /** Right-click (or long-press / tap on a link on touch screens) on an entry's name. */
  onEntityMenu?: (e: EntityMenuEvent) => void;
  /** Ctrl/Cmd-click on a [[link]]. */
  onOpenEntity?: (entity: Entity) => void;
};

const linkMark = Decoration.mark({ class: 'cm-wikilink' });
const missingMark = Decoration.mark({ class: 'cm-wikilink cm-wikilink-missing', attributes: { title: 'No codex entry with this name yet' } });

function decorate(view: EditorView, names: NameIndex): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    const text = view.state.doc.sliceString(from, to);
    for (const m of text.matchAll(WIKILINK_RE)) {
      const start = from + m.index!;
      b.add(start, start + m[0].length, names.get(m[1]!) ? linkMark : missingMark);
    }
  }
  return b.finish();
}

function hitAt(view: EditorView, names: NameIndex, pos: number): NameHit | null {
  const line = view.state.doc.lineAt(pos);
  const h = names.at(line.text, pos - line.from);
  return h ? { ...h, from: h.from + line.from, to: h.to + line.from } : null;
}

/** Builds the small card shown on hover. Plain DOM because CodeMirror owns tooltips. */
function card(entity: Entity, type: EntityType | undefined): HTMLElement {
  const el = document.createElement('div');
  el.className = 'sw-entity-card';
  if (entity.imageId) {
    const img = document.createElement('img');
    img.src = assetUrl(entity.imageId);
    img.alt = '';
    el.appendChild(img);
  }
  const body = document.createElement('div');
  const name = document.createElement('div');
  name.className = 'sw-entity-card-name';
  name.textContent = entity.name;
  const kind = document.createElement('div');
  kind.className = 'sw-entity-card-type';
  kind.textContent = type?.name ?? '';
  body.append(name, kind);
  if (entity.summary) {
    const p = document.createElement('p');
    p.textContent = entity.summary.length > 220 ? entity.summary.slice(0, 220) + '…' : entity.summary;
    body.appendChild(p);
  }
  const hint = document.createElement('div');
  hint.className = 'sw-entity-card-hint';
  hint.textContent = 'Right-click for options · Ctrl/⌘-click to open';
  body.appendChild(hint);
  el.appendChild(body);
  return el;
}

export function wikilinkExtension(names: NameIndex, types: EntityType[], entities: Entity[], handlers: { current: WikiHandlers }): Extension {
  const typeOf = (e: Entity) => types.find((t) => t.id === e.typeId);
  let lastTouch = 0;

  const highlighter = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = decorate(view, names);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged) this.decorations = decorate(u.view, names);
      }
    },
    { decorations: (v) => v.decorations },
  );

  const complete = (ctx: CompletionContext): CompletionResult | null => {
    const m = ctx.matchBefore(/\[\[[^[\]|\n]*$/);
    if (!m) return null;
    const after = ctx.state.sliceDoc(ctx.pos, ctx.pos + 2);
    const options = entities.flatMap((e) => {
      const t = typeOf(e)?.name ?? '';
      return [e.name, ...e.aliases].map((n, i) => ({
        label: n,
        detail: i === 0 ? t : `${t} · ${e.name}`,
        info: e.summary || undefined,
        apply: after === ']]' ? n : `${n}]]`,
        boost: i === 0 ? 1 : 0,
      }));
    });
    return { from: m.from + 2, options, validFor: /^[^[\]|\n]*$/ };
  };

  const hover = hoverTooltip(
    (view, pos) => {
      const h = hitAt(view, names, pos);
      if (!h || !h.link) return null;
      return { pos: h.from, end: h.to, above: true, create: () => ({ dom: card(h.entity, typeOf(h.entity)) }) };
    },
    { hoverTime: 350 },
  );

  const events = EditorView.domEventHandlers({
    touchstart() {
      lastTouch = Date.now();
      return false;
    },
    contextmenu(e, view) {
      if (e.shiftKey || !handlers.current.onEntityMenu) return false;
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos == null) return false;
      const h = hitAt(view, names, pos);
      if (!h) return false;
      e.preventDefault();
      handlers.current.onEntityMenu({ hit: h, x: e.clientX, y: e.clientY });
      return true;
    },
    click(e, view) {
      const touch = Date.now() - lastTouch < 800;
      if (!touch && !(e.metaKey || e.ctrlKey)) return false;
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos == null) return false;
      const h = hitAt(view, names, pos);
      if (!h || !h.link) return false;
      if (touch) {
        // On phones a tap on a [[link]] opens the same menu as a right-click (iOS has no long-press menu event).
        handlers.current.onEntityMenu?.({ hit: h, x: e.clientX, y: e.clientY });
        return false;
      }
      e.preventDefault();
      handlers.current.onOpenEntity?.(h.entity);
      return true;
    },
  });

  return [highlighter, autocompletion({ override: [complete], icons: false }), hover, events];
}
