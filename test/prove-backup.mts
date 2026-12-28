// Proves on a real trip that its backup is complete. Run from the root of a throughline clone:
//   npx tsx test/prove-backup.mts <trip> <work folder>        shows the plan
//   npx tsx test/prove-backup.mts <trip> <work folder> --go   does it, and carries on where it stopped
// Reads the live data folder and the originals. Writes only in the work folder.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
const [trip, dir] = process.argv.slice(2), go = process.argv.includes('--go');
if (!trip || !dir) throw new Error('Say which trip and which work folder.');
const W = resolve(dir), LIVE = join(homedir(), 'Library/Application Support/photo-album-picker'), BEFORE = join(W, 'before'), AFTER = join(W, 'after'), FILE = join(W, 'trip.json');
if (W.startsWith(LIVE) || W.includes('/Throughline/')) throw new Error('The work folder must be somewhere else.');
// Nothing here may start Lightroom, ask Claude or touch the real folder.
Object.assign(process.env, { ALBUMS_HOME: BEFORE, ALBUMS_FOLDER: join(W, 'Throughline'), ALBUMS_OLD_ALBUMS: join(W, 'old'), ALBUMS_LIGHTROOM: join(W, 'no-lightroom'), ALBUMS_CLAUDE_BIN: '/usr/bin/false', ALBUMS_PLACES_FROM: 'http://127.0.0.1:9' });
const src = (f: string) => import(resolve('src', f));
const { default: Database } = await import(resolve('node_modules/better-sqlite3/lib/index.js')).catch(() => ({ default: null })) as any;
if (!Database) throw new Error('better-sqlite3 was not found: run this from a clone after npm install.');
console.log(`Copies the live data to ${BEFORE}, saves the backup of ${trip} to ${FILE}, makes the trip again in ${AFTER} from that file and the originals, then compares.`);
if (!go) process.exit(0);
mkdirSync(W, { recursive: true }); const J = join(W, 'journal.jsonl'), L = join(W, 'log.txt'), done = join(W, 'done.json');
const say = (s: string) => { console.log(s); appendFileSync(L, `${new Date().toISOString()} ${s}\n`); }, note = (o: object) => appendFileSync(J, `${JSON.stringify({ at: new Date().toISOString(), ...o })}\n`);
const finished: Record<string, unknown> = existsSync(done) ? JSON.parse(readFileSync(done, 'utf8')) : {};
async function stage(name: string, work: () => unknown, always = false) {
  if (finished[name] && !always) return say(`- ${name}: done before`);
  const t = Date.now(); say(`> ${name}`); note({ stage: name, event: 'start' });
  try { const r = (await work()) ?? true, secs = Math.round((Date.now() - t) / 100) / 10; finished[name] = r; writeFileSync(done, JSON.stringify(finished, null, 1)); note({ stage: name, event: 'done', secs, r }); say(`  done in ${secs} s ${r === true ? '' : JSON.stringify(r)}`); }
  catch (e: any) { note({ stage: name, event: 'failed', error: String(e?.stack ?? e) }); note({ event: 'run ended', how: 'failed' }); say(`  FAILED ${name}: ${e?.message ?? e}`); process.exit(1); }
}
note({ event: 'run started', trip });
const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');
const only = (home: string) => new Database(join(home, 'albums.sqlite'), { readonly: true });

await stage('copy the live data', () => {
  if (existsSync(BEFORE)) throw new Error(`${BEFORE} is there from a copy that stopped. Use a new work folder.`);
  execFileSync('cp', ['-cR', LIVE, BEFORE]);
  // The database once more, as one whole, because the app may be writing to it.
  for (const f of readdirSync(BEFORE)) if (/^albums\.sqlite/.test(f)) execFileSync('mv', [join(BEFORE, f), join(BEFORE, `old-${f}`)]);
  const d = new Database(join(LIVE, 'albums.sqlite'), { readonly: true }); d.prepare('VACUUM INTO ?').run(join(BEFORE, 'albums.sqlite')); d.close();
});
const { config, paths } = await src('config.ts') as any, { openDb, getRun } = await src('db.ts') as any, { backupText } = await src('backup.ts') as any, { Log } = await src('log.ts') as any, { previewPath } = await src('images.ts') as any, { serve } = await src('server.ts') as any;
let folder = '', id = 0; { const d = openDb(); const r = getRun(d, trip); folder = r.folder; id = r.id; d.close(); }
await stage('save the backup', () => { const d = openDb(), text = backupText(d, id); d.close(); writeFileSync(FILE, text); return { KB: Math.round(text.length / 1000), sha256: sha(FILE) }; });
await stage('note the originals', () => { writeFileSync(join(W, 'originals.txt'), execFileSync('find', [folder, '-type', 'f', '-exec', 'stat', '-f', '%N %z %m', '{}', '+'], { encoding: 'utf8', maxBuffer: 1e9 }).split('\n').sort().join('\n')); });
await stage('make the trip again from the file and the photos', () => {
  if (existsSync(join(AFTER, 'albums.sqlite'))) say('  goes on where it stopped');
  const r = spawnSync('npm', ['run', '--silent', 'albums', '--', 'restore', FILE, folder, '--go'], { env: { ...process.env, ALBUMS_HOME: AFTER }, encoding: 'utf8', maxBuffer: 1e9 });
  appendFileSync(L, r.stdout + r.stderr); if (r.status) throw new Error((r.stderr || r.stdout).slice(-1500));
});

// Every row as it stands in the two databases, read without any of the backup's own code.
const NOT_KEPT: Record<string, string[] | true> = { look: true, film_queue: true, asked: true, film_render: true, film_unready: true, sqlite_sequence: true, photo_file: ['path'], run: ['folder'], album: ['upload'], film_ready: ['problem'], film_early: ['problem', 'logs'] };
const LOOSE = ['rev', 'used-run', 'used-album', 'film-secs', 'ready-secs', 'early-problem', 'forgotten'];
const tables = (d: any) => d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t: any) => t.name) as string[];
function dump(d: any) {
  return Object.fromEntries(tables(d).filter((t) => NOT_KEPT[t] !== true).map((t) => {
    const cols = d.prepare(`PRAGMA table_info("${t}")`).all().map((c: any) => c.name), rows = d.prepare(`SELECT * FROM "${t}"${t === 'event' ? ' WHERE undone = 0' : t === 'meta' ? ` WHERE key NOT IN (${LOOSE.map((k) => `'${k}'`).join()})` : ''} ORDER BY rowid`).all().map((r: any) => {
      for (const c of (NOT_KEPT[t] ?? []) as string[]) { if (!(c in r)) throw new Error(`${t}.${c}?`); delete r[c]; } if (t === 'album') delete r.status; // only in databases from before it went, always the same, and never read
      if (t === 'run') { const s = JSON.parse(r.stages); delete s.finish; delete s.trying; r.stages = JSON.stringify(s); }
      if (t === 'event') { const b = JSON.parse(r.before); for (const k of Object.keys(b)) b[k] = b[k].map((x: object) => JSON.stringify(Object.entries(x).sort())).sort(); r.before = b; }
      return Object.fromEntries(Object.entries(r).sort(([p], [q]) => (p < q ? -1 : 1))); // an older database has its columns in another order
    });
    return [t, { cols, rows }];
  }));
}
const list: string[] = [], differ = (s: string) => { list.push(s); say(`  DIFFERENT ${s}`); };
await stage('compare every stored value', () => {
  const b = only(BEFORE), a = only(AFTER), x = dump(b), y = dump(a), counts: Record<string, string> = {}; let values = 0;
  if (tables(b).sort().join() !== tables(a).sort().join()) differ('tables');
  for (const t of Object.keys(x)) {
    if (t === 'film_kept') for (const z of [x, y]) z[t].rows.sort((p: any, q: any) => p.proposal_id - q.proposal_id); // the order counts within an album only
    const s = (z: any) => { const v = z[t].rows.map((r: any) => JSON.stringify(r)); return (t === 'film_kept' ? v : v.sort()) as string[]; }, p = s(x), q = s(y);
    counts[t] = `${p.length}`; values += p.length * x[t].cols.length;
    if (p.join('\n') !== q.join('\n')) { const Q = new Set(q), P = new Set(p), miss = p.filter((r) => !Q.has(r)), extra = q.filter((r) => !P.has(r)); differ(`table ${t}: ${miss.length} rows only before, ${extra.length} only after, of ${p.length}`); writeFileSync(join(W, `differs-${t}.json`), JSON.stringify({ miss, extra }, null, 1)); }
  }
  const skipped = Object.fromEntries(tables(b).filter((t) => NOT_KEPT[t] === true).map((t) => [t, b.prepare(`SELECT COUNT(*) n FROM "${t}"`).get().n]));
  b.close(); a.close(); return { rowsPerTable: counts, values, leftOutOnPurpose: skipped, differences: list.slice() };
}, true);
await stage('compare the pictures of the photos', () => {
  const b = only(BEFORE), ids = b.prepare('SELECT id FROM photo ORDER BY id').all().map((p: any) => p.id) as string[]; b.close(); let same = 0;
  for (const i of ids) { config.home = BEFORE; const p = previewPath(i); config.home = AFTER; const q = previewPath(i); if (p === q) throw new Error('same path'); if (existsSync(p) && existsSync(q) && sha(p) === sha(q)) same++; }
  if (same !== ids.length) differ(`pictures: ${ids.length - same} of ${ids.length}`); return { photos: ids.length, identical: same };
}, true);
await stage('compare a new backup of the new trip', async () => {
  config.home = AFTER; const d = openDb(), again = JSON.parse(backupText(d, getRun(d, trip).id)); d.close(); const was = JSON.parse(readFileSync(FILE, 'utf8')); if (again.check !== was.check) differ('the backup of the new trip'); return { sameChecksum: again.check === was.check };
}, true);
await stage('compare what the pages show', async () => {
  // Film previews are Lightroom's to make again. The ones there were stand in, in a copy of the new trip, so that the pages can be compared in full.
  const P = join(W, `pages-${Date.now()}`), log = new Log('prove', true); execFileSync('cp', ['-cR', AFTER, P]); const B = join(W, `pages-before-${Date.now()}`); execFileSync('cp', ['-cR', BEFORE, B]);
  config.home = B; const from = readdirSync(B).filter((f) => existsSync(join(B, f)) && !/sqlite/.test(f) && !['logs'].includes(f)); for (const f of from) if (['films', 'raw'].includes(f)) { execFileSync('rm', ['-rf', join(P, f)]); execFileSync('cp', ['-cR', join(B, f), join(P, f)]); }
  const d = new Database(join(P, 'albums.sqlite')); d.pragma('foreign_keys = OFF'); d.prepare('ATTACH ? AS old').run(join(B, 'albums.sqlite'));
  for (const t of ['look', 'film_render', 'film_unready', 'film_queue', 'asked']) { const cols = d.prepare(`PRAGMA table_info("${t}")`).all().map((c: any) => `"${c.name}"`).join(); d.exec(`DELETE FROM main."${t}"; INSERT INTO main."${t}" (${cols}) SELECT ${cols} FROM old."${t}"`); }
  d.close();
  const pages = async (home: string) => {
    config.home = home; const db = openDb(), s = await serve(db, log, 0), at = `http://127.0.0.1:${s.address().port}`, get = async (p: string) => (await fetch(`${at}${p}`)).json() as any, n = getRun(db, trip).id;
    try { return { state: await get(`/api/state?trip=${n}`), posts: await get(`/api/posts?trip=${n}`), chat: await get(`/api/chat?trip=${n}`), trips: await get('/api/trips') }; } finally { s.closeAllConnections(); await new Promise((ok) => s.close(ok)); }
  };
  const x = await pages(B), y = await pages(P), out: string[] = []; let compared = 0;
  const walk = (p: any, q: any, at: string) => { if (p && q && typeof p === 'object' && typeof q === 'object') { for (const k of new Set([...Object.keys(p), ...Object.keys(q)])) walk(p[k], q[k], `${at}.${k}`); } else { compared++; if (p !== q) out.push(`${at}: ${JSON.stringify(p)?.slice(0, 120)} | ${JSON.stringify(q)?.slice(0, 120)}`); } };
  walk(x, y, ''); writeFileSync(join(W, 'differs-pages.txt'), out.join('\n')); const where = [...new Set(out.map((o) => o.split(':')[0].replace(/\.\d+/g, '.N')))];
  return { compared, different: out.length, where };
}, true);
await stage('undo every step in both, and compare the albums each time', async () => {
  const { act, rev } = await src('picker.ts') as any, U = [BEFORE, AFTER].map((h, i) => { const to = join(W, `undo-${Date.now()}-${i}.sqlite`), d = new Database(join(h, 'albums.sqlite'), { readonly: true }); d.prepare('VACUUM INTO ?').run(to); d.close(); return openDb(to); });
  const look = (d: any) => { const x = dump(d); return JSON.stringify(['album', 'album_shot', 'album_cut', 'album_crop'].map((t) => x[t].rows.map((r: any) => JSON.stringify(r)).sort())); }, left = (d: any) => d.prepare('SELECT COUNT(*) n FROM event WHERE undone = 0').get().n;
  const steps = left(U[0]); if (left(U[1]) !== steps) differ('how many steps can be undone'); let wrong = 0;
  for (let n = steps; n > 0; n--) { for (const d of U) act(d, { do: 'undo' }, rev(d)); if (look(U[0]) !== look(U[1])) wrong++; }
  if (wrong) differ(`albums after undoing: ${wrong} of ${steps} steps`); for (const d of U) d.close(); return { steps, wrong };
}, true);
await stage('check that the originals are untouched', () => { const now = execFileSync('find', [folder, '-type', 'f', '-exec', 'stat', '-f', '%N %z %m', '{}', '+'], { encoding: 'utf8', maxBuffer: 1e9 }).split('\n').sort().join('\n'); if (now !== readFileSync(join(W, 'originals.txt'), 'utf8')) differ('the originals'); return { files: now.split('\n').filter(Boolean).length }; }, true);
note({ event: 'run ended', how: 'done', differences: list }); say(list.length ? `${list.length} DIFFERENCES` : 'No differences in what is stored.'); process.exit(0);
