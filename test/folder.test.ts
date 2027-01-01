import { home, photo } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
process.env.ALBUMS_FOLDER = join(home, 'Throughline'); process.env.ALBUMS_OLD_ALBUMS = join(home, 'Photo albums');
const { config } = await import('../src/config.ts');
const { finishStage, getRun, openDb } = await import('../src/db.ts');
const { exportHome, homeOf } = await import('../src/export.ts');
const { Log } = await import('../src/log.ts');
const { makePlace, planPrepare } = await import('../src/plans.ts');
const { serve } = await import('../src/server.ts');
const { finder } = await import('../src/jobs.ts'); finder.open = async () => {};
const { prepare, scan } = await import('../src/stages/prepare.ts');
const db = openDb(), log = new Log('test', true);

test('folder: a new trip gets a place for its photos, and its albums go beside them', async () => {
  const at = await makePlace('Lisbon: spring'); assert.equal(at, join(config.folder, 'Lisbon spring', 'Originals')); assert.equal(await makePlace('Lisbon: spring'), at);
  await assert.rejects(makePlace(' '), /name/); await assert.rejects(makePlace('album film previews'), /film previews/);
  assert.match((await planPrepare(at)).problem!, /no photos/);
  await photo(join(at, 'A.jpg'), { seed: 1, minute: 0 }); await photo(join(at, 'B.jpg'), { seed: 9, minute: 90 });
  // The trip's folder and the one in it are the same choice, with the trip's name. The folder of all trips is none.
  for (const typed of [at, join(at, '..')]) { const p = await planPrepare(typed); assert.equal(p.folder, at); assert.equal(p.name, 'Lisbon spring'); assert.equal(p.problem, undefined); }
  await assert.rejects(planPrepare(config.folder), /holds all your trips/);
  await prepare(db, log, at, 'Another name'); assert.equal(homeOf(getRun(db, 'Another name')), join(config.folder, 'Lisbon spring', 'Albums'));
});

test('folder: photos straight in a trip folder never include the albums copied beside them', async () => {
  const trip = join(config.folder, 'Rome'), album = join(trip, 'Albums', 'One'); mkdirSync(album, { recursive: true });
  await photo(join(trip, 'A.jpg'), { seed: 20, minute: 0 }); await photo(join(album, '01 A.jpg'), { seed: 20, minute: 0 });
  assert.equal((await scan(trip)).photos.length, 2); writeFileSync(join(album, 'album.json'), JSON.stringify({ tool: 'photo-album-picker' }));
  assert.deepEqual((await scan(trip)).photos.map((p) => p.main), [join(trip, 'A.jpg')]);
  assert.equal((await scan(album)).photos.length, 1); // chosen by itself, it is a folder of photos like any other
});

test('folder: copies from before stay in use until they are moved, and a moved trip is found again', async () => {
  const was = join(home, 'Desktop', 'Oslo'); mkdirSync(was, { recursive: true }); await photo(join(was, 'A.jpg'), { seed: 40, minute: 0 });
  const id = await prepare(db, log, was, 'Oslo'), run = () => getRun(db, 'Oslo'), now = join(config.folder, 'Oslo', 'Albums'), old = join(home, 'Photo albums', 'Oslo');
  assert.equal(exportHome(run()), now);
  mkdirSync(old, { recursive: true }); assert.equal(exportHome(run()), old); finishStage(db, id, 'export', { home: old }); assert.equal(homeOf(run()), old);
  mkdirSync(join(now, '..')); renameSync(old, now); assert.equal(homeOf(run()), now); assert.equal(exportHome(run()), now);
  const at = join(config.folder, 'Oslo', 'Originals'); renameSync(was, at); assert.equal(await prepare(db, log, at, 'Oslo'), id);
  assert.equal(run().folder, at); assert.deepEqual(db.prepare('SELECT f.path FROM photo_file f JOIN shot_photo s ON s.photo_id = f.photo_id JOIN run_shot x ON x.shot_id = s.shot_id WHERE x.run_id = ?').all(id), [{ path: join(at, 'A.jpg') }]);
  assert.ok(!existsSync(was));
});

test('folder: a previews catalog set up before is used where it is, until it is moved', async () => {
  // The old place is in Pictures, so this looks in a home folder of its own.
  const { execFileSync } = await import('node:child_process'), mac = join(home, 'mac'), pictures = join(mac, 'Pictures'), old = join(pictures, 'Album film previews'), now = join(pictures, 'Throughline', 'Album film previews');
  const env = { ...process.env, HOME: mac }; for (const k of ['ALBUMS_FOLDER', 'ALBUMS_OLD_ALBUMS', 'ALBUMS_LIGHTROOM']) delete (env as any)[k];
  const where = () => execFileSync(process.execPath, ['--import', 'tsx', '-e', "import('./src/config.ts').then((m) => process.stdout.write((m.config ?? m.default.config).lightroom.folder))"], { env, encoding: 'utf8' });
  mkdirSync(old, { recursive: true }); assert.equal(where(), now);
  writeFileSync(join(old, 'Album film previews.lrcat'), ''); assert.equal(where(), old);
  mkdirSync(join(now, '..')); renameSync(old, now); assert.equal(where(), now);
});

test('folder: the page makes a trip folder, and naming an outing still works beside it', async (t) => {
  const s = await serve(db, log, 0); t.after(() => { s.closeAllConnections(); s.close(); });
  const post = async (what: string, body: object) => { const r = await fetch(`http://127.0.0.1:${(s.address() as { port: number }).port}/api/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json() as any) }; };
  assert.equal((await post('trip-folder', { name: 'Bergen' })).folder, join(config.folder, 'Bergen', 'Originals')); assert.ok(existsSync(join(config.folder, 'Bergen', 'Originals')));
  assert.notEqual((await post('trip-folder', { name: ' ' })).status, 200);
  const trip = getRun(db, 'Oslo').id, { start_shot } = db.prepare('SELECT start_shot FROM outing WHERE run_id = ?').get(trip) as { start_shot: number };
  assert.equal((await post('place', { trip, edit: { do: 'name', start: start_shot, name: 'By the water' } })).status, 200);
  assert.deepEqual(db.prepare('SELECT name FROM outing WHERE run_id = ?').all(trip), [{ name: 'By the water' }]);
});

test('every file the page asks for is there, with the right type', async (t) => {
  const s = await serve(db, log, 0); t.after(() => { s.closeAllConnections(); s.close(); });
  const at = `http://127.0.0.1:${(s.address() as { port: number }).port}`, types = { css: 'text/css', js: 'text/javascript', png: 'image/png', svg: 'image/svg+xml', woff2: 'font/woff2' } as Record<string, string>;
  const asked = [...(await (await fetch(at)).text()).matchAll(/(?:href|src)="(\/[^"]+)"/g)].map((m) => m[1]);
  for (const f of ['/icon.svg', '/touch-icon.png']) assert.ok(asked.includes(f), f);
  for (const f of asked) { const r = await fetch(at + f); assert.equal(r.status, 200, f); assert.ok(r.headers.get('content-type')!.startsWith(types[f.split('.').pop()!]), f); }
});
