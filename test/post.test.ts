import { home, photo } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, renameSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, test } from 'node:test';
const { finishStage, getRun, openDb, runShots } = await import('../src/db.ts'); const { exportAlbum, planExport } = await import('../src/export.ts'); const { finder } = await import('../src/jobs.ts');
const { Log } = await import('../src/log.ts');
const { act, pickerState, rev } = await import('../src/picker.ts');
const { cleared, filmWords, freshen, lensWords, monthWords, Posts } = await import('../src/post.ts');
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

const get = async (p = new Posts(db)) => p.state(run(), id), fresh = () => db.prepare('DELETE FROM post').run();
/** A text as it was left from when Claude wrote the first lines. */
const older = (text: string, openings: string[]) => { fresh(); db.prepare("INSERT INTO post (proposal_id, text, stats, openings, at, shots) VALUES (?, ?, ?, ?, 1, '[1]')").run(id, text, JSON.stringify(OLD), JSON.stringify(openings)); };
const FACTS = 'Film: Kodak Portra 400\nLenses: 50mm f/1.8, 24-70mm f/2.8\nWhere: Farhaven\nWhen: June and July 2020', OLD = { film: 'Film look: Kodak Portra 400', lens: 'Lenses: 50mm f/1.8, 24-70mm f/2.8', where: 'Where: Farhaven', when: 'When: June and July 2020' };

test('post: films, lenses and months in plain words', () => {
  assert.deepEqual(['Kodak Portra 400 v2', 'Kodak Gold 200 v3 faded', 'Kodachrome Generic v4 muted faded', 'Kodak Portra 160 II', 'Agfa RSX II v2', 'Aerochrome 07', 'Kodak Ektar 100 v2 cool fade', 'Fuji Superia 200 v2 normalised HC', 'Agfa Scala 200 ++', 'Polaroid 669 terribly expired', 'Kodak Gold 800 soft red cast', 'Ilford HP5', 'Agfacolor XP160 normalised'].map(filmWords),
    ['Kodak Portra 400', 'Kodak Gold 200, Faded', 'Kodachrome, Muted and Faded', 'Kodak Portra 160', 'Agfa RSX II', 'Kodak Aerochrome', 'Kodak Ektar 100, Cool and Faded', 'Fuji Superia 200, High Contrast', 'Agfa Scala 200', 'Polaroid 669, Expired', 'Kodak Gold 800, Soft Red Cast', 'Ilford HP5', 'Agfacolor XP 160']);
  assert.deepEqual(['RF100-300mm F4 L USM', 'RF14-20mm F2.8 L IS USM', 'RF40mm F2.2 STM', 'NIKKOR Z 24-120mm f/4 S', 'EF-S18-55mm f/3.5-5.6 IS', 'XF35mmF1.4 R', 'iPhone 15 Pro back triple camera 6.765mm f/1.78', 'Old Glass', ''].map(lensWords), ['100-300mm f/4', '14-20mm f/2.8', '40mm f/2.2', '24-120mm f/4', '18-55mm f/3.5-5.6', '35mm f/1.4', '', 'Old Glass', '']);
  const at = (y: number, m: number) => Date.UTC(y, m, 3) / 1000; assert.deepEqual([monthWords([at(2020, 5), null, at(2020, 5)]), monthWords([at(2020, 11), at(2020, 10)]), monthWords([at(2021, 0), at(2020, 11)]), monthWords([null])], ['June 2020', 'November and December 2020', 'December 2020 and January 2021', '']);
});

test('post: a place for your own words, and the facts from the album', async () => {
  fresh(); const s = await get(); assert.deepEqual(s, { text: `PLACEHOLDER\n\n${FACTS}`, unread: 0 });
  const p = new Posts(db); p.save(id, `My own line.\n\n${FACTS}\nThanks, Mum`); assert.equal((await get()).text, `My own line.\n\n${FACTS}\nThanks, Mum`); p.save(id, ''); assert.equal((await get()).text, ''); // cleared on purpose
  assert.throws(() => p.save(id, 'x'.repeat(2201)), /2,200/); await assert.rejects(p.state(run(), 999), /no longer picked/);
});

test('post: what Claude wrote in an older text makes way once, and your own words stay', async () => {
  const said = ['One.\nAnd one.', 'Two.'];
  for (const o of said) { older(`${o}\n\n${FACTS}\nThanks, Mum`, said); assert.equal((await get()).text, `PLACEHOLDER\n\n${FACTS}\nThanks, Mum`); }
  older(`Two. And a bit of mine.\n\n${FACTS}`, said); assert.equal((await get()).text, `Two. And a bit of mine.\n\n${FACTS}`);
  older('Two.', said); assert.equal((await get()).text, 'PLACEHOLDER'); new Posts(db).save(id, 'Two.'); assert.equal((await get()).text, 'Two.'); // typed by you this time
  assert.equal(cleared('Two.\nMine', said), 'Two.\nMine'); assert.equal(cleared('', ['']), '');
});

test('post: the facts follow the album, except where you changed them', async () => {
  fresh(); await get(); new Posts(db).save(id, `One.\n\n${FACTS.replace('Farhaven', 'by the sea')}`);
  act(db, { do: 'film', album, film: 'Kodak Gold 200 v3 faded (X Negative - Pro)' }, rev(db)); act(db, { do: 'remove', album, shot: shots[0].id }, rev(db));
  assert.equal((await get()).text, 'One.\n\nFilm: Kodak Gold 200, Faded\nLens: 50mm f/1.8\nWhere: by the sea\nWhen: June and July 2020');
  // A line from before films were in title case, and were called a film look, follows too.
  older('Mine.\n\nFilm look: Kodak Gold 200, faded', []); db.prepare('UPDATE post SET stats = ?').run(JSON.stringify({ film: 'Film look: Kodak Gold 200, faded' })); assert.equal((await get()).text, 'Mine.\n\nFilm: Kodak Gold 200, Faded');
  assert.equal(freshen('a\nLens: x', { lens: 'Lens: x' }, {}), 'a'); act(db, { do: 'add', album, shot: shots[0].id }, rev(db));
});

test('post: lenses of photos read before they were kept come from the originals, when those are there', async () => {
  fresh(); db.prepare('UPDATE photo SET lens = NULL').run(); renameSync(join(folder, 'SECRET0.jpg'), join(home, 'away.jpg'));
  let s = await get(); assert.match(s.text!, /\nLens: 50mm f\/1\.8\n/); assert.equal(s.unread, 1);
  renameSync(join(home, 'away.jpg'), join(folder, 'SECRET0.jpg')); s = await get(); assert.match(s.text!, /\nLenses: 50mm f\/1\.8, 24-70mm f\/2\.8\n/); assert.equal(s.unread, 0);
});

/** Nothing here may ask Claude anything. */
const never = { ask: async (): Promise<any> => { throw new Error('Claude was asked'); } };
test('post: over the page, every finalized album has a text, and a trip that is done gets no new one', async () => {
  fresh(); const s = await serve(db, log, 0, undefined, undefined, undefined, undefined, never), at = `http://127.0.0.1:${(s.address() as AddressInfo).port}/api/`; after(() => { s.closeAllConnections(); s.close(); });
  const post = (b: object) => fetch(`${at}post`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip, album: id, ...b }) }), all = async () => (await fetch(`${at}posts?trip=${trip}`)).json() as Promise<any>;
  assert.deepEqual(await all(), {}); act(db, { do: 'narrowed', album }, rev(db)); act(db, { do: 'final', album, on: true }, rev(db)); assert.match((await all())[id].text, /^PLACEHOLDER\n\nFilm: /);
  assert.equal((await (await post({ do: 'save', text: 'Mine.\n\nRest' })).json() as any).text, 'Mine.\n\nRest'); assert.equal((await all())[id].text, 'Mine.\n\nRest');
  assert.equal((await post({ do: 'write' })).status, 400); assert.equal((await post({ do: 'save', text: 'x', album: 999 })).status, 400);
  const was = (db.prepare('SELECT stages FROM run WHERE id = ?').get(trip) as { stages: string }).stages; fresh(); finishStage(db, trip, 'finish', { files: 4 }); assert.equal((await all())[id].text, null); db.prepare('UPDATE run SET stages = ? WHERE id = ?').run(was, trip);
});

test('the last page opens a folder in Finder, but only one the tool made', async () => {
  const was = finder.open, opened: string[] = [], out = join(home, 'out'); finder.open = async (d) => { opened.push(d); }; const app = finder.lightroom; let started = 0; finder.lightroom = async () => { started++; };
  const s = await serve(db, log, 0, undefined, undefined, undefined, undefined, never), open = async (b: object) => { const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/api/open`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip, ...b }) }); return r.status; };
  after(() => { finder.open = was; finder.lightroom = app; s.closeAllConnections(); s.close(); });
  finishStage(db, trip, 'export', { home: out }); assert.deepEqual([await open({ album: id }), await open({})], [400, 400]);
  for (const p of await planExport(db, run(), out)) await exportAlbum(log, run(), p);
  assert.deepEqual([await open({ album: id, dir: '/etc' }), await open({})], [200, 200]); assert.deepEqual(opened, [join(out, 'Rain'), out]); assert.deepEqual([await open({ lightroom: true }), started, opened.length], [200, 1, 2]);
});
