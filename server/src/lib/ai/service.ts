import { and, asc, eq } from 'drizzle-orm';
import type { AppContext } from '../../app.js';
import { aiProviders, users, type AiProvider } from '../../db/schema.js';
import { badRequest } from '../http.js';
import { getSettings } from '../settings.js';
import { adapterFor } from './providers.js';
import { AiError, makeSafeFetch } from './net.js';

export type Task = 'write' | 'crawl';
export type AiPrefs = Partial<Record<Task, { providerId?: string; model?: string }>>;

/**
 * The allowlist is read from the database on every call (cached briefly) so an admin's change applies
 * at once, together with AI_ALLOWED_HOSTS from the environment.
 */
let cache: { at: number; hosts: string[] } | null = null;
export async function allowedHosts(ctx: AppContext): Promise<string[]> {
  if (!cache || Date.now() - cache.at > 5_000) cache = { at: Date.now(), hosts: (await getSettings(ctx.db)).aiAllowedHosts };
  return [...ctx.config.aiAllowedHosts, ...cache.hosts];
}
export const clearHostCache = () => {
  cache = null;
};

/**
 * The reply never gets more than a quarter of the context. Otherwise a small local model
 * (say 8k context and an 8k reply limit) would leave almost no room to read the book, and
 * the model would be summarizing a sliver of text and filling in the rest.
 */
export const replyRoom = (contextTokens: number, maxOutputTokens: number) => Math.max(256, Math.min(maxOutputTokens, Math.floor(contextTokens / 4)));
export const promptRoom = (contextTokens: number, reply: number) => Math.max(1000, contextTokens - reply - 200);

export async function resolveProvider(ctx: AppContext, userId: string, task: Task, providerId?: string, model?: string) {
  const { db, secrets } = ctx;
  let row: AiProvider | undefined;
  const [u] = await db.select({ aiPrefs: users.aiPrefs }).from(users).where(eq(users.id, userId));
  const pref = ((u?.aiPrefs ?? {}) as AiPrefs)[task] ?? ((u?.aiPrefs ?? {}) as AiPrefs).write;
  const id = providerId ?? pref?.providerId;
  if (id) [row] = await db.select().from(aiProviders).where(and(eq(aiProviders.id, id), eq(aiProviders.userId, userId)));
  if (!row && !providerId) [row] = await db.select().from(aiProviders).where(eq(aiProviders.userId, userId)).orderBy(asc(aiProviders.createdAt)).limit(1);
  if (!row) throw badRequest(providerId ? 'That AI provider was not found.' : 'Add an AI provider in Settings first.', 'no_provider');
  const useModel = (model ?? (pref?.providerId === row.id ? pref.model : undefined) ?? row.defaultModel).trim();
  if (!useModel) throw badRequest('Pick a model for this provider in Settings.', 'no_model');
  const hosts = await allowedHosts(ctx);
  const apiKey = row.apiKeyEnc ? secrets.decrypt(row.apiKeyEnc) : null;
  const adapter = adapterFor({ kind: row.kind, baseUrl: row.baseUrl, apiKey, contextTokens: row.contextTokens }, makeSafeFetch(() => hosts));
  const reply = replyRoom(row.contextTokens, row.maxOutputTokens);
  return {
    provider: row,
    adapter,
    model: useModel,
    maxTokens: reply,
    /** Room left for the prompt once the reply has space. */
    budget: promptRoom(row.contextTokens, reply),
  };
}

/** Optional per-user spacing between AI calls (AI_MIN_INTERVAL_MS), so a long crawl can't flood a provider. */
const lastCall = new Map<string, number>();
export async function pace(ctx: AppContext, userId: string, signal?: AbortSignal) {
  const gap = ctx.config.AI_MIN_INTERVAL_MS;
  if (!gap) return;
  const wait = (lastCall.get(userId) ?? 0) + gap - Date.now();
  if (wait > 0) await sleep(wait, signal);
  lastCall.set(userId, Date.now());
}

export function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new AiError('Stopped.', 'aborted'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new AiError('Stopped.', 'aborted'));
    });
  });
}

/** Pulls a JSON object out of a model reply, tolerating code fences and chatter around it. */
export function parseJsonReply(text: string): Record<string, unknown> | null {
  const t = text.replace(/```(?:json)?/gi, '');
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const v = JSON.parse(t.slice(start, end + 1));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
