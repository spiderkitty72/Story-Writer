import { and, count, desc, eq, lt, ne } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { auditLog, recoveryCodes, sessions, users } from '../db/schema.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { checkPasswordPolicy, generateTempPassword, hashPassword } from '../lib/password.js';
import { getSettings, updateSettings } from '../lib/settings.js';
import { clearHostCache } from '../lib/ai/service.js';
import { adminUserView, displayNameSchema, emailSchema, isUniqueViolation, usernameSchema } from '../lib/users.js';
import { authed, requireAdmin } from '../plugins/auth.js';

const idParam = z.object({ id: z.string().uuid() });

export async function adminRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, config } = ctx;
  const opts = { preHandler: requireAdmin };

  const getUser = async (id: string) => {
    const [u] = await db.select().from(users).where(eq(users.id, id));
    if (!u) throw notFound('User not found.');
    return u;
  };

  const otherActiveAdmins = async (excludeId: string) => {
    const [row] = await db
      .select({ n: count() })
      .from(users)
      .where(and(eq(users.role, 'admin'), eq(users.disabled, false), ne(users.id, excludeId)));
    return row?.n ?? 0;
  };

  app.get('/api/admin/users', opts, async () => {
    const rows = await db.select().from(users).orderBy(users.createdAt);
    return { users: rows.map(adminUserView) };
  });

  app.post('/api/admin/users', opts, async (req) => {
    const admin = authed(req).user;
    const input = z
      .object({
        username: usernameSchema,
        email: emailSchema,
        displayName: displayNameSchema,
        role: z.enum(['admin', 'user']).default('user'),
        /** Leave empty to generate a temporary password. */
        password: z.string().max(256).optional(),
      })
      .parse(req.body);
    const generated = !input.password;
    const password = input.password || generateTempPassword();
    if (!generated) {
      const policy = checkPasswordPolicy(password, input.username);
      if (policy) throw badRequest(policy, 'weak_password');
    }
    try {
      const [u] = await db
        .insert(users)
        .values({
          username: input.username,
          email: input.email ?? null,
          displayName: input.displayName,
          role: input.role,
          passwordHash: await hashPassword(password),
          mustChangePassword: true,
        })
        .returning();
      await audit(db, { action: 'admin.user_created', actorId: admin.id, targetUserId: u!.id, ip: req.ip, detail: { role: input.role } });
      return { user: adminUserView(u!), temporaryPassword: password };
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('That username or email is already taken.', 'taken');
      throw err;
    }
  });

  app.patch('/api/admin/users/:id', opts, async (req) => {
    const admin = authed(req).user;
    const { id } = idParam.parse(req.params);
    const input = z
      .object({
        email: emailSchema.nullable(),
        displayName: displayNameSchema,
        role: z.enum(['admin', 'user']),
        disabled: z.boolean(),
        unlock: z.literal(true),
      })
      .partial()
      .parse(req.body);
    const target = await getUser(id);
    const demoting = input.role === 'user' && target.role === 'admin';
    const disabling = input.disabled === true && !target.disabled;
    if (target.id === admin.id && (demoting || disabling)) throw badRequest('You cannot demote or disable your own account.', 'self');
    if ((demoting || disabling) && target.role === 'admin' && (await otherActiveAdmins(target.id)) === 0)
      throw badRequest('There must always be at least one active admin.', 'last_admin');

    const { unlock, ...fields } = input;
    try {
      const [u] = await db
        .update(users)
        .set({
          ...fields,
          ...(fields.email !== undefined ? { email: fields.email ?? null } : {}),
          ...(unlock ? { failedLogins: 0, lockedUntil: null } : {}),
          updatedAt: new Date(),
        })
        .where(eq(users.id, id))
        .returning();
      if (disabling) await db.delete(sessions).where(eq(sessions.userId, id));
      await audit(db, {
        action: disabling ? 'admin.user_disabled' : input.disabled === false && target.disabled ? 'admin.user_enabled' : 'admin.user_updated',
        actorId: admin.id,
        targetUserId: id,
        ip: req.ip,
        detail: { fields: Object.keys(input) },
      });
      return { user: adminUserView(u!) };
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('That email is already taken.', 'taken');
      throw err;
    }
  });

  app.post('/api/admin/users/:id/reset-password', opts, async (req) => {
    const admin = authed(req).user;
    const { id } = idParam.parse(req.params);
    await getUser(id);
    const password = generateTempPassword();
    await db
      .update(users)
      .set({ passwordHash: await hashPassword(password), mustChangePassword: true, failedLogins: 0, lockedUntil: null, updatedAt: new Date() })
      .where(eq(users.id, id));
    await db.delete(sessions).where(eq(sessions.userId, id));
    await audit(db, { action: 'admin.password_reset', actorId: admin.id, targetUserId: id, ip: req.ip });
    return { temporaryPassword: password };
  });

  app.post('/api/admin/users/:id/reset-2fa', opts, async (req) => {
    const admin = authed(req).user;
    const { id } = idParam.parse(req.params);
    await getUser(id);
    await db
      .update(users)
      .set({ totpEnabled: false, totpSecretEnc: null, totpLastStep: null, updatedAt: new Date() })
      .where(eq(users.id, id));
    await db.delete(recoveryCodes).where(eq(recoveryCodes.userId, id));
    await db.delete(sessions).where(eq(sessions.userId, id));
    await audit(db, { action: 'admin.2fa_reset', actorId: admin.id, targetUserId: id, ip: req.ip });
    return { ok: true };
  });

  app.post('/api/admin/users/:id/revoke-sessions', opts, async (req) => {
    const admin = authed(req).user;
    const { id } = idParam.parse(req.params);
    await getUser(id);
    await db.delete(sessions).where(eq(sessions.userId, id));
    await audit(db, { action: 'admin.sessions_revoked', actorId: admin.id, targetUserId: id, ip: req.ip });
    return { ok: true };
  });

  app.delete('/api/admin/users/:id', opts, async (req) => {
    const admin = authed(req).user;
    const { id } = idParam.parse(req.params);
    const target = await getUser(id);
    if (target.id === admin.id) throw badRequest('You cannot delete your own account.', 'self');
    if (target.role === 'admin' && !target.disabled && (await otherActiveAdmins(target.id)) === 0)
      throw badRequest('There must always be at least one active admin.', 'last_admin');
    await db.delete(users).where(eq(users.id, id));
    await audit(db, { action: 'admin.user_deleted', actorId: admin.id, ip: req.ip, detail: { username: target.username } });
    return { ok: true };
  });

  app.get('/api/admin/settings', opts, async () => ({ settings: await getSettings(db), envAiHosts: config.aiAllowedHosts }));

  app.patch('/api/admin/settings', opts, async (req) => {
    const admin = authed(req).user;
    const input = z
      .object({
        require2fa: z.boolean(),
        aiAllowedHosts: z
          .array(
            z
              .string()
              .trim()
              .toLowerCase()
              .regex(/^(\*\.)?[a-z0-9.-]+(:\d{1,5})?$|^\[[0-9a-f:]+\](:\d{1,5})?$/, 'Use a host name or IP, with an optional :port, like 192.168.1.20:11434.'),
          )
          .max(50),
      })
      .partial().parse(req.body);
    const next = await updateSettings(db, input);
    clearHostCache();
    await audit(db, { action: 'admin.settings_updated', actorId: admin.id, ip: req.ip, detail: input });
    return { settings: next };
  });

  app.get('/api/admin/audit', opts, async (req) => {
    const q = z
      .object({ before: z.string().datetime().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) })
      .parse(req.query);
    const actor = alias(users, 'actor');
    const target = alias(users, 'target');
    const rows = await db
      .select({
        id: auditLog.id,
        action: auditLog.action,
        ip: auditLog.ip,
        detail: auditLog.detail,
        createdAt: auditLog.createdAt,
        actor: actor.username,
        target: target.username,
      })
      .from(auditLog)
      .leftJoin(actor, eq(actor.id, auditLog.actorId))
      .leftJoin(target, eq(target.id, auditLog.targetUserId))
      .where(q.before ? lt(auditLog.createdAt, new Date(q.before)) : undefined)
      .orderBy(desc(auditLog.createdAt))
      .limit(q.limit);
    return {
      entries: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
      next: rows.length === q.limit ? rows[rows.length - 1]!.createdAt.toISOString() : null,
    };
  });
}
