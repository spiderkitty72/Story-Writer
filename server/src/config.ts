import { z } from 'zod';

const bool = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? fallback : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const schema = z.object({
  NODE_ENV: z.string().default('production'),
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  /** Long random string used to sign/encrypt secrets (TOTP secrets now, AI keys later). */
  APP_SECRET: z.string().min(32, 'APP_SECRET must be at least 32 characters'),
  /** Public URL users reach the app at, e.g. https://write.example.com. Used for Origin checks. */
  PUBLIC_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),
  /** Fastify trustProxy: "false", "true", a hop count like "1", or a comma list of proxy IPs/CIDRs. */
  TRUST_PROXY: z.string().default('false'),
  COOKIE_SECURE: z.string().optional(),
  SESSION_IDLE_DAYS: z.coerce.number().positive().default(14),
  SESSION_MAX_DAYS: z.coerce.number().positive().default(30),
  /** Optional fixed setup token; otherwise one is generated and logged while no users exist. */
  SETUP_TOKEN: z.string().optional(),
  LOG_LEVEL: z.string().default('info'),
  WEB_DIST: z.string().optional(),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(300),
  LOGIN_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
  /**
   * Extra hosts AI providers may be reached at, comma separated: "192.168.5.10:11434, ollama, *.example.com".
   * The big cloud providers are always allowed. Admins can add more in the app.
   */
  AI_ALLOWED_HOSTS: z.string().default(''),
  /** Smallest gap between two AI calls from one user, in milliseconds (0 = no limit beyond the request rate limit). */
  AI_MIN_INTERVAL_MS: z.coerce.number().int().min(0).default(0),
  AI_RUNS_PER_MINUTE: z.coerce.number().int().positive().default(30),
});

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${msg}`);
  }
  const c = parsed.data;
  const cookieSecure =
    c.COOKIE_SECURE !== undefined && c.COOKIE_SECURE !== ''
      ? bool(true).parse(c.COOKIE_SECURE)
      : c.PUBLIC_URL
        ? c.PUBLIC_URL.startsWith('https://')
        : c.NODE_ENV === 'production';
  return {
    ...c,
    trustProxy: parseTrustProxy(c.TRUST_PROXY),
    cookieSecure,
    aiAllowedHosts: c.AI_ALLOWED_HOSTS.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
    publicOrigin: c.PUBLIC_URL ? new URL(c.PUBLIC_URL).origin : undefined,
    sessionIdleMs: c.SESSION_IDLE_DAYS * 86_400_000,
    sessionMaxMs: c.SESSION_MAX_DAYS * 86_400_000,
  };
}

function parseTrustProxy(v: string): boolean | number | string[] {
  const s = v.trim().toLowerCase();
  if (s === '' || s === 'false' || s === '0') return false;
  if (s === 'true') return true;
  if (/^\d+$/.test(s)) return Number(s);
  return v.split(',').map((p) => p.trim()).filter(Boolean);
}
