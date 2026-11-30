import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDb, runMigrations, type Db } from '../src/db/index.js';

export const SETUP_TOKEN = 'test-setup-token';
export const ADMIN = { username: 'admin', displayName: 'Admin', password: 'correct horse battery staple' };

export async function makeApp(env: Record<string, string> = {}) {
  const config = loadConfig({ ...process.env, LOGIN_RATE_LIMIT_PER_MINUTE: '1000', ...env });
  const { db, client } = createDb(config.DATABASE_URL);
  await db.execute(sql`drop schema if exists public cascade`);
  await db.execute(sql`drop schema if exists drizzle cascade`);
  await db.execute(sql`create schema public`);
  await runMigrations(db);
  const state = { setupToken: SETUP_TOKEN as string | null };
  const app = await buildApp(config, db, state);
  await app.ready();
  return {
    app,
    db,
    state,
    close: async () => {
      await app.close();
      await client.end();
    },
  };
}

/** A tiny browser: keeps the session cookie and CSRF token between calls. */
export class Client {
  cookie = '';
  csrf = '';
  constructor(private app: FastifyInstance) {}

  async req(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await this.app.inject({
      method,
      url,
      payload: body as never,
      headers: {
        'x-requested-with': 'StoryWriter',
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(this.csrf ? { 'x-csrf-token': this.csrf } : {}),
        ...headers,
      },
    });
    const set = res.cookies.find((c) => c.name.endsWith('sw_session'));
    if (set) this.cookie = set.value ? `${set.name}=${set.value}` : '';
    const json = res.body ? safeJson(res.body) : undefined;
    if (json && typeof json === 'object' && 'csrfToken' in json) this.csrf = (json as { csrfToken: string }).csrfToken;
    return { status: res.statusCode, body: json as any, headers: res.headers };
  }
  get(url: string) {
    return this.req('GET', url);
  }
  post(url: string, body?: unknown) {
    return this.req('POST', url, body ?? {});
  }
  patch(url: string, body: unknown) {
    return this.req('PATCH', url, body);
  }
  del(url: string) {
    return this.req('DELETE', url);
  }
}

function safeJson(s: string) {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

export async function setupAdmin(app: FastifyInstance) {
  const c = new Client(app);
  const res = await c.post('/api/setup', { token: SETUP_TOKEN, ...ADMIN });
  if (res.status !== 200) throw new Error(`setup failed: ${JSON.stringify(res.body)}`);
  return c;
}

export type { Db };
