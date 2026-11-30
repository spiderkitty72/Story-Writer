import { strFromU8, unzipSync, zipSync, strToU8 } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countWords } from '../src/lib/words.js';
import { Client, makeApp, setupAdmin } from './helpers.js';

let t: Awaited<ReturnType<typeof makeApp>>;
let admin: Client;
let alice: Client;
let bob: Client;

async function makeUser(username: string) {
  const r = await admin.post('/api/admin/users', { username, displayName: username });
  const c = new Client(t.app);
  await c.post('/api/auth/login', { login: username, password: r.body.temporaryPassword });
  await c.post('/api/auth/password', { currentPassword: r.body.temporaryPassword, newPassword: `a long passphrase for ${username.length} users` });
  return c;
}

beforeAll(async () => {
  t = await makeApp();
  admin = await setupAdmin(t.app);
  alice = await makeUser('alice');
  bob = await makeUser('bob');
});
afterAll(async () => t.close());

const raw = async (c: Client, url: string) =>
  t.app.inject({ method: 'GET', url, headers: { cookie: c.cookie } });

describe('words', () => {
  it('counts words and ignores markdown', () => {
    expect(countWords('# Hello *world*, it’s [a link](http://x.y) and don\'t-stop!')).toBe(7);
    expect(countWords('')).toBe(0);
  });
});

describe('books, chapters and scenes', () => {
  let bookId: string;
  let ch1: string;
  let s1: string;

  it('creates a book with a starter chapter and scene', async () => {
    const r = await alice.post('/api/books', { title: 'The Long Road' });
    expect(r.status).toBe(200);
    bookId = r.body.book.id;
    const b = await alice.get(`/api/books/${bookId}`);
    expect(b.body.book.role).toBe('owner');
    expect(b.body.chapters).toHaveLength(1);
    ch1 = b.body.chapters[0].id;
    s1 = b.body.chapters[0].scenes[0].id;
    expect((await alice.get('/api/books')).body.books).toHaveLength(1);
  });

  it('keeps books private', async () => {
    expect((await bob.get(`/api/books/${bookId}`)).status).toBe(404);
    expect((await bob.get(`/api/scenes/${s1}`)).status).toBe(404);
    expect((await admin.get(`/api/books/${bookId}`)).status).toBe(404);
    expect((await bob.get('/api/books')).body.books).toHaveLength(0);
  });

  it('saves scene text with versions and word counts', async () => {
    const r = await alice.patch(`/api/scenes/${s1}`, { contentMd: 'The rain fell on Mara.', baseVersion: 1 });
    expect(r.status).toBe(200);
    expect(r.body.scene.version).toBe(2);
    expect(r.body.scene.wordCount).toBe(5);
    expect((await alice.patch(`/api/scenes/${s1}`, { contentMd: 'x' })).status).toBe(400);
  });

  it('detects a conflicting save and can force it, keeping theirs as a revision', async () => {
    const stale = await alice.patch(`/api/scenes/${s1}`, { contentMd: 'Stale edit', baseVersion: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.scene.contentMd).toBe('The rain fell on Mara.');
    const forced = await alice.patch(`/api/scenes/${s1}`, { contentMd: 'Forced edit here.', baseVersion: 1, force: true });
    expect(forced.status).toBe(200);
    const revs = await alice.get(`/api/scenes/${s1}/revisions`);
    expect(revs.body.revisions.some((r: { reason: string }) => r.reason === 'conflict')).toBe(true);
  });

  it('restores a revision and snapshots the current text first', async () => {
    const revs = (await alice.get(`/api/scenes/${s1}/revisions`)).body.revisions;
    const conflictRev = revs.find((r: { reason: string }) => r.reason === 'conflict');
    const restored = await alice.post(`/api/revisions/${conflictRev.id}/restore`);
    expect(restored.body.scene.contentMd).toBe('The rain fell on Mara.');
    const after = (await alice.get(`/api/scenes/${s1}/revisions`)).body.revisions;
    expect(after[0].reason).toBe('before_restore');
  });

  it('adds and reorders chapters and scenes, moving a scene between chapters', async () => {
    const c2 = (await alice.post(`/api/books/${bookId}/chapters`, { title: 'Second' })).body.chapter.id;
    const s2 = (await alice.post(`/api/chapters/${ch1}/scenes`, { title: 'Night' })).body.scene.id;
    const outline = (await alice.get(`/api/books/${bookId}`)).body.chapters;
    const c2scene = outline[1].scenes[0].id;
    const res = await alice.req('PUT', `/api/books/${bookId}/outline`, {
      chapters: [
        { id: c2, scenes: [c2scene, s2] },
        { id: ch1, scenes: [s1] },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.chapters[0].title).toBe('Second');
    expect(res.body.chapters[0].scenes.map((s: { id: string }) => s.id)).toEqual([c2scene, s2]);
    const bad = await alice.req('PUT', `/api/books/${bookId}/outline`, { chapters: [{ id: ch1, scenes: [s1] }] });
    expect(bad.status).toBe(409);
  });

  it('will not delete the last scene of a chapter', async () => {
    expect((await alice.del(`/api/scenes/${s1}`)).status).toBe(400);
  });

  it('shares a book as viewer (read-only) and editor', async () => {
    expect((await alice.post(`/api/books/${bookId}/members`, { username: 'bob', role: 'viewer' })).status).toBe(200);
    expect((await bob.get(`/api/books/${bookId}`)).body.book.role).toBe('viewer');
    expect((await bob.get(`/api/scenes/${s1}`)).status).toBe(200);
    const write = await bob.patch(`/api/scenes/${s1}`, { contentMd: 'bob was here', baseVersion: 99 });
    expect(write.status).toBe(403);
    expect((await bob.post(`/api/books/${bookId}/members`, { username: 'admin', role: 'editor' })).status).toBe(403);
    const me = (await bob.get('/api/auth/me')).body.user.id;
    expect((await alice.patch(`/api/books/${bookId}/members/${me}`, { role: 'editor' })).status).toBe(200);
    const scene = (await bob.get(`/api/scenes/${s1}`)).body.scene;
    expect((await bob.patch(`/api/scenes/${s1}`, { title: 'Opening', baseVersion: scene.version })).status).toBe(200);
    expect((await bob.del(`/api/books/${bookId}`)).status).toBe(403);
    // Bob leaves the book.
    expect((await bob.del(`/api/books/${bookId}/members/${me}`)).status).toBe(200);
    expect((await bob.get(`/api/books/${bookId}`)).status).toBe(404);
  });

  it('deletes a book only with the exact title', async () => {
    const b = (await alice.post('/api/books', { title: 'Throwaway' })).body.book.id;
    expect((await alice.req('DELETE', `/api/books/${b}`, { confirmTitle: 'nope' })).status).toBe(400);
    expect((await alice.req('DELETE', `/api/books/${b}`, { confirmTitle: 'Throwaway' })).status).toBe(200);
  });
});

describe('find and replace', () => {
  let bookId: string;
  let sA: string;
  let sB: string;
  beforeAll(async () => {
    bookId = (await alice.post('/api/books', { title: 'Search Book' })).body.book.id;
    const b = (await alice.get(`/api/books/${bookId}`)).body;
    sA = b.chapters[0].scenes[0].id;
    await alice.patch(`/api/scenes/${sA}`, { contentMd: 'Mara met Marathon runners. MARA laughed.', baseVersion: 1 });
    const c2 = (await alice.post(`/api/books/${bookId}/chapters`, {})).body.chapter.id;
    sB = (await alice.get(`/api/books/${bookId}`)).body.chapters.find((c: { id: string }) => c.id === c2).scenes[0].id;
    await alice.patch(`/api/scenes/${sB}`, { contentMd: 'Later, Mara slept. Café Mara.', baseVersion: 1 });
  });

  it('finds across chapters with case and whole-word options', async () => {
    const loose = await alice.post(`/api/books/${bookId}/search`, { query: 'mara' });
    expect(loose.body.total).toBe(5);
    const strict = await alice.post(`/api/books/${bookId}/search`, { query: 'Mara', caseSensitive: true, wholeWord: true });
    expect(strict.body.total).toBe(3);
    expect(strict.body.results[0].matches[0]).toMatchObject({ match: 'Mara', index: 0 });
    expect((await alice.post(`/api/books/${bookId}/search`, { query: '(', regex: true })).status).toBe(400);
  });

  it('replaces book-wide with regex groups and undoes it', async () => {
    const r = await alice.post(`/api/books/${bookId}/replace`, { query: '\\bMara\\b', regex: true, caseSensitive: true, replacement: '[$&]' });
    expect(r.body.replacements).toBe(3);
    expect(r.body.scenesChanged).toBe(2);
    expect((await alice.get(`/api/scenes/${sB}`)).body.scene.contentMd).toBe('Later, [Mara] slept. Café [Mara].');
    const undo = await alice.post(`/api/books/${bookId}/replace/undo`, { batchId: r.body.batchId });
    expect(undo.body.restored).toBe(2);
    expect((await alice.get(`/api/scenes/${sB}`)).body.scene.contentMd).toBe('Later, Mara slept. Café Mara.');
    expect((await alice.post(`/api/books/${bookId}/replace/undo`, { batchId: r.body.batchId })).status).toBe(400);
  });

  it('treats $ literally in plain-text replace, and skips undo for scenes edited since', async () => {
    const r = await alice.post(`/api/books/${bookId}/replace`, { query: 'Mara', wholeWord: true, replacement: '$1 Kel' });
    expect((await alice.get(`/api/scenes/${sB}`)).body.scene.contentMd).toBe('Later, $1 Kel slept. Café $1 Kel.');
    const cur = (await alice.get(`/api/scenes/${sB}`)).body.scene;
    await alice.patch(`/api/scenes/${sB}`, { contentMd: 'Edited after.', baseVersion: cur.version });
    const undo = await alice.post(`/api/books/${bookId}/replace/undo`, { batchId: r.body.batchId });
    expect(undo.body).toMatchObject({ restored: 1, skipped: 1 });
    expect((await alice.get(`/api/scenes/${sB}`)).body.scene.contentMd).toBe('Edited after.');
  });
});

describe('export and backup', () => {
  let bookId: string;
  beforeAll(async () => {
    bookId = (await alice.post('/api/books', { title: 'Export Me', subtitle: 'A test' })).body.book.id;
    const b = (await alice.get(`/api/books/${bookId}`)).body;
    const s = b.chapters[0].scenes[0].id;
    await alice.patch(`/api/scenes/${s}`, { contentMd: 'First scene text.', baseVersion: 1, synopsis: 'Opening beat' });
    const s2 = (await alice.post(`/api/chapters/${b.chapters[0].id}/scenes`, { title: 'Second scene' })).body.scene.id;
    await alice.patch(`/api/scenes/${s2}`, { contentMd: 'Second scene text.', baseVersion: 1 });
    await alice.patch(`/api/chapters/${b.chapters[0].id}`, { title: 'The Start' });
    await alice.post(`/api/books/${bookId}/chapters`, { title: 'The End' });
  });

  it('exports one Markdown file', async () => {
    const res = await raw(alice, `/api/books/${bookId}/export?format=single&toc=1`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/markdown');
    expect(res.headers['content-disposition']).toContain('export-me.md');
    expect(res.body).toContain('# Export Me');
    expect(res.body).toContain('## The Start');
    expect(res.body).toContain('First scene text.\n\n* * *\n\nSecond scene text.');
    expect(res.body).toContain('## Contents');
  });

  it('exports one file per chapter as a zip', async () => {
    const res = await raw(alice, `/api/books/${bookId}/export?format=chapters&titlePage=0&sceneTitles=1`);
    const files = unzipSync(new Uint8Array(res.rawPayload));
    expect(Object.keys(files).sort()).toEqual(['export-me/01-the-start.md', 'export-me/02-the-end.md']);
    expect(strFromU8(files['export-me/01-the-start.md']!)).toContain('### Second scene\n\nSecond scene text.');
  });

  it('backs up and restores a book exactly as a new book', async () => {
    const res = await raw(alice, `/api/books/${bookId}/backup`);
    expect(res.headers['content-type']).toBe('application/zip');
    const zip = new Uint8Array(res.rawPayload);
    const files = unzipSync(zip);
    expect(files['manifest.json']).toBeDefined();
    expect(strFromU8(files['chapters/01-the-start/01-scene-1.md']!)).toBe('First scene text.');

    const imp = await t.app.inject({
      method: 'POST',
      url: '/api/books/import',
      payload: Buffer.from(zip),
      headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrf, 'x-requested-with': 'StoryWriter', 'content-type': 'application/zip' },
    });
    expect(imp.statusCode).toBe(200);
    const copy = (await bob.get(`/api/books/${imp.json().book.id}`)).body;
    expect(copy.book.role).toBe('owner');
    expect(copy.book.subtitle).toBe('A test');
    expect(copy.chapters.map((c: { title: string }) => c.title)).toEqual(['The Start', 'The End']);
    expect(copy.chapters[0].scenes[0]).toMatchObject({ synopsis: 'Opening beat', wordCount: 3 });
  });

  it('rejects bad backups', async () => {
    const post = (body: Uint8Array) =>
      t.app.inject({
        method: 'POST',
        url: '/api/books/import',
        payload: Buffer.from(body),
        headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrf, 'x-requested-with': 'StoryWriter', 'content-type': 'application/zip' },
      });
    expect((await post(strToU8('not a zip'))).statusCode).toBe(400);
    expect((await post(zipSync({ 'a.txt': strToU8('hi') }))).json().code).toBe('no_manifest');
    const missing = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({ format: 'story-writer-backup', version: 1, exportedAt: 'x', book: { title: 'X' }, chapters: [{ dir: 'c', title: 'C', scenes: [{ file: 'nope.md', title: 'S' }] }] }),
      ),
    });
    expect((await post(missing)).json().code).toBe('missing_file');
  });
});
