import { BookOpenText, Check, Download, Lightbulb, MessageSquareText, Network, RefreshCw, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes } from 'react-router';
import { ApiError, get, patch, post } from '../api';
import { Checkbox } from '../components/menu';
import { Alert, Badge, Button, cx, Spinner } from '../components/ui';
import { entityPath } from '../book/codexWidgets';
import { useBook } from '../book/context';
import { download, fmtTokens, useAiRun, type AiPrompt, type AiSetup, type Pack, type RunBody } from '../lib/ai';
import type { Entity } from '../lib/types';
import { ModelPicker, PreviewButton, RunOutput, WithAiSetup, type ModelChoice } from './widgets';

type NodeView = { id: string; summary: string; facts?: Facts; edited: boolean; model: string; updatedAt: string; stale: boolean } | null;
type Facts = { characters?: { name: string; notes?: string }[]; places?: { name: string }[]; items?: { name: string }[]; events?: string[] };
type Job = { id: string; status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'; progress: { done: number; total: number; step?: string }; result: { scenes: number; chapters: number; suggestions: number } | null; error: string | null; mine: boolean };
type Knowledge = {
  book: NodeView;
  chapters: { id: string; title: string; node: NodeView; scenes: { id: string; title: string; wordCount: number; node: NodeView }[] }[];
  staleScenes: number;
  job: Job | null;
  pendingSuggestions: number;
};
type Suggestion = { id: string; action: 'create' | 'update'; entityId: string | null; typeKey: string; name: string; details: { sceneId: string; text: string }[] };

const TABS = [
  { to: 'knowledge', label: 'Knowledge', icon: Network },
  { to: 'suggestions', label: 'Suggestions', icon: Lightbulb },
  { to: 'ask', label: 'Ask & packs', icon: MessageSquareText },
];

export function AiPage() {
  const { book } = useBook();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <nav aria-label="AI" className="flex shrink-0 gap-1 overflow-x-auto border-b border-border bg-surface px-2 [scrollbar-width:none]">
        {TABS.map((t) => (
          <NavLink
            key={t.to}
            to={`/books/${book.id}/ai/${t.to}`}
            className={({ isActive }) => cx('-mb-px inline-flex h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm font-medium', isActive ? 'border-accent text-accent' : 'border-transparent text-muted hover:text-text')}
          >
            <t.icon className="size-4" />
            {t.label}
          </NavLink>
        ))}
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl p-4 sm:p-6">
          <WithAiSetup>
            {(d) => (
              <Routes>
                <Route index element={<Navigate to={`/books/${book.id}/ai/knowledge`} replace />} />
                <Route path="knowledge" element={<KnowledgeView setup={d.setup} />} />
                <Route path="suggestions" element={<SuggestionsView />} />
                <Route path="ask" element={<AskView setup={d.setup} prompts={d.prompts} />} />
                <Route path="*" element={<Navigate to={`/books/${book.id}/ai/knowledge`} replace />} />
              </Routes>
            )}
          </WithAiSetup>
        </div>
      </div>
    </div>
  );
}

function useKnowledge() {
  const { book } = useBook();
  const [k, setK] = useState<Knowledge | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setK(await get<Knowledge>(`/api/books/${book.id}/knowledge`));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the knowledge tree.');
    }
  }, [book.id]);
  useEffect(() => {
    void load();
  }, [load]);
  return { k, error, load, setK };
}

// ---------------------------------------------------------------- Knowledge tree

function KnowledgeView({ setup }: { setup: AiSetup }) {
  const { book, canEdit } = useBook();
  const { k, error, load, setK } = useKnowledge();
  const [choice, setChoice] = useState<ModelChoice | null>(null);
  const [startError, setStartError] = useState('');
  const running = k?.job && (k.job.status === 'queued' || k.job.status === 'running');

  // Follow a running job.
  useEffect(() => {
    if (!running || !k?.job) return;
    const t = window.setInterval(async () => {
      const r = await get<{ job: Job }>(`/api/ai/jobs/${k.job!.id}`).catch(() => null);
      if (!r) return;
      if (r.job.status === 'queued' || r.job.status === 'running') setK((cur) => (cur ? { ...cur, job: r.job } : cur));
      else void load();
    }, 1500);
    return () => window.clearInterval(t);
  }, [running, k?.job, load, setK]);

  const start = async (force = false) => {
    setStartError('');
    try {
      const r = await post<{ job: Job }>(`/api/books/${book.id}/knowledge/crawl`, { force, providerId: choice?.providerId, model: choice?.model || undefined });
      setK((cur) => (cur ? { ...cur, job: r.job } : cur));
    } catch (err) {
      setStartError(err instanceof ApiError ? err.message : 'Could not start.');
    }
  };

  if (error) return <Alert>{error}</Alert>;
  if (!k) return <div className="flex justify-center p-6 text-muted"><Spinner /></div>;
  const totalScenes = k.chapters.reduce((n, c) => n + c.scenes.length, 0);
  const job = k.job;
  const pct = job && job.progress.total ? Math.round((job.progress.done / job.progress.total) * 100) : 0;

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
        <div className="flex items-start gap-3">
          <Network className="mt-0.5 size-5 shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <h2 className="font-serif text-lg font-semibold">Knowledge tree</h2>
            <p className="text-sm text-muted">
              The AI reads each scene once, summarizes it, notes who and what appears, then rolls that up into chapter and book summaries. Other AI actions use these summaries as background. Only changed scenes are read again.
            </p>
          </div>
        </div>
        <p className="text-sm">
          {totalScenes - k.staleScenes} of {totalScenes} scenes up to date
          {k.staleScenes > 0 && !running && <Badge tone="accent">{k.staleScenes} to read</Badge>}
        </p>
        {running && job ? (
          <div className="flex flex-col gap-2" role="status">
            <div className="h-2 overflow-hidden rounded-full bg-surface-2">
              <div className="h-full bg-accent transition-all" style={{ width: `${Math.max(4, pct)}%` }} />
            </div>
            <div className="flex items-center gap-2 text-sm text-muted">
              <Spinner className="size-4" />
              <span className="flex-1 truncate">{job.status === 'queued' ? 'Waiting to start…' : (job.progress.step ?? 'Working…')}</span>
              {canEdit && (
                <Button size="sm" variant="secondary" onClick={() => void post(`/api/ai/jobs/${job.id}/cancel`).then(load)}>
                  Cancel
                </Button>
              )}
            </div>
          </div>
        ) : (
          canEdit && (
            <div className="flex flex-col gap-3">
              <ModelPicker setup={setup} value={choice} onChange={setChoice} task="crawl" />
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void start()} disabled={totalScenes === 0}>
                  <RefreshCw className="size-4" /> {k.book ? (k.staleScenes ? 'Refresh changed scenes' : 'Refresh') : 'Build knowledge tree'}
                </Button>
                {k.book && (
                  <Button variant="ghost" onClick={() => void start(true)}>
                    Rebuild everything
                  </Button>
                )}
              </div>
              {totalScenes > 20 && !k.book && <p className="text-xs text-muted">This makes about {totalScenes + k.chapters.length + 1} model calls. A local or low-cost model is a good fit.</p>}
            </div>
          )
        )}
        {startError && <Alert>{startError}</Alert>}
        {job?.status === 'failed' && <Alert>The last build stopped: {job.error}</Alert>}
        {job?.status === 'done' && job.result && (
          <Alert tone="success">
            Read {job.result.scenes} scene{job.result.scenes === 1 ? '' : 's'} and updated {job.result.chapters} chapter{job.result.chapters === 1 ? '' : 's'}.{' '}
            {k.pendingSuggestions > 0 && (
              <Link to={`/books/${book.id}/ai/suggestions`} className="font-medium underline">
                {k.pendingSuggestions} codex suggestion{k.pendingSuggestions === 1 ? '' : 's'} to review
              </Link>
            )}
          </Alert>
        )}
      </section>

      {k.book && (
        <section>
          <h3 className="mb-2 font-serif text-lg font-semibold">The book</h3>
          <SummaryEditor node={k.book} onSaved={load} rows={6} />
        </section>
      )}

      {k.chapters.some((c) => c.node) && (
        <section className="flex flex-col gap-3">
          <h3 className="font-serif text-lg font-semibold">Chapters</h3>
          {k.chapters.map((c, i) => (
            <details key={c.id} className="rounded-xl border border-border bg-surface">
              <summary className="flex cursor-pointer items-center gap-2 px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="font-medium">
                    {i + 1}. {c.title}
                  </span>
                  {c.node?.summary && <span className="mt-0.5 line-clamp-2 block text-sm text-muted">{c.node.summary}</span>}
                </span>
                {(!c.node || c.node.stale) && <Badge tone="accent">Out of date</Badge>}
              </summary>
              <div className="flex flex-col gap-4 border-t border-border p-4">
                {c.node && <SummaryEditor node={c.node} onSaved={load} rows={4} />}
                {c.scenes.map((s) => (
                  <div key={s.id} className="flex flex-col gap-1.5 border-l-2 border-border pl-3">
                    <div className="flex items-center gap-2">
                      <Link to={`/books/${book.id}/scenes/${s.id}`} className="min-w-0 flex-1 truncate text-sm font-medium hover:text-accent hover:underline">
                        {s.title}
                      </Link>
                      {(!s.node || s.node.stale) && s.wordCount > 0 && <Badge tone="accent">{s.node ? 'Changed' : 'Not read'}</Badge>}
                    </div>
                    {s.node && (s.node.summary ? <SummaryEditor node={s.node} onSaved={load} rows={3} /> : <p className="text-sm text-muted">Too short to summarize.</p>)}
                    {s.node?.facts && <FactChips facts={s.node.facts} />}
                  </div>
                ))}
              </div>
            </details>
          ))}
        </section>
      )}
    </div>
  );
}

function FactChips({ facts }: { facts: Facts }) {
  const { book, names } = useBook();
  const all = [...(facts.characters ?? []), ...(facts.places ?? []), ...(facts.items ?? [])];
  if (!all.length) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {all.map((f) => {
        const e = names.get(f.name);
        return e ? (
          <Link key={f.name} to={entityPath(book.id, e.id)} className="rounded-full bg-accent-soft px-2 py-0.5 text-xs text-accent hover:underline">
            {f.name}
          </Link>
        ) : (
          <span key={f.name} className="rounded-full bg-surface-2 px-2 py-0.5 text-xs text-muted">
            {f.name}
          </span>
        );
      })}
    </div>
  );
}

function SummaryEditor({ node, onSaved, rows }: { node: NonNullable<NodeView>; onSaved: () => Promise<void>; rows: number }) {
  const { canEdit } = useBook();
  const [text, setText] = useState(node.summary);
  const [saved, setSaved] = useState(false);
  useEffect(() => setText(node.summary), [node.summary]);
  return (
    <div className="flex flex-col gap-1">
      <textarea
        value={text}
        rows={rows}
        disabled={!canEdit}
        aria-label="Summary"
        onChange={(e) => setText(e.target.value)}
        onBlur={async () => {
          if (text === node.summary) return;
          await patch(`/api/knowledge/${node.id}`, { summary: text });
          setSaved(true);
          setTimeout(() => setSaved(false), 1500);
          await onSaved();
        }}
        className="w-full rounded-lg border border-transparent bg-transparent px-2 py-1 text-[15px] leading-relaxed hover:border-border focus:border-accent focus:bg-surface focus:outline-none disabled:hover:border-transparent"
      />
      <p className="px-2 text-xs text-muted">
        {saved ? 'Saved' : node.edited ? 'Edited by you' : node.model ? `By ${node.model}` : ''}
        {node.stale && ' · out of date'}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- Codex suggestions

const TYPE_WORD: Record<string, string> = { character: 'character', location: 'place', item: 'item' };

function SuggestionsView() {
  const { book, canEdit, types, reloadCodex, chapters } = useBook();
  const [list, setList] = useState<Suggestion[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setList((await get<{ suggestions: Suggestion[] }>(`/api/books/${book.id}/ai/suggestions`)).suggestions);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load suggestions.');
    }
  }, [book.id]);
  useEffect(() => {
    void load();
  }, [load]);
  const sceneTitle = useMemo(() => new Map(chapters.flatMap((c) => c.scenes.map((s) => [s.id, s.title] as const))), [chapters]);

  if (error) return <Alert>{error}</Alert>;
  if (!list) return <div className="flex justify-center p-6 text-muted"><Spinner /></div>;
  if (!list.length)
    return (
      <div className="flex flex-col items-center gap-2 py-10 text-center text-muted">
        <Lightbulb className="size-10 opacity-50" />
        <p>No suggestions right now. When the knowledge tree reads your scenes, it suggests new codex entries and details for existing ones here.</p>
      </div>
    );

  const settle = async (s: Suggestion, status: 'accepted' | 'dismissed') => {
    await patch(`/api/ai/suggestions/${s.id}`, { status });
    setList((l) => l?.filter((x) => x.id !== s.id) ?? null);
  };
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted">Nothing is added to your codex until you accept it. You can edit the text first.</p>
      {list.map((s) => (
        <SuggestionCard
          key={s.id}
          s={s}
          canEdit={canEdit}
          sceneTitle={(id) => sceneTitle.get(id) ?? 'a scene'}
          onAccept={async (text, name) => {
            if (s.action === 'create') {
              const type = types.find((t) => t.key === s.typeKey) ?? types[0]!;
              await post<{ entity: Entity }>(`/api/books/${book.id}/entities`, { typeId: type.id, name, summary: text });
            } else if (s.entityId) {
              const { entity } = await get<{ entity: Entity }>(`/api/entities/${s.entityId}`);
              await patch(`/api/entities/${s.entityId}`, { summary: [entity.summary.trim(), text.trim()].filter(Boolean).join('\n\n').slice(0, 5000) });
            }
            await settle(s, 'accepted');
            await reloadCodex();
          }}
          onDismiss={() => void settle(s, 'dismissed')}
        />
      ))}
    </div>
  );
}

function SuggestionCard({ s, canEdit, sceneTitle, onAccept, onDismiss }: { s: Suggestion; canEdit: boolean; sceneTitle: (id: string) => string; onAccept: (text: string, name: string) => Promise<void>; onDismiss: () => void }) {
  const { book } = useBook();
  const [name, setName] = useState(s.name);
  const [text, setText] = useState(s.details.map((d) => d.text).join(' '));
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-4">
      <div className="flex items-center gap-2">
        <Sparkles className="size-4 text-accent" />
        {s.action === 'create' ? (
          <p className="flex-1 text-sm">
            New {TYPE_WORD[s.typeKey] ?? 'entry'}:{' '}
            <input value={name} disabled={!canEdit} onChange={(e) => setName(e.target.value)} aria-label="Name" className="rounded border border-transparent bg-transparent px-1 font-medium hover:border-border focus:border-accent focus:outline-none" />
          </p>
        ) : (
          <p className="flex-1 text-sm">
            More about{' '}
            <Link to={entityPath(book.id, s.entityId!)} className="font-medium text-accent hover:underline">
              {s.name}
            </Link>
          </p>
        )}
      </div>
      <p className="text-xs text-muted">From {[...new Set(s.details.map((d) => sceneTitle(d.sceneId)))].join(', ') || 'your scenes'}</p>
      <textarea
        value={text}
        rows={3}
        disabled={!canEdit}
        aria-label={s.action === 'create' ? 'Summary' : 'Text to add to the summary'}
        onChange={(e) => setText(e.target.value)}
        className="rounded-lg border border-border bg-surface px-3 py-2 text-[15px] focus:border-accent focus:outline-none"
      />
      {canEdit && (
        <div className="flex gap-2">
          <Button
            size="sm"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onAccept(text, name.trim() || s.name);
              } finally {
                setBusy(false);
              }
            }}
          >
            <Check className="size-4" /> {s.action === 'create' ? 'Add to codex' : 'Add to summary'}
          </Button>
          <Button size="sm" variant="ghost" onClick={onDismiss}>
            <X className="size-4" /> Dismiss
          </Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Ask and context packs

function usePack(bookId: string) {
  const key = `sw-ai-pack-${bookId}`;
  const [pack, setPack] = useState<Pack>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? '') as Pack;
    } catch {
      return { summary: true, chapters: [], entities: [] };
    }
  });
  const update = (p: Pack) => {
    setPack(p);
    try {
      localStorage.setItem(key, JSON.stringify(p));
    } catch {
      /* ignore */
    }
  };
  return [pack, update] as const;
}

function AskView({ setup, prompts }: { setup: AiSetup; prompts: AiPrompt[] }) {
  const { book, chapters, entities, types, canEdit } = useBook();
  const [pack, setPack] = usePack(book.id);
  const [usePackForRun, setUsePackForRun] = useState(true);
  const [packInfo, setPackInfo] = useState<{ markdown: string; json: unknown; tokens: number } | null>(null);
  const bookPrompts = prompts.filter((p) => p.scope === 'book');
  const [promptId, setPromptId] = useState('ask');
  const prompt = bookPrompts.find((p) => p.id === promptId) ?? bookPrompts[0]!;
  const [instruction, setInstruction] = useState('');
  const [choice, setChoice] = useState<ModelChoice | null>(null);
  const { state, run, stop } = useAiRun();

  useEffect(() => {
    const t = window.setTimeout(() => void post<{ markdown: string; json: unknown; tokens: number }>(`/api/books/${book.id}/ai/pack`, { pack }).then(setPackInfo).catch(() => {}), 300);
    return () => window.clearTimeout(t);
  }, [book.id, pack]);

  const toggle = (k: 'chapters' | 'entities', id: string, on: boolean) => setPack({ ...pack, [k]: on ? [...(pack[k] ?? []), id] : (pack[k] ?? []).filter((x) => x !== id) });
  const body = (): RunBody | null =>
    choice ? { bookId: book.id, prompt: prompt.id, instruction: instruction.trim() || undefined, pack: usePackForRun ? pack : undefined, providerId: choice.providerId, model: choice.model || undefined } : null;
  const aiEntities = entities.filter((e) => e.includeInAi);

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
        <div className="flex items-start gap-3">
          <BookOpenText className="mt-0.5 size-5 shrink-0 text-accent" />
          <div>
            <h2 className="font-serif text-lg font-semibold">Context pack</h2>
            <p className="text-sm text-muted">Pick what the model should know. Use it below, or download it for another tool.</p>
          </div>
        </div>
        <Checkbox label="Book summary" checked={pack.summary !== false} onChange={(v) => setPack({ ...pack, summary: v })} />
        {chapters.length > 0 && (
          <details>
            <summary className="cursor-pointer text-sm font-medium">
              Chapter summaries ({pack.chapters?.length ?? 0} of {chapters.length})
            </summary>
            <div className="mt-2 flex flex-col gap-2 pl-1">
              <button type="button" className="self-start text-xs text-accent hover:underline" onClick={() => setPack({ ...pack, chapters: pack.chapters?.length === chapters.length ? [] : chapters.map((c) => c.id) })}>
                {pack.chapters?.length === chapters.length ? 'Clear all' : 'Select all'}
              </button>
              {chapters.map((c, i) => (
                <Checkbox key={c.id} label={`${i + 1}. ${c.title}`} checked={!!pack.chapters?.includes(c.id)} onChange={(v) => toggle('chapters', c.id, v)} />
              ))}
            </div>
          </details>
        )}
        {aiEntities.length > 0 && (
          <details>
            <summary className="cursor-pointer text-sm font-medium">
              Codex entries ({pack.entities?.length ?? 0} of {aiEntities.length})
            </summary>
            <div className="mt-2 grid gap-2 pl-1 sm:grid-cols-2">
              {aiEntities.map((e) => (
                <Checkbox key={e.id} label={`${e.name} · ${types.find((t) => t.id === e.typeId)?.name ?? ''}`} checked={!!pack.entities?.includes(e.id)} onChange={(v) => toggle('entities', e.id, v)} />
              ))}
            </div>
          </details>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted">About {fmtTokens(packInfo?.tokens ?? 0)} tokens</span>
          <span className="flex-1" />
          <Button size="sm" variant="secondary" disabled={!packInfo} onClick={() => download(`${book.title}-context.md`, packInfo!.markdown, 'text/markdown')}>
            <Download className="size-4" /> .md
          </Button>
          <Button size="sm" variant="secondary" disabled={!packInfo} onClick={() => download(`${book.title}-context.json`, JSON.stringify(packInfo!.json, null, 2), 'application/json')}>
            <Download className="size-4" /> .json
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
        <h2 className="font-serif text-lg font-semibold">Ask about the whole book</h2>
        <div className="flex flex-wrap gap-1.5">
          {bookPrompts.map((p) => (
            <button
              key={p.id}
              onClick={() => setPromptId(p.id)}
              title={p.description}
              className={cx('rounded-full border px-3 py-1 text-sm', p.id === prompt.id ? 'border-accent bg-accent-soft text-accent' : 'border-border hover:bg-surface-2')}
            >
              {p.name}
            </button>
          ))}
        </div>
        <p className="text-sm text-muted">{prompt.description}</p>
        {(prompt.askInstruction || prompt.template.includes('{{instruction}}')) && (
          <textarea
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            rows={3}
            aria-label="Question"
            placeholder={prompt.askInstruction ?? 'Anything else to focus on (optional)'}
            className="rounded-lg border border-border bg-surface px-3 py-2 text-[15px] focus:border-accent focus:outline-none"
          />
        )}
        <Checkbox label="Use the context pack above (otherwise the whole knowledge tree)" checked={usePackForRun} onChange={setUsePackForRun} />
        <ModelPicker setup={setup} value={choice} onChange={setChoice} />
        <div className="grid grid-cols-[auto_auto_1fr] items-start gap-2">
          <Button size="sm" onClick={() => body() && void run(body()!)} disabled={state.status === 'running' || (!!prompt.askInstruction && !instruction.trim())}>
            <Sparkles className="size-4" /> Run
          </Button>
          <PreviewButton body={body} />
        </div>
        <RunOutput state={state} onStop={stop} bookId={canEdit ? book.id : undefined} noteTitle={`AI: ${prompt.name}`} />
      </section>
    </div>
  );
}
