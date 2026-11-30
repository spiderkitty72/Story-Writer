import { ArrowLeft, ArrowDown, ArrowUp, BookOpen, Camera, Flag, Plus, Search, Settings2, Sparkles, StickyNote, Trash2, X } from 'lucide-react';
import { FillSheetModal } from '../ai/FillSheet';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError, del, get, patch, post, upload } from '../api';
import { Menu, Select, TextArea } from '../components/menu';
import { Alert, Button, cx, Field, Modal, Spinner, Toggle } from '../components/ui';
import { EntityAvatar, entityPath, ICON_CHOICES, NewEntityModal, TypeIcon } from '../book/codexWidgets';
import { useBook } from '../book/context';
import { notePath, planPath } from '../book/SceneContext';
import type { Entity, EntityType, FieldDef, Link as LinkT, Plan } from '../lib/types';
import { useMediaQuery } from '../components/menu';

type Mention = { sceneId: string; sceneTitle: string; chapterTitle: string; count: number; pov: boolean; first: { from: number; to: number } | null };
type Full = { entity: Entity; links: LinkT[]; mentions: Mention[]; noteMentions: { noteId: string; title: string }[] };

export function CodexPage() {
  const { entityId } = useParams();
  const desktop = useMediaQuery('(min-width: 900px)');
  if (!desktop) return entityId ? <EntitySheet key={entityId} entityId={entityId} back /> : <CodexList />;
  return (
    <div className="flex h-full min-h-0">
      <aside className="w-80 shrink-0 border-r border-border bg-surface">
        <CodexList />
      </aside>
      <div className="min-w-0 flex-1">{entityId ? <EntitySheet key={entityId} entityId={entityId} /> : <EmptySheet />}</div>
    </div>
  );
}

function EmptySheet() {
  const { entities } = useBook();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-muted">
      <BookOpen className="size-10 opacity-50" />
      <p className="max-w-sm text-sm">
        {entities.length
          ? 'Pick an entry to see its sheet.'
          : 'The codex holds your characters, places, items and lore. Add an entry, then type [[ and its name while writing to link to it.'}
      </p>
    </div>
  );
}

function CodexList() {
  const { book, types, entities, canEdit } = useBook();
  const { entityId } = useParams();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<string>('all');
  const [creating, setCreating] = useState(false);
  const [editTypes, setEditTypes] = useState(false);
  const shown = entities.filter(
    (e) => (filter === 'all' || e.typeId === filter) && (!q || [e.name, ...e.aliases, e.summary].some((s) => s.toLowerCase().includes(q.toLowerCase()))),
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-col gap-2 border-b border-border p-3">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search the codex"
              aria-label="Search the codex"
              className="h-10 w-full rounded-lg border border-border bg-surface pr-3 pl-9 text-[15px] focus:border-accent focus:ring-4 focus:ring-[var(--ring)] focus:outline-none"
            />
          </div>
          {canEdit && (
            <Button size="sm" onClick={() => setCreating(true)} aria-label="New entry">
              <Plus className="size-4" /> New
            </Button>
          )}
        </div>
        <div className="flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]">
          {[{ id: 'all', name: 'All', icon: 'book' }, ...types].map((t) => (
            <button
              key={t.id}
              onClick={() => setFilter(t.id)}
              className={cx(
                'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium',
                filter === t.id ? 'border-accent bg-accent-soft text-accent' : 'border-border text-muted hover:text-text',
              )}
            >
              {t.id !== 'all' && <TypeIcon icon={t.icon} className="size-3.5" />}
              {t.name}
            </button>
          ))}
          {canEdit && (
            <button onClick={() => setEditTypes(true)} className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-xs text-muted hover:text-text" title="Edit entry types and fields">
              <Settings2 className="size-3.5" /> Types
            </button>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {shown.length === 0 ? (
          <p className="p-4 text-center text-sm text-muted">{entities.length ? 'Nothing matches.' : 'No entries yet.'}</p>
        ) : (
          (filter === 'all' ? types : types.filter((t) => t.id === filter)).map((t) => {
            const list = shown.filter((e) => e.typeId === t.id);
            if (!list.length) return null;
            return (
              <div key={t.id} className="mb-3">
                <h3 className="flex items-center gap-1.5 px-2 py-1 text-xs font-semibold tracking-wide text-muted uppercase">
                  <TypeIcon icon={t.icon} className="size-3.5" /> {t.name}
                </h3>
                {list.map((e) => (
                  <Link
                    key={e.id}
                    to={entityPath(book.id, e.id)}
                    className={cx('flex items-center gap-3 rounded-lg px-2 py-2', e.id === entityId ? 'bg-accent-soft' : 'hover:bg-surface-2')}
                  >
                    <EntityAvatar entity={e} type={t} />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{e.name}</span>
                      <span className="block truncate text-xs text-muted">{e.summary || (e.fields.role ?? '') || t.name}</span>
                    </span>
                  </Link>
                ))}
              </div>
            );
          })
        )}
      </div>
      <NewEntityModal
        open={creating}
        onClose={() => setCreating(false)}
        initialTypeId={filter !== 'all' ? filter : undefined}
        onCreated={(e) => navigate(entityPath(book.id, e.id))}
      />
      <TypesModal open={editTypes} onClose={() => setEditTypes(false)} />
    </div>
  );
}

function EntitySheet({ entityId, back }: { entityId: string; back?: boolean }) {
  const { book, types, entities, canEdit, setEntity, removeEntity } = useBook();
  const navigate = useNavigate();
  const [full, setFull] = useState<Full | null>(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<Partial<Entity> & { aliasText?: string }>({});
  const [saved, setSaved] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await get<Full>(`/api/entities/${entityId}`);
      setFull(r);
      setDraft({ ...r.entity, aliasText: r.entity.aliases.join(', ') });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load this entry.');
    }
  }, [entityId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <div className="p-6"><Alert>{error}</Alert></div>;
  if (!full) return <div className="flex h-full items-center justify-center text-muted"><Spinner /></div>;
  const e = entities.find((x) => x.id === entityId) ?? full.entity;
  const type = types.find((t) => t.id === e.typeId);

  const save = async (fields: Partial<Entity>) => {
    try {
      const r = await patch<{ entity: Entity }>(`/api/entities/${entityId}`, fields);
      setEntity(r.entity);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1200);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.');
    }
  };
  const blurSave = (key: 'name' | 'summary') => {
    const v = (draft[key] as string | undefined) ?? '';
    if (key === 'name' && !v.trim()) return setDraft((d) => ({ ...d, name: e.name }));
    if (v !== e[key]) void save({ [key]: v });
  };
  const fieldSave = (k: string) => {
    const v = draft.fields?.[k] ?? '';
    if (v !== (e.fields[k] ?? '')) void save({ fields: { [k]: v } });
  };
  const setField = (k: string, v: string) => setDraft((d) => ({ ...d, fields: { ...(d.fields ?? {}), [k]: v } }));

  const onImage = async (file: File) => {
    try {
      const r = await upload<{ asset: { id: string } }>(`/api/books/${book.id}/assets`, file, file.type);
      await save({ imageId: r.asset.id });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Upload failed.');
    }
  };

  const groups = new Map<string, FieldDef[]>();
  for (const f of type?.fields ?? []) {
    const g = f.group ?? '';
    groups.set(g, [...(groups.get(g) ?? []), f]);
  }
  const otherLinks = full.links.filter((l) => l.other.kind !== 'entity');
  const relationships = full.links.filter((l) => l.other.kind === 'entity');

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-6 p-4 pb-24 sm:p-8">
        {back && (
          <Link to={`/books/${book.id}/plan/codex`} className="inline-flex items-center gap-1 text-sm text-muted hover:text-text">
            <ArrowLeft className="size-4" /> Codex
          </Link>
        )}
        <div className="flex items-start gap-4">
          <div className="relative">
            <EntityAvatar entity={e} type={type} size="lg" />
            {canEdit && (
              <button
                onClick={() => fileRef.current?.click()}
                className="absolute -right-1 -bottom-1 flex size-8 items-center justify-center rounded-full border border-border bg-surface shadow hover:bg-surface-2"
                aria-label="Change picture"
                title="Change picture"
              >
                <Camera className="size-4" />
              </button>
            )}
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(ev) => ev.target.files?.[0] && void onImage(ev.target.files[0])} />
          </div>
          <div className="min-w-0 flex-1">
            <input
              value={draft.name ?? ''}
              disabled={!canEdit}
              onChange={(ev) => setDraft((d) => ({ ...d, name: ev.target.value }))}
              onBlur={() => blurSave('name')}
              aria-label="Name"
              className="w-full rounded-lg border border-transparent bg-transparent px-1 font-serif text-3xl font-semibold hover:border-border focus:border-accent focus:outline-none"
            />
            <div className="mt-1 flex flex-wrap items-center gap-2 px-1 text-sm text-muted">
              <TypeIcon icon={type?.icon ?? 'file'} className="size-4" />
              {canEdit ? (
                <select
                  value={e.typeId}
                  aria-label="Type"
                  onChange={(ev) => void save({ typeId: ev.target.value })}
                  className="rounded border border-transparent bg-transparent hover:border-border"
                >
                  {types.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              ) : (
                type?.name
              )}
              {saved && <span className="text-success">Saved</span>}
            </div>
          </div>
          {canEdit && (
            <Button size="sm" variant="secondary" onClick={() => setAiOpen(true)} title="Fill in this sheet from the prose with AI">
              <Sparkles className="size-4" /> <span className="hidden sm:inline">AI</span>
            </Button>
          )}
          {canEdit && (
            <Menu
              items={[
                ...(e.imageId ? [{ label: 'Remove picture', onSelect: () => void save({ imageId: null }) }] : []),
                { label: 'Delete entry', danger: true, onSelect: () => setConfirmDelete(true) },
              ]}
            />
          )}
        </div>

        {aiOpen && (
          <FillSheetModal
            open
            onClose={() => setAiOpen(false)}
            bookId={book.id}
            entity={e}
            type={type}
            onApply={async (p) => {
              await save(p);
              await load();
            }}
          />
        )}
        <Field
          label="Also known as"
          hint="Other names, separated by commas. [[Links]] and right-click work with these too."
          value={draft.aliasText ?? ''}
          disabled={!canEdit}
          onChange={(ev) => setDraft((d) => ({ ...d, aliasText: ev.target.value }))}
          onBlur={() => {
            const list = (draft.aliasText ?? '').split(',').map((s) => s.trim()).filter(Boolean);
            if (list.join('|') !== e.aliases.join('|')) void save({ aliases: list });
          }}
        />
        <TextArea
          label="Summary"
          rows={3}
          disabled={!canEdit}
          placeholder="One or two lines. This shows on hover cards while you write."
          value={draft.summary ?? ''}
          onChange={(ev) => setDraft((d) => ({ ...d, summary: ev.target.value }))}
          onBlur={() => blurSave('summary')}
        />

        {[...groups.entries()].map(([g, fields]) => (
          <details key={g || '_'} open={g !== 'Interview'} className="group flex flex-col gap-4">
            {g ? (
              <summary className="mb-4 flex cursor-pointer list-none items-center justify-between border-b border-border pb-1 font-serif text-lg font-semibold">
                {g}
                <span className="font-sans text-xs font-normal text-muted group-open:hidden">
                  {fields.filter((f) => e.fields[f.key]?.trim()).length}/{fields.length} filled · show
                </span>
              </summary>
            ) : (
              <summary className="hidden" />
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              {fields.map((f) => {
                const val = draft.fields?.[f.key] ?? '';
                if (f.kind === 'longtext')
                  return (
                    <TextArea
                      key={f.key}
                      className="sm:col-span-2"
                      label={f.label}
                      rows={3}
                      placeholder={f.help}
                      disabled={!canEdit}
                      value={val}
                      onChange={(ev) => setField(f.key, ev.target.value)}
                      onBlur={() => fieldSave(f.key)}
                    />
                  );
                if (f.kind === 'select')
                  return (
                    <Select
                      key={f.key}
                      label={f.label}
                      disabled={!canEdit}
                      value={val}
                      onChange={(ev) => {
                        setField(f.key, ev.target.value);
                        void save({ fields: { [f.key]: ev.target.value } });
                      }}
                      options={[{ value: '', label: '—' }, ...(f.options ?? []).map((o) => ({ value: o, label: o })), ...(val && !f.options?.includes(val) ? [{ value: val, label: val }] : [])]}
                    />
                  );
                return (
                  <Field
                    key={f.key}
                    label={f.label}
                    hint={f.help}
                    type={f.kind === 'number' ? 'number' : 'text'}
                    disabled={!canEdit}
                    value={val}
                    onChange={(ev) => setField(f.key, ev.target.value)}
                    onBlur={() => fieldSave(f.key)}
                  />
                );
              })}
            </div>
          </details>
        ))}

        <Relationships entity={e} links={relationships} onChange={load} />

        <section className="flex flex-col gap-2">
          <h2 className="border-b border-border pb-1 font-serif text-lg font-semibold">Appears in</h2>
          {full.mentions.length === 0 && otherLinks.length === 0 && full.noteMentions.length === 0 ? (
            <p className="text-sm text-muted">
              Not mentioned yet. While writing, type <code className="rounded bg-surface-2 px-1">[[{e.name}]]</code>, or right-click the name and choose “Make this a [[link]]”.
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {full.mentions.map((m) => (
                <li key={m.sceneId}>
                  <Link
                    to={`/books/${book.id}/scenes/${m.sceneId}`}
                    state={m.first ? { select: m.first } : undefined}
                    className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-surface-2"
                  >
                    <BookOpen className="size-4 shrink-0 text-accent" />
                    <span className="min-w-0 flex-1 truncate text-sm">
                      {m.sceneTitle} <span className="text-muted">· {m.chapterTitle}</span>
                    </span>
                    {m.pov && <span className="rounded bg-accent-soft px-1.5 text-[11px] text-accent">POV</span>}
                    {m.count > 0 && <span className="text-xs text-muted tabular-nums">{m.count}×</span>}
                  </Link>
                </li>
              ))}
              {otherLinks.map((l) => (
                <li key={l.id}>
                  <OtherLink l={l} />
                </li>
              ))}
              {full.noteMentions.map((n) => (
                <li key={n.noteId}>
                  <Link to={notePath(book.id, n.noteId)} className="flex items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-surface-2">
                    <StickyNote className="size-4 text-muted" /> {n.title} <span className="text-muted">· Note</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="flex items-center justify-between gap-4 rounded-xl border border-border p-4">
          <div>
            <p className="text-sm font-medium">Use as AI context</p>
            <p className="text-xs text-muted">When AI tools arrive, entries switched on here are sent along as background.</p>
          </div>
          <Toggle label="Use as AI context" checked={e.includeInAi} disabled={!canEdit} onChange={(v) => void save({ includeInAi: v })} />
        </div>
      </div>

      <Modal open={confirmDelete} onClose={() => setConfirmDelete(false)} title={`Delete ${e.name}?`}>
        <p className="mb-4 text-sm text-muted">The sheet and its relationships are deleted. [[Links]] to it in your text stay as text.</p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirmDelete(false)}>Cancel</Button>
          <Button
            variant="danger"
            onClick={async () => {
              await del(`/api/entities/${e.id}`);
              removeEntity(e.id);
              navigate(`/books/${book.id}/plan/codex`);
            }}
          >
            Delete
          </Button>
        </div>
      </Modal>
    </div>
  );
}

function OtherLink({ l }: { l: LinkT }) {
  const { book } = useBook();
  const [plans, setPlans] = useState<Plan[] | null>(null);
  useEffect(() => {
    if (l.other.kind === 'beat') void get<{ plans: Plan[] }>(`/api/books/${book.id}/plans`).then((r) => setPlans(r.plans));
  }, [l.other.kind, book.id]);
  const to =
    l.other.kind === 'scene'
      ? `/books/${book.id}/scenes/${l.other.id}`
      : l.other.kind === 'note'
        ? notePath(book.id, l.other.id)
        : l.other.kind === 'beat'
          ? planPath(book.id, plans?.find((p) => p.beats.some((b) => b.id === l.other.id))?.id ?? '', l.other.id)
          : l.other.kind === 'event'
            ? `/books/${book.id}/plan/timeline`
            : `/books/${book.id}`;
  const Icon = l.other.kind === 'beat' ? Flag : l.other.kind === 'note' ? StickyNote : BookOpen;
  return (
    <Link to={to} className="flex items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-surface-2">
      <Icon className="size-4 shrink-0 text-accent" />
      <span className="truncate">
        {l.other.title} <span className="text-muted">· {l.other.sub}</span>
        {l.label && <span className="text-muted"> · {l.label}</span>}
      </span>
    </Link>
  );
}

function Relationships({ entity, links, onChange }: { entity: Entity; links: LinkT[]; onChange: () => Promise<void> }) {
  const { book, entities, types, canEdit } = useBook();
  const [adding, setAdding] = useState(false);
  const [other, setOther] = useState('');
  const [label, setLabel] = useState('');
  const add = async () => {
    if (!other) return;
    await post(`/api/books/${book.id}/links`, { fromKind: 'entity', fromId: entity.id, toKind: 'entity', toId: other, label });
    setAdding(false);
    setOther('');
    setLabel('');
    await onChange();
  };
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between border-b border-border pb-1">
        <h2 className="font-serif text-lg font-semibold">Relationships</h2>
        {canEdit && !adding && (
          <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
            <Plus className="size-4" /> Add
          </Button>
        )}
      </div>
      {adding && (
        <div className="flex flex-col gap-2 rounded-xl border border-border p-3 sm:flex-row sm:items-end">
          <Select
            className="flex-1"
            label="With"
            value={other}
            onChange={(e) => setOther(e.target.value)}
            options={[{ value: '', label: 'Choose…' }, ...entities.filter((x) => x.id !== entity.id && !links.some((l) => l.other.id === x.id)).map((x) => ({ value: x.id, label: x.name }))]}
          />
          <Field className="flex-1" label="How they relate" placeholder="sister, rival, works at…" value={label} onChange={(e) => setLabel(e.target.value)} />
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void add()} disabled={!other}>Add</Button>
            <Button size="sm" variant="secondary" onClick={() => setAdding(false)}>Cancel</Button>
          </div>
        </div>
      )}
      {links.length === 0 && !adding ? (
        <p className="text-sm text-muted">No relationships yet.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {links.map((l) => {
            const o = entities.find((x) => x.id === l.other.id);
            return (
              <li key={l.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-2">
                {o && <EntityAvatar entity={o} type={types.find((t) => t.id === o.typeId)} size="sm" />}
                <Link to={entityPath(book.id, l.other.id)} className="min-w-0 flex-1 truncate text-sm font-medium hover:underline">
                  {l.other.title}
                </Link>
                <RelLabel link={l} onSaved={onChange} />
                {canEdit && (
                  <button className="p-1 text-muted hover:text-danger" aria-label="Remove relationship" onClick={async () => { await del(`/api/links/${l.id}`); await onChange(); }}>
                    <X className="size-4" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function RelLabel({ link, onSaved }: { link: LinkT; onSaved: () => Promise<void> }) {
  const { canEdit } = useBook();
  const [v, setV] = useState(link.label);
  return (
    <input
      value={v}
      disabled={!canEdit}
      placeholder="relationship"
      aria-label="Relationship"
      onChange={(e) => setV(e.target.value)}
      onBlur={async () => {
        if (v !== link.label) {
          await patch(`/api/links/${link.id}`, { label: v });
          await onSaved();
        }
      }}
      className="w-36 rounded border border-transparent bg-transparent px-1.5 py-0.5 text-right text-sm text-muted hover:border-border focus:border-accent focus:outline-none sm:w-48"
    />
  );
}

// ---------------------------------------------------------------- Entry types editor

const keyFor = (label: string, taken: string[]) => {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'field';
  let k = base;
  for (let i = 2; taken.includes(k); i++) k = `${base}_${i}`;
  return k;
};

function TypesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { book, types, entities, reloadCodex } = useBook();
  const [sel, setSel] = useState<string>('');
  const [draft, setDraft] = useState<EntityType | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open && !sel && types[0]) setSel(types[0].id);
  }, [open, sel, types]);
  useEffect(() => {
    const t = types.find((x) => x.id === sel);
    setDraft(t ? structuredClone(t) : null);
    setError('');
  }, [sel, types]);
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(types.find((x) => x.id === sel)), [draft, types, sel]);

  const saveType = async () => {
    if (!draft) return;
    setBusy(true);
    setError('');
    try {
      await patch(`/api/entity-types/${draft.id}`, { name: draft.name, icon: draft.icon, fields: draft.fields });
      await reloadCodex();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  const setF = (i: number, patchF: Partial<FieldDef>) => setDraft((d) => d && { ...d, fields: d.fields.map((f, j) => (j === i ? { ...f, ...patchF } : f)) });
  const move = (i: number, dir: -1 | 1) =>
    setDraft((d) => {
      if (!d) return d;
      const f = [...d.fields];
      const j = i + dir;
      if (j < 0 || j >= f.length) return d;
      [f[i], f[j]] = [f[j]!, f[i]!];
      return { ...d, fields: f };
    });

  return (
    <Modal open={open} onClose={onClose} title="Entry types" wide>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap gap-1.5">
          {types.map((t) => (
            <button
              key={t.id}
              onClick={() => setSel(t.id)}
              className={cx('inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm', sel === t.id ? 'border-accent bg-accent-soft text-accent' : 'border-border text-muted hover:text-text')}
            >
              <TypeIcon icon={t.icon} className="size-3.5" /> {t.name}
            </button>
          ))}
          <button
            onClick={async () => {
              const r = await post<{ type: EntityType }>(`/api/books/${book.id}/entity-types`, { name: 'New type' });
              await reloadCodex();
              setSel(r.type.id);
            }}
            className="inline-flex h-8 items-center gap-1 rounded-full border border-dashed border-border px-3 text-sm text-muted hover:text-text"
          >
            <Plus className="size-3.5" /> New type
          </button>
        </div>
        {error && <Alert>{error}</Alert>}
        {draft && (
          <>
            <div className="flex gap-3">
              <Field className="flex-1" label="Name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              <Select label="Icon" value={draft.icon} onChange={(e) => setDraft({ ...draft, icon: e.target.value })} options={ICON_CHOICES.map((i) => ({ value: i, label: i }))} />
            </div>
            <div className="flex max-h-[45vh] flex-col gap-2 overflow-y-auto pr-1">
              {draft.fields.map((f, i) => (
                <div key={f.key} className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-2">
                  <input
                    value={f.label}
                    aria-label="Field label"
                    onChange={(e) => setF(i, { label: e.target.value })}
                    className="h-9 min-w-40 flex-1 rounded-md border border-border bg-surface px-2 text-sm"
                  />
                  <select value={f.kind} aria-label="Field kind" onChange={(e) => setF(i, { kind: e.target.value as FieldDef['kind'] })} className="h-9 rounded-md border border-border bg-surface px-2 text-sm">
                    <option value="text">Short text</option>
                    <option value="longtext">Long text</option>
                    <option value="number">Number</option>
                    <option value="select">Choice</option>
                  </select>
                  <input
                    value={f.group ?? ''}
                    placeholder="Section"
                    aria-label="Section"
                    onChange={(e) => setF(i, { group: e.target.value || undefined })}
                    className="h-9 w-28 rounded-md border border-border bg-surface px-2 text-sm"
                  />
                  {f.kind === 'select' && (
                    <input
                      value={(f.options ?? []).join(', ')}
                      placeholder="Choices, comma separated"
                      aria-label="Choices"
                      onChange={(e) => setF(i, { options: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })}
                      className="h-9 w-full rounded-md border border-border bg-surface px-2 text-sm"
                    />
                  )}
                  <div className="ml-auto flex">
                    <button className="p-1.5 text-muted hover:text-text" aria-label="Move up" onClick={() => move(i, -1)}><ArrowUp className="size-4" /></button>
                    <button className="p-1.5 text-muted hover:text-text" aria-label="Move down" onClick={() => move(i, 1)}><ArrowDown className="size-4" /></button>
                    <button className="p-1.5 text-muted hover:text-danger" aria-label="Remove field" onClick={() => setDraft({ ...draft, fields: draft.fields.filter((_, j) => j !== i) })}><Trash2 className="size-4" /></button>
                  </div>
                </div>
              ))}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setDraft({ ...draft, fields: [...draft.fields, { key: keyFor('New field', draft.fields.map((f) => f.key)), label: 'New field', kind: 'longtext' }] })}
              >
                <Plus className="size-4" /> Add field
              </Button>
            </div>
            <p className="text-xs text-muted">Removing a field hides it on every sheet of this type; what was typed stays saved and comes back if you add the field again.</p>
            <div className="flex flex-wrap justify-between gap-2">
              <Button
                variant="danger"
                size="sm"
                onClick={async () => {
                  setError('');
                  try {
                    await del(`/api/entity-types/${draft.id}`);
                    setSel('');
                    await reloadCodex();
                  } catch (err) {
                    setError(err instanceof ApiError ? err.message : 'Could not delete.');
                  }
                }}
                disabled={entities.some((e) => e.typeId === draft.id)}
                title={entities.some((e) => e.typeId === draft.id) ? 'Move or delete its entries first' : undefined}
              >
                Delete type
              </Button>
              <Button onClick={() => void saveType()} loading={busy} disabled={!dirty || !draft.name.trim()}>
                Save changes
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
