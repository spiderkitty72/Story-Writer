import { badRequest } from '../http.js';

export type ProviderKind = 'ollama' | 'openai' | 'openai_compat' | 'gemini' | 'anthropic';

/** Cloud providers have a fixed address, so the server can only ever call that one host for them. */
export const FIXED_BASE: Partial<Record<ProviderKind, string>> = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  anthropic: 'https://api.anthropic.com',
};

const BUILT_IN_HOSTS = new Set(Object.values(FIXED_BASE).map((u) => new URL(u!).host));

/** Does host[:port] match an allowlist entry ("host", "host:port" or "*.domain")? */
export function hostAllowed(url: URL, allow: string[]): boolean {
  const host = url.hostname.toLowerCase();
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  if (BUILT_IN_HOSTS.has(url.host.toLowerCase()) && url.protocol === 'https:') return true;
  const target = host.replace(/^\[|\]$/g, '');
  return allow.some((raw) => {
    const entry = raw.trim().toLowerCase();
    if (!entry) return false;
    let h: string;
    let p: string | undefined;
    if (entry.startsWith('[')) {
      const close = entry.indexOf(']');
      h = entry.slice(1, close);
      p = entry.slice(close + 2) || undefined;
    } else {
      const i = entry.lastIndexOf(':');
      [h, p] = i > 0 ? [entry.slice(0, i), entry.slice(i + 1)] : [entry, undefined];
    }
    if (p && p !== port) return false;
    if (h.startsWith('*.')) return target.endsWith(h.slice(1));
    return target === h;
  });
}

/** Checks a user-entered base URL. Returns it normalized (no trailing slash). */
export function checkBaseUrl(raw: string, allow: string[]): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw badRequest('That is not a valid URL. Include http:// or https://.', 'bad_url');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw badRequest('Only http and https URLs work.', 'bad_url');
  if (url.username || url.password) throw badRequest('Put keys in the API key box, not in the URL.', 'bad_url');
  if (url.search || url.hash) throw badRequest('Leave query strings off the base URL.', 'bad_url');
  if (!hostAllowed(url, allow))
    throw badRequest(
      `The server is not allowed to call ${url.host}. An admin can add it under Admin, AI hosts. This keeps the server from being used to reach other machines on your network.`,
      'host_not_allowed',
    );
  return url.toString().replace(/\/+$/, '');
}

/**
 * fetch for AI calls: re-checks every URL against the allowlist, refuses redirects (which could
 * point anywhere), and caps the time a call can take.
 */
export function makeSafeFetch(allow: () => string[]) {
  return async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (!hostAllowed(url, allow())) throw new AiError(`Calls to ${url.host} are not allowed.`, 'host_not_allowed');
    const timeout = AbortSignal.timeout(10 * 60_000);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    if (input instanceof Request) return fetch(new Request(input, { ...init, redirect: 'error', signal }));
    return fetch(url, { ...init, redirect: 'error', signal });
  };
}

export type SafeFetch = ReturnType<typeof makeSafeFetch>;

export class AiError extends Error {
  constructor(
    message: string,
    public code = 'ai_error',
    public retryAfterMs?: number,
  ) {
    super(message);
  }
}
