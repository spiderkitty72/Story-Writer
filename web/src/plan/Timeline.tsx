import { DndContext, DragOverlay } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { BookOpen, List, Plus, Table2 } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api, ApiError, del, get, patch, post } from '../api';
import { Menu, PromptModal, Select, TextArea, useMediaQuery } from '../components/menu';
import { Alert, Button, cx, Field, Modal, Segmented, Spinner } from '../components/ui';
import { useBook } from '../book/context';
import { PLOT_COLORS, type Plotline, type TimelineEvent } from '../lib/types';
import { collision, DropZone, SortableItem, useDragSensors, useMultiSort, type DragProps } from './dnd';

type Data = { plotlines: Plotline[]; events: TimelineEvent[] };
const NONE = 'none';
const cellId = (plotlineId: string, chapterId: string | null) => `cell:${plotlineId}:${chapterId ?? NONE}`;
const parseCell = (id: string) => {
  const [, plotlineId, ch] = id.split(':');
  return { plotlineId: plotlineId!, chapterId: ch === NONE ? null : ch! };
};

export function TimelinePage() {
  const { book } = useBook();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const load = useCallback(async () => {
    try {
      setData(await get<Data>(`/api/books/${book.id}/timeline`));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the timeline.');
    }
  }, [book.id]);
  useEffect(() => {
    void load();
  }, [load]);
  if (error) return <div className="p-6"><Alert>{error}</Alert></div>;
  if (!data) return <div className="flex h-full items-center justify-center text-muted"><Spinner /></div>;
  const key = data.events.map((e) => `${e.id}:${e.plotlineId}:${e.chapterId}:${e.position}`).join('|') + data.plotlines.map((p) => p.id).join(',');
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 sm:px-6">
        <div>
          <h2 className="font-serif text-2xl font-semibold">Timeline</h2>
          <p className="text-sm text-muted">Plotlines run across, chapters run along. Drag cards to move them; on a phone, press and hold.</p>
        </div>
        <Segmented
          label="View"
          value={view}
          onChange={setView}
          options={[
            { value: 'grid', label: 'Grid', icon: <Table2 className="size-4" /> },
            { value: 'list', label: 'By story date', icon: <List className="size-4" /> },
          ]}
        />
      </div>
      {view === 'grid' ? <Grid key={key} data={data} setData={setData} reload={load} /> : <DateList data={data} reload={load} />}
    </div>
  );
}

function Grid({ data, setData, reload }: { data: Data; setData: (d: Data) => void; reload: () => Promise<void> }) {
  const { book, chapters, canEdit } = useBook();
  const sensors = useDragSensors();
  const narrow = useMediaQuery('(max-width: 640px)');
  const [editing, setEditing] = useState<TimelineEvent | 'new' | null>(null);
  const [newIn, setNewIn] = useState<{ plotlineId: string; chapterId: string | null } | null>(null);
  const [renaming, setRenaming] = useState<Plotline | null>(null);
  const [addingLine, setAddingLine] = useState(false);
  const cols: { id: string | null; title: string; firstScene?: string }[] = [
    ...chapters.map((c) => ({ id: c.id as string | null, title: c.title, firstScene: c.scenes[0]?.id })),
    { id: null, title: 'Not placed yet' },
  ];
  const sort = useMultiSort(() => {
    const c: Record<string, string[]> = {};
    for (const p of data.plotlines) for (const col of cols) c[cellId(p.id, col.id)] = [];
    for (const e of data.events) (c[cellId(e.plotlineId, e.chapterId)] ??= []).push(e.id);
    return c;
  });
  const byId = new Map(data.events.map((e) => [e.id, e]));

  return (
    <div className="min-h-0 flex-1 overflow-auto p-4 sm:p-6">
      <DndContext
        sensors={sensors}
        collisionDetection={collision}
        onDragStart={(e) => sort.onDragStart(e.active.id)}
        onDragOver={sort.onDragOver}
        onDragEnd={async (e) => {
          const r = sort.onDragEnd(e);
          if (!r) return;
          const cell = parseCell(r.to);
          try {
            setData(await api<Data>('PUT', `/api/books/${book.id}/timeline/cell`, { ...cell, ids: r.items[r.to] }));
          } catch {
            await reload();
          }
        }}
        onDragCancel={sort.cancel}
      >
        <div className="grid w-max gap-px rounded-xl border border-border bg-border" style={{ gridTemplateColumns: narrow ? `7rem repeat(${cols.length}, 12rem)` : `10rem repeat(${cols.length}, 14rem)` }}>
          <div className="sticky left-0 z-10 bg-surface-2 p-2 text-xs font-semibold text-muted">Plotline</div>
          {cols.map((c) => (
            <div key={c.id ?? NONE} className="bg-surface-2 p-2 text-xs font-semibold">
              {c.firstScene ? (
                <Link to={`/books/${book.id}/scenes/${c.firstScene}`} className="inline-flex items-center gap-1 hover:text-accent" title="Write this chapter">
                  {c.title} <BookOpen className="size-3" />
                </Link>
              ) : (
                <span className="text-muted">{c.title}</span>
              )}
            </div>
          ))}
          {data.plotlines.map((p) => (
            <Row key={p.id}>
              <div className="sticky left-0 z-10 flex items-start justify-between gap-1 bg-surface p-2">
                <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
                  <span className="size-2.5 shrink-0 rounded-full" style={{ background: PLOT_COLORS[p.color] ?? PLOT_COLORS.accent }} />
                  <span className="break-words">{p.title}</span>
                </span>
                {canEdit && (
                  <Menu
                    items={[
                      { label: 'Rename', onSelect: () => setRenaming(p) },
                      ...Object.keys(PLOT_COLORS).map((c) => ({ label: `Colour: ${c}`, onSelect: async () => { await patch(`/api/plotlines/${p.id}`, { color: c }); await reload(); } })),
                      'divider' as const,
                      {
                        label: 'Delete plotline and its cards',
                        danger: true,
                        disabled: data.plotlines.length <= 1,
                        onSelect: async () => {
                          await del(`/api/plotlines/${p.id}`);
                          await reload();
                        },
                      },
                    ]}
                  />
                )}
              </div>
              {cols.map((c) => {
                const id = cellId(p.id, c.id);
                return (
                  <SortableContext key={id} id={id} items={sort.items[id] ?? []} strategy={verticalListSortingStrategy}>
                    <DropZone id={id} className="group flex min-h-24 flex-col gap-2 bg-surface p-2">
                      {(sort.items[id] ?? []).map((eid) => {
                        const ev = byId.get(eid);
                        return ev ? (
                          <SortableItem key={eid} id={eid} disabled={!canEdit}>
                            {(drag) => <EventCard ev={ev} color={p.color} drag={drag} onOpen={() => setEditing(ev)} />}
                          </SortableItem>
                        ) : null;
                      })}
                      {canEdit && (
                        <button
                          onClick={() => {
                            setNewIn({ plotlineId: p.id, chapterId: c.id });
                            setEditing('new');
                          }}
                          className="flex h-8 items-center justify-center gap-1 rounded-lg border border-dashed border-border text-xs text-muted opacity-60 group-hover:opacity-100 hover:text-text focus:opacity-100"
                          aria-label={`Add a card to ${p.title}, ${c.title}`}
                        >
                          <Plus className="size-3.5" /> Card
                        </button>
                      )}
                    </DropZone>
                  </SortableContext>
                );
              })}
            </Row>
          ))}
        </div>
        <DragOverlay>
          {sort.active && byId.get(sort.active) ? <EventCard ev={byId.get(sort.active)!} color={data.plotlines.find((p) => p.id === byId.get(sort.active!)!.plotlineId)?.color ?? 'accent'} lifted /> : null}
        </DragOverlay>
      </DndContext>
      {canEdit && (
        <Button className="mt-4" variant="secondary" onClick={() => setAddingLine(true)}>
          <Plus className="size-4" /> Add plotline
        </Button>
      )}
      <PromptModal
        open={addingLine}
        title="New plotline"
        label="Name"
        initial=""
        confirm="Add"
        onClose={() => setAddingLine(false)}
        onSubmit={async (v) => {
          await post(`/api/books/${book.id}/plotlines`, { title: v });
          await reload();
        }}
      />
      <PromptModal
        open={!!renaming}
        title="Rename plotline"
        label="Name"
        initial={renaming?.title ?? ''}
        onClose={() => setRenaming(null)}
        onSubmit={async (v) => {
          await patch(`/api/plotlines/${renaming!.id}`, { title: v });
          await reload();
        }}
      />
      {editing && (
        <EventModal
          ev={editing === 'new' ? null : editing}
          defaults={newIn}
          plotlines={data.plotlines}
          onClose={() => {
            setEditing(null);
            setNewIn(null);
          }}
          onSaved={reload}
        />
      )}
    </div>
  );
}

const Row = ({ children }: { children: ReactNode }) => <>{children}</>;

function EventCard({ ev, color, onOpen, lifted, drag }: { ev: TimelineEvent; color: string; onOpen?: () => void; lifted?: boolean; drag?: DragProps }) {
  return (
    <button
      type="button"
      {...drag}
      onClick={onOpen}
      className={cx('w-full rounded-lg border border-border bg-[var(--paper)] p-2 text-left text-sm shadow-sm hover:shadow', lifted && 'rotate-1 shadow-xl')}
      style={{ borderLeft: `4px solid ${PLOT_COLORS[color] ?? PLOT_COLORS.accent}` }}
    >
      <span className="block font-medium">{ev.title}</span>
      {ev.storyDate && <span className="block text-xs text-muted">{ev.storyDate}</span>}
      {ev.notesMd && <span className="mt-1 line-clamp-2 block text-xs text-muted">{ev.notesMd}</span>}
    </button>
  );
}

function EventModal({
  ev,
  defaults,
  plotlines,
  onClose,
  onSaved,
}: {
  ev: TimelineEvent | null;
  defaults: { plotlineId: string; chapterId: string | null } | null;
  plotlines: Plotline[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { book, chapters, canEdit } = useBook();
  const [title, setTitle] = useState(ev?.title ?? '');
  const [storyDate, setStoryDate] = useState(ev?.storyDate ?? '');
  const [notesMd, setNotes] = useState(ev?.notesMd ?? '');
  const [plotlineId, setPlotline] = useState(ev?.plotlineId ?? defaults?.plotlineId ?? plotlines[0]?.id ?? '');
  const [chapterId, setChapter] = useState<string>(ev?.chapterId ?? defaults?.chapterId ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!title.trim()) return;
    setBusy(true);
    try {
      const body = { title: title.trim(), storyDate, notesMd, plotlineId, chapterId: chapterId || null };
      if (ev) await patch(`/api/events/${ev.id}`, body);
      else await post(`/api/books/${book.id}/events`, body);
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  const chapter = chapters.find((c) => c.id === chapterId);
  return (
    <Modal open onClose={onClose} title={ev ? 'Timeline card' : 'New timeline card'}>
      <div className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        <Field label="What happens" value={title} autoFocus disabled={!canEdit} onChange={(e) => setTitle(e.target.value)} />
        <Field label="Story date" hint="Any format: “Day 3”, “Spring 1888”, “2041-06-02”." value={storyDate} disabled={!canEdit} onChange={(e) => setStoryDate(e.target.value)} />
        <TextArea label="Notes" rows={4} value={notesMd} disabled={!canEdit} onChange={(e) => setNotes(e.target.value)} />
        <div className="grid grid-cols-2 gap-3">
          <Select label="Plotline" value={plotlineId} disabled={!canEdit} onChange={(e) => setPlotline(e.target.value)} options={plotlines.map((p) => ({ value: p.id, label: p.title }))} />
          <Select label="Chapter" value={chapterId} disabled={!canEdit} onChange={(e) => setChapter(e.target.value)} options={[{ value: '', label: 'Not placed yet' }, ...chapters.map((c) => ({ value: c.id, label: c.title }))]} />
        </div>
        <div className="flex flex-wrap justify-between gap-2">
          <div className="flex gap-2">
            {chapter?.scenes[0] && (
              <Link to={`/books/${book.id}/scenes/${chapter.scenes[0].id}`} className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-border px-3 text-sm hover:bg-surface-2">
                <BookOpen className="size-4" /> Write {chapter.title}
              </Link>
            )}
            {ev && canEdit && (
              <Button
                variant="danger"
                onClick={async () => {
                  await del(`/api/events/${ev.id}`);
                  await onSaved();
                  onClose();
                }}
              >
                Delete
              </Button>
            )}
          </div>
          {canEdit && (
            <Button onClick={() => void save()} loading={busy} disabled={!title.trim()}>
              Save
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

function DateList({ data, reload }: { data: Data; reload: () => Promise<void> }) {
  const { chapters } = useBook();
  const [editing, setEditing] = useState<TimelineEvent | null>(null);
  const sorted = [...data.events].sort((a, b) => (a.storyDate || '￿').localeCompare(b.storyDate || '￿', undefined, { numeric: true }));
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
      {sorted.length === 0 ? (
        <p className="text-sm text-muted">No cards yet. Add some on the grid.</p>
      ) : (
        <ol className="relative ml-3 flex max-w-2xl flex-col gap-3 border-l-2 border-border pl-6">
          {sorted.map((e) => {
            const p = data.plotlines.find((x) => x.id === e.plotlineId);
            return (
              <li key={e.id} className="relative">
                <span className="absolute top-3 -left-[33px] size-3 rounded-full border-2 border-surface" style={{ background: PLOT_COLORS[p?.color ?? 'accent'] }} />
                <button onClick={() => setEditing(e)} className="w-full rounded-xl border border-border bg-surface p-3 text-left hover:bg-surface-2">
                  <span className="text-xs text-muted">{e.storyDate || 'No date'}</span>
                  <span className="block font-medium">{e.title}</span>
                  <span className="text-xs text-muted">
                    {p?.title}
                    {e.chapterId ? ` · ${chapters.find((c) => c.id === e.chapterId)?.title ?? ''}` : ''}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {editing && <EventModal ev={editing} defaults={null} plotlines={data.plotlines} onClose={() => setEditing(null)} onSaved={reload} />}
    </div>
  );
}
