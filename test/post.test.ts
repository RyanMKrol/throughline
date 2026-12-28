import { home, photo } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import sharp from 'sharp';
import type { Ask } from '../src/claude.ts';
const { Halted, PlanLimit } = await import('../src/claude.ts');
const { finishStage, getRun, openDb, runShots } = await import('../src/db.ts'); const { exportAlbum, planExport } = await import('../src/export.ts'); const { finder } = await import('../src/jobs.ts');
const { Log } = await import('../src/log.ts');
const { act, pickerState, rev } = await import('../src/picker.ts');
const { filmWords, freshen, lensWords, monthWords, Posts } = await import('../src/post.ts');
const { filmPath } = await import('../src/previews.ts');
const { editPlace, readOutings } = await import('../src/places.ts');
const { serve } = await import('../src/server.ts');
const { prepare } = await import('../src/stages/prepare.ts');

const db = openDb(), log = new Log('test', true), folder = join(home, 'photos'); mkdirSync(folder);
const LENSES = ['XX24-70mm F2.8 L', 'XX50mm F1.8 STM', 'XX50mm F1.8 STM', 'XX50mm F1.8 STM'];
for (let i = 0; i < 4; i++) await photo(join(folder, `SECRET${i}.jpg`), { seed: 40 + i * 9, minute: i * 70 + (i > 1 ? 30 * 1440 : 0), lat: 10.5, lon: 20.5, lens: LENSES[i] });
const trip = await prepare(db, log, folder, 'A trip'), run = () => getRun(db, String(trip)), shots = runShots(db, trip);
const id = Number(db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?, 'Rain', 'shape', 1, 0, ?)").run(trip, JSON.stringify({ films: [], fixes: [], lookInWords: '', pack: '', same: 'wet' })).lastInsertRowid);
[['A', 'Kodak Portra 400 v2'], ['B', 'Kodak Gold 200 v3 faded']].forEach((l, i) => db.prepare("INSERT INTO look (id, name, grp, position) VALUES (?,?,'X Negative - Pro',?)").run(...l, i));
act(db, { do: 'pick', proposal: id }, rev(db)); const album = pickerState(db, trip).proposals[0].album!.id;
for (const s of shots.slice(0, 3)) act(db, { do: 'add', album, shot: s.id }, rev(db)); act(db, { do: 'film', album, film: 'Kodak Portra 400 v2' }, rev(db));
for (const o of readOutings(db, trip)) editPlace(db, trip, { do: 'name', start: o.start, name: 'The Pier, Farhaven' });
mkdirSync(dirname(filmPath(shots[0].lead, 'A')), { recursive: true }); writeFileSync(filmPath(shots[0].lead, 'A'), await sharp({ create: { width: 300, height: 200, channels: 3, background: '#865' } }).jpeg().toBuffer());

function pretend(...answers: (string[] | Error)[]) {
  const asked: Ask<any>[] = [];
  return { asked, ask: async (q: Ask<any>): Promise<any> => { asked.push(q); const a = answers[asked.length - 1]; if (!a) return new Promise((_, no) => q.signal!.addEventListener('abort', () => no(new Halted('caption: stopped')))); if (a instanceof Error) throw a; const wrong = q.check?.({ openings: a }); if (wrong) throw new Error(`caption: ${wrong}`); return { openings: a }; } };
}
const done = async (p: InstanceType<typeof Posts>) => { for (let i = 0; p.busy && i < 400; i++) await new Promise((r) => setTimeout(r, 5)); assert.equal(p.busy, false); return p.state(run(), id); };
const fresh = () => db.prepare('DELETE FROM post').run();
const FACTS = 'Film look: Kodak Portra 400\nLenses: 50mm f/1.8, 24-70mm f/2.8\nWhere: Farhaven\nWhen: June and July 2020';

test('post: films, lenses and months in plain words', () => {
  assert.deepEqual(['Kodak Portra 400 v2', 'Kodak Gold 200 v3 faded', 'Kodachrome Generic v4 muted faded', 'Kodak Portra 160 II', 'Agfa RSX II v2', 'Aerochrome 07', 'Kodak Ektar 100 v2 cool fade', 'Fuji Superia 200 v2 normalised HC', 'Agfa Scala 200 ++', 'Polaroid 669 terribly expired', 'Kodak Gold 800 soft red cast', 'Ilford HP5', 'Agfacolor XP160 normalised'].map(filmWords),
    ['Kodak Portra 400', 'Kodak Gold 200, faded', 'Kodachrome, muted and faded', 'Kodak Portra 160', 'Agfa RSX II', 'Kodak Aerochrome', 'Kodak Ektar 100, cool and faded', 'Fuji Superia 200, high contrast', 'Agfa Scala 200', 'Polaroid 669, expired', 'Kodak Gold 800, soft red cast', 'Ilford HP5', 'Agfacolor XP 160']);
  assert.deepEqual(['RF100-300mm F4 L USM', 'RF14-20mm F2.8 L IS USM', 'RF40mm F2.2 STM', 'NIKKOR Z 24-120mm f/4 S', 'EF-S18-55mm f/3.5-5.6 IS', 'XF35mmF1.4 R', 'iPhone 15 Pro back triple camera 6.765mm f/1.78', 'Old Glass', ''].map(lensWords), ['100-300mm f/4', '14-20mm f/2.8', '40mm f/2.2', '24-120mm f/4', '18-55mm f/3.5-5.6', '35mm f/1.4', '', 'Old Glass', '']);
  const at = (y: number, m: number) => Date.UTC(y, m, 3) / 1000; assert.deepEqual([monthWords([at(2020, 5), null, at(2020, 5)]), monthWords([at(2020, 11), at(2020, 10)]), monthWords([at(2021, 0), at(2020, 11)]), monthWords([null])], ['June 2020', 'November and December 2020', 'December 2020 and January 2021', '']);
});

test('post: an opening from Claude, and the facts from the album', async () => {
  fresh(); const c = pretend(['Wet roofs.\nWet dogs.', 'Second.', 'Third.']), p = new Posts(db, c); p.write(run(), id); assert.deepEqual(p.writing, [{ trip, album: id, title: 'Rain' }]); assert.equal((await p.state(run(), id)).text, null);
  const s = await done(p); assert.equal(s.text, `Wet roofs.\nWet dogs.\n\n${FACTS}`); assert.deepEqual([s.problem, s.asks, s.unread], ['', false, 0]); 
  // Nothing about the camera, the date or the file goes along, and it is told which photos lack the film.
  assert.doesNotMatch(c.asked[0].text, /SECRET|2020|10\.5|mm|Portra/); assert.equal(c.asked[0].pictures!.length, 3); assert.match(c.asked[0].text, /without the film[^:]*: \w{3}, \w{3}\./); assert.match(c.asked[0].text, /The Pier, Farhaven/);
  for (const bad of [['One.'], ['One — two.', 'x'], ['Nice! ', 'x'], ['x'.repeat(300), 'x'], ['', 'x']]) assert.ok(c.asked[0].check!({ openings: bad }), bad[0]);
});

test('post: other openings come at once, keep what you changed below, and then Claude is asked for more', async () => {
  fresh(); const c = pretend(['One.', 'Two.'], ['Three.', 'Four.']), p = new Posts(db, c); p.write(run(), id); await done(p);
  p.save(id, `My own line.\n\n${FACTS}\nThanks, Mum`); p.write(run(), id); assert.equal(p.busy, false); let s = await p.state(run(), id); assert.equal(s.text, `Two.\n\n${FACTS}\nThanks, Mum`); assert.equal(s.asks, true);
  p.write(run(), id); s = await done(p); assert.equal(s.text, `Three.\n\n${FACTS}\nThanks, Mum`); assert.match(c.asked[1].text, /seen these openings.*\n- One\.\n- Two\./); assert.equal(s.asks, false);
  p.save(id, 'Just this'); p.write(run(), id); assert.equal((await p.state(run(), id)).text, `Four.\n\n${FACTS}`); assert.throws(() => p.save(id, 'x'.repeat(2201)), /2,200/);
});

test('post: the facts follow the album, except where you changed them', async () => {
  fresh(); const p = new Posts(db, pretend(['One.', 'Two.'], ['Three.', 'Four.'])); p.write(run(), id); await done(p); p.save(id, `One.\n\n${FACTS.replace('Farhaven', 'by the sea')}`);
  act(db, { do: 'film', album, film: 'Kodak Gold 200 v3 faded (X Negative - Pro)' }, rev(db)); act(db, { do: 'remove', album, shot: shots[0].id }, rev(db));
  const s = await p.state(run(), id); assert.equal(s.text, 'One.\n\nFilm look: Kodak Gold 200, faded\nLens: 50mm f/1.8\nWhere: by the sea\nWhen: June and July 2020'); assert.equal(s.asks, true); // it is about other photos now
  assert.equal(freshen('a\nLens: x', { lens: 'Lens: x' }, {}), 'a'); act(db, { do: 'add', album, shot: shots[0].id }, rev(db));
});

test('post: lenses of photos read before they were kept come from the originals, when those are there', async () => {
  fresh(); db.prepare('UPDATE photo SET lens = NULL').run(); renameSync(join(folder, 'SECRET0.jpg'), join(home, 'away.jpg')); const p = new Posts(db, pretend(['One.', 'Two.'])); p.write(run(), id);
  let s = await done(p); assert.match(s.text!, /\nLens: 50mm f\/1\.8\n/); assert.equal(s.unread, 1);
  renameSync(join(home, 'away.jpg'), join(folder, 'SECRET0.jpg')); s = await p.state(run(), id); assert.match(s.text!, /\nLenses: 50mm f\/1\.8, 24-70mm f\/2\.8\n/); assert.equal(s.unread, 0);
});

test('post: what goes wrong is said, and stopping leaves nothing', async () => {
  fresh(); const p = new Posts(db, pretend(new PlanLimit('limit'), new Error('caption: odd'))); p.write(run(), id); assert.match((await done(p)).problem, /allowance is used up/); p.write(run(), id); const s = await done(p); assert.equal(s.problem, "That didn't work: odd"); assert.equal(s.text, null);
  const q = new Posts(db, pretend()); q.write(run(), id); await q.stop(trip); assert.equal(q.busy, false); assert.deepEqual([(await q.state(run(), id)).text, (await q.state(run(), id)).problem], [null, '']); assert.throws(() => q.write(run(), 999), /no longer picked/);
});

test('post: over the page', async () => {
  fresh(); const s = await serve(db, log, 0, undefined, undefined, undefined, undefined, pretend(['One.', 'Two.'])), at = `http://127.0.0.1:${(s.address() as AddressInfo).port}/api/`; after(() => { s.closeAllConnections(); s.close(); });
  const post = (b: object) => fetch(`${at}post`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip, album: id, ...b }) }), get = async () => (await fetch(`${at}post?trip=${trip}&album=${id}`)).json() as Promise<any>;
  assert.equal((await post({ do: 'write' })).status, 200); for (let i = 0; (await get()).doing && i < 200; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal((await (await post({ do: 'save', text: 'Mine.\n\nRest' })).json() as any).text, 'Mine.\n\nRest'); assert.deepEqual(await (await fetch(`${at}posts?trip=${trip}`)).json(), {}); // not finalized yet
  assert.equal((await post({ do: 'dance' })).status, 400); assert.equal((await post({ do: 'write', album: 999 })).status, 400);
});

test('post: every finalized album gets a draft by itself, once, and one that failed waits for you', async () => {
  fresh(); const c = pretend(new Error('caption: odd'), ['One.', 'Two.']), p = new Posts(db, c); p.missing(run()); assert.equal(p.busy, false); assert.deepEqual(await p.all(run()), {});
  act(db, { do: 'narrowed', album }, rev(db)); act(db, { do: 'final', album, on: true }, rev(db));
  p.missing(run()); await done(p); assert.match((await p.all(run()))[id].problem, /odd/); p.missing(run()); assert.equal(c.asked.length, 1);
  p.write(run(), id); await done(p); assert.match((await p.all(run()))[id].text!, /^One\./); p.missing(run()); assert.equal(c.asked.length, 2);
});

test('the last page opens a folder in Finder, but only one the tool made', async () => {
  const was = finder.open, opened: string[] = [], out = join(home, 'out'); finder.open = async (d) => { opened.push(d); }; const app = finder.lightroom; let started = 0; finder.lightroom = async () => { started++; };
  const s = await serve(db, log, 0, undefined, undefined, undefined, undefined, pretend()), open = async (b: object) => { const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/api/open`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip, ...b }) }); return r.status; };
  after(() => { finder.open = was; finder.lightroom = app; s.closeAllConnections(); s.close(); });
  finishStage(db, trip, 'export', { home: out }); assert.deepEqual([await open({ album: id }), await open({})], [400, 400]);
  for (const p of await planExport(db, run(), out)) await exportAlbum(log, run(), p);
  assert.deepEqual([await open({ album: id, dir: '/etc' }), await open({})], [200, 200]); assert.deepEqual(opened, [join(out, 'Rain'), out]); assert.deepEqual([await open({ lightroom: true }), started, opened.length], [200, 1, 2]);
});
