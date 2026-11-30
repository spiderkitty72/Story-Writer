import { Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Checkbox } from '../components/menu';
import { Alert, Button, Modal } from '../components/ui';
import { useAiRun, type RunBody } from '../lib/ai';
import type { Entity, EntityType } from '../lib/types';
import { ModelPicker, PreviewButton, RunOutput, WithAiSetup, type ModelChoice } from './widgets';

type Proposal = { key: string; label: string; current: string; value: string; on: boolean };

/** Proposes values for a codex sheet from the prose. You pick which ones to keep. */
export function FillSheetModal({
  open,
  onClose,
  bookId,
  entity,
  type,
  onApply,
}: {
  open: boolean;
  onClose: () => void;
  bookId: string;
  entity: Entity;
  type: EntityType | undefined;
  onApply: (patch: { summary?: string; fields: Record<string, string> }) => Promise<void>;
}) {
  const hasInterview = !!type?.fields.some((f) => f.group === 'Interview');
  const [mode, setMode] = useState<'fill-sheet' | 'interview'>('fill-sheet');
  const [choice, setChoice] = useState<ModelChoice | null>(null);
  const [rows, setRows] = useState<Proposal[]>([]);
  const [busy, setBusy] = useState(false);
  const { state, run, stop, reset } = useAiRun();

  useEffect(() => {
    if (state.status !== 'done' || !state.json) return;
    const j = state.json as { summary?: unknown; fields?: Record<string, unknown> };
    const defs = type?.fields ?? [];
    const out: Proposal[] = [];
    if (typeof j.summary === 'string' && j.summary.trim() && mode === 'fill-sheet')
      out.push({ key: '__summary', label: 'Summary', current: entity.summary, value: j.summary.trim(), on: !entity.summary.trim() });
    for (const [k, v] of Object.entries(j.fields ?? {})) {
      const def = defs.find((d) => d.key === k);
      if (!def || v === null || v === undefined || !String(v).trim()) continue;
      const value = String(v).trim();
      if (def.kind === 'select' && def.options && !def.options.includes(value)) continue;
      const current = entity.fields[k] ?? '';
      out.push({ key: k, label: def.label, current, value, on: !current.trim() });
    }
    setRows(out);
  }, [state.status, state.json, type, entity, mode]);

  const body = (): RunBody | null => (choice ? { bookId, prompt: mode, entityId: entity.id, providerId: choice.providerId, model: choice.model || undefined } : null);
  const close = () => {
    reset();
    setRows([]);
    onClose();
  };

  return (
    <Modal open={open} onClose={close} title={`AI: ${entity.name}`} wide>
      <WithAiSetup>
        {(d) => (
          <div className="flex flex-col gap-4">
            {hasInterview && (
              <div className="flex gap-1.5">
                {(['fill-sheet', 'interview'] as const).map((m) => (
                  <button
                    key={m}
                    onClick={() => {
                      setMode(m);
                      reset();
                      setRows([]);
                    }}
                    className={`rounded-full border px-3 py-1 text-sm ${m === mode ? 'border-accent bg-accent-soft text-accent' : 'border-border hover:bg-surface-2'}`}
                  >
                    {m === 'fill-sheet' ? 'Fill sheet from the prose' : 'Answer interview questions'}
                  </button>
                ))}
              </div>
            )}
            <p className="text-sm text-muted">
              {mode === 'fill-sheet'
                ? `Reads every passage that mentions ${entity.name} and suggests values for empty fields. You choose what to keep.`
                : `Answers the interview as ${entity.name}, in their voice, based on what the prose shows.`}
            </p>
            <ModelPicker setup={d.setup} value={choice} onChange={setChoice} />
            <div className="grid grid-cols-[auto_auto_1fr] items-start gap-2">
              <Button size="sm" onClick={() => body() && void run(body()!)} disabled={state.status === 'running'}>
                <Sparkles className="size-4" /> Run
              </Button>
              <PreviewButton body={body} />
            </div>
            {state.status !== 'done' && <RunOutput state={state} onStop={stop} />}
            {state.status === 'done' && !rows.length && <Alert tone="info">The model found nothing to add.</Alert>}
            {rows.length > 0 && (
              <div className="flex flex-col gap-3">
                {rows.map((r, i) => (
                  <div key={r.key} className="flex flex-col gap-1.5 rounded-lg border border-border p-3">
                    <Checkbox label={<span className="font-medium">{r.label}</span>} checked={r.on} onChange={(on) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, on } : x)))} />
                    {r.current.trim() && <p className="text-xs text-muted">Now: {r.current}</p>}
                    <textarea
                      value={r.value}
                      rows={Math.min(6, Math.max(2, Math.ceil(r.value.length / 70)))}
                      aria-label={`Suggested ${r.label}`}
                      onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, value: e.target.value, on: true } : x)))}
                      className="rounded-lg border border-border bg-surface px-3 py-2 text-[15px] focus:border-accent focus:outline-none"
                    />
                  </div>
                ))}
                <div className="flex justify-end gap-2">
                  <Button variant="secondary" onClick={close}>Cancel</Button>
                  <Button
                    loading={busy}
                    disabled={!rows.some((r) => r.on)}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        const on = rows.filter((r) => r.on);
                        const summary = on.find((r) => r.key === '__summary')?.value;
                        await onApply({ ...(summary !== undefined ? { summary } : {}), fields: Object.fromEntries(on.filter((r) => r.key !== '__summary').map((r) => [r.key, r.value])) });
                        close();
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Save {rows.filter((r) => r.on).length} to the sheet
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </WithAiSetup>
    </Modal>
  );
}
