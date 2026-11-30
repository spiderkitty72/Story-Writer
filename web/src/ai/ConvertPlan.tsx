import { Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { patch, post } from '../api';
import { Select } from '../components/menu';
import { Alert, Button, Modal } from '../components/ui';
import { planPath } from '../book/SceneContext';
import { useBook } from '../book/context';
import { useAiRun, type RunBody } from '../lib/ai';
import type { Plan } from '../lib/types';
import { ModelPicker, PreviewButton, RunOutput, WithAiSetup, type ModelChoice } from './widgets';

type Item = { key: string; title: string; notes: string };

/** Maps one planning method onto another as a draft plan you review before it is created. */
export function ConvertPlanModal({ plan, onClose, onCreated }: { plan: Plan; onClose: () => void; onCreated: () => Promise<void> }) {
  const { book, templates } = useBook();
  const navigate = useNavigate();
  const targets = templates.filter((t) => t.shape !== 'scene_fields' && t.key !== plan.templateKey);
  const [target, setTarget] = useState(targets[0]?.key ?? '');
  const [choice, setChoice] = useState<ModelChoice | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const { state, run, stop, reset } = useAiRun();
  const tpl = templates.find((t) => t.key === target);

  useEffect(() => {
    if (state.status !== 'done' || !state.json || !tpl || tpl.shape === 'scene_fields') return;
    const got = new Map(
      ((state.json.items as { key?: unknown; notes?: unknown }[] | undefined) ?? []).filter((i) => typeof i?.key === 'string').map((i) => [i.key as string, typeof i.notes === 'string' ? i.notes : '']),
    );
    const defs = tpl.shape === 'beats' ? tpl.beats : tpl.steps;
    setItems(defs.map((d) => ({ key: d.key, title: d.title, notes: got.get(d.key) ?? '' })));
  }, [state.status, state.json, tpl]);

  const body = (): RunBody | null => (choice ? { bookId: book.id, prompt: 'convert-plan', planId: plan.id, targetTemplate: target, providerId: choice.providerId, model: choice.model || undefined } : null);

  const create = async () => {
    if (!tpl) return;
    setBusy(true);
    try {
      const r = await post<{ plan: Plan }>(`/api/books/${book.id}/plans`, { templateKey: tpl.key, title: `${tpl.name} (from ${plan.title})`.slice(0, 200) });
      if (tpl.shape === 'steps') await patch(`/api/plans/${r.plan.id}`, { steps: Object.fromEntries(items.filter((i) => i.notes.trim()).map((i) => [i.key, i.notes])) });
      else for (const b of r.plan.beats) {
        const notes = items.find((i) => i.key === b.key)?.notes.trim();
        if (notes) await patch(`/api/beats/${b.id}`, { notesMd: notes });
      }
      await onCreated();
      onClose();
      navigate(planPath(book.id, r.plan.id));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={`Convert ${plan.title}`} wide>
      <WithAiSetup>
        {(d) => (
          <div className="flex flex-col gap-4">
            <p className="text-sm text-muted">The AI maps your notes onto another method. You see the result first, and it becomes a new plan only when you create it. This plan stays as it is.</p>
            <Select
              label="Convert to"
              value={target}
              onChange={(e) => {
                setTarget(e.target.value);
                reset();
                setItems([]);
              }}
              options={targets.map((t) => ({ value: t.key, label: t.name }))}
            />
            <ModelPicker setup={d.setup} value={choice} onChange={setChoice} />
            <div className="grid grid-cols-[auto_auto_1fr] items-start gap-2">
              <Button size="sm" onClick={() => body() && void run(body()!)} disabled={state.status === 'running' || !target}>
                <Sparkles className="size-4" /> Convert
              </Button>
              <PreviewButton body={body} />
            </div>
            {state.status !== 'done' && <RunOutput state={state} onStop={stop} />}
            {state.status === 'done' && !items.some((i) => i.notes.trim()) && items.length > 0 && <Alert tone="info">The model left every item empty. Add notes to this plan first, or try a larger model.</Alert>}
            {items.length > 0 && (
              <>
                <ol className="flex flex-col gap-3">
                  {items.map((it, i) => (
                    <li key={it.key} className="flex flex-col gap-1">
                      <span className="text-sm font-medium">
                        {i + 1}. {it.title}
                      </span>
                      <textarea
                        value={it.notes}
                        rows={2}
                        aria-label={it.title}
                        onChange={(e) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, notes: e.target.value } : x)))}
                        className="rounded-lg border border-border bg-surface px-3 py-2 text-[15px] focus:border-accent focus:outline-none"
                      />
                    </li>
                  ))}
                </ol>
                <div className="flex justify-end gap-2">
                  <Button variant="secondary" onClick={onClose}>Cancel</Button>
                  <Button loading={busy} onClick={() => void create()}>Create {tpl?.name} plan</Button>
                </div>
              </>
            )}
          </div>
        )}
      </WithAiSetup>
    </Modal>
  );
}
