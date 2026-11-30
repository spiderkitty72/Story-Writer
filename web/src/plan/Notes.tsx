import { ArrowLeft, BookOpen, Plus, Search, StickyNote, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError, del, get, patch, post } from '../api';
import { useMediaQuery } from '../components/menu';
import { Alert, Button, cx, Modal, Spinner } from '../components/ui';
import { entityPath, EntityMenu } from '../book/codexWidgets';
import { useBook } from '../book/context';
import { notePath } from '../book/SceneContext';
import { Editor } from '../editor/Editor';
import type { NameHit } from '../lib/names';
import { timeAgo, type Link as LinkT, type Note } from '../lib/types';

export function NotesPage() {
  const { noteId } = useParams();
  const { book, canEdit } = useBook();
  const navigate = useNavigate();
  const desktop = useMediaQuery('(min-width: 900px)');
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setNotes((await get<{ notes: Note[] }>(`/api/books/${book.id}/notes`)).notes);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load notes.');
    }
  }, [book.id]);
  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    const r = await post<{ note: Note }>(`/api/books/${book.id}/notes`, { title: 'Untitled note' });
    await load();
    navigate(notePath(book.id, r.note.id));
  };
  const shown = (notes ?? []).filter((n) => !q || [n.title, n.excerpt ?? '', ...n.tags].some((s) => s.toLowerCase().includes(q.toLowerCase())));

  const list = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border p-3">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search notes"
            aria-label="Search notes"
            className="h-10 w-full rounded-lg border border-border bg-surface pr-3 pl-9 text-[15px] focus:border-accent focus:ring-4 focus:ring-[var(--ring)] focus:outline-none"
          />
        </div>
        {canEdit && (
          <Button size="sm" onClick={() => void create()}>
            <Plus className="size-4" /> New
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {error && <Alert>{error}</Alert>}
        {!notes ? (
          <Spinner />
        ) : shown.length === 0 ? (
          <p className="p-4 text-center text-sm text-muted">{notes.length ? 'Nothing matches.' : 'Research, ideas and anything else that is not prose.'}</p>
        ) : (
          shown.map((n) => (
            <Link key={n.id} to={notePath(book.id, n.id)} className={cx('block rounded-lg px-3 py-2.5', n.id === noteId ? 'bg-accent-soft' : 'hover:bg-surface-2')}>
              <span className="block truncate text-sm font-medium">{n.title}</span>
              <span className="block truncate text-xs text-muted">
                {timeAgo(n.updatedAt)}
                {n.tags.length ? ` · ${n.tags.join(', ')}` : ''}
              </span>
            </Link>
          ))
        )}
      </div>
    </div>
  );

  if (!desktop) return noteId ? <NoteEditor key={noteId} noteId={noteId} onChanged={load} back /> : list;
  return (
    <div className="flex h-full min-h-0">
      <aside className="w-72 shrink-0 border-r border-border bg-surface">{list}</aside>
      <div className="min-w-0 flex-1">
        {noteId ? (
          <NoteEditor key={noteId} noteId={noteId} onChanged={load} />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-muted">
            <StickyNote className="size-10 opacity-50" />
            <p className="text-sm">Pick a note or start a new one.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function NoteEditor({ noteId, onChanged, back }: { noteId: string; onChanged: () => Promise<void>; back?: boolean }) {
  const { book, canEdit, names, types, entities, chapters } = useBook();
  const navigate = useNavigate();
  const [note, setNote] = useState<Note | null>(null);
  const [title, setTitle] = useState('');
  const [tags, setTags] = useState('');
  const [state, setState] = useState<'saved' | 'saving' | 'unsaved'>('saved');
  const [error, setError] = useState('');
  const [links, setLinks] = useState<LinkT[]>([]);
  const [menu, setMenu] = useState<{ hit: NameHit; x: number; y: number } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<string | null>(null);
  const codex = useMemo(() => ({ names, types, entities }), [names, types, entities]);
  const handlers = useMemo(() => ({ onEntityMenu: setMenu, onOpenEntity: (e: { id: string }) => navigate(entityPath(book.id, e.id)) }), [navigate, book.id]);

  const loadLinks = useCallback(async () => setLinks((await get<{ links: LinkT[] }>(`/api/books/${book.id}/links?item=${noteId}`)).links), [book.id, noteId]);
  useEffect(() => {
    get<{ note: Note }>(`/api/notes/${noteId}`)
      .then((r) => {
        setNote(r.note);
        setTitle(r.note.title);
        setTags(r.note.tags.join(', '));
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open this note.'));
    void loadLinks();
  }, [noteId, loadLinks]);

  const flush = useCallback(async () => {
    if (pending.current === null) return;
    const contentMd = pending.current;
    pending.current = null;
    setState('saving');
    try {
      await patch(`/api/notes/${noteId}`, { contentMd });
      setState(pending.current === null ? 'saved' : 'unsaved');
    } catch (err) {
      pending.current ??= contentMd;
      setState('unsaved');
      setError(err instanceof ApiError ? err.message : 'Could not save.');
    }
  }, [noteId]);
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      void flush();
    },
    [flush],
  );

  if (error && !note) return <div className="p-6"><Alert>{error}</Alert></div>;
  if (!note) return <div className="flex h-full items-center justify-center text-muted"><Spinner /></div>;
  const saveMeta = async (fields: Partial<Note>) => {
    await patch(`/api/notes/${noteId}`, fields);
    await onChanged();
  };
  const scenes = chapters.flatMap((c) => c.scenes.map((s) => ({ ...s, chapterTitle: c.title })));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-col gap-2 border-b border-border px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2">
          {back && (
            <Link to={`/books/${book.id}/plan/notes`} className="rounded-lg p-1.5 text-muted hover:bg-surface-2" aria-label="All notes">
              <ArrowLeft className="size-5" />
            </Link>
          )}
          <input
            value={title}
            disabled={!canEdit}
            aria-label="Note title"
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title.trim() && title !== note.title && void saveMeta({ title: title.trim() })}
            className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 font-serif text-2xl font-semibold hover:border-border focus:border-accent focus:outline-none"
          />
          <span className="text-xs text-muted">{state === 'saved' ? 'Saved' : state === 'saving' ? 'Saving' : 'Editing'}</span>
          {canEdit && (
            <button className="rounded-lg p-2 text-muted hover:bg-surface-2 hover:text-danger" aria-label="Delete note" onClick={() => setConfirm(true)}>
              <Trash2 className="size-4" />
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <input
            value={tags}
            disabled={!canEdit}
            placeholder="Tags, comma separated"
            aria-label="Tags"
            onChange={(e) => setTags(e.target.value)}
            onBlur={() => {
              const t = tags.split(',').map((s) => s.trim()).filter(Boolean);
              if (t.join('|') !== note.tags.join('|')) void saveMeta({ tags: t });
            }}
            className="h-8 w-56 rounded-md border border-border bg-surface px-2 text-sm"
          />
          {links.map((l) => (
            <span key={l.id} className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-2 py-0.5 pr-1 pl-2.5">
              <Link to={l.other.kind === 'scene' ? `/books/${book.id}/scenes/${l.other.id}` : l.other.kind === 'entity' ? entityPath(book.id, l.other.id) : '#'} className="inline-flex items-center gap-1 hover:underline">
                <BookOpen className="size-3.5 text-accent" /> {l.other.title}
              </Link>
              {canEdit && (
                <button className="p-0.5 text-muted hover:text-danger" aria-label="Unlink" onClick={async () => { await del(`/api/links/${l.id}`); await loadLinks(); }}>
                  <X className="size-3.5" />
                </button>
              )}
            </span>
          ))}
          {canEdit && (
            <select
              value=""
              aria-label="Attach to a scene"
              onChange={async (e) => {
                if (!e.target.value) return;
                await post(`/api/books/${book.id}/links`, { fromKind: 'note', fromId: noteId, toKind: 'scene', toId: e.target.value });
                await loadLinks();
              }}
              className="h-8 rounded-md border border-dashed border-border bg-surface px-2 text-sm text-muted"
            >
              <option value="">Attach to a scene…</option>
              {scenes.map((s) => (
                <option key={s.id} value={s.id} disabled={links.some((l) => l.other.id === s.id)}>
                  {s.chapterTitle} · {s.title}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      {error && <div className="px-4 pt-2"><Alert>{error}</Alert></div>}
      <div className="min-h-0 flex-1">
        <Editor
          initialText={note.contentMd}
          readOnly={!canEdit}
          ariaLabel="Note text"
          placeholderText="Write anything. Type [[ to link a codex entry."
          codex={codex}
          handlers={handlers}
          onChange={(t) => {
            pending.current = t;
            setState('unsaved');
            window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => void flush(), 800);
          }}
        />
      </div>
      {menu && <EntityMenu {...menu} canEdit={false} onClose={() => setMenu(null)} onPeek={(e) => navigate(entityPath(book.id, e.id))} />}
      <Modal open={confirm} onClose={() => setConfirm(false)} title="Delete this note?">
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirm(false)}>Cancel</Button>
          <Button
            variant="danger"
            onClick={async () => {
              pending.current = null;
              await del(`/api/notes/${noteId}`);
              await onChanged();
              navigate(`/books/${book.id}/plan/notes`);
            }}
          >
            Delete
          </Button>
        </div>
      </Modal>
    </div>
  );
}
