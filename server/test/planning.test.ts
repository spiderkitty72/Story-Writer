import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stripWikilinks } from '../src/lib/planning.js';
import { PLAN_TEMPLATES } from '../src/lib/templates.js';
import { Client, makeApp, setupAdmin } from './helpers.js';

let t: Awaited<ReturnType<typeof makeApp>>;
let admin: Client;
let alice: Client;
let bob: Client;
let bookId: string;
let ch1: string;
let s1: string;

async function makeUser(username: string) {
  const r = await admin.post('/api/admin/users', { username, displayName: username });
  const c = new Client(t.app);
  await c.post('/api/auth/login', { login: username, password: r.body.temporaryPassword });
  await c.post('/api/auth/password', { currentPassword: r.body.temporaryPassword, newPassword: `a long passphrase for ${username.length} users` });
  return c;
}

// 1x1 transparent PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const upload = (c: Client, url: string, body: Buffer, type: string) =>
  t.app.inject({ method: 'POST', url, payload: body, headers: { 'content-type': type, 'x-requested-with': 'StoryWriter', cookie: c.cookie, 'x-csrf-token': c.csrf } });

beforeAll(async () => {
  t = await makeApp();
  admin = await setupAdmin(t.app);
  alice = await makeUser('alice');
  bob = await makeUser('bob');
  bookId = (await alice.post('/api/books', { title: 'Planning Book' })).body.book.id;
  const b = await alice.get(`/api/books/${bookId}`);
  ch1 = b.body.chapters[0].id;
  s1 = b.body.chapters[0].scenes[0].id;
});
afterAll(async () => t.close());

describe('wikilinks', () => {
  it('strips [[links]] to plain text for export', () => {
    expect(stripWikilinks('Ask [[Mara Vell]] about [[Mara Vell|her sister]].')).toBe('Ask Mara Vell about her sister.');
  });
});

describe('codex', () => {
  let types: { id: string; key: string }[];
  let mara: string;
  let harbor: string;

  it('gives every book the default entry types', async () => {
    const r = await alice.get(`/api/books/${bookId}/codex`);
    expect(r.status).toBe(200);
    types = r.body.types;
    expect(types.map((x) => x.key)).toEqual(['character', 'location', 'item', 'faction', 'culture', 'system', 'lore']);
    expect(r.body.entities).toEqual([]);
  });

  it('creates and edits entries', async () => {
    const character = types.find((x) => x.key === 'character')!.id;
    const r = await alice.post(`/api/books/${bookId}/entities`, { typeId: character, name: 'Mara Vell', aliases: ['Mara'], fields: { role: 'Protagonist' } });
    expect(r.status).toBe(200);
    mara = r.body.entity.id;
    const p = await alice.patch(`/api/entities/${mara}`, { fields: { goal: 'Find her sister' }, summary: 'A harbor pilot.' });
    expect(p.body.entity.fields).toEqual({ role: 'Protagonist', goal: 'Find her sister' });
    harbor = (await alice.post(`/api/books/${bookId}/entities`, { typeId: types.find((x) => x.key === 'location')!.id, name: 'Greyhaven Harbor' })).body.entity.id;
  });

  it('keeps the codex private and read-only for viewers', async () => {
    expect((await bob.get(`/api/books/${bookId}/codex`)).status).toBe(404);
    expect((await bob.get(`/api/entities/${mara}`)).status).toBe(404);
    await alice.post(`/api/books/${bookId}/members`, { username: 'bob', role: 'viewer' });
    expect((await bob.get(`/api/entities/${mara}`)).status).toBe(200);
    expect((await bob.patch(`/api/entities/${mara}`, { name: 'Hacked' })).status).toBe(403);
    expect((await bob.post(`/api/books/${bookId}/entities`, { typeId: types[0]!.id, name: 'X' })).status).toBe(403);
  });

  it('finds [[mentions]] by name or alias, plus point of view', async () => {
    const scene = (await alice.get(`/api/scenes/${s1}`)).body.scene;
    await alice.patch(`/api/scenes/${s1}`, { contentMd: '[[Mara]] walked to [[Greyhaven Harbor|the harbor]]. [[mara vell]] waited.', baseVersion: scene.version });
    const s2 = (await alice.post(`/api/chapters/${ch1}/scenes`, {})).body.scene.id;
    await alice.patch(`/api/scenes/${s2}`, { povEntityId: mara });
    const r = await alice.get(`/api/entities/${mara}`);
    expect(r.body.mentions).toEqual([
      expect.objectContaining({ sceneId: s1, count: 2, pov: false }),
      expect.objectContaining({ sceneId: s2, count: 0, pov: true }),
    ]);
    expect((await alice.get(`/api/entities/${harbor}`)).body.mentions).toHaveLength(1);
    expect((await alice.get(`/api/scenes/${s2}`)).body.scene.povEntityId).toBe(mara);
  });

  it('rejects a point of view from another book', async () => {
    const other = (await alice.post('/api/books', { title: 'Other' })).body.book.id;
    const ot = (await alice.get(`/api/books/${other}/codex`)).body.types[0].id;
    const stranger = (await alice.post(`/api/books/${other}/entities`, { typeId: ot, name: 'Stranger' })).body.entity.id;
    expect((await alice.patch(`/api/scenes/${s1}`, { povEntityId: stranger })).status).toBe(400);
  });

  it('links entries both ways with a label', async () => {
    const r = await alice.post(`/api/books/${bookId}/links`, { fromKind: 'entity', fromId: mara, toKind: 'entity', toId: harbor, label: 'works at' });
    expect(r.status).toBe(200);
    // The same pair the other way round updates the one link.
    await alice.post(`/api/books/${bookId}/links`, { fromKind: 'entity', fromId: harbor, toKind: 'entity', toId: mara, label: 'employs' });
    const l = (await alice.get(`/api/entities/${mara}`)).body.links;
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ label: 'employs', other: { kind: 'entity', id: harbor, title: 'Greyhaven Harbor', sub: 'Location' } });
    expect((await alice.get(`/api/books/${bookId}/links?item=${harbor}`)).body.links).toHaveLength(1);
  });

  it('refuses links to things in other books', async () => {
    const other = (await alice.post('/api/books', { title: 'Elsewhere' })).body.book;
    const otherScene = (await alice.get(`/api/books/${other.id}`)).body.chapters[0].scenes[0].id;
    expect((await alice.post(`/api/books/${bookId}/links`, { fromKind: 'entity', fromId: mara, toKind: 'scene', toId: otherScene })).status).toBe(400);
  });

  it('stores pictures safely', async () => {
    const bad = await upload(alice, `/api/books/${bookId}/assets`, Buffer.from('<svg onload=alert(1)>'), 'image/png');
    expect(bad.statusCode).toBe(400);
    const ok = await upload(alice, `/api/books/${bookId}/assets`, PNG, 'image/png');
    expect(ok.statusCode).toBe(200);
    const assetId = ok.json().asset.id;
    await alice.patch(`/api/entities/${mara}`, { imageId: assetId });
    const img = await t.app.inject({ method: 'GET', url: `/api/assets/${assetId}`, headers: { cookie: alice.cookie } });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(String(img.headers['content-security-policy'])).toContain('sandbox');
    const stranger = await makeUser('carol');
    expect((await t.app.inject({ method: 'GET', url: `/api/assets/${assetId}`, headers: { cookie: stranger.cookie } })).statusCode).toBe(404);
  });

  it('custom types: add fields, and refuse deleting a type that has entries', async () => {
    const r = await alice.post(`/api/books/${bookId}/entity-types`, { name: 'Ship', fields: [{ key: 'class', label: 'Class', kind: 'text' }] });
    expect(r.status).toBe(200);
    const dup = await alice.patch(`/api/entity-types/${r.body.type.id}`, { fields: [{ key: 'a', label: 'A', kind: 'text' }, { key: 'a', label: 'B', kind: 'text' }] });
    expect(dup.status).toBe(400);
    await alice.post(`/api/books/${bookId}/entities`, { typeId: r.body.type.id, name: 'The Gull' });
    expect((await alice.del(`/api/entity-types/${r.body.type.id}`)).status).toBe(400);
  });
});

describe('planning methods', () => {
  it('offers all ten methods', async () => {
    const r = await alice.get('/api/plan-templates');
    expect(r.body.plans).toHaveLength(10);
    expect(r.body.plans.map((p: { shape: string }) => p.shape)).toContain('scene_fields');
  });

  it('creates every method and runs several side by side', async () => {
    for (const tpl of PLAN_TEMPLATES) {
      const r = await alice.post(`/api/books/${bookId}/plans`, { templateKey: tpl.key });
      expect(r.status).toBe(200);
      expect(r.body.plan.beats).toHaveLength(tpl.shape === 'beats' ? tpl.beats.length : 0);
    }
    expect((await alice.get(`/api/books/${bookId}/plans`)).body.plans).toHaveLength(10);
    expect((await alice.post(`/api/books/${bookId}/plans`, { templateKey: 'nope' })).status).toBe(400);
  });

  it('links beats to scenes, edits and reorders beats', async () => {
    const plans = (await alice.get(`/api/books/${bookId}/plans`)).body.plans;
    const stc = plans.find((p: { templateKey: string }) => p.templateKey === 'save-the-cat');
    expect(stc.beats[3]).toMatchObject({ title: 'Catalyst', targetPct: 10 });
    const catalyst = stc.beats[3].id;
    await alice.post(`/api/books/${bookId}/links`, { fromKind: 'beat', fromId: catalyst, toKind: 'scene', toId: s1 });
    await alice.patch(`/api/beats/${catalyst}`, { notesMd: 'The letter arrives.' });
    const again = (await alice.get(`/api/books/${bookId}/plans`)).body.plans.find((p: { id: string }) => p.id === stc.id);
    expect(again.beats[3].links).toEqual([expect.objectContaining({ kind: 'scene', id: s1 })]);
    expect(again.beats[3].notesMd).toBe('The letter arrives.');
    // Scene side sees the beat too.
    expect((await alice.get(`/api/books/${bookId}/links?item=${s1}`)).body.links[0].other).toMatchObject({ kind: 'beat', title: 'Catalyst', sub: 'Save the Cat' });
    const ids = again.beats.map((b: { id: string }) => b.id).reverse();
    expect((await alice.req('PUT', `/api/plans/${stc.id}/beats/order`, { ids })).status).toBe(200);
    expect((await alice.req('PUT', `/api/plans/${stc.id}/beats/order`, { ids: ids.slice(1) })).status).toBe(409);
    const added = await alice.post(`/api/plans/${stc.id}/beats`, { title: 'Extra', afterId: ids[0] });
    expect(added.body.beat.position).toBe(1);
  });

  it('saves Snowflake steps and Scene and Sequel fields', async () => {
    const plans = (await alice.get(`/api/books/${bookId}/plans`)).body.plans;
    const snow = plans.find((p: { templateKey: string }) => p.templateKey === 'snowflake');
    await alice.patch(`/api/plans/${snow.id}`, { steps: { sentence: 'A pilot hunts for her lost sister.' } });
    await alice.patch(`/api/plans/${snow.id}`, { steps: { paragraph: 'Five sentences.' } });
    const s = (await alice.get(`/api/books/${bookId}/plans`)).body.plans.find((p: { id: string }) => p.id === snow.id);
    expect(s.data.steps).toEqual({ sentence: 'A pilot hunts for her lost sister.', paragraph: 'Five sentences.' });
    await alice.patch(`/api/scenes/${s1}`, { fields: { 'scene-sequel': { goal: 'Reach the harbor' } } });
    const b = await alice.get(`/api/books/${bookId}`);
    expect(b.body.chapters[0].scenes[0].fields).toEqual({ 'scene-sequel': { goal: 'Reach the harbor' } });
  });

  it('removes links when a scene is deleted', async () => {
    const s3 = (await alice.post(`/api/chapters/${ch1}/scenes`, {})).body.scene.id;
    const mara = (await alice.get(`/api/books/${bookId}/codex`)).body.entities.find((e: { name: string }) => e.name === 'Mara Vell').id;
    await alice.post(`/api/books/${bookId}/links`, { fromKind: 'scene', fromId: s3, toKind: 'entity', toId: mara });
    const before = (await alice.get(`/api/entities/${mara}`)).body.links.length;
    await alice.del(`/api/scenes/${s3}`);
    expect((await alice.get(`/api/entities/${mara}`)).body.links.length).toBe(before - 1);
  });
});

describe('timeline and notes', () => {
  it('starts with a main plotline and moves cards between cells', async () => {
    const tl = (await alice.get(`/api/books/${bookId}/timeline`)).body;
    expect(tl.plotlines).toHaveLength(1);
    const main = tl.plotlines[0].id;
    const sub = (await alice.post(`/api/books/${bookId}/plotlines`, { title: 'Romance' })).body.plotline.id;
    const a = (await alice.post(`/api/books/${bookId}/events`, { plotlineId: main, chapterId: ch1, title: 'Letter arrives', storyDate: 'Day 1' })).body.event.id;
    const b = (await alice.post(`/api/books/${bookId}/events`, { plotlineId: main, chapterId: ch1, title: 'Storm' })).body.event.id;
    const moved = await alice.req('PUT', `/api/books/${bookId}/timeline/cell`, { plotlineId: sub, chapterId: null, ids: [b, a] });
    expect(moved.status).toBe(200);
    const ev = moved.body.events.filter((e: { plotlineId: string }) => e.plotlineId === sub);
    expect(ev.map((e: { id: string }) => e.id)).toEqual([b, a]);
    expect(ev[0].chapterId).toBeNull();
    expect((await bob.post(`/api/books/${bookId}/events`, { plotlineId: main, title: 'nope' })).status).toBe(403);
  });

  it('keeps research notes', async () => {
    const n = (await alice.post(`/api/books/${bookId}/notes`, { title: 'Tides', contentMd: 'Spring tides at [[Greyhaven Harbor]].', tags: ['research'] })).body.note;
    expect((await alice.get(`/api/books/${bookId}/notes`)).body.notes[0]).toMatchObject({ title: 'Tides', tags: ['research'] });
    const harbor = (await alice.get(`/api/books/${bookId}/codex`)).body.entities.find((e: { name: string }) => e.name === 'Greyhaven Harbor').id;
    expect((await alice.get(`/api/entities/${harbor}`)).body.noteMentions).toEqual([{ noteId: n.id, title: 'Tides' }]);
  });

  it('searches the codex, notes, beats and timeline', async () => {
    const r = await alice.post(`/api/books/${bookId}/search`, { query: 'harbor', includePlanning: true });
    const kinds = new Set(r.body.planning.map((p: { kind: string }) => p.kind));
    expect(kinds).toEqual(new Set(['entity', 'note']));
    expect(r.body.results).toHaveLength(1);
    const plain = await alice.post(`/api/books/${bookId}/search`, { query: 'harbor' });
    expect(plain.body.planning).toEqual([]);
  });
});

describe('export and backup with planning', () => {
  it('exports prose without [[link]] brackets', async () => {
    const r = await t.app.inject({ method: 'GET', url: `/api/books/${bookId}/export?format=single`, headers: { cookie: alice.cookie } });
    expect(r.body).toContain('Mara walked to the harbor. mara vell waited.');
    expect(r.body).not.toContain('[[');
  });

  it('round-trips the whole plan through a backup', async () => {
    const res = await t.app.inject({ method: 'GET', url: `/api/books/${bookId}/backup`, headers: { cookie: alice.cookie } });
    const files = unzipSync(new Uint8Array(res.rawPayload));
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['planning/codex.json', 'planning/plans.json', 'planning/timeline.json', 'planning/links.json', 'notes/01-tides.md']));
    expect(Object.keys(files).some((f) => f.startsWith('assets/') && f.endsWith('.png'))).toBe(true);
    expect(JSON.parse(strFromU8(files['manifest.json']!)).version).toBe(2);

    const imp = await t.app.inject({
      method: 'POST',
      url: '/api/books/import',
      payload: res.rawPayload,
      headers: { 'content-type': 'application/zip', 'x-requested-with': 'StoryWriter', cookie: alice.cookie, 'x-csrf-token': alice.csrf },
    });
    expect(imp.statusCode).toBe(200);
    const nb = imp.json().book.id;
    const codex = (await alice.get(`/api/books/${nb}/codex`)).body;
    expect(codex.types.map((x: { name: string }) => x.name)).toContain('Ship');
    const mara = codex.entities.find((e: { name: string }) => e.name === 'Mara Vell');
    expect(mara.fields.goal).toBe('Find her sister');
    expect(mara.imageId).toBeTruthy();
    const full = (await alice.get(`/api/entities/${mara.id}`)).body;
    expect(full.links[0]).toMatchObject({ other: { title: 'Greyhaven Harbor' } });
    expect(full.mentions.some((m: { pov: boolean }) => m.pov)).toBe(true);
    const plans = (await alice.get(`/api/books/${nb}/plans`)).body.plans;
    expect(plans).toHaveLength(10);
    const stc = plans.find((p: { templateKey: string }) => p.templateKey === 'save-the-cat');
    expect(stc.beats.find((b: { title: string }) => b.title === 'Catalyst').links).toHaveLength(1);
    const tl = (await alice.get(`/api/books/${nb}/timeline`)).body;
    expect(tl.plotlines.map((p: { title: string }) => p.title)).toEqual(['Main plot', 'Romance']);
    expect(tl.events).toHaveLength(2);
    expect((await alice.get(`/api/books/${nb}/notes`)).body.notes).toHaveLength(1);
    const ch = (await alice.get(`/api/books/${nb}`)).body.chapters[0];
    expect(ch.scenes[0].fields).toEqual({ 'scene-sequel': { goal: 'Reach the harbor' } });
  });
});
