import { and, asc, count, eq, gt, inArray, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { beats, chapters, links, notes, plans, plotlines, timelineEvents, type Beat } from '../db/schema.js';
import { requireBook, touchBook, type BookRole } from '../lib/access.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { deleteLinksFor, describe } from '../lib/planning.js';
import { templateByKey } from '../lib/templates.js';
import { requireAuth } from '../plugins/auth.js';

const id = z.string().uuid();
const params = z.object({ id });
const title = z.string().trim().min(1, 'Title is required.').max(200);
const notesMd = z.string().max(100_000);
const pct = z.number().min(0).max(100).nullable();
export const PLOT_COLORS = ['accent', 'blue', 'green', 'purple', 'pink', 'amber', 'teal', 'slate'] as const;

export function beatView(b: Beat) {
  return { id: b.id, key: b.key, title: b.title, description: b.description, notesMd: b.notesMd, targetPct: b.targetPct, position: b.position };
}

export async function planRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const auth = { preHandler: requireAuth() };

  const loadPlan = async (req: FastifyRequest, planId: string, min: BookRole = 'viewer') => {
    const [p] = await db.select().from(plans).where(eq(plans.id, planId));
    if (!p) throw notFound('Plan not found.');
    return { plan: p, ...(await requireBook(db, req, p.bookId, min)) };
  };
  const loadBeat = async (req: FastifyRequest, beatId: string, min: BookRole = 'viewer') => {
    const [b] = await db.select().from(beats).where(eq(beats.id, beatId));
    if (!b) throw notFound('Beat not found.');
    return { beat: b, ...(await requireBook(db, req, b.bookId, min)) };
  };

  const planList = async (bookId: string) => {
    const ps = await db.select().from(plans).where(eq(plans.bookId, bookId)).orderBy(asc(plans.position), asc(plans.createdAt));
    const bs = await db.select().from(beats).where(eq(beats.bookId, bookId)).orderBy(asc(beats.position));
    // Scenes and chapters each beat is linked to.
    const beatIds = bs.map((b) => b.id);
    const ls = beatIds.length
      ? await db
          .select()
          .from(links)
          .where(and(eq(links.bookId, bookId), or(inArray(links.fromId, beatIds), inArray(links.toId, beatIds))))
      : [];
    const pairs = ls.map((l) => (beatIds.includes(l.fromId) ? { beat: l.fromId, kind: l.toKind, id: l.toId, linkId: l.id } : { beat: l.toId, kind: l.fromKind, id: l.fromId, linkId: l.id }));
    const info = await describe(db, bookId, pairs);
    return ps.map((p) => ({
      id: p.id,
      templateKey: p.templateKey,
      title: p.title,
      data: p.data,
      beats: bs
        .filter((b) => b.planId === p.id)
        .map((b) => ({
          ...beatView(b),
          links: pairs.flatMap((x) => {
            const o = x.beat === b.id ? info.get(`${x.kind}:${x.id}`) : undefined;
            return o ? [{ linkId: x.linkId, ...o }] : [];
          }),
        })),
    }));
  };

  app.get('/api/books/:id/plans', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id);
    return { plans: await planList(book.id) };
  });

  app.post('/api/books/:id/plans', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id, 'editor');
    const input = z.object({ templateKey: z.string().max(60), title: title.optional() }).parse(req.body);
    const tpl = input.templateKey === 'custom' ? null : templateByKey(input.templateKey);
    if (input.templateKey !== 'custom' && !tpl) throw badRequest('Unknown planning method.', 'bad_template');
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(plans).where(eq(plans.bookId, book.id));
    if (n >= 30) throw badRequest('A book can have up to 30 plans.', 'limit');
    const plan = await db.transaction(async (tx) => {
      const [p] = await tx
        .insert(plans)
        .values({ bookId: book.id, templateKey: input.templateKey, title: input.title ?? tpl?.name ?? 'Custom beats', position: n, data: tpl?.shape === 'steps' ? { steps: {} } : {} })
        .returning();
      if (tpl?.shape === 'beats') {
        await tx
          .insert(beats)
          .values(tpl.beats.map((bt, i) => ({ planId: p!.id, bookId: book.id, key: bt.key, position: i, title: bt.title, description: bt.description, targetPct: bt.pct ?? null })));
      }
      return p!;
    });
    await touchBook(db, book.id);
    return { plan: (await planList(book.id)).find((p) => p.id === plan.id) };
  });

  app.patch('/api/plans/:id', auth, async (req) => {
    const { plan } = await loadPlan(req, params.parse(req.params).id, 'editor');
    const input = z.object({ title, steps: z.record(z.string().max(60), z.string().max(200_000)) }).partial().parse(req.body);
    const data = input.steps ? { ...(plan.data as object), steps: { ...((plan.data as { steps?: object }).steps ?? {}), ...input.steps } } : plan.data;
    const [p] = await db
      .update(plans)
      .set({ ...(input.title ? { title: input.title } : {}), data, updatedAt: new Date() })
      .where(eq(plans.id, plan.id))
      .returning();
    return { plan: { id: p!.id, title: p!.title, data: p!.data } };
  });

  app.delete('/api/plans/:id', auth, async (req) => {
    const { plan } = await loadPlan(req, params.parse(req.params).id, 'editor');
    await db.transaction(async (tx) => {
      const ids = (await tx.select({ id: beats.id }).from(beats).where(eq(beats.planId, plan.id))).map((b) => b.id);
      await deleteLinksFor(tx, ids);
      await tx.delete(plans).where(eq(plans.id, plan.id));
    });
    return { ok: true };
  });

  app.put('/api/books/:id/plans/order', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id, 'editor');
    const { ids } = z.object({ ids: z.array(id).max(100) }).parse(req.body);
    await db.transaction(async (tx) => {
      for (const [i, pid] of ids.entries()) await tx.update(plans).set({ position: i }).where(and(eq(plans.id, pid), eq(plans.bookId, book.id)));
    });
    return { ok: true };
  });

  // ---- Beats ----
  app.post('/api/plans/:id/beats', auth, async (req) => {
    const { plan } = await loadPlan(req, params.parse(req.params).id, 'editor');
    const input = z.object({ title: title.optional(), afterId: id.optional(), targetPct: pct.optional() }).parse(req.body ?? {});
    const beat = await db.transaction(async (tx) => {
      let position = 0;
      if (input.afterId) {
        const [after] = await tx.select().from(beats).where(and(eq(beats.id, input.afterId), eq(beats.planId, plan.id)));
        if (!after) throw notFound('Beat not found.');
        position = after.position + 1;
        await tx
          .update(beats)
          .set({ position: sql`${beats.position} + 1` })
          .where(and(eq(beats.planId, plan.id), gt(beats.position, after.position)));
      } else {
        const [m] = await tx.select({ max: sql<number>`coalesce(max(${beats.position}), -1)` }).from(beats).where(eq(beats.planId, plan.id));
        position = Number(m?.max ?? -1) + 1;
      }
      const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(beats).where(eq(beats.planId, plan.id));
      if (n >= 300) throw badRequest('A plan can have up to 300 beats.', 'limit');
      const [b] = await tx
        .insert(beats)
        .values({ planId: plan.id, bookId: plan.bookId, position, title: input.title ?? 'New beat', targetPct: input.targetPct ?? null })
        .returning();
      return b!;
    });
    return { beat: { ...beatView(beat), links: [] } };
  });

  app.patch('/api/beats/:id', auth, async (req) => {
    const { beat } = await loadBeat(req, params.parse(req.params).id, 'editor');
    const input = z.object({ title, description: z.string().max(2000), notesMd, targetPct: pct }).partial().parse(req.body);
    const [b] = await db.update(beats).set({ ...input, updatedAt: new Date() }).where(eq(beats.id, beat.id)).returning();
    return { beat: beatView(b!) };
  });

  app.delete('/api/beats/:id', auth, async (req) => {
    const { beat } = await loadBeat(req, params.parse(req.params).id, 'editor');
    await db.transaction(async (tx) => {
      await deleteLinksFor(tx, [beat.id]);
      await tx.delete(beats).where(eq(beats.id, beat.id));
    });
    return { ok: true };
  });

  app.put('/api/plans/:id/beats/order', auth, async (req) => {
    const { plan } = await loadPlan(req, params.parse(req.params).id, 'editor');
    const { ids } = z.object({ ids: z.array(id).max(300) }).parse(req.body);
    const existing = (await db.select({ id: beats.id }).from(beats).where(eq(beats.planId, plan.id))).map((b) => b.id);
    if (ids.length !== existing.length || !ids.every((x) => existing.includes(x))) throw conflict('The beats changed. Reload and try again.', 'beats_changed');
    await db.transaction(async (tx) => {
      for (const [i, bid] of ids.entries()) await tx.update(beats).set({ position: i }).where(eq(beats.id, bid));
    });
    return { ok: true };
  });

  // ---- Timeline ----
  const timeline = async (bookId: string) => ({
    plotlines: await db.select().from(plotlines).where(eq(plotlines.bookId, bookId)).orderBy(asc(plotlines.position)),
    events: (await db.select().from(timelineEvents).where(eq(timelineEvents.bookId, bookId)).orderBy(asc(timelineEvents.position), asc(timelineEvents.updatedAt))).map(
      (e) => ({ id: e.id, plotlineId: e.plotlineId, chapterId: e.chapterId, title: e.title, notesMd: e.notesMd, storyDate: e.storyDate, position: e.position }),
    ),
  });
  const checkChapter = async (bookId: string, chapterId: string | null | undefined) => {
    if (!chapterId) return;
    const [c] = await db.select({ id: chapters.id }).from(chapters).where(and(eq(chapters.id, chapterId), eq(chapters.bookId, bookId)));
    if (!c) throw badRequest('That chapter is not in this book.', 'bad_chapter');
  };
  const checkPlotline = async (bookId: string, plotlineId: string) => {
    const [p] = await db.select({ id: plotlines.id }).from(plotlines).where(and(eq(plotlines.id, plotlineId), eq(plotlines.bookId, bookId)));
    if (!p) throw badRequest('That plotline is not in this book.', 'bad_plotline');
  };

  app.get('/api/books/:id/timeline', auth, async (req) => {
    const { book, role } = await requireBook(db, req, params.parse(req.params).id);
    const t = await timeline(book.id);
    if (!t.plotlines.length && role !== 'viewer') {
      await db.insert(plotlines).values({ bookId: book.id, title: 'Main plot', position: 0 });
      return timeline(book.id);
    }
    return t;
  });

  app.post('/api/books/:id/plotlines', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id, 'editor');
    const input = z.object({ title, color: z.enum(PLOT_COLORS).optional() }).parse(req.body);
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(plotlines).where(eq(plotlines.bookId, book.id));
    if (n >= 50) throw badRequest('A book can have up to 50 plotlines.', 'limit');
    const [p] = await db
      .insert(plotlines)
      .values({ bookId: book.id, title: input.title, color: input.color ?? PLOT_COLORS[n % PLOT_COLORS.length]!, position: n })
      .returning();
    return { plotline: p };
  });

  const loadPlotline = async (req: FastifyRequest, plId: string) => {
    const [p] = await db.select().from(plotlines).where(eq(plotlines.id, plId));
    if (!p) throw notFound('Plotline not found.');
    await requireBook(db, req, p.bookId, 'editor');
    return p;
  };
  app.patch('/api/plotlines/:id', auth, async (req) => {
    const p = await loadPlotline(req, params.parse(req.params).id);
    const input = z.object({ title, color: z.enum(PLOT_COLORS) }).partial().parse(req.body);
    const [u] = await db.update(plotlines).set(input).where(eq(plotlines.id, p.id)).returning();
    return { plotline: u };
  });
  app.delete('/api/plotlines/:id', auth, async (req) => {
    const p = await loadPlotline(req, params.parse(req.params).id);
    await db.transaction(async (tx) => {
      const ids = (await tx.select({ id: timelineEvents.id }).from(timelineEvents).where(eq(timelineEvents.plotlineId, p.id))).map((e) => e.id);
      await deleteLinksFor(tx, ids);
      await tx.delete(plotlines).where(eq(plotlines.id, p.id));
    });
    return { ok: true };
  });
  app.put('/api/books/:id/plotlines/order', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id, 'editor');
    const { ids } = z.object({ ids: z.array(id).max(50) }).parse(req.body);
    await db.transaction(async (tx) => {
      for (const [i, pid] of ids.entries()) await tx.update(plotlines).set({ position: i }).where(and(eq(plotlines.id, pid), eq(plotlines.bookId, book.id)));
    });
    return { ok: true };
  });

  const eventInput = z.object({
    plotlineId: id,
    chapterId: id.nullable(),
    title,
    notesMd,
    storyDate: z.string().trim().max(100),
  });
  app.post('/api/books/:id/events', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id, 'editor');
    const input = eventInput.partial({ chapterId: true, notesMd: true, storyDate: true }).parse(req.body);
    await checkPlotline(book.id, input.plotlineId);
    await checkChapter(book.id, input.chapterId);
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(timelineEvents).where(eq(timelineEvents.bookId, book.id));
    if (n >= 10_000) throw badRequest('This timeline is full.', 'limit');
    const [m] = await db
      .select({ max: sql<number>`coalesce(max(${timelineEvents.position}), -1)` })
      .from(timelineEvents)
      .where(eq(timelineEvents.plotlineId, input.plotlineId));
    const [e] = await db
      .insert(timelineEvents)
      .values({ bookId: book.id, ...input, chapterId: input.chapterId ?? null, position: Number(m?.max ?? -1) + 1 })
      .returning();
    return { event: e };
  });

  const loadEvent = async (req: FastifyRequest, evId: string) => {
    const [e] = await db.select().from(timelineEvents).where(eq(timelineEvents.id, evId));
    if (!e) throw notFound('Timeline card not found.');
    await requireBook(db, req, e.bookId, 'editor');
    return e;
  };
  app.patch('/api/events/:id', auth, async (req) => {
    const e = await loadEvent(req, params.parse(req.params).id);
    const input = eventInput.partial().parse(req.body);
    if (input.plotlineId) await checkPlotline(e.bookId, input.plotlineId);
    await checkChapter(e.bookId, input.chapterId);
    const [u] = await db.update(timelineEvents).set({ ...input, updatedAt: new Date() }).where(eq(timelineEvents.id, e.id)).returning();
    return { event: u };
  });
  app.delete('/api/events/:id', auth, async (req) => {
    const e = await loadEvent(req, params.parse(req.params).id);
    await deleteLinksFor(db, [e.id]);
    await db.delete(timelineEvents).where(eq(timelineEvents.id, e.id));
    return { ok: true };
  });

  /** Put cards into one grid cell in this order (used for drag and drop). */
  app.put('/api/books/:id/timeline/cell', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id, 'editor');
    const input = z.object({ plotlineId: id, chapterId: id.nullable(), ids: z.array(id).max(1000) }).parse(req.body);
    await checkPlotline(book.id, input.plotlineId);
    await checkChapter(book.id, input.chapterId);
    await db.transaction(async (tx) => {
      for (const [i, eid] of input.ids.entries())
        await tx
          .update(timelineEvents)
          .set({ plotlineId: input.plotlineId, chapterId: input.chapterId, position: i, updatedAt: new Date() })
          .where(and(eq(timelineEvents.id, eid), eq(timelineEvents.bookId, book.id)));
    });
    return timeline(book.id);
  });

  // ---- Notes ----
  const noteBody = z.object({ title, contentMd: notesMd, tags: z.array(z.string().trim().min(1).max(40)).max(30) });
  const loadNote = async (req: FastifyRequest, noteId: string, min: BookRole = 'viewer') => {
    const [n] = await db.select().from(notes).where(eq(notes.id, noteId));
    if (!n) throw notFound('Note not found.');
    await requireBook(db, req, n.bookId, min);
    return n;
  };
  const noteView = (n: typeof notes.$inferSelect) => ({ id: n.id, title: n.title, contentMd: n.contentMd, tags: n.tags, updatedAt: n.updatedAt.toISOString() });

  app.get('/api/books/:id/notes', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id);
    const rows = await db.select().from(notes).where(eq(notes.bookId, book.id)).orderBy(sql`${notes.updatedAt} desc`);
    return { notes: rows.map((n) => ({ ...noteView(n), contentMd: undefined, excerpt: n.contentMd.slice(0, 200) })) };
  });
  app.post('/api/books/:id/notes', auth, async (req) => {
    const { book } = await requireBook(db, req, params.parse(req.params).id, 'editor');
    const input = noteBody.partial({ contentMd: true, tags: true }).parse(req.body);
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(notes).where(eq(notes.bookId, book.id));
    if (n >= 5000) throw badRequest('A book can have up to 5,000 notes.', 'limit');
    const [row] = await db.insert(notes).values({ bookId: book.id, ...input }).returning();
    return { note: noteView(row!) };
  });
  app.get('/api/notes/:id', auth, async (req) => {
    const n = await loadNote(req, params.parse(req.params).id);
    return { note: noteView(n) };
  });
  app.patch('/api/notes/:id', { ...auth, bodyLimit: 1024 * 1024 }, async (req) => {
    const n = await loadNote(req, params.parse(req.params).id, 'editor');
    const input = noteBody.partial().parse(req.body);
    const [u] = await db.update(notes).set({ ...input, updatedAt: new Date() }).where(eq(notes.id, n.id)).returning();
    return { note: noteView(u!) };
  });
  app.delete('/api/notes/:id', auth, async (req) => {
    const n = await loadNote(req, params.parse(req.params).id, 'editor');
    await deleteLinksFor(db, [n.id]);
    await db.delete(notes).where(eq(notes.id, n.id));
    return { ok: true };
  });
}
