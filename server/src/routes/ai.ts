import { and, asc, count, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { aiJobs, aiPrompts, aiProviders, aiSuggestions, entities, knowledgeNodes, users, type AiProvider } from '../db/schema.js';
import { requireBook } from '../lib/access.js';
import { sha256 } from '../lib/crypto.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { assembleKnowledge, bookOutline, type ContextInput } from '../lib/ai/context.js';
import { renderPrompt } from '../lib/ai/context.js';
import { activeJobFilter } from '../lib/ai/jobs.js';
import { AiError, checkBaseUrl, FIXED_BASE, makeSafeFetch, type ProviderKind } from '../lib/ai/net.js';
import { BUILT_IN_PROMPTS, estimateTokens, PLACEHOLDERS, promptByKey, type PromptDef } from '../lib/ai/prompts.js';
import { adapterFor, KIND_INFO } from '../lib/ai/providers.js';
import { allowedHosts, pace, parseJsonReply, resolveProvider, type AiPrefs } from '../lib/ai/service.js';
import { authed, requireAuth } from '../plugins/auth.js';

const id = z.string().uuid();
const params = z.object({ id });
const KINDS = ['ollama', 'openai', 'openai_compat', 'gemini', 'anthropic'] as const;

const providerInput = z.object({
  name: z.string().trim().min(1, 'Give it a name.').max(80),
  kind: z.enum(KINDS),
  baseUrl: z.string().trim().max(500).optional().nullable(),
  /** Omit to keep the saved key; empty string clears it. */
  apiKey: z.string().trim().max(500).optional(),
  defaultModel: z.string().trim().max(200).optional(),
  contextTokens: z.number().int().min(1000).max(10_000_000).optional(),
  maxOutputTokens: z.number().int().min(100).max(200_000).optional(),
});

const pack = z
  .object({ summary: z.boolean().optional(), chapters: z.array(id).max(1000).optional(), scenes: z.array(id).max(5000).optional(), entities: z.array(id).max(2000).optional() })
  .optional();

const runInput = z.object({
  bookId: id,
  /** A built-in prompt key, or the id of one of the user's own prompts. */
  prompt: z.string().max(100),
  sceneId: id.optional(),
  chapterId: id.optional(),
  entityId: id.optional(),
  planId: id.optional(),
  targetTemplate: z.string().max(60).optional(),
  sceneText: z.string().max(2_000_000).optional(),
  from: z.number().int().min(0).optional(),
  to: z.number().int().min(0).optional(),
  instruction: z.string().max(20_000).optional(),
  pack,
  providerId: id.optional(),
  model: z.string().trim().max(200).optional(),
});
type RunInput = z.infer<typeof runInput>;

const promptInput = z.object({
  name: z.string().trim().min(1, 'Give it a name.').max(100),
  scope: z.enum(['selection', 'scene', 'chapter', 'book', 'entity']),
  system: z.string().max(20_000).default(''),
  template: z.string().trim().min(1, 'Write the prompt.').max(50_000),
});

export function providerView(p: AiProvider) {
  return {
    id: p.id,
    name: p.name,
    kind: p.kind,
    baseUrl: FIXED_BASE[p.kind] ? null : p.baseUrl,
    hasKey: !!p.apiKeyEnc,
    defaultModel: p.defaultModel,
    contextTokens: p.contextTokens,
    maxOutputTokens: p.maxOutputTokens,
  };
}

export async function aiRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, secrets } = ctx;
  const auth = { preHandler: requireAuth() };
  const runLimit = { ...auth, config: { rateLimit: { max: ctx.config.AI_RUNS_PER_MINUTE, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `ai:${authedId(req)}` } } };

  const loadProvider = async (req: FastifyRequest, providerId: string) => {
    const { user } = authed(req);
    const [p] = await db.select().from(aiProviders).where(and(eq(aiProviders.id, providerId), eq(aiProviders.userId, user.id)));
    if (!p) throw notFound('AI provider not found.');
    return p;
  };

  // ---------------------------------------------------------------- providers (per user, never shared)

  app.get('/api/ai/providers', auth, async (req) => {
    const { user } = authed(req);
    const rows = await db.select().from(aiProviders).where(eq(aiProviders.userId, user.id)).orderBy(asc(aiProviders.createdAt));
    const [u] = await db.select({ aiPrefs: users.aiPrefs }).from(users).where(eq(users.id, user.id));
    return { providers: rows.map(providerView), kinds: KIND_INFO, prefs: u?.aiPrefs ?? {}, allowedHosts: await allowedHosts(ctx) };
  });

  const validate = async (kind: ProviderKind, baseUrl: string | null | undefined) => {
    if (FIXED_BASE[kind]) return null;
    if (!baseUrl) throw badRequest('Enter the address of the server, like http://192.168.1.20:11434.', 'no_url');
    return checkBaseUrl(baseUrl, await allowedHosts(ctx));
  };

  app.post('/api/ai/providers', auth, async (req) => {
    const { user } = authed(req);
    const input = providerInput.parse(req.body);
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(aiProviders).where(eq(aiProviders.userId, user.id));
    if (n >= 20) throw badRequest('You can have up to 20 providers.', 'limit');
    const baseUrl = await validate(input.kind, input.baseUrl);
    if (KIND_INFO[input.kind].needsKey && !input.apiKey) throw badRequest('This provider needs an API key.', 'no_key');
    const [p] = await db
      .insert(aiProviders)
      .values({
        userId: user.id,
        name: input.name,
        kind: input.kind,
        baseUrl,
        apiKeyEnc: input.apiKey ? secrets.encrypt(input.apiKey) : null,
        defaultModel: input.defaultModel ?? '',
        contextTokens: input.contextTokens ?? KIND_INFO[input.kind].contextTokens,
        maxOutputTokens: input.maxOutputTokens ?? KIND_INFO[input.kind].maxOutputTokens,
      })
      .returning();
    return { provider: providerView(p!) };
  });

  app.patch('/api/ai/providers/:id', auth, async (req) => {
    const p = await loadProvider(req, params.parse(req.params).id);
    const input = providerInput.omit({ kind: true }).partial().parse(req.body);
    const baseUrl = input.baseUrl !== undefined ? await validate(p.kind, input.baseUrl) : p.baseUrl;
    if (input.apiKey === '' && KIND_INFO[p.kind].needsKey) throw badRequest('This provider needs an API key.', 'no_key');
    const [row] = await db
      .update(aiProviders)
      .set({
        ...(input.name ? { name: input.name } : {}),
        baseUrl,
        ...(input.apiKey !== undefined ? { apiKeyEnc: input.apiKey ? secrets.encrypt(input.apiKey) : null } : {}),
        ...(input.defaultModel !== undefined ? { defaultModel: input.defaultModel } : {}),
        ...(input.contextTokens ? { contextTokens: input.contextTokens } : {}),
        ...(input.maxOutputTokens ? { maxOutputTokens: input.maxOutputTokens } : {}),
        updatedAt: new Date(),
      })
      .where(eq(aiProviders.id, p.id))
      .returning();
    return { provider: providerView(row!) };
  });

  app.delete('/api/ai/providers/:id', auth, async (req) => {
    const p = await loadProvider(req, params.parse(req.params).id);
    await db.delete(aiProviders).where(eq(aiProviders.id, p.id));
    return { ok: true };
  });

  /** Lists the provider's models, which doubles as a connection test. */
  app.get('/api/ai/providers/:id/models', runLimit, async (req) => {
    const p = await loadProvider(req, params.parse(req.params).id);
    const hosts = await allowedHosts(ctx);
    try {
      const adapter = adapterFor({ kind: p.kind, baseUrl: p.baseUrl, apiKey: p.apiKeyEnc ? secrets.decrypt(p.apiKeyEnc) : null, contextTokens: p.contextTokens }, makeSafeFetch(() => hosts));
      return { ok: true, models: await adapter.models() };
    } catch (err) {
      if (err instanceof AiError) return { ok: false, error: err.message, models: [] };
      throw err;
    }
  });

  app.put('/api/ai/prefs', auth, async (req) => {
    const { user } = authed(req);
    const choice = z.object({ providerId: id, model: z.string().trim().max(200) }).nullable().optional();
    const input = z.object({ write: choice, crawl: choice }).parse(req.body);
    const [u] = await db.select({ aiPrefs: users.aiPrefs }).from(users).where(eq(users.id, user.id));
    const next: AiPrefs = { ...((u?.aiPrefs ?? {}) as AiPrefs) };
    for (const k of ['write', 'crawl'] as const) {
      if (input[k] === null) delete next[k];
      else if (input[k]) {
        await loadProvider(req, input[k].providerId);
        next[k] = input[k];
      }
    }
    await db.update(users).set({ aiPrefs: next }).where(eq(users.id, user.id));
    return { prefs: next };
  });

  // ---------------------------------------------------------------- prompt templates

  const promptList = async (userId: string) => {
    const mine = await db.select().from(aiPrompts).where(eq(aiPrompts.userId, userId)).orderBy(asc(aiPrompts.name));
    return [
      ...BUILT_IN_PROMPTS.map(({ key, name, scope, description, output, askInstruction, system, template }) => ({ id: key, name, scope, description, output, askInstruction, system, template, builtIn: true })),
      ...mine.map((p) => ({ id: p.id, name: p.name, scope: p.scope, description: 'Your prompt', output: 'text' as const, system: p.system, template: p.template, builtIn: false, askInstruction: p.template.includes('{{instruction}}') ? 'Instruction' : undefined })),
    ];
  };

  app.get('/api/ai/prompts', auth, async (req) => ({ prompts: await promptList(authed(req).user.id), placeholders: PLACEHOLDERS }));

  app.post('/api/ai/prompts', auth, async (req) => {
    const { user } = authed(req);
    const input = promptInput.parse(req.body);
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(aiPrompts).where(eq(aiPrompts.userId, user.id));
    if (n >= 200) throw badRequest('You can have up to 200 prompts.', 'limit');
    const [p] = await db.insert(aiPrompts).values({ userId: user.id, ...input }).returning();
    return { id: p!.id };
  });

  app.patch('/api/ai/prompts/:id', auth, async (req) => {
    const { user } = authed(req);
    const input = promptInput.partial().parse(req.body);
    const [p] = await db
      .update(aiPrompts)
      .set({ ...input, updatedAt: new Date() })
      .where(and(eq(aiPrompts.id, params.parse(req.params).id), eq(aiPrompts.userId, user.id)))
      .returning();
    if (!p) throw notFound('Prompt not found.');
    return { ok: true };
  });

  app.delete('/api/ai/prompts/:id', auth, async (req) => {
    const { user } = authed(req);
    await db.delete(aiPrompts).where(and(eq(aiPrompts.id, params.parse(req.params).id), eq(aiPrompts.userId, user.id)));
    return { ok: true };
  });

  // ---------------------------------------------------------------- running a prompt

  const findPrompt = async (userId: string, key: string): Promise<Pick<PromptDef, 'key' | 'system' | 'template' | 'output' | 'scope'>> => {
    const built = promptByKey(key);
    if (built) return built;
    if (!id.safeParse(key).success) throw badRequest('Unknown AI action.');
    const [p] = await db.select().from(aiPrompts).where(and(eq(aiPrompts.id, key), eq(aiPrompts.userId, userId)));
    if (!p) throw notFound('Prompt not found.');
    return { key: p.id, system: p.system, template: p.template, output: 'text', scope: p.scope };
  };

  /** Viewers can run AI on a book they can read; results only reach the book if an editor saves them. */
  const prepare = async (req: FastifyRequest, input: RunInput) => {
    const { book, user } = await requireBook(db, req, input.bookId, 'viewer');
    const prompt = await findPrompt(user.id, input.prompt);
    const ai = await resolveProvider(ctx, user.id, 'write', input.providerId, input.model);
    const rendered = await renderPrompt(db, book, prompt, { ...(input as ContextInput), promptKey: prompt.key }, ai.budget);
    return { user, book, prompt, ai, rendered };
  };

  app.post('/api/ai/preview', auth, async (req) => {
    const { ai, rendered, prompt } = await prepare(req, runInput.parse(req.body));
    return {
      provider: { id: ai.provider.id, name: ai.provider.name, kind: ai.provider.kind },
      model: ai.model,
      system: rendered.system,
      user: rendered.user,
      tokens: rendered.tokens,
      limit: ai.budget,
      maxOutput: ai.maxTokens,
      trimmed: rendered.trimmed,
      warnings: rendered.warnings,
      output: prompt.output,
    };
  });

  /**
   * Streams the reply as server-sent events: meta, text (many), then done or error.
   * The browser shows it in a panel; nothing is written to the book here.
   */
  app.post('/api/ai/run', runLimit, async (req, reply) => {
    const input = runInput.parse(req.body);
    const { user, ai, rendered, prompt } = await prepare(req, input);
    const ctl = new AbortController();
    req.raw.on('close', () => {
      if (!reply.raw.writableEnded) ctl.abort();
    });
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
      'x-content-type-options': 'nosniff',
      connection: 'keep-alive',
    });
    const send = (event: string, data: unknown) => reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send('meta', { provider: ai.provider.name, model: ai.model, tokens: rendered.tokens, trimmed: rendered.trimmed });
    let text = '';
    let usage: { input?: number; output?: number } = {};
    try {
      await pace(ctx, user.id, ctl.signal);
      for await (const e of ai.adapter.stream({ system: rendered.system, messages: [{ role: 'user', content: rendered.user }], model: ai.model, maxTokens: ai.maxTokens, json: prompt.output === 'json', signal: ctl.signal })) {
        if (e.type === 'text') {
          text += e.text;
          send('text', { t: e.text });
        } else usage = { input: e.input ?? usage.input, output: e.output ?? usage.output };
      }
      const json = prompt.output === 'json' ? parseJsonReply(text) : undefined;
      if (prompt.output === 'json' && !json) send('error', { message: 'The model did not return usable JSON. Try again, or a larger model.' });
      else send('done', { usage: { input: usage.input ?? rendered.tokens, output: usage.output ?? estimateTokens(text), estimated: !usage.output }, json });
    } catch (err) {
      if (!(err instanceof AiError)) req.log.error({ err }, 'ai run failed');
      send('error', { message: err instanceof AiError ? err.message : 'Something went wrong talking to the provider.', code: err instanceof AiError ? err.code : 'server_error' });
    } finally {
      reply.raw.end();
    }
  });

  // ---------------------------------------------------------------- knowledge tree

  app.get('/api/books/:id/knowledge', auth, async (req) => {
    const { book, user } = await requireBook(db, req, params.parse(req.params).id);
    const outline = await bookOutline(db, book.id);
    const nodes = await db.select().from(knowledgeNodes).where(eq(knowledgeNodes.bookId, book.id));
    const byRef = new Map(nodes.map((n) => [`${n.kind}:${n.refId}`, n]));
    const view = (kind: 'book' | 'chapter' | 'scene', refId: string, hash: string) => {
      const n = byRef.get(`${kind}:${refId}`);
      return n ? { id: n.id, summary: n.summary, facts: n.facts, edited: n.edited, model: n.model, updatedAt: n.updatedAt, stale: n.sourceHash !== hash } : null;
    };
    let staleCount = 0;
    const chapterViews = outline.map((c) => {
      let childStale = false;
      const sceneViews = c.scenes.map((s) => {
        const node = view('scene', s.id, sha256(`${s.title}\n${s.contentMd}`));
        if (!node || node.stale) {
          staleCount++;
          childStale = true;
        }
        return { id: s.id, title: s.title, wordCount: s.wordCount, node };
      });
      // A chapter is out of date if a scene changed, or scenes were added, removed or reordered.
      const node = view('chapter', c.id, sha256(c.title + c.scenes.map((s) => byRef.get(`scene:${s.id}`)?.sourceHash ?? '').join('|')));
      if (node && childStale) node.stale = true;
      return { id: c.id, title: c.title, node, scenes: sceneViews };
    });
    const bookNode = byRef.get(`book:${book.id}`);
    const [job] = await db
      .select()
      .from(aiJobs)
      .where(and(eq(aiJobs.bookId, book.id), eq(aiJobs.kind, 'crawl')))
      .orderBy(desc(aiJobs.createdAt))
      .limit(1);
    const [{ n: pending } = { n: 0 }] = await db.select({ n: count() }).from(aiSuggestions).where(and(eq(aiSuggestions.bookId, book.id), eq(aiSuggestions.status, 'pending')));
    return {
      book: bookNode ? { id: bookNode.id, summary: bookNode.summary, edited: bookNode.edited, model: bookNode.model, updatedAt: bookNode.updatedAt, stale: staleCount > 0 } : null,
      chapters: chapterViews,
      staleScenes: staleCount,
      job: job ? jobView(job, user.id) : null,
      pendingSuggestions: pending,
    };
  });

  app.patch('/api/knowledge/:id', auth, async (req) => {
    const [node] = await db.select().from(knowledgeNodes).where(eq(knowledgeNodes.id, params.parse(req.params).id));
    if (!node) throw notFound('Summary not found.');
    await requireBook(db, req, node.bookId, 'editor');
    const { summary } = z.object({ summary: z.string().max(50_000) }).parse(req.body);
    await db.update(knowledgeNodes).set({ summary, edited: true, updatedAt: new Date() }).where(eq(knowledgeNodes.id, node.id));
    return { ok: true };
  });

  app.post('/api/books/:id/knowledge/crawl', runLimit, async (req) => {
    const { book, user } = await requireBook(db, req, params.parse(req.params).id, 'editor');
    const input = z.object({ force: z.boolean().optional(), providerId: id.optional(), model: z.string().max(200).optional() }).parse(req.body ?? {});
    await resolveProvider(ctx, user.id, 'crawl', input.providerId, input.model); // fail fast if nothing is set up
    const [active] = await db.select({ id: aiJobs.id }).from(aiJobs).where(activeJobFilter(book.id));
    if (active) throw conflict('The knowledge tree is already being built for this book.', 'job_running');
    const [job] = await db.insert(aiJobs).values({ userId: user.id, bookId: book.id, kind: 'crawl', params: input }).returning();
    ctx.jobs?.kick();
    return { job: jobView(job!, user.id) };
  });

  app.get('/api/ai/jobs/:id', auth, async (req) => {
    const [job] = await db.select().from(aiJobs).where(eq(aiJobs.id, params.parse(req.params).id));
    if (!job) throw notFound('Job not found.');
    const { user } = await requireBook(db, req, job.bookId);
    return { job: jobView(job, user.id) };
  });

  app.post('/api/ai/jobs/:id/cancel', auth, async (req) => {
    const [job] = await db.select().from(aiJobs).where(eq(aiJobs.id, params.parse(req.params).id));
    if (!job) throw notFound('Job not found.');
    await requireBook(db, req, job.bookId, 'editor');
    await db
      .update(aiJobs)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(and(eq(aiJobs.id, job.id), activeJobFilter(job.bookId)));
    ctx.jobs?.cancel(job.id);
    return { ok: true };
  });

  // ---------------------------------------------------------------- codex suggestions

  app.get('/api/books/:id/ai/suggestions', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id);
    const rows = await db
      .select()
      .from(aiSuggestions)
      .where(and(eq(aiSuggestions.bookId, book.id), eq(aiSuggestions.status, 'pending')))
      .orderBy(asc(aiSuggestions.action), asc(aiSuggestions.name));
    return {
      suggestions: rows.map((s) => ({ id: s.id, action: s.action, entityId: s.entityId, typeKey: s.typeKey, name: s.name, details: s.details })),
    };
  });

  app.patch('/api/ai/suggestions/:id', auth, async (req) => {
    const [s] = await db.select().from(aiSuggestions).where(eq(aiSuggestions.id, params.parse(req.params).id));
    if (!s) throw notFound('Suggestion not found.');
    await requireBook(db, req, s.bookId, 'editor');
    const { status } = z.object({ status: z.enum(['accepted', 'dismissed', 'pending']) }).parse(req.body);
    await db.update(aiSuggestions).set({ status, updatedAt: new Date() }).where(eq(aiSuggestions.id, s.id));
    return { ok: true };
  });

  // ---------------------------------------------------------------- context packs

  app.post('/api/books/:id/ai/pack', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id);
    const input = z.object({ pack }).parse(req.body);
    const p = input.pack ?? {};
    const k = await assembleKnowledge(db, book, p);
    const markdown = `# ${book.title}: context\n\n${k.text}`.trim() + '\n';
    // The same material as structured data, for use in other tools.
    const nodes = await db.select().from(knowledgeNodes).where(eq(knowledgeNodes.bookId, book.id));
    const sum = (kind: string, refId: string) => nodes.find((n) => n.kind === kind && n.refId === refId)?.summary ?? '';
    const outline = await bookOutline(db, book.id);
    const ents = p.entities?.length ? await db.select().from(entities).where(and(eq(entities.bookId, book.id), inArray(entities.id, p.entities))) : [];
    const json = {
      book: book.title,
      summary: p.summary !== false ? sum('book', book.id) : undefined,
      chapters: outline.filter((c) => p.chapters?.includes(c.id)).map((c) => ({ title: c.title, summary: sum('chapter', c.id) })),
      scenes: outline.flatMap((c) => c.scenes.filter((s) => p.scenes?.includes(s.id)).map((s) => ({ chapter: c.title, title: s.title, summary: sum('scene', s.id) }))),
      entities: ents.map((e) => ({ name: e.name, aliases: e.aliases, summary: e.summary, fields: e.fields })),
    };
    return { markdown, json, tokens: estimateTokens(markdown) };
  });
}

function jobView(j: typeof aiJobs.$inferSelect, viewerId: string) {
  return { id: j.id, kind: j.kind, status: j.status, progress: j.progress, result: j.result, error: j.error, mine: j.userId === viewerId, createdAt: j.createdAt, updatedAt: j.updatedAt };
}

function authedId(req: FastifyRequest) {
  try {
    return authed(req).user.id;
  } catch {
    return req.ip;
  }
}
