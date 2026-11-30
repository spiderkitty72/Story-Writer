import { ArrowDown, ArrowUp, FileText, FolderInput, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router';
import { ApiError, del, patch, post, api } from '../api';
import { Menu, PromptModal, type MenuItem } from '../components/menu';
import { Button, cx, Modal } from '../components/ui';
import { fmt, STATUSES, type ChapterOutline } from '../lib/types';
import { sceneWords, useBook } from './context';

const statusDot: Record<string, string> = {
  idea: 'bg-muted/40',
  draft: 'bg-amber-400',
  revised: 'bg-sky-500',
  final: 'bg-emerald-500',
};

type Rename = { kind: 'chapter' | 'scene'; id: string; title: string } | null;

export function Binder({ onNavigate }: { onNavigate?: () => void }) {
  const ctx = useBook();
  const { book, chapters, canEdit, reload, setChapters } = ctx;
  const navigate = useNavigate();
  const [rename, setRename] = useState<Rename>(null);
  const [moving, setMoving] = useState<{ sceneId: string } | null>(null);
  const [error, setError] = useState('');

  const total = chapters.reduce((n, c) => n + c.scenes.reduce((m, s) => m + sceneWords(ctx, s), 0), 0);

  async function run(fn: () => Promise<unknown>) {
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
      await reload();
    }
  }

  async function saveOutline(next: ChapterOutline[]) {
    setChapters(next);
    await run(() => api('PUT', `/api/books/${book.id}/outline`, { chapters: next.map((c) => ({ id: c.id, scenes: c.scenes.map((s) => s.id) })) }));
  }

  const moveChapter = (i: number, dir: -1 | 1) => {
    const next = [...chapters];
    const [c] = next.splice(i, 1);
    next.splice(i + dir, 0, c!);
    void saveOutline(next);
  };

  const moveScene = (ci: number, si: number, dir: -1 | 1) => {
    const next = chapters.map((c) => ({ ...c, scenes: [...c.scenes] }));
    const ch = next[ci]!;
    const target = si + dir;
    if (target >= 0 && target < ch.scenes.length) {
      const [s] = ch.scenes.splice(si, 1);
      ch.scenes.splice(target, 0, s!);
    } else {
      // Past the end of the chapter: move into the neighbouring chapter.
      const other = next[ci + dir];
      if (!other || ch.scenes.length <= 1) return;
      const [s] = ch.scenes.splice(si, 1);
      if (dir === 1) other.scenes.unshift(s!);
      else other.scenes.push(s!);
    }
    void saveOutline(next);
  };

  const moveSceneTo = (sceneId: string, chapterId: string) => {
    const next = chapters.map((c) => ({ ...c, scenes: c.scenes.filter((s) => s.id !== sceneId) }));
    const scene = chapters.flatMap((c) => c.scenes).find((s) => s.id === sceneId)!;
    if (next.some((c) => c.scenes.length === 0 && c.id !== chapterId)) {
      setError('A chapter needs at least one scene. Add another scene first or delete the chapter.');
      return;
    }
    next.find((c) => c.id === chapterId)!.scenes.push(scene);
    void saveOutline(next);
  };

  return (
    <nav aria-label="Chapters and scenes" className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-2">
        <div>
          <p className="text-xs font-semibold tracking-wide text-muted uppercase">Manuscript</p>
          <p className="text-xs text-muted">{fmt(total)} words</p>
        </div>
        {canEdit && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              void run(async () => {
                await post(`/api/books/${book.id}/chapters`, {});
                await reload();
              })
            }
          >
            <Plus className="size-4" /> Chapter
          </Button>
        )}
      </div>
      {error && <p className="mx-4 mb-2 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">{error}</p>}
      <ol className="flex-1 overflow-y-auto px-2 pb-6">
        {chapters.map((c, ci) => {
          const words = c.scenes.reduce((m, s) => m + sceneWords(ctx, s), 0);
          const chapterItems: MenuItem[] = [
            { label: 'Rename', icon: <Pencil className="size-4" />, onSelect: () => setRename({ kind: 'chapter', id: c.id, title: c.title }) },
            {
              label: 'Add scene',
              icon: <Plus className="size-4" />,
              onSelect: () =>
                void run(async () => {
                  const r = await post<{ scene: { id: string } }>(`/api/chapters/${c.id}/scenes`, {});
                  await reload();
                  navigate(`/books/${book.id}/scenes/${r.scene.id}`);
                  onNavigate?.();
                }),
            },
            { label: 'Move up', icon: <ArrowUp className="size-4" />, disabled: ci === 0, onSelect: () => moveChapter(ci, -1) },
            { label: 'Move down', icon: <ArrowDown className="size-4" />, disabled: ci === chapters.length - 1, onSelect: () => moveChapter(ci, 1) },
            ...STATUSES.map((st) => ({
              label: `Mark ${st.label.toLowerCase()}`,
              disabled: c.status === st.value,
              onSelect: () =>
                void run(async () => {
                  await patch(`/api/chapters/${c.id}`, { status: st.value });
                  await reload();
                }),
            })),
            'divider',
            {
              label: 'Delete chapter',
              danger: true,
              icon: <Trash2 className="size-4" />,
              disabled: chapters.length <= 1,
              onSelect: () =>
                window.confirm(`Delete "${c.title}" and all its scenes? This can't be undone.`) &&
                void run(async () => {
                  await del(`/api/chapters/${c.id}`);
                  await reload();
                  navigate(`/books/${book.id}`);
                }),
            },
          ];
          return (
            <li key={c.id} className="mt-3 first:mt-1">
              <div className="group flex items-center gap-2 rounded-lg px-2 py-1.5">
                <span className={cx('size-2 shrink-0 rounded-full', statusDot[c.status] ?? 'bg-muted/40')} title={c.status} />
                <span className="min-w-0 flex-1 truncate font-serif text-[15px] font-semibold">{c.title}</span>
                <span className="text-xs text-muted tabular-nums">{fmt(words)}</span>
                {canEdit && <Menu items={chapterItems} label={`Actions for ${c.title}`} />}
              </div>
              <ol className="ml-3 border-l border-border pl-2">
                {c.scenes.map((s, si) => {
                  const sceneItems: MenuItem[] = [
                    { label: 'Rename', icon: <Pencil className="size-4" />, onSelect: () => setRename({ kind: 'scene', id: s.id, title: s.title }) },
                    { label: 'Move up', icon: <ArrowUp className="size-4" />, disabled: ci === 0 && si === 0, onSelect: () => moveScene(ci, si, -1) },
                    {
                      label: 'Move down',
                      icon: <ArrowDown className="size-4" />,
                      disabled: ci === chapters.length - 1 && si === c.scenes.length - 1,
                      onSelect: () => moveScene(ci, si, 1),
                    },
                    { label: 'Move to chapter…', icon: <FolderInput className="size-4" />, disabled: chapters.length < 2, onSelect: () => setMoving({ sceneId: s.id }) },
                    {
                      label: 'Add scene after',
                      icon: <Plus className="size-4" />,
                      onSelect: () =>
                        void run(async () => {
                          const r = await post<{ scene: { id: string } }>(`/api/chapters/${c.id}/scenes`, { afterId: s.id });
                          await reload();
                          navigate(`/books/${book.id}/scenes/${r.scene.id}`);
                          onNavigate?.();
                        }),
                    },
                    'divider',
                    {
                      label: 'Delete scene',
                      danger: true,
                      icon: <Trash2 className="size-4" />,
                      disabled: c.scenes.length <= 1,
                      onSelect: () =>
                        window.confirm(`Delete "${s.title}"? This can't be undone.`) &&
                        void run(async () => {
                          await del(`/api/scenes/${s.id}`);
                          await reload();
                          navigate(`/books/${book.id}`);
                        }),
                    },
                  ];
                  return (
                    <li key={s.id}>
                      <div className="group flex items-center">
                        <NavLink
                          to={`/books/${book.id}/scenes/${s.id}`}
                          onClick={onNavigate}
                          className={({ isActive }) =>
                            cx(
                              'flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-2 text-sm transition-colors',
                              isActive ? 'bg-accent-soft font-medium text-accent' : 'text-text hover:bg-surface-2',
                            )
                          }
                        >
                          <FileText className="size-4 shrink-0 opacity-60" />
                          <span className="min-w-0 flex-1 truncate">{s.title}</span>
                          <span className={cx('size-1.5 shrink-0 rounded-full', statusDot[s.status] ?? 'bg-muted/40')} />
                          <span className="text-xs text-muted tabular-nums">{fmt(sceneWords(ctx, s))}</span>
                        </NavLink>
                        {canEdit && <Menu items={sceneItems} label={`Actions for ${s.title}`} />}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </li>
          );
        })}
      </ol>

      <PromptModal
        open={!!rename}
        title={rename?.kind === 'chapter' ? 'Rename chapter' : 'Rename scene'}
        label="Title"
        initial={rename?.title ?? ''}
        onClose={() => setRename(null)}
        onSubmit={async (title) => {
          if (!rename) return;
          await patch(rename.kind === 'chapter' ? `/api/chapters/${rename.id}` : `/api/scenes/${rename.id}`, { title });
          await reload();
        }}
      />
      <Modal open={!!moving} onClose={() => setMoving(null)} title="Move scene to…">
        <ul className="flex flex-col gap-1">
          {chapters.map((c) => (
            <li key={c.id}>
              <button
                className="w-full rounded-lg px-3 py-2.5 text-left hover:bg-surface-2"
                onClick={() => {
                  if (moving) moveSceneTo(moving.sceneId, c.id);
                  setMoving(null);
                }}
              >
                {c.title}
              </button>
            </li>
          ))}
        </ul>
      </Modal>
    </nav>
  );
}
