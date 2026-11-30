import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiHeaders, get } from '../api';

export type ProviderKind = 'ollama' | 'openai' | 'openai_compat' | 'gemini' | 'anthropic';
export type Provider = { id: string; name: string; kind: ProviderKind; baseUrl: string | null; hasKey: boolean; defaultModel: string; contextTokens: number; maxOutputTokens: number };
export type KindInfo = { label: string; needsUrl: boolean; needsKey: boolean; hint: string; contextTokens: number; maxOutputTokens: number };
export type AiPrefs = Partial<Record<'write' | 'crawl', { providerId: string; model: string }>>;
export type PromptScope = 'selection' | 'scene' | 'chapter' | 'book' | 'entity' | 'plan';
export type AiPrompt = { id: string; name: string; scope: PromptScope; description: string; output: 'text' | 'json'; askInstruction?: string; system: string; template: string; builtIn: boolean };
export type Pack = { summary?: boolean; chapters?: string[]; scenes?: string[]; entities?: string[] };

export type RunBody = {
  bookId: string;
  prompt: string;
  sceneId?: string;
  chapterId?: string;
  entityId?: string;
  planId?: string;
  targetTemplate?: string;
  sceneText?: string;
  from?: number;
  to?: number;
  instruction?: string;
  pack?: Pack;
  providerId?: string;
  model?: string;
};

export type Preview = {
  provider: { id: string; name: string; kind: ProviderKind };
  model: string;
  system: string;
  user: string;
  tokens: number;
  limit: number;
  maxOutput: number;
  trimmed: string[];
  warnings: string[];
  output: 'text' | 'json';
};

export type AiSetup = { providers: Provider[]; kinds: Record<ProviderKind, KindInfo>; prefs: AiPrefs; allowedHosts: string[] };

/** The signed-in user's providers and prompts, shared by every AI panel on the page. */
let setupCache: Promise<{ setup: AiSetup; prompts: AiPrompt[] }> | null = null;
export function reloadAiSetup() {
  setupCache = Promise.all([get<AiSetup>('/api/ai/providers'), get<{ prompts: AiPrompt[] }>('/api/ai/prompts')]).then(([setup, p]) => ({ setup, prompts: p.prompts }));
  setupCache.catch(() => (setupCache = null));
  return setupCache;
}
export function useAiSetup() {
  const [data, setData] = useState<{ setup: AiSetup; prompts: AiPrompt[] } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    (setupCache ?? reloadAiSetup()).then((d) => live && setData(d)).catch((e) => live && setError(e instanceof ApiError ? e.message : 'Could not load AI settings.'));
    return () => {
      live = false;
    };
  }, []);
  return { data, error, reload: async () => setData(await reloadAiSetup()) };
}

export type RunState = {
  status: 'idle' | 'running' | 'done' | 'error';
  text: string;
  json?: Record<string, unknown> | null;
  error?: string;
  meta?: { provider: string; model: string; tokens: number; trimmed: string[] };
  usage?: { input: number; output: number; estimated?: boolean };
};

/** Runs an AI action and streams the reply into state. Stop() aborts the request (and the provider call). */
export function useAiRun() {
  const [state, setState] = useState<RunState>({ status: 'idle', text: '' });
  const ctl = useRef<AbortController | null>(null);
  useEffect(() => () => ctl.current?.abort(), []);

  const run = useCallback(async (body: RunBody) => {
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setState({ status: 'running', text: '' });
    let res: Response;
    try {
      res = await fetch('/api/ai/run', { method: 'POST', headers: apiHeaders(), body: JSON.stringify(body), credentials: 'same-origin', signal: c.signal });
    } catch {
      if (!c.signal.aborted) setState({ status: 'error', text: '', error: 'Could not reach the server.' });
      return;
    }
    if (!res.ok || !res.body) {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      setState({ status: 'error', text: '', error: d.error ?? `Request failed (${res.status}).` });
      return;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let text = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const raw = /^data: (.*)$/m.exec(block)?.[1];
          if (!event || !raw) continue;
          const data = JSON.parse(raw);
          if (event === 'meta') setState((s) => ({ ...s, meta: data }));
          else if (event === 'text') {
            text += data.t;
            setState((s) => ({ ...s, text }));
          } else if (event === 'done') setState((s) => ({ ...s, status: 'done', usage: data.usage, json: data.json }));
          else if (event === 'error') setState((s) => ({ ...s, status: 'error', error: data.message }));
        }
      }
      setState((s) => (s.status === 'running' ? { ...s, status: text ? 'done' : 'error', error: text ? undefined : 'The reply ended early.' } : s));
    } catch {
      setState((s) => (c.signal.aborted ? { ...s, status: 'done' } : { ...s, status: 'error', error: 'The connection dropped.' }));
    }
  }, []);

  const stop = useCallback(() => {
    ctl.current?.abort();
    setState((s) => (s.status === 'running' ? { ...s, status: 'done' } : s));
  }, []);
  const reset = useCallback(() => {
    ctl.current?.abort();
    setState({ status: 'idle', text: '' });
  }, []);
  return { state, run, stop, reset };
}

export const fmtTokens = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n.toLocaleString());

export function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
