import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { ZodError } from 'zod';
import type { Config } from './config.js';
import type { Db } from './db/index.js';
import { SecretBox } from './lib/crypto.js';
import { HttpError } from './lib/http.js';
import { registerAuth } from './plugins/auth.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { setupRoutes } from './routes/setup.js';
import { bookRoutes } from './routes/books.js';
import { sceneRoutes } from './routes/scenes.js';
import { searchRoutes } from './routes/search.js';
import { exportRoutes } from './routes/export.js';
import { codexRoutes } from './routes/codex.js';
import { planRoutes } from './routes/plans.js';
import { aiRoutes } from './routes/ai.js';
import { JobRunner } from './lib/ai/jobs.js';

export type AppContext = {
  config: Config;
  db: Db;
  secrets: SecretBox;
  /** Mutable runtime state. setupToken is set only while no users exist. */
  state: { setupToken: string | null };
  /** Background AI jobs (knowledge crawls). */
  jobs?: JobRunner;
};

export async function buildApp(config: Config, db: Db, state: AppContext['state']): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: config.LOG_LEVEL },
    trustProxy:
      typeof config.trustProxy === 'number'
        ? ((hops: number) => (_addr: string, hop: number) => hop < hops)(config.trustProxy)
        : config.trustProxy,
    bodyLimit: 2 * 1024 * 1024,
  });
  const ctx: AppContext = { config, db, secrets: new SecretBox(config.APP_SECRET), state };

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        ...(config.cookieSecure ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    crossOriginEmbedderPolicy: false,
    hsts: config.cookieSecure ? { maxAge: 31536000, includeSubDomains: true } : false,
    referrerPolicy: { policy: 'same-origin' },
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    max: config.RATE_LIMIT_PER_MINUTE,
    timeWindow: '1 minute',
    allowList: (req) => !req.url.startsWith('/api/'),
    errorResponseBuilder: (_req, ctx) => ({
      statusCode: 429,
      error: `Too many requests. Try again in ${Math.ceil(ctx.ttl / 1000)} seconds.`,
      code: 'rate_limited',
    }),
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return reply.code(400).send({ error: first?.message ?? 'Invalid input.', code: 'invalid', field: first?.path.join('.') });
    }
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message, code: err.code });
    const e = err as { statusCode?: number; message?: string; code?: string; error?: string };
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return reply
        .code(e.statusCode)
        .send({ error: e.statusCode === 429 ? (e.error ?? e.message) : e.message, code: e.statusCode === 429 ? 'rate_limited' : (e.code ?? 'bad_request') });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: 'Something went wrong on the server.', code: 'server_error' });
  });

  await registerAuth(app, db, config);

  app.get('/api/health', async () => {
    await db.execute(sql`select 1`);
    return { ok: true };
  });
  await setupRoutes(app, ctx);
  await authRoutes(app, ctx);
  await adminRoutes(app, ctx);
  await bookRoutes(app, ctx);
  await sceneRoutes(app, ctx);
  await searchRoutes(app, ctx);
  await exportRoutes(app, ctx);
  await codexRoutes(app, ctx);
  await planRoutes(app, ctx);
  await aiRoutes(app, ctx);
  ctx.jobs = new JobRunner(ctx);
  app.addHook('onReady', async () => ctx.jobs!.start());
  app.addHook('onClose', async () => ctx.jobs!.stop());

  app.all('/api/*', async (_req, reply) => reply.code(404).send({ error: 'Not found.', code: 'not_found' }));

  const webDist = config.WEB_DIST ?? path.resolve(process.cwd(), '..', 'web', 'dist');
  if (existsSync(path.join(webDist, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: webDist,
      index: false,
      wildcard: false,
      setHeaders(res, filePath) {
        const name = path.basename(filePath);
        if (filePath.includes(`${path.sep}assets${path.sep}`)) res.header('Cache-Control', 'public, max-age=31536000, immutable');
        else if (name === 'sw.js' || name.endsWith('.webmanifest') || name.endsWith('.html')) res.header('Cache-Control', 'no-cache');
        else res.header('Cache-Control', 'public, max-age=3600');
      },
    });
    // SPA fallback: unknown non-API GETs serve the app shell.
    app.setNotFoundHandler((req, reply) => {
      if ((req.method === 'GET' || req.method === 'HEAD') && !req.url.startsWith('/api/')) {
        reply.header('Cache-Control', 'no-cache');
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: 'Not found.', code: 'not_found' });
    });
  } else {
    app.log.warn({ webDist }, 'web build not found; serving API only');
  }

  return app;
}
