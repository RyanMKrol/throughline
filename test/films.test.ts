import { home, photo } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import sharp from 'sharp';
const pack = join(home, 'pack');
process.env.ALBUMS_PACK_FOLDERS = pack; process.env.ALBUMS_LIGHTROOM = join(home, 'lightroom');
const { config, paths } = await import('../src/config.ts');
const { openDb, runShots } = await import('../src/db.ts');
const { Log } = await import('../src/log.ts');
const { findLooks, parseLook, tableName } = await import('../src/looks.ts');
const { act, pickerState, rev } = await import('../src/picker.ts');
const { catalogPath, contrasting, filmPath, keepFilm, setFilmPhotos } = await import('../src/previews.ts');
const { readyOrder } = await import('../src/ready.ts');
const { ready } = await import('../src/stages/ready.ts');
const { disk, films, howMany, forget, lua, planFilms, toMake, inUse, leaveLightroom, leftovers, makeReady, original, tidy, withLightroom } = await import('../src/stages/films.ts');
const { prepare } = await import('../src/stages/prepare.ts');
Object.assign(config.lightroom, { pollMs: 20, openMs: 4000, stallMs: 4000 });

/** A made-up profile in the shape Lightroom installs. Nothing here comes from a real pack. */
const profile = (name: string, group: string, uuid: string, type = 'Look') => `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description rdf:about=""
   crs:PresetType="${type}" crs:Cluster="RNI" crs:UUID="${uuid}" crs:SupportsAmount="True" crs:Version="19.1" crs:Shadows2012="+30" crs:ConvertToGrayscale="False" crs:RGBTable="AB12" crs:Table_AB12="x&lt;y">
   <crs:Name><rdf:Alt><rdf:li xml:lang="x-default">${name}</rdf:li></rdf:Alt></crs:Name><crs:Group><rdf:Alt><rdf:li xml:lang="x-default">${group}</rdf:li></rdf:Alt></crs:Group>
   <crs:ToneCurvePV2012><rdf:Seq><rdf:li>0, 0</rdf:li><rdf:li>255, 250</rdf:li></rdf:Seq></crs:ToneCurvePV2012></rdf:Description></rdf:RDF></x:xmpmeta>`;

test('pack: reads the profiles, and leaves slider presets and other packs alone', async () => {
  mkdirSync(join(pack, 'sub'), { recursive: true });
  writeFileSync(join(pack, 'b.xmp'), profile('Film B &amp; Co', 'RNI Test - Slide', 'B2')); writeFileSync(join(pack, 'sub', 'a.xmp'), profile('Film A', 'RNI Test - Negative', 'A1')); writeFileSync(join(pack, 'c.xmp'), profile('Film C', 'RNI Test - Slide', 'C3'));
  writeFileSync(join(pack, 'copy.xmp'), profile('Film A', 'RNI Test - Negative', 'A1')); writeFileSync(join(pack, 'p.xmp'), profile('Preset', 'RNI Test', 'P', 'Normal')); writeFileSync(join(pack, 'o.xmp'), profile('Other', 'Someone else', 'O').replace('Cluster="RNI"', 'Cluster=""'));
  const looks = await findLooks();
  assert.deepEqual(looks.map((l) => [l.name, l.grp]), [['Film A', 'RNI Test - Negative'], ['Film B & Co', 'RNI Test - Slide'], ['Film C', 'RNI Test - Slide']]);
  assert.deepEqual(looks[0].settings.Parameters, { Version: '19.1', Shadows2012: 30, ConvertToGrayscale: false, RGBTable: 'AB12', ToneCurvePV2012: [0, 0, 255, 250] });
  assert.equal(parseLook('<x/>'), null);
});

test('pack: a colour table goes by the name Lightroom gives it, not the one in the file', () => {
  const digits = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?`'|()[]{}@%$#";
  const pack85 = (b: Buffer) => { let s = ''; for (let i = 0; i < b.length; i += 4) { const part = b.subarray(i, i + 4), four = Buffer.alloc(4); part.copy(four); let n = four.readUInt32LE(0); for (let j = 0; j <= part.length; j++) { s += digits[n % 85]; n = Math.floor(n / 85); } } return s; };
  for (const extra of [0, 1, 2, 3]) {
    const table = Buffer.from(Array.from({ length: 200 + extra }, (_, i) => (i * i * 37) % 251)), size = Buffer.alloc(4); size.writeUInt32LE(table.length);
    const packed = pack85(Buffer.concat([size, deflateSync(table)])), name = createHash('md5').update(table).digest('hex').toUpperCase();
    assert.equal(tableName(packed), name);
    const attr = packed.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    assert.equal(parseLook(profile('T', 'RNI Test', 'T1').replace('x&lt;y', () => attr))!.settings.Parameters.RGBTable, name);
  }
  assert.throws(() => tableName('~~~~~'));
});

test('text for the plug-in cannot break out of its quotes', () => { assert.equal(lua('a"b\\\n'), '"a\\034b\\092\\010"'); assert.equal(lua({ a: [1, true], b: null }), '{["a"]={1,true}}'); assert.throws(() => lua(NaN)); });

test('the three photos: a typical one, then the ones least like it', () => {
  const f = (light: number, warmth = 0) => ({ light, warmth, contrast: 0, colour: 0, sharp: 0, blown: 0, black: 0 }), shots = [0.5, 0.52, 0.48, 0.05, 0.95].map((l, i) => ({ id: i + 1, facts: f(l) }));
  const three = contrasting(shots, 3); assert.deepEqual([...three].sort(), [1, 4, 5]); assert.equal(three[0], 1);
  assert.deepEqual(contrasting(shots.slice(0, 2), 3).length, 2); assert.equal(contrasting(shots, 3, [2])[0], 2); assert.deepEqual(contrasting([], 3), []);
});

// Most of the rest runs the real plug-in against a stand-in for Lightroom, which needs Lua.
const skip = spawnSync('lua5.1', ['-v']).error ? 'lua5.1 is not installed' : false;
const fake = fileURLToPath(new URL('./lightroom/fake.lua', import.meta.url)), alive = join(config.lightroom.folder, 'alive.txt');
let child: ChildProcess | null = null;
const lightroom = (env: Record<string, string> = {}, catalog = catalogPath()) => ({
  running: async () => child !== null && child.exitCode === null && child.signalCode === null,
  open: async () => { child = spawn('lua5.1', [fake, join(config.lightroom.folder, 'AlbumFilms.lrplugin'), catalog], { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'inherit'] }); },
});
const quit = async () => { if (child && child.exitCode === null && child.signalCode === null) { const gone = new Promise((r) => child!.once('exit', r)); child.kill('SIGKILL'); await gone; } child = null; rmSync(alive, { force: true }); };
after(quit);
const db = openDb(), log = new Log('test', true), folder = join(home, 'photos');
let run = 0, proposal = 0, album = 0;
const previews = () => pickerState(db, run).proposals[0].album!.previews, chosen = () => pickerState(db, run).proposals[0].album!.shots;

test('films: says what is missing before it can start', async () => {
  mkdirSync(folder); for (let i = 0; i < 5; i++) await photo(join(folder, `F${i}.jpg`), { seed: 40 + i * 9, minute: i * 10 });
  run = await prepare(db, log, folder, 'films'); const shots = runShots(db, run).map((s) => s.id);
  proposal = Number(db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?,'A','colour',1,0,?)").run(run, JSON.stringify({ films: [{ film: 'Kodak Gold 200' }] })).lastInsertRowid);
  act(db, { do: 'pick', proposal }, rev(db)); album = pickerState(db, run).proposals[0].album!.id;
  assert.equal(pickerState(db, run).proposals[0].album!.film, ''); // no film is suggested by being chosen already
  assert.match((await planFilms(db, run, proposal)).problem!, /Choose some photos/);
  // Photos that stand in for an empty album get the films, but can't be the whole album.
  db.prepare('INSERT INTO film_early (proposal_id, stand) VALUES (?,?)').run(proposal, JSON.stringify(shots.slice(0, 3))); assert.deepEqual((await planFilms(db, run, proposal)).photos.length, 3); assert.match((await planFilms(db, run, proposal, ['x'])).problem!, /Choose some photos/);
  // Your own go first when you ask, and all of them in the background.
  act(db, { do: 'add', album, shot: shots[4] }, rev(db)); assert.deepEqual((await planFilms(db, run, proposal)).photos.map((p) => p.photo), [runShots(db, run)[4].lead]); assert.equal((await planFilms(db, run, proposal, undefined, true)).photos.length, 3); act(db, { do: 'remove', album, shot: shots[4] }, rev(db)); db.exec('DELETE FROM film_early');
  for (const s of shots) act(db, { do: 'add', album, shot: s }, rev(db));
  assert.match((await planFilms(db, run, proposal)).problem!, /one-off setup/); mkdirSync(config.lightroom.folder, { recursive: true }); writeFileSync(catalogPath(), '');
  assert.equal(previews().status, 'none'); assert.equal(toMake(await planFilms(db, run, proposal)), 9);
});

test('films: every film on three photos, with the same brightness under each', { skip }, async () => {
  await films(db, log, run, proposal, lightroom());
  const v = previews(); assert.equal(v.status, 'ready'); assert.equal(v.made, 9);
  for (const p of v.photos) { assert.deepEqual(p.base, { Exposure2012: 0.4, Highlights2012: -20, Shadows2012: 15, Whites2012: 0, Blacks2012: 0 }); assert.ok(existsSync(filmPath(p.photo, 'base'))); assert.equal((await sharp(filmPath(p.photo, p.done[0])).metadata()).format, 'jpeg'); }
  assert.deepEqual(readdirSync(config.lightroom.folder).filter((f) => /^(job|out)/.test(f)), []); assert.equal(readdirSync(folder).length, 5); // nothing is left waiting, and nothing is put beside the originals
  assert.deepEqual(readdirSync(join(config.lightroom.folder, 'photos')), []); assert.equal(readFileSync(`${catalogPath()}.contents.txt`, 'utf8'), '/elsewhere/mine.jpg\n'); // the copies are gone from Lightroom and the disk, and nothing else is
});

test('films: comparing films counts films, the whole album counts pictures, and what was made before counts', () => {
  const plan = { looks: ['x', 'y', 'z'].map((id) => ({ id })), photos: [{ photo: 'a', todo: ['z'] }, { photo: 'b', todo: ['y', 'z'] }] } as unknown as Parameters<typeof howMany>[0], said: string[] = [];
  for (const whole of [false, true]) { const made = howMany(plan, whole, (done, total, of) => said.push(`${done}/${total} ${of.films}x${of.photos}`)); made(); made('a', 'z'); made('b', 'y'); made('b', 'z'); }
  assert.deepEqual(said, ['1/3 3x2', '1/3 3x2', '2/3 3x2', '3/3 3x2', '3/6 3x2', '4/6 3x2', '5/6 3x2', '6/6 3x2']);
});

test('films: only what is missing is made, and Lightroom stays open for it', { skip }, async () => {
  const v = previews(), out = v.photos[0], into = chosen().find((s) => !v.photos.some((p) => p.shot === s))!;
  setFilmPhotos(db, proposal, chosen(), v.photos.map((p) => (p === out ? into : p.shot))); assert.deepEqual(previews().photos.map((p) => p.shot), [into, ...v.photos.slice(1).map((p) => p.shot)]); assert.deepEqual(previews().suggested, v.suggested);
  for (const bad of [[into], [into, into, out.shot], [into, out.shot, 9999]]) assert.throws(() => setFilmPhotos(db, proposal, chosen(), bad));
  assert.equal(previews().status, 'some'); assert.equal(toMake(await planFilms(db, run, proposal)), 3);
  await films(db, log, run, proposal, lightroom()); assert.equal(previews().status, 'ready');
  await films(db, log, run, proposal, { running: async () => { throw new Error('asked for nothing'); }, open: async () => {} });
  const look = previews().photos[0].done[0]; keepFilm(db, proposal, look, true); assert.deepEqual(previews().kept, [look]); keepFilm(db, proposal, look, false); assert.deepEqual(previews().kept, []);
});

test('films: the whole album in the films you are considering, a few photos at a time', { skip }, async () => {
  const [A, , C] = (await findLooks()).map((l) => l.id), whole = () => pickerState(db, run).proposals[0].album!.whole, was = config.lightroom.batch; assert.deepEqual(whole().looks, []);
  keepFilm(db, proposal, A, true); act(db, { do: 'film', album, film: 'Film C' }, rev(db)); assert.deepEqual(whole().looks, [A, C]); // the shortlist and the album's own film
  assert.equal(toMake(await planFilms(db, run, proposal, [A, C])), 2); // three of the five photos have every film already
  Object.assign(config.lightroom, { batch: 2 }); db.prepare('DELETE FROM film_render WHERE look_id = ?').run(A);
  await films(db, log, run, proposal, lightroom(), [A, C]); Object.assign(config.lightroom, { batch: was });
  assert.equal(whole().photos.length, 5); for (const p of whole().photos) { assert.deepEqual([...p.done].sort(), [A, C].sort()); assert.ok(p.base && existsSync(filmPath(p.photo, A))); }
  assert.deepEqual(readdirSync(join(config.lightroom.folder, 'photos')), []);
  const last = chosen()[4]; act(db, { do: 'remove', album, shot: last }, rev(db)); assert.equal(whole().photos.length, 4); act(db, { do: 'add', album, shot: last }, rev(db)); assert.equal(toMake(await planFilms(db, run, proposal, [A, C])), 0);
  assert.match((await planFilms(db, run, proposal, ['gone'])).problem!, /no longer in your pack/); assert.match((await planFilms(db, run, proposal, [])).problem!, /Shortlist some films/);
  // Photos the last look brings up needn't be in the album. The album's own are left alone.
  act(db, { do: 'remove', album, shot: last }, rev(db)); const out = runShots(db, run).find((x) => x.id === last)!, one = () => planFilms(db, run, proposal, [A], true, [out.id]); assert.deepEqual((await one()).photos.map((p) => p.photo), [out.lead]); db.prepare('DELETE FROM film_render WHERE photo_id = ?').run(out.lead);
  await films(db, log, run, proposal, lightroom(), [A], true, [out.id]); assert.ok(existsSync(filmPath(out.lead, A))); assert.equal(toMake(await one()), 0); assert.ok(!chosen().includes(out.id)); act(db, { do: 'add', album, shot: last }, rev(db));
  // The same for a near-identical frame that isn't in use, named by itself.
  db.prepare('DELETE FROM film_render WHERE photo_id = ?').run(out.lead); const framed = () => planFilms(db, run, proposal, [A], true, [], [out.lead]); assert.deepEqual((await framed()).photos.map((p) => p.photo), [out.lead]);
  await films(db, log, run, proposal, lightroom(), [A], true, [], [out.lead]); assert.equal(toMake(await framed()), 0); assert.ok(existsSync(filmPath(out.lead, A)));
  keepFilm(db, proposal, A, false); act(db, { do: 'film', album, film: '' }, rev(db));
});

test('films: one that Lightroom refuses or ignores is reported, and the others are kept', { skip }, async () => {
  await quit(); db.exec('DELETE FROM film_render; DELETE FROM film_base');
  await films(db, log, run, proposal, lightroom({ FAKE_REFUSE: 'Film A', FAKE_IGNORE: 'Film C' }));
  const v = previews(); assert.equal(v.made, 3); assert.equal(v.status, 'ready'); assert.deepEqual(v.photos.map((p) => p.failed.length), [2, 2, 2]);
  assert.deepEqual((db.prepare("SELECT DISTINCT problem FROM film_render WHERE problem <> '' ORDER BY 1").all() as { problem: string }[]).map((r) => r.problem), ['Lightroom did not accept the film', 'Lightroom showed the photo without the film']);
});

test('films: photos Lightroom will not clear stay, and the previews are kept', { skip }, async () => {
  await quit(); db.exec('DELETE FROM film_render; DELETE FROM film_base'); const was = config.lightroom.clearMs; Object.assign(config.lightroom, { clearMs: 300 });
  await films(db, log, run, proposal, lightroom({ FAKE_KEEP: '1' })); Object.assign(config.lightroom, { clearMs: was });
  assert.equal(previews().made, 9); assert.equal(readdirSync(join(config.lightroom.folder, 'photos')).length, 6);
});

test('films: does not start without enough disk space', async () => {
  db.exec('DELETE FROM film_render'); const was = disk.free, problem = async (free: number | null) => { disk.free = async () => free; return (await planFilms(db, run, proposal)).problem; };
  assert.match((await problem(1e9))!, /1.0 GB free/); assert.equal(await problem(4e11), undefined); assert.equal(await problem(null), undefined); disk.free = was; // not knowing is no reason to stop
});

test('ready: every photo of the trip, once, and films then need only the small copy', { skip }, async () => {
  await quit(); db.exec('DELETE FROM film_render; DELETE FROM film_base'); rmSync(paths.raw(), { recursive: true, force: true });
  const shots = runShots(db, run), was = config.lightroom.batch; db.prepare("INSERT INTO taste (shot_id, mark) VALUES (?,'no'), (?,'yes') ON CONFLICT DO UPDATE SET mark = excluded.mark").run(shots[0].id, shots[4].id);
  for (const s of chosen()) act(db, { do: 'remove', album, shot: s }, rev(db)); act(db, { do: 'add', album, shot: shots[2].id }, rev(db));
  const order = readyOrder(db, run).left.map((r) => r.photo); assert.deepEqual([order[0], order[1], order[4]], [shots[2].lead, shots[4].lead, shots[0].lead]); // chosen, then yes, and no last
  // Which of these near-identical photos to keep is still open, so they come last, even though it is marked yes.
  const lend = db.prepare('UPDATE shot_photo SET shot_id = ? WHERE photo_id = ?'); lend.run(shots[4].id, shots[0].lead); assert.equal(readyOrder(db, run).left.at(-1)!.photo, shots[4].lead);
  db.prepare("UPDATE shot SET lead_by = 'claude' WHERE id = ?").run(shots[4].id); assert.equal(readyOrder(db, run).left[1].photo, shots[4].lead); lend.run(shots[0].id, shots[0].lead);
  Object.assign(config.lightroom, { batch: 2 }); await ready(db, log, run, lightroom()); Object.assign(config.lightroom, { batch: was });
  assert.equal(readyOrder(db, run).left.length, 0); assert.equal(readdirSync(paths.raw()).length, 5); assert.deepEqual(readdirSync(join(config.lightroom.folder, 'photos')), []); assert.equal(readFileSync(`${catalogPath()}.contents.txt`, 'utf8'), '/elsewhere/mine.jpg\n');
  await ready(db, log, run, { running: async () => { throw new Error('asked for nothing'); }, open: async () => {} });
  // The other frame of a near-identical pair comes after everything else, and is ready when you swap it in.
  const pos = (db.prepare('SELECT position FROM run_shot WHERE run_id = ? AND shot_id = ?').get(run, shots[0].id) as { position: number }).position; db.prepare('DELETE FROM run_shot WHERE run_id = ? AND shot_id = ?').run(run, shots[0].id);
  lend.run(shots[4].id, shots[0].lead); rmSync(join(paths.raw(), `${shots[0].lead}.dng`)); let o = readyOrder(db, run); assert.deepEqual([o.rows.length, o.left.length, o.spares.map((s) => s.photo)], [4, 0, [shots[0].lead]]);
  await ready(db, log, run, lightroom()); db.prepare('UPDATE shot SET lead_id = ? WHERE id = ?').run(shots[0].lead, shots[4].id); o = readyOrder(db, run); assert.deepEqual([o.left.length, o.spares.length], [0, 0]);
  rmSync(join(paths.raw(), `${shots[0].lead}.dng`)); o = readyOrder(db, run); assert.deepEqual([o.left.map((s) => s.photo), o.spares.length], [[shots[0].lead], 0]); // swapped in before it was done: it goes first
  await ready(db, log, run, lightroom()); db.prepare('UPDATE shot SET lead_id = ? WHERE id = ?').run(shots[4].lead, shots[4].id); lend.run(shots[0].id, shots[0].lead); db.prepare('INSERT INTO run_shot (run_id, shot_id, position) VALUES (?,?,?)').run(run, shots[0].id, pos);
  for (const s of shots) if (s !== shots[2]) act(db, { do: 'add', album, shot: s.id }, rev(db));
  assert.ok(previews().photos.every((p) => p.ready && !p.done.length)); await films(db, log, run, proposal, lightroom()); assert.equal(previews().made, 9); db.exec('DELETE FROM taste');
});

test('ready: one bad photo is left behind, and closing Lightroom is noticed', { skip }, async () => {
  await quit(); rmSync(paths.raw(), { recursive: true, force: true }); const bad = runShots(db, run)[1];
  await ready(db, log, run, lightroom({ FAKE_BAD: bad.lead })); assert.equal(readyOrder(db, run).left.length, 0); assert.deepEqual(readyOrder(db, run).rows.filter((r) => !r.ready).map((r) => r.photo), [bad.lead]);
  db.exec('DELETE FROM film_unready'); rmSync(paths.raw(), { recursive: true, force: true }); await quit(); const was = config.lightroom.aliveMs; Object.assign(config.lightroom, { aliveMs: 300 });
  const lr = lightroom({ FAKE_QUIT: '1' }); await assert.rejects(ready(db, log, run, lr), /Lightroom Classic was closed/); Object.assign(config.lightroom, { aliveMs: was });
  await quit(); await ready(db, log, run, lightroom()); await forget(db, log, runShots(db, run).map((s) => s.lead)); assert.deepEqual(readdirSync(paths.raw()), []); assert.ok(existsSync(filmPath(bad.lead, 'base')));
});

test('tidy: what a stopped job left is taken out of Lightroom and off the disk', { skip }, async () => {
  await quit(); rmSync(paths.raw(), { recursive: true, force: true }); db.exec('DELETE FROM film_render; DELETE FROM film_base'); const lr = lightroom(), left = () => readdirSync(join(config.lightroom.folder, 'photos')), holds = () => readFileSync(`${catalogPath()}.contents.txt`, 'utf8');
  // A stop ends the job at once, before it could clear anything.
  await assert.rejects(withLightroom(log, lr, async (send) => { await makeReady(db, log, lr, send, readyOrder(db, run).left.slice(0, 2).map((r) => original(db, { photo: r.photo, base: null, ready: false }, r.name) as any), () => {}); throw new Error('stopped'); }), /stopped/);
  assert.equal(left().length, 4); assert.ok(leftovers()); writeFileSync(join(config.lightroom.folder, 'photos', 'mine.jpg'), 'x');
  await tidy(log, lr); assert.deepEqual(left(), ['mine.jpg']); assert.equal(holds(), '/elsewhere/mine.jpg\n'); assert.ok(!leftovers()); rmSync(join(config.lightroom.folder, 'photos', 'mine.jpg'));
  await tidy(log, { running: async () => { throw new Error('asked for nothing'); }, open: async () => {} });
  // A job started elsewhere is left to clear up after itself.
  const job = join(config.lightroom.folder, 'job.lua'), one = join(config.lightroom.folder, 'photos', `${'a'.repeat(32)}.cr3`); writeFileSync(one, 'x'); writeFileSync(job, ''); assert.ok(inUse()); await leaveLightroom(log, lr); assert.ok(existsSync(one)); rmSync(job); assert.ok(!inUse());
  await leaveLightroom(log, lr); assert.ok(!existsSync(one));
  // Lightroom that won't let go is said, not hidden.
  await quit(); const was = config.lightroom.clearMs; Object.assign(config.lightroom, { clearMs: 0 }); writeFileSync(one, 'x');
  await assert.rejects(tidy(log, lightroom()), /still has some of the copies/); Object.assign(config.lightroom, { clearMs: was }); rmSync(one, { force: true });
});

test('films: several that come out the same are not believed', { skip }, async () => {
  await quit(); db.exec('DELETE FROM film_render; DELETE FROM film_base');
  await films(db, log, run, proposal, lightroom({ FAKE_SAME: '1' }));
  assert.equal(previews().made, 0); assert.deepEqual(db.prepare('SELECT DISTINCT problem FROM film_render').all(), [{ problem: 'Lightroom showed several films as the same picture' }]);
  assert.equal(existsSync(filmPath(previews().photos[0].photo, previews().photos[0].failed[0])), false);
});

test('films: never works in another catalog, and says so', { skip }, async () => {
  await quit(); await assert.rejects(films(db, log, run, proposal, lightroom({}, join(config.lightroom.folder, 'Lightroom Catalog.lrcat'))), /plug-in didn't answer/);
  await quit(); await assert.rejects(films(db, log, run, proposal, { running: async () => true, open: async () => assert.fail('opened over your own catalog') }), /open with another catalog/);
});
