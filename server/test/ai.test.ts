import { strFromU8, unzipSync } from 'fflate';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hostAllowed } from '../src/lib/ai/net.js';
import { promptRoom, replyRoom } from '../src/lib/ai/service.js';
import { Client, makeApp, setupAdmin } from './helpers.js';

// ---------------------------------------------------------------- a fake model server (OpenAI-compatible and Ollama)

type Seen = { path: string; body: any };
const seen: Seen[] = [];
let fake: Server;
let base: string;

const sceneFacts = (prompt: string) => {
  const title = /scene "([^"]+)"/i.exec(prompt)?.[1] ?? 'scene';
  return JSON.stringify({
    summary: `Summary of ${title}.`,
    characters: [{ name: 'Mara', notes: `Mara does something in ${title}.` }],
    places: prompt.includes('lighthouse') ? [{ name: 'The Lighthouse', notes: 'A tall white tower.' }] : [],
    items: [],
    events: ['Something happens'],
    relationships: [],
  });
};

function reply(body: any): string {
  const msgs: { role: string; content: string }[] = body.messages ?? [];
  const user = msgs.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
  const system = msgs.find((m) => m.role === 'system' || m.role === 'developer')?.content ?? '';
  if (system.includes('record what happens')) return sceneFacts(user);
  if (system.includes('summarize fiction')) return `Rollup: ${user.slice(0, 40).replace(/\s+/g, ' ')}`;
  if (system.includes('extract facts')) return '```json\n{"summary": "A sailor.", "fields": {"goal": "Find the light"}}\n```';
  return 'Here is the rewritten passage.';
}

async function readBody(req: IncomingMessage) {
  let s = '';
  for await (const c of req) s += c;
  return s ? JSON.parse(s) : {};
}

beforeAll(async () => {
  fake = createServer(async (req, res) => {
    const body = req.method === 'POST' ? await readBody(req) : {};
    seen.push({ path: req.url!, body });
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'fake-large' }, { id: 'fake-small' }] }));
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'llama3:8b' }] }));
    if (req.url === '/v1/chat/completions') {
      if (body.model === 'broken') {
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: { message: 'bad key' } }));
      }
      res.setHeader('content-type', 'text/event-stream');
      const text = reply(body);
      for (const part of text.match(/.{1,7}/gs) ?? []) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 7 } })}\n\n`);
      return res.end('data: [DONE]\n\n');
    }
    if (req.url === '/api/chat') {
      const text = reply(body);
      res.write(JSON.stringify({ message: { content: text.slice(0, 5) }, done: false }) + '\n');
      res.write(JSON.stringify({ message: { content: text.slice(5) }, done: false }) + '\n');
      return res.end(JSON.stringify({ done: true, prompt_eval_count: 5, eval_count: 3 }) + '\n');
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => fake.close(() => r())));

// ---------------------------------------------------------------- the app

let t: Awaited<ReturnType<typeof makeApp>>;
let admin: Client;
let alice: Client;
let bob: Client;
let bookId: string;
let ch1: string;
let s1: string;
let s2: string;
let compat: string;

async function makeUser(username: string) {
  const r = await admin.post('/api/admin/users', { username, displayName: username });
  const c = new Client(t.app);
  await c.post('/api/auth/login', { login: username, password: r.body.temporaryPassword });
  await c.post('/api/auth/password', { currentPassword: r.body.temporaryPassword, newPassword: `a long passphrase for ${username.length} users` });
  return c;
}

/** Reads a server-sent-event stream into its events. */
const events = (raw: string) =>
  raw
    .split('\n\n')
    .filter(Boolean)
    .map((block) => ({ event: /event: (.*)/.exec(block)?.[1], data: JSON.parse(/data: (.*)/.exec(block)?.[1] ?? 'null') }));

const run = (c: Client, body: unknown) =>
  t.app.inject({ method: 'POST', url: '/api/ai/run', payload: body as never, headers: { 'x-requested-with': 'StoryWriter', cookie: c.cookie, 'x-csrf-token': c.csrf } });

async function waitForJob(c: Client, jobId: string) {
  for (let i = 0; i < 100; i++) {
    const j = (await c.get(`/api/ai/jobs/${jobId}`)).body.job;
    if (!['queued', 'running'].includes(j.status)) return j;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('job did not finish');
}

async function saveScene(c: Client, id: string, contentMd: string) {
  const cur = (await c.get(`/api/scenes/${id}`)).body.scene;
  const r = await c.patch(`/api/scenes/${id}`, { contentMd, baseVersion: cur.version });
  expect(r.status).toBe(200);
}

beforeAll(async () => {
  t = await makeApp({ AI_ALLOWED_HOSTS: '127.0.0.1' });
  admin = await setupAdmin(t.app);
  alice = await makeUser('alice');
  bob = await makeUser('bob');
  bookId = (await alice.post('/api/books', { title: 'The Light Keeper' })).body.book.id;
  const b = await alice.get(`/api/books/${bookId}`);
  ch1 = b.body.chapters[0].id;
  s1 = b.body.chapters[0].scenes[0].id;
  s2 = (await alice.post(`/api/chapters/${ch1}/scenes`, { title: 'Night watch' })).body.scene.id;
  await saveScene(alice, s1, 'Mara climbed the stairs of the lighthouse as the storm came in. She counted every step, one hundred and twelve, and at the top she lit the lamp.');
  await saveScene(alice, s2, 'Through the night [[Mara]] watched the sea for ships. None came, and by morning the storm had blown itself out over the rocks below.');
  const types = (await alice.get(`/api/books/${bookId}/codex`)).body.types;
  await alice.post(`/api/books/${bookId}/entities`, { typeId: types.find((x: { key: string }) => x.key === 'character').id, name: 'Mara', summary: 'The keeper.', fields: { goal: '' } });
});
afterAll(async () => t.close());

describe('AI host allowlist', () => {
  it('matches hosts, ports and wildcards', () => {
    expect(hostAllowed(new URL('https://api.openai.com/v1'), [])).toBe(true);
    expect(hostAllowed(new URL('http://api.openai.com/v1'), [])).toBe(false);
    expect(hostAllowed(new URL('http://192.168.5.10:11434'), [])).toBe(false);
    expect(hostAllowed(new URL('http://192.168.5.10:11434'), ['192.168.5.10:11434'])).toBe(true);
    expect(hostAllowed(new URL('http://192.168.5.10:9999'), ['192.168.5.10:11434'])).toBe(false);
    expect(hostAllowed(new URL('http://192.168.5.10:9999'), ['192.168.5.10'])).toBe(true);
    expect(hostAllowed(new URL('https://ai.example.com'), ['*.example.com'])).toBe(true);
    expect(hostAllowed(new URL('https://evilexample.com'), ['*.example.com'])).toBe(false);
    expect(hostAllowed(new URL('http://[::1]:11434'), ['[::1]:11434'])).toBe(true);
  });
});

describe('reply room', () => {
  it('never lets the reply crowd out the text the model reads', () => {
    // An 8k local model with an 8k reply limit used to leave ~1,000 tokens to read the book.
    const reply = replyRoom(8192, 8000);
    expect(reply).toBe(2048);
    expect(promptRoom(8192, reply)).toBeGreaterThan(5000);
    expect(replyRoom(200000, 8000)).toBe(8000);
  });
});

describe('providers', () => {
  it('refuses addresses that are not allowed', async () => {
    const r = await alice.post('/api/ai/providers', { name: 'LAN', kind: 'ollama', baseUrl: 'http://10.1.2.3:11434' });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('host_not_allowed');
    expect((await alice.post('/api/ai/providers', { name: 'x', kind: 'ollama', baseUrl: 'file:///etc/passwd' })).body.code).toBe('bad_url');
    expect((await alice.post('/api/ai/providers', { name: 'x', kind: 'ollama', baseUrl: 'http://u:p@127.0.0.1' })).body.code).toBe('bad_url');
  });

  it('lets an admin allow a host', async () => {
    expect((await alice.patch('/api/admin/settings', { aiAllowedHosts: ['10.1.2.3'] })).status).toBe(403);
    expect((await admin.patch('/api/admin/settings', { aiAllowedHosts: ['10.1.2.3:11434'] })).status).toBe(200);
    const r = await alice.post('/api/ai/providers', { name: 'LAN', kind: 'ollama', baseUrl: 'http://10.1.2.3:11434/' });
    expect(r.status).toBe(200);
    expect(r.body.provider.baseUrl).toBe('http://10.1.2.3:11434');
    await alice.del(`/api/ai/providers/${r.body.provider.id}`);
    await admin.patch('/api/admin/settings', { aiAllowedHosts: [] });
  });

  it('stores keys encrypted and never returns them', async () => {
    const r = await alice.post('/api/ai/providers', { name: 'Local', kind: 'openai_compat', baseUrl: `${base}/v1`, apiKey: 'sk-secret-123', defaultModel: 'fake-large', contextTokens: 8000, maxOutputTokens: 1000 });
    expect(r.status).toBe(200);
    compat = r.body.provider.id;
    expect(JSON.stringify(r.body)).not.toContain('sk-secret');
    expect(r.body.provider.hasKey).toBe(true);
    const list = await alice.get('/api/ai/providers');
    expect(JSON.stringify(list.body)).not.toContain('sk-secret');
    const rows = await t.db.execute(sql`select api_key_enc from ai_providers`);
    expect(JSON.stringify(rows)).not.toContain('sk-secret');
    expect((await alice.post('/api/ai/providers', { name: 'OpenAI', kind: 'openai' })).body.code).toBe('no_key');
  });

  it('lists models from the provider', async () => {
    const r = await alice.get(`/api/ai/providers/${compat}/models`);
    expect(r.body).toEqual({ ok: true, models: ['fake-large', 'fake-small'] });
    expect(seen.find((s) => s.path === '/v1/models')).toBeTruthy();
  });

  it("keeps providers private to their owner", async () => {
    expect((await bob.get(`/api/ai/providers/${compat}/models`)).status).toBe(404);
    expect((await bob.patch(`/api/ai/providers/${compat}`, { name: 'mine' })).status).toBe(404);
    expect((await bob.get('/api/ai/providers')).body.providers).toEqual([]);
  });
});

describe('running prompts', () => {
  it('previews exactly what will be sent, with codex context', async () => {
    const text = (await alice.get(`/api/scenes/${s1}`)).body.scene.contentMd as string;
    const from = text.indexOf('She counted');
    const r = await alice.post('/api/ai/preview', { bookId, prompt: 'rewrite', sceneId: s1, sceneText: text, from, to: text.length });
    expect(r.status).toBe(200);
    expect(r.body.user).toContain('Passage:\nShe counted every step');
    expect(r.body.user).toContain('Mara (Character): The keeper.');
    expect(r.body.user).toContain('The Light Keeper');
    expect(r.body.tokens).toBeGreaterThan(50);
    expect(r.body.provider.name).toBe('Local');
    expect(r.body.model).toBe('fake-large');
  });

  it('needs a selection for selection actions', async () => {
    const r = await alice.post('/api/ai/preview', { bookId, prompt: 'rewrite', sceneId: s1, from: 3, to: 3 });
    expect(r.body.code).toBe('no_selection');
  });

  it('streams a reply', async () => {
    const before = seen.length;
    const res = await run(alice, { bookId, prompt: 'shorten', sceneId: s1, from: 0, to: 20 });
    expect(res.headers['content-type']).toContain('text/event-stream');
    const ev = events(res.body);
    expect(ev[0]!.event).toBe('meta');
    expect(ev.filter((e) => e.event === 'text').map((e) => e.data.t).join('')).toBe('Here is the rewritten passage.');
    expect(ev.at(-1)).toMatchObject({ event: 'done', data: { usage: { input: 11, output: 7 } } });
    const sent = seen.slice(before).find((s) => s.path === '/v1/chat/completions')!;
    expect(sent.body.messages[1].content).toContain('Mara climbed the');
    expect(sent.body.max_tokens).toBe(1000);
  });

  it('reports provider errors in the stream', async () => {
    const res = await run(alice, { bookId, prompt: 'continue', sceneId: s1, model: 'broken' });
    const ev = events(res.body);
    expect(ev.at(-1)!.event).toBe('error');
    expect(ev.at(-1)!.data.message).toContain('rejected the API key');
  });

  it('parses JSON actions such as filling a sheet', async () => {
    const mara = (await alice.get(`/api/books/${bookId}/codex`)).body.entities[0].id;
    const prev = await alice.post('/api/ai/preview', { bookId, prompt: 'fill-sheet', entityId: mara });
    expect(prev.body.user).toContain('Mara climbed the stairs');
    expect(prev.body.user).toContain('goal: ');
    const ev = events((await run(alice, { bookId, prompt: 'fill-sheet', entityId: mara })).body);
    expect(ev.at(-1)).toMatchObject({ event: 'done', data: { json: { summary: 'A sailor.', fields: { goal: 'Find the light' } } } });
  });

  it('trims context to fit a small model and says so', async () => {
    await alice.patch(`/api/ai/providers/${compat}`, { contextTokens: 1300, maxOutputTokens: 200 });
    const big = 'Mara walked along the shore. '.repeat(400);
    const r = await alice.post('/api/ai/preview', { bookId, prompt: 'continue', sceneId: s1, sceneText: big });
    expect(r.status).toBe(200);
    expect(r.body.trimmed).toContain('before');
    expect(r.body.tokens).toBeLessThanOrEqual(r.body.limit);
    await alice.patch(`/api/ai/providers/${compat}`, { contextTokens: 8000, maxOutputTokens: 1000 });
  });

  it('only runs on books you can see', async () => {
    expect((await bob.post('/api/ai/preview', { bookId, prompt: 'rewrite', sceneId: s1, from: 0, to: 5 })).status).toBe(404);
    expect((await alice.post('/api/ai/preview', { bookId, prompt: 'rewrite', providerId: '00000000-0000-0000-0000-000000000000', sceneId: s1, from: 0, to: 5 })).status).toBe(400);
  });

  it('saves custom prompt templates per user', async () => {
    const r = await alice.post('/api/ai/prompts', { name: 'Pirate', scope: 'selection', template: 'Say this like a pirate: {{selection}} in {{book_title}}' });
    const prompts = (await alice.get('/api/ai/prompts')).body.prompts;
    expect(prompts.find((p: { id: string }) => p.id === r.body.id).name).toBe('Pirate');
    expect((await bob.get('/api/ai/prompts')).body.prompts.some((p: { id: string }) => p.id === r.body.id)).toBe(false);
    const prev = await alice.post('/api/ai/preview', { bookId, prompt: r.body.id, sceneId: s1, from: 0, to: 4 });
    expect(prev.body.user).toBe('Say this like a pirate: Mara in The Light Keeper');
    expect((await bob.post('/api/ai/preview', { bookId, prompt: r.body.id })).status).toBe(404);
  });
});

describe('knowledge tree', () => {
  let firstJobCalls = 0;

  it('only lets editors build it', async () => {
    await alice.post(`/api/books/${bookId}/members`, { username: 'bob', role: 'viewer' });
    await bob.post('/api/ai/providers', { name: 'Bob local', kind: 'ollama', baseUrl: base, defaultModel: 'llama3:8b' });
    expect((await bob.post(`/api/books/${bookId}/knowledge/crawl`, {})).status).toBe(403);
  });

  it('summarizes scenes, chapters and the book in the background', async () => {
    const before = seen.length;
    const r = await alice.post(`/api/books/${bookId}/knowledge/crawl`, {});
    expect(r.body).toHaveProperty('job');
    expect((await alice.post(`/api/books/${bookId}/knowledge/crawl`, {})).status).toBe(409);
    const job = await waitForJob(alice, r.body.job.id);
    expect(job.status).toBe('done');
    expect(job.result).toEqual({ scenes: 2, chapters: 1, suggestions: 2 });
    firstJobCalls = seen.length - before;
    const k = (await alice.get(`/api/books/${bookId}/knowledge`)).body;
    expect(k.staleScenes).toBe(0);
    expect(k.chapters[0].scenes[0].node.summary).toBe('Summary of Chapter 1 — Scene 1.'.replace('Chapter 1 — Scene 1', k.chapters[0].scenes[0].title));
    expect(k.chapters[0].node.summary).toMatch(/^Rollup:/);
    expect(k.book.summary).toMatch(/^Rollup:/);
    expect(k.pendingSuggestions).toBe(2);
  });

  it('proposes codex changes instead of making them', async () => {
    const s = (await alice.get(`/api/books/${bookId}/ai/suggestions`)).body.suggestions;
    const light = s.find((x: { name: string }) => x.name === 'The Lighthouse');
    expect(light).toMatchObject({ action: 'create', typeKey: 'location' });
    const mara = s.find((x: { name: string }) => x.name === 'Mara');
    expect(mara.action).toBe('update');
    expect(mara.details).toHaveLength(2);
    expect((await alice.get(`/api/books/${bookId}/codex`)).body.entities).toHaveLength(1);
    expect((await bob.patch(`/api/ai/suggestions/${light.id}`, { status: 'dismissed' })).status).toBe(403);
    expect((await alice.patch(`/api/ai/suggestions/${light.id}`, { status: 'dismissed' })).status).toBe(200);
  });

  it('marks changed scenes stale and refreshes only those', async () => {
    await saveScene(alice, s2, 'By morning Mara slept at last, and the lighthouse lamp burned on without her, a small sun over the rocks and the quiet sea.');
    const k = (await alice.get(`/api/books/${bookId}/knowledge`)).body;
    expect(k.staleScenes).toBe(1);
    expect(k.chapters[0].scenes[1].node.stale).toBe(true);
    expect(k.chapters[0].node.stale).toBe(true);
    const before = seen.length;
    const job = await waitForJob(alice, (await alice.post(`/api/books/${bookId}/knowledge/crawl`, {})).body.job.id);
    expect(job.result.scenes).toBe(1);
    expect(seen.length - before).toBe(firstJobCalls - 1);
    expect((await alice.get(`/api/books/${bookId}/knowledge`)).body.staleScenes).toBe(0);
    // A dismissed suggestion stays dismissed.
    const s = (await alice.get(`/api/books/${bookId}/ai/suggestions`)).body.suggestions;
    expect(s.some((x: { name: string }) => x.name === 'The Lighthouse')).toBe(false);
  });

  it('lets editors correct a summary', async () => {
    const k = (await alice.get(`/api/books/${bookId}/knowledge`)).body;
    expect((await bob.patch(`/api/knowledge/${k.book.id}`, { summary: 'nope' })).status).toBe(403);
    expect((await alice.patch(`/api/knowledge/${k.book.id}`, { summary: 'A keeper alone with a storm.' })).status).toBe(200);
    const prev = await alice.post('/api/ai/preview', { bookId, prompt: 'plot-holes' });
    expect(prev.body.user).toContain('A keeper alone with a storm.');
    expect(prev.body.warnings).toEqual([]);
  });

  it('builds context packs', async () => {
    const r = await alice.post(`/api/books/${bookId}/ai/pack`, { pack: { summary: true, chapters: [ch1], entities: [] } });
    expect(r.body.markdown).toContain('A keeper alone with a storm.');
    expect(r.body.markdown).toContain('Chapter 1');
    const prev = await alice.post('/api/ai/preview', { bookId, prompt: 'ask', instruction: 'Who is Mara?', pack: { summary: false, chapters: [] } });
    expect(prev.body.user).not.toContain('A keeper alone');
    expect(prev.body.user).toContain('Who is Mara?');
  });

  it('can run on Ollama too', async () => {
    const bobBook = (await bob.post('/api/books', { title: 'Bob book' })).body.book.id;
    const bs = (await bob.get(`/api/books/${bobBook}`)).body.chapters[0].scenes[0].id;
    await saveScene(bob, bs, 'Captain Rell sailed past the lighthouse at dawn with a hold full of salt and a crew that did not trust him at all.');
    const job = await waitForJob(bob, (await bob.post(`/api/books/${bobBook}/knowledge/crawl`, {})).body.job.id);
    expect(job.status).toBe('done');
    const call = seen.filter((s) => s.path === '/api/chat' && s.body.format === 'json').at(-1)!;
    expect(call).toBeTruthy();
    // The scene itself is sent, and the reply is kept small so the model has room to read.
    const msgs = call.body.messages as { role: string; content: string }[];
    expect(msgs.at(-1)!.content).toContain('Captain Rell sailed past the lighthouse');
    const opts = call.body.options as { num_ctx: number; num_predict: number };
    expect(opts.num_predict).toBeLessThanOrEqual(1500);
    expect(opts.num_ctx).toBeGreaterThan(opts.num_predict * 4);
  });

  it('is kept in backups', async () => {
    const res = await t.app.inject({ method: 'GET', url: `/api/books/${bookId}/backup`, headers: { cookie: alice.cookie } });
    const files = unzipSync(new Uint8Array(res.rawPayload));
    const kn = JSON.parse(strFromU8(files['planning/knowledge.json']!));
    expect(kn).toHaveLength(4);
    const imp = await t.app.inject({
      method: 'POST',
      url: '/api/books/import',
      payload: res.rawPayload,
      headers: { 'content-type': 'application/zip', 'x-requested-with': 'StoryWriter', cookie: alice.cookie, 'x-csrf-token': alice.csrf },
    });
    const k = (await alice.get(`/api/books/${imp.json().book.id}/knowledge`)).body;
    expect(k.book.summary).toBe('A keeper alone with a storm.');
    expect(k.staleScenes).toBe(0);
    expect(k.chapters[0].node.stale).toBe(false);
  });
});
