import { home, photo } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import sharp from 'sharp';
import type { Ask } from '../src/claude.ts';
const { brief, Chat } = await import('../src/chat.ts');
const { Halted, PlanLimit } = await import('../src/claude.ts');
const { config, paths } = await import('../src/config.ts');
const { getRun, openDb, runShots } = await import('../src/db.ts');
const { codeFor } = await import('../src/images.ts');
const { Log } = await import('../src/log.ts');
const { act, pickerState, rev } = await import('../src/picker.ts');
const { filmPath, keepFilm } = await import('../src/previews.ts');
const { serve } = await import('../src/server.ts');
const { prepare } = await import('../src/stages/prepare.ts');

const db = openDb(), log = new Log('test', true), folder = join(home, 'photos'); mkdirSync(folder);
for (let i = 0; i < 5; i++) await photo(join(folder, `SECRET${i}.jpg`), { seed: 40 + i * 9, minute: i * 70, lat: 10.5, lon: 20.5 });
const trip = await prepare(db, log, folder, 'A trip'), run = () => getRun(db, String(trip)), shots = runShots(db, trip);
const detail = JSON.stringify({ films: [], fixes: [], lookInWords: '', pack: '', same: 'all round' }), propose = (title: string) => Number(db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?, ?, 'shape', 1, 0, ?)").run(trip, title, detail).lastInsertRowid);
const circles = propose('Circles'), rain = propose('Rain'), hidden = propose('Never picked');
for (const p of [circles, rain]) for (const s of shots) db.prepare('INSERT INTO fit VALUES (?,?,9)').run(p, s.id);
const LOOKS = [['A', 'Warm One', 'X Negative - Pro'], ['B', 'Cold One', 'X Slide - Pro'], ['C', 'Unmade One', 'X Slide - Pro']]; LOOKS.forEach((l, i) => db.prepare('INSERT INTO look (id, name, grp, position) VALUES (?,?,?,?)').run(...l, i));
const picture = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#865' } }).jpeg().toBuffer();
for (const { lead } of shots) for (const id of ['base', 'A', 'B']) {
  mkdirSync(dirname(filmPath(lead, id)), { recursive: true }); writeFileSync(filmPath(lead, id), picture);
  if (id === 'base') db.prepare("INSERT INTO film_base (photo_id, base) VALUES (?, '{}')").run(lead); else db.prepare("INSERT INTO film_render (photo_id, look_id, problem) VALUES (?, ?, '')").run(lead, id);
}
for (const p of [circles, rain]) { act(db, { do: 'pick', proposal: p }, rev(db)); const album = pickerState(db, trip).proposals.find((x) => x.id === p)!.album!.id; for (const s of shots.slice(0, 3)) act(db, { do: 'add', album, shot: s.id }, rev(db)); act(db, { do: 'film', album, film: 'Warm One' }, rev(db)); }
keepFilm(db, rain, 'B', true); keepFilm(db, circles, 'B', true); keepFilm(db, circles, 'B', false);

const nothing = { films: [], photos: [], albums: [] }, say = (text: string, show = {}) => ({ look: [], say: text, show: { ...nothing, ...show } }), look = (...l: object[]) => ({ look: l.map((x) => ({ album: 0, films: [], ...x })), say: '', show: nothing });
/** Stands in for Claude, and keeps what it was asked. An answer the real check would refuse fails here too. */
function pretend(...answers: (object | Error)[]) {
  const asked: Ask<any>[] = [];
  return { asked, ask: async (q: Ask<any>): Promise<any> => { asked.push(q); const a = answers[asked.length - 1]; if (!a) return new Promise((_, no) => q.signal!.addEventListener('abort', () => no(new Halted('chat: stopped')))); if (a instanceof Error) throw a; const wrong = q.check?.(a); if (wrong) throw new Error(`chat: ${wrong}`); return a; } };
}
const quiet = async (c: InstanceType<typeof Chat>) => { for (let i = 0; c.busy && i < 400; i++) await new Promise((r) => setTimeout(r, 5)); assert.equal(c.busy, false); return c.state(trip); };
const fresh = () => { db.prepare('DELETE FROM chat').run(); };

test('chat: what Claude is told about the trip', () => {
  const said = brief(db, run());
  assert.match(said, new RegExp(`Album ${rain}, "Rain"`)); assert.match(said, /Shortlist: Cold One/); assert.match(said, /Set aside[^:]*: Cold One/); assert.match(said, /The same film is on more than one album: Warm One on "Circles" and "Rain"/);
  assert.match(said, /Unmade One/); assert.match(said, /2 of 3 films are made/);
  assert.doesNotMatch(said, /SECRET|\.jpg|2020|10\.5|20\.5/); // no file names, dates or positions
});

test("chat: Claude's own themes stay hidden here too until you wrote yours", () => {
  assert.doesNotMatch(brief(db, run()), /Never picked/); assert.match(brief(db, run()), /don't suggest themes/);
  db.prepare("UPDATE run SET stages = json_set(stages, '$.suggest', 'x')").run(); const open = brief(db, run());
  assert.equal(/Never picked/.test(open), !/don't suggest themes/.test(open));
});

test('chat: it looks at previews before it answers, and what it shows can be pressed', async () => {
  fresh(); const c = pretend(look({ what: 'films', album: circles, films: ['Warm One', 'Unmade One', 'No Such Film'] }, { what: 'films', album: rain, films: ['cold one'] }), say('Try Cold One on Rain.', { films: [{ album: rain, film: 'Cold One' }, { album: 999, film: 'Cold One' }], photos: [codeFor(shots[1].id), 'QQQ'], albums: [circles, 999] })), chat = new Chat(db, c), was = JSON.stringify(pickerState(db, trip));
  chat.ask(run(), 'Two albums look the same. Something I liked before?', { page: 'films', album: circles, film: 'A', other: 1 }); assert.ok(chat.state(trip).doing);
  assert.throws(() => chat.ask(run(), 'And?', {}), /still answering/);
  const s = await quiet(chat); assert.equal(s.lines.length, 2); assert.equal(s.doing, null);
  assert.deepEqual(s.lines[1].show, { films: [{ album: rain, look: 'B' }], photos: [shots[1].id], albums: [circles] });
  assert.match(c.asked[0].text, /on Compare films, album \d+ "Circles", with Warm One in view/); assert.deepEqual(c.asked[0].pictures, []);
  assert.equal(c.asked[1].pictures!.length, 4); assert.match(c.asked[1].text, /Unmade One: no preview of it here yet/); assert.match(c.asked[1].text, /No Such Film: not in their pack/);
  assert.equal(c.asked[1].folder, join(paths.chats(), String(trip))); assert.equal(JSON.stringify(pickerState(db, trip)), was); // it only reads
  const next = pretend(say('Yes.')), again = new Chat(db, next); again.ask(run(), 'Sure?', { page: 'nonsense' }); await quiet(again);
  assert.match(next.asked[0].text, /Two albums look the same/); assert.match(next.asked[0].text, /You showed: Cold One on "Rain"/);
});

test('chat: photos of an album, the ones left out, and it has to answer in the end', async () => {
  fresh(); const more = look({ what: 'could-fit', album: circles }), c = pretend(look({ what: 'album', album: circles }), more, say('That is all.')), chat = new Chat(db, c); chat.ask(run(), 'What is missing?', {}); await quiet(chat);
  assert.equal(c.asked[1].pictures!.length, 3); assert.equal(c.asked[2].pictures!.length, 5); assert.match(c.asked[2].text, /You have seen enough/); assert.equal(c.asked[2].check!(more), 'the answer was empty');
  assert.match(c.asked[2].check!(say('x', { films: [{ album: rain, film: 'Made Up' }] }))!, /no film called Made Up/);
});

test('chat: the plan limit is said plainly, and asking again keeps the question', async () => {
  fresh(); const chat = new Chat(db, pretend(new PlanLimit('limit'), say('Back.'))); chat.ask(run(), 'Hello?', {});
  assert.match((await quiet(chat)).lines[0].problem, /allowance is used up/); chat.again(run()); const s = await quiet(chat);
  assert.deepEqual(s.lines.map((l) => [l.who, l.text, l.problem]), [['you', 'Hello?', ''], ['claude', 'Back.', '']]); assert.throws(() => chat.again(run()), /nothing to ask again/);
});

test('chat: stop, start over and undo, a restart, and what is refused', async () => {
  fresh(); const chat = new Chat(db, pretend()); chat.ask(run(), 'Long one', {}); await chat.stop(trip); assert.equal(chat.busy, false); assert.equal(chat.state(trip).lines[0].problem, 'Stopped.');
  await chat.clear(trip); assert.deepEqual(chat.state(trip).lines, []); chat.restore(trip); assert.equal(chat.state(trip).lines.length, 1);
  db.prepare("UPDATE chat SET problem = ''").run(); assert.match(new Chat(db, pretend()).state(trip).lines[0].problem, /cut off/);
  assert.throws(() => chat.ask(run(), '  ', {}), /question first/); assert.throws(() => chat.ask(run(), 'x'.repeat(config.chat.longest + 1), {}), /Keep it under/);
});

test('chat: over the page, beside a running step, and gone for a trip that is not there', async () => {
  fresh(); const s = await serve(db, log, 0, undefined, undefined, undefined, undefined, pretend(say('Hi.'))), at = `http://127.0.0.1:${(s.address() as AddressInfo).port}/api/chat`; after(() => { s.closeAllConnections(); s.close(); });
  const post = (b: object) => fetch(at, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip, ...b }) }), get = async (id = trip) => (await fetch(`${at}?trip=${id}`)).json() as Promise<any>;
  assert.equal((await post({ do: 'ask', text: 'Hello', spot: { page: 'upload' } })).status, 200);
  for (let i = 0; (await get()).doing && i < 200; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal((await get()).lines[1].text, 'Hi.'); assert.deepEqual((await get(999)).lines, []); assert.notEqual((await post({ do: 'dance' })).status, 200);
});
