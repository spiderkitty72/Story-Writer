import { DndContext, DragOverlay } from '@dnd-kit/core';
import { rectSortingStrategy, SortableContext } from '@dnd-kit/sortable';
import { BookOpen, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError, patch, post } from '../api';
import { Select, TextArea } from '../components/menu';
import { Alert, Button, cx, Field, Modal } from '../components/ui';
import { EntityAvatar } from '../book/codexWidgets';
import { useBook } from '../book/context';
import { STATUSES, type ChapterOutline, type Scene, type SceneOutline } from '../lib/types';
import { collision, DropZone, SortableItem, useDragSensors, useMultiSort, type Containers, type DragProps } from './dnd';

const STATUS_COLORS: Record<string, string> = { idea: 'bg-slate-400', draft: 'bg-amber-500', revised: 'bg-blue-500', final: 'bg-green-600' };

export function CorkboardPage() {
  const { chapters } = useBook();
  // Remount when the outline changes elsewhere, so the board always starts from the real order.
  const key = chapters.map((c) => c.id + ':' + c.scenes.map((s) => s.id).join(',')).join('|');
  return <Board key={key} />;
}

function Board() {
  const { book, chapters, setChapters, canEdit, reload } = useBook();
  const sensors = useDragSensors();
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const sort = useMultiSort(
    () => Object.fromEntries(chapters.map((c) => [c.id, c.scenes.map((s) => s.id)])),
    (from, c) => c[from]!.length > 1, // a chapter keeps at least one scene
  );
  const byId = new Map(chapters.flatMap((c) => c.scenes.map((s) => [s.id, s] as const)));

  const save = async (items: Containers) => {
    try {
      const r = await api<{ chapters: ChapterOutline[] }>('PUT', `/api/books/${book.id}/outline`, {
        chapters: chapters.map((c) => ({ id: c.id, scenes: items[c.id] ?? [] })),
      });
      setChapters(r.chapters);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the new order.');
      await reload();
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-7xl flex-col gap-6 p-4 pb-24 sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="font-serif text-2xl font-semibold">Corkboard</h2>
            <p className="text-sm text-muted">{canEdit ? 'Drag cards to reorder scenes or move them between chapters. On a phone, press and hold a card to drag it.' : 'Every scene as an index card.'}</p>
          </div>
        </div>
        {error && <Alert>{error}</Alert>}
        <DndContext
          sensors={sensors}
          collisionDetection={collision}
          onDragStart={(e) => sort.onDragStart(e.active.id)}
          onDragOver={sort.onDragOver}
          onDragEnd={(e) => {
            const r = sort.onDragEnd(e);
            if (r) void save(r.items);
          }}
          onDragCancel={sort.cancel}
        >
          {chapters.map((c) => (
            <section key={c.id}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="font-serif text-lg font-semibold">{c.title}</h3>
                {canEdit && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      await post(`/api/chapters/${c.id}/scenes`, { afterId: c.scenes.at(-1)?.id });
                      await reload();
                    }}
                  >
                    <Plus className="size-4" /> Scene
                  </Button>
                )}
              </div>
              <SortableContext id={c.id} items={sort.items[c.id] ?? []} strategy={rectSortingStrategy}>
                <DropZone id={c.id} className="grid min-h-24 grid-cols-1 gap-3 rounded-2xl p-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {(sort.items[c.id] ?? []).map((sid) => {
                    const s = byId.get(sid);
                    return s ? (
                      <SortableItem key={sid} id={sid} disabled={!canEdit}>
                        {(drag) => <SceneCard scene={s} drag={drag} onOpen={() => setEditing(sid)} />}
                      </SortableItem>
                    ) : null;
                  })}
                </DropZone>
              </SortableContext>
            </section>
          ))}
          <DragOverlay>{sort.active && byId.get(sort.active) ? <SceneCard scene={byId.get(sort.active)!} lifted /> : null}</DragOverlay>
        </DndContext>
      </div>
      {editing && <CardModal sceneId={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function SceneCard({ scene, onOpen, lifted, drag }: { scene: SceneOutline; onOpen?: () => void; lifted?: boolean; drag?: DragProps }) {
  const { entities, types } = useBook();
  const pov = entities.find((e) => e.id === scene.povEntityId);
  return (
    <button
      type="button"
      {...drag}
      onClick={onOpen}
      className={cx(
        'flex h-44 w-full flex-col rounded-xl border border-border bg-[var(--paper)] p-3 text-left shadow-card transition-shadow hover:shadow-lg',
        lifted && 'rotate-1 shadow-2xl',
      )}
    >
      <span className="flex items-center gap-2">
        <span className={cx('size-2 shrink-0 rounded-full', STATUS_COLORS[scene.status] ?? 'bg-slate-400')} title={scene.status} />
        <span className="truncate font-medium">{scene.title}</span>
      </span>
      <span className="mt-2 line-clamp-4 flex-1 text-sm text-muted">{scene.synopsis || <em className="opacity-70">No synopsis yet.</em>}</span>
      <span className="mt-2 flex items-center justify-between gap-2 text-xs text-muted">
        {pov ? (
          <span className="flex min-w-0 items-center gap-1.5">
            <EntityAvatar entity={pov} type={types.find((t) => t.id === pov.typeId)} size="sm" />
            <span className="truncate">{pov.name}</span>
          </span>
        ) : (
          <span />
        )}
        <span className="tabular-nums">{scene.wordCount.toLocaleString()} words</span>
      </span>
    </button>
  );
}

function CardModal({ sceneId, onClose }: { sceneId: string; onClose: () => void }) {
  const { book, chapters, entities, types, canEdit, patchScene } = useBook();
  const navigate = useNavigate();
  const s = chapters.flatMap((c) => c.scenes).find((x) => x.id === sceneId);
  const [title, setTitle] = useState(s?.title ?? '');
  const [synopsis, setSynopsis] = useState(s?.synopsis ?? '');
  const [status, setStatus] = useState(s?.status ?? 'draft');
  const [pov, setPov] = useState(s?.povEntityId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => setError(''), [sceneId]);
  if (!s) return null;
  const characters = entities.filter((e) => types.find((t) => t.id === e.typeId)?.key === 'character');
  const save = async () => {
    setBusy(true);
    try {
      const r = await patch<{ scene: Scene }>(`/api/scenes/${sceneId}`, { title: title.trim() || s.title, synopsis, status, povEntityId: pov || null });
      patchScene(sceneId, r.scene);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="Scene card">
      <div className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        <Field label="Title" value={title} disabled={!canEdit} onChange={(e) => setTitle(e.target.value)} />
        <TextArea label="Synopsis" rows={5} value={synopsis} disabled={!canEdit} onChange={(e) => setSynopsis(e.target.value)} />
        <div className="grid grid-cols-2 gap-3">
          <Select label="Status" value={status} disabled={!canEdit} onChange={(e) => setStatus(e.target.value)} options={STATUSES} />
          <Select label="Point of view" value={pov} disabled={!canEdit} onChange={(e) => setPov(e.target.value)} options={[{ value: '', label: 'Not set' }, ...characters.map((c) => ({ value: c.id, label: c.name }))]} />
        </div>
        <div className="flex flex-wrap justify-between gap-2">
          <Button variant="secondary" onClick={() => navigate(`/books/${book.id}/scenes/${sceneId}`)}>
            <BookOpen className="size-4" /> Write this scene
          </Button>
          {canEdit && (
            <Button onClick={() => void save()} loading={busy}>
              Save
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
