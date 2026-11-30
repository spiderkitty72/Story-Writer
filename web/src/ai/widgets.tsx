import { ChevronDown, Copy, Eye, Sparkles, Square, StickyNote, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ApiError, get, post } from '../api';
import { Alert, Button, cx, Spinner } from '../components/ui';
import { fmtTokens, useAiSetup, type AiSetup, type Preview, type RunBody, type RunState } from '../lib/ai';

export type ModelChoice = { providerId: string; model: string };

/** Picks the provider and model for a run. Starts from the user's default for the task. */
export function ModelPicker({ setup, value, onChange, task = 'write', compact }: { setup: AiSetup; value: ModelChoice | null; onChange: (v: ModelChoice) => void; task?: 'write' | 'crawl'; compact?: boolean }) {
  const pid = useId();
  const mid = useId();
  const [models, setModels] = useState<string[]>([]);
  const providers = setup.providers;
  useEffect(() => {
    if (value || !providers.length) return;
    const pref = setup.prefs[task] ?? setup.prefs.write;
    const p = providers.find((x) => x.id === pref?.providerId) ?? providers[0]!;
    onChange({ providerId: p.id, model: pref?.providerId === p.id ? pref.model : p.defaultModel });
  }, [value, providers, setup.prefs, task, onChange]);
  useEffect(() => {
    if (!value?.providerId) return;
    let live = true;
    get<{ ok: boolean; models: string[] }>(`/api/ai/providers/${value.providerId}/models`)
      .then((r) => live && setModels(r.models))
      .catch(() => live && setModels([]));
    return () => {
      live = false;
    };
  }, [value?.providerId]);
  if (!value) return null;
  const input = 'h-9 min-w-0 rounded-lg border border-border bg-surface px-2 text-sm focus:border-accent focus:outline-none';
  return (
    <div className={cx('grid gap-2', compact ? 'grid-cols-2' : 'sm:grid-cols-2')}>
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={pid} className="text-xs font-medium text-muted">Provider</label>
        <select
          id={pid}
          className={input}
          value={value.providerId}
          onChange={(e) => {
            const p = providers.find((x) => x.id === e.target.value)!;
            onChange({ providerId: p.id, model: p.defaultModel });
          }}
        >
          {providers.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={mid} className="text-xs font-medium text-muted">Model</label>
        <input id={mid} className={input} value={value.model} list={`${mid}-list`} onChange={(e) => onChange({ ...value, model: e.target.value })} placeholder="Model name" />
        <datalist id={`${mid}-list`}>
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </div>
    </div>
  );
}

/** Shown when the user has no provider yet. */
export function NeedsProvider() {
  return (
    <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-border p-4 text-sm">
      <p className="flex items-center gap-2 font-medium">
        <Sparkles className="size-4 text-accent" /> Connect an AI model first
      </p>
      <p className="text-muted">Add Ollama, OpenAI, Gemini, Anthropic or any OpenAI-compatible server with your own key. Keys stay on the server, encrypted.</p>
      <Link to="/settings#ai" className="font-medium text-accent hover:underline">Open AI settings</Link>
    </div>
  );
}

/** Loads the user's AI setup, or shows why it can't. */
export function WithAiSetup({ children }: { children: (s: NonNullable<ReturnType<typeof useAiSetup>['data']>) => ReactNode }) {
  const { data, error } = useAiSetup();
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <div className="flex justify-center p-6 text-muted"><Spinner /></div>;
  if (!data.setup.providers.length) return <NeedsProvider />;
  return <>{children(data)}</>;
}

/** "Exactly what will be sent": the full prompt, the provider, and a token estimate. */
export function PreviewButton({ body, disabled }: { body: () => RunBody | null; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [p, setP] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = async () => {
    const b = body();
    if (!b) return;
    setBusy(true);
    setError('');
    try {
      setP(await post<Preview>('/api/ai/preview', b));
      setOpen(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not build the preview.');
      setOpen(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button type="button" size="sm" variant="secondary" loading={busy} disabled={disabled} onClick={() => (open ? setOpen(false) : void load())}>
        <Eye className="size-4" /> {open ? 'Hide prompt' : 'Preview prompt'}
      </Button>
      {open && (
        <div className="col-span-full flex flex-col gap-2 rounded-lg border border-border bg-surface-2/60 p-3 text-sm">
          {error ? (
            <Alert>{error}</Alert>
          ) : p ? (
            <>
              <p>
                Sends about <b>{fmtTokens(p.tokens)}</b> tokens to <b>{p.provider.name}</b> ({p.model}). Room for {fmtTokens(p.limit)}, reply up to {fmtTokens(p.maxOutput)}.
              </p>
              {p.trimmed.length > 0 && <Alert tone="info">Shortened to fit the model: {p.trimmed.join(', ')}.</Alert>}
              {p.warnings.map((w) => (
                <Alert key={w} tone="info">{w}</Alert>
              ))}
              {p.system && (
                <details>
                  <summary className="cursor-pointer text-xs font-medium text-muted">Instructions to the model</summary>
                  <pre className="mt-1 max-h-40 overflow-auto rounded bg-surface p-2 text-xs whitespace-pre-wrap">{p.system}</pre>
                </details>
              )}
              <details open>
                <summary className="cursor-pointer text-xs font-medium text-muted">Message</summary>
                <pre className="mt-1 max-h-72 overflow-auto rounded bg-surface p-2 text-xs whitespace-pre-wrap">{p.user}</pre>
              </details>
            </>
          ) : null}
        </div>
      )}
    </>
  );
}

/** The streamed reply, with Stop while it runs. */
export function RunOutput({ state, onStop, actions, bookId, noteTitle }: { state: RunState; onStop: () => void; actions?: ReactNode; bookId?: string; noteTitle?: string }) {
  const [copied, setCopied] = useState(false);
  const [noted, setNoted] = useState<string | null>(null);
  if (state.status === 'idle') return null;
  return (
    <div className="flex flex-col gap-2" aria-live="polite">
      <div className="flex items-center gap-2 text-xs text-muted">
        {state.status === 'running' && <Spinner className="size-3.5" />}
        <span className="min-w-0 flex-1 truncate">
          {state.meta ? `${state.meta.provider} · ${state.meta.model}` : 'Starting…'}
          {state.usage && ` · ${fmtTokens(state.usage.input)} in, ${fmtTokens(state.usage.output)} out${state.usage.estimated ? ' (estimated)' : ''}`}
        </span>
        {state.status === 'running' && (
          <button onClick={onStop} className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium text-text hover:bg-surface-2">
            <Square className="size-3" /> Stop
          </button>
        )}
      </div>
      {state.text && <div className="max-h-[50vh] overflow-y-auto rounded-lg border border-border bg-[var(--paper)] p-3 font-serif text-[15px] leading-relaxed whitespace-pre-wrap">{state.text}</div>}
      {state.status === 'error' && (
        <p className="flex items-start gap-2 text-sm text-danger">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" /> {state.error}
        </p>
      )}
      {state.status === 'done' && state.text && (
        <div className="flex flex-wrap gap-2">
          {actions}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              void navigator.clipboard?.writeText(state.text).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            <Copy className="size-4" /> {copied ? 'Copied' : 'Copy'}
          </Button>
          {bookId && (
            <Button
              size="sm"
              variant="ghost"
              disabled={!!noted}
              onClick={async () => {
                const r = await post<{ note: { id: string } }>(`/api/books/${bookId}/notes`, { title: noteTitle ?? 'AI notes', contentMd: state.text });
                setNoted(r.note.id);
              }}
            >
              <StickyNote className="size-4" /> {noted ? 'Saved to notes' : 'Save as note'}
            </Button>
          )}
          {noted && bookId && (
            <Link to={`/books/${bookId}/plan/notes/${noted}`} className="self-center text-sm text-accent hover:underline">Open note</Link>
          )}
        </div>
      )}
    </div>
  );
}

export function Collapsible({ title, children, defaultOpen }: { title: ReactNode; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(!!defaultOpen);
  return (
    <div className="rounded-lg border border-border">
      <button onClick={() => setOpen(!open)} className="flex w-full items-center justify-between px-3 py-2 text-left text-sm font-medium">
        {title}
        <ChevronDown className={cx('size-4 text-muted transition-transform', open && 'rotate-180')} />
      </button>
      {open && <div className="border-t border-border p-3">{children}</div>}
    </div>
  );
}
