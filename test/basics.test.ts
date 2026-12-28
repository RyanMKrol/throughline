import { home, photo } from './helpers.ts';
import assert from 'node:assert/strict';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
const { parseCr3, clockSeconds } = await import('../src/exif.ts');
const { fingerprint, preparePhoto, previewPath, codedCopy, codeFor } = await import('../src/images.ts');
const { formGroups, groupPhotos, lineUp } = await import('../src/group.ts');
const { findOutings } = await import('../src/outings.ts');
const { markingOrder } = await import('../src/marking.ts');

const read = async (path: string) => { const f = await fingerprint(path); return { id: f.id, ...(await preparePhoto(path, f.id, f.head)) }; };

test('reads time and position, and leaves neither in the copies', async () => {
  const p = await read(await photo(join(home, 'a.jpg'), { seed: 1, minute: 0, lat: 51.5007, lon: 0.1246 }));
  assert.equal(p.taken, Date.UTC(2020, 5, 1, 8) / 1000);
  assert.ok(Math.abs(p.lat! - 51.5007) < 1e-4 && Math.abs(p.lon! - 0.1246) < 1e-4);
  for (const f of [previewPath(p.id), await codedCopy(p.id, 'ACD', 512, 78)]) {
    const m = await sharp(f).metadata();
    assert.equal(m.exif, undefined); assert.equal(m.xmp, undefined); assert.equal(m.iptc, undefined);
  }
});

test('turns a sideways photo upright exactly once', async () => {
  const p = await read(await photo(join(home, 'side.jpg'), { seed: 2, minute: 1, orientation: 6 }));
  assert.ok(p.height > p.width);
});

test('a photo with no time stays unknown, and a renamed file is the same photo', async () => {
  const at = await photo(join(home, 'b.jpg'), { seed: 3 }), one = await read(at);
  assert.equal(one.taken, null);
  renameSync(at, join(home, 'renamed.jpg'));
  assert.equal((await fingerprint(join(home, 'renamed.jpg'))).id, one.id);
});

test('reads the parts of a CR3 it needs', async () => {
  const entry = (tag: number, type: number, count: number, value: number) => { const b = Buffer.alloc(12); b.writeUInt16LE(tag, 0); b.writeUInt16LE(type, 2); b.writeUInt32LE(count, 4); b.writeUInt32LE(value, 8); return b; };
  const tiff = (entries: Buffer[], data = Buffer.alloc(0)) => { const n = Buffer.alloc(2); n.writeUInt16LE(entries.length); return Buffer.concat([Buffer.from('II*\0\x08\0\0\0', 'latin1'), n, ...entries, Buffer.alloc(4), data]); };
  const box = (name: string, body: Buffer) => { const s = Buffer.alloc(4); s.writeUInt32BE(body.length + 8); return Buffer.concat([s, Buffer.from(name), body]); };
  const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).jpeg().toBuffer(), size = Buffer.alloc(16); size.writeUInt32BE(jpeg.length, 12);
  const b = Buffer.concat([box('CMT1', tiff([entry(0x112, 3, 1, 8)])), box('CMT2', tiff([entry(0x9003, 2, 20, 26)], Buffer.from('2020:06:01 07:35:30\0'))), box('CMT4', tiff([])), box('PRVW', Buffer.concat([size, jpeg]))]);
  const r = parseCr3(b);
  assert.equal(r.exif.orientation, 8); assert.equal(r.exif.lat, undefined);
  assert.equal(clockSeconds(r.exif), Date.UTC(2020, 5, 1, 7, 35, 30) / 1000);
  assert.deepEqual(r.preview, jpeg);
  assert.throws(() => parseCr3(b.subarray(0, b.length - 20)), /cut short/);
  assert.throws(() => parseCr3(Buffer.from('nothing')), /no preview/);
});

test('codes never clash', () => { assert.equal(new Set(Array.from({ length: 9261 }, (_, i) => codeFor(i + 1))).size, 9261); });

test('groups near-identical photos and leaves the rest apart', async () => {
  const files = [[10, 0, 0], [10, 0.2, 14], [11, 0.5, 0], [12, 1, 0], [12, 1.2, -10], [10, 30, 0]];
  const items = [];
  for (const [i, [seed, minute, shift]] of files.entries()) { const p = await read(await photo(join(home, `g${i}.jpg`), { seed, minute, shift })); items.push({ id: p.id, taken: p.taken, path: previewPath(p.id) }); }
  // The last one looks like the first, but was taken half an hour later.
  assert.deepEqual(await groupPhotos(items, 2), [[0, 1], [2], [3, 4], [5]]);
});

test('a chain of small changes does not pull different photos together', () => {
  const pairs = [[0, 1], [1, 2], [2, 3], [3, 4]].map(([i, j]) => ({ i, j, same: true }));
  assert.ok(formGroups(5, pairs).every((g) => g.length < 4));
});

test('lines up a moved and zoomed frame despite wrong matches', () => {
  const from = Array.from({ length: 40 }, (_, i) => [(i * 37) % 600, (i * 91) % 400]), to = from.map(([x, y], i) => (i % 4 ? [1.1 * x + 20, 1.1 * y - 5] : [(i * 53) % 600, (i * 17) % 400]));
  const m = lineUp(from, to);
  assert.ok(m.inliers >= 30); assert.ok(Math.abs(m.a - 1.1) < 0.01);
});

const at = (id: number, minute: number, where?: [number, number]) => ({ id, taken: minute * 60, lat: where?.[0] ?? null, lon: where?.[1] ?? null });
const A: [number, number] = [48.8584, 2.2945], B: [number, number] = [48.8676, 2.2956], ids = (o: { ids: number[] }[]) => o.map((x) => x.ids);
test('outings: no GPS at all splits on long gaps', () => assert.deepEqual(ids(findOutings([at(1, 0), at(2, 40), at(3, 86), at(4, 90)])), [[1, 2], [3, 4]]));
test('outings: a photo with no GPS stays with its outing', () => assert.deepEqual(ids(findOutings([at(1, 0, A), at(2, 5), at(3, 9, A)])), [[1, 2, 3]]));
test('outings: two places with no gap are split by GPS', () => { const o = findOutings([at(1, 0, A), at(2, 5, A), at(3, 25, B), at(4, 30, B)]); assert.deepEqual(ids(o), [[1, 2], [3, 4]]); assert.equal(o[1].source, 'gps'); });
test('outings: a return on another day is suggested', () => assert.equal(findOutings([at(1, 0, A), at(2, 1440, A)])[1].maybeSameAs, 1));
test('outings: a photo with no time joins the one before', () => assert.deepEqual(ids(findOutings([at(1, 0), { ...at(2, 0), taken: null }, at(3, 5)])), [[1, 2, 3]]));

test('marking covers every scene, and every photo has a place in the order', () => {
  const shots = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, scene: `s${i % 12}`, note: { interest: i % 10, craft: 5, clear_failure: false } })) as any[], m = markingOrder(shots, 30);
  assert.equal(m.order.length, 60); assert.ok(m.ask >= 12);
  assert.equal(m.ask, 30); assert.equal(markingOrder(shots.slice(0, 20), 30).ask, 20); // never fewer than Claude needs, never more than there are
  const many = (scenes: number) => markingOrder(Array.from({ length: 400 }, (_, i) => ({ id: i + 1, scene: `s${i % scenes}`, note: null })) as any[]).ask;
  assert.equal(many(60), 126); assert.equal(many(300), 126); // one number, also with more scenes than that
  assert.equal(new Set(m.order.slice(0, m.ask).map((id) => shots[id - 1].scene)).size, 12);
});
