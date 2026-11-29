import { count, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { users } from '../db/schema.js';
import { audit } from '../lib/audit.js';
import { safeEqual } from '../lib/crypto.js';
import { badRequest, forbidden } from '../lib/http.js';
import { checkPasswordPolicy, hashPassword } from '../lib/password.js';
import { createSession } from '../plugins/auth.js';
import { displayNameSchema, emailSchema, passwordInput, publicUser, usernameSchema } from '../lib/users.js';

const body = z.object({
  token: z.string().min(1, 'Setup token is required.'),
  username: usernameSchema,
  email: emailSchema,
  displayName: displayNameSchema,
  password: passwordInput,
});

export async function hasUsers(ctx: AppContext): Promise<boolean> {
  const [row] = await ctx.db.select({ n: count() }).from(users);
  return (row?.n ?? 0) > 0;
}

export async function setupRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/setup/status', async () => ({ needsSetup: !(await hasUsers(ctx)) }));

  app.post('/api/setup', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const input = body.parse(req.body);
    if (await hasUsers(ctx)) throw forbidden('Setup is already complete.', 'setup_done');
    if (!ctx.state.setupToken || !safeEqual(input.token.trim(), ctx.state.setupToken))
      throw forbidden('That setup token is not right. Check the server logs for the current token.', 'bad_token');
    const policy = checkPasswordPolicy(input.password, input.username);
    if (policy) throw badRequest(policy, 'weak_password');

    const user = await ctx.db.transaction(async (tx) => {
      // Lock the table so two racing setup requests can't both create an admin.
      await tx.execute(sql`LOCK TABLE users IN EXCLUSIVE MODE`);
      const [existing] = await tx.select({ n: count() }).from(users);
      if ((existing?.n ?? 0) > 0) throw forbidden('Setup is already complete.', 'setup_done');
      const [u] = await tx
        .insert(users)
        .values({
          username: input.username,
          email: input.email ?? null,
          displayName: input.displayName,
          passwordHash: await hashPassword(input.password),
          role: 'admin',
          lastLoginAt: new Date(),
        })
        .returning();
      return u!;
    });

    ctx.state.setupToken = null;
    await audit(ctx.db, { action: 'setup.admin_created', actorId: user.id, ip: req.ip });
    const session = await createSession(ctx.db, ctx.config, req, reply, user);
    return { user: publicUser(user), csrfToken: session.csrfToken, pending: null };
  });
}
