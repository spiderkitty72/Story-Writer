import { afterAll, beforeAll, expect, it } from 'vitest';
import { Client, makeApp } from './helpers.js';

let t: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => {
  t = await makeApp({ LOGIN_RATE_LIMIT_PER_MINUTE: '3' });
});
afterAll(async () => t.close());

it('rate-limits sign-in attempts per IP', async () => {
  const c = new Client(t.app);
  const statuses: number[] = [];
  for (let i = 0; i < 5; i++) statuses.push((await c.post('/api/auth/login', { login: `nobody${i}`, password: 'x' })).status);
  expect(statuses.slice(0, 3)).toEqual([401, 401, 401]);
  expect(statuses[4]).toBe(429);
});

it('serves 404 JSON for unknown API routes', async () => {
  const res = await new Client(t.app).get('/api/nope');
  expect(res.status).toBe(404);
  expect(res.body.code).toBe('not_found');
});
