// Rehearses Clean up on a copy of a real trip, through the real Bin, and brings the trip back afterwards. Run from the root of a clone, on a Mac:
//   npx tsx test/rehearse-finish.mts <trip> <work folder>        shows the plan
//   npx tsx test/rehearse-finish.mts <trip> <work folder> --go   does it. A run that failed starts again in a new work folder
// Everything real is only read. While it works, macOS itself refuses any change to the real data folder and to Pictures.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import Database from 'better-sqlite3';
const [trip, dir] = process.argv.slice(2), go = process.argv.includes('--go'), MAC = process.env.REHEARSE_ANYWHERE !== '1';
if (!trip || !dir) throw new Error('Say which trip and which work folder.');
const W = resolve(dir), LIVE = join(homedir(), 'Library/Application Support/photo-album-picker'), PICTURES = join(homedir(), 'Pictures');
const HOME = join(W, 'data'), AGAIN = join(W, 'data-again'), FOLDER = join(W, 'Throughline'), TEST = 'TEST COPY', PLACE = join(FOLDER, TEST), RAWS = join(PLACE, `${TEST} originals`), ALBUMS = join(PLACE, 'Albums');
if ([LIVE, PICTURES].some((p) => W === p || W.startsWith(p + sep))) throw new Error('The work folder must be somewhere else.');
if (!go) { console.log(`Copies ${trip} to ${W}, runs Clean up there with the album copies too, so "${TEST} originals" and the "${TEST}" albums go to the real Bin. Then brings the trip back from its backup, and by putting the originals back.`); process.exit(0); }

if (!process.env.REHEARSE_INSIDE) { // starts itself again with the real folders locked
  if (existsSync(W)) throw new Error(`${W} is there already. Use a new work folder.`);
  mkdirSync(W, { recursive: true });
  const env = { ...process.env, REHEARSE_INSIDE: '1', ALBUMS_HOME: HOME, ALBUMS_FOLDER: FOLDER, ALBUMS_OLD_ALBUMS: join(W, 'old'), ALBUMS_LIGHTROOM: join(W, 'no-lightroom'), ALBUMS_CLAUDE_BIN: '/usr/bin/false', ALBUMS_PLACES_FROM: 'http://127.0.0.1:9' };
  const lock = `(version 1)(allow default)(deny file-write* ${[LIVE, PICTURES].map((p) => `(subpath ${JSON.stringify(realpathSync(p))})`).join(' ')})`, self = [process.execPath, '--import', 'tsx', ...process.argv.slice(1)];
  const r = MAC ? spawnSync('sandbox-exec', ['-p', lock, ...self], { env, stdio: 'inherit' }) : spawnSync(self[0], self.slice(1), { env, stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

const J = join(W, 'journal.jsonl'), L = join(W, 'log.txt'), wrong: string[] = [];
const say = (s: string) => { console.log(s); appendFileSync(L, `${new Date().toISOString()} ${s}\n`); }, note = (o: object) => appendFileSync(J, `${JSON.stringify({ at: new Date().toISOString(), ...o })}\n`);
const must = (ok: unknown, what: string) => { if (!ok) throw new Error(what); }, check = (ok: unknown, what: string) => { say(`  ${ok ? 'ok   ' : 'WRONG'} ${what}`); if (!ok) wrong.push(what); };
async function stage(name: string, work: () => unknown) {
  const t = Date.now(); say(`> ${name}`); note({ stage: name, event: 'start' });
  try { const r = await work(), secs = Math.round((Date.now() - t) / 100) / 10; note({ stage: name, event: 'done', secs, r }); say(`  done in ${secs} s${r === undefined ? '' : ` ${JSON.stringify(r)}`}`); }
  catch (e: any) { note({ stage: name, event: 'failed', error: String(e?.stack ?? e) }); note({ event: 'run ended', how: 'failed' }); say(`  FAILED ${name}: ${e?.stack ?? e}`); process.exit(1); }
}
const clone = (from: string, to: string) => execFileSync('cp', [MAC ? '-cR' : '-R', from, to]); // on a Mac this takes no space
const listing = (d: string) => (existsSync(d) ? execFileSync('find', [d, '-type', 'f', '-exec', 'stat', ...(MAC ? ['-f', '%N %z %m'] : ['-c', '%n %s %Y']), '{}', '+'], { encoding: 'utf8', maxBuffer: 1e9 }).split('\n').filter((l) => l && !l.includes('.DS_Store')).sort() : []);
const files = (d: string) => (existsSync(d) ? readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name !== '.DS_Store').length : 0);
note({ event: 'run started', trip });

const live = new Database(join(LIVE, 'albums.sqlite'), { readonly: true }), run = live.prepare('SELECT * FROM run WHERE name = ?').get(trip) as any; must(run, `There is no trip called ${trip}.`);
const realHome = JSON.parse(run.stages).export?.home as string | undefined, realPlace = resolve(run.folder, '..'), liveBefore = listing(realPlace); let shots = '';
const liveState = () => JSON.stringify(live.prepare('SELECT * FROM run').all()) + JSON.stringify(live.prepare('SELECT * FROM album_shot ORDER BY album_id, shot_id').all()) + JSON.stringify(live.prepare('SELECT * FROM album ORDER BY id').all());

await stage('check that the real folders are locked', () => {
  if (!MAC) return 'not on a Mac';
  for (const d of [LIVE, realPlace, run.folder]) { let refused = false; try { writeFileSync(join(d, 'rehearsal-must-not-write.tmp'), ''); } catch { refused = true; } must(refused, `${d} can be written to, so nothing was done.`); }
});
await stage('copy the trip', () => {
  shots = liveState(); mkdirSync(PLACE, { recursive: true }); clone(LIVE, HOME); for (const f of readdirSync(HOME)) if (/^albums\.sqlite/.test(f)) execFileSync('mv', [join(HOME, f), join(HOME, `old-${f}`)]);
  live.prepare('VACUUM INTO ?').run(join(HOME, 'albums.sqlite')); clone(run.folder, RAWS); if (realHome && existsSync(realHome)) clone(realHome, ALBUMS); else mkdirSync(ALBUMS);
  return { originals: files(RAWS), albumFiles: files(ALBUMS) };
});
await stage('point the copy at its own folders', () => {
  const d = new Database(join(HOME, 'albums.sqlite')), tables = (d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as any[]).map((t) => t.name as string);
  const swaps = [[run.folder, RAWS], ...(realHome ? [[realHome, ALBUMS]] : []), [LIVE, HOME]] as [string, string][];
  for (const t of tables) for (const c of (d.prepare(`PRAGMA table_info("${t}")`).all() as any[]).filter((c) => c.type === 'TEXT')) for (const [a, b] of swaps) d.prepare(`UPDATE "${t}" SET "${c.name}" = replace("${c.name}", ?, ?) WHERE instr("${c.name}", ?)`).run(a, b, a);
  d.prepare(`UPDATE album SET title = ? || title`).run(`${TEST} `); // so that nothing in the Bin looks like a real album
  // Whatever still names a place in the home folder has to be in the work folder.
  const home = homedir() + sep, left: string[] = [];
  for (const t of tables) for (const c of (d.prepare(`PRAGMA table_info("${t}")`).all() as any[]).filter((c) => c.type === 'TEXT')) for (const r of d.prepare(`SELECT "${c.name}" v FROM "${t}" WHERE instr("${c.name}", ?)`).all(home) as any[]) if (String(r.v).split(home).slice(1).some((p) => !(home + p).startsWith(W + sep))) left.push(`${t}.${c.name}`);
  must(!left.length, `These still point outside the work folder: ${[...new Set(left)].join(', ')}`); d.close();
});

const src = (f: string) => import(resolve('src', f)), { openDb, getRun } = await src('db.ts'), { planFinish } = await src('finish.ts'), { serve } = await src('server.ts'), { Log } = await src('log.ts'), { backupFor } = await src('backup.ts'), { config, paths } = await src('config.ts'), { previewPath } = await src('images.ts');
must(config.home === HOME && config.folder === FOLDER && config.lightroom.folder.startsWith(W), 'The tool is not looking at the work folder.');
// Every row as it stands, without the backup's own code. What Clean up itself changes, or a restore makes again, is left out.
const OUT: Record<string, string[] | true> = { look: true, film_queue: true, asked: true, film_render: true, film_unready: true, sqlite_sequence: true, photo_file: ['path'], run: ['folder'], album: ['upload', 'status'], film_ready: ['problem', 'on'], film_early: true };
function dump(d: any): Record<string, string> {
  return Object.fromEntries((d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as any[]).map((t) => t.name).filter((t) => OUT[t] !== true).map((t) => [t, (d.prepare(`SELECT * FROM "${t}"${t === 'event' ? ' WHERE undone = 0' : t === 'meta' ? " WHERE key = 'album-size'" : ''}`).all() as any[]).map((r) => {
    for (const c of (OUT[t] ?? []) as string[]) delete r[c];
    if (t === 'run') { const s = JSON.parse(r.stages); delete s.finish; delete s.trying; delete s.export; delete s.prepare; r.stages = JSON.stringify(Object.entries(s).sort()); }
    if (t === 'event') { const b = JSON.parse(r.before); for (const k of Object.keys(b)) b[k] = b[k].map((x: object) => JSON.stringify(Object.entries(x).sort())).sort(); r.before = Object.entries(b).sort(); } // in any order, as undo reads it
    return JSON.stringify(Object.entries(r).sort());
  }).sort().join('\n')]));
}
const same = (a: Record<string, string>, b: Record<string, string>) => Object.keys(a).filter((t) => a[t] !== b[t]);
const db = openDb(), id = getRun(db, trip).id, log = new Log('rehearse', true), server = await serve(db, log, 0), at = `http://127.0.0.1:${server.address().port}`;
const get = async (p: string) => (await fetch(`${at}${p}`)).json() as any, post = async (p: string, b: object) => { const r = await fetch(`${at}/api/${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip: id, ...b }) }); return { ok: r.ok, ...(await r.json() as any) }; };
/** Waits for the job the pages would show, and gives it back. */
async function ended(step: string): Promise<any> {
  for (;;) { await new Promise((ok) => setTimeout(ok, 500)); const s = await get(`/api/job?trip=${id}`), j = step === 'export' ? s.copy : s.job; if (j?.step === step && j.state !== 'running') return j; }
}
const albums = () => readdirSync(ALBUMS, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const pictures = () => ({ previews: files(paths.previews()), films: files(paths.films()) });
let before: Record<string, string> = {}, had = pictures(), backups: string[] = [], ids: string[] = [], file = ''; const BACK = join(PLACE, 'Backups');

await stage('press Clean up while an album is not copied as it stands', async () => {
  const p = await post('plan', { step: 'finish' }); say(`  the page says: ${p.problem ?? 'nothing in the way'}`); must(p.problem, 'Nothing was in the way, though the titles changed.');
  await post('run', { step: 'finish', sure: true, albumsToo: true }); await ended('finish');
  check(files(RAWS) === files(run.folder) && !JSON.parse(getRun(db, String(id)).stages).finish, 'it moves nothing, and the trip stays open');
});
await stage('copy the albums again, as the page asks', async () => { const r = await post('run', { step: 'export' }); must(r.ok, r.error); const j = await ended('export'); must(j.state === 'done', j.error); return { albums: albums().length, files: files(ALBUMS) }; });
await stage('look at what would go', async () => {
  const p = await planFinish(db, getRun(db, String(id))); p.lines.forEach((l: string) => say(`    ${l}`)); must(!p.problem, p.problem);
  for (const d of [getRun(db, String(id)).folder, ...p.albums]) { const real = realpathSync(d); must(real.startsWith(realpathSync(W) + sep) && real.includes(TEST), `${d} is not a test copy, so nothing was moved.`); say(`    to the Bin: ${real.slice(realpathSync(W).length + 1)}`); }
  ids = p.photos; before = dump(db); had = pictures(); backups = existsSync(BACK) ? readdirSync(BACK) : []; return { originals: p.files.length, others: p.others.length, albums: p.albums.length };
});
await stage('press Clean up', async () => { const r = await post('run', { step: 'finish', sure: true, albumsToo: true }); must(r.ok, r.error); const j = await ended('finish'); must(j.state === 'done', `${j.state}: ${j.error}`); });
await stage('look at what is left', async () => {
  const now = pictures(), r = getRun(db, String(id)); check(!existsSync(RAWS), 'the originals are gone from their place'); check(!albums().length, 'so are the album copies');
  file = join(BACK, readdirSync(BACK).filter((f) => !backups.includes(f))[0] ?? ''); check(file.endsWith('.json'), 'a new backup is in Backups'); check(JSON.parse(r.stages).finish, 'the trip counts as cleaned up');
  check(!same(before, dump(db)).length, `every decision is still in the tool${same(before, dump(db)).join()}`); check(now.previews === had.previews && now.films === had.films, `so are the pictures (${now.previews} photos, ${now.films} film previews)`); check(!files(paths.raw()) || ids.every((p) => !existsSync(join(paths.raw(), `${p}.dng`))), 'the small raw copies are cleared');
  const s = await get(`/api/state?trip=${id}`), posts = await get(`/api/posts?trip=${id}`); check(!s.error && s.picker.proposals.length && !posts.error, 'the pages still open the trip'); say(`  left beside the trip: ${readdirSync(PLACE).join(', ')}`);
});
const other = join(W, 'another copy of the raws');
await stage('bring the trip back from the backup, with another copy of the originals, in an empty data folder', async () => {
  clone(run.folder, other); check(await backupFor(other) === file, 'choosing that folder finds the backup by itself');
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'restore', file, other, '--go'], { env: { ...process.env, ALBUMS_HOME: AGAIN }, encoding: 'utf8', maxBuffer: 1e9 }); appendFileSync(L, r.stdout + r.stderr); must(!r.status, (r.stderr || r.stdout).slice(-1500));
  config.home = AGAIN; const d = openDb(), diff = same(before, dump(d)), n = ids.filter((p) => existsSync(previewPath(p))).length; d.close(); config.home = HOME;
  check(!diff.length, `every value is the same as before Clean up${diff.length ? `, except in ${diff.join(', ')}` : ''}`); check(n === ids.length, `${n} of ${ids.length} photos have their picture again`);
  return { rows: Object.values(before).reduce((a, x) => a + (x ? x.split('\n').length : 0), 0) };
});
await stage('or put the originals back, and read them again in the cleaned-up trip', async () => {
  clone(run.folder, RAWS); const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'prepare', RAWS, `--name=${trip}`, '--go'], { env: process.env, encoding: 'utf8', maxBuffer: 1e9 }); appendFileSync(L, r.stdout + r.stderr); must(!r.status, (r.stderr || r.stdout).slice(-1500));
  const diff = same(before, dump(db)); check(!JSON.parse(getRun(db, String(id)).stages).finish, 'the trip is open again'); check(!diff.length, `with every decision${diff.length ? `, except in ${diff.join(', ')}` : ''}`);
});
await stage('check that nothing real changed', () => {
  const now = listing(realPlace); check(now.join('\n') === liveBefore.join('\n'), `the real trip's folder is the same (${now.length} files)`); if (liveState() !== shots) say('  note: the real trip was changed in the app meanwhile, which this cannot do');
});
server.closeAllConnections(); server.close(); note({ event: 'run ended', how: 'done', wrong }); say(wrong.length ? `${wrong.length} WRONG` : 'All as it should be.'); process.exit(wrong.length ? 2 : 0);
