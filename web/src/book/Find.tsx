import { Replace, Search, Undo2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { entityPath } from './codexWidgets';
import { notePath, planPath } from './SceneContext';
import { ApiError, get, post } from '../api';
import { Checkbox } from '../components/menu';
import { Alert, Button, Card, Field } from '../components/ui';
import { fmt } from '../lib/types';
import { useBook } from './context';

type Match = { index: number; length: number; before: string; match: string; after: string };
type Result = { sceneId: string; sceneTitle: string; chapterId: string; chapterTitle: string; matches: Match[] };
type Opts = { caseSensitive: boolean; wholeWord: boolean; regex: boolean; includePlanning: boolean };
type PlanningHit = { kind: 'entity' | 'note' | 'beat' | 'event'; id: string; title: string; sub: string; field: string; matches: Match[] };

export function FindPage() {
  const { book, canEdit, reload } = useBook();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [opts, setOpts] = useState<Opts>({ caseSensitive: false, wholeWord: false, regex: false, includePlanning: true });
  const [results, setResults] = useState<{ total: number; truncated: boolean; results: Result[]; planning: PlanningHit[] } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [plans, setPlans] = useState<{ id: string; beats: { id: string }[] }[]>([]);
  const [done, setDone] = useState<{ batchId: string | null; replacements: number; scenesChanged: number; undone?: string } | null>(null);

  const search = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!query) return;
    setBusy(true);
    setError('');
    setConfirm(false);
    try {
      setResults(await post(`/api/books/${book.id}/search`, { query, ...opts }));
      setPlans((await get<{ plans: { id: string; beats: { id: string }[] }[] }>(`/api/books/${book.id}/plans`)).plans);
    } catch (err) {
      setResults(null);
      setError(err instanceof ApiError ? err.message : 'Search failed.');
    } finally {
      setBusy(false);
    }
  };

  const replaceAll = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await post<{ batchId: string | null; replacements: number; scenesChanged: number }>(`/api/books/${book.id}/replace`, { query, replacement, ...opts });
      setDone(r);
      setConfirm(false);
      await reload();
      await search();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Replace failed.');
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    if (!done?.batchId) return;
    setBusy(true);
    try {
      const r = await post<{ restored: number; skipped: number }>(`/api/books/${book.id}/replace/undo`, { batchId: done.batchId });
      setDone({
        ...done,
        batchId: null,
        undone: `Undone in ${r.restored} scene${r.restored === 1 ? '' : 's'}.${r.skipped ? ` ${r.skipped} scene${r.skipped === 1 ? ' was' : 's were'} edited since, so left as is (the old text is in its History).` : ''}`,
      });
      await reload();
      if (query) await search();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Undo failed.');
    } finally {
      setBusy(false);
    }
  };

  const toggle = (k: keyof Opts) => (v: boolean) => setOpts({ ...opts, [k]: v });
  const proseTotal = results ? results.results.reduce((n, r) => n + r.matches.length, 0) : 0;
  const planningLink = (h: PlanningHit) =>
    h.kind === 'entity'
      ? entityPath(book.id, h.id)
      : h.kind === 'note'
        ? notePath(book.id, h.id)
        : h.kind === 'beat'
          ? planPath(book.id, plans.find((p) => p.beats.some((b) => b.id === h.id))?.id ?? '', h.id)
          : `/books/${book.id}/plan/timeline`;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6 md:py-10">
        <h1 className="font-serif text-3xl font-semibold tracking-tight">Find and replace</h1>
        <p className="mt-2 text-[15px] text-muted">Searches the text of every scene in this book. Replace only changes the prose.</p>
        <Card className="mt-6">
          <form onSubmit={search} className="flex flex-col gap-4">
            <Field label="Find" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus placeholder="A name, a phrase…" />
            {canEdit && (
              <Field
                label="Replace with"
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                hint={opts.regex ? 'Use $1, $2 or $& to insert parts of the match.' : undefined}
              />
            )}
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              <Checkbox label="Match case" checked={opts.caseSensitive} onChange={toggle('caseSensitive')} />
              <Checkbox label="Whole words" checked={opts.wholeWord} onChange={toggle('wholeWord')} />
              <Checkbox label="Regular expression" checked={opts.regex} onChange={toggle('regex')} />
              <Checkbox label="Also search the codex, notes, beats and timeline" checked={opts.includePlanning} onChange={toggle('includePlanning')} />
            </div>
            {error && <Alert>{error}</Alert>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" loading={busy && !confirm} disabled={!query}>
                <Search className="size-4" /> Find all
              </Button>
              {canEdit && results && proseTotal > 0 && !confirm && (
                <Button type="button" variant="secondary" onClick={() => setConfirm(true)}>
                  <Replace className="size-4" /> Replace all…
                </Button>
              )}
            </div>
            {confirm && results && (
              <div className="rounded-xl bg-accent-soft p-4 text-sm">
                <p>
                  Replace <strong>{fmt(proseTotal)}</strong> match{proseTotal === 1 ? '' : 'es'} in <strong>{results.results.length}</strong> scene
                  {results.results.length === 1 ? '' : 's'} with “{replacement}”? You can undo this right after.
                </p>
                <div className="mt-3 flex gap-2">
                  <Button size="sm" loading={busy} onClick={() => void replaceAll()}>Replace all</Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button>
                </div>
              </div>
            )}
          </form>
        </Card>

        {done && (
          <div className="mt-4">
            <Alert tone="success">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  {done.undone ??
                    `Replaced ${fmt(done.replacements)} match${done.replacements === 1 ? '' : 'es'} in ${done.scenesChanged} scene${done.scenesChanged === 1 ? '' : 's'}.`}
                </span>
                {done.batchId && (
                  <Button size="sm" variant="secondary" loading={busy} onClick={() => void undo()}>
                    <Undo2 className="size-4" /> Undo
                  </Button>
                )}
              </div>
            </Alert>
          </div>
        )}

        {results && (
          <section className="mt-6">
            <p className="mb-3 text-sm text-muted">
              {results.total === 0
                ? 'No matches.'
                : `${fmt(proseTotal)} match${proseTotal === 1 ? '' : 'es'} in ${results.results.length} scene${results.results.length === 1 ? '' : 's'}${results.planning.length ? `, plus ${results.planning.length} in planning` : ''}${results.truncated ? ' (showing the first 2,000)' : ''}.`}
            </p>
            <ul className="flex flex-col gap-3">
              {results.results.map((r) => (
                <li key={r.sceneId} className="rounded-2xl border border-border bg-surface">
                  <div className="border-b border-border px-4 py-2.5">
                    <p className="text-xs text-muted">{r.chapterTitle}</p>
                    <p className="font-medium">{r.sceneTitle}</p>
                  </div>
                  <ul className="divide-y divide-border">
                    {r.matches.slice(0, 50).map((m, i) => (
                      <li key={i}>
                        <button
                          className="block w-full px-4 py-2.5 text-left font-serif text-[15px] hover:bg-surface-2"
                          onClick={() => navigate(`/books/${book.id}/scenes/${r.sceneId}`, { state: { select: { from: m.index, to: m.index + m.length } } })}
                        >
                          <span className="text-muted">…{m.before}</span>
                          <mark className="rounded bg-yellow-300/60 px-0.5 text-text">{m.match}</mark>
                          <span className="text-muted">{m.after}…</span>
                        </button>
                      </li>
                    ))}
                    {r.matches.length > 50 && <li className="px-4 py-2 text-xs text-muted">and {r.matches.length - 50} more in this scene</li>}
                  </ul>
                </li>
              ))}
            </ul>
            {results.planning.length > 0 && (
              <>
                <h2 className="mt-8 mb-3 font-serif text-xl font-semibold">In your planning</h2>
                <ul className="flex flex-col gap-2">
                  {results.planning.map((h, i) => (
                    <li key={`${h.id}-${h.field}-${i}`}>
                      <Link to={planningLink(h)} className="block rounded-2xl border border-border bg-surface px-4 py-3 hover:bg-surface-2">
                        <p className="text-xs text-muted">
                          {h.sub} · {h.field}
                        </p>
                        <p className="font-medium">{h.title}</p>
                        <p className="mt-1 text-sm">
                          <span className="text-muted">…{h.matches[0]?.before}</span>
                          <mark className="rounded bg-yellow-300/60 px-0.5 text-text">{h.matches[0]?.match}</mark>
                          <span className="text-muted">{h.matches[0]?.after}…</span>
                          {h.matches.length > 1 && <span className="ml-2 text-xs text-muted">+{h.matches.length - 1} more</span>}
                        </p>
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
