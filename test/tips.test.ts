import { home, photo, reply } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import sharp from 'sharp';
process.env.ALBUMS_PACK_FOLDERS = join(home, 'no pack'); process.env.ALBUMS_LIGHTROOM = join(home, 'lightroom');
const { Claude } = await import('../src/claude.ts');
const { config, paths } = await import('../src/config.ts');
const { getRun, openDb, runShots } = await import('../src/db.ts');
const { Jobs } = await import('../src/jobs.ts');
const { Log } = await import('../src/log.ts');
const { act, pickerState, rev } = await import('../src/picker.ts');
const { filmPath, keepFilm } = await import('../src/previews.ts');
const { serve } = await import('../src/server.ts');
const { advise, standFor } = await import('../src/stages/advise.ts');
const { prepare } = await import('../src/stages/prepare.ts');
const { adviseDue, missed, showTips } = await import('../src/tips.ts');

const db = openDb(), log = new Log('test', true), folder = join(home, 'photos'); mkdirSync(folder);
for (let i = 0; i < 4; i++) await photo(join(folder, `F${i}.jpg`), { seed: 40 + i * 9, minute: i * 70 });
const run = await prepare(db, log, folder, 'A trip'), shots = runShots(db, run);
const looks = Array.from({ length: 32 }, (_, i) => `L${i}`); looks.forEach((id, i) => db.prepare("INSERT INTO look (id, name, grp, position) VALUES (?, ?, 'RNI Test', ?)").run(id, `Secret film ${id}`, i));
/** L0 and L1 come out the same. The others all differ. */
const colour = (i: number) => { const k = Math.max(1, i); return { r: (k * 67) % 256, g: (k * 131) % 256, b: (k * 29) % 256 }; };
for (const { lead } of shots) for (const [i, id] of ['base', ...looks].entries()) {
  mkdirSync(dirname(filmPath(lead, id)), { recursive: true }); writeFileSync(filmPath(lead, id), await sharp({ create: { width: 90, height: 60, channels: 3, background: colour(i - 1) } }).jpeg().toBuffer());
  if (id === 'base') db.prepare("INSERT INTO film_base (photo_id, base) VALUES (?, '{}')").run(lead); else db.prepare("INSERT INTO film_render (photo_id, look_id, problem) VALUES (?, ?, '')").run(lead, id);
}
const make = (title: string) => {
  const id = Number(db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?, ?, 'colour', 1, 0, ?)").run(run, title, JSON.stringify({ same: 'Quiet corners', films: [] })).lastInsertRowid); db.prepare('INSERT INTO gathered (proposal_id) VALUES (?)').run(id);
  act(db, { do: 'pick', proposal: id }, rev(db)); const album = pickerState(db, run).proposals.find((p) => p.id === id)!.album!.id;
  for (const s of shots.slice(0, 3)) act(db, { do: 'add', album, shot: s.id }, rev(db)); act(db, { do: 'shape', album, shape: 'landscape' }, rev(db)); return { id, album };
};
const due = () => adviseDue(db, getRun(db, String(run))).map((x) => x.album);
/** Stands in for Claude: names these films by the number they have among those shown. */
let asked: string[] = [];
const answers = (picks: { number: number; worth: number; why: string }[]) => new Claude(log, async (_args, message) => {
  const c = JSON.parse(message).message.content; asked.push(c[0].text); const files = readdirSync(paths.copies()).filter((f) => f.startsWith('strip-films-')).sort();
  return { stdout: reply({ codes_seen: files.map((f) => f.match(/-([A-Z]{3})\.jpg$/)![1]), picks }), stderr: '', code: 0 };
});

test('films that stand for the others: twins go together, never more than asked for', () => {
  const at = (v: number) => [v, 0, 0], films = [0, 0.001, 0.5, 0.501, 1].map((v, i) => ({ id: `${i}`, at: at(v) }));
  const all = standFor(films, 60, 0.02); assert.equal(all.length, 3); assert.equal(all.filter((x) => '01'.includes(x)).length, 1); assert.equal(all.filter((x) => '23'.includes(x)).length, 1); assert.ok(all.includes('4'));
  assert.equal(standFor(films, 2, 0.02).length, 2); assert.deepEqual(standFor([], 60, 0.02), []);
});

test('films you missed: Claude judges the pictures once, and what you have or had is left out here', async () => {
  const { id, album } = make('One'); assert.deepEqual(due(), []); // not narrowed down yet
  act(db, { do: 'narrowed', album }, rev(db)); assert.deepEqual(due(), [id]);
  act(db, { do: 'film', album, film: 'Some film' }, rev(db)); assert.deepEqual(due(), []); act(db, { do: 'film', album, film: '' }, rev(db)); // nothing to add once it has its film
  keepFilm(db, id, 'L9', true);
  const why = 'Warm  wood '; await advise(db, log, answers([{ number: 3, worth: 8, why }, { number: 1, worth: 10, why }, { number: 5, worth: 7, why }, { number: 7, worth: 9, why }, { number: 9, worth: 9, why }, { number: 11, worth: 8, why }]), run, id);
  assert.equal(asked.length, 1); assert.ok(!/Secret|L9|RNI/.test(asked[0])); assert.match(asked[0], /31 film looks/); // the twins are shown as one
  assert.deepEqual(readdirSync(paths.copies()).filter((f) => f.startsWith('strip-films-')), []); assert.deepEqual(due(), []);
  const list = (kept: string[], off: string[] = []) => missed(db, id, kept, off).list.map((x) => x.look), full = list(['L31']); assert.equal(full.length, 3); assert.ok(['L0', 'L1'].includes(full[0]));
  assert.deepEqual(list([]), []); // nothing leads you before you have a shortlist
  assert.equal(missed(db, id, ['L31']).list[0].why, 'Warm wood');
  for (const twin of ['L0', 'L1']) { assert.ok(!list([twin]).some((x) => ['L0', 'L1'].includes(x))); assert.ok(!list(['L31'], [twin]).some((x) => ['L0', 'L1'].includes(x))); }
  assert.ok(!list(['L31', full[1]]).includes(full[1])); assert.equal(list(['L31', full[1]]).length, 3); // the next one moves up
  showTips(db, id, full); assert.deepEqual(missed(db, id, ['L31', full[0]]), { list: missed(db, id, ['L31']).list, seen: true }); assert.deepEqual(list(['L31', full[0]]), full); // adding one doesn't take it off the page
  const other = pickerState(db, run).proposals.find((p) => p.id === id)!.album!; assert.equal(other.tips.seen, true);
});

class Pretend extends Jobs {
  on = false; started: any[] = [];
  get busy() { return this.on; }
  start(what: any) { assert.ok(!this.on); this.on = true; this.started.push(what); this.last = this.current; return this.current = { ...what, folder: null, state: 'running', stage: 'x', done: 0, total: 0, started: `${this.started.length}`, error: '', logs: '' }; }
  stop() { this.end('interrupted'); }
  end(state: any, more = {}) { Object.assign(this.current!, { state, ...more }); this.on = false; this.onEnd(this.current!); }
}
test('films you missed: found by itself, makes way for what you ask, and is not argued with after a stop or a failure', async () => {
  const { id, album } = make('Two'); act(db, { do: 'narrowed', album }, rev(db)); assert.deepEqual(due(), [id]);
  const claude = new Pretend(log), s = await serve(db, log, 0, claude, undefined, new Pretend(log), new Pretend(log)); after(() => { s.closeAllConnections(); s.close(); });
  const post = async (what: string, body: object) => (await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/api/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip: run, ...body }) })).json() as any, steps = () => claude.started.map((x) => x.step), soon = () => new Promise((ok) => setTimeout(ok, 60));
  await soon(); assert.deepEqual(steps(), ['advise']); assert.equal(claude.started[0].album, id); assert.equal(claude.started[0].early, true);
  await post('run', { step: 'look' }); await soon(); assert.deepEqual(steps(), ['advise', 'look']); // yours goes first
  claude.end('done'); await soon(); assert.deepEqual(steps(), ['advise', 'look', 'advise']); // and it carries on after
  await post('stop', {}); await soon(); assert.equal(claude.on, false); assert.equal(steps().length, 3);
  await post('run', { step: 'advise' }); await soon(); assert.equal(steps().length, 4); // Try again
  claude.end('stopped', { error: 'no' }); await soon(); assert.equal(steps().length, 4);
  await post('run', { step: 'advise' }); await soon(); db.prepare("INSERT INTO film_tip (proposal_id, photos, picks) VALUES (?, ?, '[]')").run(id, JSON.stringify(shots.slice(0, 3).map((x) => x.lead).sort())); claude.end('done'); await soon(); assert.equal(steps().length, 5); // nothing found is an answer too
  assert.deepEqual(pickerState(db, run).proposals.find((p) => p.id === id)!.album!.tips, { list: [], seen: false });
});
