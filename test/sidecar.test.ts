import { cr3, home, photo } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
const pack = join(home, 'pack'); process.env.ALBUMS_PACK_FOLDERS = pack;
const { getRun, openDb, runShots } = await import('../src/db.ts');
const { copies, exportAlbum, planExport } = await import('../src/export.ts');
const { Log } = await import('../src/log.ts');
const { act, pickerState, rev } = await import('../src/picker.ts');
const { prepare } = await import('../src/stages/prepare.ts');
const { lies, onSensor, sidecar } = await import('../src/sidecar.ts');

/** Made up, in the shape Lightroom installs. Nothing here comes from a real pack. */
const film = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description rdf:about=""
   crs:PresetType="Look" crs:Cluster="RNI" crs:UUID="A1" crs:SupportsAmount="True" crs:Version="19.1" crs:Shadows2012="+30" crs:RGBTable="AB12" crs:Table_AB12="x&lt;y">
   <crs:Name><rdf:Alt><rdf:li xml:lang="x-default">Film A &amp; Co</rdf:li></rdf:Alt></crs:Name><crs:Group><rdf:Alt><rdf:li xml:lang="x-default">RNI Test</rdf:li></rdf:Alt></crs:Group>
   <crs:ToneCurvePV2012><rdf:Seq><rdf:li>0, 0</rdf:li><rdf:li>255, 250</rdf:li></rdf:Seq></crs:ToneCurvePV2012></rdf:Description></rdf:RDF></x:xmpmeta>`;

test('a crop is counted on the picture as it lies on the sensor', async () => {
  // A dot in the middle of what the crop keeps must be the same dot before and after the picture is turned.
  const seen = { x: 0.1, y: 0.2, w: 0.3, h: 0.5 }, W = 300, H = 200;
  for (const [o, turn] of [[1, 0], [3, 180], [6, 90], [8, 270]] as const) {
    const b = onSensor(seen, o)!, x = Math.round((b.l + b.r) / 2 * W), y = Math.round((b.t + b.b) / 2 * H);
    const raw = await sharp({ create: { width: W, height: H, channels: 3, background: '#000' } }).composite([{ input: { create: { width: 9, height: 9, channels: 3, background: '#fff' } }, left: x - 4, top: y - 4 }]).png().toBuffer();
    const { data, info } = await sharp(raw).rotate(turn).greyscale().raw().toBuffer({ resolveWithObject: true });
    assert.ok(data[(Math.round(0.45 * info.height) * info.width + Math.round(0.25 * info.width)) * info.channels] > 200, `orientation ${o}`);
    const across = turn % 180 ? b.b - b.t : b.r - b.l; assert.ok(Math.abs(across - seen.w) < 1e-9);
  }
  assert.equal(onSensor(seen, 5), null); assert.equal(onSensor(seen, undefined), null); assert.equal(lies(Buffer.from('nothing'), '.cr3'), undefined); assert.equal(lies(cr3(Buffer.from([0xff, 0xd8]), 6, ''), '.CR3'), 6);
});

test('a sidecar holds the film, the crop or both, and always the lens fixes', () => {
  const box = { l: 0, t: 0.25, r: 1, b: 0.75 }, both = sidecar(film, box);
  assert.match(both, /crs:HasCrop="True" crs:CropLeft="0\.000000" crs:CropTop="0\.250000" crs:CropRight="1\.000000" crs:CropBottom="0\.750000"/);
  assert.match(both, /<crs:Look><rdf:Description crs:Name="Film A &amp; Co" crs:Amount="1" crs:UUID="A1" crs:Cluster="RNI" crs:SupportsAmount="True">/);
  // A table that can't be read keeps the file's own name, and the text goes over as it was.
  assert.match(both, /crs:Shadows2012="\+30"/); assert.match(both, /crs:RGBTable="AB12"\n crs:Table_AB12="x&lt;y"/); assert.match(both, /<crs:ToneCurvePV2012><rdf:Seq><rdf:li>0, 0<\/rdf:li>/);
  assert.ok(!/PresetType/.test(both)); assert.ok(!/HasCrop/.test(sidecar(film, null))); assert.ok(!/crs:Look/.test(sidecar(null, box)));
  // Without these Lightroom leaves both off, and the corners come out darker than in the previews.
  for (const x of [both, sidecar(null, null)]) assert.match(x, /crs:AlreadyApplied="False" crs:AutoLateralCA="1" crs:LensProfileEnable="1" crs:LensProfileSetup="LensDefaults"/);
  // The brightness of the previews, written the way Lightroom writes it. Nothing else of Auto goes along.
  const light = sidecar(film, null, { Exposure2012: 0.349999, Highlights2012: -40, Shadows2012: 25, Whites2012: 0, Blacks2012: -3, Vibrance: 9 });
  assert.match(light, /crs:Exposure2012="\+0\.35" crs:Highlights2012="-40" crs:Shadows2012="\+25" crs:Whites2012="0" crs:Blacks2012="-3">/); assert.ok(!/Vibrance/.test(light)); assert.ok(!/Exposure2012/.test(both)); assert.match(sidecar(null, null, { Exposure2012: -0.001 }), /Exposure2012="0\.00"/);
});

test('copying an album puts its film and crop beside each raw photo, and never replaces one you changed', async () => {
  mkdirSync(pack); writeFileSync(join(pack, 'a.xmp'), film);
  const folder = join(home, 'trip'), out = join(home, 'albums'), db = openDb(), log = new Log('test', true); mkdirSync(folder);
  for (const i of [0, 1, 2]) { const at = await photo(join(folder, `P${i}.jpg`), { seed: 5 + i * 9, minute: i * 70 }); if (i < 2) { writeFileSync(join(folder, `P${i}.CR3`), cr3(await sharp(at).jpeg().toBuffer(), [1, 8][i], `2020:06:01 0${7 + i}:35:30`)); rmSync(at); } }
  const id = await prepare(db, log, folder, 'trip'), run = getRun(db, 'trip'), detail = { films: [], fixes: [], lookInWords: '', pack: '' };
  const proposal = Number(db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?, 'Red', 'colour', 1, 0, ?)").run(id, JSON.stringify(detail)).lastInsertRowid);
  act(db, { do: 'pick', proposal }, rev(db)); const album = pickerState(db, id).proposals[0].album!.id;
  for (const s of runShots(db, id)) act(db, { do: 'add', album, shot: s.id }, rev(db));
  act(db, { do: 'film', album, film: 'Film A & Co' }, rev(db)); act(db, { do: 'shape', album, shape: 'portrait' }, rev(db));
  const one = async () => (await planExport(db, run, out))[0], how = async () => (await copies(db, run, out)).get(album)!.state, go = async () => exportAlbum(log, run, await one());
  let p = await one(); assert.equal(p.items.length, 3); act(db, { do: 'crop', album, shot: p.items[0].shot, at: 0 }, rev(db));
  await go(); assert.equal(await how(), 'done'); p = await one();
  const sides = () => readdirSync(p.dir).filter((f) => f.endsWith('.xmp')), read = (f: string) => readFileSync(join(p.dir, f), 'utf8'), manifest = () => JSON.parse(read('album.json'));
  assert.deepEqual(sides(), ['01 P0.xmp', '02 P1.xmp']); assert.ok(!readdirSync(p.dir).some((f) => /sheet\.jpg$/.test(f))); assert.match(read('contact-sheet.html'), /src="data:image\/jpeg;base64,/);
  assert.match(read('01 P0.xmp'), /CropLeft="0\.000000" crs:CropTop="0\.000000" crs:CropRight="0\.500000" crs:CropBottom="1\.000000"[\s\S]*Film A &amp; Co/); assert.match(read('02 P1.xmp'), /HasCrop/);
  assert.match(read('recipe.md'), /The film is already on, except on 03\./); assert.match(read('recipe.md'), /For 03, open Crop, choose 3 x 4/);
  // Lightroom skips a file it already has, so each album's copy of a CR3 is a file of its own: the original and an empty box with the album's number. Others are exact copies.
  const raw = (dir: string, f: string) => readFileSync(join(dir, f)), whole = raw(folder, 'P0.CR3'), copy = raw(p.dir, '01 P0.CR3');
  act(db, { do: 'pick', proposal: Number(db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?, 'Blue', 'colour', 1, 1, ?)").run(id, JSON.stringify(detail)).lastInsertRowid) }, rev(db));
  assert.ok(copy.subarray(0, whole.length).equals(whole)); assert.equal(copy.subarray(whole.length).toString('hex'), `0000001066726565${album.toString(16).padStart(16, '0')}`); assert.ok(raw(p.dir, '03 P2.jpg').equals(raw(folder, 'P2.jpg')));
  const second = pickerState(db, id).proposals.find((x) => x.title === 'Blue')!.album!.id; act(db, { do: 'add', album: second, shot: p.items[0].shot }, rev(db));
  const two = (await planExport(db, run, out)).find((x) => x.id === second)!; await exportAlbum(log, run, two); assert.ok(!raw(two.dir, '01 P0.CR3').equals(copy)); assert.equal(raw(two.dir, '01 P0.CR3').length, copy.length); assert.equal(await how(), 'done');
  // A copy from before the mark is replaced, also after a stop part-way and a new order.
  writeFileSync(join(p.dir, '02 P1.CR3'), raw(folder, 'P1.CR3')); const had = manifest(); writeFileSync(join(p.dir, 'album.json'), JSON.stringify({ ...had, made: 3, files: had.files.map((f: { file: string; bytes: number }) => (/CR3$/.test(f.file) ? { ...f, bytes: f.bytes - 16 } : f)) }));
  assert.equal(await how(), 'old'); act(db, { do: 'order', album, shots: [p.items[1], p.items[0], p.items[2]].map((i) => i.shot) }, rev(db)); await go(); assert.equal(await how(), 'done'); assert.equal(raw(p.dir, '01 P1.CR3').length, raw(folder, 'P1.CR3').length + 16);
  act(db, { do: 'order', album, shots: p.items.map((i) => i.shot) }, rev(db)); await go(); assert.equal(await how(), 'done');
  // A moved crop gives a new one, and a new order takes the old ones along.
  const first = read('01 P0.xmp'); act(db, { do: 'crop', album, shot: p.items[0].shot, at: 1 }, rev(db)); await go(); assert.notEqual(read('01 P0.xmp'), first);
  act(db, { do: 'order', album, shots: p.items.map((i) => i.shot).reverse() }, rev(db)); await go(); assert.deepEqual(sides(), ['02 P1.xmp', '03 P0.xmp']); assert.equal(await how(), 'done');
  // Once a photo has the brightness its previews start from, the copy is offered again with it. A JPEG can't take it, so its own changes nothing.
  assert.ok(!/Exposure2012/.test(read('03 P0.xmp'))); const shone = db.prepare('INSERT INTO film_base (photo_id, base) VALUES (?, ?)');
  shone.run(p.items[2].photo, '{"Exposure2012":1}'); assert.equal(await how(), 'done'); shone.run(p.items[0].photo, '{"Exposure2012":0.8,"Shadows2012":12}'); assert.equal(await how(), 'old'); await go(); assert.equal(await how(), 'done');
  assert.match(read('03 P0.xmp'), /Exposure2012="\+0\.80" crs:Shadows2012="\+12"[\s\S]*HasCrop/); assert.match(read('recipe.md'), /It isn't on 01, 02: press Auto there/); assert.match(read('recipe.md'), /\| 03 P0 \| set \|/);
  // One that went missing is put back.
  rmSync(join(p.dir, '02 P1.xmp')); assert.equal(await how(), 'old'); await go(); assert.equal(sides().length, 2);
  // Edits you saved in Lightroom are never lost, and nothing else has moved when it refuses.
  writeFileSync(join(p.dir, '02 P1.xmp'), 'mine'); act(db, { do: 'crop', album, shot: p.items[1].shot, at: 0 }, rev(db)); const all = readdirSync(p.dir);
  await assert.rejects(go(), /02 P1\.xmp was changed after it was copied/); assert.equal(read('02 P1.xmp'), 'mine'); assert.deepEqual(readdirSync(p.dir), all); renameSync(join(p.dir, '02 P1.xmp'), join(home, 'mine.xmp')); await go(); assert.equal(await how(), 'done');
  // A copy from before this has no such files. It is offered again, and its contact sheet makes way for the new one.
  const { made: _, edits: __, ...m } = manifest(); for (const f of [...sides(), 'contact-sheet.html']) rmSync(join(p.dir, f)); writeFileSync(join(p.dir, 'album.json'), JSON.stringify(m)); writeFileSync(join(p.dir, 'contact-sheet.jpg'), 'x');
  assert.equal(await how(), 'old'); writeFileSync(join(p.dir, '02 P1.xmp'), 'a stranger'); await assert.rejects(go(), /didn't make it/); assert.ok(existsSync(join(p.dir, 'contact-sheet.jpg'))); rmSync(join(p.dir, '02 P1.xmp'));
  await go(); assert.equal(await how(), 'done'); assert.equal(sides().length, 2); assert.ok(!existsSync(join(p.dir, 'contact-sheet.jpg')));
  // Without the pack the crop still goes along.
  rmSync(pack, { recursive: true }); act(db, { do: 'crop', album, shot: p.items[1].shot, at: 1 }, rev(db)); await go(); assert.ok(!/crs:Look/.test(read('02 P1.xmp'))); assert.match(read('02 P1.xmp'), /HasCrop/); assert.match(read('recipe.md'), /Apply the film to the first photo/);
});
