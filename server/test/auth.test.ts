import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { users } from '../src/db/schema.js';
import { currentStep, totpAt } from '../src/lib/totp.js';
import { ADMIN, Client, makeApp, SETUP_TOKEN, setupAdmin } from './helpers.js';

let t: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(async () => t.close());

describe('first-run setup', () => {
  it('reports setup needed, rejects a wrong token, then creates the admin once', async () => {
    const c = new Client(t.app);
    expect((await c.get('/api/setup/status')).body).toEqual({ needsSetup: true });
    expect((await c.post('/api/setup', { token: 'nope', ...ADMIN })).status).toBe(403);
    expect((await c.post('/api/setup', { token: SETUP_TOKEN, ...ADMIN, password: 'short' })).status).toBe(400);
    const ok = await c.post('/api/setup', { token: SETUP_TOKEN, ...ADMIN });
    expect(ok.status).toBe(200);
    expect(ok.body.user.role).toBe('admin');
    expect((await c.get('/api/auth/me')).body.user.username).toBe('admin');
    expect((await c.get('/api/setup/status')).body).toEqual({ needsSetup: false });
    const again = await new Client(t.app).post('/api/setup', { token: SETUP_TOKEN, ...ADMIN, username: 'evil' });
    expect(again.status).toBe(403);
  });
});

describe('security basics', () => {
  it('rejects writes without the client header', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { login: 'admin', password: 'x' } });
    expect(res.statusCode).toBe(403);
  });

  it('rejects signed-in writes without the CSRF token', async () => {
    const c = new Client(t.app);
    await c.post('/api/auth/login', { login: 'admin', password: ADMIN.password });
    const res = await c.req('PATCH', '/api/auth/preferences', { theme: 'dark' }, { 'x-csrf-token': 'wrong' });
    expect(res.status).toBe(403);
    expect((await c.patch('/api/auth/preferences', { theme: 'dark' })).status).toBe(200);
  });

  it('rejects a foreign Origin', async () => {
    const c = new Client(t.app);
    const res = await c.req('POST', '/api/auth/login', { login: 'admin', password: ADMIN.password }, { origin: 'https://evil.example', host: 'localhost' });
    expect(res.status).toBe(403);
  });

  it('sets security headers and an HttpOnly session cookie', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { login: 'admin', password: ADMIN.password },
      headers: { 'x-requested-with': 'StoryWriter' },
    });
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    const cookie = res.cookies.find((c) => c.name.endsWith('sw_session'))!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe('Lax');
  });

  it('requires sign-in for protected routes', async () => {
    expect((await new Client(t.app).get('/api/auth/sessions')).status).toBe(401);
    expect((await new Client(t.app).get('/api/admin/users')).status).toBe(401);
  });
});

describe('admin-created accounts', () => {
  let admin: Client;
  let userId: string;
  let temp: string;
  beforeAll(async () => {
    admin = new Client(t.app);
    await admin.post('/api/auth/login', { login: 'admin', password: ADMIN.password });
  });

  it('admin creates a user with a temporary password', async () => {
    const res = await admin.post('/api/admin/users', { username: 'writer', displayName: 'Writer', email: 'w@example.com' });
    expect(res.status).toBe(200);
    userId = res.body.user.id;
    temp = res.body.temporaryPassword;
    expect(temp).toMatch(/^[\w]{5}-[\w]{5}-[\w]{5}-[\w]{5}$/);
    const dup = await admin.post('/api/admin/users', { username: 'WRITER', displayName: 'x' });
    expect(dup.status).toBe(409);
  });

  it('new user must change password before doing anything else', async () => {
    const u = new Client(t.app);
    const login = await u.post('/api/auth/login', { login: 'w@example.com', password: temp });
    expect(login.status).toBe(200);
    expect(login.body.pending).toBe('password');
    expect((await u.get('/api/auth/sessions')).status).toBe(403);
    expect((await u.post('/api/auth/password', { currentPassword: temp, newPassword: 'password1234' })).status).toBe(400);
    expect((await u.post('/api/auth/password', { currentPassword: temp, newPassword: 'a much better passphrase' })).status).toBe(200);
    expect((await u.get('/api/auth/me')).body.pending).toBeNull();
    expect((await u.get('/api/auth/sessions')).status).toBe(200);
  });

  it('regular users cannot reach admin routes', async () => {
    const u = new Client(t.app);
    await u.post('/api/auth/login', { login: 'writer', password: 'a much better passphrase' });
    expect((await u.get('/api/admin/users')).status).toBe(403);
    expect((await u.post('/api/admin/users', { username: 'x2', displayName: 'x' })).status).toBe(403);
  });

  it('disabling a user ends their sessions and blocks sign-in', async () => {
    const u = new Client(t.app);
    await u.post('/api/auth/login', { login: 'writer', password: 'a much better passphrase' });
    expect((await admin.patch(`/api/admin/users/${userId}`, { disabled: true })).status).toBe(200);
    expect((await u.get('/api/auth/me')).status).toBe(401);
    expect((await new Client(t.app).post('/api/auth/login', { login: 'writer', password: 'a much better passphrase' })).status).toBe(403);
    await admin.patch(`/api/admin/users/${userId}`, { disabled: false });
  });

  it('protects the last admin', async () => {
    const me = (await admin.get('/api/auth/me')).body.user.id;
    expect((await admin.patch(`/api/admin/users/${me}`, { role: 'user' })).status).toBe(400);
    expect((await admin.del(`/api/admin/users/${me}`)).status).toBe(400);
  });

  it('records an audit trail', async () => {
    const res = await admin.get('/api/admin/audit?limit=200');
    const actions = res.body.entries.map((e: { action: string }) => e.action);
    expect(actions).toContain('setup.admin_created');
    expect(actions).toContain('admin.user_created');
    expect(actions).toContain('admin.user_disabled');
  });
});

describe('lockout', () => {
  it('locks an account after 5 bad passwords', async () => {
    await t.db.insert(users).values({ username: 'victim', displayName: 'V', passwordHash: 'x' }).onConflictDoNothing();
    const c = new Client(t.app);
    for (let i = 0; i < 5; i++) expect((await c.post('/api/auth/login', { login: 'victim', password: `wrong-${i}` })).status).toBe(401);
    expect((await c.post('/api/auth/login', { login: 'victim', password: 'whatever' })).status).toBe(429);
  });
});

describe('two-factor', () => {
  let codesOf: string[] = [];
  it('enrols, requires the code at login, blocks replay, and accepts a recovery code once', async () => {
    const c = new Client(t.app);
    await c.post('/api/auth/login', { login: 'admin', password: ADMIN.password });
    const setup = await c.post('/api/auth/2fa/setup', { password: ADMIN.password });
    expect(setup.status).toBe(200);
    expect(setup.body.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    const secret: string = setup.body.secret;

    const enable = await c.post('/api/auth/2fa/enable', { code: totpAt(secret, currentStep()) });
    expect(enable.status).toBe(200);
    const codes: string[] = enable.body.recoveryCodes;
    expect(codes).toHaveLength(10);
    codesOf = codes;

    const stored = (await t.db.select().from(users).where(eq(users.username, 'admin')))[0]!;
    expect(stored.totpSecretEnc).not.toContain(secret);

    const n = new Client(t.app);
    const noCode = await n.post('/api/auth/login', { login: 'admin', password: ADMIN.password });
    expect(noCode.status).toBe(401);
    expect(noCode.body.code).toBe('totp_required');
    // The code used to enable is already spent (replay protection).
    expect((await n.post('/api/auth/login', { login: 'admin', password: ADMIN.password, code: totpAt(secret, currentStep()) })).status).toBe(401);
    expect((await n.post('/api/auth/login', { login: 'admin', password: ADMIN.password, code: totpAt(secret, currentStep() + 1) })).status).toBe(200);

    const r = new Client(t.app);
    expect((await r.post('/api/auth/login', { login: 'admin', password: ADMIN.password, code: codes[0] })).status).toBe(200);
    expect((await new Client(t.app).post('/api/auth/login', { login: 'admin', password: ADMIN.password, code: codes[0] })).status).toBe(401);
    await t.db.update(users).set({ failedLogins: 0, lockedUntil: null }).where(eq(users.username, 'admin'));
  });

  it('require2fa forces users without 2FA to enrol', async () => {
    const admin = new Client(t.app);
    const login = await admin.post('/api/auth/login', { login: 'admin', password: ADMIN.password, code: codesOf[1] });
    expect(login.status).toBe(200);
    expect((await admin.patch('/api/admin/settings', { require2fa: true })).status).toBe(200);
    await t.db.update(users).set({ mustChangePassword: false }).where(eq(users.username, 'writer'));
    const u = new Client(t.app);
    const res = await u.post('/api/auth/login', { login: 'writer', password: 'a much better passphrase' });
    expect(res.body.pending).toBe('2fa');
    expect((await u.get('/api/auth/sessions')).status).toBe(403);
    expect((await u.post('/api/auth/2fa/setup', { password: 'a much better passphrase' })).status).toBe(200);
    expect((await admin.patch('/api/admin/settings', { require2fa: false })).status).toBe(200);
    expect((await u.get('/api/auth/me')).body.pending).toBeNull();
  });
});

describe('sessions', () => {
  it('lists sessions, revokes one, and logout-all signs out everywhere', async () => {
    await t.db.update(users).set({ mustChangePassword: false }).where(eq(users.username, 'writer'));
    const a = new Client(t.app);
    const b = new Client(t.app);
    await a.post('/api/auth/login', { login: 'writer', password: 'a much better passphrase' });
    await b.post('/api/auth/login', { login: 'writer', password: 'a much better passphrase' });
    const list = await a.get('/api/auth/sessions');
    const other = list.body.sessions.find((s: { current: boolean }) => !s.current);
    expect((await a.del(`/api/auth/sessions/${other.id}`)).status).toBe(200);
    expect((await b.get('/api/auth/me')).status).toBe(401);
    await a.post('/api/auth/logout-all');
    expect((await a.get('/api/auth/me')).status).toBe(401);
  });
});
