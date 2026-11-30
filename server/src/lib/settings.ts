import { eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { settings } from '../db/schema.js';

export type AppSettings = {
  /** When true, every user must set up 2FA before they can use the app. */
  require2fa: boolean;
  /** Hosts (with optional :port, or *.domain) that AI providers may be reached at, besides the built-in cloud ones. */
  aiAllowedHosts: string[];
};

const DEFAULTS: AppSettings = { require2fa: false, aiAllowedHosts: [] };

export async function getSettings(db: Db): Promise<AppSettings> {
  const rows = await db.select().from(settings).where(eq(settings.key, 'app'));
  return { ...DEFAULTS, ...((rows[0]?.value as Partial<AppSettings> | undefined) ?? {}) };
}

export async function updateSettings(db: Db, patch: Partial<AppSettings>): Promise<AppSettings> {
  const next = { ...(await getSettings(db)), ...patch };
  await db
    .insert(settings)
    .values({ key: 'app', value: next })
    .onConflictDoUpdate({ target: settings.key, set: { value: next, updatedAt: new Date() } });
  return next;
}
