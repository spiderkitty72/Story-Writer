import Anthropic from '@anthropic-ai/sdk';
import { AiError, FIXED_BASE, type ProviderKind, type SafeFetch } from './net.js';

export type ChatMessage = { role: 'user' | 'assistant'; content: string };
export type ChatRequest = {
  system: string;
  messages: ChatMessage[];
  model: string;
  maxTokens: number;
  /** Ask for a JSON reply, where the provider supports it. */
  json?: boolean;
  signal?: AbortSignal;
};
export type ChatEvent = { type: 'text'; text: string } | { type: 'usage'; input?: number; output?: number };

export type ProviderConfig = { kind: ProviderKind; baseUrl: string | null; apiKey: string | null; contextTokens: number };

/** One adapter per provider: stream a reply and list models. Adding a provider means adding one adapter. */
export interface Adapter {
  stream(req: ChatRequest): AsyncIterable<ChatEvent>;
  models(): Promise<string[]>;
}

export const KIND_INFO: Record<ProviderKind, { label: string; needsUrl: boolean; needsKey: boolean; hint: string; contextTokens: number; maxOutputTokens: number }> = {
  ollama: { label: 'Ollama', needsUrl: true, needsKey: false, hint: 'http://192.168.1.20:11434', contextTokens: 8192, maxOutputTokens: 2048 },
  openai: { label: 'OpenAI', needsUrl: false, needsKey: true, hint: '', contextTokens: 128000, maxOutputTokens: 8000 },
  openai_compat: { label: 'OpenAI-compatible (LM Studio, OpenRouter, vLLM)', needsUrl: true, needsKey: false, hint: 'http://192.168.1.20:1234/v1', contextTokens: 32000, maxOutputTokens: 4096 },
  gemini: { label: 'Google Gemini', needsUrl: false, needsKey: true, hint: '', contextTokens: 1000000, maxOutputTokens: 8000 },
  anthropic: { label: 'Anthropic', needsUrl: false, needsKey: true, hint: '', contextTokens: 200000, maxOutputTokens: 8000 },
};

export function adapterFor(p: ProviderConfig, safeFetch: SafeFetch): Adapter {
  const base = FIXED_BASE[p.kind] ?? p.baseUrl;
  if (!base) throw new AiError('This provider needs a base URL.', 'no_url');
  if (KIND_INFO[p.kind].needsKey && !p.apiKey) throw new AiError('This provider needs an API key.', 'no_key');
  switch (p.kind) {
    case 'ollama':
      return ollama(base, p, safeFetch);
    case 'openai':
    case 'openai_compat':
      return openai(base, p, safeFetch);
    case 'gemini':
      return gemini(base, p, safeFetch);
    case 'anthropic':
      return anthropic(p, safeFetch);
  }
}

/** Collects a whole reply. */
export async function complete(adapter: Adapter, req: ChatRequest) {
  let text = '';
  let usage = { input: 0, output: 0 };
  for await (const e of adapter.stream(req)) {
    if (e.type === 'text') text += e.text;
    else usage = { input: e.input ?? usage.input, output: e.output ?? usage.output };
  }
  return { text, usage };
}

// ---------------------------------------------------------------- helpers

async function httpError(res: Response): Promise<AiError> {
  let detail = '';
  try {
    const body = await res.text();
    try {
      const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
      detail = (typeof j.error === 'string' ? j.error : j.error?.message) ?? j.message ?? body;
    } catch {
      detail = body;
    }
  } catch {
    /* ignore */
  }
  detail = detail.replace(/\s+/g, ' ').trim().slice(0, 300);
  const retry = Number(res.headers.get('retry-after'));
  const what =
    res.status === 401 || res.status === 403
      ? 'The provider rejected the API key.'
      : res.status === 404
        ? 'The provider could not find that model or address.'
        : res.status === 429
          ? 'The provider says you are sending too many requests. Wait a moment and try again.'
          : `The provider returned an error (${res.status}).`;
  return new AiError(detail ? `${what} ${detail}` : what, res.status === 429 ? 'rate_limited' : 'provider_error', Number.isFinite(retry) && retry > 0 ? retry * 1000 : undefined);
}

function networkError(err: unknown): AiError {
  if (err instanceof AiError) return err;
  const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  if (e.name === 'AbortError') return new AiError('Stopped.', 'aborted');
  if (e.name === 'TimeoutError') return new AiError('The provider took too long to answer.', 'timeout');
  const code = e.cause?.code ?? '';
  if (code === 'ECONNREFUSED') return new AiError('Could not connect to the provider. Is it running, and is the URL right?', 'unreachable');
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new AiError('The provider address could not be found.', 'unreachable');
  return new AiError(`Could not reach the provider${e.cause?.message ? `: ${e.cause.message}` : e.message ? `: ${e.message}` : '.'}`, 'unreachable');
}

async function post(safeFetch: SafeFetch, url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal) {
  let res: Response;
  try {
    res = await safeFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  } catch (err) {
    throw networkError(err);
  }
  if (!res.ok || !res.body) throw await httpError(res);
  return res;
}

async function getJson<T>(safeFetch: SafeFetch, url: string, headers: Record<string, string> = {}): Promise<T> {
  let res: Response;
  try {
    res = await safeFetch(url, { headers, signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    throw networkError(err);
  }
  if (!res.ok) throw await httpError(res);
  return (await res.json()) as T;
}

/** Splits a streamed body into lines. */
async function* lines(res: Response, signal?: AbortSignal): AsyncGenerator<string> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      if (signal?.aborted) throw new AiError('Stopped.', 'aborted');
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        yield buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
      }
    }
    if (buf.trim()) yield buf;
  } catch (err) {
    throw networkError(err);
  } finally {
    reader.releaseLock();
  }
}

/** Server-sent events: yields the parsed JSON of each "data:" line. */
async function* sse(res: Response, signal?: AbortSignal): AsyncGenerator<any> {
  for await (const line of lines(res, signal)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      yield JSON.parse(data);
    } catch {
      /* skip partial or non-JSON lines */
    }
  }
}

const bearer = (key: string | null): Record<string, string> => (key ? { authorization: `Bearer ${key}` } : {});

// ---------------------------------------------------------------- Ollama

function ollama(base: string, p: ProviderConfig, safeFetch: SafeFetch): Adapter {
  return {
    async *stream(req) {
      const res = await post(
        safeFetch,
        `${base}/api/chat`,
        bearer(p.apiKey),
        {
          model: req.model,
          stream: true,
          messages: [...(req.system ? [{ role: 'system', content: req.system }] : []), ...req.messages],
          options: { num_ctx: p.contextTokens, num_predict: req.maxTokens },
          ...(req.json ? { format: 'json' } : {}),
        },
        req.signal,
      );
      for await (const line of lines(res, req.signal)) {
        if (!line.trim()) continue;
        let j: { message?: { content?: string }; done?: boolean; prompt_eval_count?: number; eval_count?: number; error?: string };
        try {
          j = JSON.parse(line);
        } catch {
          continue;
        }
        if (j.error) throw new AiError(`Ollama: ${j.error}`, 'provider_error');
        if (j.message?.content) yield { type: 'text', text: j.message.content };
        if (j.done) yield { type: 'usage', input: j.prompt_eval_count, output: j.eval_count };
      }
    },
    async models() {
      const j = await getJson<{ models?: { name: string }[] }>(safeFetch, `${base}/api/tags`, bearer(p.apiKey));
      return (j.models ?? []).map((m) => m.name).sort();
    },
  };
}

// ---------------------------------------------------------------- OpenAI and compatible servers

function openai(base: string, p: ProviderConfig, safeFetch: SafeFetch): Adapter {
  const official = p.kind === 'openai';
  return {
    async *stream(req) {
      const res = await post(
        safeFetch,
        `${base}/chat/completions`,
        bearer(p.apiKey),
        {
          model: req.model,
          stream: true,
          messages: [...(req.system ? [{ role: official ? 'developer' : 'system', content: req.system }] : []), ...req.messages],
          ...(official ? { max_completion_tokens: req.maxTokens, stream_options: { include_usage: true } } : { max_tokens: req.maxTokens }),
          ...(req.json && official ? { response_format: { type: 'json_object' } } : {}),
        },
        req.signal,
      );
      for await (const j of sse(res, req.signal)) {
        if (j.error) throw new AiError(`The provider returned an error: ${String(j.error.message ?? j.error).slice(0, 300)}`, 'provider_error');
        const t = j.choices?.[0]?.delta?.content;
        if (t) yield { type: 'text', text: t };
        if (j.usage) yield { type: 'usage', input: j.usage.prompt_tokens, output: j.usage.completion_tokens };
      }
    },
    async models() {
      const j = await getJson<{ data?: { id: string }[] }>(safeFetch, `${base}/models`, bearer(p.apiKey));
      return (j.data ?? []).map((m) => m.id).sort();
    },
  };
}

// ---------------------------------------------------------------- Gemini

function gemini(base: string, p: ProviderConfig, safeFetch: SafeFetch): Adapter {
  const headers = { 'x-goog-api-key': p.apiKey ?? '' };
  return {
    async *stream(req) {
      const model = encodeURIComponent(req.model.replace(/^models\//, ''));
      const res = await post(
        safeFetch,
        `${base}/models/${model}:streamGenerateContent?alt=sse`,
        headers,
        {
          contents: req.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
          ...(req.system ? { systemInstruction: { parts: [{ text: req.system }] } } : {}),
          generationConfig: { maxOutputTokens: req.maxTokens, ...(req.json ? { responseMimeType: 'application/json' } : {}) },
        },
        req.signal,
      );
      for await (const j of sse(res, req.signal)) {
        if (j.error) throw new AiError(`Gemini: ${String(j.error.message ?? '').slice(0, 300)}`, 'provider_error');
        const cand = j.candidates?.[0];
        for (const part of cand?.content?.parts ?? []) if (part.text && !part.thought) yield { type: 'text', text: part.text };
        if (cand?.finishReason === 'SAFETY' || cand?.finishReason === 'PROHIBITED_CONTENT') throw new AiError('Gemini declined this request.', 'refused');
        if (j.usageMetadata) yield { type: 'usage', input: j.usageMetadata.promptTokenCount, output: j.usageMetadata.candidatesTokenCount };
      }
    },
    async models() {
      const j = await getJson<{ models?: { name: string; supportedGenerationMethods?: string[] }[] }>(safeFetch, `${base}/models?pageSize=200`, headers);
      return (j.models ?? [])
        .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => m.name.replace(/^models\//, ''))
        .sort();
    },
  };
}

// ---------------------------------------------------------------- Anthropic (official SDK)

function anthropic(p: ProviderConfig, safeFetch: SafeFetch): Adapter {
  const client = new Anthropic({ apiKey: p.apiKey!, fetch: safeFetch, maxRetries: 2 });
  const mapError = (err: unknown): AiError => {
    if (err instanceof AiError) return err;
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return new AiError('Anthropic rejected the API key.', 'provider_error');
    if (err instanceof Anthropic.NotFoundError) return new AiError('Anthropic could not find that model.', 'provider_error');
    if (err instanceof Anthropic.RateLimitError) return new AiError('Anthropic says you are sending too many requests. Wait a moment and try again.', 'rate_limited', 20_000);
    if (err instanceof Anthropic.APIUserAbortError) return new AiError('Stopped.', 'aborted');
    if (err instanceof Anthropic.APIError) return new AiError(`Anthropic returned an error${err.status ? ` (${err.status})` : ''}: ${err.message.slice(0, 300)}`, 'provider_error');
    return networkError(err);
  };
  return {
    async *stream(req) {
      try {
        const stream = client.messages.stream(
          { model: req.model, max_tokens: req.maxTokens, ...(req.system ? { system: req.system } : {}), messages: req.messages },
          { signal: req.signal },
        );
        for await (const event of stream) {
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') yield { type: 'text', text: event.delta.text };
        }
        const msg = await stream.finalMessage();
        if (msg.stop_reason === 'refusal') throw new AiError('The model declined this request.', 'refused');
        yield { type: 'usage', input: msg.usage.input_tokens, output: msg.usage.output_tokens };
      } catch (err) {
        throw mapError(err);
      }
    },
    async models() {
      try {
        const ids: string[] = [];
        for await (const m of client.models.list({ limit: 100 })) ids.push(m.id);
        return ids;
      } catch (err) {
        throw mapError(err);
      }
    },
  };
}
