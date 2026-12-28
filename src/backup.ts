import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { config } from './config.ts';
import { getRun, openDb, type Db, type Facts, type Run } from './db.ts';
import { safe, tripFolder } from './export.ts';
import { fingerprint, preparePhoto, previewPath, writeAtomic, type Prepared } from './images.ts';
import { pool, type Log } from './log.ts';
import { findLooks, saveLooks } from './looks.ts';
import { folderPath, n, type Plan } from './plans.ts';
import { looksFound } from './previews.ts';
import { Refused } from './refused.ts';
import { scan, type Found } from './stages/prepare.ts';
import { collect, differences, forHere, FORMAT, insert, inWords, numbers, type Row, type TripFile } from './state.ts';

// A trip in one text file: every decision, by the name of the photo it is about. With that file and the photos the trip can be made again from nothing.

const ABOUT = [
  'A backup of one Throughline trip: everything you and Claude decided about it, by the name of each photo. It holds no pictures and no locations.',
  'To bring the trip back, put its photos in a folder and choose that folder under "Start a new trip". Throughline then offers this file.',
  'Small copies of the photos are made again from the photos, and film previews by Lightroom. Films are here by name only.',
  'It is text, so you can read it. It is best not to change it.',
];
const sum = (d: TripFile) => createHash('sha256').update(JSON.stringify({ ...d, about: 0, saved: 0, check: 0 })).digest('hex');
/** JSON with one thing on a line, where anything short stays together. */
function print(v: unknown, pad = ''): string {
  const short = JSON.stringify(v); if (typeof v !== 'object' || v === null || short.length + pad.length <= 140) return short;
  const more = `${pad} `, lines = Array.isArray(v) ? v.map((x) => more + print(x, more)) : Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `${more}${JSON.stringify(k)}: ${print(x, more)}`);
  return Array.isArray(v) ? `[\n${lines.join(',\n')}\n${pad}]` : `{\n${lines.join(',\n')}\n${pad}}`;
}

/**
 * A trip as text. Before it is handed over, the trip is made again from that text alone, in an empty database, and every row is held against the
 * real one. If anything differs there is no file, so a file that exists is one that works.
 */
export function backupText(db: Db, run: number): string {
  const [rows, looks] = db.transaction(() => [collect(db, run), looksFound(db)] as const)();
  const d: TripFile = { about: ABOUT, format: FORMAT, saved: new Date().toISOString(), check: '', ...inWords(rows, looks) }; d.check = sum(JSON.parse(JSON.stringify(d)));
  const text = `${print(d)}\n`, back = JSON.parse(text) as TripFile, empty = openDb(':memory:');
  try {
    if (sum(back) !== d.check) throw new Error('The backup does not read back as it was written.');
    const add = empty.prepare('INSERT INTO look (id, name, grp, position) VALUES (?,?,?,?)'); looks.forEach((l, i) => add.run(l.id, l.name, l.grp, i));
    const made = forHere(empty, back, numbers(empty, back));
    empty.transaction(() => insert(empty, made, '/', (_, file) => `/${file}`, () => ({ lat: 0, lon: 0 })))();
    const wrong = differences(rows, collect(empty, run)); if (wrong.length) throw new Error(`The backup would not bring back everything, so none was saved. ${wrong.join('. ')}`);
  } finally { empty.close(); }
  return text;
}

export const backupsOf = (run: Run) => join(tripFolder(run), 'Backups');
/** Saves a trip's backup beside its originals and albums. Older ones stay. When nothing changed since the last one, that is the one. */
export async function saveBackup(db: Db, run: Run): Promise<{ file: string; fresh: boolean }> {
  const text = backupText(db, run.id), check = (JSON.parse(text) as TripFile).check, dir = backupsOf(run);
  const last = (await listBackups([dir]))[0]; if (last?.d.check === check && last.d.trip.name === run.name) return { file: last.file, fresh: false };
  const now = new Date(), two = (x: number) => String(x).padStart(2, '0'), name = `${safe(run.name)} ${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}`;
  let file = join(dir, `${name}.json`); for (let i = 2; existsSync(file); i++) file = join(dir, `${name} (${i}).json`);
  await writeAtomic(file, text);
  if (await readFile(file, 'utf8') !== text) throw new Error('The backup could not be read back from the disk.');
  return { file, fresh: true };
}

/** Reads a backup, and says so in plain words when it is something else. edited is true when someone changed it by hand. */
export async function readBackup(file: string): Promise<{ d: TripFile; edited: boolean }> {
  let d: TripFile;
  try { d = JSON.parse(await readFile(file, 'utf8')) as TripFile; } catch (e) { throw new Refused((e as NodeJS.ErrnoException).code ? `${file} can't be read.` : `${basename(file)} is damaged, or isn't a Throughline backup.`); }
  if (typeof d?.format !== 'number' || !d.trip || !d.photos || !d.files || !d.themes) throw new Refused(`${basename(file)} isn't a Throughline backup.`);
  if (d.format > FORMAT) throw new Refused(`${basename(file)} was made by a newer Throughline. Update this one first.`);
  return { d, edited: sum(d) !== d.check };
}
/** The backups in these folders, the latest first. What isn't one is passed over. */
async function listBackups(dirs: string[]): Promise<{ file: string; d: TripFile }[]> {
  const all = await Promise.all(dirs.map(async (dir) => Promise.all((await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.json')).map(async (f) => { const file = join(dir, f), r = await readBackup(file).catch(() => null); return r ? [{ file, d: r.d }] : []; }))));
  return all.flat(2).sort((a, b) => b.d.saved.localeCompare(a.d.saved) || b.file.localeCompare(a.file));
}

const nameIn = (d: TripFile, key: string) => String(d.files[key].name ?? key), low = (s: string) => s.normalize('NFC').toLowerCase();
/** The photos the trip is made of. A backup can hold a few more, that only a theme or the chat still points to. */
const inTrip = (d: TripFile) => Object.entries(d.photos).filter(([, p]) => !p.notInTrip).flatMap(([key, p]) => (p.frames ?? [key]) as string[]);
/** A quick look at which photos are there, by name and size. The real check looks inside each file. */
function there(d: TripFile, found: Found): { missing: string[]; total: number } {
  const names = new Set(found.photos.map((p) => low(p.name))), all = inTrip(d);
  return { missing: all.filter((k) => !names.has(low(nameIn(d, k)))), total: all.length };
}
/** The backup that goes with a folder of photos: the latest that shares at least half of its photos with it. */
export async function backupFor(folder: string): Promise<string | null> {
  const found = await scan(folder), trips = await readdir(config.folder, { withFileTypes: true }).catch(() => []);
  const dirs = new Set([...trips.filter((t) => t.isDirectory()).map((t) => join(config.folder, t.name, 'Backups')), resolve(folder), join(folder, 'Backups'), dirname(resolve(folder)), join(dirname(resolve(folder)), 'Backups')]);
  for (const { file, d } of await listBackups([...dirs])) { const { missing, total } = there(d, found); if (total && missing.length * 2 <= total) return file; }
  return null;
}

const some = (list: string[]) => `${list.slice(0, 5).join(', ')}${list.length > 5 ? ` and ${list.length - 5} more` : ''}`;
export interface RestorePlan extends Plan { file: string; folder: string; name: string; trip: string; saved: string; missing: number; total: number }
/** What bringing a trip back would do. */
export async function planRestore(db: Db, at: string, typed: string, name?: string): Promise<RestorePlan> {
  const file = folderPath(at), folder = folderPath(typed), { d, edited } = await readBackup(file), found = await scan(folder), { missing, total } = there(d, found);
  const trip = name?.trim() || String(d.trip.name), albums = d.themes.filter((t) => t.album).length, marks = Object.values(d.photos).filter((p) => p.mark).length;
  return {
    file, folder, name: trip, trip: String(d.trip.name), saved: d.saved, missing: missing.length, total,
    lines: [
      `Brings back ${trip} as it was on ${d.saved.slice(0, 16).replace('T', ' ')} UTC: ${[n(total, 'photo'), n(marks, 'mark'), n(d.places.length, 'place'), n(d.themes.length, 'theme'), n(albums, 'album')].join(', ')}, and your chat with Claude.`,
      `The photos come from ${folder}. They are only read. Claude isn't asked anything again.`,
      'Lightroom makes the film previews again: those of your shortlisted films by itself, the rest when you open Compare films.',
      ...(missing.length ? [`${n(missing.length, 'photo')} of this trip ${missing.length === 1 ? "isn't" : "aren't"} in that folder: ${some(missing)}.`] : []),
      ...(found.cloudOnly.length ? [`${n(found.cloudOnly.length, 'photo')} in that folder ${found.cloudOnly.length === 1 ? 'is' : 'are'} only in iCloud. Download them in Finder first.`] : []),
      ...(edited ? ['This file was changed after it was saved. It is read as it is now.'] : []),
    ],
    problem: db.prepare('SELECT 1 FROM run WHERE name = ? COLLATE NOCASE').get(trip) ? `You already have a trip called ${trip}. Reset that one first, or use another name.` : missing.length === total ? 'None of the photos of this trip are in that folder.' : undefined,
  };
}

interface Match { key: string; main: string; head: Buffer; exact: boolean; got?: Prepared; files: { path: string; fingerprint: string; bytes: number }[] }
const seconds = (t: string | number | null) => (typeof t === 'string' ? Date.parse(`${t}Z`) / 1000 : t);
/** Goes with each photo that is there: the file it was, or one with the same name taken at the same moment. */
async function match(d: TripFile, found: Found, log: Log, progress: (done: number, total: number) => void): Promise<{ matched: Map<string, Match>; extra: string[] }> {
  const by = new Map<string, string>(), names = new Map<string, string[]>(), matched = new Map<string, Match>(), extra: string[] = [];
  for (const [key, f] of Object.entries(d.files)) { for (const x of f.files as Row[]) by.set(x.fingerprint, key); by.set(f.id, by.get(f.id) ?? key); const name = low(nameIn(d, key)); names.set(name, [...(names.get(name) ?? []), key]); }
  const read = await pool(found.photos, config.prepare.workers * 2, async (p) => {
    const files = []; let head = Buffer.alloc(0) as Buffer;
    for (const path of p.files) { const f = await fingerprint(path); if (path === p.main) head = f.head; files.push({ path, fingerprint: f.id, bytes: f.bytes }); }
    return { ...p, head, files };
  }, (done) => progress(done, found.photos.length));
  const rest: typeof read = [];
  for (const p of read) {
    const main = p.files.find((f) => f.path === p.main)!, known = [main, ...p.files].find((f) => by.has(f.fingerprint)), key = known && by.get(known.fingerprint)!;
    if (!key) { rest.push(p); continue; }
    if (matched.has(key)) { const m = matched.get(key)!; for (const f of p.files) if (!m.files.some((x) => x.fingerprint === f.fingerprint)) m.files.push(f); continue; } // a second copy of the same photo, or the other half of a pair
    const saved = d.files[key], first = (saved.files as Row[]).some((f) => f.fingerprint === saved.id);
    matched.set(key, { key, main: p.main, head: p.head, files: p.files, exact: first ? main.fingerprint === saved.id : (saved.files as Row[]).some((f) => f.fingerprint === main.fingerprint) });
  }
  // Exported again, so other bytes. The name says which photo it is, and the moment it was taken says that this is no other one of that name.
  const tried = await pool(rest, config.prepare.workers * 2, async (p, i) => {
    if (!names.get(low(p.name))?.some((k) => !matched.has(k))) return null;
    const id = `match-${process.pid}-${i}`; return { id, got: await preparePhoto(p.main, id, p.head).catch((e: Error) => { log.event('skipped', { file: p.main, why: e.message }); return null; }) };
  });
  for (const [i, p] of rest.entries()) {
    const { id, got } = tried[i] ?? { id: '', got: null }, key = got && names.get(low(p.name))!.find((k) => { const t = seconds(d.files[k].taken); return !matched.has(k) && (t === null || got.taken === null ? t === got.taken : Math.abs(t - got.taken) <= 1); });
    if (key) { await rename(previewPath(id), previewPath(d.files[key].id)); matched.set(key, { key, main: p.main, head: p.head, files: p.files, exact: false, got }); continue; }
    if (id) await rm(previewPath(id), { force: true }); extra.push(p.main);
  }
  return { matched, extra };
}

/** Makes a trip again from its backup and its photos. All of it or nothing: what comes out is held against the file before it is kept. Stopped part-way, it carries on with what is left. */
export async function restoreTrip(db: Db, log: Log, at: string, typed: string, name?: string, less = false): Promise<number> {
  const p = await log.stage('read the backup', () => planRestore(db, at, typed, name)); if (p.problem) throw new Refused(p.problem);
  const { d } = await readBackup(p.file), found = await scan(p.folder);
  const { matched, extra } = await log.stage('match the photos', (progress) => match(d, found, log, progress));
  const missing = Object.keys(d.files).filter((k) => !matched.has(k)), trip = new Set(inTrip(d)), short = missing.filter((k) => trip.has(k));
  log.event('matched', { photos: matched.size, sameFile: [...matched.values()].filter((m) => m.exact).length, missing: missing.length, notInTheBackup: extra.length });
  if (short.length === trip.size) throw new Refused('None of the photos of this trip are in that folder.');
  if (short.length && !less) throw new Refused(`${n(short.length, 'photo')} of this trip ${short.length === 1 ? "isn't" : "aren't"} in that folder: ${some(short)}. Nothing was changed. Put them there, or bring the trip back without them.`);
  const used = db.prepare('SELECT r.name FROM shot_photo s LEFT JOIN run_shot x ON x.shot_id = s.shot_id LEFT JOIN run r ON r.id = x.run_id WHERE s.photo_id = ? OR s.photo_id = (SELECT photo_id FROM photo_file WHERE fingerprint = ?)');
  for (const m of matched.values()) for (const f of m.files) { const u = used.get(d.files[m.key].id, f.fingerprint) as { name: string | null } | undefined; if (u) throw new Refused(`${nameIn(d, m.key)} is already in ${u.name ?? 'Throughline'}. A trip can only be brought back once its photos are in no other one. Reset that trip first.`); }

  if (!looksFound(db).length) { // a new data folder. Without the pack, at least the films this trip uses have their names
    const looks = await findLooks(); if (looks.length) saveLooks(db, looks); else Object.values(d.films).filter((f) => f.name).forEach((f, i) => db.prepare('INSERT INTO look (id, name, grp, position) VALUES (?,?,?,?)').run(f.id, f.name, f.group, i));
  }
  const here = new Map<string, Row>(); // what only the photos themselves say
  await log.stage('read photos', (progress) => pool([...matched.values()], config.prepare.workers * 2, async (m) => {
    const f = d.files[m.key], known = db.prepare('SELECT lat, lon, width, height, facts, lens, taken FROM photo WHERE id = ?').get(f.id) as Row | undefined;
    if (known && existsSync(previewPath(f.id))) return void here.set(f.id, { ...known, facts: JSON.parse(known.facts) }); // from a run that was stopped
    const got = m.got ?? await preparePhoto(m.main, f.id, m.head), at = seconds(f.taken);
    // The same file gives the same numbers, so those it had stay. Another file of the photo can have another size.
    const r: Row = { taken: at, lat: got.lat ?? null, lon: got.lon ?? null, ...(m.exact ? { width: f.width, height: f.height, facts: f.facts, lens: f.lens } : { width: got.width, height: got.height, facts: got.facts satisfies Facts, lens: got.lens || f.lens }) };
    db.prepare('INSERT INTO photo (id, name, taken, lat, lon, width, height, facts, lens) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET lat = excluded.lat, lon = excluded.lon, width = excluded.width, height = excluded.height, facts = excluded.facts, lens = excluded.lens').run(f.id, nameIn(d, m.key), r.taken, r.lat, r.lon, r.width, r.height, JSON.stringify(r.facts), r.lens);
    here.set(f.id, r);
  }, (done) => progress(done, matched.size)));

  return log.stage('put the trip back', async () => db.transaction(() => {
    if (db.prepare('SELECT 1 FROM run WHERE name = ? COLLATE NOCASE').get(p.name)) throw new Refused(`You already have a trip called ${p.name}.`);
    const alone = !db.prepare('SELECT 1 FROM album').get() && !db.prepare('SELECT 1 FROM event').get(), rows = forHere(db, d, numbers(db, d), new Set(missing)), run = rows.run[0];
    run.name = p.name; if (missing.length && run.stages.prepare?.photos) run.stages.prepare.photos = trip.size - short.length;
    // Undo goes back to all albums as they stood, so steps of this trip can't be mixed in with another's.
    if (!alone) rows.event = [];
    for (const r of rows.photo) { const h = here.get(r.id)!; Object.assign(r, { width: h.width, height: h.height, facts: h.facts, lens: h.lens, gps: h.lat !== null }); }
    const files = [...matched.values()].flatMap((m) => m.files.map((f) => ({ ...f, id: d.files[m.key].id }))), path = new Map(files.map((f) => [f.fingerprint, f.path]));
    rows.photo_file = files.map((f) => ({ fingerprint: f.fingerprint, photo_id: f.id, bytes: f.bytes, file: basename(f.path) }));
    // The size albums aim for is one for all trips. Where another is in use here, this trip's albums keep theirs.
    const size = db.prepare("SELECT key, value FROM meta WHERE key = 'album-size'").get() as Row | undefined, had = Number(rows.meta[0]?.value ?? config.albums.target);
    if (size || !alone) { if (Number(size?.value ?? config.albums.target) !== had) for (const a of rows.album) if (!a.target) a.target = had; rows.meta = size ? [size] : []; }
    db.prepare(`DELETE FROM photo_file WHERE fingerprint IN (SELECT value FROM json_each(?))`).run(JSON.stringify(files.map((f) => f.fingerprint)));
    insert(db, rows, resolve(p.folder), (f) => path.get(f)!, () => undefined);
    if (!alone) for (const e of db.prepare('SELECT id, before FROM event WHERE undone = 0').all() as { id: number; before: string }[]) { // or undoing a step of another trip would take these albums away
      const b = JSON.parse(e.before) as Record<string, Row[]>, own = JSON.stringify(rows.album.map((a) => a.id));
      for (const t of ['album', 'album_shot', 'album_cut', 'album_crop']) b[t] = [...(b[t] ?? []), ...db.prepare(`SELECT * FROM ${t} WHERE ${t === 'album' ? 'id' : 'album_id'} IN (SELECT value FROM json_each(?))`).all(own) as Row[]];
      db.prepare('UPDATE event SET before = ? WHERE id = ?').run(JSON.stringify(b), e.id);
    }
    db.prepare("INSERT INTO meta (key, value) VALUES ('rev', '1') ON CONFLICT(key) DO UPDATE SET value = value + 1").run(); // open pages look again
    const wrong = differences(rows, collect(db, run.id)); if (wrong.length) throw new Error(`Not everything came back as it was, so nothing was changed. ${wrong.join('. ')}`);
    log.event('restored', { trip: p.name, photos: rows.photo.length, themes: rows.proposal.length, albums: rows.album.length, undo: rows.event.length, leftOut: missing.length || undefined });
    return run.id as number;
  }).immediate());
}
/** Saves a backup as a step of something bigger. */
export const backupStage = (db: Db, log: Log, run: Run) => log.stage('save a backup', async () => { const b = await saveBackup(db, getRun(db, String(run.id))); log.event('backed-up', b); return b; });
/** Whether a trip holds anything worth a backup: more than photos that were read. */
export const decided = (db: Db, run: number) => !!db.prepare('SELECT 1 FROM run_shot x JOIN shot s ON s.id = x.shot_id LEFT JOIN taste t ON t.shot_id = s.id WHERE x.run_id = ? AND (s.note IS NOT NULL OR t.mark IS NOT NULL) UNION SELECT 1 FROM proposal WHERE run_id = ?').get(run, run);
