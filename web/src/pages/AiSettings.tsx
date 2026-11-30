import { Copy, Pencil, Plug, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, del, get, patch, post, put } from '../api';
import { Select, TextArea } from '../components/menu';
import { Alert, Badge, Button, Card, Field, Modal, Spinner } from '../components/ui';
import { reloadAiSetup, type AiPrompt, type AiSetup, type Provider, type ProviderKind } from '../lib/ai';
import { ModelPicker, type ModelChoice } from '../ai/widgets';

export function AiSettingsCards() {
  const [setup, setSetup] = useState<AiSetup | null>(null);
  const [prompts, setPrompts] = useState<AiPrompt[] | null>(null);
  const [placeholders, setPlaceholders] = useState<{ key: string; help: string }[]>([]);
  const [error, setError] = useState('');
  const load = async () => {
    try {
      const d = await reloadAiSetup();
      setSetup(d.setup);
      setPrompts(d.prompts);
      setPlaceholders((await get<{ placeholders: { key: string; help: string }[] }>('/api/ai/prompts')).placeholders);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load AI settings.');
    }
  };
  useEffect(() => {
    void load();
    if (location.hash === '#ai') setTimeout(() => document.getElementById('ai')?.scrollIntoView({ behavior: 'smooth' }), 300);
  }, []);
  if (error) return <Alert>{error}</Alert>;
  if (!setup || !prompts) return <div className="flex justify-center p-6 text-muted"><Spinner /></div>;
  return (
    <>
      <ProvidersCard setup={setup} reload={load} />
      <PromptsCard prompts={prompts} placeholders={placeholders} reload={load} />
    </>
  );
}

function ProvidersCard({ setup, reload }: { setup: AiSetup; reload: () => Promise<void> }) {
  const [editing, setEditing] = useState<Provider | 'new' | null>(null);
  const [tests, setTests] = useState<Record<string, { busy?: boolean; ok?: boolean; text?: string }>>({});
  const [confirm, setConfirm] = useState<Provider | null>(null);
  const test = async (p: Provider) => {
    setTests((t) => ({ ...t, [p.id]: { busy: true } }));
    try {
      const r = await get<{ ok: boolean; models: string[]; error?: string }>(`/api/ai/providers/${p.id}/models`);
      setTests((t) => ({ ...t, [p.id]: r.ok ? { ok: true, text: `Connected. ${r.models.length} model${r.models.length === 1 ? '' : 's'} available.` } : { ok: false, text: r.error } }));
    } catch (err) {
      setTests((t) => ({ ...t, [p.id]: { ok: false, text: err instanceof ApiError ? err.message : 'Test failed.' } }));
    }
  };
  return (
    <div id="ai" className="scroll-mt-20">
      <Card
        title="AI providers"
        description="Your own models and keys. Keys are stored encrypted on the server and are never shown again or shared with people you share books with."
        actions={
          <Button size="sm" onClick={() => setEditing('new')}>
            <Plus className="size-4" /> Add
          </Button>
        }
      >
        {setup.providers.length === 0 ? (
          <p className="text-sm text-muted">No providers yet. Add Ollama on your network, or a cloud provider with your API key.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {setup.providers.map((p) => (
              <li key={p.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {p.name} <Badge>{setup.kinds[p.kind].label.split(' (')[0]}</Badge>
                  </p>
                  <p className="truncate text-sm text-muted">
                    {p.defaultModel || 'No default model'}
                    {p.baseUrl ? ` · ${p.baseUrl}` : ''} · {p.contextTokens.toLocaleString()} token context
                  </p>
                  {tests[p.id]?.text && <p className={tests[p.id]!.ok ? 'text-sm text-success' : 'text-sm text-danger'}>{tests[p.id]!.text}</p>}
                </div>
                <div className="flex gap-1">
                  <Button size="sm" variant="secondary" loading={tests[p.id]?.busy} onClick={() => void test(p)}>
                    <Plug className="size-4" /> Test
                  </Button>
                  <Button size="sm" variant="ghost" aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}>
                    <Pencil className="size-4" />
                  </Button>
                  <Button size="sm" variant="ghost" aria-label={`Delete ${p.name}`} onClick={() => setConfirm(p)}>
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {setup.providers.length > 0 && <Defaults setup={setup} reload={reload} />}
      </Card>
      {editing && <ProviderModal setup={setup} provider={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={reload} />}
      <Modal open={!!confirm} onClose={() => setConfirm(null)} title={`Delete ${confirm?.name}?`}>
        <p className="mb-4 text-sm text-muted">The saved key is deleted too.</p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirm(null)}>Cancel</Button>
          <Button
            variant="danger"
            onClick={async () => {
              await del(`/api/ai/providers/${confirm!.id}`);
              setConfirm(null);
              await reload();
            }}
          >
            Delete
          </Button>
        </div>
      </Modal>
    </div>
  );
}

function Defaults({ setup, reload }: { setup: AiSetup; reload: () => Promise<void> }) {
  const [write, setWrite] = useState<ModelChoice | null>(setup.prefs.write ?? null);
  const [crawl, setCrawl] = useState<ModelChoice | null>(setup.prefs.crawl ?? null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setError('');
    try {
      await put('/api/ai/prefs', { write, crawl });
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.');
    }
  };
  return (
    <div className="mt-4 flex flex-col gap-4 border-t border-border pt-4">
      <div>
        <p className="text-sm font-medium">For writing help</p>
        <p className="mb-2 text-xs text-muted">Rewrite, continue, critique and the other actions in the editor.</p>
        <ModelPicker setup={setup} value={write} onChange={setWrite} />
      </div>
      <div>
        <p className="text-sm font-medium">For building the knowledge tree</p>
        <p className="mb-2 text-xs text-muted">Reads every scene, so a fast or local model keeps it cheap.</p>
        <ModelPicker setup={setup} value={crawl} onChange={setCrawl} task="crawl" />
      </div>
      {error && <Alert>{error}</Alert>}
      <div>
        <Button size="sm" variant="secondary" onClick={() => void save()}>{saved ? 'Saved' : 'Save defaults'}</Button>
      </div>
    </div>
  );
}

function ProviderModal({ setup, provider, onClose, onSaved }: { setup: AiSetup; provider: Provider | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [kind, setKind] = useState<ProviderKind>(provider?.kind ?? 'ollama');
  const info = setup.kinds[kind];
  const [name, setName] = useState(provider?.name ?? info.label.split(' (')[0]!);
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState(provider?.defaultModel ?? '');
  const [ctx, setCtx] = useState(String(provider?.contextTokens ?? info.contextTokens));
  const [maxOut, setMaxOut] = useState(String(provider?.maxOutputTokens ?? info.maxOutputTokens));
  const [models, setModels] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (provider) void get<{ models: string[] }>(`/api/ai/providers/${provider.id}/models`).then((r) => setModels(r.models)).catch(() => {});
  }, [provider]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const body = {
      name: name.trim(),
      ...(info.needsUrl ? { baseUrl: baseUrl.trim() } : {}),
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      defaultModel: model.trim(),
      contextTokens: Number(ctx) || info.contextTokens,
      maxOutputTokens: Number(maxOut) || info.maxOutputTokens,
    };
    try {
      if (provider) await patch(`/api/ai/providers/${provider.id}`, body);
      else {
        const r = await post<{ provider: Provider }>('/api/ai/providers', { kind, ...body });
        // Fill in a default model straight away when the provider can list them.
        if (!body.defaultModel) {
          const m = await get<{ models: string[] }>(`/api/ai/providers/${r.provider.id}/models`).catch(() => ({ models: [] as string[] }));
          if (m.models[0]) await patch(`/api/ai/providers/${r.provider.id}`, { defaultModel: m.models[0] });
        }
      }
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={provider ? `Edit ${provider.name}` : 'Add an AI provider'}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        {!provider && (
          <Select
            label="Provider"
            value={kind}
            onChange={(e) => {
              const k = e.target.value as ProviderKind;
              setKind(k);
              setName(setup.kinds[k].label.split(' (')[0]!);
              setCtx(String(setup.kinds[k].contextTokens));
              setMaxOut(String(setup.kinds[k].maxOutputTokens));
            }}
            options={(Object.keys(setup.kinds) as ProviderKind[]).map((k) => ({ value: k, label: setup.kinds[k].label }))}
          />
        )}
        <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} required />
        {info.needsUrl && (
          <Field
            label="Server address"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder={info.hint}
            required
            hint={
              setup.allowedHosts.length
                ? `The server may call: ${setup.allowedHosts.join(', ')}. An admin can allow more under Admin.`
                : 'An admin has to allow this address under Admin first, so the server cannot be used to reach other machines.'
            }
          />
        )}
        <Field
          label={info.needsKey ? 'API key' : 'API key (if your server needs one)'}
          type="password"
          autoComplete="off"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={provider?.hasKey ? 'Saved. Leave empty to keep it.' : ''}
          required={info.needsKey && !provider?.hasKey}
        />
        <div className="flex flex-col gap-1.5">
          <Field label="Default model" value={model} onChange={(e) => setModel(e.target.value)} list="provider-models" placeholder={provider ? '' : 'Filled in after saving if left empty'} />
          <datalist id="provider-models">
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Context size (tokens)" inputMode="numeric" value={ctx} onChange={(e) => setCtx(e.target.value)} hint={kind === 'ollama' ? 'Match what your model and graphics card can handle. Larger lets it read more at once.' : 'How much the model can read at once.'} />
          <Field
            label="Longest reply (tokens)"
            inputMode="numeric"
            value={maxOut}
            onChange={(e) => setMaxOut(e.target.value)}
            hint={Number(maxOut) > Number(ctx) / 4 ? `Capped at ${Math.floor(Number(ctx) / 4).toLocaleString()} so the model has room to read.` : undefined}
          />
        </div>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={busy}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

const SCOPES = [
  { value: 'selection', label: 'Selected text' },
  { value: 'scene', label: 'Scene' },
  { value: 'chapter', label: 'Chapter' },
  { value: 'book', label: 'Whole book' },
  { value: 'entity', label: 'Codex entry' },
];

function PromptsCard({ prompts, placeholders, reload }: { prompts: AiPrompt[]; placeholders: { key: string; help: string }[]; reload: () => Promise<void> }) {
  const [editing, setEditing] = useState<Partial<AiPrompt> | null>(null);
  const mine = prompts.filter((p) => !p.builtIn);
  const builtIn = prompts.filter((p) => p.builtIn && p.scope !== 'plan');
  return (
    <Card
      title="AI prompts"
      description="Write your own actions. They appear in the AI panel next to the built-in ones."
      actions={
        <Button size="sm" onClick={() => setEditing({ scope: 'selection', system: '', template: 'Rewrite this passage so that {{instruction}}:\n\n{{selection}}' })}>
          <Plus className="size-4" /> New
        </Button>
      }
    >
      {mine.length > 0 && (
        <ul className="mb-3 flex flex-col divide-y divide-border">
          {mine.map((p) => (
            <li key={p.id} className="flex items-center gap-2 py-2">
              <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
              <Badge>{SCOPES.find((s) => s.value === p.scope)?.label}</Badge>
              <Button size="sm" variant="ghost" aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}>
                <Pencil className="size-4" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Delete ${p.name}`}
                onClick={async () => {
                  await del(`/api/ai/prompts/${p.id}`);
                  await reload();
                }}
              >
                <Trash2 className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <details>
        <summary className="cursor-pointer text-sm font-medium text-muted">Built-in actions ({builtIn.length}), copy one to start</summary>
        <ul className="mt-2 flex flex-col divide-y divide-border">
          {builtIn.map((p) => (
            <li key={p.id} className="flex items-center gap-2 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{p.name}</span> <span className="text-muted">· {p.description}</span>
              </span>
              <Button size="sm" variant="ghost" aria-label={`Copy ${p.name}`} onClick={() => setEditing({ name: `${p.name} (mine)`, scope: p.scope, system: p.system, template: p.template })}>
                <Copy className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      </details>
      {editing && <PromptModal prompt={editing} placeholders={placeholders} onClose={() => setEditing(null)} onSaved={reload} />}
    </Card>
  );
}

function PromptModal({ prompt, placeholders, onClose, onSaved }: { prompt: Partial<AiPrompt>; placeholders: { key: string; help: string }[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(prompt.name ?? '');
  const [scope, setScope] = useState(prompt.scope ?? 'selection');
  const [system, setSystem] = useState(prompt.system ?? '');
  const [template, setTemplate] = useState(prompt.template ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const body = { name, scope, system, template };
      if (prompt.id) await patch(`/api/ai/prompts/${prompt.id}`, body);
      else await post('/api/ai/prompts', body);
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={prompt.id ? 'Edit prompt' : 'New prompt'} wide>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} required />
          <Select label="Works on" value={scope} onChange={(e) => setScope(e.target.value as AiPrompt['scope'])} options={SCOPES} />
        </div>
        <TextArea label="Instructions to the model (optional)" rows={2} value={system} onChange={(e) => setSystem(e.target.value)} placeholder="You are a fiction editor…" />
        <TextArea label="Prompt" rows={8} value={template} onChange={(e) => setTemplate(e.target.value)} required className="font-mono" />
        <details>
          <summary className="cursor-pointer text-sm font-medium text-muted">Placeholders you can use</summary>
          <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
            {placeholders.map((p) => (
              <li key={p.key}>
                <button type="button" className="font-mono text-accent hover:underline" onClick={() => setTemplate((t) => `${t}{{${p.key}}}`)}>{`{{${p.key}}}`}</button>{' '}
                <span className="text-muted">{p.help}</span>
              </li>
            ))}
          </ul>
        </details>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={busy}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}
