import './helpers.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
const { openDb } = await import('../src/db.ts');
const { act, pickerState, rev, setFrame, setVerdict } = await import('../src/picker.ts');
const { keepFilm } = await import('../src/previews.ts');
const { crop, cropWords } = await import('../src/shape.ts');
type Db = ReturnType<typeof openDb>;

/** A trip with 40 photos, and albums given as lists of photo numbers. */
function trip(albums: Record<string, number[]>, extra: Record<string, number[]> = {}) {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO run (id, name, folder) VALUES (1, 't', '/t')").run();
  for (let i = 1; i <= 40; i++) {
    db.prepare("INSERT INTO photo (id, name, taken, width, height, facts) VALUES (?,?,?,3,2,'{}')").run(`p${i}`, `P${i}`, i);
    db.prepare('INSERT INTO shot (id, lead_id) VALUES (?,?)').run(i, `p${i}`); db.prepare('INSERT INTO shot_photo VALUES (?,?)').run(`p${i}`, i); db.prepare('INSERT INTO run_shot VALUES (1,?,?)').run(i, i);
  }
  const id: Record<string, number> = {};
  for (const [name, shots] of Object.entries(albums)) {
    id[name] = Number(db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (1,?,'colour',1,0,?)").run(name, JSON.stringify({ films: [{ film: 'Kodak Gold 200' }] })).lastInsertRowid);
    shots.forEach((s, i) => db.prepare("INSERT INTO proposal_shot VALUES (?,?,'member',?)").run(id[name], s, i));
    extra[name]?.forEach((s, i) => db.prepare("INSERT INTO proposal_shot VALUES (?,?,'spare',?)").run(id[name], s, i));
  }
  const see = (name: string) => pickerState(db, 1).proposals.find((p) => p.id === id[name])!, go = (a: any) => act(db, a, rev(db));
  /** Picks a theme and chooses these photos for it. */
  const pick = (name: string, shots: number[] = []) => { go({ do: 'pick', proposal: id[name] }); const a = see(name).album!.id; for (const s of shots) go({ do: 'add', album: a, shot: s }); return a; };
  return { db, id, see, go, pick };
}
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const where = (db: Db, s: number) => (db.prepare('SELECT album_id a FROM album_shot WHERE shot_id = ?').all(s) as { a: number }[]).map((r) => r.a);
const fits = (db: Db, p: number, scores: Record<number, number>) => { db.prepare('INSERT INTO gathered (proposal_id) VALUES (?)').run(p); for (const [s, n] of Object.entries(scores)) db.prepare('INSERT INTO fit VALUES (?,?,?)').run(p, Number(s), n); };

test('1. picking a theme chooses nothing and takes nothing from other themes', () => { const t = trip({ A: range(1, 6), B: range(6, 15) }); t.pick('A'); assert.deepEqual(t.see('A').album!.shots, []); assert.deepEqual(where(t.db, 1), []); assert.throws(() => t.pick('A'), /already picked/); });
test('2. a photo can be in several albums, and each is changed on its own', () => {
  const t = trip({ A: range(1, 6), B: range(6, 15) }), a = t.pick('A', [5, 6]), b = t.pick('B', [6, 7, 5]); assert.deepEqual(where(t.db, 6), [a, b]);
  t.go({ do: 'order', album: a, shots: [6, 5] }); assert.deepEqual(t.see('B').album!.shots, [6, 7, 5]); t.go({ do: 'remove', album: a, shot: 6 }); assert.deepEqual([t.see('A').album!.shots, t.see('B').album!.shots], [[5], [6, 7, 5]]);
  t.go({ do: 'unpick', album: b }); assert.deepEqual(where(t.db, 5), [a]); t.go({ do: 'undo' }); assert.deepEqual(t.see('B').album!.shots, [6, 7, 5]);
});
test('3. unpicking a theme lets go of its photos', () => { const t = trip({ A: range(1, 6) }), a = t.pick('A', [1, 2]); t.go({ do: 'unpick', album: a }); assert.deepEqual(where(t.db, 1), []); assert.equal(t.see('A').album, null); });
test('4. any photo can be chosen, not only the ones that fit', () => { const t = trip({ A: range(1, 5) }); t.pick('A', [30, 2]); assert.deepEqual(t.see('A').album!.shots, [30, 2]); });
test('5. the photos that fit: best first, loose ones apart, and one marked no is never first', () => {
  const t = trip({ A: [1, 2] }, { A: [3] }); t.pick('A'); assert.deepEqual(t.see('A').album!.strong, [1, 2, 3]); assert.equal(t.see('A').album!.gathered, false);
  fits(t.db, t.id.A, { 10: 10, 11: 6, 12: 9, 13: 3, 14: 9 }); t.db.prepare("INSERT INTO taste (shot_id, mark) VALUES (12, 'no'), (14, 'yes')").run();
  const a = t.see('A').album!; assert.deepEqual(a.strong, [10, 14, 1, 2, 3]); assert.deepEqual(a.loose, [12, 11]); assert.equal(a.gathered, true);
});
test('5b. standouts: Claude\'s examples, then very close fits you like or should like, one a scene, and never chosen for you', () => {
  const t = trip({ A: [1, 2], Own: [] }); t.pick('A'); assert.deepEqual(t.see('A').album!.standouts, [1, 2]);
  fits(t.db, t.id.A, { 10: 10, 11: 9, 12: 9, 13: 9, 14: 8, 15: 9, 16: 9 });
  t.db.prepare("INSERT INTO taste (shot_id, mark, predicted) VALUES (2, 'no', NULL), (10, NULL, 90), (11, 'yes', NULL), (12, 'no', NULL), (13, NULL, 40), (14, 'yes', NULL), (15, NULL, 85), (16, 'maybe', NULL)").run();
  t.db.prepare("UPDATE shot SET scene = 'gate' WHERE id IN (10, 15)").run();
  assert.deepEqual(t.see('A').album!.standouts, [1, 10, 11]); assert.deepEqual(t.see('A').album!.shots, []);
  // A theme you wrote has no examples, so it is only the close fits. A landscape album marks wide photos only, and there is a limit.
  t.db.prepare("UPDATE proposal SET axis = 'own' WHERE id = ?").run(t.id.Own); const own = t.pick('Own'); fits(t.db, t.id.Own, Object.fromEntries(range(17, 40).map((s) => [s, 9])));
  assert.deepEqual(t.see('Own').album!.standouts, []); for (const s of range(17, 40)) t.db.prepare('INSERT INTO taste (shot_id, predicted) VALUES (?, 80)').run(s);
  assert.deepEqual(t.see('Own').album!.standouts, range(17, 28)); t.db.prepare("UPDATE photo SET width = 2, height = 3 WHERE id = 'p17'").run(); t.go({ do: 'shape', album: own, shape: 'landscape' }); assert.deepEqual(t.see('Own').album!.standouts, range(18, 29));
});
test('6. the last photo can be taken out too', () => { const t = trip({ A: range(1, 6) }), a = t.pick('A', [6]); t.go({ do: 'remove', album: a, shot: 6 }); assert.deepEqual(t.see('A').album!.shots, []); assert.throws(() => t.go({ do: 'remove', album: a, shot: 6 }), /not in this album/); });
test('7. an album holds a shot once, whichever of its frames is used', () => { const t = trip({ A: range(1, 6) }), a = t.pick('A', [1]); assert.throws(() => t.db.prepare('INSERT INTO shot_photo VALUES (?,?)').run('p1', 30), /UNIQUE/); assert.throws(() => t.go({ do: 'add', album: a, shot: 1 }), /already in this album/); assert.throws(() => t.db.prepare('INSERT INTO album_shot VALUES (1, ?, 99)').run(a), /UNIQUE/); });
test('8. you choose which albums to upload, and only one with photos and a film can be chosen', () => {
  const t = trip({ A: range(1, 6), B: range(7, 12) }), a = t.pick('A'), up = (name = 'A') => t.see(name).album!.upload; assert.throws(() => t.go({ do: 'upload', album: a, on: true }), /photos and a film/);
  t.go({ do: 'add', album: a, shot: 1 }); assert.throws(() => t.go({ do: 'upload', album: a, on: true }), /Narrow down A first/); t.go({ do: 'narrowed', album: a }); assert.throws(() => t.go({ do: 'upload', album: a, on: true }), /a film for A/); t.go({ do: 'film', album: a, film: 'x' }); assert.equal(up(), false); // a film alone chooses nothing
  t.go({ do: 'upload', album: a, on: true }); assert.equal(up(), true); t.go({ do: 'upload', album: a, on: false }); assert.equal(up(), false); t.go({ do: 'undo' }); assert.equal(up(), true);
  t.go({ do: 'film', album: a, film: 'y' }); assert.equal(up(), true); t.go({ do: 'film', album: a, film: '' }); assert.equal(up(), false); t.go({ do: 'undo' }); assert.equal(up(), true);
  t.go({ do: 'remove', album: a, shot: 1 }); assert.equal(up(), false); const b = t.pick('B', [7]); t.go({ do: 'film', album: b, film: 'x' }); assert.equal(up('B'), false);
});
test('9. another near-identical frame can stand in, but only one of its own', () => {
  const t = trip({ A: range(1, 6) }); t.db.prepare("INSERT INTO photo (id, name, taken, width, height, facts) VALUES ('p1b','P1b',1.5,2,3,'{}')").run(); t.db.prepare("INSERT INTO shot_photo VALUES ('p1b', 1)").run();
  assert.deepEqual(pickerState(t.db, 1).shots[1].frames.map((f) => f.id), ['p1', 'p1b']); setFrame(t.db, 1, 'p1b'); assert.equal(pickerState(t.db, 1).shots[1].lead, 'p1b'); assert.throws(() => setFrame(t.db, 1, 'p2'), /does not belong/);
});
test('10. a second tab showing an old state is refused', () => { const t = trip({ A: range(1, 6), B: range(6, 15) }), old = rev(t.db); act(t.db, { do: 'pick', proposal: t.id.A }, old); assert.throws(() => act(t.db, { do: 'pick', proposal: t.id.B }, old), { name: 'Stale' }); assert.equal(t.see('B').album, null); });
test('11. a change that is refused changes nothing', () => {
  const t = trip({ B: range(11, 31) }), b = t.pick('B', range(11, 31)), before = rev(t.db);
  assert.throws(() => t.go({ do: 'target', album: b, size: 21 }), /1 to 20/); assert.equal(rev(t.db), before); assert.deepEqual(t.see('B').album!.shots, range(11, 31));
  // More than a post takes is up to you. The page asks if you are sure.
  t.go({ do: 'narrowed', album: b }); t.go({ do: 'film', album: b, film: 'x' }); t.go({ do: 'upload', album: b, on: true }); assert.deepEqual([t.see('B').album!.shots.length, t.see('B').album!.narrowed, t.see('B').album!.upload], [21, true, true]);
});
test('12. no clears a theme, unless you picked it', () => { const t = trip({ A: range(1, 6), B: range(1, 6) }); setVerdict(t.db, t.id.A, 'no', ''); assert.equal(t.see('A').cleared, true); t.pick('B'); setVerdict(t.db, t.id.B, 'no', ''); assert.equal(t.see('B').cleared, false); });
test('13. an album is portrait or landscape once you say so, and a crop belongs to the photo in that album', () => {
  const t = trip({ A: range(1, 6), B: range(1, 6) }), a = t.pick('A', [1]), b = t.pick('B', [1]), at = (name: string) => t.see(name).album!; assert.equal(at('A').shape, '');
  assert.throws(() => t.go({ do: 'crop', album: a, shot: 1, at: .2 }), /portrait or landscape first/); assert.throws(() => t.go({ do: 'shape', album: a, shape: 'square' }), /portrait or landscape/); assert.throws(() => t.go({ do: 'shape', album: a, shape: '' }), /portrait or landscape/);
  t.go({ do: 'shape', album: a, shape: 'portrait' }); t.go({ do: 'shape', album: b, shape: 'portrait' }); assert.deepEqual([at('A').shape, at('A').crops], ['portrait', {}]);
  t.go({ do: 'crop', album: a, shot: 1, at: .2 }); t.go({ do: 'crop', album: a, shot: 2, at: 1 }); /* not chosen yet */ assert.deepEqual([at('A').crops, at('B').crops], [{ 1: .2, 2: 1 }, {}]);
  for (const x of [-.1, 1.1, NaN, '0.5']) assert.throws(() => t.go({ do: 'crop', album: a, shot: 1, at: x }), /outside the photo/);
  t.go({ do: 'crop', album: a, shot: 1, at: .7 }); t.go({ do: 'undo' }); assert.equal(at('A').crops[1], .2); t.go({ do: 'shape', album: a, shape: 'landscape' }); assert.deepEqual([at('A').shots, at('A').crops[1]], [[1], .2]); t.go({ do: 'undo' }); assert.equal(at('A').shape, 'portrait');
  t.go({ do: 'unpick', album: a }); t.go({ do: 'undo' }); assert.deepEqual([at('A').shape, at('A').crops], ['portrait', { 1: .2, 2: 1 }]);
});
test('14. any number of photos can be candidates, and you cut them down to the size you want', () => {
  const t = trip({ A: range(1, 6), B: range(1, 6) }), a = t.pick('A', range(1, 25)), b = t.pick('B'), at = (name = 'A') => t.see(name).album!; assert.deepEqual([at().shots.length, at().target, at().narrowed, at().cut], [25, 10, false, []]);
  for (const s of [3, 1, 4, 5, 6]) t.go({ do: 'cut', album: a, shot: s }); assert.deepEqual([at().shots, at().cut], [[2, ...range(7, 25)], [3, 1, 4, 5, 6]]); assert.throws(() => t.go({ do: 'cut', album: a, shot: 3 }), /not in this album/);
  t.go({ do: 'add', album: a, shot: 1 }); assert.deepEqual([at().shots.at(-1), at().cut], [1, [3, 4, 5, 6]]); t.go({ do: 'undo' }); assert.deepEqual([at().shots.length, at().cut], [20, [3, 1, 4, 5, 6]]);
  // The size guides you. Being over it doesn't stop you, and it is what other albums start from.
  for (const size of [0, 21, 2.5, '8']) assert.throws(() => t.go({ do: 'target', album: a, size }), /1 to 20/); t.go({ do: 'target', album: a, size: 12 }); assert.deepEqual([at().target, at('B').target], [12, 12]);
  t.go({ do: 'narrowed', album: a }); assert.equal(at().narrowed, true); t.go({ do: 'cut', album: a, shot: 2 }); assert.equal(at().narrowed, true); // changing your mind downwards is no reason to do it again
  t.go({ do: 'add', album: a, shot: 2 }); assert.equal(at().narrowed, false); assert.throws(() => t.go({ do: 'narrowed', album: b }), /Choose some photos/);
});
test('15. an album that is done stays done until it grows past its size, or past a post once it has a film, and a finalized one stays', () => {
  const t = trip({ A: range(1, 6) }), a = t.pick('A', range(1, 4)), at = () => t.see('A').album!; t.go({ do: 'target', album: a, size: 5 }); t.go({ do: 'narrowed', album: a });
  t.go({ do: 'add', album: a, shot: 5 }); assert.equal(at().narrowed, true); t.go({ do: 'add', album: a, shot: 6 }); assert.equal(at().narrowed, false); t.go({ do: 'narrowed', album: a }); t.go({ do: 'film', album: a, film: 'x' });
  for (const s of range(7, 20)) t.go({ do: 'add', album: a, shot: s }); assert.equal(at().narrowed, true); t.go({ do: 'add', album: a, shot: 21 }); assert.equal(at().narrowed, false);
  t.go({ do: 'undo' }); t.go({ do: 'upload', album: a, on: true }); t.go({ do: 'add', album: a, shot: 21 }); assert.deepEqual([at().narrowed, at().final, at().upload], [true, true, true]); // so you can add one before you cut another
  for (const s of range(1, 21)) t.go({ do: 'cut', album: a, shot: s }); assert.deepEqual([at().shots, at().narrowed, at().cut.length], [[], false, 21]); t.go({ do: 'unpick', album: a }); t.go({ do: 'undo' }); assert.equal(at().cut.length, 21);
});
test('a crop: what stays, and in words', () => {
  assert.equal(crop(1.5, '', .5), null); assert.equal(crop(1.5, 'landscape'), null); assert.deepEqual(crop(1.5, 'portrait', 1), { x: .5, y: 0, w: .5, h: 1 }); const c = crop(2 / 3, 'portrait', 0)!; assert.deepEqual([c.x, c.y, c.w, Math.round(c.h * 100)], [0, 0, 1, 89]);
  assert.equal(cropWords(1.5, 'portrait', .5), '3:4, in the middle. Keeps 50%'); assert.equal(cropWords(1.5, 'portrait', .4), '3:4, a little towards the left. Keeps 50%'); assert.equal(cropWords(2 / 3, 'portrait', 1), '3:4, right at the bottom. Keeps 89%'); assert.equal(cropWords(2 / 3, 'landscape', .2), '3:2, towards the top. Keeps 44%'); assert.equal(cropWords(1.5, 'landscape', .2), 'none needed');
});
test('undo brings back an album with its edits', () => { const t = trip({ A: range(1, 6) }), a = t.pick('A', [1, 2, 3]); t.go({ do: 'order', album: a, shots: [3, 2, 1] }); t.go({ do: 'film', album: a, film: 'Kodak Ektar 100' }); t.go({ do: 'unpick', album: a }); t.go({ do: 'undo' }); assert.deepEqual(t.see('A').album!.shots, [3, 2, 1]); assert.equal(t.see('A').album!.film, 'Kodak Ektar 100'); for (let i = 0; i < 6; i++) t.go({ do: 'undo' }); assert.equal(t.see('A').album, null); });
test('albums from when a photo could be in one album only are carried over', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'old-')), 'albums.sqlite'), old = openDb(file); old.pragma('foreign_keys = OFF');
  old.exec("DROP TABLE album_shot; CREATE TABLE album_shot (shot_id INTEGER PRIMARY KEY REFERENCES shot(id), album_id INTEGER NOT NULL REFERENCES album(id), position INTEGER NOT NULL); INSERT INTO photo (id, name, width, height, facts) VALUES ('p', 'P', 3, 2, '{}'); INSERT INTO shot (id, lead_id) VALUES (7, 'p'); INSERT INTO run (id, name, folder) VALUES (1, 't', '/t'); INSERT INTO proposal (id, run_id, title, axis, passed, rank, detail) VALUES (1, 1, 'A', 'own', 1, 0, '{}'), (2, 1, 'B', 'own', 1, 0, '{}'); INSERT INTO album (id, proposal_id, title) VALUES (1, 1, 'A'), (2, 2, 'B'); INSERT INTO album_shot VALUES (7, 1, 3)"); old.close();
  for (let i = 0; i < 2; i++) { const db = openDb(file); assert.deepEqual(db.prepare('SELECT shot_id, album_id, position FROM album_shot WHERE album_id = 1').all(), [{ shot_id: 7, album_id: 1, position: 3 }]); if (!i) db.exec('INSERT INTO album_shot VALUES (7, 2, 0)'); assert.deepEqual(db.pragma('foreign_key_check'), []); db.close(); }
});
test('an album is finished once you finalize it, and not before', () => {
  const t = trip({ A: range(1, 30) }), a = t.pick('A'), final = () => t.see('A').album!.final, on = () => t.go({ do: 'final', album: a, on: true }); assert.throws(on, /photos and a film/);
  t.go({ do: 'add', album: a, shot: 1 }); t.go({ do: 'film', album: a, film: 'x' }); assert.throws(on, /Narrow down A first/); t.go({ do: 'narrowed', album: a }); assert.equal(final(), false); on(); assert.equal(final(), true);
  t.go({ do: 'film', album: a, film: 'y' }); assert.equal(final(), true); t.go({ do: 'film', album: a, film: '' }); assert.equal(final(), false); t.go({ do: 'undo' }); assert.equal(final(), true);
  t.go({ do: 'upload', album: a, on: true }); t.go({ do: 'final', album: a, on: false }); assert.deepEqual([final(), t.see('A').album!.upload], [false, false]); on();
  for (let s = 2; s <= 21; s++) t.go({ do: 'add', album: a, shot: s }); assert.deepEqual([final(), t.see('A').album!.narrowed], [true, true]); // more than a post holds, which the pages say
});
test('albums from before you finalized them: one chosen to upload is finished, and one with a film keeps it and waits for you', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'final-')), 'albums.sqlite'), old = openDb(file); old.exec("INSERT INTO run (id, name, folder) VALUES (1, 't', '/t'); INSERT INTO photo (id, name, width, height, facts) VALUES ('p1', 'P', 3, 2, '{}'); INSERT INTO shot (id, lead_id) VALUES (1, 'p1'); INSERT INTO shot_photo VALUES ('p1', 1); INSERT INTO run_shot VALUES (1, 1, 1)");
  for (const [id, upload] of [[1, 1], [2, 0]]) old.exec(`INSERT INTO proposal (id, run_id, title, axis, passed, rank, detail) VALUES (${id}, 1, 'T${id}', 'own', 1, 0, '{}'); INSERT INTO album (id, proposal_id, title, film, narrowed, upload) VALUES (${id}, ${id}, 'T${id}', 'x', 1, ${upload}); INSERT INTO album_shot VALUES (1, ${id}, 0)`);
  old.exec('ALTER TABLE album DROP COLUMN final'); const rows = (t: string) => old.prepare(`SELECT * FROM ${t}`).all();
  old.prepare("INSERT INTO event (action, detail, before) VALUES ('film', '{\"what\":\"changing\"}', ?)").run(JSON.stringify({ album: rows('album'), album_shot: rows('album_shot'), album_cut: [], album_crop: [] })); old.close();
  for (let i = 0; i < 2; i++) { const db = openDb(file), now = () => pickerState(db, 1).proposals.sort((x, y) => x.id - y.id).map((p) => [p.album!.film, p.album!.upload, p.album!.final]), want = [['x', true, true], ['x', false, false]]; assert.deepEqual(now(), want); if (i) { act(db, { do: 'undo' }, rev(db)); assert.deepEqual(now(), want); } db.close(); }
});
test('albums from before they were narrowed down: one already at its films is done, and one still being chosen is not', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'wide-')), 'albums.sqlite'), old = openDb(file), add = (id: number, title: string, film: string, shots: number[]) => { old.prepare("INSERT INTO proposal (id, run_id, title, axis, passed, rank, detail) VALUES (?, 1, ?, 'own', 1, 0, '{}')").run(id, title); old.prepare('INSERT INTO album (id, proposal_id, title, film) VALUES (?,?,?,?)').run(id, id, title, film); shots.forEach((s, i) => old.prepare('INSERT INTO album_shot VALUES (?,?,?)').run(s, id, i)); };
  old.exec("INSERT INTO run (id, name, folder) VALUES (1, 't', '/t')"); for (let i = 1; i <= 14; i++) { old.prepare("INSERT INTO photo (id, name, width, height, facts) VALUES (?, 'P', 3, 2, '{}')").run(`p${i}`); old.prepare('INSERT INTO shot (id, lead_id) VALUES (?,?)').run(i, `p${i}`); old.prepare('INSERT INTO shot_photo VALUES (?,?)').run(`p${i}`, i); old.prepare('INSERT INTO run_shot VALUES (1,?,?)').run(i, i); }
  add(1, 'Film', 'x', range(1, 14)); add(2, 'Shortlist', '', range(1, 4)); add(3, 'Waiting', '', range(1, 5)); add(4, 'Previews', '', range(1, 3)); add(5, 'Choosing', '', [1, 2]); add(6, 'Empty', '', []); old.exec("INSERT INTO film_kept VALUES (2, 'L'), (6, 'L'); INSERT INTO film_queue (proposal_id) VALUES (3); INSERT INTO film_photo VALUES (4, 1, 0); DROP TABLE album_cut; ALTER TABLE album DROP COLUMN target; ALTER TABLE album DROP COLUMN narrowed");
  // A step from then, which Undo can still go back to.
  old.prepare("INSERT INTO event (action, detail, before) VALUES ('add', '{\"what\":\"adding\"}', ?)").run(JSON.stringify({ album: old.prepare('SELECT * FROM album').all(), album_shot: old.prepare('SELECT * FROM album_shot').all(), album_crop: [] })); old.close();
  for (let i = 0; i < 2; i++) { const db = openDb(file), now = () => pickerState(db, 1).proposals.sort((a, b) => a.id - b.id).map((p) => [p.album!.shots.length, p.album!.target, p.album!.narrowed]), want = [[14, 14, true], [4, 4, true], [5, 5, true], [3, 3, true], [2, 10, false], [0, 10, false]]; assert.deepEqual(now(), want); if (i) { act(db, { do: 'undo' }, rev(db)); assert.deepEqual(now(), want); } db.close(); }
});

test('16. a film taken off the shortlist, or changed for another, stays at hand, and nothing is made for it', () => {
  const t = trip({ A: range(1, 6) }), a = t.pick('A', [1, 2]); for (const [i, l] of ['X', 'Y', 'Z'].entries()) t.db.prepare('INSERT INTO look (id, name, grp, position) VALUES (?,?,?,?)').run(l, `Film ${l}`, 'g', i);
  const see = () => { const { aside, whole, previews } = t.see('A').album!; return [aside, whole.looks, previews.kept]; }, keep = (l: string, on: boolean) => keepFilm(t.db, t.id.A, l, on);
  keep('X', true); keep('Y', true); keep('X', false); keep('Y', false); assert.deepEqual(see(), [['Y', 'X'], [], []]); keep('Z', false); assert.deepEqual(see()[0], ['Y', 'X']); // never on it
  keep('X', true); assert.deepEqual(see(), [['Y'], ['X'], ['X']]);
  // One that was only ever the album's film stays too. While it is the film, it is among the ones to compare.
  t.go({ do: 'film', album: a, film: 'Film Z' }); assert.deepEqual(see(), [['Y'], ['X', 'Z'], ['X']]); t.go({ do: 'film', album: a, film: 'Film Y' }); assert.deepEqual(see(), [['Z'], ['X', 'Y'], ['X']]); t.go({ do: 'undo' }); assert.deepEqual(see(), [['Y'], ['X', 'Z'], ['X']]);
});
test('films taken off before that was remembered are found by the pictures made for the whole album', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'aside-')), 'albums.sqlite'), old = openDb(file), made = (photo: number, look: string) => old.prepare('INSERT INTO film_render (photo_id, look_id) VALUES (?,?)').run(`p${photo}`, look), all = range(1, 12).map((i) => `L${i}`);
  old.exec("INSERT INTO run (id, name, folder) VALUES (1, 't', '/t'); INSERT INTO proposal (id, run_id, title, axis, passed, rank, detail) VALUES (1, 1, 'A', 'own', 1, 0, '{}'); INSERT INTO album (id, proposal_id, title, film) VALUES (1, 1, 'A', '')"); all.forEach((l, i) => old.prepare('INSERT INTO look (id, name, grp, position) VALUES (?,?,?,?)').run(l, l, 'g', i));
  for (let i = 1; i <= 7; i++) { old.prepare("INSERT INTO photo (id, name, width, height, facts) VALUES (?, 'P', 3, 2, '{}')").run(`p${i}`); old.prepare('INSERT INTO shot (id, lead_id) VALUES (?,?)').run(i, `p${i}`); old.prepare('INSERT INTO shot_photo VALUES (?,?)').run(`p${i}`, i); old.prepare('INSERT INTO run_shot VALUES (1,?,?)').run(i, i); old.prepare('INSERT INTO album_shot VALUES (?,1,?)').run(i, i); }
  // Three show the films: two in all of them, one still being made. One more was swapped out after it had them all.
  for (const l of all) { made(1, l); made(2, l); made(4, l); } made(3, 'L9'); for (const s of [1, 2, 3]) old.prepare('INSERT INTO film_photo VALUES (1,?,?)').run(s, s);
  for (const s of [5, 6, 7]) { made(s, 'L1'); made(s, 'L2'); } made(5, 'L3'); old.exec("INSERT INTO film_kept VALUES (1, 'L1'); DROP TABLE film_aside"); old.close(); // L3 is only there because of another album
  for (let i = 0; i < 2; i++) { const db = openDb(file); assert.deepEqual(pickerState(db, 1).proposals[0].album!.aside, i ? [] : ['L2']); keepFilm(db, 1, 'L2', true); db.close(); }
});
