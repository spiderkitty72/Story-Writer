import { ArrowDownToLine, Check, Replace, RotateCcw, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { patch } from '../api';
import { useBook } from '../book/context';
import { Button, cx } from '../components/ui';
import type { Scene } from '../lib/types';
import { useAiRun, type AiPrompt, type PromptScope, type RunBody } from '../lib/ai';
import { ModelPicker, PreviewButton, RunOutput, WithAiSetup, type ModelChoice } from './widgets';

export type EditorAccess = {
  /** The editor's text and selection right now. */
  snapshot: () => { text: string; from: number; to: number } | null;
  replace: (from: number, to: number, text: string) => void;
};

const GROUPS: { scope: PromptScope; label: string }[] = [
  { scope: 'selection', label: 'Selected text' },
  { scope: 'scene', label: 'This scene' },
  { scope: 'chapter', label: 'This chapter' },
  { scope: 'book', label: 'Whole book' },
];

/** AI help beside the editor. Replies show here first; prose changes only when you press a button. */
export function AiPanel({ bookId, sceneId, chapterId, editor, canEdit, onClose }: { bookId: string; sceneId: string; chapterId?: string; editor: EditorAccess; canEdit: boolean; onClose: () => void }) {
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        <Sparkles className="size-4 text-accent" />
        <h2 className="flex-1 font-serif text-lg font-semibold">AI</h2>
        <button onClick={onClose} className="rounded-lg p-1.5 text-muted hover:bg-surface-2" aria-label="Close AI panel">
          <X className="size-5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <WithAiSetup>{(d) => <Inner bookId={bookId} sceneId={sceneId} chapterId={chapterId} editor={editor} canEdit={canEdit} setup={d.setup} prompts={d.prompts} />}</WithAiSetup>
      </div>
    </div>
  );
}

function Inner({
  bookId,
  sceneId,
  chapterId,
  editor,
  canEdit,
  setup,
  prompts,
}: {
  bookId: string;
  sceneId: string;
  chapterId?: string;
  editor: EditorAccess;
  canEdit: boolean;
  setup: Parameters<typeof ModelPicker>[0]['setup'];
  prompts: AiPrompt[];
}) {
  const [choice, setChoice] = useState<ModelChoice | null>(null);
  const [promptId, setPromptId] = useState<string>('rewrite');
  const [instruction, setInstruction] = useState('');
  const [hasSelection, setHasSelection] = useState(false);
  const [ranWith, setRanWith] = useState<{ text: string; from: number; to: number; prompt: AiPrompt } | null>(null);
  const [applied, setApplied] = useState<string | null>(null);
  const [picking, setPicking] = useState(true);
  const outRef = useRef<HTMLDivElement>(null);
  const { state, run, stop, reset } = useAiRun();
  const { patchScene } = useBook();
  const onChoice = useCallback((v: ModelChoice) => setChoice(v), []);

  // Notice when text gets selected in the editor, so selection actions light up.
  useEffect(() => {
    const check = () => {
      const s = editor.snapshot();
      setHasSelection(!!s && s.to > s.from);
    };
    check();
    const t = window.setInterval(check, 400);
    return () => window.clearInterval(t);
  }, [editor]);

  const usable = useMemo(() => prompts.filter((p) => GROUPS.some((g) => g.scope === p.scope)), [prompts]);
  const prompt = usable.find((p) => p.id === promptId) ?? usable[0]!;
  useEffect(() => {
    if (!hasSelection && prompt.scope === 'selection' && state.status === 'idle') setPromptId('continue');
    if (hasSelection && prompt.scope !== 'selection' && state.status === 'idle' && promptId === 'continue') setPromptId('rewrite');
    // Only react to the selection appearing or going away.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasSelection]);
  const takesInstruction = !!prompt.askInstruction || prompt.template.includes('{{instruction}}');

  const body = (): RunBody | null => {
    const s = editor.snapshot();
    if (!s || !choice) return null;
    return {
      bookId,
      prompt: prompt.id,
      sceneId: prompt.scope === 'book' ? undefined : sceneId,
      chapterId: prompt.scope === 'chapter' ? chapterId : undefined,
      sceneText: s.text,
      from: s.from,
      to: s.to,
      instruction: instruction.trim() || undefined,
      providerId: choice.providerId,
      model: choice.model || undefined,
    };
  };
  const go = () => {
    const b = body();
    const s = editor.snapshot();
    if (!b || !s) return;
    setRanWith({ ...s, prompt });
    setApplied(null);
    setPicking(false);
    void run(b);
    window.setTimeout(() => outRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
  };

  // Output buttons depend on what kind of action ran.
  const out = state.text.trim();
  const snap = ranWith;
  const stillThere = () => {
    const now = editor.snapshot();
    return !!now && !!snap && now.text.slice(snap.from, snap.to) === snap.text.slice(snap.from, snap.to);
  };
  const actions =
    canEdit && snap ? (
      snap.prompt.scope === 'selection' ? (
        <>
          <Button
            size="sm"
            onClick={() => {
              if (!stillThere()) return setApplied('The selected text changed since you ran this, so it was not replaced.');
              editor.replace(snap.from, snap.to, out);
              setApplied('Replaced. Undo (Ctrl+Z) brings the old text back.');
            }}
          >
            <Replace className="size-4" /> Replace selection
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              const now = editor.snapshot();
              const at = stillThere() ? snap.to : (now?.to ?? snap.to);
              editor.replace(at, at, `\n\n${out}`);
              setApplied('Added after the selection.');
            }}
          >
            <ArrowDownToLine className="size-4" /> Insert after
          </Button>
        </>
      ) : snap.prompt.id === 'continue' || snap.prompt.id === 'draft-beats' || (!snap.prompt.builtIn && snap.prompt.scope === 'scene') ? (
        <Button
          size="sm"
          onClick={() => {
            const now = editor.snapshot();
            if (!now) return;
            const at = snap.prompt.id === 'continue' && stillThere() ? snap.from : now.text.length;
            const sep = at > 0 && !now.text.slice(0, at).endsWith('\n\n') ? (now.text.slice(0, at).endsWith('\n') ? '\n' : '\n\n') : '';
            editor.replace(at, at, `${sep}${out}`);
            setApplied(snap.prompt.id === 'continue' ? 'Added where you stopped.' : 'Added at the end of the scene.');
          }}
        >
          <ArrowDownToLine className="size-4" /> {snap.prompt.id === 'continue' ? 'Insert into scene' : 'Add to end of scene'}
        </Button>
      ) : snap.prompt.id === 'summarize-scene' ? (
        <Button
          size="sm"
          onClick={async () => {
            const r = await patch<{ scene: Scene }>(`/api/scenes/${sceneId}`, { synopsis: out.slice(0, 5000) });
            patchScene(sceneId, r.scene);
            setApplied('Saved as the scene synopsis.');
          }}
        >
          <Check className="size-4" /> Use as synopsis
        </Button>
      ) : null
    ) : null;

  return (
    <div className="flex flex-col gap-4">
      {!picking && state.status !== 'idle' ? (
        <button onClick={() => setPicking(true)} className="self-start text-sm font-medium text-accent hover:underline">
          Show all actions
        </button>
      ) : (
      <div className="flex flex-col gap-3">
        {GROUPS.map((g) => {
          const items = usable.filter((p) => p.scope === g.scope);
          if (!items.length) return null;
          const disabled = g.scope === 'selection' && !hasSelection;
          return (
            <div key={g.scope}>
              <p className="mb-1.5 text-xs font-semibold tracking-wide text-muted uppercase">
                {g.label}
                {disabled && <span className="ml-1 font-normal normal-case">(select text first)</span>}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {items.map((p) => (
                  <button
                    key={p.id}
                    disabled={disabled || state.status === 'running'}
                    onClick={() => {
                      setPromptId(p.id);
                      reset();
                    }}
                    title={p.description}
                    className={cx(
                      'rounded-full border px-3 py-1 text-sm transition-colors disabled:opacity-45',
                      p.id === prompt.id ? 'border-accent bg-accent-soft text-accent' : 'border-border hover:bg-surface-2',
                    )}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      )}

      <div className="flex flex-col gap-3 rounded-xl border border-border p-3">
        <div>
          <p className="font-medium">{prompt.name}</p>
          <p className="text-sm text-muted">{prompt.description}</p>
        </div>
        {takesInstruction && (
          <textarea
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            rows={2}
            aria-label="Instruction"
            placeholder={prompt.askInstruction ?? 'Anything else the model should know (optional)'}
            className="rounded-lg border border-border bg-surface px-3 py-2 text-[15px] focus:border-accent focus:outline-none"
          />
        )}
        <ModelPicker setup={setup} value={choice} onChange={onChoice} compact />
        <div className="grid grid-cols-[auto_auto_1fr] items-start gap-2">
          <Button size="sm" onClick={go} disabled={state.status === 'running' || (prompt.scope === 'selection' && !hasSelection) || (!!prompt.askInstruction && !instruction.trim())}>
            <Sparkles className="size-4" /> {state.status === 'idle' ? 'Run' : 'Run again'}
          </Button>
          <PreviewButton body={body} disabled={state.status === 'running'} />
        </div>
      </div>

      <div ref={outRef}>
        <RunOutput state={state} onStop={stop} actions={actions} bookId={canEdit ? bookId : undefined} noteTitle={`AI: ${prompt.name}`} />
      </div>
      {applied && (
        <p className="flex items-center gap-2 text-sm text-success">
          <Check className="size-4" /> {applied}
        </p>
      )}
      {state.status === 'done' && (
        <button
          onClick={() => {
            reset();
            setPicking(true);
          }}
          className="inline-flex items-center gap-1 self-start text-sm text-muted hover:text-text"
        >
          <RotateCcw className="size-3.5" /> Clear
        </button>
      )}
      <p className="text-xs text-muted">Nothing changes in your book until you press a button above. Your text goes only to the provider you picked.</p>
    </div>
  );
}
