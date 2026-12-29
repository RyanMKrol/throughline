import { cr3, fakeClaude, home, photo } from './helpers.ts';
import assert from 'node:assert/strict';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
process.env.ALBUMS_LIGHTROOM = join(home, 'lightroom'); process.env.ALBUMS_PACK_FOLDERS = join(home, 'pack');
const { backupFor, backupsOf, backupText, planRestore, readBackup, restoreTrip, saveBackup } = await import('../src/backup.ts');
const { Claude } = await import('../src/claude.ts');
const { config, paths } = await import('../src/config.ts');
const { finishStage, getRun, openDb, runShots } = await import('../src/db.ts');
const { copies, exportAlbum, homeOf, planExport } = await import('../src/export.ts');
const { bin, finishTrip } = await import('../src/finish.ts');
const { addDirection, addTheme, renameTheme, settle } = await import('../src/ideas.ts');
const { importAnswers } = await import('../src/import.ts');
const { fingerprint, previewPath } = await import('../src/images.ts');
const { Log } = await import('../src/log.ts');
const { act, pickerState, rev, setFrame, setVerdict } = await import('../src/picker.ts');
const { editPlace, readOutings } = await import('../src/places.ts');
const { keepFilm, setFilmPhotos } = await import('../src/previews.ts');
const { resetTrip } = await import('../src/reset.ts');
const { saveReview, standingNow, turnDown } = await import('../src/review.ts');
const { serve } = await import('../src/server.ts');
const { gather } = await import('../src/stages/gather.ts');
const { look } = await import('../src/stages/look.ts');
const { prepare } = await import('../src/stages/prepare.ts');
const { steer, suggest } = await import('../src/stages/suggest.ts');
const { collect, differences, TABLES, uncovered } = await import('../src/state.ts');
const NUM = /^\d+$/;
type Db = ReturnType<typeof openDb>;

const trash = join(home, 'Bin'); mkdirSync(trash); let put = 0;
bin.move = async (all) => { for (const p of all) renameSync(p, join(trash, String(++put))); };
const log = new Log('test', true), folder = join(config.folder, 'Trip', 'Originals'), first = config.home;
const LOOKS = [['1111aaaa1111aaaa', 'Warm 100', 'Colour'], ['2222bbbb2222bbbb', 'Warm 100', 'Vintage'], ['3333cccc3333cccc', 'Grey 400', 'Mono'], ['4444dddd4444dddd', 'Cool 50', 'Colour']];
const pack = (d: Db) => { d.prepare('DELETE FROM look').run(); LOOKS.forEach((l, i) => d.prepare('INSERT INTO look VALUES (?,?,?,?)').run(...l, i)); };
/** A data folder with nothing in it. */
let made = 0; const emptyHome = (withPack = true) => { (config as { home: string }).home = join(home, `data-${++made}`); const d = openDb(); if (withPack) pack(d); return d; };

/** Every row in the database as it is written there, read without any of the code under test. Paths, coordinates and what is left out are all named here. */
const NOT_KEPT: Record<string, string[] | true> = { look: true, film_queue: true, asked: true, film_render: true, film_unready: true, sqlite_sequence: true, photo_file: ['path'], run: ['folder'], album: ['upload'], film_ready: ['problem'], film_early: ['problem', 'logs'] };
const LOOSE = ['rev', 'used-run', 'used-album', 'film-secs', 'ready-secs', 'early-problem', 'forgotten'];
function dump(d: Db, stages = ['finish', 'trying']): Record<string, string[]> {
  const tables = (d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name).filter((t) => NOT_KEPT[t] !== true);
  return Object.fromEntries(tables.map((t) => [t, (d.prepare(`SELECT * FROM "${t}"${t === 'event' ? ' WHERE undone = 0' : t === 'meta' ? ` WHERE key NOT IN (${LOOSE.map((k) => `'${k}'`).join()})` : ''} ORDER BY rowid`).all() as Record<string, unknown>[]).map((r) => {
    for (const c of (NOT_KEPT[t] ?? []) as string[]) { assert.ok(c in r); delete r[c]; } if (t === 'album') delete r.status;
    if (t === 'run') { const s = JSON.parse(String(r.stages)); for (const k of stages) delete s[k]; r.stages = JSON.stringify(s); }
    if (t === 'event') { const b = JSON.parse(String(r.before)); for (const k of Object.keys(b)) b[k] = b[k].map((x: object) => JSON.stringify(Object.entries(x).sort())).sort(); r.before = b; }
    return JSON.stringify(Object.fromEntries(Object.entries(r).sort(([p], [q]) => (p < q ? -1 : 1)))); // an older database has its columns in another order
  })].map((x, i) => (i ? (t === 'film_kept' ? [...(x as string[])].sort((a, b) => JSON.parse(a).proposal_id - JSON.parse(b).proposal_id) : [...(x as string[])].sort()) : x)) as [string, string[]]));
}
/** What the pages are given: the whole state, the posts and the chat. */
async function pages(d: Db, trip: number) {
  const s = await serve(d, log, 0), at = `http://127.0.0.1:${(s.address() as AddressInfo).port}`, get = async (p: string) => (await fetch(`${at}${p}`)).json() as any;
  try { const state = await get(`/api/state?trip=${trip}`); delete state.trip.folder; delete state.rev; delete state.picker.rev; delete state.filmSecs; delete state.queue.secs; delete state.queue.early.left; // how fast this Mac is, and work that stopped
    return { state, posts: await get(`/api/posts?trip=${trip}`), chat: await get(`/api/chat?trip=${trip}`), trips: (await get('/api/trips')).trips.map((t: any) => ({ ...t, folder: '' })) }; } finally { s.closeAllConnections(); await new Promise((ok) => s.close(ok)); }
}
const pictures = (d: Db) => (d.prepare('SELECT id FROM photo ORDER BY id').all() as { id: string }[]).map((p) => readFileSync(previewPath(p.id)).toString('base64'));

/** A trip taken through every step, with something in every table that is kept. */
let db = openDb(), run = 0, text = ''; pack(db); db.exec("ALTER TABLE album ADD COLUMN status TEXT NOT NULL DEFAULT 'picked'"); // as in a data folder from before that column went

let was: { rows: Record<string, string[]>; pages: Awaited<ReturnType<typeof pages>>; pictures: string[] };
test('backup: a trip that has been through everything', async () => {
  for (const day of ['one', 'two']) mkdirSync(join(folder, day), { recursive: true });
  for (let i = 0; i < 42; i++) await photo(join(folder, i < 20 ? 'one' : 'two', `P${String(i).padStart(3, '0')}.jpg`), { seed: 100 + i, minute: i < 22 ? i * 2 : 200 + i * 2, lens: i % 2 ? 'A 35mm' : 'B 50mm', ...(i < 9 && { lat: 10 + i / 1e4, lon: 20 }) });
  await photo(join(folder, 'one', 'P000b.jpg'), { seed: 100, minute: 0.1, shift: 8 }); await photo(join(folder, 'one', 'P000c.jpg'), { seed: 100, minute: 0.2, shift: 12 }); // the same thing three times
  for (const [day, seed] of [['one', 301], ['two', 302]] as const) await photo(join(folder, day, 'IMG_1.jpg'), { seed, minute: seed }); // the camera's counter started again
  await photo(join(folder, '1234.jpg'), { seed: 303, minute: 390 }); await photo(join(folder, 'no time.jpg'), { seed: 304 });
  const raw = await photo(join(home, 'pair.jpg'), { seed: 305, minute: 400 }); copyFileSync(raw, join(folder, 'PAIR.jpg')); writeFileSync(join(folder, 'PAIR.CR3'), cr3(await sharp(raw).jpeg().toBuffer(), 1, '2020:06:01 14:40:00'));
  run = await prepare(db, log, folder, 'Trip'); const claude = () => new Claude(log, fakeClaude().send);
  await look(db, log, claude(), run);
  const [a, b] = readOutings(db, run); editPlace(db, run, { do: 'name', start: a.start, name: 'The "old" town, north' }); editPlace(db, run, { do: 'split', at: a.shots[4] }); editPlace(db, run, { do: 'same', start: b.start, as: a.start });
  importAnswers(db, run, { marks: Object.fromEntries([...Array(36)].map((_, i) => [`p${String(i).padStart(3, '0')}`, (['yes', 'yes', 'yes', 'maybe', 'no'] as const)[i % 5]])), places: [] });
  for (const words of ['Quiet corners. Nobody in them, a bit lonely.', 'red doors', 'people from behind, walking']) addTheme(db, run, words);
  await suggest(db, log, claude(), run); addDirection(db, run, 'something calmer'); await steer(db, log, claude(), run); addDirection(db, run, 'not asked yet');
  const see = () => pickerState(db, run).proposals, own = see().filter((p) => p.own); renameTheme(db, run, own[1].id, 'Doors, mostly');
  const [one, two] = see().filter((p) => !p.own), go = (x: object) => act(db, x as any, rev(db)); setVerdict(db, one.id, 'post', 'lovely, "more" of P003'); setVerdict(db, two.id, 'no', '');
  for (const p of [one, own[0], own[1]]) go({ do: 'pick', proposal: p.id }); go({ do: 'pick', proposal: own[2].id });
  await gather(db, log, claude(), run); settle(db, run);
  const album = (id: number) => see().find((p) => p.id === id)!.album!, shots = runShots(db, run), triple = shots.find((s) => s.name.startsWith('P000'))!;
  go({ do: 'unpick', album: album(own[2].id).id }); // a theme put back, which only the steps to undo still know
  const A = album(one.id).id, B = album(own[0].id).id;
  for (const s of [...one.members.slice(0, 5), triple.id, ...shots.slice(-4).map((x) => x.id)].filter((x, i, all) => all.indexOf(x) === i)) go({ do: 'add', album: A, shot: s });
  for (const s of shots.slice(8, 14)) go({ do: 'add', album: B, shot: s.id });
  go({ do: 'target', album: A, size: 7 }); go({ do: 'shape', album: A, shape: 'portrait' }); go({ do: 'crop', album: A, shot: triple.id, at: 0.213 }); go({ do: 'cut', album: A, shot: one.members[1] }); go({ do: 'order', album: A, shots: album(one.id).shots.reverse() });
  go({ do: 'swap', album: A, shot: shots[20].id, out: one.members[2] }); go({ do: 'remove', album: A, shot: one.members[0] }); go({ do: 'undo' }); go({ do: 'narrowed', album: A });
  setFrame(db, triple.id, pickerState(db, run).shots[triple.id].frames[0].id);
  setFilmPhotos(db, one.id, album(one.id).shots, album(one.id).shots.slice(0, 3)); for (const l of [2, 0, 1]) keepFilm(db, one.id, LOOKS[l][0], true); keepFilm(db, one.id, LOOKS[2][0], false); keepFilm(db, own[0].id, LOOKS[3][0], true);
  go({ do: 'film', album: A, film: 'Grey 400' }); go({ do: 'film', album: A, film: 'Warm 100 (Vintage)' }); go({ do: 'final', album: A, on: true });
  // What Lightroom and Claude leave behind, as they write it.
  const lead = (s: number) => runShots(db, run).find((x) => x.id === s)!.lead, frame = pickerState(db, run).shots[triple.id].frames[1].id, in_ = album(one.id).shots;
  for (const s of in_) db.prepare('INSERT INTO film_base VALUES (?,?)').run(lead(s), JSON.stringify({ Exposure2012: 0.35, Contrast2012: -4 }));
  db.prepare('INSERT INTO film_ready (run_id, "on", problem) VALUES (?, 1, ?)').run(run, 'Lightroom was closed');
  db.prepare('INSERT INTO film_early (proposal_id, stand, off, problem, logs) VALUES (?,?,2,?,?)').run(own[1].id, JSON.stringify([shots[3].id, shots[1].id]), 'It stopped', '/logs');
  db.prepare('INSERT INTO film_tip VALUES (?,?,?,?)').run(one.id, JSON.stringify(in_.slice(0, 3).map(lead).sort()), JSON.stringify([{ look: LOOKS[3][0], why: 'calmer', like: [LOOKS[3][0], LOOKS[2][0]] }]), JSON.stringify([LOOKS[3][0]]));
  db.prepare('INSERT INTO film_tip VALUES (?,?,?,?)').run(own[0].id, '[]', '[]', '');
  const chat = db.prepare('INSERT INTO chat (run_id, who, text, spot, show, problem, gone) VALUES (?,?,?,?,?,?,?)');
  chat.run(run, 'you', 'an old question', '{"page":"themes","album":9999}', '{}', '', 1);
  chat.run(run, 'you', 'Which film?', JSON.stringify({ page: 'films', album: one.id, film: LOOKS[0][0] }), '{}', '', 0); chat.run(run, 'claude', 'This one.\nReally.', '{}', JSON.stringify({ films: [{ album: one.id, look: LOOKS[1][0] }], photos: [shots[2].id, triple.id], albums: [own[0].id] }), '', 0); chat.run(run, 'you', 'And now?', '{"page":""}', '{}', 'It took too long', 0);
  const ideas = [{ what: 'add' as const, shot: shots[30].id, rather: in_[1], why: 'a gap' }, { what: 'swap' as const, shot: shots[31].id, out: in_[2], why: 'better' }, { what: 'cut' as const, shot: in_[3], beside: [in_[4]], why: 'twice' }, { what: 'cover' as const, shot: in_[2], why: 'first' }, { what: 'frame' as const, shot: triple.id, frame, why: 'sharper' }, { what: 'add' as const, shot: shots[33].id, why: 'no thanks' }];
  saveReview(db, run, { ...standingNow(db, run), [own[0].id]: 'before you changed it' }, { say: 'Nice.', order: [own[0].id, one.id], late: [one.id], albums: [{ album: one.id, say: 'Good', ideas, better: true, fresh: 2 }, { album: own[0].id, say: '', ideas: [] }], notes: [{ what: 'film', albums: [one.id, own[0].id], why: 'alike' }] });
  turnDown(db, run, `add:${one.id}:${shots[33].id}`, false); turnDown(db, run, `frame:${one.id}:${triple.id}:${frame}`, false); db.prepare('UPDATE review SET done = 1, picks = ? WHERE run_id = ?').run(JSON.stringify({ [`swap:${one.id}:${shots[31].id}:${in_[2]}`]: shots[32].id }), run);
  for (const p of (await planExport(db, getRun(db, 'Trip'), homeOf(getRun(db, 'Trip')))).filter((x) => x.final)) await exportAlbum(log, getRun(db, 'Trip'), p, []); finishStage(db, run, 'export', { albums: 1, home: homeOf(getRun(db, 'Trip')) });
  db.prepare('INSERT INTO post VALUES (?,?,?,?,1,?)').run(one.id, 'A line of mine.\n\nFilm look: x', JSON.stringify({ film: 'x' }), JSON.stringify(['One', 'Two']), JSON.stringify(in_));
  await pages(db, run); // opening the page with the posts brings their facts up to date, once
  db.prepare("INSERT INTO meta VALUES ('film-secs', '0.5')").run();
  was = { rows: dump(db), pages: await pages(db, run), pictures: pictures(db) }; text = backupText(db, run);
  const empty = Object.keys(TABLES).filter((t) => !('left' in TABLES[t]) && !(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n);
  assert.deepEqual(empty, [], 'every table that is kept has something in it here, or it is not tested');
  assert.deepEqual(JSON.parse(text).undo.length, (db.prepare('SELECT COUNT(*) n FROM event WHERE undone = 0').get() as { n: number }).n);
});

test('backup: from only the file and the photos, in an empty data folder, every row, page and picture is the same again', async () => {
  const file = join(home, 'trip.json'); writeFileSync(file, text);
  const there = emptyHome(false), id = await restoreTrip(there, log, file, folder);
  pack(there);
  assert.deepEqual(dump(there), was.rows); assert.deepEqual(await pages(there, id), was.pages); assert.deepEqual(pictures(there), was.pictures);
  assert.deepEqual(there.pragma('foreign_key_check'), []);
  assert.deepEqual(there.prepare('SELECT id, lat, lon FROM photo ORDER BY id').all(), db.prepare('SELECT id, lat, lon FROM photo ORDER BY id').all()); // read from the photos again
  const again = JSON.parse(backupText(there, id)); assert.equal(again.check, JSON.parse(text).check); // and its own backup says the same
  // An album that was in its folder still is, and Undo goes all the way back in both.
  assert.deepEqual([...(await copies(there, getRun(there), homeOf(getRun(there)))).values()].map((c) => c.state), ['done', 'none']);
  const old = openDb(':memory:'); old.close();
  const copy = join(home, 'live.sqlite'); await db.backup(copy); const live = openDb(copy);
  for (let left = (live.prepare('SELECT COUNT(*) n FROM event WHERE undone = 0').get() as { n: number }).n; left > 0; left--) {
    for (const d of [live, there]) act(d, { do: 'undo' }, rev(d));
    for (const t of ['album', 'album_shot', 'album_cut', 'album_crop']) assert.deepEqual(dump(there)[t], dump(live)[t]);
  }
  assert.throws(() => act(there, { do: 'undo' }, rev(there)), /nothing to undo/);
});

test('backup: the file holds no coordinates and no folders, and can be read', () => {
  const d = JSON.parse(text); assert.doesNotMatch(text, /"lat"|"lon"/); assert.ok(!text.includes(join(folder, 'one')));
  assert.equal(d.photos['1234'].number > 0, true); assert.deepEqual(Object.keys(d.photos).filter((k) => k.startsWith('IMG_1')).length, 2);
  const a = d.themes.find((t: any) => t.album?.final).album; assert.equal(a.film, 'Warm 100 (Vintage)'); assert.ok(Object.keys(a.photos).every((p) => d.photos[p])); assert.match(text, /"mark": ?"maybe"/);
});

test('backup: beside another trip it gets new numbers everywhere, and neither trip touches the other', async () => {
  const there = emptyHome(), other = join(home, 'other'); mkdirSync(other); for (let i = 0; i < 5; i++) await photo(join(other, `P00${i}.jpg`), { seed: 700 + i, minute: i * 70 });
  await prepare(there, log, other, 'Other'); const theme = addTheme(there, 1, 'mine'); act(there, { do: 'pick', proposal: theme }, rev(there)); const [s] = runShots(there, 1); act(there, { do: 'add', album: 1, shot: s.id }, rev(there)); act(there, { do: 'target', album: 1, size: 3 }, rev(there));
  const file = join(home, 'trip.json'), id = await restoreTrip(there, log, file, folder); assert.equal(id, 2);
  // Its own backup, put back in an empty place, is the trip as it was, but for its numbers. So hold the words against each other, without those.
  const strip = (t: string) => {
    const d = JSON.parse(t), no = new Map<number, number>(d.themes.map((x: any, i: number) => [x.number, 1000 + i])), to = (n: number) => no.get(n) ?? n, key = (k: string) => k.replace(/^(\w+):(\d+):/, (_, w, n) => `${w}:${to(Number(n))}:`), keys = (o: object) => Object.fromEntries(Object.entries(o).map(([k, v]) => [NUM.test(k) ? to(Number(k)) : key(k), v]));
    for (const x of [d.trip, ...d.themes, ...d.themes.flatMap((x: any) => x.album ?? []), ...d.directions, ...d.chat, ...Object.values(d.photos) as any[]]) delete x.number;
    for (const a of d.themes) if (a.album) delete a.album.target; // the size to aim for is the other trip's now, so these keep theirs
    const l = d.lastLook, r = l.result; for (const k of ['order', 'late']) r[k] = r[k].map(to); for (const a of r.albums) a.album = to(a.album); for (const n of r.notes) n.albums = n.albums.map(to); l.off = l.off.map(key); l.picks = keys(l.picks); l.seen = keys(l.seen);
    for (const c of d.chat) { if (c.spot.album) c.spot.album = to(c.spot.album); for (const f of c.show.films ?? []) f.album = to(f.album); if (c.show.albums) c.show.albums = c.show.albums.map(to); }
    for (const k of ['saved', 'check', 'undo']) delete d[k]; delete d.trip.usualSize; return d;
  };
  assert.deepEqual(strip(backupText(there, id)), strip(text));
  const now = await pages(there, id), sizes = (p: typeof now) => p.state.picker.proposals.filter((x: any) => x.album).map((x: any) => [x.title, x.album.target, x.album.final, x.album.shots.length]); assert.deepEqual(sizes(now), sizes(was.pages)); assert.equal(now.state.review.changed, true); assert.equal(now.state.review.open, was.pages.state.review.open);
  // Undoing the other trip's last step leaves this one alone.
  const albums = () => there.prepare('SELECT * FROM album_shot WHERE album_id <> 1 ORDER BY album_id, position').all(), before = albums(); assert.ok(before.length); act(there, { do: 'undo' }, rev(there)); act(there, { do: 'undo' }, rev(there)); assert.deepEqual(albums(), before); assert.deepEqual(there.pragma('foreign_key_check'), []);
  await assert.rejects(restoreTrip(there, log, file, folder), /already have a trip called Trip/); await assert.rejects(restoreTrip(there, log, file, folder, 'Again'), /already in Trip/);
});

test('backup: photos exported again are known by their name and the moment they were taken, and never by the name alone', async () => {
  const again = join(home, 'again'); cpSync(folder, again, { recursive: true }); rmSync(join(again, 'PAIR.jpg')); // only the raw of a pair was kept
  for (const f of ['one/P003.jpg', 'two/P030.jpg']) { const b = await sharp(join(again, f)).keepExif().jpeg({ quality: 70 }).toBuffer(); writeFileSync(join(again, f), b); }
  await photo(join(again, 'new one.jpg'), { seed: 900, minute: 3 }); mkdirSync(join(again, 'x')); renameSync(join(again, 'one', 'P005.jpg'), join(again, 'x', 'renamed.jpg'));
  const there = emptyHome(), id = await restoreTrip(there, log, join(home, 'trip.json'), again), now = dump(there);
  for (const t of Object.keys(was.rows)) if (!['photo', 'photo_file'].includes(t)) assert.deepEqual(now[t], was.rows[t], t);
  assert.equal(now.photo.length, was.rows.photo.length); assert.equal(now.photo_file.length, was.rows.photo_file.length - 1);
  const p = there.prepare("SELECT f.path, f.fingerprint FROM photo_file f JOIN photo p ON p.id = f.photo_id WHERE p.name = 'P003'").get() as { path: string; fingerprint: string }; assert.equal(p.path, join(again, 'one', 'P003.jpg')); assert.equal((await fingerprint(p.path)).id, p.fingerprint);
  assert.equal((await pages(there, id)).state.picker.proposals.length, was.pages.state.picker.proposals.length); backupText(there, id);
  // Another photo that happens to have the name of one that is gone.
  rmSync(join(again, 'two', 'P031.jpg')); await photo(join(again, 'two', 'P031.jpg'), { seed: 901, minute: 2000 });
  const clean = emptyHome(); await assert.rejects(restoreTrip(clean, log, join(home, 'trip.json'), again), /1 photo of this trip isn't in that folder: P031\. Nothing was changed/); assert.equal((clean.prepare('SELECT COUNT(*) n FROM run').get() as { n: number }).n, 0);
  assert.ok(!readdirSync(paths.previews()).some((f) => f.startsWith('match')));
});

test('backup: without some photos the rest comes back, once you say so', async () => {
  const less = join(home, 'less'); cpSync(folder, less, { recursive: true }); const d = JSON.parse(text), a = d.themes.find((t: any) => t.album?.final), b = d.themes.find((t: any) => t.album && !t.album.final && Object.keys(t.album.photos).length), start = d.places[1].start_shot;
  const gone = [start, 'P000', ...Object.keys(b.album.photos)]; for (const f of readdirSync(less, { recursive: true }) as string[]) if (gone.some((g) => f.endsWith(`/${g}.jpg`))) rmSync(join(less, f));
  const there = emptyHome(), plan = await planRestore(there, join(home, 'trip.json'), less); assert.ok(plan.missing >= gone.length - 1); assert.match(plan.lines.join(), /aren't in that folder/); assert.equal(plan.problem, undefined);
  const id = await restoreTrip(there, log, join(home, 'trip.json'), less, undefined, true); assert.deepEqual(there.pragma('foreign_key_check'), []);
  assert.equal(readOutings(there, id).length, d.places.length); const s = pickerState(there, id); assert.deepEqual(s.proposals.find((p) => p.id === b.number)!.album!.shots, []); assert.equal(s.proposals.find((p) => p.id === a.number)!.album!.final, true); await pages(there, id); backupText(there, id);
});

test('backup: stopped part-way it carries on, and a failure at the end changes nothing', async () => {
  const there = emptyHome(), file = join(home, 'trip.json'), quit = new Log('test', true), stage = quit.stage.bind(quit); quit.stage = (name: string, work: any) => (name === 'put the trip back' ? Promise.reject(new Error('stopped')) : stage(name, work)) as any;
  await assert.rejects(restoreTrip(there, quit, file, folder), /stopped/); assert.equal((there.prepare('SELECT COUNT(*) n FROM run').get() as { n: number }).n, 0);
  there.exec("CREATE TRIGGER odd AFTER INSERT ON fit BEGIN UPDATE fit SET score = 1 WHERE proposal_id = NEW.proposal_id AND shot_id = NEW.shot_id; END"); // something goes wrong while it is written
  await assert.rejects(restoreTrip(there, log, file, folder), /Not everything came back as it was, so nothing was changed\. fit/); assert.equal((there.prepare('SELECT COUNT(*) n FROM shot').get() as { n: number }).n, 0); there.exec('DROP TRIGGER odd');
  const id = await restoreTrip(there, log, file, folder); assert.deepEqual(dump(there), was.rows); assert.deepEqual(await pages(there, id), was.pages);
});

test('backup: every column is spoken for, and a new one stops the saving until it is', async () => {
  const d = openDb(':memory:'); assert.deepEqual(uncovered(d), []);
  for (const [t, cols] of Object.entries(TABLES)) { const real = (d.prepare('SELECT name FROM pragma_table_info(?)').all(t) as { name: string }[]).map((c) => c.name); assert.ok(real.length, `${t} is gone`); if (!('left' in cols && typeof cols.left === 'string')) assert.deepEqual(Object.keys(cols).filter((k) => k !== 'status').sort(), real.sort(), t); }
  d.exec('ALTER TABLE album ADD COLUMN mood TEXT; CREATE TABLE extra (x)'); d.prepare("INSERT INTO meta VALUES ('new-thing', '1')").run(); assert.deepEqual(uncovered(d), ['album.mood', 'extra', 'meta.new-thing']);
  const copy = join(home, 'newer.sqlite'); await db.backup(copy); const newer = openDb(copy); newer.exec('ALTER TABLE album ADD COLUMN mood TEXT'); assert.throws(() => backupText(newer, run), /album\.mood/); newer.exec('ALTER TABLE album DROP COLUMN mood');
  // The same goes for something new inside a column that could point to a photo. Words are simply kept.
  const detail = (x: string) => newer.prepare(`UPDATE proposal SET detail = json_set(detail, '$.extra', json('${x}')) WHERE id = (SELECT MIN(id) FROM proposal)`).run();
  detail('{"shot":4}'); assert.throws(() => backupText(newer, run), /proposal\.detail\.extra is new/); detail('"some words"'); assert.match(backupText(newer, run), /some words/);
  newer.prepare("UPDATE run SET stages = json_set(stages, '$.fresh', json('{\"shots\":[1,2]}'))").run(); assert.throws(() => backupText(newer, run), /run\.stages\.fresh is new/);
});

test('backup: the comparison sees a change in any column', () => {
  for (const [t, cols] of Object.entries(TABLES)) if (!('left' in cols && typeof cols.left === 'string')) for (const c of Object.keys(cols)) {
    const a = collect(db, run), b = collect(db, run); if (!(c in b[t][0])) continue;
    const i = b[t].findIndex((r) => r[c] !== null); b[t][Math.max(i, 0)][c] = 'something else'; assert.ok(differences(a, b).some((x) => x.startsWith(t)), `${t}.${c}`);
  }
});

test('backup: one is saved in the trip\'s folder, not twice when nothing changed, and is found again from the photos', async () => {
  (config as { home: string }).home = first; const r = getRun(db, 'Trip'), one = await saveBackup(db, r), two = await saveBackup(db, r);
  assert.ok(one.fresh); assert.deepEqual(two, { file: one.file, fresh: false }); assert.equal(one.file.startsWith(join(config.folder, 'Trip', 'Backups', 'Trip ')), true);
  setVerdict(db, pickerState(db, run).proposals[0].id, 'nearly', 'changed'); const three = await saveBackup(db, r); assert.notEqual(three.file, one.file); assert.equal(readdirSync(backupsOf(r)).length, 2);
  writeFileSync(join(backupsOf(r), 'notes.json'), 'x'); assert.equal(await backupFor(folder), three.file);
  const elsewhere = join(home, 'elsewhere'); mkdirSync(elsewhere); await photo(join(elsewhere, 'Q.jpg'), { seed: 1 }); assert.equal(await backupFor(elsewhere), null);
  await assert.rejects(readBackup(join(backupsOf(r), 'notes.json')), /damaged/); writeFileSync(join(home, 'no.json'), '{}'); await assert.rejects(readBackup(join(home, 'no.json')), /isn't a Throughline backup/); writeFileSync(join(home, 'later.json'), text.replace('"format": 1', '"format": 2')); await assert.rejects(readBackup(join(home, 'later.json')), /newer Throughline/);
  assert.equal((await readBackup(one.file)).edited, false); const by = join(home, 'edited.json'); writeFileSync(by, text.replace('Doors, mostly', 'Doors')); assert.equal((await readBackup(by)).edited, true);
});

test('backup: cleaning up and resetting each save one first, and the trip comes back from it', async () => {
  const r = getRun(db, 'Trip'), there = readdirSync(backupsOf(r)).length; db.prepare('DELETE FROM film_queue').run(); db.prepare('DELETE FROM verdict WHERE note = ?').run('changed');
  const keep = join(home, 'keep'); cpSync(folder, keep, { recursive: true }); const now = dump(db), seen = await pages(db, run); // as it is just before
  db.prepare('UPDATE photo SET lens = NULL').run(); // as with photos read before lenses were kept, which Clean up fills in
  await finishTrip(db, log, run, true); assert.ok(!existsSync(folder)); assert.ok(db.prepare("SELECT 1 FROM photo WHERE lens = 'A 35mm'").get()); assert.equal(readdirSync(backupsOf(r)).length, there + 1); const file = (await backupFor(keep))!; assert.ok(file); assert.equal((await readBackup(file)).d.check, JSON.parse(backupText(db, run)).check);
  await resetTrip(db, log, run, false); assert.ok(existsSync(file)); assert.equal((db.prepare('SELECT COUNT(*) n FROM photo').get() as { n: number }).n, 0);
  cpSync(keep, folder, { recursive: true }); pack(db); const id = await restoreTrip(db, log, file, folder); assert.equal(id, run); assert.deepEqual(dump(db), now);
  const back = await pages(db, id); for (const p of [...back.state.picker.proposals, ...seen.state.picker.proposals]) if (p.album) p.album.copy = null; // the copied folders went to the Bin too
  delete back.state.home; delete seen.state.home; assert.deepEqual(back, seen);
});

let chromium: any = null; try { chromium = createRequire(import.meta.url)('playwright').chromium; } catch { /* the test is skipped */ }
test('backup: from the pages, with the same commands the tool runs: save it, lose everything else, and bring it back', { skip: chromium ? false : 'Playwright is not installed' }, async () => {
  rmSync(backupsOf(getRun(db, 'Trip')), { recursive: true }); db.prepare('DELETE FROM film_queue').run(); const now = dump(db), browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 1530, height: 1210 } }), wrong: string[] = []; page.setDefaultTimeout(8000); page.on('pageerror', (e: Error) => wrong.push(e.message));
  let s = await serve(db, log, 0); const at = () => `http://127.0.0.1:${(s.address() as AddressInfo).port}/`, close = async () => { s.closeAllConnections(); await new Promise((ok) => s.close(ok)); };
  try {
    await page.goto(`${at()}#upload/${run}`); await page.getByRole('button', { name: 'Save a backup' }).click(); await page.getByText('it brings everything back').waitFor(); assert.equal(readdirSync(backupsOf(getRun(db, 'Trip'))).length, 1);
    await page.getByRole('button', { name: 'Save it again' }).click(); await page.getByText('Nothing changed since your last backup').waitFor(); await close();
    const there = emptyHome(); process.env.ALBUMS_HOME = config.home; s = await serve(there, log, 0); await page.goto(at()); await page.reload();
    await page.locator('#folder').fill(folder); await page.getByRole('button', { name: 'Look inside' }).click(); await page.getByText("You've been here before").waitFor(); assert.match(await page.locator('.backup').textContent(), /backup of Trip from/);
    await page.getByRole('button', { name: 'Start with nothing' }).click(); assert.ok(await page.getByRole('button', { name: 'Read the photos' }).isVisible()); // the way to begin again stays
    await page.getByRole('button', { name: 'Bring it back' }).click(); await page.getByText('Trip: back, just as it was.').waitFor({ timeout: 30_000 }); assert.match(page.url(), /#(?!trips)\w+/);
    assert.deepEqual(dump(there), now); assert.deepEqual(wrong, []);
    // Another folder of the same photos with one gone: it says so, and goes on once that is all right with you.
    const some = join(home, 'some'); cpSync(folder, some, { recursive: true }); rmSync(join(some, 'one', 'P007.jpg')); await close(); const third = emptyHome(); process.env.ALBUMS_HOME = config.home; s = await serve(third, log, 0); await page.goto(at()); await page.reload();
    await page.locator('#folder').fill(some); await page.getByRole('button', { name: 'Look inside' }).click(); const go = page.getByRole('button', { name: 'Bring it back' }); await go.waitFor(); assert.equal(await go.isDisabled(), true);
    await page.getByLabel(/1 photo of this trip isn't in this folder/).check(); await go.click(); await page.getByText('Trip: back, just as it was.').waitFor({ timeout: 30_000 }); assert.equal((third.prepare('SELECT COUNT(*) n FROM photo').get() as { n: number }).n, now.photo.length - 1); assert.deepEqual(wrong, []);
  } finally { process.env.ALBUMS_HOME = first; await close(); await browser.close(); }
});
