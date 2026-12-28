import { home, photo, reply } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import sharp from 'sharp';
process.env.ALBUMS_PACK_FOLDERS = join(home, 'no pack'); process.env.ALBUMS_LIGHTROOM = join(home, 'lightroom');
const { alike, likeness } = await import('../src/alike.ts');
const { Claude } = await import('../src/claude.ts');
const { paths } = await import('../src/config.ts');
const { finishStage, getRun, openDb, runShots } = await import('../src/db.ts');
const { codeFor } = await import('../src/images.ts');
const { Jobs } = await import('../src/jobs.ts');
const { Log } = await import('../src/log.ts');
const { config } = await import('../src/config.ts');
const { act, pickerState, rev, setFrame } = await import('../src/picker.ts');
const { planReview } = await import('../src/plans.ts');
const { catalogPath, filmPath } = await import('../src/previews.ts');
const { beside, filmWants, leftOut, moreLike, pickedFor, reviewDue, reviewState, setTrying, trying, turnDown } = await import('../src/review.ts');
const { serve } = await import('../src/server.ts');
const { prepare } = await import('../src/stages/prepare.ts');
const { review } = await import('../src/stages/review.ts');

// Eight photos at four places, two an outing, and two albums. The third place is in neither.
const db = openDb(), log = new Log('test', true), folder = join(home, 'photos'); mkdirSync(folder);
for (let i = 0; i < 8; i++) await photo(join(folder, `F${i}.jpg`), { seed: 40 + i * 9, minute: Math.floor(i / 2) * 300 + (i % 2) * 5 });
const run = await prepare(db, log, folder, 'A trip'), ids = runShots(db, run).map((s) => s.id), trip = () => getRun(db, String(run));
db.prepare("INSERT INTO look (id, name, grp, position) VALUES ('L', 'Made-up film', 'RNI Test', 0)").run();
(db.prepare('SELECT start_shot s FROM outing WHERE run_id = ? ORDER BY start_shot').all(run) as { s: number }[]).forEach((o, i) => db.prepare('UPDATE outing SET name = ?, confirmed = 1 WHERE start_shot = ?').run(`Stop ${i + 1}, Farhaven`, o.s));
ids.forEach((id, i) => db.prepare('UPDATE shot SET note = ?, scene = ? WHERE id = ?').run(JSON.stringify({ subject: `Roof ${i}`, description: 'Tiles.', light: 'soft', clear_failure: false }), `scene ${i}`, id));
const make = (title: string, mine: number[]) => {
  const p = Number(db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?, ?, 'subject', 1, 0, ?)").run(run, title, JSON.stringify({ same: 'Stacked roofs', films: [] })).lastInsertRowid); db.prepare('INSERT INTO gathered (proposal_id) VALUES (?)').run(p);
  ids.forEach((s, i) => db.prepare('INSERT INTO fit VALUES (?,?,?)').run(p, s, 9 - (i % 3)));
  act(db, { do: 'pick', proposal: p }, rev(db)); const album = pickerState(db, run).proposals.find((x) => x.id === p)!.album!.id;
  for (const s of mine) act(db, { do: 'add', album, shot: ids[s] }, rev(db));
  act(db, { do: 'shape', album, shape: 'landscape' }, rev(db)); act(db, { do: 'narrowed', album }, rev(db)); act(db, { do: 'film', album, film: 'Made-up film' }, rev(db)); return { p, album };
};
const a = make('Roofs', [0, 1, 2]), b = make('Doors', [6, 7]), of = (x: { p: number }) => pickerState(db, run).proposals.find((p) => p.id === x.p)!.album!, now = () => reviewState(db, trip(), pickerState(db, run).proposals);
const final = (x: { album: number }, on = true) => act(db, { do: 'final', album: x.album, on }, rev(db)), code = (i: number) => codeFor(ids[i]);
const film = async (i: number) => { const { lead } = runShots(db, run)[i]; mkdirSync(dirname(filmPath(lead, 'L')), { recursive: true }); writeFileSync(filmPath(lead, 'L'), await sharp({ create: { width: 90, height: 60, channels: 3, background: '#a63' } }).jpeg().toBuffer()); db.prepare("INSERT OR IGNORE INTO film_render (photo_id, look_id, problem) VALUES (?, 'L', '')").run(lead); };

/** Stands in for Claude. It reads the codes off the files, as the real one does off the pictures. */
let asked: { name: string; text: string; codes: string[] }[] = [];
const pretend = (over: Record<string, unknown> = {}) => new Claude(log, async (args, message) => {
  const c = JSON.parse(message).message.content, text: string = c[0].text, schema = JSON.parse(args[args.indexOf('--json-schema') + 1]).properties, files = new Map(readdirSync(paths.copies()).filter((f) => !f.endsWith('.tmp')).map((f) => [readFileSync(join(paths.copies(), f)).toString('base64'), f.match(/-([A-Z]{3})(-|\.)/)?.[1] ?? '?']));
  const codes = c.slice(1).map((x: any) => files.get(x.source.data)), name = schema.better ? 'versions' : schema.see ? 'scout' : schema.ideas ? 'album' : 'together', roofs = text.includes('"Roofs"'); asked.push({ name, text, codes });
  const all: Record<string, unknown> = { versions: { better: [] }, scout: { see: roofs ? [code(6)] : [] },
    album: roofs ? { say: `Calm, and ${code(0)} opens it well.`, ideas: [{ what: 'add', photo: code(4), instead_of: code(2), worth: 9, why: 'Stop 3 has a roof too' }, { what: 'swap', photo: code(6), instead_of: code(1), worth: 8, why: 'Stronger  shape' }, { what: 'cut', photo: code(2), instead_of: '', worth: 5, why: 'A bit soft' }] } : { say: 'Good to go.', ideas: codes.includes(code(5)) ? [{ what: 'add', photo: code(5), instead_of: '', worth: 8, why: 'No other door like it' }] : [] },
    together: { say: 'Warm.', order: [b.p], covers: [{ album: a.p, number: 3, worth: 8, why: 'Reads small' }, { album: b.p, number: 1, worth: 9, why: 'It is the cover' }], notes: [{ what: 'film', albums: [a.p, b.p], worth: 8, why: 'One warm, one cold' }, { what: 'mix', albums: [a.p], worth: 3, why: 'x' }], adds: [{ album: b.p, photo: code(5), worth: 8, why: 'No other door like it' }, { album: a.p, photo: code(4), worth: 8, why: 'Said already' }, { album: a.p, photo: code(0), worth: 9, why: 'It is in there' }, { album: b.p, photo: code(3), worth: 5, why: 'A bit more' }] } };
  return { stdout: reply({ codes_seen: codes, ...(over[name] ?? all[name]) as object }), stderr: '', code: 0 };
});

test('what is held next to an album: places it does not have come first, then other scenes', () => {
  const s = (id: number, scene: string, more = {}) => ({ id, scene, mark: null, note: null, width: 3, height: 2, ...more }) as any;
  const all = [s(1, 'a'), s(2, 'a'), s(3, 'b'), s(4, 'c'), s(5, 'd'), s(6, 'e'), s(7, 'f'), s(8, 'g', { mark: 'no' }), s(9, 'h', { width: 2, height: 3 }), s(10, 'i', { note: { clear_failure: true } })];
  assert.deepEqual(leftOut(all, { shots: [1], cut: [], shape: 'landscape' }).map((x) => x.id), [2, 3, 4, 5, 6, 7]); assert.ok(leftOut(all, { shots: [1], cut: [4], shape: 'portrait' }).some((x) => x.id === 9));
  const place = new Map([[1, 'Here'], [2, 'Here'], [3, 'Here'], [4, 'There'], [5, 'There'], [6, 'There'], [7, 'There']]);
  assert.deepEqual(beside([all[0]], all.slice(1, 7), place).map((x) => x.id), [4, 5, 6, 3, 7]); // three from the place it lacks, then the best of the rest, and no more of a scene it has
  assert.deepEqual(beside([all[0]], [s(2, 'a', { mark: 'yes' }), ...all.slice(2, 7)], place).map((x) => x.id), [4, 5, 6, 2, 3, 7]); // one you marked yes could be better than the one you have
  assert.deepEqual(beside([all[0]], all.slice(1, 7), place, 2).map((x) => x.id), [4, 5]);
});

test('more like this: photos of the same thing, by what their notes say, and never one you cut', () => {
  const s = (id: number, subject: string, more = {}) => ({ id, scene: `s${id}`, mark: null, tier: 'UNKNOWN', width: 3, height: 2, note: { subject, description: subject, scene_label: subject, place_guess: '' }, ...more }) as any;
  const all = [s(1, 'Harbour lighthouse at dusk'), s(2, 'Lighthouse behind two boats in the harbour'), s(3, 'A lighthouses lamp'), s(4, 'Street with a bakery'), s(5, 'Two cats on a wall'), s(6, 'Harbour cranes')], like = likeness(all), of = (among = all) => alike(all, 1, among, { least: .1, most: 9 });
  assert.ok(like(1, 1) > .999); assert.ok(like(1, 2) > like(1, 6)); assert.equal(like(1, 5), 0); assert.deepEqual(of().slice(0, 1), [2]); assert.ok(of().includes(3) && !of().includes(4) && !of().includes(1)); // a plural is the same word
  assert.deepEqual(of([all[1]]), [2]); assert.ok(alike([...all, s(7, 'Fog', { scene: 's1' })], 1, [s(7, 'Fog', { scene: 's1' })], { least: .1, most: 9 }).includes(7)); // the same scene will do
  assert.deepEqual(moreLike(db, run, { shots: ids.slice(0, 7), cut: [ids[7]], shape: '' }, ids[0]), []);
});

test('it starts by itself once every album is finalized and in its film, once a trip', async () => {
  assert.match(planReview(db, trip()).problem!, /Finalize an album first/); final(a); assert.equal(planReview(db, trip()).problem, undefined); assert.equal(reviewDue(db, trip()), false);
  final(b); assert.equal(reviewDue(db, trip()), false); finishStage(db, run, 'suggest'); await new Promise((r) => setTimeout(r, 5)); finishStage(db, run, 'themes'); assert.equal(reviewDue(db, trip()), false); // its film pictures aren't there yet
  for (const i of [0, 1, 2, 6, 7]) await film(i); assert.equal(reviewDue(db, trip()), true); assert.equal(planReview(db, trip()).calls, 7); assert.match(planReview(db, trip(), a.p).problem!, /all your albums first/);
});

test('Claude reads about every photo, sees the ones that count, and only suggests', async () => {
  const was = JSON.stringify([of(a).shots, of(b).shots, rev(db)]); await review(db, log, pretend(), run);
  const [scout, album] = ['scout', 'album'].map((n) => asked.find((x) => x.name === n && x.text.includes('The album: "Roofs"'))!), together = asked.find((x) => x.name === 'together')!; assert.equal(asked.filter((x) => x.name !== 'versions').length, 5);
  assert.deepEqual(scout.codes, [0, 1, 2].map(code)); for (let i = 0; i < 8; i++) assert.match(scout.text, new RegExp(`${code(i)}: Roof ${i}`)); assert.match(scout.text, /Stop 3, Farhaven \(0\)/);
  assert.deepEqual(album.codes.slice(0, 3), [0, 1, 2].map(code)); assert.ok([4, 5, 6].map(code).every((c) => album.codes.includes(c))); // the place it lacks, and what Claude asked for
  assert.equal(together.codes.length, 2); for (const { text } of asked) assert.doesNotMatch(text, /F\d\.jpg|2020|\d\d:\d\d/); // no file names, dates or times
  assert.doesNotMatch(album.text, /other album|already in/i); // nothing about photos in more than one
  assert.equal(JSON.stringify([of(a).shots, of(b).shots, rev(db)]), was); assert.deepEqual(readdirSync(paths.copies()).filter((f) => f.startsWith('strip-last-')), []);
  const s = now(), roofs = s.result!.albums.find((x) => x.album === a.p)!; assert.deepEqual(s.result!.order, [b.p, a.p]); assert.equal(roofs.say, 'Calm, and Roof 0 opens it well.'); // a code never reaches the page
  assert.deepEqual(roofs.ideas.map((i) => [i.what, i.shot, i.out, i.why]), [['add', ids[4], undefined, 'Stop 3 has a roof too'], ['swap', ids[6], ids[1], 'Stronger shape'], ['cover', ids[2], undefined, 'Reads small']]); assert.equal(roofs.ideas[0].rather, ids[2]); // the small gain is left out, and an add says which could make room
  assert.deepEqual(s.result!.albums.find((x) => x.album === b.p)!.ideas.map((i) => [i.what, i.shot]), [['add', ids[5]]]); // a gap that shows only with all of them in view
  assert.equal(s.result!.notes.length, 1); assert.equal(s.open, 4); assert.equal(s.changed, false);
  assert.equal(reviewDue(db, trip()), false); assert.match(planReview(db, trip()).problem!, /nothing has changed/);
});

test('taking an idea or leaving it: one press, one undo, and a no is remembered', async () => {
  const idea = (what: string) => now().result!.albums.filter((x) => x.album === a.p).flatMap((x) => x.ideas).find((i) => i.what === what);
  const swap = idea('swap')!, was = of(a).shots; act(db, { do: 'swap', album: a.album, shot: swap.shot, out: swap.out! }, rev(db));
  assert.deepEqual(of(a).shots, [ids[0], ids[6], ids[2]]); assert.ok(of(a).cut.includes(ids[1])); assert.equal(of(a).final, true); assert.equal(idea('swap')!.state, 'taken'); assert.equal(now().changed, true); assert.equal(planReview(db, trip()).problem, undefined); assert.equal(reviewDue(db, trip()), false);
  assert.throws(() => act(db, { do: 'swap', album: a.album, shot: ids[6], out: ids[0] }, rev(db)), /already in/); assert.throws(() => act(db, { do: 'swap', album: a.album, shot: ids[4], out: ids[1] }, rev(db)), /not in this album/);
  act(db, { do: 'undo' }, rev(db)); assert.deepEqual(of(a).shots, was); assert.deepEqual(of(a).cut, []); assert.equal(idea('swap')!.state, 'open'); assert.equal(now().changed, false);
  act(db, { do: 'cut', album: a.album, shot: ids[1] }, rev(db)); assert.equal(idea('swap')!.state, 'open'); act(db, { do: 'undo' }, rev(db)); // the photo it was to replace left, but another could make room
  // Another photo than Claude's answers the idea too, for as long as it is in the album.
  { const { key } = idea('add')!; act(db, { do: 'add', album: a.album, shot: ids[5] }, rev(db)); assert.equal(idea('add')!.state, 'open'); pickedFor(db, run, key, ids[5]); assert.equal(idea('add')!.state, 'taken'); act(db, { do: 'undo' }, rev(db)); assert.equal(idea('add')!.state, 'open'); }
  // One like it in the album already is pointed out, and the idea stays.
  { const note = (i: number, subject: string) => db.prepare("UPDATE shot SET note = json_set(note, '$.subject', ?) WHERE id = ?").run(subject, ids[i]); assert.ok(!('have' in idea('add')!)); note(4, 'Old lighthouse'); note(0, 'Old lighthouse'); assert.equal((idea('add') as any).have, true); assert.equal(idea('add')!.state, 'open'); note(4, 'Roof 4'); note(0, 'Roof 0'); }
  // A photo to cut is shown with the ones it repeats: what Claude named, or the most alike when it didn't say. You may cut one of those instead.
  { const said = (db.prepare('SELECT result FROM review').get() as { result: string }).result, put = (x: object) => { const r = JSON.parse(said); r.albums.find((y: any) => y.album === a.p).ideas = [{ what: 'cut', shot: ids[2], why: 'Said twice', ...x }]; db.prepare('UPDATE review SET result = ?').run(JSON.stringify(r)); };
    put({ beside: [ids[1], ids[7]] }); assert.deepEqual(idea('cut')!.beside, [ids[1]]); // the other one isn't in the album
    const subject = (i: number, x: string) => db.prepare("UPDATE shot SET note = json_set(note, '$.subject', ?) WHERE id = ?").run(x, ids[i]); subject(2, 'Old lighthouse'); subject(0, 'Old lighthouse'); put({}); assert.equal(idea('cut')!.beside![0], ids[0]); subject(2, 'Roof 2'); subject(0, 'Roof 0');
    put({ beside: [ids[1]] }); const { key } = idea('cut')!; act(db, { do: 'cut', album: a.album, shot: ids[1] }, rev(db)); pickedFor(db, run, key, ids[1]); assert.equal(idea('cut')!.state, 'taken'); act(db, { do: 'undo' }, rev(db)); assert.equal(idea('cut')!.state, 'open'); db.prepare('UPDATE review SET result = ?, picks = ?').run(said, '{}'); }
  db.prepare("INSERT INTO taste (shot_id, mark) VALUES (?, 'yes')").run(ids[4]); assert.equal(now().changed, true); db.exec('DELETE FROM taste'); assert.equal(now().changed, false); // marks count too
  const { key } = idea('add')!; turnDown(db, run, key, false); assert.equal(idea('add'), undefined); turnDown(db, run, key, true); assert.ok(idea('add')); turnDown(db, run, key, false);
  act(db, { do: 'crop', album: a.album, shot: ids[0], at: 0.2 }, rev(db)); act(db, { do: 'order', album: a.album, shots: [ids[2], ids[0], ids[1]] }, rev(db)); assert.equal(idea('cover')!.state, 'taken');
  asked = []; await review(db, log, pretend(), run); assert.match(asked.find((x) => x.name === 'album' && x.text.includes('"Roofs"'))!.text, new RegExp(`said no to: add ${code(4)}\\.`)); assert.equal(idea('add'), undefined); assert.ok(!asked.some((x) => x.text.includes('The album: "Doors"'))); // an album that didn't change costs nothing
});

test('a photo you cut from an album is never brought back to it, by either look', async () => {
  db.exec('DELETE FROM review'); act(db, { do: 'add', album: b.album, shot: ids[5] }, rev(db)); act(db, { do: 'cut', album: b.album, shot: ids[5] }, rev(db));
  asked = []; await review(db, log, pretend(), run); assert.deepEqual(now().result!.albums.find((x) => x.album === b.p)!.ideas, []);
  const doors = asked.find((x) => x.name === 'album' && x.text.includes('The album: "Doors"'))!; assert.ok(!doors.codes.includes(code(5))); assert.match(doors.text, /had these in this album and cut them/); assert.match(asked.find((x) => x.name === 'together')!.text, new RegExp(`stay out: ${code(5)}\\.`));
  // The same for one it suggested before you cut it.
  act(db, { do: 'undo' }, rev(db)); act(db, { do: 'undo' }, rev(db)); db.exec('DELETE FROM review'); await review(db, log, pretend(), run); const open = () => now().result!.albums.find((x) => x.album === b.p)!.ideas.length; assert.equal(open(), 1);
  act(db, { do: 'add', album: b.album, shot: ids[5] }, rev(db)); act(db, { do: 'cut', album: b.album, shot: ids[5] }, rev(db)); assert.equal(open(), 0); act(db, { do: 'undo' }, rev(db)); act(db, { do: 'undo' }, rev(db));
});

test('better versions: other frames and other photos of the same thing, one album at a time', async () => {
  const roofs = () => now().result!.albums.find((x) => x.album === a.p)!, doors = () => JSON.stringify(now().result!.albums.find((x) => x.album === b.p)), about = (i: number, subject: string) => db.prepare("UPDATE shot SET note = json_set(note, '$.subject', ?) WHERE id = ?").run(subject, ids[i]);
  await review(db, log, pretend(), run); assert.equal(roofs().again, ''); assert.match(planReview(db, trip(), a.p).problem!, /nothing has changed/);
  // Photo 0 gets a second frame, and photo 5 shows the same thing as photo 1.
  const { lead } = runShots(db, run)[0], cols = (db.prepare("SELECT name FROM pragma_table_info('photo')").all() as { name: string }[]).map((c) => c.name).filter((c) => c !== 'id').join();
  db.exec(`INSERT INTO photo (id, ${cols}) SELECT 'other', ${cols} FROM photo WHERE id = '${lead}'`); db.prepare("INSERT INTO shot_photo (shot_id, photo_id) VALUES (?, 'other')").run(ids[0]); writeFileSync(join(paths.previews(), 'other.jpg'), readFileSync(join(paths.previews(), `${lead}.jpg`)));
  about(1, 'Old lighthouse'); about(5, 'Old lighthouse'); act(db, { do: 'crop', album: a.album, shot: ids[1], at: 0.7 }, rev(db));
  assert.equal(roofs().again, 'changed'); assert.deepEqual([planReview(db, trip(), a.p).problem, planReview(db, trip(), a.p).calls], [undefined, 3]); assert.match(planReview(db, trip(), b.p).problem!, /nothing has changed/);
  const was = doors(), frames = (text: string) => text.match(/Frames from the same moment: ([A-Z]{3})\./)![1]; let picked = '';
  const plain = pretend(), claude = { ask: async (q: any) => { if (!q.name.endsWith('-versions')) return plain.ask(q); asked.push({ name: 'versions', text: q.text, codes: q.pictures.map((p: any) => p.code) }); picked = frames(q.text); assert.equal(q.check({ better: [{ photo: code(0), by: code(5), worth: 9, why: '' }] }) !== undefined, true); // 5 is no version of 0
    return { better: [{ photo: code(0), by: picked, worth: 9, why: 'Nobody in the way' }, { photo: code(1), by: code(5), worth: 8, why: 'Cleaner edges' }, { photo: code(2), by: code(5), worth: 4, why: 'Hardly' }] }; } } as any;
  asked = []; await review(db, log, claude, run, a.p); assert.ok(!asked.some((x) => x.name === 'together' || x.text.includes('The album: "Doors"')));
  const one = asked.find((x) => x.name === 'versions')!; assert.ok([code(0), code(1), code(5), picked].every((c) => one.codes.includes(c))); assert.doesNotMatch(one.text, /F\d\.jpg|2020|\d\d:\d\d/);
  const frame = () => roofs().ideas.find((i) => i.what === 'frame')!; assert.deepEqual([frame().shot, frame().frame, frame().why, frame().state], [ids[0], 'other', 'Nobody in the way', 'open']);
  assert.ok(roofs().ideas.some((i) => i.what === 'swap' && i.shot === ids[5] && i.out === ids[1])); assert.equal(doors(), was); assert.deepEqual([roofs().fresh, now().result!.late], [roofs().ideas.filter((i) => i.what !== 'cover').length, [a.p]]); assert.equal(roofs().again, ''); assert.equal(runShots(db, run)[0].lead, lead); // the other album stays, and nothing changed by itself
  assert.ok(filmWants(db, trip()).some((w) => w.album === a.p && w.frames?.includes('other')));
  setFrame(db, ids[0], 'other'); assert.equal(frame().state, 'taken'); assert.equal(roofs().again, 'changed'); setFrame(db, ids[0], lead, true); assert.equal(frame().state, 'open'); assert.equal(roofs().again, '');
  // Looked at before Claude did this: it says so, and may look again.
  const row = JSON.parse((db.prepare('SELECT result FROM review').get() as { result: string }).result); delete row.albums.find((x: any) => x.album === b.p).better; db.prepare('UPDATE review SET result = ?').run(JSON.stringify(row));
  assert.equal(now().result!.albums.find((x) => x.album === b.p)!.again, 'better'); assert.equal(planReview(db, trip(), b.p).problem, undefined); assert.equal(planReview(db, trip()).problem, undefined);
  // A no is remembered, and then it isn't shown to Claude again.
  turnDown(db, run, frame().key, false); assert.ok(!roofs().ideas.some((i) => i.what === 'frame')); act(db, { do: 'crop', album: a.album, shot: ids[1], at: 0.6 }, rev(db)); picked = ''; asked = [];
  await review(db, log, { ask: async (q: any) => { if (!q.name.endsWith('-versions')) return plain.ask(q); assert.doesNotMatch(q.text, /Frames from the same moment: /); return { better: [] }; } } as any, run, a.p);
  db.exec("DELETE FROM shot_photo WHERE photo_id = 'other'; DELETE FROM photo WHERE id = 'other'"); about(1, 'Roof 1'); about(5, 'Roof 5'); db.exec('DELETE FROM review'); await review(db, log, pretend(), run);
});

test('an answer about a photo that is not there is asked again, and nothing is saved from it', async () => {
  const before = JSON.stringify(now().result); act(db, { do: 'order', album: a.album, shots: [ids[1], ids[0], ids[2]] }, rev(db));
  await assert.rejects(review(db, log, pretend({ album: { say: 'x', ideas: [{ what: 'add', photo: code(0), instead_of: '', worth: 9, why: 'x' }] } }), run), /isn't there to add/); assert.equal(now().result!.say, JSON.parse(before).say); assert.deepEqual(readdirSync(paths.copies()).filter((f) => f.startsWith('strip-last-')), []);
});

class Pretend extends Jobs {
  on = false; started: any[] = [];
  get busy() { return this.on; }
  start(what: any) { assert.ok(!this.on); this.on = true; this.started.push(what); this.last = this.current; return this.current = { ...what, folder: null, state: 'running', stage: 'x', done: 0, total: 0, started: `${this.started.length}`, error: '', logs: '' }; }
  stop() { this.end('interrupted'); }
  end(state: any) { Object.assign(this.current!, { state }); this.on = false; this.onEnd(this.current!); }
}
test('the pages: it runs in the background, a stop leaves it alone, and pressing the button starts it again', async () => {
  db.exec('DELETE FROM review'); db.prepare("UPDATE run SET stages = json_set(stages, '$.suggest', json('{\"at\":\"2000\"}'))").run(); // no first search for themes to start as well
  const jobs = new Pretend(log), server = await serve(db, log, 0, jobs, undefined, new Pretend(log), new Pretend(log)), at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; after(() => { server.closeAllConnections(); server.close(); });
  const post = async (what: string, body: object = {}) => { const r = await fetch(`${at}/api/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip: run, ...body }) }); return { ok: r.ok, ...await r.json() as any }; }, settle = () => new Promise((r) => setTimeout(r, 60));
  for (let i = 0; i < 40 && !jobs.started.length; i++) await settle(); assert.deepEqual([jobs.started[0].step, jobs.started[0].early], ['review', true]);
  await post('stop', {}); await settle(); assert.equal(jobs.started.length, 1);
  assert.equal((await post('run', { step: 'review' })).ok, true); await settle(); assert.deepEqual([jobs.started.length, jobs.started[1].step, !!jobs.started[1].early], [2, 'review', false]); assert.equal((await post('run', { step: 'review' })).ok, true); assert.equal(jobs.started.length, 2);
  await review(db, log, pretend(), run); jobs.end('done'); await settle(); assert.equal(jobs.started.length, 2); assert.equal((await post('run', { step: 'review' })).ok, false);
  // One album again, by itself: it waits its turn, and asking for all of them covers it.
  act(db, { do: 'crop', album: a.album, shot: ids[2], at: 0.3 }, rev(db)); assert.equal((await post('run', { step: 'review', album: b.p })).ok, false); jobs.on = true; Object.assign(jobs.current!, { step: 'gather', state: 'running' });
  await post('run', { step: 'review', album: a.p }); const waiting = () => db.prepare('SELECT step, album FROM asked').all().map((x: any) => [x.step, x.album]); assert.deepEqual(waiting(), [['review', a.p]]); assert.deepEqual(now().result!.late, [a.p]); await post('run', { step: 'review', album: a.p }); assert.equal(waiting().length, 1);
  jobs.end('done'); await settle(); assert.deepEqual([jobs.started.at(-1).step, jobs.started.at(-1).album, jobs.started.at(-1).title], ['review', a.p, 'Roofs']); await post('run', { step: 'review', album: a.p }); assert.equal(waiting().length, 0);
  jobs.end('done'); await settle(); const n = jobs.started.length; act(db, { do: 'undo' }, rev(db));
  setTrying(db, run, { early: false, go: true, wants: [], only: a.p }); await post('early', {}); await settle(); assert.deepEqual([jobs.started.length, jobs.started.at(-1).album], [n + 1, a.p]); jobs.end('stopped'); await settle(); setTrying(db, run, null);
  const s = await post('review', { off: 'nothing:1' }); assert.equal(s.review.done, false); assert.equal((await post('review', { done: true })).review.done, true);
});

test('with Lightroom: Claude judges a photo only once it has it in the film, and may ask for others when none holds up', async () => {
  mkdirSync(config.lightroom.folder, { recursive: true }); writeFileSync(catalogPath(), ''); db.exec('DELETE FROM review'); asked = []; const was = config.review.beside; (config.review as any).beside = 1;
  const wants = () => trying(trip())!.wants.filter((w) => w.album === a.p).map((w) => w.shots), go = async () => { setTrying(db, run, { ...trying(trip())!, go: true }); await review(db, log, claude, run); };
  // Nothing it sees at first holds up, so it asks for one more.
  const plain = pretend(), claude = { ask: async (q: any) => { const r: any = await plain.ask(q); return q.name === `last-look-${a.p}-ideas` ? { ...r, ideas: [], more: [code(3)] } : q.name === `last-look-${a.p}-again` ? { ...r, ideas: [{ what: 'add', photo: code(3), instead_of: '', worth: 9, why: 'It holds up' }] } : r; } } as any;
  try {
    await review(db, log, claude, run); assert.equal(now().result, null); assert.deepEqual(now().trying, { early: true, only: 0 }); assert.ok(!asked.some((x) => x.name === 'album' && x.text.includes('The album: "Roofs"')));
    const [first] = wants(); assert.ok(first.includes(ids[4])); assert.ok(![0, 1, 2, 3, 6].some((i) => first.includes(ids[i]))); // what is in the album, out of sight, or made already
    // Only one of them could be made, so Claude is told about the other.
    const doors = trying(trip())!.wants.find((w) => w.album === b.p)!.shots; assert.deepEqual(doors, [ids[5]]); await film(5); await go();
    const one = asked.find((x) => x.name === 'album' && x.text.includes('The album: "Roofs"'))!; assert.match(one.text, /in the album's film too/); assert.match(one.text, new RegExp(`no picture in the film: ${code(4)}\\.`)); assert.match(one.text, new RegExp(`from the list below[^]*${code(3)}: Roof 3`));
    assert.equal(now().result, null); assert.deepEqual(wants().at(-1), [ids[3]]); await film(3); await go();
    const again = asked.find((x) => x.name === 'album' && x.text.includes('You then asked to see'))!; assert.ok(again.codes.includes(code(3))); assert.equal(asked.filter((x) => x.name === 'scout').length, new Set(asked.filter((x) => x.name === 'scout').map((x) => x.text)).size); // nothing is asked twice
    const idea = () => now().result!.albums.find((x) => x.album === a.p)!.ideas.find((i) => i.what === 'add')!; assert.equal(idea().shot, ids[3]); assert.equal(idea().photo, runShots(db, run)[3].lead); assert.equal(trying(trip()), null);
    // In another film, its picture has to be made again. Said no to, or taken, there is nothing to make.
    const want = () => filmWants(db, trip()).find((w) => w.album === a.p); assert.deepEqual([want()!.look, want()!.shots, want()!.waits], ['L', [ids[3]], false]);
    db.prepare("INSERT INTO look (id, name, grp, position) VALUES ('M', 'Another film', 'RNI Test', 1)").run(); act(db, { do: 'film', album: a.album, film: 'Another film' }, rev(db)); assert.equal(want()!.look, 'M'); assert.equal(idea().photo, undefined); act(db, { do: 'undo' }, rev(db)); assert.equal(want()!.look, 'L');
    turnDown(db, run, idea().key, false); assert.equal(want(), undefined);
  } finally { (config.review as any).beside = was; }
});

test('the pages: Lightroom puts the photos in the film, then the last look carries on, also when it can\'t', async () => {
  db.exec("DELETE FROM review; DELETE FROM film_early;"); setTrying(db, run, null); act(db, { do: 'crop', album: a.album, shot: ids[0], at: 0.4 }, rev(db)); for (const x of [a, b]) if (!of(x).final) final(x);
  const jobs = new Pretend(log), lightroom = new Pretend(log), server = await serve(db, log, 0, jobs, undefined, new Pretend(log), lightroom), at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; after(() => { server.closeAllConnections(); server.close(); });
  const post = async (what: string, body: object = {}) => (await fetch(`${at}/api/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip: run, ...body }) })).json() as any, settle = () => new Promise((r) => setTimeout(r, 60));
  const until = async (n: number) => { for (let i = 0; i < 40 && jobs.started.length < n; i++) await settle(); assert.equal(jobs.started.length, n); };
  await until(1); assert.equal(jobs.started[0].early, true); assert.equal(lightroom.started.length, 0);
  // It stops for two photos that aren't in the film yet, and Lightroom has a turn.
  db.exec("DELETE FROM film_render WHERE look_id = 'L' AND photo_id IN (SELECT lead_id FROM shot WHERE id IN (" + [ids[4], ids[5]].join() + '))'); setTrying(db, run, { early: true, go: false, wants: [{ album: a.p, look: 'L', shots: [ids[4], ids[5]] }] }); jobs.end('done'); await settle();
  assert.equal(jobs.current!.half, true); assert.equal(jobs.started.length, 1); assert.deepEqual([lightroom.current!.kind, lightroom.current!.looks, lightroom.current!.shots, lightroom.current!.early], ['ideas', ['L'], [ids[4], ids[5]], true]);
  // Asking for it meanwhile makes it yours, and starts nothing twice.
  await post('run', { step: 'review' }); await settle(); assert.equal(jobs.started.length, 1); assert.equal(trying(trip())!.early, false);
  // One is made and the other never will be: it goes on, and Lightroom doesn't try again.
  await film(4); lightroom.end('done'); await until(2); assert.equal(jobs.started[1].step, 'review'); assert.ok(!jobs.started[1].early); assert.equal(trying(trip())!.go, true); assert.equal(lightroom.started.length, 1);
  // A failure leaves nothing half done, and you can start again.
  jobs.end('stopped'); await settle(); assert.equal(trying(trip()), null); assert.equal(jobs.started.length, 2);
  // With Lightroom quit it goes on straight away, and leaves Lightroom closed.
  await post('run', { step: 'review' }); await until(3); setTrying(db, run, { early: false, go: false, wants: [{ album: b.p, look: 'L', shots: [ids[4], ids[0]] }] }); db.prepare("DELETE FROM film_render WHERE look_id = 'L' AND photo_id = ?").run(runShots(db, run)[4].lead); jobs.end('done'); await settle();
  assert.equal(lightroom.busy, true); Object.assign(lightroom.current!, { error: 'Adobe Lightroom Classic was closed.' }); lightroom.end('stopped'); await until(4); assert.equal(jobs.started[3].step, 'review'); assert.equal(lightroom.started.length, 2); jobs.end('stopped'); setTrying(db, run, null);
  // Photos you are shown as more like one go in the film, once Lightroom may open again. The answer says which are there.
  for (const i of [4, 5]) db.prepare("UPDATE shot SET note = json_set(note, '$.subject', 'Old lighthouse') WHERE id = ?").run(ids[i]);
  const look = () => post('alike', { album: a.p, shot: ids[4] }); db.prepare("DELETE FROM film_render WHERE look_id = 'L' AND photo_id = ?").run(runShots(db, run)[5].lead); assert.deepEqual(await look(), { list: [{ shot: ids[5], photo: null }], coming: false });
  await post('early', {}); await settle(); if (lightroom.busy) lightroom.end('interrupted'); assert.equal((await look()).coming, true); await settle(); assert.deepEqual([lightroom.current!.kind, lightroom.current!.album, lightroom.current!.shots], ['ideas', a.p, [ids[5]]]);
  await film(5); lightroom.end('done'); const seen = await (await fetch(`${at}/api/alike?trip=${run}&album=${a.p}&shot=${ids[4]}`)).json() as any; assert.deepEqual(seen, { list: [{ shot: ids[5], photo: runShots(db, run)[5].lead }], coming: false });
});
