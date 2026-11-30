import { ExternalLink, Flag, StickyNote, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { del, get, patch, post } from '../api';
import { Select, TextArea } from '../components/menu';
import { Button, cx, Spinner } from '../components/ui';
import { linkedEntities } from '../lib/names';
import type { Entity, Link as LinkT, Plan, Scene } from '../lib/types';
import { EntityAvatar, entityPath } from './codexWidgets';
import { useBook } from './context';

export const planPath = (bookId: string, planId: string, beatId?: string) => `/books/${bookId}/plan/methods/${planId}${beatId ? `#beat-${beatId}` : ''}`;
export const notePath = (bookId: string, noteId: string) => `/books/${bookId}/plan/notes/${noteId}`;

/** Planning side of a scene: point of view, who appears, beats it fulfils, Scene and Sequel answers. */
export function SceneContext({ sceneId }: { sceneId: string }) {
  const { book, chapters, entities, types, names, canEdit, patchScene, setPeek, templates } = useBook();
  const outline = chapters.flatMap((c) => c.scenes).find((s) => s.id === sceneId);
  const [text, setText] = useState('');
  const [links, setLinks] = useState<LinkT[] | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [adding, setAdding] = useState<'' | 'beat' | 'entity'>('');

  const load = useCallback(async () => {
    const [s, l, p] = await Promise.all([
      get<{ scene: Scene }>(`/api/scenes/${sceneId}`),
      get<{ links: LinkT[] }>(`/api/books/${book.id}/links?item=${sceneId}`),
      get<{ plans: Plan[] }>(`/api/books/${book.id}/plans`),
    ]);
    setText(s.scene.contentMd);
    setLinks(l.links);
    setPlans(p.plans);
  }, [sceneId, book.id]);
  // Reload when the scene saves (its version changes) so [[links]] typed in the editor show up.
  useEffect(() => {
    void load().catch(() => setLinks([]));
  }, [load, outline?.version]);

  const characters = entities.filter((e) => types.find((t) => t.id === e.typeId)?.key === 'character');
  const linkedHere = useMemo(() => linkedEntities(text, names), [text, names]);
  const explicit = (links ?? []).filter((l) => l.other.kind === 'entity');
  const beatLinks = (links ?? []).filter((l) => l.other.kind === 'beat');
  const noteLinks = (links ?? []).filter((l) => l.other.kind === 'note');
  const inScene: Entity[] = [];
  const add = (e?: Entity) => e && !inScene.some((x) => x.id === e.id) && inScene.push(e);
  add(entities.find((e) => e.id === outline?.povEntityId));
  linkedHere.forEach(add);
  explicit.forEach((l) => add(entities.find((e) => e.id === l.other.id)));
  const sceneSequel = plans.find((p) => p.templateKey === 'scene-sequel');
  const ssTemplate = templates.find((t) => t.key === 'scene-sequel');

  if (!outline) return null;
  const savePov = async (povEntityId: string | null) => {
    const r = await patch<{ scene: Scene }>(`/api/scenes/${sceneId}`, { povEntityId });
    patchScene(sceneId, r.scene);
  };
  const link = async (toKind: 'beat' | 'entity', toId: string) => {
    await post(`/api/books/${book.id}/links`, { fromKind: toKind, fromId: toId, toKind: 'scene', toId: sceneId });
    setAdding('');
    await load();
  };
  const unlink = async (id: string) => {
    await del(`/api/links/${id}`);
    await load();
  };

  return (
    <div className="flex flex-col gap-5">
      <Select
        label="Point of view"
        value={outline.povEntityId ?? ''}
        disabled={!canEdit}
        onChange={(e) => void savePov(e.target.value || null)}
        options={[{ value: '', label: 'Not set' }, ...characters.map((c) => ({ value: c.id, label: c.name }))]}
      />

      <section>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-medium">In this scene</h3>
          {canEdit && (
            <button className="text-xs text-accent hover:underline" onClick={() => setAdding(adding === 'entity' ? '' : 'entity')}>
              {adding === 'entity' ? 'Cancel' : 'Add'}
            </button>
          )}
        </div>
        {adding === 'entity' && (
          <Select
            label="Add a codex entry"
            value=""
            onChange={(e) => e.target.value && void link('entity', e.target.value)}
            options={[{ value: '', label: 'Choose…' }, ...entities.filter((e) => !inScene.some((x) => x.id === e.id)).map((e) => ({ value: e.id, label: e.name }))]}
          />
        )}
        {links === null ? (
          <Spinner className="size-4" />
        ) : inScene.length === 0 ? (
          <p className="text-xs text-muted">Type [[ and a name in the text, set a point of view, or add entries here.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {inScene.map((e) => {
              const ex = explicit.find((l) => l.other.id === e.id);
              return (
                <li key={e.id} className="group flex items-center gap-2 rounded-lg px-1 py-1 hover:bg-surface-2">
                  <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setPeek(e.id)} title="Show here">
                    <EntityAvatar entity={e} type={types.find((t) => t.id === e.typeId)} size="sm" />
                    <span className="truncate text-sm">{e.name}</span>
                    {e.id === outline.povEntityId && <span className="rounded bg-accent-soft px-1.5 text-[11px] text-accent">POV</span>}
                  </button>
                  <Link to={entityPath(book.id, e.id)} className="p-1 text-muted hover:text-text" aria-label={`Open ${e.name}`} title="Open sheet">
                    <ExternalLink className="size-3.5" />
                  </Link>
                  {ex && canEdit && (
                    <button className="p-1 text-muted hover:text-danger" onClick={() => void unlink(ex.id)} aria-label="Remove">
                      <X className="size-3.5" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-medium">Beats</h3>
          {canEdit && plans.some((p) => p.beats.length) && (
            <button className="text-xs text-accent hover:underline" onClick={() => setAdding(adding === 'beat' ? '' : 'beat')}>
              {adding === 'beat' ? 'Cancel' : 'Add'}
            </button>
          )}
        </div>
        {adding === 'beat' && (
          <select
            className="mb-2 h-10 w-full rounded-lg border border-border bg-surface px-2 text-sm"
            value=""
            aria-label="Link a beat"
            onChange={(e) => e.target.value && void link('beat', e.target.value)}
          >
            <option value="">Choose a beat…</option>
            {plans
              .filter((p) => p.beats.length)
              .map((p) => (
                <optgroup key={p.id} label={p.title}>
                  {p.beats.map((b) => (
                    <option key={b.id} value={b.id} disabled={beatLinks.some((l) => l.other.id === b.id)}>
                      {b.title}
                    </option>
                  ))}
                </optgroup>
              ))}
          </select>
        )}
        {beatLinks.length === 0 ? (
          <p className="text-xs text-muted">{plans.some((p) => p.beats.length) ? 'Link the story beats this scene delivers.' : 'Switch on a planning method under Plan to link beats.'}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {beatLinks.map((l) => {
              const plan = plans.find((p) => p.beats.some((b) => b.id === l.other.id));
              return (
                <li key={l.id} className="flex items-center gap-2 rounded-lg px-1 py-1 hover:bg-surface-2">
                  <Flag className="size-4 shrink-0 text-accent" />
                  <Link to={plan ? planPath(book.id, plan.id, l.other.id) : '#'} className="min-w-0 flex-1 truncate text-sm hover:underline">
                    {l.other.title} <span className="text-xs text-muted">· {l.other.sub}</span>
                  </Link>
                  {canEdit && (
                    <button className="p-1 text-muted hover:text-danger" onClick={() => void unlink(l.id)} aria-label="Remove">
                      <X className="size-3.5" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {noteLinks.length > 0 && (
        <section>
          <h3 className="mb-2 text-sm font-medium">Notes</h3>
          <ul className="flex flex-col gap-1">
            {noteLinks.map((l) => (
              <li key={l.id}>
                <Link to={notePath(book.id, l.other.id)} className="flex items-center gap-2 rounded-lg px-1 py-1 text-sm hover:bg-surface-2">
                  <StickyNote className="size-4 text-muted" />
                  {l.other.title}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {sceneSequel && ssTemplate?.shape === 'scene_fields' && (
        <SceneFields key={sceneId} sceneId={sceneId} templateKey="scene-sequel" fields={ssTemplate.fields} title={sceneSequel.title} />
      )}
    </div>
  );
}

export function SceneFields({ sceneId, templateKey, fields, title, compact }: { sceneId: string; templateKey: string; fields: { key: string; label: string; help?: string; group?: string }[]; title: string; compact?: boolean }) {
  const { chapters, canEdit, patchScene } = useBook();
  const s = chapters.flatMap((c) => c.scenes).find((x) => x.id === sceneId);
  const [vals, setVals] = useState<Record<string, string>>(s?.fields?.[templateKey] ?? {});
  const save = async (key: string) => {
    if (!s || (s.fields?.[templateKey]?.[key] ?? '') === (vals[key] ?? '')) return;
    const r = await patch<{ scene: Scene }>(`/api/scenes/${sceneId}`, { fields: { [templateKey]: { ...(s.fields?.[templateKey] ?? {}), [key]: vals[key] ?? '' } } });
    patchScene(sceneId, r.scene);
  };
  return (
    <section className={cx(!compact && 'border-t border-border pt-4')}>
      {!compact && <h3 className="mb-2 text-sm font-medium">{title}</h3>}
      <div className={cx('grid gap-3', compact && 'sm:grid-cols-2 lg:grid-cols-3')}>
        {fields.map((f) => (
          <TextArea
            key={f.key}
            label={f.group ? `${f.group}: ${f.label}` : f.label}
            rows={2}
            placeholder={f.help}
            disabled={!canEdit}
            value={vals[f.key] ?? ''}
            onChange={(e) => setVals((v) => ({ ...v, [f.key]: e.target.value }))}
            onBlur={() => void save(f.key)}
          />
        ))}
      </div>
    </section>
  );
}

/** A read-only look at a codex entry beside the text. */
export function EntityPeek({ entityId, onClose }: { entityId: string; onClose: () => void }) {
  const { book, entities, types } = useBook();
  const navigate = useNavigate();
  const e = entities.find((x) => x.id === entityId);
  if (!e) return <p className="text-sm text-muted">That entry was deleted.</p>;
  const type = types.find((t) => t.id === e.typeId);
  const filled = (type?.fields ?? []).filter((f) => e.fields[f.key]?.trim());
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <EntityAvatar entity={e} type={type} size="lg" />
        <div className="min-w-0 flex-1">
          <h3 className="font-serif text-xl font-semibold">{e.name}</h3>
          <p className="text-xs text-muted">
            {type?.name}
            {e.aliases.length ? ` · also ${e.aliases.join(', ')}` : ''}
          </p>
        </div>
        <button onClick={onClose} className="p-1 text-muted hover:text-text" aria-label="Close entry">
          <X className="size-4" />
        </button>
      </div>
      {e.summary && <p className="text-sm whitespace-pre-wrap">{e.summary}</p>}
      <dl className="flex flex-col gap-3">
        {filled.map((f) => (
          <div key={f.key}>
            <dt className="text-xs font-medium text-muted">{f.label}</dt>
            <dd className="text-sm whitespace-pre-wrap">{e.fields[f.key]}</dd>
          </div>
        ))}
      </dl>
      {!e.summary && !filled.length && <p className="text-sm text-muted">Nothing filled in yet.</p>}
      <Button variant="secondary" size="sm" onClick={() => navigate(entityPath(book.id, e.id))}>
        <ExternalLink className="size-4" /> Open full sheet
      </Button>
    </div>
  );
}

