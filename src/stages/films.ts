import { execFile } from 'node:child_process';
import { constants, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import sharp from 'sharp';
import { config, paths } from '../config.ts';
import { runShots, type Db } from '../db.ts';
import { fingerprint, RAW, writeAtomic } from '../images.ts';
import type { Log } from '../log.ts';
import { findLooks, saveLooks, type Look } from '../looks.ts';
import { askedShots, catalogPath, filmPath, filmState, rawPath, showing, wholeState } from '../previews.ts';
import { Refused } from '../refused.ts';

/** How the app reaches Lightroom, so tests can stand in for it. */
export interface Lightroom { running(): Promise<boolean>; open(): Promise<void> }
const run = (cmd: string, ...args: string[]) => new Promise<void>((ok, no) => execFile(cmd, args, (e, _, err) => (e ? no(new Error(err.trim() || e.message)) : ok())));
export const classic: Lightroom = {
  // By its path: macOS cuts a program's short name at 16 letters.
  running: () => run('pgrep', '-f', `/Contents/MacOS/${config.lightroom.app}$`).then(() => true, () => false),
  open: () => run('open', '-g', '-a', config.lightroom.app, catalogPath()), // -g: stays behind whatever you are doing
};

/** Free space as System Settings shows it. `df` and Node's statfs leave out what macOS frees up when it is needed, which can be most of it. Null when it can't be told. */
export const disk = {
  free: (folder: string) => new Promise<number | null>((ok) => execFile('osascript', ['-l', 'JavaScript', '-e', `function run(a) { ObjC.import('Foundation'); const r = Ref(); $.NSURL.fileURLWithPath(a[0]).getResourceValueForKeyError(r, 'NSURLVolumeAvailableCapacityForImportantUsageKey', null); return String(r[0].js); }`, folder], { timeout: 10_000 }, (e, out) => { const n = Number(out); ok(!e && out.trim() && n > 0 ? n : null); })),
};

const at = {
  job: () => join(config.lightroom.folder, 'job.lua'), alive: () => join(config.lightroom.folder, 'alive.txt'), out: () => join(config.lightroom.folder, 'out'), photos: () => join(config.lightroom.folder, 'photos'),
};
const age = (file: string) => { const s = statSync(file, { throwIfNoEntry: false }); return s ? Date.now() - s.mtimeMs : Infinity; };
/** Whether Lightroom is open with the previews catalog, and its plug-in answers. */
export const answering = () => age(at.alive()) < config.lightroom.aliveMs;
const fresh = async () => answering();
/** The plug-in's version. The one Lightroom has loaded must match, or the two halves could misunderstand each other. */
const VERSION = '6';
/** Lightroom loads the plug-in from beside its catalog, so this keeps that copy up to date with ours. */
async function placePlugin(): Promise<void> {
  const from = fileURLToPath(new URL('../../lightroom/AlbumFilms.lrplugin', import.meta.url)), to = join(config.lightroom.folder, 'AlbumFilms.lrplugin');
  await mkdir(to, { recursive: true });
  for (const f of await readdir(from)) { const ours = await readFile(join(from, f), 'utf8'); if (ours !== await readFile(join(to, f), 'utf8').catch(() => '')) await writeAtomic(join(to, f), ours); }
}
const pairs = (s: string) => Object.fromEntries(s.split('\n').flatMap((l) => { const i = l.indexOf('='); return i > 0 ? [[l.slice(0, i), l.slice(i + 1)]] : []; })) as Record<string, string>;

/** Writes a value the way the plug-in's language reads it. Text is escaped byte by byte, so nothing in it can be run. */
export function lua(v: unknown): string {
  if (v === null || v === undefined) return 'nil';
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error('Not a number'); return String(v); }
  if (typeof v === 'string') return `"${[...Buffer.from(v)].map((b) => (b >= 32 && b < 127 && b !== 34 && b !== 92 ? String.fromCharCode(b) : `\\${String(b).padStart(3, '0')}`)).join('')}"`;
  if (Array.isArray(v)) return `{${v.map(lua).join(',')}}`;
  return `{${Object.entries(v as object).filter(([, x]) => x !== undefined && x !== null).map(([k, x]) => `[${lua(k)}]=${lua(x)}`).join(',')}}`;
}

export interface FilmPhoto { photo: string; path: string; name: string; bytes: number; base: Record<string, number> | null; ready: boolean }
export interface FilmPlan { proposal: number; title: string; looks: Look[]; photos: (FilmPhoto & { todo: string[] })[]; problem?: string }

/** The original to work from: the raw file when there is one. Null when it has gone. */
export function original(db: Db, p: { photo: string; base: Record<string, number> | null; ready: boolean }, name: string): FilmPhoto | { missing: string } {
  const files = db.prepare('SELECT path, bytes FROM photo_file WHERE photo_id = ? ORDER BY path').all(p.photo) as { path: string; bytes: number }[];
  const f = files.find((x) => RAW.has(extname(x.path).toLowerCase())) ?? files[0];
  return f && existsSync(f.path) ? { photo: p.photo, path: f.path, name, bytes: f.bytes, base: p.base, ready: p.ready } : { missing: f?.path ?? name };
}
/** The copies usually take no space, but do when the photos are on another disk. */
export async function roomFor(bytes: number): Promise<string | undefined> {
  const need = bytes + config.lightroom.spareBytes, free = await disk.free(config.lightroom.folder);
  return free !== null && free < need ? `This Mac has ${(free / 1e9).toFixed(1)} GB free, and making previews needs about ${(need / 1e9).toFixed(1)} GB. Free some space first.` : undefined;
}

/** Every film on the album's three photos or, when some films are named, just those on all of its photos, or on `named` ones, which needn't be in it. `frames` are near-identical photos that aren't in use, and go under a number below 0. Photos standing in wait for its own, unless it is `early`. */
export async function planFilms(db: Db, runId: number, proposal: number, only?: string[], early = false, named?: number[], frames: string[] = []): Promise<FilmPlan> {
  const a = db.prepare('SELECT a.id, p.title FROM album a JOIN proposal p ON p.id = a.proposal_id WHERE p.id = ? AND p.run_id = ?').get(proposal, runId) as { id: number; title: string } | undefined;
  if (!a) throw new Refused('That album is no longer picked.');
  const all = await findLooks(), found = only ? all.filter((l) => only.includes(l.id)) : all;
  if (all.length) saveLooks(db, all);
  const chosen = (db.prepare('SELECT shot_id FROM album_shot WHERE album_id = ? ORDER BY position').all(a.id) as { shot_id: number }[]).map((r) => r.shot_id);
  const shots = new Map(runShots(db, runId).map((s) => [s.id, s])), other = frames.flatMap((f) => { const x = db.prepare('SELECT f.shot_id id, p.name FROM shot_photo f JOIN photo p ON p.id = f.photo_id WHERE f.photo_id = ?').get(f) as { id: number; name: string } | undefined, s = x && shots.get(x.id); return s ? [{ ...s, name: x.name, lead: f }] : []; }), all_ = [...(named ? named.filter((s) => shots.has(s)) : chosen), ...other.map((s, i) => (shots.set(-i - 1, s), -i - 1))], plan: FilmPlan = { proposal, title: a.title, looks: found, photos: [] };
  if (!(only ? all_ : showing(db, proposal, chosen, shots)).length) return { ...plan, problem: 'Choose some photos for this album first.' };
  if (all.length && !found.length) return { ...plan, problem: only!.length ? 'Those films are no longer in your pack.' : 'Shortlist some films first.' };
  if (!found.length) return { ...plan, problem: `No RNI film profiles were found on this Mac. Looked in ${config.lightroom.packFolders.join(', ')}.` };
  const asked = only || early ? [] : askedShots(db, proposal, chosen, shots);
  for (const p of only ? wholeState(db, all_, shots, found.map((l) => l.id)).photos : filmState(db, proposal, chosen, shots).photos.filter((x) => early || asked.includes(x.shot))) {
    const f = original(db, p, shots.get(p.shot)!.name);
    if ('missing' in f) return { ...plan, problem: `${f.missing} is missing. If you moved it, read the photos again.` };
    plan.photos.push({ ...f, todo: found.map((l) => l.id).filter((id) => !p.done.includes(id) || !existsSync(filmPath(p.photo, id))) });
  }
  if (!existsSync(catalogPath())) plan.problem = 'Lightroom needs a one-off setup on this Mac before it can make previews.';
  else if (toMake(plan)) plan.problem = await roomFor(plan.photos.reduce((b, p) => b + (p.ready ? config.lightroom.rawBytes : p.bytes), 0) + toMake(plan) * 1e6);
  return plan;
}
export const toMake = (p: FilmPlan) => p.photos.reduce((n, x) => n + x.todo.length, 0);

/** Lightroom puts where the error happened in front of what it was. */
const reason = (s: string) => s.replace(/^.*?\.lua:\d+: /s, '').trim();
/** A tiny copy of the picture as plain numbers, to tell whether a film changed anything. */
const small = (jpeg: Buffer) => sharp(jpeg).resize(48, 48, { fit: 'fill' }).removeAlpha().raw().toBuffer();
export function unchanged(a: Buffer, b: Buffer): boolean { let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]); return d / a.length < 0.4; }

/** Copies the photos beside the catalog: the small raw copy when there is one. Lightroom works on these, never on the originals. On the same disk each is a clone that takes no extra space. */
async function place(db: Db, photos: FilmPhoto[]): Promise<void> {
  await mkdir(at.photos(), { recursive: true });
  for (const p of photos) {
    const from = p.ready ? rawPath(p.photo) : p.path, to = p.ready ? smallOf(p) : copyOf(p), bytes = p.ready ? (await stat(from)).size : p.bytes;
    if ((await stat(to).catch(() => null))?.size === bytes) continue;
    const known = p.ready ? undefined : db.prepare('SELECT fingerprint FROM photo_file WHERE path = ?').get(p.path) as { fingerprint: string } | undefined;
    if (known && (await fingerprint(p.path)).id !== known.fingerprint) throw new Error(`${p.path} has changed since it was read`);
    await copyFile(from, `${to}.part`, constants.COPYFILE_FICLONE); await rename(`${to}.part`, to);
  }
}

/** What the page shows when Lightroom was quit in the middle. Nothing opens it again until you ask. */
export const CLOSED = `${config.lightroom.app} was closed.`;
type Send = (id: string, job: object) => Promise<void>;

/** Opens Lightroom and hands it jobs. One that ends well leaves its catalog empty. One that is stopped can't wait for that, so `tidy` does it afterwards. */
export async function withLightroom(log: Log, lr: Lightroom, work: (send: Send) => Promise<void>): Promise<void> {
  const send: Send = (id, job) => writeAtomic(at.job(), `return ${lua({ id, out: at.out(), px: config.lightroom.px, ...job })}\n`);
  // The plug-in stops as soon as the job is gone, however this ends.
  const cancel = () => rmSync(at.job(), { force: true });
  process.once('exit', cancel);
  try {
    await log.stage('open Lightroom', async () => {
      await placePlugin();
      if (!await fresh()) {
        if (await lr.running()) throw new Error(`${config.lightroom.app} is open with another catalog. Quit it, then try again.`);
        await lr.open();
      }
      const until = Date.now() + config.lightroom.openMs;
      while (!await fresh()) { if (Date.now() > until) throw new Error(`${config.lightroom.app} opened, but its preview plug-in didn't answer. Look at Lightroom: it may be asking you something.`); await wait(config.lightroom.pollMs); }
      if (pairs(await readFile(at.alive(), 'utf8')).version !== VERSION) throw new Error(`The preview plug-in has been updated. Quit ${config.lightroom.app}, then try again.`);
      // After a stop, Lightroom first finishes the film it was on. A new job before that would look to it like the old one going on.
      const free = Date.now() + config.lightroom.stallMs;
      while (pairs(await readFile(at.alive(), 'utf8').catch(() => 'state=working')).state === 'working') { if (Date.now() > free) throw new Error(`${config.lightroom.app} is still busy with other film previews. Try again once it has finished.`); await wait(config.lightroom.pollMs); }
    });
    await rm(at.out(), { recursive: true, force: true }); await mkdir(at.out(), { recursive: true });
    await work(send);
    // Everything is saved by now, so trouble here is noted and doesn't spoil the run. The next run clears what is left.
    await log.stage('clear the photos from Lightroom', () => clearUp()).catch((e: Error) => log.event('not-cleared', { why: e.message }));
  } finally { cancel(); process.removeListener('exit', cancel); await rm(at.out(), { recursive: true, force: true }); }
}

/** Has Lightroom put every film in the pack on the album's three photos, or the films named on all of them. Claude is not used. */
export async function films(db: Db, log: Log, runId: number, proposal: number, lr: Lightroom = classic, only?: string[], early = false, named?: number[], frames?: string[]): Promise<void> {
  const plan = await log.stage('read the film pack', () => planFilms(db, runId, proposal, only, early, named, frames));
  if (plan.problem) throw new Error(plan.problem);
  const total = toMake(plan);
  log.event('films-found', { films: plan.looks.length, photos: plan.photos.map((p) => p.name), toMake: total, notReady: plan.photos.filter((p) => !p.ready).length });
  if (!total) return;
  plan.photos = plan.photos.filter((p) => p.todo.length); // the others need nothing from Lightroom
  const asked = plan.photos, used = plan.looks.filter((l) => plan.photos.some((p) => p.todo.includes(l.id))), number = new Map(used.map((l, i) => [l.id, i + 1]));
  await withLightroom(log, lr, async (send) => {
    const raw = plan.photos.filter((p) => !p.ready);
    if (raw.length) {
      const failed = await log.stage('get the photos ready', (progress) => makeReady(db, log, lr, send, raw, (done) => progress(done, raw.length)));
      // One bad photo doesn't spoil the album. Its pictures say why they are missing.
      for (const p of plan.photos) if (failed.has(p.photo)) for (const l of p.todo) db.prepare("INSERT INTO film_render (photo_id, look_id, problem) SELECT ?, ?, problem FROM film_unready WHERE photo_id = ? ON CONFLICT DO UPDATE SET problem = excluded.problem").run(p.photo, l, p.photo);
      plan.photos = plan.photos.filter((p) => !failed.has(p.photo));
    }
    await log.stage('put the films on the photos', async (progress) => {
      await place(db, plan.photos.map((p) => ({ ...p, ready: true })));
      const id = `${Date.now()}f`;
      await send(id, { looks: used.map((l) => ({ id: l.id, settings: l.settings })), photos: plan.photos.map((p) => ({ id: p.photo, path: smallOf(p), base: baseOf(db, p.photo), looks: Object.fromEntries(p.todo.map((t) => [`n${number.get(t)}`, true])) })) });
      await collect(db, lr, plan, id, toMake(plan), howMany(plan, !!only, progress));
    });
  });
  const bad = asked.flatMap((p) => db.prepare("SELECT look_id, problem FROM film_render WHERE photo_id = ? AND problem <> ''").all(p.photo) as { look_id: string; problem: string }[]);
  log.event('films-made', { pictures: total - bad.length, failed: bad.length, firstProblem: bad[0]?.problem });
}
const baseOf = (db: Db, photo: string) => JSON.parse((db.prepare('SELECT base FROM film_base WHERE photo_id = ?').get(photo) as { base: string }).base) as Record<string, number>;

/** Watches the plug-in at work. take() deals with a finished file and says so. */
async function watch(lr: Lightroom, job: string, files: () => Promise<string[]>, take: (file: string) => Promise<void>, missing: () => string | false): Promise<void> {
  let last = Date.now();
  for (;;) {
    const said = pairs(await readFile(at.alive(), 'utf8').catch(() => '')), over = said.job === job && (said.state === 'done' || said.state === 'failed');
    // The state is read before the folder, so nothing finished in between is missed.
    const some = await files();
    for (const f of some) { await take(f); last = Date.now(); }
    if (said.job === job && said.state === 'failed') throw new Error(`Lightroom stopped: ${reason(said.error ?? '') || 'it gave no reason'}`);
    if (over) { const left = missing(); if (left) throw new Error(`Lightroom finished early, with ${left} missing`); return; }
    if (!await fresh() && !await lr.running()) throw new Error(CLOSED);
    if (Date.now() - last > config.lightroom.stallMs) throw new Error(`No new picture from Lightroom for ${Math.round(config.lightroom.stallMs / 60_000)} minutes. Look at Lightroom: it may be asking you something.`);
    await wait(some.length ? 50 : config.lightroom.pollMs);
  }
}

/** The slow part, done once for each photo: its small raw copy, the brightness every film starts from, and a picture without a film. Each photo is kept as soon as it is done. */
export async function makeReady(db: Db, log: Log, lr: Lightroom, send: Send, photos: FilmPhoto[], progress: (done: number) => void): Promise<Set<string>> {
  const failed = new Map<string, string>(); let done = 0;
  await mkdir(paths.raw(), { recursive: true });
  for (let i = 0; i < photos.length; i += config.lightroom.batch) {
    const part = photos.slice(i, i + config.lightroom.batch), id = `${Date.now()}r${i}`, left = new Set(part.map((p) => p.photo));
    await place(db, part);
    await send(id, { ready: true, photos: part.map((p) => ({ id: p.photo, path: copyOf(p), base: p.base })) });
    await watch(lr, id, async () => (await Promise.all([...left].map(async (p) => (await readdir(join(at.out(), p)).catch(() => [])).filter((f) => /^ready\.(txt|err)$/.test(f)).map((f) => `${p}/${f}`)))).flat(), async (f) => {
      const photo = f.split('/')[0], from = join(at.out(), photo), said = await readFile(join(at.out(), f), 'utf8');
      if (f.endsWith('.err')) { const why = reason(said) || 'Lightroom gave no reason'; failed.set(photo, why); db.prepare('INSERT INTO film_unready (photo_id, problem) VALUES (?,?) ON CONFLICT DO UPDATE SET problem = excluded.problem').run(photo, why.slice(0, 300)); log.event('not-ready', { photo: part.find((p) => p.photo === photo)!.name, why }); }
      else {
        // Lightroom's own details go; the picture stays as it made it. Read as bytes: given a path, sharp can hand back an earlier file of the same name.
        await writeAtomic(filmPath(photo, 'base'), await plain(await readFile(join(from, 'base.jpg'))));
        await copyFile(join(at.photos(), `${photo}-small.dng`), `${rawPath(photo)}.part`, constants.COPYFILE_FICLONE); await rename(`${rawPath(photo)}.part`, rawPath(photo));
        db.prepare('DELETE FROM film_unready WHERE photo_id = ?').run(photo);
        const values = Object.fromEntries(Object.entries(pairs(said)).map(([k, v]) => [k, Number(v)]));
        db.prepare('INSERT INTO film_base (photo_id, base) VALUES (?,?) ON CONFLICT DO UPDATE SET base = excluded.base').run(photo, JSON.stringify(values));
      }
      left.delete(photo); await rm(from, { recursive: true, force: true }); progress(++done);
    }, () => left.size > 0 && `${left.size} photos`);
    if (failed.size === done && done >= 3) throw new Error(`None of the first ${done} photos could be made ready: ${[...failed.values()][0]}`);
  }
  return new Set(failed.keys());
}
const plain = (jpeg: Buffer) => sharp(jpeg, { failOn: 'error' }).toColourspace('srgb').jpeg({ quality: 88 }).toBuffer();
const smallOf = (p: { photo: string }) => join(at.photos(), `${p.photo}-small.dng`);
const copyOf = (p: { photo: string; path: string }) => join(at.photos(), `${p.photo}${extname(p.path).toLowerCase()}`);

/** Deletes the small raw copies of these photos once their trip is finished, and anything of ours a run left in Lightroom. The pictures stay. */
export async function forget(db: Db, log: Log, photos: string[], lr: Lightroom = classic): Promise<void> {
  for (const p of photos) await rm(rawPath(p), { force: true });
  db.prepare('DELETE FROM film_unready WHERE photo_id IN (SELECT value FROM json_each(?))').run(JSON.stringify(photos));
  await leaveLightroom(log, lr);
}

/** Whether a job that was stopped left copies behind, in Lightroom or beside its catalog. The files go last, so while any photo is still in Lightroom its file is here. */
export function leftovers(): boolean {
  const list = (dir: string) => { try { return readdirSync(dir); } catch { return []; } };
  return list(at.photos()).some((f) => OURS.test(f)) || list(at.out()).length > 0;
}
/** Whether a job is under way, perhaps one started in Terminal. One that was killed leaves its job file, which counts for a while only. */
export function inUse(): boolean {
  const old = age(at.job()); if (old === Infinity) return false;
  let said = ''; try { said = readFileSync(at.alive(), 'utf8'); } catch { /* it isn't open */ }
  return old < 600_000 || answering() && pairs(said).state === 'working';
}
/** Takes what stopped jobs left out of Lightroom, and deletes those copies. */
export async function tidy(log: Log, lr: Lightroom = classic): Promise<void> {
  if (!leftovers()) return;
  await withLightroom(log, lr, async () => {});
  if (leftovers()) throw new Error(`${config.lightroom.app} still has some of the copies it worked on. Look at Lightroom: it may be asking you something.`);
}
/** The same at the end of a trip. Trouble here is noted: that shouldn't hang on Lightroom. The pages do it themselves afterwards, in Lightroom's own lane, because it may be busy with another trip. */
export async function leaveLightroom(log: Log, lr: Lightroom = classic): Promise<void> {
  if (process.env.ALBUMS_FROM_PAGE) return;
  if (inUse()) return void log.event('not-cleared', { why: 'Lightroom is busy with another job, which clears this too' });
  await tidy(log, lr).catch((e: Error) => log.event('not-cleared', { why: e.message }));
}

/** Takes the copies out of the previews catalog, then deletes them. Only files this tool named are deleted. */
export async function clearUp(id = `${Date.now()}c`): Promise<void> {
  await writeAtomic(at.job(), `return ${lua({ id, clear: true })}\n`);
  const until = Date.now() + config.lightroom.clearMs;
  for (;;) {
    const said = pairs(await readFile(at.alive(), 'utf8').catch(() => ''));
    if (said.job === id && said.state === 'done') break;
    if (said.job === id && said.state === 'failed') throw new Error(reason(said.error ?? ''));
    if (Date.now() > until) throw new Error('Lightroom did not answer');
    await wait(config.lightroom.pollMs);
  }
  for (const f of await readdir(at.photos())) if (OURS.test(f)) await rm(join(at.photos(), f), { force: true });
}
const OURS = /^[0-9a-f]{32}(-small\.dng|\.\w+)(\.part|\.away)?$/;

/**
 * How far it is, as the pages say it. Comparing films counts films: one is done once it is on every photo. The whole album in a few films counts pictures.
 * What was made before counts as done, so carrying on doesn't start again at nothing.
 */
export function howMany(plan: Pick<FilmPlan, 'looks' | 'photos'>, whole: boolean, progress: (done: number, total: number, of: { films: number; photos: number }) => void): (photo?: string, look?: string) => void {
  const left = new Map(plan.looks.map((l) => [l.id, new Set(plan.photos.filter((p) => p.todo.includes(l.id)).map((p) => p.photo))])), of = { films: plan.looks.length, photos: plan.photos.length }, total = whole ? of.films * of.photos : of.films;
  return (photo, look) => { if (photo) left.get(look!)?.delete(photo); progress(total - [...left.values()].reduce((n, x) => n + (whole ? x.size : Math.min(1, x.size)), 0), total, of); };
}

/** Takes in each picture as Lightroom finishes it, so stopping halfway keeps the rest. */
async function collect(db: Db, lr: Lightroom, plan: FilmPlan, job: string, total: number, made: (photo?: string, look?: string) => void): Promise<void> {
  const began = Date.now(), base = new Map<string, Buffer>(), alike = new Map<string, string[]>();
  for (const p of plan.photos) base.set(p.photo, await small(await readFile(filmPath(p.photo, 'base'))));
  let done = 0, failed = 0;
  const save = (photo: string, look: string, problem: string) => db.prepare('INSERT INTO film_render (photo_id, look_id, problem) VALUES (?,?,?) ON CONFLICT DO UPDATE SET problem = excluded.problem').run(photo, look, problem.slice(0, 300));
  const take = async (photo: string, look: string, from: string) => {
    const jpeg = await plain(await readFile(from)), tiny = await small(jpeg);
    if (unchanged(tiny, base.get(photo)!)) { failed++; save(photo, look, 'Lightroom showed the photo without the film'); }
    else { await writeAtomic(filmPath(photo, look), jpeg); save(photo, look, ''); const k = `${photo} ${tiny.toString('base64')}`; alike.set(k, [...alike.get(k) ?? [], look]); }
  };
  made();
  // Only the photos' own folders: Lightroom writes each picture in `making` first, and moves it when it is whole.
  await watch(lr, job, async () => (await Promise.all(plan.photos.map(async (p) => (await readdir(join(at.out(), p.photo)).catch(() => [])).map((f) => `${p.photo}/${f}`)))).flat().filter((f) => /\.(jpg|err)$/.test(f)), async (f) => {
    const [photo, file] = f.split('/'), look = file.replace(/\.\w+$/, ''), from = join(at.out(), f);
    if (file.endsWith('.err')) { save(photo, look, reason(await readFile(from, 'utf8')) || 'Lightroom could not do this one'); failed++; } else await take(photo, look, from);
    await rm(from); done++; made(photo, look);
    if (failed >= 6 && failed === done) throw new Error(`None of the first ${done} films worked: ${(db.prepare("SELECT problem FROM film_render WHERE photo_id = ? AND look_id = ?").get(photo, look) as { problem: string }).problem}`);
  }, () => done < total && `${total - done} pictures`);
  // Without a film's own colour table, Lightroom shows only its sliders and says nothing. Many films then come out exactly the same.
  for (const [k, same] of alike) if (same.length >= 3) for (const look of same) { save(k.split(' ')[0], look, 'Lightroom showed several films as the same picture'); await rm(filmPath(k.split(' ')[0], look), { force: true }); }
  if (total >= 100) db.prepare("INSERT INTO meta (key, value) VALUES ('film-secs', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String((Date.now() - began) / 1000 / total));
}
