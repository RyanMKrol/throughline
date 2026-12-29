import { failure, fakeClaude, home, photo, reply } from './helpers.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { promisify } from 'node:util';
const { config } = await import('../src/config.ts');
const { Claude, PlanLimit } = await import('../src/claude.ts');
const { getRun, openDb, runShots } = await import('../src/db.ts');
const { copies, exportAlbum, planExport } = await import('../src/export.ts');
const { addDirection, addTheme, compare, directions, gate, renameTheme, titleOf } = await import('../src/ideas.ts');
const { importAnswers } = await import('../src/import.ts');
const { Log } = await import('../src/log.ts');
const { act, pickerState, rev, setVerdict, ungathered } = await import('../src/picker.ts');
const { editPlace, readOutings } = await import('../src/places.ts');
const { serve } = await import('../src/server.ts');
const { gather } = await import('../src/stages/gather.ts');
const { look } = await import('../src/stages/look.ts');
const { prepare } = await import('../src/stages/prepare.ts');
const { readVerdicts, steer, suggest, verdictText } = await import('../src/stages/suggest.ts');

const folder = join(home, 'trip'), db = openDb(), log = new Log('test', true), out = join(home, 'out');
mkdirSync(folder);
for (let i = 0; i < 44; i++) await photo(join(folder, `P${String(i).padStart(3, '0')}.jpg`), { seed: 100 + i, minute: i < 22 ? i * 2 : 200 + i * 2 });
await photo(join(folder, 'P000b.jpg'), { seed: 100, minute: 0.1, shift: 8 }); // near-identical to P000
writeFileSync(join(folder, 'broken.jpg'), 'not a photo');
const before = readdirSync(folder).map((f) => [f, statSync(join(folder, f)).mtimeMs]);
let run = 0;

test('prepare: groups, splits into outings, skips one broken file', async () => {
  run = await prepare(db, log, folder, 'trip');
  assert.equal(runShots(db, run).length, 44); assert.equal(readOutings(db, run).length, 2);
});

test('look: stops at the plan limit, then carries on without repeating a finished call', async () => {
  const limited = fakeClaude((kind, n) => (kind === 'notes' && n === 3 ? { stdout: failure("You've reached your usage limit") } : undefined));
  await assert.rejects(look(db, log, new Claude(log, limited.send), run), PlanLimit);
  const again = fakeClaude(); await look(db, log, new Claude(log, again.send), run);
  assert.deepEqual(again.asked, ['notes', 'scenes', 'places']);
  assert.equal(runShots(db, run).find((s) => s.name.startsWith('P000'))!.name, 'P000b'); // Claude chose B
  assert.equal(readOutings(db, run)[0].name, 'Place 0, Town');
});

test('a corrected place survives another prepare', async () => {
  const [a, b] = readOutings(db, run); editPlace(db, run, { do: 'name', start: a.start, name: 'My place' }); editPlace(db, run, { do: 'split', at: a.shots[4] }); editPlace(db, run, { do: 'same', start: b.start, as: a.start });
  await prepare(db, log, folder, 'trip');
  assert.deepEqual(readOutings(db, run).map((o) => o.name), ['My place', '', 'My place']);
  editPlace(db, run, { do: 'join', start: a.shots[4] }); assert.equal(readOutings(db, run).length, 2);
  assert.throws(() => editPlace(db, run, { do: 'join', start: a.start }), /nothing before/);
});

test('suggest: needs marks, then saves albums that passed and ones that did not', async () => {
  await assert.rejects(suggest(db, log, new Claude(log, fakeClaude().send), run), /Mark at least 30/);
  const r = importAnswers(db, run, { marks: Object.fromEntries([...Array(32)].map((_, i) => [`p${String(i).padStart(3, '0')}`, 'yes' as const]).concat([['nope', 'no']])), places: [] });
  assert.equal(r.marks, 32); assert.deepEqual(r.notFound, ['nope']);
  // The second album can't be checked. The first is still saved, and the next run gets both.
  const flaky = fakeClaude((kind) => (kind === 'check' && flaky.asked.filter((k) => k === 'check').length > 1 ? { stdout: failure('something odd') } : undefined));
  await suggest(db, log, new Claude(log, flaky.send), run); assert.equal(pickerState(db, run).proposals.length, 1);
  await suggest(db, log, new Claude(log, fakeClaude().send), run);
  const [bright, dull] = pickerState(db, run).proposals;
  assert.equal(bright.title, 'Bright'); assert.ok(bright.passed); assert.equal(bright.members.length, 6); assert.equal(bright.spares.length, 3);
  assert.equal(dull.passed, false); assert.match(dull.detail.failedWhy, /too alike/); assert.match(bright.detail.films[0].reason, /^warm like P\d+b?$/); assert.match(bright.detail.weakest, /^P\d+b? is soft$/);
});

test('verdicts: a no clears the album and is never offered again, and the next suggestions hear what you said', async () => {
  const [bright, dull] = pickerState(db, run).proposals;
  assert.equal(verdictText([], runShots(db, run)), '');
  setVerdict(db, bright.id, 'no', ''); assert.equal(pickerState(db, run).proposals.find((p) => p.id === bright.id)!.cleared, true);
  await suggest(db, log, new Claude(log, fakeClaude().send), run);
  assert.equal(pickerState(db, run).proposals.filter((p) => p.title === 'Bright').length, 1);
  // Nearly right: a changed version may sit next to it, but not the very same photos.
  setVerdict(db, bright.id, 'nearly', 'more like P003'); setVerdict(db, dull.id, '', '');
  assert.equal(pickerState(db, run).proposals.find((p) => p.id === bright.id)!.cleared, false);
  const text = verdictText(readVerdicts(db, run), runShots(db, run)); assert.match(text, /NEARLY: "Bright"\. one\.? ?Photos: [A-Z, ]+\. They wrote: "more like [A-Z]{3}"/);
  await suggest(db, log, new Claude(log, fakeClaude().send), run);
  assert.equal(pickerState(db, run).proposals.filter((p) => p.title === 'Bright').length, 1);
  setVerdict(db, bright.id, '', '');
});

test('gather: finds more photos for a picked theme, once', async () => {
  const p = pickerState(db, run).proposals[0]; act(db, { do: 'pick', proposal: p.id }, rev(db));
  const claude = fakeClaude(); await gather(db, log, new Claude(log, claude.send), run); await gather(db, log, new Claude(log, claude.send), run);
  assert.deepEqual(claude.asked, ['fits']);
  const a = pickerState(db, run).proposals.find((x) => x.id === p.id)!.album!; assert.ok(a.gathered); assert.ok(a.strong.length > p.members.length + 3); assert.ok(a.loose.length > 0); assert.deepEqual(a.shots, []);
  for (const s of [...p.members.slice(0, 5), a.strong.find((x) => !p.members.includes(x))!]) act(db, { do: 'add', album: a.id, shot: s }, rev(db));
  assert.doesNotMatch(verdictText(readVerdicts(db, run), []), /BUILT/); act(db, { do: 'narrowed', album: a.id }, rev(db)); // candidates say little about what you want
  assert.match(verdictText(readVerdicts(db, run), []), /BUILT: "Bright"\..* They built it from: thing [A-Z]{3}; .* They passed over: thing/);
});

test('another run keeps a picked album, and may use its photos again', async () => {
  const p = pickerState(db, run).proposals.find((x) => x.album)!, asked = fakeClaude();
  await suggest(db, log, new Claude(log, asked.send), run);
  const now = pickerState(db, run).proposals, mine = now.find((x) => x.id === p.id)!;
  assert.equal(mine.state, 'picked'); assert.deepEqual(mine.album!.shots, p.album!.shots); assert.ok(now.length > 1);
});

test('your own theme: kept in your words, filled by Claude, and left alone by the next suggestions', async () => {
  const words = 'Quiet corners. Nobody in them, a bit lonely.', id = addTheme(db, run, `  ${words} `), see = () => pickerState(db, run).proposals.find((p) => p.id === id)!;
  assert.equal(see().title, 'Quiet corners'); assert.equal(see().detail.same, words); assert.equal(see().gathered, false); assert.deepEqual(see().examples, []);
  assert.throws(() => addTheme(db, run, 'quiet corners, nobody in them; a bit LONELY'), /already have/); assert.throws(() => addTheme(db, run, ' ... '), /few words/);
  assert.ok(titleOf('one two three '.repeat(12)).length <= 60);
  // It is looked for without being picked, its photos stand for it, and nothing is chosen.
  const claude = fakeClaude(); await gather(db, log, new Claude(log, claude.send), run); assert.deepEqual(claude.asked, ['fits']); assert.equal(see().title, 'Lonely corners'); assert.equal(see().detail.same, words); // its title comes with the photos, in the same question
  assert.ok(see().gathered); assert.equal(see().examples.length, 6); assert.ok(see().fitting > 6); assert.equal(see().album, null);
  assert.equal(verdictText(readVerdicts(db, run), []).includes('Quiet corners'), false);
  await suggest(db, log, new Claude(log, fakeClaude().send), run); assert.ok(see().gathered);
  // A title you gave is never changed, also not one typed while Claude was looking, or the first words themselves.
  const again = async () => { db.prepare('DELETE FROM gathered WHERE proposal_id = ?').run(id); const c = fakeClaude(); await gather(db, log, new Claude(log, c.send), run); return c.asked; };
  renameTheme(db, run, id, 'Mine'); assert.deepEqual(await again(), []); assert.equal(see().title, 'Mine'); /* the answer was kept, so nothing is asked */ renameTheme(db, run, id, 'Quiet corners'); await again(); assert.equal(see().title, 'Quiet corners');
  // One from before Claude gave titles gets one without looking at a photo, once. Short words are their own title.
  db.prepare("UPDATE proposal SET detail = json_remove(detail, '$.named') WHERE id = ?").run(id); const short = addTheme(db, run, 'red doors'); db.prepare('INSERT INTO gathered (proposal_id) VALUES (?)').run(short);
  for (const asked of [['title'], []]) { const c = fakeClaude(); await gather(db, log, new Claude(log, c.send), run); assert.deepEqual(c.asked, asked); assert.equal(see().title, 'A working title'); }
  assert.equal(pickerState(db, run).proposals.find((p) => p.id === short)!.title, 'Red doors'); db.prepare('DELETE FROM gathered WHERE proposal_id = ?').run(short); db.prepare('DELETE FROM proposal WHERE id = ?').run(short);
  // Put away, it is not looked for again.
  setVerdict(db, id, 'no', ''); assert.ok(see().cleared); db.prepare('DELETE FROM gathered WHERE proposal_id = ?').run(id);
  const quiet = fakeClaude(); await gather(db, log, new Claude(log, quiet.send), run); assert.deepEqual(quiet.asked, []);
});

test('your own theme: the command the pages run gives a long one its title, also when its photos are already found', async () => {
  const id = addTheme(db, run, 'I think something with a lot of empty chairs in it would be good'), title = () => (db.prepare('SELECT title FROM proposal WHERE id = ?').get(id) as { title: string }).title;
  const bin = join(home, 'bin', 'claude'); mkdirSync(join(home, 'bin')); writeFileSync(bin, `#!${process.execPath}\nprocess.stdin.resume().on('end', () => process.stdout.write(${JSON.stringify(reply({ title: 'Empty chairs' }))}));\n`, { mode: 0o755 });
  const command = (...more: string[]) => promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'gather', '--trip', String(run), ...more], { env: { ...process.env, PATH: `${join(home, 'bin')}:${process.env.PATH}` } }).then((r) => r.stdout);
  for (const p of ungathered(db, run)) db.prepare('INSERT INTO gathered (proposal_id) VALUES (?)').run(p.id);
  assert.match(await command(), /short title for 1 theme you wrote/); assert.match(title(), /^I think/); // the plan alone changes nothing
  await command('--go'); assert.equal(title(), 'Empty chairs'); assert.match(await command('--go'), /already looked/);
  db.prepare('DELETE FROM gathered WHERE proposal_id = ?').run(id); db.prepare('DELETE FROM proposal WHERE id = ?').run(id);
});

test('a direction: adds checked themes to the ones you have, and says when there were none', async () => {
  const before = pickerState(db, run).proposals.map((p) => p.id), go = () => steer(db, log, new Claude(log, fakeClaude().send), run);
  addDirection(db, run, 'something calmer'); assert.throws(() => addDirection(db, run, 'Something calmer!'), /already going/);
  await go(); const now = pickerState(db, run).proposals; assert.ok(before.every((id) => now.some((p) => p.id === id)));
  assert.deepEqual(now.filter((p) => p.axis === 'asked').map((p) => [p.title, p.detail.asked]), [['Asked', 'something calmer']]);
  addDirection(db, run, 'nothing at all'); await go(); assert.deepEqual(directions(db, run).map((d) => d.found), [1, 0]);
  await suggest(db, log, new Claude(log, fakeClaude().send), run); assert.ok(pickerState(db, run).proposals.some((p) => p.title === 'Asked'));
});

test('your ideas come first: Claude\'s themes are not even sent until you have written three', async () => {
  const stages = (x: object) => db.prepare('UPDATE run SET stages = ? WHERE id = ?').run(JSON.stringify(x), run), was = JSON.parse(getRun(db, 'trip').stages);
  assert.ok(was.suggest.earn); assert.equal(gate(db, run).hidden, true);
  stages({ ...was, suggest: { at: 'x' } }); assert.equal(gate(db, run).hidden, false); await suggest(db, log, new Claude(log, fakeClaude().send), run); assert.equal(gate(db, run).hidden, false); // a trip from before this
  stages(was); assert.equal(gate(db, run).have, 1);
  const s = await serve(db, log, 0), state = async () => (await fetch(`http://127.0.0.1:${(s.address() as { port: number }).port}/api/state`)).text();
  try {
    assert.ok(!/Dull|Asked/.test(await state())); /* Bright was picked, so it stays */ assert.match(await state(), /Quiet corners/);
    const id = addTheme(db, run, 'red things'); setVerdict(db, id, 'post', 'love it');
    assert.equal(verdictText(readVerdicts(db, run), []).includes('love it'), false); assert.ok(!/Dull|Asked/.test(await state()));
    addTheme(db, run, 'one more'); // the third shows them all, with nothing to press
    await gather(db, log, new Claude(log, fakeClaude().send), run); assert.match(await state(), /Dull/); assert.match(await state(), /Asked/);
    const said = verdictText(readVerdicts(db, run), []); assert.ok(said.includes('love it'));
    renameTheme(db, run, id, 'Scarlet'); assert.equal(verdictText(readVerdicts(db, run), []), said); assert.equal(ungathered(db, run).length, 0); // another title asks Claude nothing again
    const theirs = db.prepare("SELECT p.id FROM proposal p WHERE run_id = ? AND axis NOT IN ('own', 'asked') AND EXISTS (SELECT 1 FROM proposal_shot WHERE proposal_id = p.id AND role = 'member')").get(run) as { id: number };
    db.prepare('UPDATE fit SET score = 0 WHERE proposal_id = ?').run(id); assert.deepEqual(compare(db, run).find((x) => x.own === id)!.close, []);
    db.prepare("INSERT INTO fit (proposal_id, shot_id, score) SELECT ?, shot_id, 9 FROM proposal_shot WHERE proposal_id = ? AND role = 'member' ON CONFLICT DO UPDATE SET score = 9").run(id, theirs.id);
    const c = compare(db, run).find((x) => x.own === id)!; assert.ok(c.looked && c.close.some((x) => x.id === theirs.id && x.shared === x.of));
  } finally { s.closeAllConnections(); s.close(); }
});

test('12. a renamed original is recognised', async () => {
  const n = (db.prepare('SELECT COUNT(*) n FROM photo').get() as { n: number }).n;
  renameSync(join(folder, 'P001.jpg'), join(folder, 'holiday.jpg')); await prepare(db, log, folder, 'trip');
  assert.equal((db.prepare('SELECT COUNT(*) n FROM photo').get() as { n: number }).n, n); assert.equal(runShots(db, run).length, 44);
});

test('export: copies originals, never overwrites a stranger, and names a missing photo', async () => {
  const trip = getRun(db, 'trip'), one = async () => (await planExport(db, trip, out))[0];
  act(db, { do: 'film', album: pickerState(db, run).proposals.find((x) => x.album)!.album!.id, film: 'Kodak Portra 400' }, rev(db));
  let p = await one(); const how = async () => (await copies(db, trip, out)).get(p.id)!.state;
  assert.equal(await how(), 'none'); await exportAlbum(log, trip, p); assert.equal(await how(), 'done');
  assert.equal(readdirSync(p.dir).length, p.items.length + 3);
  for (const i of p.items) assert.deepEqual(readFileSync(join(p.dir, i.files[0].to)), readFileSync(i.files[0].path));
  assert.match(readFileSync(join(p.dir, 'recipe.md'), 'utf8'), /## Film: Kodak Portra 400[\s\S]*\| \+0\.3 \| −200 K \|/);
  // Once the album has a shape, the folder says how to crop, and a moved crop makes the copy out of date. The originals stay whole.
  assert.ok(!/Crop/.test(readFileSync(join(p.dir, 'recipe.md'), 'utf8'))); act(db, { do: 'shape', album: p.id, shape: 'portrait' }, rev(db)); assert.equal(await how(), 'old'); const plain = readFileSync(join(p.dir, 'contact-sheet.html'));
  act(db, { do: 'crop', album: p.id, shot: p.items[0].shot, at: 0 }, rev(db)); p = await one(); await exportAlbum(log, trip, p); assert.equal(await how(), 'done'); assert.match(readFileSync(join(p.dir, 'recipe.md'), 'utf8'), /## Shape: portrait, 3:4[\s\S]*\| Also \| Crop \|\n[\s\S]*3:4, right at the left. Keeps 50% \|\n.*in the middle/);
  assert.notDeepEqual(readFileSync(join(p.dir, 'contact-sheet.html')), plain); for (const i of p.items) assert.deepEqual(readFileSync(join(p.dir, i.files[0].to)), readFileSync(i.files[0].path)); act(db, { do: 'crop', album: p.id, shot: p.items[0].shot, at: .3 }, rev(db)); assert.equal(await how(), 'old'); await exportAlbum(log, trip, await one());
  // A new order renames our copies and leaves nothing behind.
  const a = pickerState(db, run).proposals.find((x) => x.album)!.album!; act(db, { do: 'order', album: a.id, shots: [...a.shots].reverse() }, rev(db)); assert.equal(await how(), 'old');
  p = await one(); await exportAlbum(log, trip, p); assert.equal(readdirSync(p.dir).length, p.items.length + 3);
  // Another title keeps the folder it has, and the next copy moves it. Nothing is left under the old name.
  const row = () => db.prepare('SELECT proposal_id id FROM album WHERE id = ?').get(p.id) as { id: number }, axis = (db.prepare('SELECT axis FROM proposal WHERE id = ?').get(row().id) as { axis: string }).axis, was = p, put = (x: string) => db.prepare('UPDATE proposal SET axis = ? WHERE id = ?').run(x, row().id);
  assert.throws(() => renameTheme(db, run, row().id, 'Mine now'), /yourself/); put('own'); assert.throws(() => renameTheme(db, run, row().id, '  '), /title/); renameTheme(db, run, row().id, 'A new  title'); assert.equal(await how(), 'old');
  p = await one(); assert.equal(p.dir, was.dir); await exportAlbum(log, trip, p); assert.equal(await how(), 'done'); p = await one(); assert.equal(p.dir, join(out, 'A new title')); assert.ok(!existsSync(was.dir)); assert.equal(readdirSync(p.dir).length, p.items.length + 3);
  renameTheme(db, run, row().id, was.title); put(axis); await exportAlbum(log, trip, await one()); p = await one(); assert.equal(p.dir, was.dir); assert.equal(await how(), 'done');
  // Our own copy, edited since: refuse rather than lose the work.
  writeFileSync(join(p.dir, p.items[0].files[0].to), 'edited'); act(db, { do: 'order', album: a.id, shots: a.shots }, rev(db));
  await assert.rejects(exportAlbum(log, trip, await one()), /was changed after it was exported/); assert.equal(readFileSync(join(p.dir, p.items[0].files[0].to), 'utf8'), 'edited');
  // A folder we did not make gets a neighbour, not our files.
  rmSync(p.dir, { recursive: true }); mkdirSync(p.dir); writeFileSync(join(p.dir, 'mine.txt'), 'x'); p = await one(); assert.match(p.dir, / 2$/);
  renameSync(p.items[0].files[0].path, join(home, 'gone.jpg')); await assert.rejects(exportAlbum(log, trip, await one()), /is missing/); assert.ok(!existsSync(p.dir));
  renameSync(join(home, 'gone.jpg'), p.items[0].files[0].path);
});

test('the pages answer only to this Mac and their own requests', async () => {
  const s = await serve(db, log, 0), port = (s.address() as { port: number }).port; after(() => s.close());
  const get = (path: string, o: { method?: string; headers?: Record<string, string>; body?: string } = {}) => new Promise<{ code: number; type: string; body: string }>((ok, no) => { const r = request({ port, host: '127.0.0.1', path, method: o.method, headers: { host: `localhost:${port}`, ...o.headers }, agent: false }, (x) => { let b = ''; x.on('data', (d) => { b += d; }); x.on('end', () => ok({ code: x.statusCode!, type: String(x.headers['content-type']), body: b })); }); r.on('error', no); r.end(o.body); });
  assert.equal((await get('/')).code, 200); assert.equal((await get('/', { headers: { host: 'evil.example' } })).code, 403); assert.equal((await get('/../../package.json')).code, 404);
  const st = await get('/api/state'); assert.equal(st.code, 200); assert.ok(!/"lat"|"lon"/.test(st.body));
  // A new trip, started from the page, in a process of its own.
  const small = join(home, 'small'); mkdirSync(small); for (let i = 0; i < 3; i++) await photo(join(small, `S${i}.jpg`), { seed: 700 + i, minute: i });
  const send = async (what: string, body: object) => { const r = await get(`/api/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { code: r.code, ...JSON.parse(r.body) }; };
  assert.match((await send('folder', { folder: '/nowhere' })).error, /not a folder/); assert.equal((await send('folder', { folder: `'${small}'` })).name, 'small');
  assert.match((await send('new', { folder: small, name: 'TRIP' })).error, /already have a trip/);
  assert.equal((await send('new', { folder: small, name: '--go' })).job.state, 'running'); const waits = (await send('run', { trip: run, step: 'look' })).queue.asked.items; assert.deepEqual(waits.map((q: any) => [q.step, q.trip]), [['look', run]]); assert.deepEqual((await send('asked', { remove: waits[0].id })).queue.asked.items, []);
  let job; for (let i = 0; i < 200 && (job = JSON.parse((await get('/api/job')).body).job).state === 'running'; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(job.state, 'done', job.error); assert.ok(existsSync(join(job.logs, 'journal.jsonl')));
  const made = JSON.parse((await get('/api/trips')).body).trips[0]; assert.equal(made.name, '--go'); assert.equal(made.photos, 3); assert.equal((await get(`/frame/${made.covers[0]}/360`)).code, 200);
  assert.ok((await send('plan', { trip: made.id, step: 'export' })).problem);
  const shot = runShots(db, run)[0].id, mark = (headers: Record<string, string>) => get('/api/mark', { method: 'POST', headers, body: JSON.stringify({ trip: run, shot, mark: 'no' }) });
  assert.equal((await get(`/photo/${shot}/360`)).type, 'image/jpeg'); assert.equal((await get(`/photo/${shot}/99999`)).code, 404);
  assert.equal((await mark({ 'content-type': 'text/plain' })).code, 403); assert.equal((await mark({ 'content-type': 'application/json', origin: 'http://evil.example' })).code, 403);
  assert.equal((await mark({ 'content-type': 'application/json', origin: `http://localhost:${port}` })).code, 200); assert.equal(runShots(db, run)[0].mark, 'no');
  // One more address can be let in, and only that one, exactly as it was given.
  const away = { host: 'mac.example.ts.net:4850' }, json = { 'content-type': 'application/json' }; assert.equal((await get('/', { headers: away })).code, 403);
  Object.assign(config, { address: 'https://mac.example.ts.net:4850/' }); after(() => { Object.assign(config, { address: '' }); });
  assert.equal((await get('/', { headers: away })).code, 200); assert.equal((await get('/')).code, 200);
  for (const host of ['mac.example.ts.net', 'mac.example.ts.net:4851', 'other.example.ts.net:4850', 'evil.example']) assert.equal((await get('/', { headers: { host } })).code, 403, host);
  assert.equal((await mark({ ...json, ...away, origin: 'https://mac.example.ts.net:4850' })).code, 200);
  for (const origin of ['http://mac.example.ts.net:4850', 'https://evil.example', 'null']) assert.equal((await mark({ ...json, ...away, origin })).code, 403, origin);
});

test('the originals were never touched', () => { for (const [f, t] of before) if (existsSync(join(folder, f as string))) assert.equal(statSync(join(folder, f as string)).mtimeMs, t); });
