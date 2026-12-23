import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, beforeEach, test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import './helpers.ts';
const { openDb } = await import('../src/db.ts');
const { paths } = await import('../src/config.ts');
const { fold, Gazetteer, typos } = await import('../src/gazetteer.ts');
const { Log } = await import('../src/log.ts');

/** A zip with one text file in it, as GeoNames sends them. */
function zip(name: string, text: string): Buffer {
  const raw = Buffer.from(text), body = deflateRawSync(raw), n = Buffer.from(name), local = Buffer.alloc(30), dir = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26);
  dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(body.length, 20); dir.writeUInt32LE(raw.length, 24); dir.writeUInt16LE(n.length, 28);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + body.length, 16);
  return Buffer.concat([local, n, body, dir, n, end]);
}
let id = 0;
const row = (name: string, code: string, lat: number, lon: number, country = 'PT', pop = 0, others = '') => [++id, name, name.normalize('NFD').replace(/\p{M}/gu, ''), others, lat, lon, code[0], code, country, '', '', '', '', '', pop, '', '', '', ''].join('\t');
// Made up, in and around a made-up spot in Lisbon.
const files: Record<string, Buffer> = {
  '/cities500.zip': zip('cities500.txt', [row('Lisbon', 'PPLC', 38.72, -9.14, 'PT', 500_000, 'Lisboa'), row('Porto', 'PPLA', 41.15, -8.61, 'PT', 240_000), row('Madrid', 'PPLC', 40.42, -3.7, 'ES', 3_000_000), row('Alfama', 'PPLX', 38.712, -9.13, 'PT', 5_000)].join('\n')),
  '/PT.zip': zip('PT.txt', [row('Alfama', 'PPLX', 38.712, -9.13, 'PT', 5_000), row('Castelo de São Jorge', 'CSTL', 38.7139, -9.1335, 'PT', 0, "St George's Castle,Castle of Saint George,a,b,c"), row('Capela Pequena', 'CH', 38.7125, -9.1302), row('Estrela Station', 'RSTN', 38.7135, -9.129), row('Hotel Alfama', 'HTL', 38.712, -9.13), row('Alfama', 'PPL', 41.2, -8.5), row('Ribeira', 'PPLX', 41.14, -8.61), row('Lisbon', 'PPLC', 38.72, -9.14, 'PT', 500_000)].join('\n')),
};
const asked: string[] = []; let broken = 0;
const web = createServer((q, r) => { asked.push(q.url!); if (broken) { broken--; r.writeHead(503); return void r.end(); } const f = files[q.url!]; r.writeHead(f ? 200 : 404); r.end(f); }).listen(0);
after(() => web.close());

const setUp = (spots: ([number, number] | null)[], names: string[] = []) => {
  const db = openDb(':memory:'), log = new Log('test', true), g = new Gazetteer(log, `http://127.0.0.1:${(web.address() as AddressInfo).port}`, 1);
  db.prepare("INSERT INTO run (id, name, folder) VALUES (1, 'A trip', '/x')").run();
  spots.forEach((p, i) => { const n = i + 1; db.prepare("INSERT INTO photo (id, name, taken, lat, lon, width, height, facts) VALUES (?,?,?,?,?,1,1,'{}')").run(`p${n}`, `P${n}`, n * 9999, p?.[0] ?? null, p?.[1] ?? null); db.prepare('INSERT INTO shot (id, lead_id) VALUES (?,?)').run(n, `p${n}`); db.prepare('INSERT INTO run_shot (run_id, shot_id, position) VALUES (1,?,?)').run(n, n); db.prepare('INSERT INTO outing (run_id, start_shot, name) VALUES (1,?,?)').run(n, names[i] ?? ''); });
  return { db, g };
};
beforeEach(() => { rmSync(paths.placeList(), { force: true }); asked.length = 0; });

test('places: spelling is compared without accents, capitals or gaps, and small slips count', () => {
  assert.equal(fold('São-Jorge '), fold('sao jorge')); assert.equal(typos('alfma', 'alfama', 2), 1); assert.equal(typos('aflama', 'alfama', 2), 1); assert.equal(typos('alf', 'alfama', 1), 0); assert.equal(typos('porto', 'alfama', 2), 3);
});

test('places: only whole country files are asked for, once, and the names around each outing are offered', async () => {
  const { db, g } = setUp([[38.7121, -9.1301], null]);
  assert.equal(g.state(db, 1).state, 'none'); assert.equal(g.offers(db, 1).size, 0); assert.deepEqual(g.find(db, 1, 1, 'alfama'), []);
  await Promise.all([g.get(db, 1), g.get(db, 1)]);
  assert.deepEqual(asked, ['/cities500.zip', '/PT.zip']); assert.equal(g.state(db, 1).state, 'ready'); await g.get(db, 1); assert.equal(asked.length, 2);
  const near = g.offers(db, 1).get(1)!.near; assert.deepEqual(near.map((x) => x.name).sort(), ['Alfama, Lisbon', 'Capela Pequena, Lisbon', 'Castelo de São Jorge, Lisbon', 'Estrela, Lisbon']);
  assert.ok(!near.some((x) => /Hotel/.test(x.name))); assert.deepEqual(near.slice(0, 2).map((x) => x.kind).sort(), ['area', 'castle']); assert.equal(g.offers(db, 1).has(2), false);
  // Typing: slips are forgiven, another language works, the close one comes first, and one of your own names beats the list.
  assert.equal(g.find(db, 1, 1, 'Aflama')[0].name, 'Alfama, Lisbon'); assert.equal(g.find(db, 1, 1, 'st georges')[0].name, 'Castelo de São Jorge, Lisbon'); assert.deepEqual(g.find(db, 1, 1, 'alfama').map((x) => x.name), ['Alfama, Lisbon']);
  assert.equal(g.find(db, 1, 1, 'alfama, por')[0].name, 'Alfama, Porto'); assert.deepEqual(g.find(db, 1, 1, 'zzzzzz'), []); assert.deepEqual(g.find(db, 1, 1, '"* OR'), []);
  db.prepare("UPDATE outing SET name = 'Alfama steps', confirmed = 1 WHERE start_shot = 2").run(); assert.equal(g.find(db, 1, 1, 'alfama')[0].name, 'Alfama steps');
  g.close();
});

test('places: a name that is almost a real one close by is questioned, and a right one is not', async () => {
  const { db, g } = setUp([[38.7121, -9.1301], [38.7121, -9.1301], [38.7121, -9.1301]], ['Alfoma, Lisbon', 'Alfama, Lisbon', 'Our favourite steps']); await g.get(db, 1);
  const o = g.offers(db, 1); assert.deepEqual([1, 2, 3].map((n) => o.get(n)!.meant), ['Alfama, Lisbon', null, null]);
  assert.ok(!o.get(2)!.near.some((x) => x.name === 'Alfama, Lisbon')); db.prepare('UPDATE outing SET confirmed = 1').run(); assert.deepEqual(g.offers(db, 1).get(2)!.near, []); g.close();
});

test('places: with no GPS the country comes from the names', async () => {
  const { db, g } = setUp([null], ['Ribeira, Porto']); await g.get(db, 1);
  assert.deepEqual(asked, ['/cities500.zip', '/PT.zip']); assert.equal(g.find(db, 1, 1, 'ribera')[0].name, 'Ribeira, Porto'); g.close();
});

test('places: a busy site is tried again, a failure leaves no half list, and the next try works', async () => {
  const { db, g } = setUp([[38.7121, -9.1301]]);
  broken = 9; await g.get(db, 1); assert.equal(asked.length, 3); assert.match(g.state(db, 1).problem, /503/); assert.equal(existsSync(paths.placeList()), false);
  broken = 1; const pt = files['/PT.zip']; files['/PT.zip'] = pt.subarray(0, 200); await g.get(db, 1); assert.match(g.state(db, 1).problem, /did not arrive whole/); assert.equal(existsSync(`${paths.placeList()}.new`), false);
  files['/PT.zip'] = pt; asked.length = 0; await g.get(db, 1); assert.deepEqual([asked, g.state(db, 1).state], [['/PT.zip'], 'ready']); g.close();
});
