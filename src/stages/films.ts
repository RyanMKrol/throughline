import { execFile } from 'node:child_process';
import { constants, existsSync, rmSync } from 'node:fs';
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
import { catalogPath, filmPath, filmState, wholeState } from '../previews.ts';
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
const fresh = async () => { const s = await stat(at.alive()).catch(() => null); return !!s && Date.now() - s.mtimeMs < config.lightroom.aliveMs; };
/** The plug-in's version. The one Lightroom has loaded must match, or the two halves could misunderstand each other. */
const VERSION = '5';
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

export interface FilmPlan { proposal: number; title: string; looks: Look[]; photos: { photo: string; path: string; name: string; bytes: number; base: Record<string, number> | null; picture: boolean; todo: string[] }[]; problem?: string }

/** Every film on the album's three photos or, when some films are named, just those on all of its photos. */
export async function planFilms(db: Db, runId: number, proposal: number, only?: string[]): Promise<FilmPlan> {
  const a = db.prepare('SELECT a.id, p.title FROM album a JOIN proposal p ON p.id = a.proposal_id WHERE p.id = ? AND p.run_id = ?').get(proposal, runId) as { id: number; title: string } | undefined;
  if (!a) throw new Refused('That album is no longer picked.');
  const all = await findLooks(), found = only ? all.filter((l) => only.includes(l.id)) : all;
  if (all.length) saveLooks(db, all);
  const chosen = (db.prepare('SELECT shot_id FROM album_shot WHERE album_id = ? ORDER BY position').all(a.id) as { shot_id: number }[]).map((r) => r.shot_id);
  const shots = new Map(runShots(db, runId).map((s) => [s.id, s])), plan: FilmPlan = { proposal, title: a.title, looks: found, photos: [] };
  if (!chosen.length) return { ...plan, problem: 'Choose some photos for this album first.' };
  if (all.length && !found.length) return { ...plan, problem: only!.length ? 'Those films are no longer in your pack.' : 'Shortlist some films first.' };
  if (!found.length) return { ...plan, problem: `No RNI film profiles were found on this Mac. Looked in ${config.lightroom.packFolders.join(', ')}.` };
  for (const p of only ? wholeState(db, chosen, shots, found.map((l) => l.id)).photos : filmState(db, proposal, chosen, shots).photos) {
    const files = db.prepare('SELECT path, bytes FROM photo_file WHERE photo_id = ? ORDER BY path').all(p.photo) as { path: string; bytes: number }[];
    const f = files.find((x) => RAW.has(extname(x.path).toLowerCase())) ?? files[0], name = shots.get(p.shot)!.name;
    if (!f || !existsSync(f.path)) return { ...plan, problem: `${f?.path ?? name} is missing. If you moved it, read the photos again.` };
    plan.photos.push({ photo: p.photo, path: f.path, name, bytes: f.bytes, base: p.base, picture: !existsSync(filmPath(p.photo, 'base')), todo: found.map((l) => l.id).filter((id) => !p.done.includes(id) || !existsSync(filmPath(p.photo, id))) });
  }
  if (!existsSync(catalogPath())) plan.problem = 'Lightroom needs a one-off setup on this Mac before it can make previews.';
  else if (toMake(plan)) {
    // The copies usually take no space, but do when the photos are on another disk.
    const need = plan.photos.reduce((b, p) => b + p.bytes, 0) + toMake(plan) * 1e6 + config.lightroom.spareBytes, free = await disk.free(config.lightroom.folder);
    if (free !== null && free < need) plan.problem = `This Mac has ${(free / 1e9).toFixed(1)} GB free, and making previews needs about ${(need / 1e9).toFixed(1)} GB. Free some space first.`;
  }
  return plan;
}
export const toMake = (p: FilmPlan) => p.photos.reduce((n, x) => n + x.todo.length, 0);

/** Lightroom puts where the error happened in front of what it was. */
const reason = (s: string) => s.replace(/^.*?\.lua:\d+: /s, '').trim();
/** A tiny copy of the picture as plain numbers, to tell whether a film changed anything. */
const small = (jpeg: Buffer) => sharp(jpeg).resize(48, 48, { fit: 'fill' }).removeAlpha().raw().toBuffer();
export function unchanged(a: Buffer, b: Buffer): boolean { let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]); return d / a.length < 0.4; }

/** Has Lightroom put every film in the pack on the album's three photos, or the films named on all of them. Claude is not used. */
export async function films(db: Db, log: Log, runId: number, proposal: number, lr: Lightroom = classic, only?: string[]): Promise<void> {
  const plan = await log.stage('read the film pack', () => planFilms(db, runId, proposal, only));
  if (plan.problem) throw new Error(plan.problem);
  const total = toMake(plan);
  log.event('films-found', { films: plan.looks.length, photos: plan.photos.map((p) => p.name), toMake: total });
  if (!total && plan.photos.every((p) => !p.picture)) return;
  plan.photos = plan.photos.filter((p) => p.todo.length || p.picture); // the others need nothing from Lightroom

  await log.stage('copy the photos', async () => {
    await mkdir(at.photos(), { recursive: true });
    for (const p of plan.photos) {
      // Lightroom works on this copy, never on the original. On the same disk it is a clone that takes no extra space.
      const to = copyOf(p);
      if ((await stat(to).catch(() => null))?.size === p.bytes) continue;
      const known = db.prepare('SELECT fingerprint FROM photo_file WHERE path = ?').get(p.path) as { fingerprint: string } | undefined;
      if (known && (await fingerprint(p.path)).id !== known.fingerprint) throw new Error(`${p.path} has changed since it was read`);
      await copyFile(p.path, `${to}.part`, constants.COPYFILE_FICLONE); await rename(`${to}.part`, to);
    }
  });

  const id = `${Date.now()}`, used = plan.looks.filter((l) => plan.photos.some((p) => p.todo.includes(l.id))), number = new Map(used.map((l, i) => [l.id, i + 1]));
  const send = (id: string, photos: FilmPlan['photos']) => writeAtomic(at.job(), `return ${lua({ id, out: at.out(), px: config.lightroom.px, looks: used.map((l) => ({ id: l.id, settings: l.settings })), photos: photos.map((p) => ({ id: p.photo, path: copyOf(p), base: p.base, picture: p.picture, looks: Object.fromEntries(p.todo.map((t) => [`n${number.get(t)}`, true])) })) })}\n`);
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
    await log.stage('put the films on the photos', async (progress) => {
      let before = 0;
      for (let i = 0; i < plan.photos.length; i += config.lightroom.batch) {
        const part = { ...plan, photos: plan.photos.slice(i, i + config.lightroom.batch) }, name = `${id}-${i}`;
        await send(name, part.photos);
        await collect(db, part, name, toMake(part), (done) => progress(before + done, total));
        before += toMake(part);
      }
    });
    // The previews are safe by now, so trouble here is noted and doesn't spoil the run. The next run clears what is left.
    await log.stage('clear the photos from Lightroom', () => clearUp(`${id}c`)).catch((e: Error) => log.event('not-cleared', { why: e.message }));
  } finally { cancel(); process.removeListener('exit', cancel); await rm(at.out(), { recursive: true, force: true }); }
  const bad = plan.photos.flatMap((p) => db.prepare("SELECT look_id, problem FROM film_render WHERE photo_id = ? AND problem <> ''").all(p.photo) as { look_id: string; problem: string }[]);
  log.event('films-made', { pictures: total - bad.length, failed: bad.length, firstProblem: bad[0]?.problem });
}
const copyOf = (p: { photo: string; path: string }) => join(at.photos(), `${p.photo}${extname(p.path).toLowerCase()}`);

/** Takes the copies out of the previews catalog, then deletes them. Only files this tool named are deleted. */
async function clearUp(id: string): Promise<void> {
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
const OURS = /^[0-9a-f]{32}(-small\.dng|\.\w+)(\.part)?$/;

/** Takes in each picture as Lightroom finishes it, so stopping halfway keeps the rest. */
async function collect(db: Db, plan: FilmPlan, job: string, total: number, progress: (done: number, total: number) => void): Promise<void> {
  const began = Date.now(), base = new Map<string, Buffer>(), alike = new Map<string, string[]>();
  for (const p of plan.photos) if (!p.picture) base.set(p.photo, await small(await readFile(filmPath(p.photo, 'base'))));
  let done = 0, failed = 0, last = Date.now();
  const save = (photo: string, look: string, problem: string) => db.prepare('INSERT INTO film_render (photo_id, look_id, problem) VALUES (?,?,?) ON CONFLICT DO UPDATE SET problem = excluded.problem').run(photo, look, problem.slice(0, 300));
  const take = async (photo: string, look: string, from: string) => {
    // Lightroom's own details go; the picture stays as it made it. Read as bytes: given a path, sharp can hand back an earlier file of the same name.
    const jpeg = await sharp(await readFile(from), { failOn: 'error' }).toColourspace('srgb').jpeg({ quality: 88 }).toBuffer(), tiny = await small(jpeg);
    if (look === 'base') {
      const values = Object.fromEntries(Object.entries(pairs(await readFile(from.replace(/\.jpg$/, '.txt'), 'utf8'))).map(([k, v]) => [k, Number(v)]));
      await writeAtomic(filmPath(photo, 'base'), jpeg); base.set(photo, tiny);
      db.prepare('INSERT INTO film_base (photo_id, base) VALUES (?,?) ON CONFLICT DO UPDATE SET base = excluded.base').run(photo, JSON.stringify(values));
      return;
    }
    if (unchanged(tiny, base.get(photo)!)) { failed++; save(photo, look, 'Lightroom showed the photo without the film'); }
    else { await writeAtomic(filmPath(photo, look), jpeg); save(photo, look, ''); const k = `${photo} ${tiny.toString('base64')}`; alike.set(k, [...alike.get(k) ?? [], look]); }
    progress(++done, total);
  };
  progress(0, total);
  for (;;) {
    const said = pairs(await readFile(at.alive(), 'utf8').catch(() => '')), over = said.job === job && (said.state === 'done' || said.state === 'failed');
    // The state is read before the folder, so nothing finished in between is missed.
    // Only the photos' own folders: Lightroom writes each picture in `making` first, and moves it when it is whole.
    const files = (await Promise.all(plan.photos.map(async (p) => (await readdir(join(at.out(), p.photo)).catch(() => [])).map((f) => `${p.photo}/${f}`)))).flat()
      .filter((f) => /\.(jpg|err)$/.test(f)).sort((a, b) => Number(/base\.jpg$/.test(b)) - Number(/base\.jpg$/.test(a)));
    for (const f of files) {
      const [photo, file] = f.split(/[/\\]/), look = file.replace(/\.\w+$/, ''), from = join(at.out(), f);
      if (file.endsWith('.err')) { save(photo, look, reason(await readFile(from, 'utf8')) || 'Lightroom could not do this one'); failed++; progress(++done, total); } else await take(photo, look, from);
      await rm(from); last = Date.now();
      if (failed >= 6 && failed === done) throw new Error(`None of the first ${done} films worked: ${(db.prepare("SELECT problem FROM film_render WHERE photo_id = ? AND look_id = ?").get(photo, look) as { problem: string }).problem}`);
    }
    if (said.job === job && said.state === 'failed') throw new Error(`Lightroom stopped: ${reason(said.error ?? '') || 'it gave no reason'}`);
    if (over) { if (done < total) throw new Error(`Lightroom finished early, with ${total - done} pictures missing`); break; }
    if (Date.now() - last > config.lightroom.stallMs) throw new Error(`No new picture from Lightroom for ${Math.round(config.lightroom.stallMs / 60_000)} minutes. Look at Lightroom: it may be asking you something.`);
    await wait(files.length ? 50 : config.lightroom.pollMs);
  }
  // Without a film's own colour table, Lightroom shows only its sliders and says nothing. Many films then come out exactly the same.
  for (const [k, same] of alike) if (same.length >= 3) for (const look of same) { save(k.split(' ')[0], look, 'Lightroom showed several films as the same picture'); await rm(filmPath(k.split(' ')[0], look), { force: true }); }
  if (total >= 100) db.prepare("INSERT INTO meta (key, value) VALUES ('film-secs', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String((Date.now() - began) / 1000 / total));
}
