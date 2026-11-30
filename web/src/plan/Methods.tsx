import { ArrowLeft, BookOpen, Columns2, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { api, ApiError, del, get, patch, post } from '../api';
import { Menu, PromptModal, TextArea, useMediaQuery } from '../components/menu';
import { ConvertPlanModal } from '../ai/ConvertPlan';
import { Alert, Button, cx, Modal, Spinner } from '../components/ui';
import { useBook } from '../book/context';
import { planPath, SceneFields } from '../book/SceneContext';
import type { Beat, Plan, PlanTemplate } from '../lib/types';

export function MethodsPage() {
  const { planId } = useParams();
  const { book, canEdit, templates } = useBook();
  const navigate = useNavigate();
  const wide = useMediaQuery('(min-width: 1100px)');
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [error, setError] = useState('');
  const [picking, setPicking] = useState(false);
  const [compare, setCompare] = useState<string>('');

  const load = useCallback(async () => {
    try {
      setPlans((await get<{ plans: Plan[] }>(`/api/books/${book.id}/plans`)).plans);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load plans.');
    }
  }, [book.id]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (plans?.length && !planId) navigate(planPath(book.id, plans[0]!.id), { replace: true });
  }, [plans, planId, navigate, book.id]);

  if (error) return <div className="p-6"><Alert>{error}</Alert></div>;
  if (!plans) return <div className="flex h-full items-center justify-center text-muted"><Spinner /></div>;

  const add = async (templateKey: string) => {
    const r = await post<{ plan: Plan }>(`/api/books/${book.id}/plans`, { templateKey });
    setPicking(false);
    await load();
    navigate(planPath(book.id, r.plan.id));
  };
  const current = plans.find((p) => p.id === planId);
  const other = plans.find((p) => p.id === compare && p.id !== planId);

  if (!plans.length || picking)
    return (
      <div className="h-full overflow-y-auto">
        <div className="mx-auto max-w-5xl p-4 sm:p-8">
          {plans.length > 0 && (
            <button className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-text" onClick={() => setPicking(false)}>
              <ArrowLeft className="size-4" /> Back to your plans
            </button>
          )}
          <h2 className="font-serif text-2xl font-semibold">Plan your story’s structure</h2>
          <p className="mt-1 mb-6 max-w-2xl text-sm text-muted">
            Switch on as many methods as you like; each one is kept separately so you can compare them. Link beats to the scenes that deliver them.
          </p>
          {!canEdit && <Alert tone="info">You have read-only access to this book.</Alert>}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {templates.map((t) => (
              <TemplateCard key={t.key} t={t} used={plans.some((p) => p.templateKey === t.key)} disabled={!canEdit} onPick={() => void add(t.key)} />
            ))}
            <button
              disabled={!canEdit}
              onClick={() => void add('custom')}
              className="flex flex-col items-start rounded-2xl border border-dashed border-border p-4 text-left hover:border-accent disabled:opacity-60"
            >
              <span className="font-medium">Custom beats</span>
              <span className="mt-1 text-sm text-muted">Start from an empty list and add your own beats.</span>
            </button>
          </div>
        </div>
      </div>
    );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-border px-3 py-2 [scrollbar-width:none]">
        {plans.map((p) => (
          <Link
            key={p.id}
            to={planPath(book.id, p.id)}
            className={cx('inline-flex h-8 shrink-0 items-center rounded-full border px-3 text-sm', p.id === planId ? 'border-accent bg-accent-soft text-accent' : 'border-border text-muted hover:text-text')}
          >
            {p.title}
          </Link>
        ))}
        {canEdit && (
          <button onClick={() => setPicking(true)} className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-dashed border-border px-3 text-sm text-muted hover:text-text">
            <Plus className="size-3.5" /> Add method
          </button>
        )}
        {wide && plans.length > 1 && (
          <label className="ml-auto inline-flex shrink-0 items-center gap-2 text-sm text-muted">
            <Columns2 className="size-4" />
            <select value={compare} onChange={(e) => setCompare(e.target.value)} className="h-8 rounded-lg border border-border bg-surface px-2 text-sm" aria-label="Compare side by side with">
              <option value="">Side by side…</option>
              {plans
                .filter((p) => p.id !== planId)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
            </select>
          </label>
        )}
      </div>
      <div className={cx('min-h-0 flex-1', other && wide ? 'grid grid-cols-2 divide-x divide-border' : '')}>
        {current && <PlanView key={current.id} plan={current} reload={load} onDeleted={() => navigate(`/books/${book.id}/plan/methods`)} />}
        {other && wide && <PlanView key={other.id} plan={other} reload={load} onDeleted={() => setCompare('')} side onClose={() => setCompare('')} />}
      </div>
    </div>
  );
}

function TemplateCard({ t, used, onPick, disabled }: { t: PlanTemplate; used: boolean; onPick: () => void; disabled: boolean }) {
  const count = t.shape === 'beats' ? `${t.beats.length} beats` : t.shape === 'steps' ? `${t.steps.length} steps` : 'Fields on every scene';
  return (
    <button disabled={disabled} onClick={onPick} className="flex flex-col items-start rounded-2xl border border-border bg-surface p-4 text-left shadow-card hover:border-accent disabled:opacity-60">
      <span className="flex w-full items-center justify-between gap-2">
        <span className="font-medium">{t.name}</span>
        {used && <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs text-accent">In use</span>}
      </span>
      {t.author && <span className="text-xs text-muted">{t.author}</span>}
      <span className="mt-2 text-sm text-muted">{t.summary}</span>
      <span className="mt-3 text-xs font-medium text-accent">{count}</span>
    </button>
  );
}

function PlanView({ plan, reload, onDeleted, side, onClose }: { plan: Plan; reload: () => Promise<void>; onDeleted: () => void; side?: boolean; onClose?: () => void }) {
  const { canEdit, templates } = useBook();
  const tpl = templates.find((t) => t.key === plan.templateKey);
  const [rename, setRename] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [convert, setConvert] = useState(false);
  return (
    <div className="h-full overflow-y-auto">
      <div className={cx('mx-auto flex flex-col gap-4 p-4 pb-24', side ? 'max-w-none sm:p-6' : 'max-w-4xl sm:p-8')}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-serif text-2xl font-semibold">{plan.title}</h2>
            {tpl && <p className="mt-1 text-sm text-muted">{tpl.summary}</p>}
          </div>
          <div className="flex items-center gap-1">
            {canEdit && (
              <Menu
                items={[
                  ...(tpl?.shape !== 'scene_fields' ? [{ label: 'Convert to another method with AI', onSelect: () => setConvert(true) }] : []),
                  { label: 'Rename', onSelect: () => setRename(true) },
                  { label: 'Remove this method', danger: true, onSelect: () => setConfirm(true) },
                ]}
              />
            )}
            {onClose && (
              <button onClick={onClose} className="rounded-lg p-2 text-muted hover:bg-surface-2" aria-label="Close side by side">
                <X className="size-4" />
              </button>
            )}
          </div>
        </div>
        {tpl?.shape === 'steps' ? (
          <Steps plan={plan} tpl={tpl} />
        ) : tpl?.shape === 'scene_fields' ? (
          <SceneFieldsPlan tpl={tpl} />
        ) : (
          <Beats plan={plan} reload={reload} />
        )}
      </div>
      {convert && <ConvertPlanModal plan={plan} onClose={() => setConvert(false)} onCreated={reload} />}
      <PromptModal
        open={rename}
        title="Rename"
        label="Name"
        initial={plan.title}
        onClose={() => setRename(false)}
        onSubmit={async (v) => {
          await patch(`/api/plans/${plan.id}`, { title: v });
          await reload();
        }}
      />
      <Modal open={confirm} onClose={() => setConfirm(false)} title={`Remove ${plan.title}?`}>
        <p className="mb-4 text-sm text-muted">Its beats, notes and links to scenes are deleted. Your scenes are not touched.</p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirm(false)}>Cancel</Button>
          <Button
            variant="danger"
            onClick={async () => {
              await del(`/api/plans/${plan.id}`);
              setConfirm(false);
              await reload();
              onDeleted();
            }}
          >
            Remove
          </Button>
        </div>
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------- Beats

/** Where each scene starts in the book, as a percentage of words (or of scenes, before there are words). */
function useScenePositions() {
  const { chapters } = useBook();
  return useMemo(() => {
    const scenes = chapters.flatMap((c) => c.scenes.map((s) => ({ ...s, chapterTitle: c.title })));
    const total = scenes.reduce((n, s) => n + s.wordCount, 0);
    let acc = 0;
    const pos = new Map<string, number>();
    scenes.forEach((s, i) => {
      pos.set(s.id, total > 0 ? (acc / total) * 100 : scenes.length > 1 ? (i / (scenes.length - 1)) * 100 : 0);
      acc += s.wordCount;
    });
    return { scenes, pos, total };
  }, [chapters]);
}

function Beats({ plan, reload }: { plan: Plan; reload: () => Promise<void> }) {
  const { canEdit } = useBook();
  const { pos, total } = useScenePositions();
  const location = useLocation();
  const focusId = location.hash.startsWith('#beat-') ? location.hash.slice(6) : '';
  useEffect(() => {
    if (focusId) document.getElementById(`beat-${focusId}`)?.scrollIntoView({ block: 'center' });
  }, [focusId]);

  const addBeat = async (afterId?: string) => {
    await post(`/api/plans/${plan.id}/beats`, { afterId });
    await reload();
  };
  const move = async (i: number, dir: -1 | 1) => {
    const ids = plan.beats.map((b) => b.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    await api('PUT', `/api/plans/${plan.id}/beats/order`, { ids });
    await reload();
  };

  return (
    <>
      <BeatBar beats={plan.beats} pos={pos} />
      <p className="-mt-2 text-xs text-muted">
        Marks show where each beat should land. Dots show where the scenes you linked actually fall{total ? ` (by word count, ${total.toLocaleString()} words so far)` : ''}.
      </p>
      <ol className="flex flex-col gap-3">
        {plan.beats.map((b, i) => (
          <BeatCard
            key={b.id}
            beat={b}
            index={i}
            highlight={b.id === focusId}
            actual={b.links.filter((l) => l.kind === 'scene').map((l) => pos.get(l.id) ?? 0)}
            reload={reload}
            menu={
              canEdit
                ? [
                    { label: 'Add a beat after', onSelect: () => void addBeat(b.id) },
                    { label: 'Move up', disabled: i === 0, onSelect: () => void move(i, -1) },
                    { label: 'Move down', disabled: i === plan.beats.length - 1, onSelect: () => void move(i, 1) },
                    'divider',
                    { label: 'Delete beat', danger: true, onSelect: async () => { await del(`/api/beats/${b.id}`); await reload(); } },
                  ]
                : []
            }
          />
        ))}
      </ol>
      {canEdit && (
        <Button variant="secondary" onClick={() => void addBeat(plan.beats.at(-1)?.id)}>
          <Plus className="size-4" /> Add beat
        </Button>
      )}
    </>
  );
}


function BeatBar({ beats, pos }: { beats: Beat[]; pos: Map<string, number> }) {
  return (
    <div className="relative mt-2 mb-4 h-10" aria-hidden>
      <div className="absolute inset-x-0 top-4 h-2 rounded-full bg-surface-2" />
      {beats.map(
        (b) =>
          b.targetPct != null && (
            <span key={b.id} className="absolute top-2.5 h-5 w-0.5 -translate-x-1/2 bg-accent/60" style={{ left: `${b.targetPct}%` }} title={`${b.title}: ${b.targetPct}%`} />
          ),
      )}
      {beats.flatMap((b) =>
        b.links
          .filter((l) => l.kind === 'scene')
          .map((l) => <span key={b.id + l.id} className="absolute top-3.5 size-3 -translate-x-1/2 rounded-full border-2 border-surface bg-accent" style={{ left: `${pos.get(l.id) ?? 0}%` }} title={`${b.title} → ${l.title}`} />),
      )}
      <span className="absolute top-7 left-0 text-[10px] text-muted">0%</span>
      <span className="absolute top-7 left-1/2 -translate-x-1/2 text-[10px] text-muted">50%</span>
      <span className="absolute top-7 right-0 text-[10px] text-muted">100%</span>
    </div>
  );
}

function BeatCard({ beat, index, actual, highlight, reload, menu }: { beat: Beat; index: number; actual: number[]; highlight: boolean; reload: () => Promise<void>; menu: Parameters<typeof Menu>[0]['items'] }) {
  const { book, chapters, canEdit } = useBook();
  const [title, setTitle] = useState(beat.title);
  const [notes, setNotes] = useState(beat.notesMd);
  const [pct, setPct] = useState(beat.targetPct == null ? '' : String(beat.targetPct));
  const [linking, setLinking] = useState(false);
  const save = async (fields: Partial<Beat>) => {
    await patch(`/api/beats/${beat.id}`, fields);
    await reload();
  };
  const sceneLinks = beat.links.filter((l) => l.kind === 'scene' || l.kind === 'chapter');
  const off = beat.targetPct != null && actual.length ? Math.round(actual[0]! - beat.targetPct) : null;
  return (
    <li id={`beat-${beat.id}`} className={cx('rounded-2xl border bg-surface p-4 shadow-card', highlight ? 'border-accent ring-4 ring-[var(--ring)]' : 'border-border')}>
      <div className="flex items-start gap-3">
        <span className="mt-1.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent">{index + 1}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={title}
              disabled={!canEdit}
              aria-label="Beat title"
              onChange={(e) => setTitle(e.target.value)}
              onBlur={() => title.trim() && title !== beat.title && void save({ title: title.trim() })}
              className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 font-medium hover:border-border focus:border-accent focus:outline-none"
            />
            <label className="inline-flex items-center gap-1 text-xs text-muted">
              at
              <input
                value={pct}
                disabled={!canEdit}
                inputMode="decimal"
                aria-label="Target position in percent"
                onChange={(e) => setPct(e.target.value.replace(/[^\d.]/g, ''))}
                onBlur={() => {
                  const v = pct === '' ? null : Math.max(0, Math.min(100, Number(pct)));
                  if (v !== beat.targetPct) void save({ targetPct: v });
                }}
                className="w-12 rounded border border-border bg-surface px-1 py-0.5 text-right"
              />
              %
            </label>
            {off != null && Math.abs(off) >= 5 && (
              <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted" title="Where the first linked scene starts compared with the target">
                lands at {Math.round(actual[0]!)}%
              </span>
            )}
            {menu.length > 0 && <Menu items={menu} />}
          </div>
          {beat.description && <p className="mt-1 px-1 text-sm text-muted">{beat.description}</p>}
          <TextArea
            label="Your notes"
            className="mt-3 [&>label]:sr-only"
            rows={2}
            disabled={!canEdit}
            placeholder="What happens here in your story?"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            onBlur={() => notes !== beat.notesMd && void save({ notesMd: notes })}
          />
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {sceneLinks.map((l) => (
              <span key={l.linkId} className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-2 py-0.5 pr-1 pl-2.5 text-sm">
                <Link to={l.kind === 'scene' ? `/books/${book.id}/scenes/${l.id}` : `/books/${book.id}`} className="inline-flex items-center gap-1 hover:underline">
                  <BookOpen className="size-3.5 text-accent" />
                  {l.title}
                  <span className="text-xs text-muted">· {l.sub}</span>
                </Link>
                {canEdit && (
                  <button className="rounded-full p-0.5 text-muted hover:text-danger" aria-label={`Unlink ${l.title}`} onClick={async () => { await del(`/api/links/${l.linkId}`); await reload(); }}>
                    <X className="size-3.5" />
                  </button>
                )}
              </span>
            ))}
            {canEdit &&
              (linking ? (
                <select
                  autoFocus
                  value=""
                  aria-label="Link a scene"
                  onBlur={() => setLinking(false)}
                  onChange={async (e) => {
                    if (!e.target.value) return;
                    await post(`/api/books/${book.id}/links`, { fromKind: 'beat', fromId: beat.id, toKind: 'scene', toId: e.target.value });
                    setLinking(false);
                    await reload();
                  }}
                  className="h-8 rounded-lg border border-border bg-surface px-2 text-sm"
                >
                  <option value="">Choose a scene…</option>
                  {chapters.map((c) => (
                    <optgroup key={c.id} label={c.title}>
                      {c.scenes.map((s) => (
                        <option key={s.id} value={s.id} disabled={sceneLinks.some((l) => l.id === s.id)}>
                          {s.title}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              ) : (
                <button onClick={() => setLinking(true)} className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed border-border px-2.5 text-xs text-muted hover:text-text">
                  <Plus className="size-3.5" /> Link scene
                </button>
              ))}
          </div>
        </div>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- Steps (Snowflake)

function Steps({ plan, tpl }: { plan: Plan; tpl: Extract<PlanTemplate, { shape: 'steps' }> }) {
  const { canEdit } = useBook();
  const [vals, setVals] = useState<Record<string, string>>(plan.data.steps ?? {});
  const [saved, setSaved] = useState('');
  const save = async (key: string) => {
    if ((plan.data.steps?.[key] ?? '') === (vals[key] ?? '')) return;
    await patch(`/api/plans/${plan.id}`, { steps: { [key]: vals[key] ?? '' } });
    plan.data.steps = { ...(plan.data.steps ?? {}), [key]: vals[key] ?? '' };
    setSaved(key);
    window.setTimeout(() => setSaved(''), 1200);
  };
  return (
    <ol className="flex flex-col gap-4">
      {tpl.steps.map((s, i) => (
        <li key={s.key} className="rounded-2xl border border-border bg-surface p-4 shadow-card">
          <div className="flex items-center justify-between">
            <h3 className="font-medium">{s.title}</h3>
            {saved === s.key && <span className="text-xs text-success">Saved</span>}
          </div>
          <p className="mt-1 mb-3 text-sm text-muted">{s.description}</p>
          <TextArea
            label={s.title}
            className="[&>label]:sr-only"
            rows={i < 1 ? 2 : i < 3 ? 4 : 8}
            disabled={!canEdit}
            value={vals[s.key] ?? ''}
            onChange={(e) => setVals((v) => ({ ...v, [s.key]: e.target.value }))}
            onBlur={() => void save(s.key)}
          />
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------- Scene fields (Scene and Sequel)

function SceneFieldsPlan({ tpl }: { tpl: Extract<PlanTemplate, { shape: 'scene_fields' }> }) {
  const { book, chapters } = useBook();
  const [open, setOpen] = useState<string>(chapters[0]?.scenes[0]?.id ?? '');
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">These fields also appear in each scene’s details panel while you write.</p>
      {chapters.map((c) => (
        <section key={c.id}>
          <h3 className="mb-2 font-serif text-lg font-semibold">{c.title}</h3>
          <ul className="flex flex-col gap-2">
            {c.scenes.map((s) => {
              const filled = tpl.fields.filter((f) => s.fields?.[tpl.key]?.[f.key]?.trim()).length;
              return (
                <li key={s.id} className="rounded-xl border border-border bg-surface">
                  <button className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left" onClick={() => setOpen(open === s.id ? '' : s.id)} aria-expanded={open === s.id}>
                    <span className="font-medium">{s.title}</span>
                    <span className="text-xs text-muted">
                      {filled}/{tpl.fields.length}
                    </span>
                  </button>
                  {open === s.id && (
                    <div className="border-t border-border p-4">
                      <SceneFields sceneId={s.id} templateKey={tpl.key} fields={tpl.fields} title="" compact />
                      <Link to={`/books/${book.id}/scenes/${s.id}`} className="mt-3 inline-flex items-center gap-1 text-sm text-accent hover:underline">
                        <BookOpen className="size-4" /> Write this scene
                      </Link>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
