import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { recoveryCodes, sessions, users, type User } from '../db/schema.js';
import { audit } from '../lib/audit.js';
import { sha256 } from '../lib/crypto.js';
import { badRequest, forbidden, HttpError, notFound, unauthorized } from '../lib/http.js';
import { checkPasswordPolicy, fakeVerify, hashPassword, verifyPassword } from '../lib/password.js';
import { getSettings } from '../lib/settings.js';
import {
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  totpUri,
  verifyTotp,
} from '../lib/totp.js';
import { displayNameSchema, passwordInput, publicUser } from '../lib/users.js';
import { authed, clearSessionCookie, computePending, createSession, requireAuth } from '../plugins/auth.js';

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

const loginBody = z.object({
  login: z.string().trim().min(1, 'Enter your username or email.').max(254),
  password: passwordInput,
  code: z.string().trim().max(32).optional(),
});

export async function authRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, config } = ctx;
  const loginLimit = { rateLimit: { max: config.LOGIN_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } };

  app.post('/api/auth/login', { config: loginLimit }, async (req, reply) => {
    const input = loginBody.parse(req.body);
    const login = input.login.toLowerCase();
    const [user] = await db
      .select()
      .from(users)
      .where(sql`lower(${users.username}) = ${login} or lower(${users.email}) = ${login}`)
      .limit(1);

    const fail = async (u: User | undefined, reason: string) => {
      if (u) {
        const failed = u.failedLogins + 1;
        const lock = failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60_000 * 2 ** Math.min(failed - MAX_FAILED, 6)) : null;
        await db.update(users).set({ failedLogins: failed, lockedUntil: lock }).where(eq(users.id, u.id));
        if (lock) await audit(db, { action: 'auth.locked', targetUserId: u.id, ip: req.ip, detail: { until: lock.toISOString() } });
      }
      await audit(db, { action: 'auth.login_failed', targetUserId: u?.id, ip: req.ip, detail: { reason, login: input.login.slice(0, 64) } });
      throw unauthorized('That username or password is not right.', 'bad_credentials');
    };

    if (!user) {
      await fakeVerify(input.password);
      return fail(undefined, 'unknown_user');
    }
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      await fakeVerify(input.password);
      throw new HttpError(429, 'Too many failed sign-in attempts. Try again later.', 'locked');
    }
    if (!(await verifyPassword(user.passwordHash, input.password))) return fail(user, 'bad_password');
    if (user.disabled) {
      await audit(db, { action: 'auth.login_failed', targetUserId: user.id, ip: req.ip, detail: { reason: 'disabled' } });
      throw forbidden('This account is disabled. Ask your admin.', 'disabled');
    }

    if (user.totpEnabled) {
      if (!input.code) throw unauthorized('Enter the code from your authenticator app.', 'totp_required');
      const ok = await checkSecondFactor(ctx, user, input.code, req);
      if (!ok) return fail(user, 'bad_totp');
    }

    const [fresh] = await db
      .update(users)
      .set({ failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() })
      .where(eq(users.id, user.id))
      .returning();
    const session = await createSession(db, config, req, reply, fresh!);
    await audit(db, { action: 'auth.login', actorId: user.id, ip: req.ip });
    return { user: publicUser(fresh!), csrfToken: session.csrfToken, pending: await computePending(db, fresh!) };
  });

  app.get('/api/auth/me', async (req) => {
    if (!req.auth) throw unauthorized();
    const settings = await getSettings(db);
    return {
      user: publicUser(req.auth.user),
      csrfToken: req.auth.session.csrfToken,
      pending: req.auth.pending,
      require2fa: settings.require2fa,
    };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    if (req.auth) {
      await db.delete(sessions).where(eq(sessions.id, req.auth.session.id));
      await audit(db, { action: 'auth.logout', actorId: req.auth.user.id, ip: req.ip });
    }
    clearSessionCookie(config, reply);
    return { ok: true };
  });

  app.post('/api/auth/logout-all', { preHandler: requireAuth({ allowPending: true }) }, async (req, reply) => {
    const { user } = authed(req);
    await db.delete(sessions).where(eq(sessions.userId, user.id));
    await audit(db, { action: 'auth.logout_all', actorId: user.id, ip: req.ip });
    clearSessionCookie(config, reply);
    return { ok: true };
  });

  app.post('/api/auth/password', { preHandler: requireAuth({ allowPending: true }), config: loginLimit }, async (req) => {
    const { user, session } = authed(req);
    const input = z.object({ currentPassword: passwordInput, newPassword: passwordInput }).parse(req.body);
    if (!(await verifyPassword(user.passwordHash, input.currentPassword)))
      throw badRequest('Your current password is not right.', 'bad_password');
    if (input.currentPassword === input.newPassword) throw badRequest('Choose a password different from the current one.', 'same_password');
    const policy = checkPasswordPolicy(input.newPassword, user.username);
    if (policy) throw badRequest(policy, 'weak_password');
    await db
      .update(users)
      .set({ passwordHash: await hashPassword(input.newPassword), mustChangePassword: false, updatedAt: new Date() })
      .where(eq(users.id, user.id));
    // Sign out every other device.
    await db.delete(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.id, session.id)));
    await audit(db, { action: 'auth.password_changed', actorId: user.id, ip: req.ip });
    return { ok: true };
  });

  app.patch('/api/auth/preferences', { preHandler: requireAuth({ allowPending: true }) }, async (req) => {
    const { user } = authed(req);
    const input = z
      .object({ theme: z.enum(['system', 'light', 'dark']).optional(), displayName: displayNameSchema.optional() })
      .parse(req.body);
    const [u] = await db
      .update(users)
      .set({ ...input, updatedAt: new Date() })
      .where(eq(users.id, user.id))
      .returning();
    return { user: publicUser(u!) };
  });

  // ---- Sessions ----
  app.get('/api/auth/sessions', { preHandler: requireAuth() }, async (req) => {
    const { user, session } = authed(req);
    const rows = await db.select().from(sessions).where(eq(sessions.userId, user.id)).orderBy(desc(sessions.lastSeenAt));
    return {
      sessions: rows.map((s) => ({
        id: s.id.slice(0, 16),
        current: s.id === session.id,
        createdAt: s.createdAt.toISOString(),
        lastSeenAt: s.lastSeenAt.toISOString(),
        ip: s.ip,
        userAgent: s.userAgent,
      })),
    };
  });

  app.delete('/api/auth/sessions/:id', { preHandler: requireAuth() }, async (req) => {
    const { user } = authed(req);
    const { id } = z.object({ id: z.string().regex(/^[a-f0-9]{16}$/) }).parse(req.params);
    const res = await db
      .delete(sessions)
      .where(and(eq(sessions.userId, user.id), sql`left(${sessions.id}, 16) = ${id}`))
      .returning({ id: sessions.id });
    if (res.length === 0) throw notFound('Session not found.');
    await audit(db, { action: 'session.revoked', actorId: user.id, ip: req.ip });
    return { ok: true };
  });

  // ---- Two-factor ----
  app.post('/api/auth/2fa/setup', { preHandler: requireAuth({ allowPending: true }), config: loginLimit }, async (req) => {
    const { user, pending } = authed(req);
    if (pending === 'password') throw forbidden('Choose a new password first.', 'password_change_required');
    const { password } = z.object({ password: passwordInput }).parse(req.body);
    if (!(await verifyPassword(user.passwordHash, password))) throw badRequest('Your password is not right.', 'bad_password');
    if (user.totpEnabled) throw badRequest('Two-factor authentication is already on.', 'already_enabled');
    const secret = generateTotpSecret();
    await db.update(users).set({ totpSecretEnc: ctx.secrets.encrypt(secret), updatedAt: new Date() }).where(eq(users.id, user.id));
    const uri = totpUri(secret, user.username);
    return { secret, uri, qrDataUrl: await QRCode.toDataURL(uri, { margin: 1, width: 240 }) };
  });

  app.post('/api/auth/2fa/enable', { preHandler: requireAuth({ allowPending: true }), config: loginLimit }, async (req) => {
    const { user, pending } = authed(req);
    if (pending === 'password') throw forbidden('Choose a new password first.', 'password_change_required');
    const { code } = z.object({ code: z.string().trim().max(16) }).parse(req.body);
    if (user.totpEnabled) throw badRequest('Two-factor authentication is already on.', 'already_enabled');
    if (!user.totpSecretEnc) throw badRequest('Start two-factor setup first.', 'not_started');
    const step = verifyTotp(ctx.secrets.decrypt(user.totpSecretEnc), code);
    if (step === null) throw badRequest('That code is not right. Check your device clock and try again.', 'bad_code');
    const codes = generateRecoveryCodes();
    await db.transaction(async (tx) => {
      await tx.update(users).set({ totpEnabled: true, totpLastStep: step, updatedAt: new Date() }).where(eq(users.id, user.id));
      await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, user.id));
      await tx.insert(recoveryCodes).values(codes.map((c) => ({ userId: user.id, codeHash: sha256(normalizeRecoveryCode(c)) })));
    });
    await audit(db, { action: 'auth.2fa_enabled', actorId: user.id, ip: req.ip });
    return { recoveryCodes: codes };
  });

  app.post('/api/auth/2fa/disable', { preHandler: requireAuth(), config: loginLimit }, async (req) => {
    const { user } = authed(req);
    const input = z.object({ password: passwordInput, code: z.string().trim().max(32) }).parse(req.body);
    if ((await getSettings(db)).require2fa)
      throw forbidden('Your admin requires two-factor authentication, so it cannot be turned off.', 'twofa_required');
    if (!user.totpEnabled) throw badRequest('Two-factor authentication is not on.', 'not_enabled');
    if (!(await verifyPassword(user.passwordHash, input.password))) throw badRequest('Your password is not right.', 'bad_password');
    if (!(await checkSecondFactor(ctx, user, input.code, req))) throw badRequest('That code is not right.', 'bad_code');
    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ totpEnabled: false, totpSecretEnc: null, totpLastStep: null, updatedAt: new Date() })
        .where(eq(users.id, user.id));
      await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, user.id));
    });
    await audit(db, { action: 'auth.2fa_disabled', actorId: user.id, ip: req.ip });
    return { ok: true };
  });

  app.post('/api/auth/2fa/recovery-codes', { preHandler: requireAuth(), config: loginLimit }, async (req) => {
    const { user } = authed(req);
    const { password } = z.object({ password: passwordInput }).parse(req.body);
    if (!user.totpEnabled) throw badRequest('Two-factor authentication is not on.', 'not_enabled');
    if (!(await verifyPassword(user.passwordHash, password))) throw badRequest('Your password is not right.', 'bad_password');
    const codes = generateRecoveryCodes();
    await db.transaction(async (tx) => {
      await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, user.id));
      await tx.insert(recoveryCodes).values(codes.map((c) => ({ userId: user.id, codeHash: sha256(normalizeRecoveryCode(c)) })));
    });
    await audit(db, { action: 'auth.recovery_codes_regenerated', actorId: user.id, ip: req.ip });
    return { recoveryCodes: codes };
  });

  app.get('/api/auth/2fa/status', { preHandler: requireAuth({ allowPending: true }) }, async (req) => {
    const { user } = authed(req);
    const rows = await db
      .select({ id: recoveryCodes.id })
      .from(recoveryCodes)
      .where(and(eq(recoveryCodes.userId, user.id), isNull(recoveryCodes.usedAt)));
    return { enabled: user.totpEnabled, recoveryCodesLeft: rows.length };
  });
}

/** Accepts a current TOTP code (not replayed) or an unused recovery code. */
async function checkSecondFactor(ctx: AppContext, user: User, code: string, req: FastifyRequest): Promise<boolean> {
  const { db } = ctx;
  if (!user.totpSecretEnc) return false;
  const digits = code.replace(/\s+/g, '');
  if (/^\d{6}$/.test(digits)) {
    const step = verifyTotp(ctx.secrets.decrypt(user.totpSecretEnc), digits);
    if (step === null || (user.totpLastStep !== null && step <= user.totpLastStep)) return false;
    // Conditional update so two concurrent requests can't both use the same code.
    const res = await db
      .update(users)
      .set({ totpLastStep: step })
      .where(and(eq(users.id, user.id), sql`coalesce(${users.totpLastStep}, -1) < ${step}`))
      .returning({ id: users.id });
    return res.length === 1;
  }
  const normalized = normalizeRecoveryCode(code);
  if (normalized.length !== 10) return false;
  const res = await db
    .update(recoveryCodes)
    .set({ usedAt: new Date() })
    .where(
      and(eq(recoveryCodes.userId, user.id), eq(recoveryCodes.codeHash, sha256(normalized)), isNull(recoveryCodes.usedAt)),
    )
    .returning({ id: recoveryCodes.id });
  if (res.length === 1) {
    await audit(db, { action: 'auth.recovery_code_used', actorId: user.id, ip: req.ip });
    return true;
  }
  return false;
}

