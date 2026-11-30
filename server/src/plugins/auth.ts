import { and, eq, lt, or } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { sessions, users, type Session, type User } from '../db/schema.js';
import { randomToken, safeEqual, sha256 } from '../lib/crypto.js';
import { forbidden, unauthorized } from '../lib/http.js';
import { getSettings } from '../lib/settings.js';

export type Pending = 'password' | '2fa' | null;

export type AuthContext = {
  session: Session;
  user: User;
  /** Something the user must do before using the app normally. */
  pending: Pending;
};

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const TOUCH_INTERVAL_MS = 5 * 60_000;
export const CSRF_HEADER = 'x-csrf-token';
export const CLIENT_HEADER = 'x-requested-with';
export const CLIENT_HEADER_VALUE = 'StoryWriter';

export function cookieName(config: Config) {
  // The __Host- prefix makes browsers refuse the cookie unless it is Secure, host-only and path=/.
  return config.cookieSecure ? '__Host-sw_session' : 'sw_session';
}

export async function computePending(db: Db, user: User): Promise<Pending> {
  if (user.mustChangePassword) return 'password';
  if (!user.totpEnabled && (await getSettings(db)).require2fa) return '2fa';
  return null;
}

export async function createSession(
  db: Db,
  config: Config,
  req: FastifyRequest,
  reply: FastifyReply,
  user: User,
): Promise<Session> {
  const token = randomToken(32);
  const now = Date.now();
  const [session] = await db
    .insert(sessions)
    .values({
      id: sha256(token),
      userId: user.id,
      csrfToken: randomToken(24),
      expiresAt: new Date(now + Math.min(config.sessionIdleMs, config.sessionMaxMs)),
      ip: req.ip,
      userAgent: (req.headers['user-agent'] ?? '').slice(0, 300),
    })
    .returning();
  reply.setCookie(cookieName(config), token, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'lax',
    path: '/',
    maxAge: Math.floor(config.sessionMaxMs / 1000),
  });
  return session!;
}

export function clearSessionCookie(config: Config, reply: FastifyReply) {
  reply.clearCookie(cookieName(config), { path: '/', httpOnly: true, secure: config.cookieSecure, sameSite: 'lax' });
}

export async function registerAuth(app: FastifyInstance, db: Db, config: Config) {
  app.decorateRequest('auth', null);

  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;

    // CSRF layer 1: every state-changing API call must carry a custom header. Browsers can't add it
    // cross-site without a CORS preflight, which this server never approves.
    if (!SAFE_METHODS.has(req.method)) {
      if (req.headers[CLIENT_HEADER] !== CLIENT_HEADER_VALUE) {
        return reply.code(403).send({ error: 'Missing client header.', code: 'csrf' });
      }
      const origin = req.headers.origin;
      if (origin && !originAllowed(origin, req, config)) {
        return reply.code(403).send({ error: 'Cross-origin request blocked.', code: 'csrf' });
      }
    }

    const token = req.cookies[cookieName(config)];
    if (!token) return;
    const id = sha256(token);
    const rows = await db
      .select({ session: sessions, user: users })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(sessions.id, id));
    const row = rows[0];
    const now = Date.now();
    if (
      !row ||
      row.session.expiresAt.getTime() <= now ||
      row.session.createdAt.getTime() + config.sessionMaxMs <= now ||
      row.user.disabled
    ) {
      if (row) await db.delete(sessions).where(eq(sessions.id, id));
      clearSessionCookie(config, reply);
      return;
    }

    // CSRF layer 2: signed-in writes must echo the per-session token.
    if (!SAFE_METHODS.has(req.method)) {
      const sent = req.headers[CSRF_HEADER];
      if (typeof sent !== 'string' || !safeEqual(sent, row.session.csrfToken)) {
        return reply.code(403).send({ error: 'Invalid or missing CSRF token. Reload the page.', code: 'csrf' });
      }
    }

    if (now - row.session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
      const expiresAt = new Date(Math.min(now + config.sessionIdleMs, row.session.createdAt.getTime() + config.sessionMaxMs));
      await db.update(sessions).set({ lastSeenAt: new Date(now), expiresAt, ip: req.ip }).where(eq(sessions.id, id));
      row.session.lastSeenAt = new Date(now);
      row.session.expiresAt = expiresAt;
    }

    req.auth = { session: row.session, user: row.user, pending: await computePending(db, row.user) };
  });

  // Housekeeping: drop expired sessions hourly.
  const timer = setInterval(() => {
    const now = new Date();
    db.delete(sessions)
      .where(or(lt(sessions.expiresAt, now), and(lt(sessions.createdAt, new Date(now.getTime() - config.sessionMaxMs)))))
      .catch((err) => app.log.warn({ err }, 'session cleanup failed'));
  }, 3_600_000);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
}

function originAllowed(origin: string, req: FastifyRequest, config: Config): boolean {
  if (config.publicOrigin) return origin === config.publicOrigin;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function checkAuth(req: FastifyRequest, allowPending: boolean): AuthContext {
  if (!req.auth) throw unauthorized();
  if (!allowPending && req.auth.pending === 'password')
    throw forbidden('You need to choose a new password first.', 'password_change_required');
  if (!allowPending && req.auth.pending === '2fa')
    throw forbidden('Two-factor authentication must be set up first.', 'twofa_required');
  return req.auth;
}

/** Signed in, with nothing pending (or `allowPending` for the routes that resolve it). */
export function requireAuth(opts: { allowPending?: boolean } = {}): preHandlerAsyncHookHandler {
  return async (req) => {
    checkAuth(req, opts.allowPending ?? false);
  };
}

export const requireAdmin: preHandlerAsyncHookHandler = async (req) => {
  if (checkAuth(req, false).user.role !== 'admin') throw forbidden();
};

export function authed(req: FastifyRequest): AuthContext {
  if (!req.auth) throw unauthorized();
  return req.auth;
}
