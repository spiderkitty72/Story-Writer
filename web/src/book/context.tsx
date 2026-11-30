import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, get } from '../api';
import type { BookSummary, ChapterOutline, Entity, EntityType, PlanTemplate, Scene, SceneOutline } from '../lib/types';
import { buildNameIndex, type NameIndex } from '../lib/names';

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
  /** Codex: entry types and a light list of every entry. */
  types: EntityType[];
  entities: Entity[];
  reloadCodex: () => Promise<void>;
  setEntity: (e: Entity) => void;
  removeEntity: (id: string) => void;
  /** Finds entries by name or alias (for [[links]], right-click and hover cards). */
  names: NameIndex;
  templates: PlanTemplate[];
  /** A codex entry shown beside the text while writing. */
  peek: string | null;
  setPeek: (id: string | null) => void;
};

const Ctx = createContext<BookCtx | null>(null);

export function BookProvider({ bookId, children, fallback }: { bookId: string; children: ReactNode; fallback: (state: 'loading' | string) => ReactNode }) {
  const [book, setBook] = useState<BookSummary | null>(null);
  const [chapters, setChapters] = useState<ChapterOutline[]>([]);
  const [error, setError] = useState('');
  const [liveWords, setLive] = useState<Record<string, number>>({});
  const [types, setTypes] = useState<EntityType[]>([]);
  const [entities, setEntities] = useState<Entity[]>([]);
  const [templates, setTemplates] = useState<PlanTemplate[]>([]);

  const reloadCodex = useCallback(async () => {
    try {
      const r = await get<{ types: EntityType[]; entities: Entity[] }>(`/api/books/${bookId}/codex`);
      setTypes(r.types);
      setEntities(r.entities);
    } catch {
      /* the codex is optional for writing; keep what we have */
    }
  }, [bookId]);
  useEffect(() => {
    void reloadCodex();
    get<{ plans: PlanTemplate[] }>('/api/plan-templates')
      .then((r) => setTemplates(r.plans))
      .catch(() => {});
  }, [reloadCodex]);
  const setEntity = useCallback(
    (e: Entity) => setEntities((list) => (list.some((x) => x.id === e.id) ? list.map((x) => (x.id === e.id ? e : x)) : [...list, e].sort((a, b) => a.name.localeCompare(b.name)))),
    [],
  );
  const removeEntity = useCallback((id: string) => setEntities((list) => list.filter((x) => x.id !== id)), []);
  const names = useMemo(() => buildNameIndex(entities), [entities]);
  const [peek, setPeek] = useState<string | null>(null);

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
                ...('povEntityId' in patch && patch.povEntityId !== undefined ? { povEntityId: patch.povEntityId } : {}),
                ...('fields' in patch && patch.fields !== undefined ? { fields: patch.fields } : {}),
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
      value={{
        book,
        chapters,
        canEdit: book.role !== 'viewer',
        reload,
        setBook,
        setChapters,
        patchScene,
        liveWords,
        setLiveWords,
        types,
        entities,
        reloadCodex,
        setEntity,
        removeEntity,
        names,
        templates,
        peek,
        setPeek,
      }}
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
