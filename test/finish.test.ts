import { home, photo } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
const { paths } = await import('../src/config.ts');
const { getRun, openDb, runShots, stagesDone, finishStage } = await import('../src/db.ts');
const { exportAlbum, planExport } = await import('../src/export.ts');
const { bin, finishTrip, planFinish } = await import('../src/finish.ts');
const { previewPath } = await import('../src/images.ts');
const { Jobs } = await import('../src/jobs.ts');
const { Log } = await import('../src/log.ts');
const { act, pickerState, rev } = await import('../src/picker.ts');
const { prepare } = await import('../src/stages/prepare.ts');
const { serve } = await import('../src/server.ts');

const db = openDb(), log = new Log('test', true), trash = join(home, 'Bin'); mkdirSync(trash);
const out = join(home, 'albums');
let binned: string[] = [], put = 0, last = '';
bin.move = async (all) => { for (const p of all) { binned.push(p); renameSync(p, last = join(trash, `${++put}`)); } };

/** A trip of three photos, with one album of two of them. */
async function trip(name: string, seed: number) {
  const folder = join(home, name); mkdirSync(join(folder, 'day 2'), { recursive: true }); binned = [];
  for (let i = 0; i < 3; i++) await photo(join(folder, i === 2 ? 'day 2' : '', `F${i}.jpg`), { seed: seed + i * 9, minute: i * 70 });
  writeFileSync(join(folder, '.DS_Store'), '');
  const id = await prepare(db, log, folder, name), detail = { films: [], fixes: [], lookInWords: '', pack: '' };
  const proposal = Number(db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?, ?, 'colour', 1, 0, ?)").run(id, `Album of ${name}`, JSON.stringify(detail)).lastInsertRowid);
  act(db, { do: 'pick', proposal }, rev(db));
  const album = pickerState(db, id).proposals[0].album!.id, shots = runShots(db, id);
  for (const s of shots.slice(0, 2)) act(db, { do: 'add', album, shot: s.id }, rev(db));
  act(db, { do: 'narrowed', album }, rev(db)); act(db, { do: 'film', album, film: 'Some film' }, rev(db)); act(db, { do: 'final', album, on: true }, rev(db));
  const run = () => getRun(db, name), copy = async () => { for (const p of await planExport(db, run(), out)) await exportAlbum(log, run(), p); finishStage(db, id, 'export', { albums: 1, home: out }); };
  return { folder, id, album, shots, run, copy };
}

test('finish: not before every chosen photo is copied out, as the album stands now', async () => {
  const t = await trip('waits', 100);
  assert.match((await planFinish(db, t.run())).problem!, /not copied to a folder/); await assert.rejects(finishTrip(db, log, t.id, false), /not copied to a folder/);
  // One that isn't finalized never holds the trip up, but you are told it was never copied.
  act(db, { do: 'final', album: t.album, on: false }, rev(db)); const p = await planFinish(db, t.run()); assert.equal(p.problem, undefined); assert.ok(p.lines.some((l) => /never copied to a folder: Album of waits/.test(l))); act(db, { do: 'undo' }, rev(db));
  await t.copy(); assert.equal((await planFinish(db, t.run())).problem, undefined);
  act(db, { do: 'add', album: t.album, shot: t.shots[2].id }, rev(db)); assert.match((await planFinish(db, t.run())).problem!, /changed since/);
  // Another film leaves the copied photos as they are, but the recipe beside them names it. Copying again puts that right.
  await t.copy(); act(db, { do: 'film', album: t.album, film: 'Another film' }, rev(db)); assert.match((await planFinish(db, t.run())).problem!, /changed since/); await t.copy(); assert.equal((await planFinish(db, t.run())).problem, undefined);
  assert.deepEqual(binned, []); assert.ok(existsSync(join(t.folder, 'F0.jpg')));
  // Moved, then stopped before it was written down: running it again just finishes.
  await t.copy(); await bin.move([t.folder]); await finishTrip(db, log, t.id, false); assert.ok(stagesDone(t.run()).finish); assert.equal(binned.length, 1);
});

test('finish: the folder goes, the pictures and decisions stay, and the album copies stay unless you say so', async () => {
  const t = await trip('whole', 200); await t.copy();
  await finishTrip(db, log, t.id, false); const was = last;
  assert.deepEqual(binned, [t.folder]); assert.equal((stagesDone(t.run()).finish as unknown as { files: number }).files, 3);
  assert.ok(t.shots.every((s) => existsSync(previewPath(s.lead)))); assert.equal(pickerState(db, t.id).proposals[0].album!.shots.length, 2); assert.ok(existsSync(join(out, 'Album of whole')));
  assert.match((await planFinish(db, t.run())).problem!, /already finished/);
  // Put back, the trip can be read again and is no longer finished. Half put back, it can't, because it would lose photos.
  mkdirSync(t.folder); renameSync(join(was, 'F0.jpg'), join(t.folder, 'F0.jpg')); await assert.rejects(prepare(db, log, t.folder, 'whole'), /originals went to the Bin/); assert.equal(runShots(db, t.id).length, 3);
  renameSync(join(was, 'F1.jpg'), join(t.folder, 'F1.jpg')); renameSync(join(was, 'day 2'), join(t.folder, 'day 2')); await prepare(db, log, t.folder, 'whole'); assert.equal(stagesDone(t.run()).finish, undefined);
  binned = []; await finishTrip(db, log, t.id, true).catch((e) => assert.fail(e)); assert.equal(binned.length, 2); assert.ok(!existsSync(join(out, 'Album of whole')));
});

test('finish: page-sized pictures go, with and without a film, and nothing of the trip waits in the queue', async () => {
  const t = await trip('small', 250); await t.copy(); mkdirSync(paths.copies(), { recursive: true }); const lead = t.shots[0].lead;
  for (const f of [`${lead}-page-360.jpg`, `film-${lead}-A1-360.jpg`, 'strip-abc-HNQ.jpg', `film-${'b'.repeat(32)}-A1-360.jpg`]) writeFileSync(join(paths.copies(), f), 'x');
  db.prepare("INSERT INTO film_queue (proposal_id, problem) SELECT id, 'Lightroom said no' FROM proposal WHERE run_id = ?").run(t.id);
  await finishTrip(db, log, t.id, false); assert.deepEqual(readdirSync(paths.copies()).filter((f) => /360|strip/.test(f)), [`film-${'b'.repeat(32)}-A1-360.jpg`]); assert.equal((db.prepare('SELECT COUNT(*) n FROM film_queue').get() as { n: number }).n, 0);
});

test('finish: anything the tool did not read, or that changed, stays where it is', async () => {
  const t = await trip('mixed', 300); await t.copy();
  writeFileSync(join(t.folder, 'film.mov'), 'a video'); const two = join(t.folder, 'day 2', 'F2.jpg');
  const bytes = (await import('node:fs')).readFileSync(two); bytes[bytes.length - 40] ^= 1; writeFileSync(two, bytes); // same size, different inside
  assert.match((await planFinish(db, t.run())).lines.join(' '), /film\.mov/);
  await finishTrip(db, log, t.id, false);
  assert.deepEqual(binned.sort(), [join(t.folder, 'F0.jpg'), join(t.folder, 'F1.jpg')]); assert.ok(existsSync(two) && existsSync(join(t.folder, 'film.mov')));
});

test('finish: a photo shared with an unfinished trip stays, and a stopped move carries on', async () => {
  const t = await trip('shared', 400); await t.copy();
  const other = await prepare(db, log, t.folder, 'other'); assert.match((await planFinish(db, t.run())).problem!, /other uses some of the same/);
  db.prepare('DELETE FROM run_shot WHERE run_id = ?').run(other); writeFileSync(join(t.folder, 'notes.txt'), 'x');
  const move = bin.move; bin.move = async (all) => { await move(all.slice(0, 1)); throw new Error('the Bin is full'); };
  await assert.rejects(finishTrip(db, log, t.id, false), /the Bin is full/); assert.equal(stagesDone(t.run()).finish, undefined);
  bin.move = move; await finishTrip(db, log, t.id, false); assert.equal(binned.length, 3); assert.deepEqual(readdirSync(t.folder).sort(), ['.DS_Store', 'day 2', 'notes.txt']);
});

test('finish: the page has to say the albums are in Lightroom', async () => {
  const t = await trip('page', 500), jobs = new Jobs(log), s = await serve(db, log, 0, jobs), port = (s.address() as { port: number }).port;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip: t.id, step: 'finish' }) });
    assert.equal(r.status, 400); assert.match(((await r.json()) as { error: string }).error, /in Lightroom first/); assert.equal(jobs.busy, false);
  } finally { s.closeAllConnections(); s.close(); }
});

test('finish: a trip that is done takes no more changes, but can be opened again, cleared and shown', async () => {
  const t = await trip('shut', 600); await t.copy(); await finishTrip(db, log, t.id, false); const was = last;
  const next = await trip('next', 700), jobs = new Jobs(log), s = await serve(db, log, 0, jobs), port = (s.address() as { port: number }).port;
  const ask = async (what: string, body: object) => { const r = await fetch(`http://127.0.0.1:${port}/api/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip: t.id, ...body }) }); return { code: r.status, ...(await r.json()) as { error?: string; lines?: string[]; file?: string } }; };
  const all = () => JSON.stringify(['album', 'album_shot', 'taste', 'proposal', 'verdict', 'asked', 'post', 'chat'].map((x) => db.prepare(`SELECT * FROM ${x}`).all())), before = all(), theme = pickerState(db, t.id).proposals[0].id;
  try {
    for (const [what, body] of [['mark', { shot: t.shots[0].id, mark: 'yes' }], ['album', { rev: rev(db), action: { do: 'cut', album: t.album, shot: t.shots[0].id } }], ['theme', { text: 'a new idea of mine' }], ['verdict', { proposal: theme, verdict: 'no' }], ['place', { edit: {} }], ['chat', { do: 'ask', text: 'Hello?' }], ['post', { do: 'write', album: theme }], ['film-keep', { proposal: theme, look: 'x', keep: true }], ['review', { done: true }], ...['look', 'suggest', 'gather', 'review', 'films', 'export', 'finish'].map((step) => ['run', { step, sure: true, album: theme }])] as [string, object][]) {
      const r = await ask(what, body); assert.equal(r.code, 409, `${what} ${JSON.stringify(body)}`); assert.match(r.error!, /shut is boxed up/);
    }
    assert.equal(all(), before); assert.equal(jobs.busy, false);
    assert.ok((await ask('plan', { step: 'reset' })).lines!.length); assert.equal((await ask('backup', {})).code, 200);
    assert.equal((await ask('mark', { trip: next.id, shot: next.shots[0].id, mark: 'yes' })).code, 200); // another trip goes on as ever
  } finally { s.closeAllConnections(); s.close(); }
  // Other photos under the same number of files aren't its originals.
  mkdirSync(t.folder); for (let i = 0; i < 3; i++) await photo(join(t.folder, `F${i}.jpg`), { seed: 800 + i, minute: i }); await assert.rejects(prepare(db, log, t.folder, 'shut'), /3 of this trip's photos aren't in that folder/); assert.ok(stagesDone(t.run()).finish); assert.deepEqual(runShots(db, t.id).map((x) => x.id), t.shots.map((x) => x.id));
  renameSync(t.folder, join(trash, 'others')); renameSync(was, t.folder); await prepare(db, log, t.folder, 'shut'); assert.equal(stagesDone(t.run()).finish, undefined); assert.equal(pickerState(db, t.id).proposals[0].album!.shots.length, 2);
});

test('finish: undoing a step elsewhere never changes a trip that is done', async () => {
  const other = await trip('goes on', 900), t = await trip('stays', 1000); await t.copy(); await finishTrip(db, log, t.id, false);
  const albumOf = (x: { id: number }) => pickerState(db, x.id).proposals[0].album!, was = JSON.stringify(albumOf(t));
  assert.throws(() => act(db, { do: 'undo' }, rev(db)), /nothing to undo/); assert.equal(JSON.stringify(albumOf(t)), was); // the last step was one of its own
  act(db, { do: 'add', album: other.album, shot: other.shots[2].id }, rev(db)); act(db, { do: 'undo' }, rev(db)); assert.equal(albumOf(other).shots.length, 2); assert.equal(JSON.stringify(albumOf(t)), was);
});
