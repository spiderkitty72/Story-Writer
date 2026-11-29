export type Theme = 'system' | 'light' | 'dark';
export type Pending = 'password' | '2fa' | null;

export type User = {
  id: string;
  username: string;
  email: string | null;
  displayName: string;
  role: 'admin' | 'user';
  theme: Theme;
  totpEnabled: boolean;
};

export type Me = { user: User; csrfToken: string; pending: Pending; require2fa?: boolean };

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

let csrfToken = '';
export function setCsrfToken(t: string) {
  csrfToken = t;
}

export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'X-Requested-With': 'StoryWriter' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
  let res: Response;
  try {
    res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection.', 'network');
  }
  const text = await res.text();
  const data = text ? safeParse(text) : undefined;
  if (!res.ok) {
    const d = (data ?? {}) as { error?: string; code?: string };
    throw new ApiError(res.status, d.error ?? `Request failed (${res.status}).`, d.code);
  }
  if (data && typeof data === 'object' && 'csrfToken' in data) setCsrfToken((data as { csrfToken: string }).csrfToken);
  return data as T;
}

function safeParse(s: string) {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

export const get = <T>(url: string) => api<T>('GET', url);
export const post = <T>(url: string, body: unknown = {}) => api<T>('POST', url, body);
export const patch = <T>(url: string, body: unknown) => api<T>('PATCH', url, body);
export const del = <T>(url: string) => api<T>('DELETE', url);
