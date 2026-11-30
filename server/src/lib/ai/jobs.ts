import { and, asc, eq, inArray, notInArray } from 'drizzle-orm';
import type { AppContext } from '../../app.js';
import { aiJobs, aiSuggestions, books, entities, entityTypes, knowledgeNodes } from '../../db/schema.js';
import { sha256 } from '../crypto.js';
import { norm } from '../planning.js';
import { bookOutline } from './context.js';
import { AiError } from './net.js';
import { complete, type ChatRequest } from './providers.js';
import { estimateTokens } from './prompts.js';
import { pace, parseJsonReply, promptRoom, resolveProvider, sleep } from './service.js';

type Job = typeof aiJobs.$inferSelect;
type Facts = {
  characters?: { name: string; notes?: string }[];
  places?: { name: string; notes?: string }[];
  items?: { name: string; notes?: string }[];
  events?: string[];
  relationships?: { a: string; b: string; relation: string }[];
};

const EXTRACT_SYSTEM =
  'You read a passage from a novel and record what happens in it. Use only what the passage says. Never invent names, places or events, and never continue the story. Reply with JSON only.';
const EXTRACT_PROMPT = (title: string, text: string, part?: { n: number; of: number; before: string }) => `Below is ${
  part ? `part ${part.n} of ${part.of} of the scene "${title}"` : `the scene "${title}"`
}, between <passage> tags.${part?.before ? `\n\nWhat happened earlier in this scene: ${part.before}` : ''}

<passage>
${text}
</passage>

Record only what happens inside the passage. Return JSON with this shape:
{"summary": "2 to 4 sentences: who, where, what happens, what changes",
 "characters": [{"name": "...", "notes": "what this scene shows about them"}],
 "places": [{"name": "...", "notes": "..."}],
 "items": [{"name": "...", "notes": "..."}],
 "events": ["..."],
 "relationships": [{"a": "...", "b": "...", "relation": "..."}]}
Use the names exactly as the passage writes them. Only include named characters, places and items that appear in the passage.`;

const ROLLUP_SYSTEM =
  'You summarize fiction accurately and briefly. Use only the summaries you are given: never invent characters, places, events or a premise, and never continue the story. Reply with the summary only.';
/** A crawl reply is a short summary or a small JSON object, so it needs far less room than a writing reply. */
const CRAWL_REPLY = 1500;

/**
 * Runs long AI work in the background, in this process, with state in the ai_jobs table.
 * One job runs at a time per user, so a big book can't flood their provider.
 * If the server restarts mid-job, the job is picked up again; the crawl skips work already done.
 */
export class JobRunner {
  private running = new Map<string, AbortController>();
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(private ctx: AppContext) {}

  async start() {
    await this.ctx.db.update(aiJobs).set({ status: 'queued' }).where(eq(aiJobs.status, 'running'));
    this.timer = setInterval(() => void this.tick(), 2000);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    for (const c of this.running.values()) c.abort();
  }

  /** Looks for queued work now, instead of waiting for the next poll. */
  kick() {
    void this.tick();
  }

  cancel(jobId: string) {
    this.running.get(jobId)?.abort();
  }

  private async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const queued = await this.ctx.db.select().from(aiJobs).where(eq(aiJobs.status, 'queued')).orderBy(asc(aiJobs.createdAt)).limit(20);
      const busyUsers = new Set([...this.running.keys()].map((id) => this.owner.get(id)));
      for (const job of queued) {
        if (busyUsers.has(job.userId)) continue;
        busyUsers.add(job.userId);
        void this.run(job);
      }
    } catch (err) {
      console.error('job runner', err);
    } finally {
      this.ticking = false;
    }
  }

  private owner = new Map<string, string>();

  private async run(job: Job) {
    const { db } = this.ctx;
    const ctl = new AbortController();
    this.running.set(job.id, ctl);
    this.owner.set(job.id, job.userId);
    const [claimed] = await db
      .update(aiJobs)
      .set({ status: 'running', updatedAt: new Date() })
      .where(and(eq(aiJobs.id, job.id), eq(aiJobs.status, 'queued')))
      .returning();
    try {
      if (!claimed) return;
      if (job.kind !== 'crawl') throw new AiError(`Unknown job kind ${job.kind}.`);
      const result = await this.crawl(claimed, ctl.signal);
      await db.update(aiJobs).set({ status: 'done', result, updatedAt: new Date() }).where(and(eq(aiJobs.id, job.id), eq(aiJobs.status, 'running')));
    } catch (err) {
      const cancelled = ctl.signal.aborted || (err instanceof AiError && err.code === 'aborted');
      const message = err instanceof AiError || (err as { statusCode?: number }).statusCode ? (err as Error).message : 'Something went wrong while building the knowledge tree.';
      if (!(err instanceof AiError)) console.error('job failed', err);
      await db
        .update(aiJobs)
        .set({ status: cancelled ? 'cancelled' : 'failed', error: cancelled ? null : message, updatedAt: new Date() })
        .where(eq(aiJobs.id, job.id));
    } finally {
      this.running.delete(job.id);
      this.owner.delete(job.id);
      this.kick();
    }
  }

  private async progress(jobId: string, done: number, total: number, step: string) {
    await this.ctx.db.update(aiJobs).set({ progress: { done, total, step }, updatedAt: new Date() }).where(eq(aiJobs.id, jobId));
  }

  /** One model call with retries on rate limits. */
  private async call(userId: string, ai: Awaited<ReturnType<typeof resolveProvider>>, req: Omit<ChatRequest, 'model' | 'maxTokens'>, signal: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
      await pace(this.ctx, userId, signal);
      try {
        return (await complete(ai.adapter, { ...req, model: ai.model, maxTokens: ai.maxTokens, signal })).text;
      } catch (err) {
        if (err instanceof AiError && err.code === 'rate_limited' && attempt < 3) {
          await sleep(err.retryAfterMs ?? 15_000 * (attempt + 1), signal);
          continue;
        }
        throw err;
      }
    }
  }

  // ---------------------------------------------------------------- the knowledge crawl

  private async crawl(job: Job, signal: AbortSignal) {
    const { db } = this.ctx;
    const params = job.params as { force?: boolean; providerId?: string; model?: string };
    const resolved = await resolveProvider(this.ctx, job.userId, 'crawl', params.providerId, params.model);
    const reply = Math.min(resolved.maxTokens, CRAWL_REPLY);
    const ai = { ...resolved, maxTokens: reply, budget: promptRoom(resolved.provider.contextTokens, reply) };
    const [book] = await db.select().from(books).where(eq(books.id, job.bookId));
    if (!book) throw new AiError('The book was deleted.');
    const outline = await bookOutline(db, book.id);
    const nodes = await db.select().from(knowledgeNodes).where(eq(knowledgeNodes.bookId, book.id));
    const byRef = new Map(nodes.map((n) => [`${n.kind}:${n.refId}`, n]));
    const redo = (n: (typeof nodes)[number] | undefined, hash: string) => !n || n.sourceHash !== hash || (params.force && !n.edited);
    const upsert = async (kind: 'book' | 'chapter' | 'scene', refId: string, values: { summary: string; facts?: Facts; sourceHash: string }) => {
      const [row] = await db
        .insert(knowledgeNodes)
        .values({ bookId: book.id, kind, refId, summary: values.summary, facts: values.facts ?? {}, sourceHash: values.sourceHash, model: ai.model })
        .onConflictDoUpdate({
          target: [knowledgeNodes.bookId, knowledgeNodes.kind, knowledgeNodes.refId],
          set: { summary: values.summary, facts: values.facts ?? {}, sourceHash: values.sourceHash, model: ai.model, edited: false, updatedAt: new Date() },
        })
        .returning();
      byRef.set(`${kind}:${refId}`, row!);
    };

    const sceneHash = (s: { title: string; contentMd: string }) => sha256(`${s.title}\n${s.contentMd}`);
    const scenesTodo = outline.flatMap((c) => c.scenes).filter((s) => redo(byRef.get(`scene:${s.id}`), sceneHash(s)));
    // Work out which chapters will change once those scenes are redone.
    const total = scenesTodo.length + outline.length + 1;
    let done = 0;
    const processed: { sceneId: string; facts: Facts }[] = [];

    for (const s of scenesTodo) {
      signal.throwIfAborted();
      await this.progress(job.id, done, total, `Reading “${s.title}”`);
      const hash = sceneHash(s);
      if (s.contentMd.trim().split(/\s+/).length < 15) {
        await upsert('scene', s.id, { summary: '', sourceHash: hash });
      } else {
        const { summary, facts } = await this.extractScene(job.userId, ai, s.title, s.contentMd, signal);
        await upsert('scene', s.id, { summary, facts, sourceHash: hash });
        processed.push({ sceneId: s.id, facts });
      }
      done++;
    }

    const chapterHashes: string[] = [];
    let chaptersRedone = 0;
    for (const [i, c] of outline.entries()) {
      signal.throwIfAborted();
      const hash = sha256(c.title + c.scenes.map((s) => byRef.get(`scene:${s.id}`)?.sourceHash ?? '').join('|'));
      chapterHashes.push(hash);
      if (redo(byRef.get(`chapter:${c.id}`), hash)) {
        await this.progress(job.id, done, total, `Summarizing chapter ${i + 1}`);
        const parts = c.scenes.map((s) => [s.title, byRef.get(`scene:${s.id}`)?.summary ?? ''] as const).filter(([, sum]) => sum);
        const summary = parts.length
          ? await this.rollup(job.userId, ai, `Write a one-paragraph summary of chapter "${c.title}" from these scene summaries, in order:\n\n${parts.map(([t, sum]) => `${t}: ${sum}`).join('\n')}`, signal)
          : '';
        await upsert('chapter', c.id, { summary, sourceHash: hash });
        chaptersRedone++;
      }
      done++;
    }

    const bookHash = sha256(chapterHashes.join('|'));
    if (redo(byRef.get(`book:${book.id}`), bookHash)) {
      signal.throwIfAborted();
      await this.progress(job.id, done, total, 'Summarizing the book');
      const parts = outline.map((c, i) => [`Chapter ${i + 1}, ${c.title}`, byRef.get(`chapter:${c.id}`)?.summary ?? ''] as const).filter(([, sum]) => sum);
      const summary = parts.length
        ? await this.rollup(
            job.userId,
            ai,
            `Write a summary of the book "${book.title}" so far in two or three paragraphs, covering the main characters and the main line of events. Use only these chapter summaries, in order:\n\n${parts.map(([t, sum]) => `${t}: ${sum}`).join('\n')}`,
            signal,
          )
        : '';
      await upsert('book', book.id, { summary, sourceHash: bookHash });
    }
    done = total;
    await this.progress(job.id, done, total, 'Updating codex suggestions');

    // Drop nodes for chapters and scenes that no longer exist.
    const liveIds = [book.id, ...outline.map((c) => c.id), ...outline.flatMap((c) => c.scenes.map((s) => s.id))];
    await db.delete(knowledgeNodes).where(and(eq(knowledgeNodes.bookId, book.id), notInArray(knowledgeNodes.refId, liveIds)));

    const suggestions = await this.suggest(book.id, processed);
    return { scenes: processed.length, chapters: chaptersRedone, suggestions };
  }

  private async extractScene(userId: string, ai: Awaited<ReturnType<typeof resolveProvider>>, title: string, text: string, signal: AbortSignal) {
    // Long scenes are read in pieces that fit the model, then the pieces are merged.
    const room = Math.max(2000, (ai.budget - estimateTokens(EXTRACT_SYSTEM + EXTRACT_PROMPT(title, '', { n: 1, of: 2, before: 'x'.repeat(1500) })) - 200) * 4);
    const chunks: string[] = [];
    let cur = '';
    for (const para of text.split(/\n\s*\n/)) {
      if (cur && cur.length + para.length > room) {
        chunks.push(cur);
        cur = '';
      }
      cur += (cur ? '\n\n' : '') + para.slice(0, room);
    }
    if (cur) chunks.push(cur);
    const facts: Required<Facts> = { characters: [], places: [], items: [], events: [], relationships: [] };
    const summaries: string[] = [];
    for (const [i, chunk] of chunks.entries()) {
      let parsed: Record<string, unknown> | null = null;
      // Each later piece is told what came before, so the model doesn't guess at the setup.
      const part = chunks.length > 1 ? { n: i + 1, of: chunks.length, before: summaries.join(' ').slice(-1500) } : undefined;
      for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
        const reply = await this.call(userId, ai, { system: EXTRACT_SYSTEM, json: true, messages: [{ role: 'user', content: EXTRACT_PROMPT(title, chunk, part) }] }, signal);
        parsed = parseJsonReply(reply);
      }
      if (!parsed) throw new AiError(`The model did not return usable JSON for “${title}”. A larger model may work better.`, 'bad_json');
      if (typeof parsed.summary === 'string') summaries.push(parsed.summary.trim());
      const named = (v: unknown) =>
        (Array.isArray(v) ? v : [])
          .map((x) => (typeof x === 'string' ? { name: x } : (x as { name?: unknown; notes?: unknown })))
          .filter((x): x is { name: string; notes?: string } => typeof x?.name === 'string' && x.name.trim().length > 0 && x.name.length <= 120)
          .map((x) => ({ name: x.name.trim(), notes: typeof x.notes === 'string' ? x.notes.trim().slice(0, 1000) : '' }));
      facts.characters.push(...named(parsed.characters));
      facts.places.push(...named(parsed.places));
      facts.items.push(...named(parsed.items));
      facts.events.push(...(Array.isArray(parsed.events) ? parsed.events.filter((e): e is string => typeof e === 'string').map((e) => e.slice(0, 500)) : []));
      facts.relationships.push(
        ...(Array.isArray(parsed.relationships) ? parsed.relationships : [])
          .filter((r): r is { a: string; b: string; relation: string } => typeof r?.a === 'string' && typeof r?.b === 'string' && typeof r?.relation === 'string')
          .map((r) => ({ a: r.a.slice(0, 120), b: r.b.slice(0, 120), relation: r.relation.slice(0, 300) })),
      );
    }
    const summary = summaries.length > 1 ? await this.rollup(userId, ai, `These are summaries of consecutive parts of the scene "${title}", in order. Combine them into one summary of 2 to 4 sentences:\n\n${summaries.map((x, i) => `Part ${i + 1}: ${x}`).join('\n')}`, signal) : (summaries[0] ?? '');
    return { summary, facts };
  }

  private async rollup(userId: string, ai: Awaited<ReturnType<typeof resolveProvider>>, prompt: string, signal: AbortSignal) {
    const max = ai.budget * 4;
    const text = prompt.length > max ? `${prompt.slice(0, max)} […]` : prompt;
    return (await this.call(userId, ai, { system: ROLLUP_SYSTEM, messages: [{ role: 'user', content: text }] }, signal)).trim();
  }

  /** Turns names found in scenes into codex suggestions: new entries to create, or notes to add to existing ones. */
  private async suggest(bookId: string, processed: { sceneId: string; facts: Facts }[]) {
    if (!processed.length) return 0;
    const { db } = this.ctx;
    const ents = await db
      .select({ id: entities.id, name: entities.name, aliases: entities.aliases, typeKey: entityTypes.key })
      .from(entities)
      .innerJoin(entityTypes, eq(entityTypes.id, entities.typeId))
      .where(eq(entities.bookId, bookId));
    const match = (name: string) => {
      const k = norm(name);
      return (
        ents.find((e) => [e.name, ...e.aliases].some((n) => norm(n) === k)) ??
        ents.find((e) => norm(e.name).split(/\s+/)[0] === k || norm(e.name).startsWith(`${k} `) || k.startsWith(`${norm(e.name)} `))
      );
    };
    type Acc = { name: string; typeKey: string; entityId: string | null; details: { sceneId: string; text: string }[] };
    const acc = new Map<string, Acc>();
    for (const { sceneId, facts } of processed) {
      for (const [list, typeKey] of [
        [facts.characters, 'character'],
        [facts.places, 'location'],
        [facts.items, 'item'],
      ] as const) {
        for (const f of list ?? []) {
          const e = match(f.name);
          const key = e ? `entity:${e.id}` : norm(f.name);
          const a = acc.get(key) ?? { name: e?.name ?? f.name, typeKey: e?.typeKey ?? typeKey, entityId: e?.id ?? null, details: [] };
          const text = f.notes?.trim();
          if (text && !a.details.some((d) => d.sceneId === sceneId && d.text === text)) a.details.push({ sceneId, text });
          acc.set(key, a);
        }
      }
    }
    let n = 0;
    const seenScenes = new Set(processed.map((p) => p.sceneId));
    for (const [nameKey, a] of acc) {
      if (a.entityId && !a.details.length) continue;
      const [existing] = await db.select().from(aiSuggestions).where(and(eq(aiSuggestions.bookId, bookId), eq(aiSuggestions.nameKey, nameKey)));
      if (existing?.status === 'dismissed') continue;
      const details = existing?.status === 'pending' ? [...existing.details.filter((d) => !seenScenes.has(d.sceneId)), ...a.details] : a.details;
      const values = { action: a.entityId ? ('update' as const) : ('create' as const), entityId: a.entityId, typeKey: a.typeKey, name: a.name, details: details.slice(-40), status: 'pending' as const, updatedAt: new Date() };
      await db
        .insert(aiSuggestions)
        .values({ bookId, nameKey, ...values })
        .onConflictDoUpdate({ target: [aiSuggestions.bookId, aiSuggestions.nameKey], set: values });
      n++;
    }
    return n;
  }
}

export const activeJobFilter = (bookId: string) => and(eq(aiJobs.bookId, bookId), inArray(aiJobs.status, ['queued', 'running']));

