import { home, photo } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, test } from 'node:test';
const pack = join(home, 'pack');
process.env.ALBUMS_PACK_FOLDERS = pack; process.env.ALBUMS_LIGHTROOM = join(home, 'lightroom');
const { config } = await import('../src/config.ts');
const { finishStage, getRun, openDb, runShots } = await import('../src/db.ts');
const { addTheme, renameTheme } = await import('../src/ideas.ts');
const { planFinish } = await import('../src/finish.ts');
const { Jobs } = await import('../src/jobs.ts');
const { Log } = await import('../src/log.ts');
const { findLooks } = await import('../src/looks.ts');
const { act, pickerState, rev } = await import('../src/picker.ts');
const { catalogPath } = await import('../src/previews.ts');
const { prepare } = await import('../src/stages/prepare.ts');
const { Refused } = await import('../src/refused.ts');
const { serve } = await import('../src/server.ts');

const db = openDb(), log = new Log('test', true), folder = join(home, 'photos');
mkdirSync(pack); mkdirSync(folder); mkdirSync(config.lightroom.folder); writeFileSync(catalogPath(), '');
writeFileSync(join(pack, 'a.xmp'), '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description crs:PresetType="Look" crs:Cluster="RNI" crs:UUID="A1"><crs:Name><rdf:Alt><rdf:li xml:lang="x-default">Film A</rdf:li></rdf:Alt></crs:Name><crs:Group><rdf:Alt><rdf:li xml:lang="x-default">RNI Test</rdf:li></rdf:Alt></crs:Group></rdf:Description></rdf:RDF></x:xmpmeta>');
for (let i = 0; i < 12; i++) await photo(join(folder, `F${i}.jpg`), { seed: 40 + i * 9, minute: i * 70 });
const run = await prepare(db, log, folder, 'A trip'), shots = runShots(db, run).map((s) => s.id);
const ids = ['One', 'Two', 'Three'].map((title, i) => {
  const id = Number(db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?,?,'colour',1,0,'{\"films\":[]}')").run(run, title).lastInsertRowid);
  db.prepare('INSERT INTO gathered (proposal_id) VALUES (?)').run(id); // or Claude would be sent looking for photos first
  act(db, { do: 'pick', proposal: id }, rev(db)); const album = pickerState(db, run).proposals.find((p) => p.id === id)!.album!.id;
  for (const shot of shots.slice(i * 4, i * 4 + 4)) act(db, { do: 'add', album, shot }, rev(db));
  return id;
});
db.exec("UPDATE album SET film = 'Some film', final = 1, narrowed = 1"); // with a film chosen, nothing is made for them unasked. The tests of that clear it
const album = (id: number) => pickerState(db, run).proposals.find((p) => p.id === id)!.album!;

/** Steps that end when the test says so, in place of the real ones. */
class Pretend extends Jobs {
  on = false; started: (number | string)[] = []; stops = 0;
  get busy() { return this.on; }
  start(what: any) { if (this.on) throw new Refused(`Wait for ${this.current!.name} to finish first, or stop it.`); this.on = true; this.started.push(what.album ?? what.step); this.last = this.current; return this.current = { ...what, folder: null, state: 'running', stage: 'put the films on the photos', done: 0, total: 3, started: `${this.started.length}`, error: '', logs: 'the logs' }; }
  stop() { this.stops++; this.end('interrupted'); }
  end(state: any, more = {}) { Object.assign(this.current!, { state, ...more }); this.on = false; this.onEnd(this.current!); }
}
const servers: any[] = [], url = async () => `http://127.0.0.1:${(servers.at(-1).address() as AddressInfo).port}`; after(() => servers.forEach((s) => { s.closeAllConnections(); s.close(); }));
async function open() {
  const claude = new Pretend(log), jobs = new Pretend(log), copying = new Pretend(log), s = await serve(db, log, 0, claude, undefined, copying, jobs); servers.push(s);
  const post = async (what: string, body: object) => { const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/api/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip: run, ...body }) }), data: any = await r.json(); return { ...data, status: r.status }; };
  return { at: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, claude, jobs, copying, post, add: (id: number) => post('run', { step: 'films', album: id }) };
}
const queue = () => db.prepare('SELECT proposal_id id, problem FROM film_queue ORDER BY film_queue.id').all() as { id: number; problem: string }[], kinds = () => db.prepare('SELECT kind, problem FROM film_queue').all() as { kind: string; problem: string }[];
const row = (album: number, kind = 'three') => (db.prepare('SELECT id FROM film_queue WHERE proposal_id = ? AND kind = ?').get(album, kind) as { id: number }).id;
const [A, B, C] = ids, ID = (await findLooks())[0].id;

test('queue: albums are made one after another, and one that fails does not hold up the rest', async () => {
  const { jobs, add } = await open();
  for (const id of ids) assert.equal((await add(id)).status, 200);
  assert.equal((await add(B)).queue.items.length, 3); assert.deepEqual(jobs.started, [A]); // asking twice changes nothing
  jobs.end('done'); assert.deepEqual(jobs.started, [A, B]);
  jobs.end('stopped', { error: 'Lightroom said no' }); assert.deepEqual(jobs.started, [A, B, C]); assert.deepEqual(queue(), [{ id: B, problem: 'Lightroom said no' }, { id: C, problem: '' }]);
  await add(B); assert.deepEqual(queue(), [{ id: C, problem: '' }, { id: B, problem: '' }]); // trying again goes to the end
  jobs.end('done'); jobs.end('done'); assert.deepEqual(jobs.started, [A, B, C, B]); assert.deepEqual(queue(), []); assert.equal(jobs.busy, false);
});

test('queue: it does not wait for Claude, and is still there after a restart', async () => {
  const one = await open(); one.claude.start({ step: 'look' }); await one.add(A); await one.add(B); assert.deepEqual(one.jobs.started, [A]);
  await one.post('stop', {}); assert.equal(one.claude.busy, false); assert.equal(one.jobs.busy, true); // each has its own Stop
  one.jobs.onEnd = () => {}; // as if it was closed in the middle of A
  const two = await open(); assert.deepEqual(two.jobs.started, [A]); two.jobs.end('done'); assert.deepEqual(two.jobs.started, [A, B]); two.jobs.end('done');
});

test('queue: an album can be taken out, but not while it is being made', async () => {
  const { jobs, post, add } = await open(); for (const id of ids) await add(id);
  assert.match((await post('film-queue', { remove: row(A) })).error, /being made/); assert.equal((await post('film-queue', { remove: row(B) })).status, 200);
  jobs.end('done'); assert.deepEqual(jobs.started, [A, C]); jobs.end('done');
});

test('queue: Stop goes on to the next album, or empties the queue', async () => {
  const { jobs, post, add } = await open(); for (const id of ids) await add(id);
  await post('stop', { films: true }); assert.deepEqual(jobs.started, [A, B]); assert.deepEqual(queue().map((q) => q.id), [B, C]);
  await post('stop', { films: true, all: true }); assert.deepEqual(jobs.started, [A, B]); assert.deepEqual(queue(), []);
});

test('queue: albums can change places, and one can go ahead of the one being made', async () => {
  const { jobs, post, add } = await open(), move = (id: number, to: string) => post('film-queue', { move: row(id), to }), turns = async () => (await post('mark', { shot: shots[0], mark: null }), db.prepare('SELECT proposal_id id FROM film_queue ORDER BY place').all().map((r: any) => r.id)); for (const id of ids) await add(id);
  assert.deepEqual((await move(C, 'up')).queue.items.map((q: any) => q.album), [A, C, B]); await move(C, 'up'); assert.deepEqual(await turns(), [A, C, B]); // never past the one being made
  await move(C, 'down'); await move(C, 'down'); assert.deepEqual(await turns(), [A, B, C]); assert.deepEqual(jobs.started, [A]);
  assert.match((await move(A, 'down')).error, /already being made/); assert.match((await post('film-queue', { move: 999, to: 'up' })).error, /no longer waiting/); assert.ok((await move(B, 'sideways')).error);
  assert.deepEqual((await move(C, 'up')).queue.items.map((q: any) => q.photos), [3, 3, 3]); await move(C, 'down'); // the pages work out how long each takes
  jobs.current!.done = 1; const s = await move(C, 'now'); assert.deepEqual(jobs.started, [A, C]); assert.deepEqual(s.queue.items.map((q: any) => [q.album, q.togo, q.problem]), [[C, 0, ''], [A, 2, ''], [B, 0, '']]); assert.equal(s.queue.yielding, false);
  jobs.end('done'); assert.deepEqual(jobs.started, [A, C, A]); jobs.end('done'); jobs.end('done'); assert.deepEqual(jobs.started, [A, C, A, B]); assert.deepEqual(queue(), []);
  // While it is still stopping, pressing Stop drops it, and one that ended by itself in the meantime is just finished.
  await add(A); await add(B); const stop = jobs.stop; jobs.stop = () => {}; assert.equal((await move(B, 'now')).queue.yielding, true); jobs.end('done'); assert.deepEqual(queue().map((q) => q.id), [B]); jobs.end('done');
  await add(A); await add(B); await move(B, 'now'); await post('stop', { films: true }); jobs.end('interrupted'); assert.deepEqual(queue().map((q) => q.id), [B]); jobs.stop = stop; jobs.end('done');
});

test('queue: when Lightroom cannot be opened, every album waits and none is failed', async () => {
  const { jobs, post, add } = await open(); await add(A); await add(B);
  jobs.end('stopped', { stage: 'open Lightroom', error: 'It is open with another catalog.' }); assert.deepEqual(jobs.started, [A]);
  const s = await post('film-queue', { remove: 999 }); assert.equal(s.queue.held, 'It is open with another catalog.'); assert.deepEqual(queue().map((q) => q.problem), ['', '']);
  await post('film-queue', {}); assert.deepEqual(jobs.started, [A, A]); jobs.end('done'); jobs.end('done');
});

test('queue: an album you remove is skipped, and one with a problem is refused at once', async () => {
  const { jobs, post, add } = await open(); await add(A); await add(B); await add(C);
  await post('album', { action: { do: 'unpick', album: album(B).id }, rev: rev(db) }); jobs.end('done'); assert.deepEqual(jobs.started, [A, C]); jobs.end('done');
  await post('album', { action: { do: 'undo' }, rev: rev(db) }); jobs.started = []; db.exec('DELETE FROM film_queue');
  const all = [...album(B).shots]; for (const shot of all) act(db, { do: 'remove', album: album(B).id, shot }, rev(db));
  assert.match((await add(B)).error, /Choose some photos/); assert.deepEqual(queue(), []); for (const shot of all) act(db, { do: 'add', album: album(B).id, shot }, rev(db));
});

test('queue: it uses the photos chosen when the album joined, unless you change them', async () => {
  const { jobs, post, add } = await open(); await add(A); await add(B);
  const three = album(B).previews.photos.map((p) => p.shot), other = album(B).shots.find((s) => !three.includes(s))!;
  act(db, { do: 'remove', album: album(B).id, shot: other }, rev(db)); assert.deepEqual(album(B).previews.photos.map((p) => p.shot), three); act(db, { do: 'add', album: album(B).id, shot: other }, rev(db));
  assert.equal((await post('film-photos', { proposal: B, shots: [other, three[0], three[1]] })).status, 200); assert.deepEqual(album(B).previews.photos.map((p) => p.shot), [other, three[0], three[1]]);
  assert.match((await post('film-photos', { proposal: A, shots: album(A).shots.slice(0, 3) })).error, /finished, or stop/); // not under a run
  assert.match((await planFinish(db, getRun(db, String(run)))).problem!, /waiting for film previews/); // the originals are still needed
  await post('stop', { films: true, all: true });
});

test('queue: the whole album in your films is in the same queue, ahead of three photos', async () => {
  const { jobs, post, add } = await open(), whole = (id: number, looks: string[]) => post('run', { step: 'films', album: id, looks });
  assert.ok((await whole(A, [])).error); assert.ok((await whole(A, ['gone'])).error); assert.deepEqual(queue(), []);
  db.prepare('INSERT INTO film_kept (proposal_id, look_id) VALUES (?,?)').run(A, ID);
  // You are waiting for it, so the one being made steps aside, and carries on after it.
  await add(A); await add(B); assert.equal(jobs.current!.kind, 'three');
  assert.deepEqual((await whole(A, [ID])).queue.items.map((q: any) => [q.album, q.kind, q.looks]), [[A, 'whole', [ID]], [A, 'three', []], [B, 'three', []]]);
  assert.equal(jobs.current!.kind, 'whole'); assert.deepEqual(jobs.current!.looks, [ID]); const n = jobs.started.length; await whole(A, [ID]); assert.equal(jobs.started.length, n);
  assert.match((await planFinish(db, getRun(db, String(run)))).problem!, /waiting for film previews/);
  assert.match((await post('film-queue', { remove: row(A, 'whole') })).error, /being made/);
  jobs.end('stopped', { error: 'Lightroom said no' }); assert.deepEqual(jobs.started, [A, A, A]); assert.deepEqual(kinds().filter((q) => q.problem), [{ kind: 'whole', problem: 'Lightroom said no' }]);
  await post('stop', { films: true, all: true });
  // Pictures Lightroom could not make aren't tried by themselves, but you can ask for them again.
  for (const s of album(A).shots) db.prepare("INSERT INTO film_render (photo_id, look_id, problem) SELECT lead_id, ?, 'no' FROM shot WHERE id = ?").run(ID, s); await whole(A, [ID]); assert.equal(jobs.current!.kind, 'whole'); jobs.end('done'); assert.deepEqual(queue(), []); assert.equal(jobs.busy, false);
  db.exec('DELETE FROM film_render; DELETE FROM film_kept; DELETE FROM film_queue; DELETE FROM film_early');
});

test('copying: an album is copied out while Lightroom works, but not while the originals are moving', async () => {
  const { claude, jobs, copying, post, add } = await open(), copy = (id: number) => post('run', { step: 'export', album: id }); await add(A); assert.match((await copy(B)).error, /Finalize this album/); db.exec('UPDATE album SET final = 1');
  assert.equal((await copy(B)).copy.title, 'Two'); assert.deepEqual(copying.started, [B]); assert.equal(jobs.current!.album, A);
  await post('stop', { films: true, all: true }); assert.match((await post('run', { step: 'finish', sure: true })).error, /being copied/); copying.end('done');
  claude.start({ step: 'finish', name: 'A trip' }); assert.match((await copy(B)).error, /Wait for A trip/); claude.end('done');
});

test("themes: Claude's own search waits for what is running, survives a restart, and can be taken out", async () => {
  db.prepare("UPDATE shot SET note = '{}'").run(); const one = await open(), ask = (o = one) => o.post('run', { step: 'suggest' }), waits = async (o = one) => (await o.post('film-queue', { remove: 999 })).queue.asked.items.filter((t: any) => t.step === 'suggest').map((t: any) => t.trip);
  assert.match((await ask()).error, /Mark at least/); const was = config.taste.minMarks; (config.taste as any).minMarks = 0;
  try {
    one.claude.start({ step: 'gather', trip: run, name: 'A trip' }); const r = await ask(); assert.equal(r.job.step, 'gather'); assert.deepEqual(r.queue.asked.items.map((x: any) => [x.step, x.trip, x.name]), [['suggest', run, 'A trip']]); await ask(); assert.deepEqual(await waits(), [run]);
    await one.post('asked', { remove: (await one.post('film-queue', { remove: 999 })).queue.asked.items[0].id }); one.claude.end('done'); assert.deepEqual(one.claude.started, ['gather']); // taken out
    one.claude.start({ step: 'gather', trip: run, name: 'A trip' }); await ask(); const mine0 = (await one.post('theme', { text: 'Red doors' })).picker.proposals.find((p: any) => p.own); assert.equal(mine0.title, 'Red doors'); const mine = mine0.id;
    one.claude.current!.stage = 'find photos for Red doors'; const at = one.claude.started.length, named = (await one.post('theme-title', { proposal: mine, title: 'Doors' })); assert.equal(named.picker.proposals.find((p: any) => p.id === mine).title, 'Doors'); assert.equal(named.job.stage, 'find photos for Doors'); assert.equal(one.claude.started.length, at);
    one.claude.end('done'); assert.equal(one.claude.current!.step, 'gather'); assert.deepEqual(await waits(), [run]); // photos for what you wrote come first
    db.prepare('INSERT INTO gathered (proposal_id) VALUES (?)').run(mine); one.claude.end('done'); assert.equal(one.claude.current!.step, 'suggest'); assert.deepEqual(await waits(), []); assert.match((await ask()).error, /Wait for/); one.claude.end('done');
    one.claude.start({ step: 'gather', trip: run, name: 'A trip' }); await ask(); one.claude.end('paused'); assert.equal(one.claude.busy, false); assert.deepEqual(await waits(), [run]); // the plan is used up
    assert.equal((await ask()).job.step, 'suggest'); assert.deepEqual(await waits(), []); one.claude.end('done');
    one.claude.start({ step: 'gather', trip: run, name: 'A trip' }); await ask(); await one.post('stop', {}); assert.equal(one.claude.current!.step, 'suggest'); one.claude.end('done'); // Stop goes on to what waits
    one.claude.start({ step: 'finish', trip: run, name: 'A trip' }); assert.match((await ask()).error, /Wait for/); assert.deepEqual(await waits(), []); one.claude.end('stopped');
    one.claude.start({ step: 'gather', trip: run, name: 'A trip' }); await ask(); one.claude.onEnd = () => {}; const two = await open(); assert.deepEqual(two.claude.started, ['suggest']); two.claude.end('done');
  } finally { (config.taste as any).minMarks = was; db.exec("DELETE FROM film_ready; DELETE FROM asked; UPDATE shot SET note = NULL"); }
});

test('themes: long ones without a title get one when the pages start, once, and never in a finished trip', async () => {
  const id = addTheme(db, run, 'I keep seeing red doors, on nearly every street we walked'), stages = getRun(db, String(run)).stages, look = db.prepare('INSERT INTO gathered (proposal_id) VALUES (?)');
  try {
    look.run(id); const one = await open(); assert.deepEqual(one.claude.started, ['gather']); one.claude.end('stopped'); assert.deepEqual(one.claude.started, ['gather']);
    finishStage(db, run, 'finish'); assert.deepEqual((await open()).claude.started, []); db.prepare('UPDATE run SET stages = ? WHERE id = ?').run(stages, run);
    renameTheme(db, run, id, 'Doors'); assert.deepEqual((await open()).claude.started, []);
  } finally { db.prepare('UPDATE run SET stages = ? WHERE id = ?').run(stages, run); db.exec('DELETE FROM asked'); for (const t of ['gathered WHERE proposal_id', 'proposal WHERE id']) db.prepare(`DELETE FROM ${t} = ?`).run(id); }
});

test("themes: Claude's first search starts by itself once places and marks are done, and makes way for what you ask", async () => {
  const other = Number(db.prepare("INSERT INTO run (name, folder) VALUES ('Second trip', '/second')").run().lastInsertRowid), was = config.taste.minMarks, stages = (x: object) => db.prepare('UPDATE run SET stages = ? WHERE id = ?').run(JSON.stringify(x), run), { held, ...rest } = JSON.parse(getRun(db, String(run)).stages), before = JSON.stringify(rest);
  db.exec("DELETE FROM asked; UPDATE shot SET note = '{}'; UPDATE outing SET confirmed = 1"); stages({ ...JSON.parse(before), look: { at: 'x' } }); (config.taste as any).minMarks = 5;
  try {
    const { claude, post } = await open(), see = async () => (await fetch(`${await url()}/api/state?trip=${run}`)).json() as any, mark = (from: number, to: number) => Promise.all(shots.slice(from, to).map((shot) => post('mark', { shot, mark: 'yes' })));
    const last = (db.prepare('SELECT start_shot s FROM outing WHERE run_id = ? LIMIT 1').get(run) as { s: number }).s; db.prepare('UPDATE outing SET confirmed = 0 WHERE start_shot = ?').run(last);
    await mark(0, 12); assert.deepEqual(claude.started, []); // a place is still open
    db.prepare("UPDATE outing SET name = 'Here' WHERE start_shot = ?").run(last); await post('place', { edit: { do: 'confirm', start: last, confirmed: true } }); assert.deepEqual([claude.started, claude.current!.early], [['suggest'], true]);
    // Your own theme goes first, and so does anything else you ask. It carries on after that.
    const mine = (await post('theme', { text: 'Blue doors' })).picker.proposals.find((p: any) => p.title === 'Blue doors').id; assert.deepEqual(claude.started, ['suggest', 'gather']); assert.deepEqual((await see()).queue.asked.alone.map((a: any) => a.trip), [run]);
    db.prepare('INSERT INTO gathered (proposal_id) VALUES (?)').run(mine); claude.end('done'); assert.equal(claude.current!.step, 'suggest'); await post('run', { step: 'look', trip: other }); assert.equal(claude.current!.trip, other); claude.end('done'); assert.equal(claude.current!.step, 'suggest'); assert.deepEqual((await see()).queue.asked.alone, []);
    // Stop is not argued with, also after a restart, and nor is a failure or the plan limit.
    await post('stop', {}); assert.equal(claude.busy, false); assert.equal((await see()).search.held.state, 'interrupted'); const again = await open(); assert.deepEqual(again.claude.started, []);
    for (const how of ['stopped', 'paused']) { await post('run', { step: 'suggest' }); assert.equal(claude.current!.early, true); claude.end(how, { error: 'No' }); assert.equal(claude.busy, false); assert.equal((await see()).search.held.state, how); }
    // It never keeps you from finishing another trip.
    await post('run', { step: 'suggest' }); const r = await post('run', { step: 'finish', trip: other, sure: true }); assert.equal(r.job.step, 'finish'); claude.end('stopped'); assert.equal(claude.current!.step, 'suggest');
    stages({ ...JSON.parse(before), look: { at: 'x' }, suggest: { at: 'x' } }); claude.end('done'); assert.equal(claude.busy, false); // once per trip
  } finally { (config.taste as any).minMarks = was; db.exec("DELETE FROM film_ready; DELETE FROM asked; UPDATE shot SET note = NULL; DELETE FROM taste; UPDATE outing SET confirmed = 0"); db.prepare('UPDATE run SET stages = ? WHERE id = ?').run(before, run); db.prepare('DELETE FROM run WHERE id = ?').run(other); }
});

test('ready: starts once the photos are read, beside Claude, and lets film previews go first', async () => {
  db.exec('DELETE FROM film_queue; DELETE FROM film_ready'); const { claude, jobs, post, add } = await open(), now = async () => (await post('ready', { on: true })).queue.ready;
  assert.deepEqual(jobs.started, []); claude.start({ step: 'prepare', trip: null, name: 'A trip' }); claude.end('done'); assert.deepEqual(jobs.started, ['ready']);
  claude.start({ step: 'look', trip: run, name: 'A trip' }); assert.equal(jobs.busy, true); assert.equal(claude.busy, true); claude.end('done');
  const s = await now(); assert.deepEqual([s.state, s.done, s.total], ['working', 0, 12]);
  await add(A); assert.equal(jobs.current!.step, 'films'); assert.equal((await now()).state, 'waiting'); assert.deepEqual(jobs.started, ['ready', A]); jobs.end('done'); assert.deepEqual(jobs.started, ['ready', A, 'ready']);
  assert.equal((await post('ready', { on: false })).queue.ready.state, 'paused'); assert.equal(jobs.busy, false); await add(A); jobs.end('done'); assert.equal(jobs.busy, false); // a pause holds
  await now(); assert.equal(jobs.current!.step, 'ready'); await post('run', { step: 'prepare' }); assert.equal(jobs.busy, false); assert.equal(claude.current!.step, 'prepare'); claude.end('stopped'); assert.equal(jobs.busy, true); // it lets go of the originals, then goes on
  const about = async (q: string) => (await (await fetch(`${two.at}/api/job${q}`)).json() as any).queue.ready;
  const two = await open(); assert.equal(two.jobs.current!.step, 'ready'); assert.equal((await about('')).trip, run); assert.equal((await about(`?trip=${run}`)).other, undefined); two.jobs.onEnd = () => {}; // a restart carries on
});

test('ready: a problem is tried again later, but not after Lightroom was quit', async () => {
  const { jobs, post } = await open(), now = async () => (await post('mark', { shot: shots[0], mark: null }), (await fetch(jobsUrl)).json() as any); const jobsUrl = `${(await url())}/api/job?trip=${run}`;
  jobs.end('stopped', { error: 'It was asking something.' }); let r = (await now()).queue.ready; assert.deepEqual([r.state, r.problem, jobs.busy], ['waiting', 'It was asking something.', false]);
  await post('ready', { on: true }); assert.equal(jobs.busy, true); jobs.end('stopped', { error: 'Adobe Lightroom Classic was closed.' }); r = (await now()).queue.ready; assert.equal(r.state, 'stopped');
  db.exec('DELETE FROM film_ready'); assert.equal((await now()).queue.ready.state, 'off');
});

test('asked: every step waits its turn behind what is running, a new trip too, and is never lost or doubled', async () => {
  db.exec('DELETE FROM asked'); const { claude, jobs, copying, post, add } = await open(), other = Number(db.prepare("INSERT INTO run (name, folder) VALUES ('Second trip', '/second')").run().lastInsertRowid);
  const ask = (step: string, more = {}) => post('run', { step, ...more }), waits = async () => (await post('film-queue', { remove: 999 })).queue.asked.items.map((q: any) => [q.step, q.trip]);
  assert.equal((await ask('look')).job.step, 'look'); assert.match((await ask('look')).error, /Wait for/); // the same thing twice is no use
  await ask('look', { trip: other }); await ask('look', { trip: other }); await ask('prepare'); assert.equal((await post('new', { name: 'Third', folder })).queue.asked.items.length, 3); assert.match((await post('new', { name: 'third', folder })).error, /already waiting/);
  assert.deepEqual(await waits(), [['look', other], ['prepare', run], ['prepare', null]]); assert.match((await ask('finish', { sure: true })).error, /Wait for/); // that one only happens while you are there
  const soon = () => new Promise((r) => setTimeout(r, 20)); claude.end('paused'); await soon(); assert.deepEqual(claude.started, ['look', 'prepare']); // the allowance is used up, but reading photos doesn't need Claude
  await add(A); await add(B); claude.end('done'); assert.deepEqual(claude.started, ['look', 'prepare', 'prepare']); assert.equal(claude.current!.name, 'Third'); claude.end('stopped');
  assert.deepEqual(await waits(), [['look', other]]); assert.equal(claude.busy, false); await ask('prepare'); assert.equal(claude.busy, false); assert.deepEqual(await waits(), [['look', other], ['prepare', run]]); // film previews are using the originals
  copying.start({ step: 'export', trip: run, name: 'A trip' }); jobs.end('done'); jobs.end('done'); assert.equal(claude.busy, false); copying.end('done'); await soon(); assert.equal(claude.current!.step, 'prepare'); assert.equal(claude.busy, true); claude.end('stopped');
  await post('asked', { start: (await post('film-queue', { remove: 999 })).queue.asked.items[0].id }); assert.equal(claude.current!.trip, other); assert.deepEqual(await waits(), []); // you started it, so Claude is tried again
  // One that can't start when its turn comes says why, and waits for you.
  db.prepare("INSERT INTO asked (step, run_id, name) VALUES ('suggest', ?, 'A trip')").run(run); claude.end('done'); assert.equal(claude.busy, false); assert.match((await post('film-queue', { remove: 999 })).queue.asked.items[0].problem, /look at the photos first|Mark at least/);
  db.exec('DELETE FROM asked; DELETE FROM film_queue; DELETE FROM film_ready'); db.prepare('DELETE FROM run WHERE id = ?').run(other); if (jobs.busy) jobs.end('interrupted');
});

/** Pretends that every film was put on these photos. */
const make = (of: number[]) => { for (const s of of) db.prepare("INSERT OR IGNORE INTO film_render (photo_id, look_id) SELECT lead_id, ? FROM shot WHERE id = ?").run(ID, s); };
const start = () => { db.exec("DELETE FROM film_queue; DELETE FROM film_ready; DELETE FROM film_early; DELETE FROM film_photo; DELETE FROM film_render; UPDATE album SET film = 'Some film'; DELETE FROM meta WHERE key = 'early-problem'"); };
const free = () => Number(db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?,'Fresh','colour',1,0,'{\"films\":[]}')").run(run).lastInsertRowid);
/** A theme nobody picked, that some photos fit which no album has. */
function theme(fits: number[]) { const id = free(); db.prepare('INSERT INTO gathered (proposal_id) VALUES (?)').run(id); for (const s of fits) db.prepare('INSERT INTO fit (proposal_id, shot_id, score) VALUES (?,?,9)').run(id, s); return id; }
const pick = (post: any, proposal: number) => post('album', { action: { do: 'pick', proposal }, rev: rev(db) });

test('early: picking a theme starts its previews on photos that fit, without choosing any', async () => {
  start(); act(db, { do: 'unpick', album: album(C).id }, rev(db)); const spare = shots.slice(8, 12), T = theme([...spare, shots[0]]), { jobs, post, claude } = await open();
  claude.start({ step: 'look', trip: run, name: 'A trip' }); const s = await pick(post, T), now = jobs.current!, p = s.picker.proposals.find((x: any) => x.id === T); assert.deepEqual(jobs.started, [T]); assert.equal(claude.busy, true); // beside Claude
  assert.equal(now.early, true); assert.equal(now.shots!.length, 3); assert.ok(now.shots!.every((x) => [...spare, shots[0]].includes(x))); // one in another album can stand in too
  assert.deepEqual(p.album.shots, []); assert.deepEqual(p.album.previews.photos.map((x: any) => [x.shot, x.stand]), now.shots!.map((x) => [x, true])); assert.deepEqual(s.queue.items, []);
  make(now.shots!); jobs.end('done'); assert.equal(jobs.busy, false); assert.equal(album(T).previews.status, 'ready'); // and it doesn't start again
  // Your own photos: one that stood in keeps its pictures, and only the others are made, once you have paused.
  const mine = [now.shots![1], spare.find((x) => !now.shots!.includes(x))!]; for (const shot of mine) await post('album', { action: { do: 'add', album: album(T).id, shot }, rev: rev(db) });
  assert.equal(jobs.busy, false); assert.equal(album(T).previews.photos.length, 3); assert.deepEqual(new Set(album(T).previews.photos.slice(0, 2).map((x) => x.shot)), new Set(mine)); assert.deepEqual(album(T).previews.photos.map((x) => x.done.length).sort(), [0, 1, 1]);
  const was = config.lightroom.settleMs; (config.lightroom as any).settleMs = 0; try { await post('ready', { on: false }); assert.deepEqual(jobs.started, [T, T]); } finally { (config.lightroom as any).settleMs = was; }
  // Dropping the theme drops the work.
  await post('album', { action: { do: 'unpick', album: album(T).id }, rev: rev(db) }); assert.equal(jobs.current!.state, 'interrupted'); assert.equal(jobs.busy, false); claude.end('done');
});

test('early: what you ask for goes first, and asking for the one being made makes it yours', async () => {
  start(); const spare = shots.slice(8, 12), T = theme(spare), { jobs, post, add } = await open(); await pick(post, T); assert.equal(jobs.current!.early, true);
  await add(A); assert.deepEqual(jobs.started, [T, A]); assert.equal(jobs.current!.early, undefined); assert.deepEqual((await post('film-queue', {})).queue.early.items.map((x: any) => x.album), [T]);
  jobs.end('done'); assert.deepEqual(jobs.started, [T, A, T]); await add(T); assert.deepEqual(jobs.started, [T, A, T]); assert.equal(jobs.current!.early, false); assert.equal(jobs.current!.before, true); assert.equal(row(T) > 0, true); // promoted, not begun again
  await add(A); assert.deepEqual(jobs.started, [T, A, T]); make(album(T).previews.photos.map((x) => x.shot)); jobs.end('done'); assert.deepEqual(jobs.started, [T, A, T, A]); jobs.end('done'); assert.equal(jobs.busy, false);
  act(db, { do: 'unpick', album: album(T).id }, rev(db));
});

test('early: opening the films asks for your own photos, and leaves the ones standing in to the background', async () => {
  start(); const spare = shots.slice(8, 12), T = theme(spare), { jobs, post, add } = await open(), show = () => post('film-open', { proposal: T }), choose = (shot: number) => post('album', { action: { do: 'add', album: album(T).id, shot }, rev: rev(db) }), on = () => new Set(jobs.current!.shots);
  await pick(post, T); const stood = jobs.current!.shots!; await show(); assert.deepEqual([jobs.started, jobs.current!.early], [[T], true]); // nothing of yours to make
  // Two chosen, while it is still on the photos standing in: yours go first, by themselves.
  const other = spare.find((x) => !stood.includes(x))!, mine = [stood[0], other]; for (const s of mine) await choose(s);
  await show(); assert.deepEqual(jobs.started, [T, T]); assert.ok(!jobs.current!.early); assert.deepEqual(on(), new Set(mine)); await show(); assert.deepEqual(jobs.started, [T, T]); // looking again changes nothing
  // A third one, chosen while those are made, joins them.
  await choose(stood[1]); await show(); assert.deepEqual(jobs.started, [T, T, T]); assert.deepEqual(on(), new Set([...mine, stood[1]])); assert.equal(queue().length, 1);
  await post('album', { action: { do: 'remove', album: album(T).id, shot: stood[1] }, rev: rev(db) }); make(mine); jobs.end('done'); assert.deepEqual(queue(), []);
  const was = config.lightroom.settleMs; (config.lightroom as any).settleMs = 0;
  try {
    await post('film-queue', {}); assert.equal(jobs.current!.early, true); assert.equal(on().size, 3); const n = jobs.started.length; await show(); assert.equal(jobs.started.length, n); assert.equal(jobs.current!.early, true); // only the one standing in is left
    // Three of your own in the background: the same job becomes yours, without starting again.
    await choose(spare.find((x) => !mine.includes(x) && x !== stood[1])!); await post('film-queue', {}); const m = jobs.started.length; assert.equal(jobs.current!.early, true); await show(); assert.equal(jobs.current!.early, false); assert.equal(jobs.started.length, m);
    // After Stop, looking doesn't start it again. Asking does.
    await post('stop', { films: true }); await show(); assert.equal(jobs.busy, false); await add(T); assert.equal(jobs.busy, true); jobs.end('stopped', { error: 'Lightroom said no' }); await show(); assert.equal(jobs.busy, false);
    // Behind something else you asked for, it takes its turn.
    db.exec('DELETE FROM film_queue; DELETE FROM film_early'); await add(A); await show(); assert.equal(jobs.current!.album, A); assert.deepEqual(queue().map((q) => q.id), [A, T]);
  } finally { (config.lightroom as any).settleMs = was; }
  act(db, { do: 'unpick', album: album(T).id }, rev(db)); db.exec('DELETE FROM film_queue'); jobs.end('interrupted');
});

test('early: it goes before getting photos ready, and Stop, a failure or quitting Lightroom is not argued with', async () => {
  start(); const T = theme(shots.slice(8, 12)), { jobs, post, add } = await open(); await post('ready', { on: true }); assert.deepEqual(jobs.started, ['ready']); await pick(post, T); assert.deepEqual(jobs.started, ['ready', T]);
  await post('stop', { films: true }); assert.deepEqual(jobs.started, ['ready', T, 'ready']); await add(T); assert.deepEqual(jobs.started, ['ready', T, 'ready', T]); jobs.end('stopped', { stage: 'put the films on the photos', error: 'Lightroom said no' });
  assert.equal(jobs.current!.step, 'ready'); // its problem is shown in the queue, so it isn't tried again behind your back
  db.exec('DELETE FROM film_queue'); await post('film-queue', {}); assert.equal(jobs.current!.early, true); jobs.end('stopped', { stage: 'put the films on the photos', error: 'Lightroom said no' }); assert.equal(jobs.current!.step, 'ready');
  assert.deepEqual((await post('film-queue', {})).queue.early.left, [{ album: T, problem: 'Lightroom said no', logs: 'the logs' }]);
  await add(T); jobs.end('stopped', { error: 'Adobe Lightroom Classic was closed.' }); db.exec('DELETE FROM film_queue'); const s = await post('film-queue', {}); assert.equal(jobs.busy, false); assert.match(s.queue.early.problem, /was closed/); assert.equal(s.queue.ready.state, 'stopped');
  assert.match((db.prepare("SELECT value FROM meta WHERE key = 'early-problem'").get() as { value: string }).value, /was closed/); // a restart of the tool is no reason to open it again
  await post('early', {}); assert.equal(jobs.current!.album, T); jobs.end('done'); // nothing was made, so it isn't tried for ever
  assert.match((await post('film-queue', {})).queue.early.left[0].problem, /did not make all/);
  act(db, { do: 'unpick', album: album(T).id }, rev(db)); start(); jobs.end('interrupted');
});

test('queue: a database from before whole albums is brought up to date', () => {
  db.exec('ALTER TABLE film_queue DROP COLUMN looks; ALTER TABLE film_queue DROP COLUMN place; ALTER TABLE film_queue DROP COLUMN togo'); const again = openDb();
  assert.equal((again.prepare("SELECT dflt_value d FROM pragma_table_info('film_queue') WHERE name = 'looks'").get() as { d: string }).d, "'[]'"); again.close();
});

test('early: a film you shortlist goes on the whole album by itself, ahead of other albums', async () => {
  start(); const T = theme(shots.slice(8, 12)), C = theme(shots.slice(4, 8)); act(db, { do: 'pick', proposal: C }, rev(db)); for (const shot of shots.slice(4, 8)) act(db, { do: 'add', album: album(C).id, shot }, rev(db)); act(db, { do: 'narrowed', album: album(C).id }, rev(db));
  const film = (id: number, name: string) => db.prepare('UPDATE album SET film = ? WHERE proposal_id = ?').run(name, id); film(C, 'Some film'); // nothing in the background for this one
  const { jobs, post } = await open(), more = ['W2', 'W3', 'W4', 'W5']; more.forEach((id, i) => db.prepare('INSERT INTO look (id, name, grp, position) VALUES (?,?,?,?)').run(id, `Film ${id}`, 'RNI Test', 50 + i));
  const { settleMs, keepMs } = config.lightroom, was = { settleMs, keepMs }; Object.assign(config.lightroom, { settleMs: 0, keepMs: 0 });
  const keepOn = (id: number, look: string, on = true) => post('film-keep', { proposal: id, look, keep: on }), keep = (look: string, on = true) => keepOn(A, look, on), show = () => post('film-open', { proposal: A, whole: true }), ask = (id: number) => post('film-open', { proposal: id }), now = () => jobs.current!, at = () => [now().album, now().kind], items = async () => (await post('film-queue', {})).queue.items.map((q: any) => [q.album, q.kind]);
  const done = (looks: string[], of = album(A).shots) => { for (const s of of) for (const l of looks) db.prepare('INSERT OR IGNORE INTO film_render (photo_id, look_id) SELECT lead_id, ? FROM shot WHERE id = ?').run(l, s); };
  try {
    // Ahead of background work, and it is yours: no early job.
    await pick(post, T); assert.equal(now().album, T); assert.equal(now().early, true); await keep('W2'); assert.deepEqual([...at(), now().looks, !!now().early], [A, 'whole', ['W2'], false]);
    // More of them don't disturb it, and are made together straight after.
    let n = jobs.started.length; await keep('W3'); await keep('W4'); assert.equal(jobs.started.length, n); done(['W2']); jobs.end('done'); assert.deepEqual(now().looks, ['W2', 'W3', 'W4']);
    // One taken off isn't worth starting again for, until nothing else is left to make.
    n = jobs.started.length; await keep('W4', false); assert.equal(jobs.started.length, n); done(['W3']); await post('film-queue', {}); assert.equal(now().album, T); assert.deepEqual(await items(), []);
    // Another album you asked for steps aside, and carries on straight after. A third one waits behind both.
    for (const id of [B, C]) { film(id, ''); await ask(id); film(id, 'Some film'); } assert.deepEqual(at(), [B, 'three']); await keep('W4'); assert.deepEqual(at(), [A, 'whole']); assert.deepEqual(await items(), [[A, 'whole'], [B, 'three'], [C, 'three']]);
    // A second shortlist waits for the first, not for the others. What you add to it, or take off, changes it while it waits.
    await keepOn(C, 'W2'); await keepOn(C, 'W5'); assert.deepEqual(await items(), [[A, 'whole'], [C, 'whole'], [B, 'three'], [C, 'three']]); await keepOn(C, 'W2', false); assert.deepEqual(JSON.parse((db.prepare("SELECT looks FROM film_queue WHERE proposal_id = ? AND kind = 'whole'").get(C) as any).looks), ['W5']);
    await keepOn(C, 'W5', false); assert.deepEqual(await items(), [[A, 'whole'], [B, 'three'], [C, 'three']]); done(['W4']); jobs.end('done'); assert.deepEqual(at(), [B, 'three']);
    // This album's own three photos are what you are looking at, so those are finished first. Opening the whole album says otherwise.
    act(db, { do: 'narrowed', album: album(B).id }, rev(db)); await keepOn(B, 'W2'); assert.deepEqual(at(), [B, 'three']); assert.deepEqual(await items(), [[B, 'three'], [B, 'whole'], [C, 'three']]);
    await post('film-open', { proposal: B, whole: true }); assert.deepEqual(at(), [B, 'whole']); assert.deepEqual(await items(), [[B, 'whole'], [B, 'three'], [C, 'three']]);
    done(['W2'], album(B).shots); jobs.end('done'); jobs.end('done'); jobs.end('done'); assert.equal(now().album, T); await show(); assert.equal(now().album, T); // all made
    // A photo chosen later is made too, and one Lightroom could not do isn't tried for ever.
    const extra = shots[9]; await post('album', { action: { do: 'add', album: album(A).id, shot: extra }, rev: rev(db) }); await post('film-queue', {}); assert.deepEqual(at(), [A, 'whole']);
    for (const l of ['W2', 'W3', 'W4']) db.prepare("INSERT INTO film_render (photo_id, look_id, problem) SELECT lead_id, ?, 'no' FROM shot WHERE id = ?").run(l, extra); jobs.end('done'); assert.equal(now().album, T); assert.deepEqual(queue(), []);
    // Stop is not argued with. Shortlisting another film is asking again.
    await keep('W5'); assert.equal(now().album, A); await post('stop', { films: true }); assert.equal(now().album, T); await show(); assert.equal(now().album, T); await keep('W5', false); await keep('W5'); assert.equal(now().album, A);
    // A failure says why, and waits for you. So does one that ends without all its pictures.
    jobs.end('stopped', { stage: 'put the films on the photos', error: 'Lightroom said no' }); assert.deepEqual(kinds(), [{ kind: 'whole', problem: 'Lightroom said no' }]); assert.equal(now().album, T); await show(); assert.equal(now().album, T);
    await keep('W5', false); await keep('W5'); assert.deepEqual(at(), [A, 'whole']); jobs.end('done'); assert.match(kinds()[0].problem, /did not make all/); assert.equal(now().album, T);
    // Lightroom was quit: a shortlist doesn't open it again. Once you ask for something, it comes back.
    await keep('W5', false); await keep('W5'); jobs.end('stopped', { stage: 'put the films on the photos', error: 'Lightroom was closed.' }); assert.equal(jobs.busy, false); assert.deepEqual(queue(), []); await keep('W5', false); await keep('W5'); assert.equal(jobs.busy, false);
    await post('early', {}); assert.deepEqual(at(), [A, 'whole']); done(['W5']); jobs.end('done');
    // Several in a row are waited for, so they are made in one go. Opening the page doesn't wait.
    (config.lightroom as any).keepMs = 300; db.exec(`DELETE FROM film_kept WHERE proposal_id = ${B}; DELETE FROM film_render WHERE look_id LIKE 'W%'`); await keep('W2'); await keep('W3'); assert.equal(now().album, T); assert.deepEqual((await post('film-queue', {})).queue.early.items.filter((x: any) => x.kind === 'whole').map((x: any) => x.album), [A]);
    await new Promise((ok) => setTimeout(ok, 450)); assert.deepEqual([...at(), now().looks], [A, 'whole', ['W2', 'W3', 'W4', 'W5']]); await post('stop', { films: true }); await keep('W2'); assert.equal(now().album, T); await show(); assert.deepEqual(at(), [A, 'whole']);
  } finally { Object.assign(config.lightroom, was); }
  for (const id of [T, C]) act(db, { do: 'unpick', album: album(id).id }, rev(db)); act(db, { do: 'remove', album: album(A).id, shot: shots[9] }, rev(db)); db.exec("DELETE FROM film_queue; DELETE FROM film_kept; DELETE FROM look WHERE id LIKE 'W%'"); start(); if (jobs.busy) jobs.end('interrupted');
});

test('queue: whole albums are made in the order you started them, and a later one never goes ahead by itself', async () => {
  start(); const film = (id: number, name: string) => db.prepare('UPDATE album SET film = ? WHERE proposal_id = ?').run(name, id), C = theme(shots.slice(4, 8)); act(db, { do: 'pick', proposal: C }, rev(db)); for (const shot of shots.slice(4, 8)) act(db, { do: 'add', album: album(C).id, shot }, rev(db));
  for (const id of [A, B, C]) act(db, { do: 'narrowed', album: album(id).id }, rev(db)); const more = ['W2', 'W3', 'W4', 'W5', 'W6']; more.forEach((id, i) => db.prepare('INSERT INTO look (id, name, grp, position) VALUES (?,?,?,?)').run(id, `Film ${id}`, 'RNI Test', 50 + i));
  const { settleMs, keepMs } = config.lightroom, was = { settleMs, keepMs }; Object.assign(config.lightroom, { settleMs: 0, keepMs: 0 });
  let on = await open(); const now = () => on.jobs.current!, at = () => [now().album, now().kind], keep = (id: number, look: string, yes = true) => on.post('film-keep', { proposal: id, look, keep: yes }), show = (id: number) => on.post('film-open', { proposal: id, whole: true }), items = async () => (await on.post('film-queue', {})).queue.items.map((q: any) => [q.album, q.kind]);
  const done = (looks: string[], id: number) => { for (const s of album(id).shots) for (const l of looks) db.prepare('INSERT OR IGNORE INTO film_render (photo_id, look_id) SELECT lead_id, ? FROM shot WHERE id = ?').run(l, s); };
  try {
    // B starts, and gets more films while it is made. A joins meanwhile, and opening its page doesn't put it ahead: B's other films come first.
    for (const id of [A, B, C]) film(id, 'Some film'); if (on.jobs.busy) on.jobs.end('interrupted'); db.exec('DELETE FROM film_queue'); for (const id of [A, B, C]) film(id, '');
    await keep(B, 'W2'); if (now().kind !== 'whole') on.jobs.end('interrupted'); assert.deepEqual([...at(), now().looks], [B, 'whole', ['W2']]); await keep(B, 'W3'); await keep(A, 'W2'); await show(A); await keep(B, 'W4');
    done(['W2'], B); on.jobs.end('done'); assert.deepEqual([...at(), now().looks], [B, 'whole', ['W2', 'W3', 'W4']]);
    // The same with a third one that you open, and with films added to one that waits.
    await keep(C, 'W5'); await show(C); await keep(A, 'W3'); assert.deepEqual((await items()).filter((x: any) => x[1] === 'whole'), [[B, 'whole'], [A, 'whole'], [C, 'whole']]);
    // A restart in the middle keeps the order, also when more films came in just before it.
    await keep(C, 'W6'); on.jobs.on = false; on = await open(); assert.deepEqual(at(), [B, 'whole']); assert.deepEqual((await items()).filter((x: any) => x[1] === 'whole'), [[B, 'whole'], [A, 'whole'], [C, 'whole']]);
    // Quitting Lightroom takes them out. They come back in the same order.
    on.jobs.end('stopped', { error: 'Lightroom was closed.' }); assert.deepEqual(kinds().filter((q) => q.kind === 'whole'), []); await on.post('early', {}); assert.deepEqual((await items()).filter((x: any) => x[1] === 'whole'), [[B, 'whole'], [A, 'whole'], [C, 'whole']]); assert.deepEqual(at(), [B, 'whole']);
    // Only you change it.
    await on.post('film-queue', { move: row(C, 'whole'), to: 'now' }); assert.deepEqual(at(), [C, 'whole']); done(['W5', 'W6'], C); on.jobs.end('done'); assert.deepEqual(at(), [B, 'whole']);
    done(more, B); on.jobs.end('done'); assert.deepEqual(at(), [A, 'whole']);
  } finally { Object.assign(config.lightroom, was); }
  act(db, { do: 'unpick', album: album(C).id }, rev(db)); db.exec("DELETE FROM film_queue; DELETE FROM film_kept; DELETE FROM film_early; DELETE FROM film_render WHERE look_id LIKE 'W%'; DELETE FROM look WHERE id LIKE 'W%'"); start(); if (on.jobs.busy) on.jobs.end('interrupted');
});
test('early: narrowing an album down never starts its previews over, and only a photo that was cut is replaced once you are done', async () => {
  start(); for (const l of [ID, 'N1']) db.prepare("INSERT OR IGNORE INTO look (id, name, grp, position) VALUES (?, ?, 'RNI Test', 60)").run(l, `Film ${l}`); const T = theme(shots.slice(4, 12)), { jobs, post } = await open(), was = config.lightroom.settleMs, now = () => jobs.current!, on = () => album(T).previews.photos.map((x) => x.shot);
  const go = (action: any) => post('album', { action: { album: album(T).id, ...action }, rev: rev(db) }), same = (a: number[], b: number[]) => assert.deepEqual(new Set(a), new Set(b)); (config.lightroom as any).settleMs = 0;
  try {
    await pick(post, T); for (const shot of shots.slice(4, 12)) await go({ do: 'add', shot }); const three = [...now().shots!], runs = jobs.started.length; assert.equal(now().album, T); same(three, on()); assert.equal(three.length, 3);
    // Cutting one that shows the films leaves the run going. It is no longer the album's own, and says so.
    await go({ do: 'cut', shot: three[0] }); await go({ do: 'cut', shot: shots.slice(4, 12).find((s) => !three.includes(s))! }); assert.equal(jobs.started.length, runs); assert.equal(jobs.busy, true); same(on(), three); assert.deepEqual(album(T).previews.photos.filter((x) => x.stand).map((x) => x.shot), [three[0]]);
    await post('film-open', { proposal: T }); same(on(), three); // opening the films meanwhile is fine too
    for (const s of three) for (const l of [ID, 'N1']) db.prepare('INSERT OR IGNORE INTO film_render (photo_id, look_id) SELECT lead_id, ? FROM shot WHERE id = ?').run(l, s); while (jobs.busy && now().album === T) jobs.end('done'); assert.equal(album(T).previews.status, 'ready');
    // A shortlist waits for the final photos before it goes on all of them.
    await post('film-keep', { proposal: T, look: 'N1', keep: true }); assert.ok(!(jobs.busy && now().album === T));
    await go({ do: 'narrowed' }); assert.deepEqual([now().album, now().kind, now().shots!.length], [T, 'whole', 6]); const next = on(); assert.ok(!next.includes(three[0])); assert.ok(three.slice(1).every((s) => next.includes(s))); assert.deepEqual(album(T).previews.photos.map((x) => x.done.length).sort(), [0, 2, 2]);
    for (const s of album(T).shots) db.prepare("INSERT OR IGNORE INTO film_render (photo_id, look_id) SELECT lead_id, 'N1' FROM shot WHERE id = ?").run(s); jobs.end('done'); assert.deepEqual([now().album, now().kind], [T, 'three']); same(now().shots!, next);
  } finally { (config.lightroom as any).settleMs = was; }
});
