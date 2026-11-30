import { ArrowLeft, BookOpen, Compass, ListTree, Search, Settings2, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useParams } from 'react-router';
import { useMediaQuery } from '../components/menu';
import { Alert, Button, cx, Modal, Spinner } from '../components/ui';
import { Binder } from './Binder';
import { BookProvider, useBook } from './context';
import { FindPage } from './Find';
import { BookSettingsPage } from './Settings';
import { Inspector, WritePage } from './Write';
import { PlanRoot } from '../plan/PlanRoot';
import { AiPage } from '../ai/AiPage';

export function BookRoot() {
  const { bookId } = useParams();
  return (
    <BookProvider
      key={bookId}
      bookId={bookId!}
      fallback={(s) =>
        s === 'loading' ? (
          <div className="flex min-h-dvh items-center justify-center text-muted">
            <Spinner />
          </div>
        ) : (
          <div className="mx-auto max-w-md p-6">
            <Alert>{s}</Alert>
            <Link to="/" className="mt-4 inline-block text-accent underline">Back to library</Link>
          </div>
        )
      }
    >
      <BookLayout />
    </BookProvider>
  );
}

function BookLayout() {
  const { book, chapters, peek } = useBook();
  const desktop = useMediaQuery('(min-width: 768px)');
  const wide = useMediaQuery('(min-width: 1200px)');
  const [focus, setFocus] = useState(false);
  const [inspector, setInspector] = useState(false);
  // "Show beside the text" from the right-click menu opens the side panel.
  useEffect(() => {
    if (peek) setInspector(true);
  }, [peek]);
  const [binderOpen, setBinderOpen] = useState(false);
  const location = useLocation();
  const sceneMatch = /\/scenes\/([^/]+)/.exec(location.pathname);
  const sceneId = sceneMatch?.[1];
  const onWrite = !!sceneId;
  const firstScene = chapters[0]?.scenes[0]?.id;

  // Remember the last scene opened in each book.
  useEffect(() => {
    if (sceneId) {
      try {
        localStorage.setItem(`sw-last-scene-${book.id}`, sceneId);
      } catch {
        /* ignore */
      }
    }
  }, [book.id, sceneId]);
  const lastScene = (() => {
    try {
      const id = localStorage.getItem(`sw-last-scene-${book.id}`);
      return id && chapters.some((c) => c.scenes.some((s) => s.id === id)) ? id : firstScene;
    } catch {
      return firstScene;
    }
  })();

  const tab = (to: string, label: string, Icon: typeof Search, active: boolean) => (
    <NavLink
      to={to}
      className={cx(
        'inline-flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors',
        active ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-2 hover:text-text',
      )}
    >
      <Icon className="size-4" />
      <span className="hidden sm:inline">{label}</span>
    </NavLink>
  );

  const header = !(focus && desktop) && (
    <header className="pt-safe border-b border-border bg-surface">
      <div className="flex h-14 items-center gap-2 px-2 sm:px-3">
        <Link to="/" className="flex size-9 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-text" aria-label="Back to library">
          <ArrowLeft className="size-5" />
        </Link>
        {!desktop && onWrite && (
          <button onClick={() => setBinderOpen(true)} className="flex size-9 items-center justify-center rounded-lg text-muted hover:bg-surface-2" aria-label="Chapters and scenes">
            <ListTree className="size-5" />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-serif text-lg leading-tight font-semibold">{book.title}</h1>
          {book.role !== 'owner' && <p className="text-xs text-muted">Shared with you · {book.role}</p>}
        </div>
        <nav className="flex items-center gap-1" aria-label="Book">
          {tab(lastScene ? `/books/${book.id}/scenes/${lastScene}` : `/books/${book.id}`, 'Write', BookOpen, onWrite)}
          {tab(`/books/${book.id}/plan`, 'Plan', Compass, location.pathname.includes('/plan'))}
          {tab(`/books/${book.id}/ai`, 'AI', Sparkles, /\/ai(\/|$)/.test(location.pathname))}
          {tab(`/books/${book.id}/find`, 'Find', Search, location.pathname.endsWith('/find'))}
          {tab(`/books/${book.id}/settings`, 'Book', Settings2, location.pathname.endsWith('/settings'))}
        </nav>
      </div>
    </header>
  );

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      {header}
      <div className="flex min-h-0 flex-1">
        {desktop && onWrite && !focus && (
          <aside className="w-72 shrink-0 border-r border-border bg-surface">
            <Binder />
          </aside>
        )}
        <main className="min-w-0 flex-1">
          <Routes>
            <Route
              index
              element={desktop && lastScene ? <Navigate to={`scenes/${lastScene}`} replace /> : <div className="h-full overflow-y-auto bg-surface"><Binder /></div>}
            />
            <Route
              path="scenes/:sceneId"
              element={<WritePage focus={focus && desktop} setFocus={setFocus} showInspector={inspector} setShowInspector={setInspector} />}
            />
            <Route path="plan/*" element={<PlanRoot />} />
            <Route path="ai/*" element={<AiPage />} />
            <Route path="find" element={<FindPage />} />
            <Route path="settings" element={<BookSettingsPage />} />
            <Route path="*" element={<Navigate to="." replace />} />
          </Routes>
        </main>
        {onWrite && inspector && wide && !focus && (
          <aside className="w-80 shrink-0 overflow-y-auto border-l border-border bg-surface">
            <Inspector sceneId={sceneId!} />
          </aside>
        )}
      </div>
      {onWrite && inspector && !wide && (
        <Modal open onClose={() => setInspector(false)} title={peek ? 'Details' : 'Scene'}>
          <div className="-m-4">
            <Inspector sceneId={sceneId!} />
          </div>
        </Modal>
      )}
      {!desktop && binderOpen && (
        <div className="fixed inset-0 z-40 flex">
          <div className="pt-safe flex h-full w-[85%] max-w-sm flex-col bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <span className="font-serif text-lg font-semibold">Chapters</span>
              <Button size="sm" variant="ghost" onClick={() => setBinderOpen(false)}>Close</Button>
            </div>
            <div className="min-h-0 flex-1">
              <Binder onNavigate={() => setBinderOpen(false)} />
            </div>
          </div>
          <button className="flex-1 bg-black/40" aria-label="Close" onClick={() => setBinderOpen(false)} />
        </div>
      )}
      {focus && desktop && (
        <button
          onClick={() => setFocus(false)}
          className="fixed top-3 right-3 z-20 rounded-lg bg-surface/80 px-3 py-1.5 text-xs text-muted shadow hover:text-text"
        >
          Exit focus (Esc)
        </button>
      )}
      <FocusEscape active={focus} onExit={() => setFocus(false)} />
    </div>
  );
}

function FocusEscape({ active, onExit }: { active: boolean; onExit: () => void }) {
  useEffect(() => {
    if (!active) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.cm-search') && onExit();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [active, onExit]);
  return null;
}
