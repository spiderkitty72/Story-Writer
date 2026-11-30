import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError, get } from '../api';
import type { BookSummary, ChapterOutline, Scene, SceneOutline } from '../lib/types';

type BookCtx = {
  book: BookSummary;
  chapters: ChapterOutline[];
  canEdit: boolean;
  reload: () => Promise<void>;
  setBook: (b: BookSummary) => void;
  setChapters: (c: ChapterOutline[]) => void;
  /** Patch one scene's outline entry after a save (word counts, title, status). */
  patchScene: (id: string, patch: Partial<SceneOutline> | Scene) => void;
  /** Override one scene's word count locally while typing, before it saves. */
  liveWords: Record<string, number>;
  setLiveWords: (id: string, n: number) => void;
};

const Ctx = createContext<BookCtx | null>(null);

export function BookProvider({ bookId, children, fallback }: { bookId: string; children: ReactNode; fallback: (state: 'loading' | string) => ReactNode }) {
  const [book, setBook] = useState<BookSummary | null>(null);
  const [chapters, setChapters] = useState<ChapterOutline[]>([]);
  const [error, setError] = useState('');
  const [liveWords, setLive] = useState<Record<string, number>>({});

  const reload = useCallback(async () => {
    try {
      const r = await get<{ book: BookSummary; chapters: ChapterOutline[] }>(`/api/books/${bookId}`);
      setBook(r.book);
      setChapters(r.chapters);
      setError('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open this book.');
    }
  }, [bookId]);

  useEffect(() => {
    setBook(null);
    void reload();
  }, [reload]);

  const patchScene = useCallback((id: string, patch: Partial<SceneOutline>) => {
    setChapters((chs) =>
      chs.map((c) => ({
        ...c,
        scenes: c.scenes.map((s) =>
          s.id === id
            ? {
                ...s,
                ...('title' in patch && patch.title !== undefined ? { title: patch.title } : {}),
                ...('status' in patch && patch.status !== undefined ? { status: patch.status } : {}),
                ...('synopsis' in patch && patch.synopsis !== undefined ? { synopsis: patch.synopsis } : {}),
                ...('wordCount' in patch && patch.wordCount !== undefined ? { wordCount: patch.wordCount } : {}),
                ...('version' in patch && patch.version !== undefined ? { version: patch.version } : {}),
              }
            : s,
        ),
      })),
    );
  }, []);

  const setLiveWords = useCallback((id: string, n: number) => setLive((w) => (w[id] === n ? w : { ...w, [id]: n })), []);

  if (!book) return <>{fallback(error || 'loading')}</>;
  return (
    <Ctx.Provider
      value={{ book, chapters, canEdit: book.role !== 'viewer', reload, setBook, setChapters, patchScene, liveWords, setLiveWords }}
    >
      {children}
    </Ctx.Provider>
  );
}

export function useBook() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useBook outside BookProvider');
  return c;
}

export function sceneWords(ctx: Pick<BookCtx, 'liveWords'>, s: SceneOutline) {
  return ctx.liveWords[s.id] ?? s.wordCount;
}
