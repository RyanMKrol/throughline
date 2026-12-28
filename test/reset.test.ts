import { fakeClaude, home, photo } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import Database from 'better-sqlite3';
process.env.ALBUMS_LIGHTROOM = join(home, 'lightroom'); process.env.ALBUMS_PACK_FOLDERS = join(home, 'pack');
const { Claude } = await import('../src/claude.ts');
const { config, paths } = await import('../src/config.ts');
const { finishStage, getRun, openDb, otherMarks, runShots } = await import('../src/db.ts');
const { exportAlbum, planExport } = await import('../src/export.ts');
const { bin } = await import('../src/finish.ts');
const { previewPath } = await import('../src/images.ts');
const { Jobs } = await import('../src/jobs.ts');
const { Log } = await import('../src/log.ts');
const { act, pickerState, rev, setVerdict } = await import('../src/picker.ts');
const { catalogPath, filmPath, rawPath } = await import('../src/previews.ts');
const { clearForgotten, planReset, resetTrip } = await import('../src/reset.ts');
const { serve } = await import('../src/server.ts');
const { look } = await import('../src/stages/look.ts');
const { prepare } = await import('../src/stages/prepare.ts');
const { Tidier } = await import('../src/tidy.ts');

const db = openDb(), log = new Log('test', true), trash = join(home, 'Bin'); mkdirSync(trash);
let binned: string[] = [], put = 0;
bin.move = async (all) => { for (const p of all) { binned.push(p); renameSync(p, join(trash, String(++put))); } };
const n = (sql: string) => (db.prepare(`SELECT COUNT(*) n FROM ${sql}`).get() as { n: number }).n;
const seal = (d: string) => readdirSync(d).sort().map((f) => { const s = statSync(join(d, f)); return [f, s.mtimeMs, readFileSync(join(d, f)).toString('base64')]; });

/** A trip with marks, a picked theme with two photos, film pictures and a place in every queue. */
async function trip(name: string, seed: number, folder = join(home, name)) {
  binned = []; mkdirSync(folder, { recursive: true }); if (!readdirSync(folder).length) for (let i = 0; i < 4; i++) await photo(join(folder, `F${i}.jpg`), { seed: seed + i * 9, minute: i * 70 });
  const id = await prepare(db, log, folder, name), shots = runShots(db, id);
  const proposal = Number(db.prepare(`INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?, 'Blue', 'colour', 1, 0, '{"films":[],"fixes":[],"lookInWords":"","pack":""}')`).run(id).lastInsertRowid);
  for (const s of shots) { db.prepare("INSERT INTO taste (shot_id, mark) VALUES (?, 'yes') ON CONFLICT DO NOTHING").run(s.id); db.prepare('INSERT INTO fit VALUES (?,?,9)').run(proposal, s.id); }
  act(db, { do: 'pick', proposal }, rev(db)); const album = pickerState(db, id).proposals[0].album!.id;
  for (const s of shots.slice(0, 2)) act(db, { do: 'add', album, shot: s.id }, rev(db));
  act(db, { do: 'shape', album, shape: 'portrait' }, rev(db)); act(db, { do: 'crop', album, shot: shots[0].id, at: 0.2 }, rev(db)); setVerdict(db, proposal, 'post', 'lovely');
  for (const t of ['gathered (proposal_id)', 'film_queue (proposal_id)', 'film_early (proposal_id)']) db.prepare(`INSERT INTO ${t} VALUES (?)`).run(proposal);
  db.prepare('INSERT INTO film_photo VALUES (?,?,0)').run(proposal, shots[0].id); db.prepare("INSERT INTO film_kept VALUES (?, 'A')").run(proposal); db.prepare("INSERT INTO film_aside VALUES (?, 'B', 1)").run(proposal); db.prepare("INSERT INTO film_tip (proposal_id, photos, picks) VALUES (?, '[]', '[]')").run(proposal); db.prepare("INSERT INTO post (proposal_id, text, stats, openings, shots) VALUES (?, 'Hi', '{}', '[]', '[]')").run(proposal); db.prepare("INSERT INTO direction (run_id, text) VALUES (?, 'more')").run(id); db.prepare('INSERT INTO film_ready (run_id) VALUES (?)').run(id);  db.prepare("INSERT INTO review (run_id, seen, result) VALUES (?, '{}', '{}')").run(id); db.prepare("INSERT INTO asked (step, run_id, name) VALUES ('look', ?, ?)").run(id, name);
  db.prepare("INSERT INTO chat (run_id, who, text) VALUES (?, 'you', 'hello')").run(id); mkdirSync(join(paths.chats(), String(id)), { recursive: true }); writeFileSync(join(paths.chats(), String(id), 'x.json'), '{}');
  for (const { lead } of shots) { for (const f of [rawPath(lead), filmPath(lead, 'base'), filmPath(lead, 'A'), join(paths.copies(), `${lead}-page-360.jpg`), join(paths.copies(), `film-${lead}-A-360.jpg`)]) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, 'x'); } db.prepare("INSERT OR IGNORE INTO film_base VALUES (?, '{}')").run(lead); db.prepare("INSERT OR IGNORE INTO film_render VALUES (?, 'A', '')").run(lead); }
  return { id, name, folder, shots, proposal, album };
}
class Pretend extends Jobs {
  on = false; started: any[] = []; slow = false;
  get busy() { return this.on; }
  start(what: any) { if (this.on) throw new Error('busy'); this.on = true; this.started.push(what); this.last = this.current; return this.current = { ...what, folder: null, state: 'running', stage: 'x', done: 0, total: 0, started: `${this.started.length}`, error: '', logs: '' }; }
  stop() { if (this.slow) setTimeout(() => this.end('interrupted'), 50); else this.end('interrupted'); }
  end(state: any) { Object.assign(this.current!, { state }); this.on = false; this.onEnd(this.current!); }
}
const TABLES = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((t) => t.name).filter((t) => !['meta', 'look'].includes(t));

test('reset: the trip goes, with a copy in the Bin, and its photos are untouched', async () => {
  const t = await trip('alone', 100), was = seal(t.folder), p = await planReset(db, getRun(db, 'alone'));
  assert.match(p.lines[0], /alone, with 4 marks, 1 theme and 1 album/); assert.equal(p.again, true); assert.equal(p.problem, undefined);
  await resetTrip(db, log, t.id, false);
  assert.deepEqual(TABLES.filter((x) => n(x)), []); assert.deepEqual(db.pragma('foreign_key_check'), []); assert.deepEqual(seal(t.folder), was);
  for (const d of [paths.previews(), paths.raw(), paths.films(), paths.copies(), paths.chats()]) assert.deepEqual(readdirSync(d), []);
  assert.equal(binned.length, 1); const kept = join(trash, '1'); assert.ok(!existsSync(join(config.home, 'resets')));
  const copy = new Database(join(kept, 'albums.sqlite'), { readonly: true }); assert.equal((copy.prepare("SELECT COUNT(*) n FROM taste WHERE mark = 'yes'").get() as { n: number }).n, 4); copy.close();
  assert.equal(readdirSync(join(kept, 'previews')).length, 4); assert.equal(readdirSync(join(kept, 'raw')).length, 4); assert.equal(readdirSync(join(kept, 'films')).length, 4);
});

test('reset: read again, it starts clean under a new number, and Claude is not asked the same twice', async () => {
  const folder = join(home, 'again'), one = await trip('again', 200, folder), first = fakeClaude(); await look(db, log, new Claude(log, first.send), one.id); assert.ok(first.asked.length);
  await resetTrip(db, log, one.id, false);
  const id = await prepare(db, log, folder, 'again'); assert.ok(id > one.id); assert.equal(runShots(db, id).filter((s) => s.mark || s.note).length, 0); assert.equal(runShots(db, id).length, 4); assert.ok(runShots(db, id).every((s) => existsSync(previewPath(s.lead))));
  const second = fakeClaude(); await look(db, log, new Claude(log, second.send), id); assert.deepEqual(second.asked, []); assert.ok(runShots(db, id).every((s) => s.note));
  // An album made now must not take over a folder copied before.
  const two = await trip('again', 200, folder); assert.ok(two.album > one.album); await resetTrip(db, log, two.id, false);
});

test('reset: another trip keeps its photos, marks, albums and Undo, also for a photo in both', async () => {
  const a = await trip('first', 300), folder = join(home, 'second'); mkdirSync(folder); writeFileSync(join(folder, 'F0.jpg'), readFileSync(join(a.folder, 'F0.jpg'))); await photo(join(folder, 'G.jpg'), { seed: 900, minute: 500 });
  const b = await trip('second', 0, folder), both = a.shots[0]; assert.ok(b.shots.some((s) => s.id === both.id));
  act(db, { do: 'film', album: a.album, film: 'Last' }, rev(db)); act(db, { do: 'film', album: b.album, film: 'Mine' }, rev(db));
  // One taken out of the folder before it was read again is in no trip, but its mark still counted.
  rmSync(join(a.folder, 'F3.jpg')); await prepare(db, log, a.folder, 'first'); db.prepare('DELETE FROM fit WHERE shot_id = ?').run(a.shots[3].id);
  const plan = await planReset(db, getRun(db, 'first')); assert.ok(plan.lines.some((l) => /1 photo of this trip is also in second/.test(l)));
  const seen = rev(db), was = JSON.stringify(pickerState(db, b.id).proposals); await resetTrip(db, log, a.id, false);
  assert.equal(JSON.stringify(pickerState(db, b.id).proposals), was); assert.deepEqual(db.pragma('foreign_key_check'), []); assert.deepEqual(otherMarks(db, b.id, 99), []);
  assert.ok(existsSync(previewPath(both.lead)) && existsSync(rawPath(both.lead)) && existsSync(filmPath(both.lead, 'A')) && existsSync(join(paths.copies(), `${both.lead}-page-360.jpg`))); assert.ok(!existsSync(previewPath(a.shots[1].lead)) && !existsSync(previewPath(a.shots[3].lead)));
  assert.throws(() => act(db, { do: 'undo' }, seen), /changed in another tab/);
  while (pickerState(db, b.id).undo) act(db, { do: 'undo' }, rev(db)); assert.equal(n('album'), 0); assert.deepEqual(db.pragma('foreign_key_check'), []);
  await resetTrip(db, log, b.id, false); assert.deepEqual(TABLES.filter((x) => n(x)), []);
});

test('reset: stopped before the Bin has the copy, the trip is whole, and it can be done again', async () => {
  const t = await trip('stopped', 400), was = JSON.stringify(pickerState(db, t.id)), move = bin.move;
  bin.move = async () => { throw new Error('the Bin is full'); }; await assert.rejects(resetTrip(db, log, t.id, false), /the Bin is full/); bin.move = move;
  assert.equal(JSON.stringify(pickerState(db, t.id)), was); assert.ok(t.shots.every((s) => existsSync(previewPath(s.lead)) && existsSync(rawPath(s.lead))));
  await resetTrip(db, log, t.id, false); assert.equal(n('run'), 0); assert.ok(!existsSync(join(config.home, 'resets')));
});

test('reset: stopped while it clears the pictures, the rest goes the next time the pages start', async () => {
  const t = await trip('halfway', 450), other = await trip('beside', 480), lead = t.shots[0].lead; await resetTrip(db, log, t.id, false); assert.equal(n("meta WHERE key = 'forgotten'"), 0);
  // As a stop right after the trip was forgotten would leave it. The last photo was read again since.
  const back = other.shots[0].lead, part = join(paths.raw(), `${lead}.dng.part`); for (const f of [previewPath(lead), rawPath(lead), part, filmPath(lead, 'A'), join(paths.copies(), `film-${lead}-A-360.jpg`)]) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, 'x'); }
  db.prepare("INSERT INTO meta (key, value) VALUES ('forgotten', ?)").run(JSON.stringify([lead, back])); await clearForgotten(db);
  for (const f of [previewPath(lead), rawPath(lead), part, dirname(filmPath(lead, 'A')), join(paths.copies(), `film-${lead}-A-360.jpg`)]) assert.ok(!existsSync(f), f); assert.ok(existsSync(previewPath(back)) && existsSync(rawPath(back)) && existsSync(filmPath(back, 'A'))); assert.equal(n("meta WHERE key = 'forgotten'"), 0);
  await resetTrip(db, log, other.id, false);
});

test('tidy: Lightroom is cleared once nothing else is to do, and only a trip that ended may open it', async () => {
  mkdirSync(join(config.lightroom.folder, 'photos'), { recursive: true }); writeFileSync(catalogPath(), ''); const lane = new Pretend(log), tidier = new Tidier(lane, 0, 20), one = join(config.lightroom.folder, 'photos', `${'a'.repeat(32)}-small.dng`), alive = join(config.lightroom.folder, 'alive.txt'), steps = () => lane.started.map((s) => s.step);
  lane.onEnd = (job) => { tidier.ended(job); tidier.next(); };
  tidier.next(); assert.deepEqual(steps(), []); writeFileSync(one, 'x');
  tidier.next(); assert.deepEqual(steps(), []); // Lightroom is closed, and stays closed
  writeFileSync(alive, 'state=done\n'); await new Promise((ok) => setTimeout(ok, 60)); assert.deepEqual(steps(), ['tidy']); assert.ok(tidier.working); // you opened it
  lane.end('stopped'); lane.end('stopped'); lane.end('stopped'); assert.equal(lane.started.length, 3); tidier.next(); assert.equal(lane.on, false); // it doesn't try for ever
  rmSync(alive); tidier.owe(); tidier.next(); assert.equal(lane.started.length, 4); rmSync(one); lane.end('done'); assert.equal(lane.on, false);
  writeFileSync(one, 'x'); tidier.next(); assert.equal(lane.on, false); // once was all it was allowed
  lane.start({ step: 'films', trip: 1 }); tidier.next(); assert.equal(lane.started.length, 5); tidier.owe(); lane.end('done'); assert.equal(steps().at(-1), 'tidy'); rmSync(one); lane.end('done'); rmSync(catalogPath());
});

test('reset: copied album folders stay unless you say so', async () => {
  const out = join(home, 'albums'); for (const too of [false, true]) {
    const t = await trip(`copied ${too}`, 500), run = getRun(db, t.name); for (const p of await planExport(db, run, out)) await exportAlbum(log, run, p); finishStage(db, t.id, 'export', { home: out });
    const { albums } = await planReset(db, getRun(db, t.name)); assert.equal(albums.length, 1); await resetTrip(db, log, t.id, too); assert.equal(existsSync(albums[0]), !too); assert.equal(binned.length, too ? 2 : 1);
  }
});

test('reset: what runs or waits for the trip is stopped first, and other trips carry on', async () => {
  mkdirSync(config.lightroom.folder, { recursive: true }); writeFileSync(catalogPath(), '');
  const a = await trip('mine', 600), b = await trip('other', 700); db.exec('DELETE FROM asked');
  const claude = new Pretend(log), copying = new Pretend(log), lightroom = new Pretend(log), s = await serve(db, log, 0, claude, undefined, copying, lightroom); after(() => { s.closeAllConnections(); s.close(); });
  const at = `http://127.0.0.1:${(s.address() as AddressInfo).port}/api/`, post = async (what: string, body: object) => { const r = await fetch(at + what, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json() as any) }; };
  const reset = () => post('run', { trip: a.id, step: 'reset' });
  assert.equal(lightroom.started[0].trip, a.id);
  await post('run', { trip: b.id, step: 'look' }); await post('run', { trip: a.id, step: 'look' });
  assert.match((await reset()).error, /Wait for other to finish/); assert.equal(n(`asked WHERE run_id = ${a.id}`), 1); assert.equal(lightroom.current!.trip, a.id); // nothing was touched
  claude.end('done'); assert.equal(claude.current!.trip, a.id); await post('run', { trip: b.id, step: 'look' });
  copying.start({ step: 'export', trip: a.id, name: 'mine' }); assert.match((await reset()).error, /being copied/); copying.end('done');
  claude.slow = lightroom.slow = true; const going = reset(); await new Promise((ok) => setTimeout(ok, 15)); assert.match((await post('mark', { trip: a.id, shot: a.shots[0].id, mark: 'no' })).error, /is being reset/);
  const r = await going; assert.equal(r.status, 200, r.error); assert.deepEqual([claude.current!.step, claude.current!.trip], ['reset', a.id]); assert.equal(n(`asked WHERE run_id = ${a.id}`), 0); assert.equal(lightroom.current!.trip, b.id);
  await resetTrip(db, log, a.id, false);
  // What it left in Lightroom goes once the other trip's work is done, though Lightroom is closed.
  const one = join(config.lightroom.folder, 'photos', `${'a'.repeat(32)}.cr3`); mkdirSync(dirname(one), { recursive: true }); writeFileSync(one, 'x'); claude.end('done'); db.prepare('UPDATE film_ready SET "on" = 0').run(); lightroom.end('done');
  assert.equal(lightroom.current!.step, 'tidy'); assert.equal(lightroom.on, true); assert.equal((await (await fetch(`${at}job`)).json() as any).queue.tidying, true); rmSync(one); lightroom.end('done'); assert.equal(lightroom.on, false);
  assert.deepEqual([claude.current!.step, claude.current!.trip], ['look', b.id]); // what waited for the other trip goes on
  const now = await fetch(`${at}job?trip=${a.id}`); assert.equal(now.status, 200); assert.equal((await now.json() as any).last.step, 'reset'); assert.match((await post('mark', { trip: a.id, shot: 1, mark: 'no' })).error, /No trip/);
  // One that fails lets go of the trip again.
  claude.end('done'); await post('run', { trip: b.id, step: 'reset' }); claude.end('stopped'); assert.equal((await post('mark', { trip: b.id, shot: b.shots[0].id, mark: 'no' })).status, 200);
});
