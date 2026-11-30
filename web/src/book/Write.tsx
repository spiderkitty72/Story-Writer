import {
  Bold,
  Check,
  CloudOff,
  Eye,
  Heading1,
  Heading2,
  History,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Maximize2,
  Minimize2,
  PanelRight,
  Quote,
  Redo2,
  Search,
  SeparatorHorizontal,
  Sparkles,
  Strikethrough,
  TriangleAlert,
  Undo2,
  UserPlus,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { WIKILINK_RE, type NameHit } from '../lib/names';
import { EntityMenu, entityPath, NewEntityModal } from './codexWidgets';
import { EntityPeek, SceneContext } from './SceneContext';
import { ApiError, get, patch, post } from '../api';
import { Select, TextArea } from '../components/menu';
import { Alert, Button, cx, Modal, Spinner } from '../components/ui';
import { Editor, type EditorHandle } from '../editor/Editor';
import { Preview } from '../editor/Preview';
import { countWords, fmt, STATUSES, timeAgo, type Scene } from '../lib/types';
import { useBook } from './context';
import { AiPanel, type EditorAccess } from '../ai/AiPanel';
import { useMediaQuery } from '../components/menu';
import { useSceneDoc, type SaveState } from './useSceneDoc';

export function WritePage({ focus, setFocus, showInspector, setShowInspector }: { focus: boolean; setFocus: (v: boolean) => void; showInspector: boolean; setShowInspector: (v: boolean) => void }) {
  const { sceneId } = useParams();
  return <SceneEditor key={sceneId} sceneId={sceneId!} focus={focus} setFocus={setFocus} showInspector={showInspector} setShowInspector={setShowInspector} />;
}

function SceneEditor({
  sceneId,
  focus,
  setFocus,
  showInspector,
  setShowInspector,
}: {
  sceneId: string;
  focus: boolean;
  setFocus: (v: boolean) => void;
  showInspector: boolean;
  setShowInspector: (v: boolean) => void;
}) {
  const { canEdit, patchScene, setLiveWords, chapters, names, types, entities, book, setPeek } = useBook();
  const navigate = useNavigate();
  const codex = useMemo(() => ({ names, types, entities }), [names, types, entities]);
  const [menu, setMenu] = useState<{ hit: NameHit; x: number; y: number } | null>(null);
  const [newEntry, setNewEntry] = useState<{ name: string; from: number; to: number } | null>(null);
  const handlers = useMemo(
    () => ({
      onEntityMenu: (e: { hit: NameHit; x: number; y: number }) => setMenu(e),
      onOpenEntity: (e: { id: string }) => navigate(entityPath(book.id, e.id)),
    }),
    [navigate, book.id],
  );
  const doc = useSceneDoc(sceneId, !canEdit, (s) => patchScene(s.id, s));
  const editor = useRef<EditorHandle>(null);
  const [preview, setPreview] = useState(false);
  const [history, setHistory] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const roomy = useMediaQuery('(min-width: 1024px)');
  const editorAccess = useMemo<EditorAccess>(
    () => ({
      snapshot: () => {
        const v = editor.current?.view();
        if (!v) return null;
        const r = v.state.selection.main;
        return { text: v.state.doc.toString(), from: r.from, to: r.to };
      },
      replace: (from, to, text) => editor.current?.replaceRange(from, to, text),
    }),
    [],
  );
  const location = useLocation();
  const select = (location.state as { select?: { from: number; to: number } } | null)?.select;

  const outline = chapters.flatMap((c) => c.scenes.map((s) => ({ ...s, chapterTitle: c.title, chapterId: c.id }))).find((s) => s.id === sceneId);
  const words = countWords(doc.text);
  useEffect(() => setLiveWords(sceneId, words), [sceneId, words, setLiveWords]);

  if (doc.state === 'loading') {
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <Spinner />
      </div>
    );
  }
  if (doc.state === 'error' && !doc.scene && !doc.text) return <div className="p-6"><Alert>{doc.error}</Alert></div>;

  const tb = (label: string, icon: ReactNode, fn: () => void, extra?: string) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={fn}
      className={cx('flex size-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-text', extra)}
    >
      {icon}
    </button>
  );
  const ed = () => editor.current;
  const toggleLink = (hit: NameHit) => {
    const slice = doc.text.slice(hit.from, hit.to);
    if (hit.link) {
      WIKILINK_RE.lastIndex = 0;
      const m = WIKILINK_RE.exec(slice);
      ed()?.replaceRange(hit.from, hit.to, (m?.[2]?.trim() || m?.[1] || slice).trim());
    } else {
      ed()?.replaceRange(hit.from, hit.to, `[[${slice}]]`);
    }
  };
  const addToCodex = () => {
    const v = ed()?.view();
    const r = v?.state.selection.main;
    const text = r ? v!.state.sliceDoc(r.from, r.to).trim() : '';
    setNewEntry({ name: text.length <= 200 && !text.includes('\n') ? text : '', from: r?.from ?? 0, to: r?.to ?? 0 });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Toolbar */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-border bg-surface/80 px-2 py-1.5 [scrollbar-width:none]">
        {canEdit && !preview && (
          <>
            {tb('Bold (Ctrl+B)', <Bold className="size-[18px]" />, () => ed()?.wrap('**'))}
            {tb('Italic (Ctrl+I)', <Italic className="size-[18px]" />, () => ed()?.wrap('*'))}
            {tb('Strikethrough', <Strikethrough className="size-[18px]" />, () => ed()?.wrap('~~'))}
            {tb('Heading', <Heading1 className="size-[18px]" />, () => ed()?.prefix('# '))}
            {tb('Subheading', <Heading2 className="size-[18px]" />, () => ed()?.prefix('## '))}
            {tb('Quote', <Quote className="size-[18px]" />, () => ed()?.prefix('> '))}
            {tb('Bulleted list', <List className="size-[18px]" />, () => ed()?.prefix('- '))}
            {tb('Numbered list', <ListOrdered className="size-[18px]" />, () => ed()?.prefix('1. '))}
            {tb('Link (Ctrl+K)', <Link2 className="size-[18px]" />, () => ed()?.link())}
            {tb('Scene break', <SeparatorHorizontal className="size-[18px]" />, () => ed()?.block('* * *'))}
            <span className="mx-1 h-6 w-px shrink-0 bg-border" />
            {tb('Undo', <Undo2 className="size-[18px]" />, () => ed()?.undo())}
            {tb('Redo', <Redo2 className="size-[18px]" />, () => ed()?.redo())}
            {tb('Find in scene (Ctrl+F)', <Search className="size-[18px]" />, () => ed()?.find())}
            <span className="mx-1 h-6 w-px shrink-0 bg-border" />
            {tb('Add to codex (select a name first)', <UserPlus className="size-[18px]" />, addToCodex)}
          </>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1 pl-2">
          {tb(preview ? 'Back to editing' : 'Preview', <Eye className="size-[18px]" />, () => setPreview((p) => !p), preview ? 'bg-accent-soft text-accent' : '')}
          {tb('AI', <Sparkles className="size-[18px]" />, () => setAiOpen((o) => !o), aiOpen ? 'bg-accent-soft text-accent' : '')}
          {tb('History', <History className="size-[18px]" />, () => setHistory(true))}
          {tb(focus ? 'Exit focus mode' : 'Focus mode', focus ? <Minimize2 className="size-[18px]" /> : <Maximize2 className="size-[18px]" />, () => setFocus(!focus), 'hidden md:flex')}
          {tb('Scene details', <PanelRight className="size-[18px]" />, () => setShowInspector(!showInspector), showInspector ? 'bg-accent-soft text-accent' : '')}
        </div>
      </div>

      {doc.conflict && (
        <div className="border-b border-border bg-danger-soft px-4 py-3 text-sm">
          <p className="flex items-center gap-2 font-medium text-danger">
            <TriangleAlert className="size-4" /> This scene was changed {doc.conflict.theirs.updatedByName ? `by ${doc.conflict.theirs.updatedByName} ` : ''}somewhere else.
          </p>
          <p className="mt-1 text-text">Pick which version to keep. The other one is saved in History, so nothing is lost.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() => {
                const mine = doc.conflict!.mine;
                void doc.keepMine().then(() => ed()?.setText(mine));
              }}
            >
              Keep my version ({fmt(countWords(doc.conflict.mine))} words)
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void doc.useTheirs().then((t) => t !== undefined && ed()?.setText(t))}>
              Use theirs ({fmt(doc.conflict.theirs.wordCount)} words)
            </Button>
          </div>
        </div>
      )}
      {doc.state === 'error' && doc.error && <div className="px-4 pt-3"><Alert>{doc.error} Your text is kept on this device and will retry.</Alert></div>}

      <div className="flex min-h-0 flex-1">
      <div className="relative min-h-0 min-w-0 flex-1">
        <div className={cx('absolute inset-0', preview && 'hidden')}>
          <Editor
            ref={editor}
            initialText={doc.text}
            readOnly={!canEdit || !!doc.conflict}
            onChange={doc.setText}
            initialSelection={select}
            codex={codex}
            handlers={handlers}
          />
        </div>
        {preview && (
          <div className="absolute inset-0">
            <Preview text={doc.text} names={names} bookId={book.id} />
          </div>
        )}
      </div>
      {aiOpen && (
        <aside className={cx(roomy ? 'w-96 shrink-0 border-l border-border' : 'pt-safe pb-safe fixed inset-0 z-40')} aria-label="AI">
          <AiPanel bookId={book.id} sceneId={sceneId} chapterId={outline?.chapterId} editor={editorAccess} canEdit={canEdit && !preview && !doc.conflict} onClose={() => setAiOpen(false)} />
        </aside>
      )}
      </div>

      <div className="pb-safe flex items-center justify-between gap-3 border-t border-border px-4 py-1.5 text-xs text-muted">
        <span className="truncate">
          {outline?.chapterTitle} · {outline?.title}
        </span>
        <span className="flex shrink-0 items-center gap-3">
          <SaveBadge state={doc.state} readOnly={!canEdit} />
          <span className="tabular-nums">{fmt(words)} words</span>
        </span>
      </div>

      {menu && (
        <EntityMenu
          {...menu}
          canEdit={canEdit && !preview}
          onClose={() => setMenu(null)}
          onPeek={(e) => {
            setPeek(e.id);
            setShowInspector(true);
          }}
          onToggleLink={toggleLink}
        />
      )}
      <NewEntityModal
        open={!!newEntry}
        initialName={newEntry?.name}
        onClose={() => setNewEntry(null)}
        onCreated={(e) => {
          // Turn the selected name into a [[link]] to the new entry.
          if (newEntry && newEntry.to > newEntry.from && doc.text.slice(newEntry.from, newEntry.to).trim() === e.name) ed()?.replaceRange(newEntry.from, newEntry.to, `[[${e.name}]]`);
          setPeek(e.id);
          setShowInspector(true);
        }}
      />
      <RevisionsModal
        open={history}
        sceneId={sceneId}
        canEdit={canEdit}
        onClose={() => setHistory(false)}
        onRestored={(s) => {
          void doc.adopt(s);
          ed()?.setText(s.contentMd);
          patchScene(s.id, s);
        }}
      />
    </div>
  );
}

function SaveBadge({ state, readOnly }: { state: SaveState; readOnly: boolean }) {
  if (readOnly) return <span className="mr-1 rounded-full bg-surface-2 px-2 py-0.5 text-xs text-muted">Read only</span>;
  const map: Record<SaveState, { text: string; icon: ReactNode; cls: string }> = {
    loading: { text: 'Loading', icon: <Loader2 className="size-3.5 animate-spin" />, cls: 'text-muted' },
    saved: { text: 'Saved', icon: <Check className="size-3.5" />, cls: 'text-muted' },
    unsaved: { text: 'Editing', icon: null, cls: 'text-muted' },
    saving: { text: 'Saving', icon: <Loader2 className="size-3.5 animate-spin" />, cls: 'text-muted' },
    offline: { text: 'Offline, saved on device', icon: <CloudOff className="size-3.5" />, cls: 'text-accent' },
    conflict: { text: 'Needs your choice', icon: <TriangleAlert className="size-3.5" />, cls: 'text-danger' },
    error: { text: 'Not saved yet', icon: <TriangleAlert className="size-3.5" />, cls: 'text-danger' },
  };
  const m = map[state];
  return (
    <span className={cx('mr-1 inline-flex items-center gap-1 text-xs whitespace-nowrap', m.cls)} role="status" aria-live="polite">
      {m.icon}
      <span>{m.text}</span>
    </span>
  );
}

type Rev = { id: string; reason: string; wordCount: number; createdAt: string; createdByName: string | null };
const REASONS: Record<string, string> = {
  auto: 'Autosave snapshot',
  manual: 'Saved by hand',
  before_restore: 'Before restoring',
  before_replace: 'Before find & replace',
  conflict: 'Kept from a conflict',
  import: 'Imported',
};

function RevisionsModal({ open, sceneId, canEdit, onClose, onRestored }: { open: boolean; sceneId: string; canEdit: boolean; onClose: () => void; onRestored: (s: Scene) => void }) {
  const [revs, setRevs] = useState<Rev[] | null>(null);
  const [view, setView] = useState<{ id: string; text: string } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    setView(null);
    setRevs(null);
    void get<{ revisions: Rev[] }>(`/api/scenes/${sceneId}/revisions`).then((r) => setRevs(r.revisions));
  }, [open, sceneId]);

  return (
    <Modal open={open} onClose={onClose} title={view ? 'Earlier version' : 'History'}>
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      {view ? (
        <div className="flex flex-col gap-3">
          <div className="max-h-[50vh] overflow-auto rounded-xl border border-border bg-bg p-4 font-serif text-[15px] leading-relaxed whitespace-pre-wrap">{view.text || <em className="text-muted">Empty</em>}</div>
          <div className="flex gap-2">
            <Button variant="secondary" className="flex-1" onClick={() => setView(null)}>Back</Button>
            {canEdit && (
              <Button
                className="flex-1"
                onClick={async () => {
                  try {
                    const r = await post<{ scene: Scene }>(`/api/revisions/${view.id}/restore`);
                    onRestored(r.scene);
                    onClose();
                  } catch (err) {
                    setError(err instanceof ApiError ? err.message : 'Restore failed.');
                  }
                }}
              >
                Restore this version
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted">Snapshots are taken automatically about every 10 minutes while you write, and before big changes.</p>
          {canEdit && (
            <Button
              variant="secondary"
              size="sm"
              onClick={async () => {
                await post(`/api/scenes/${sceneId}/revisions`, {});
                const r = await get<{ revisions: Rev[] }>(`/api/scenes/${sceneId}/revisions`);
                setRevs(r.revisions);
              }}
            >
              Save a snapshot now
            </Button>
          )}
          {!revs ? (
            <Spinner />
          ) : revs.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted">No earlier versions yet.</p>
          ) : (
            <ul className="max-h-[50vh] divide-y divide-border overflow-auto">
              {revs.map((r) => (
                <li key={r.id}>
                  <button
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-surface-2"
                    onClick={async () => setView({ id: r.id, text: (await get<{ revision: { contentMd: string } }>(`/api/revisions/${r.id}`)).revision.contentMd })}
                  >
                    <span>
                      <span className="block text-sm font-medium">{new Date(r.createdAt).toLocaleString()}</span>
                      <span className="block text-xs text-muted">
                        {REASONS[r.reason] ?? r.reason}
                        {r.createdByName ? ` · ${r.createdByName}` : ''}
                      </span>
                    </span>
                    <span className="text-xs text-muted tabular-nums">{fmt(r.wordCount)} words</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
}

/** Scene title, status and synopsis. */
export function Inspector({ sceneId }: { sceneId: string }) {
  const { peek, setPeek } = useBook();
  const [tab, setTab] = useState<'scene' | 'entry'>(peek ? 'entry' : 'scene');
  useEffect(() => setTab(peek ? 'entry' : 'scene'), [peek]);
  return (
    <div className="flex flex-col">
      {peek && (
        <div className="flex gap-1 border-b border-border px-3 pt-2">
          {(['scene', 'entry'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={cx('-mb-px border-b-2 px-3 pb-2 text-sm font-medium', tab === t ? 'border-accent text-accent' : 'border-transparent text-muted hover:text-text')}
            >
              {t === 'scene' ? 'Scene' : 'Codex entry'}
            </button>
          ))}
        </div>
      )}
      {tab === 'entry' && peek ? (
        <div className="p-4">
          <EntityPeek entityId={peek} onClose={() => setPeek(null)} />
        </div>
      ) : (
        <SceneDetails sceneId={sceneId} />
      )}
    </div>
  );
}

function SceneDetails({ sceneId }: { sceneId: string }) {
  const { chapters, canEdit, patchScene } = useBook();
  const s = chapters.flatMap((c) => c.scenes).find((x) => x.id === sceneId);
  const [title, setTitle] = useState(s?.title ?? '');
  const [synopsis, setSynopsis] = useState(s?.synopsis ?? '');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setTitle(s?.title ?? '');
    setSynopsis(s?.synopsis ?? '');
    // Only when switching scenes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneId]);
  if (!s) return null;
  const save = async (fields: Record<string, string>) => {
    const r = await patch<{ scene: Scene }>(`/api/scenes/${sceneId}`, fields);
    patchScene(sceneId, r.scene);
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1500);
  };
  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center justify-between">
        <h2 className="font-serif text-lg font-semibold">Scene details</h2>
        {saved && <span className="text-xs text-success">Saved</span>}
      </div>
      <div className="flex flex-col gap-1.5">
        <label className="text-sm font-medium" htmlFor="scene-title">Title</label>
        <input
          id="scene-title"
          value={title}
          disabled={!canEdit}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title.trim() && title !== s.title && void save({ title: title.trim() })}
          className="h-10 rounded-lg border border-border bg-surface px-3 text-[15px] focus:border-accent focus:ring-4 focus:ring-[var(--ring)] focus:outline-none"
        />
      </div>
      <Select label="Status" value={s.status} disabled={!canEdit} options={STATUSES} onChange={(e) => void save({ status: e.target.value })} />
      <TextArea
        label="Synopsis"
        value={synopsis}
        disabled={!canEdit}
        rows={6}
        placeholder="What happens in this scene?"
        onChange={(e) => setSynopsis(e.target.value)}
        onBlur={() => synopsis !== s.synopsis && void save({ synopsis })}
      />
      <SceneContext sceneId={sceneId} />
      <p className="text-xs text-muted">Last changed {timeAgo(s.updatedAt)}.</p>
    </div>
  );
}
