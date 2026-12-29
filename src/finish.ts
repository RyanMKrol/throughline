import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { backupsOf, backupStage } from './backup.ts';
import { config, paths } from './config.ts';
import { finishStage, getRun, stagesDone, type Db, type Run } from './db.ts';
import { copiedOut, homeOf, planExport, upToDate } from './export.ts';
import { clearCopies, fingerprint, previewPath } from './images.ts';
import type { Log } from './log.ts';
import { gb, n, type Plan } from './plans.ts';
import { Refused } from './refused.ts';
import { lensOf } from './post.ts';
import { forget } from './stages/films.ts';

/** Moves things to the Mac's Bin, where you can still put them back. Swapped out in tests. */
export const bin = {
  move: (all: string[]) => new Promise<void>((ok, no) => {
    if (process.platform !== 'darwin') return no(new Refused('Moving things to the Bin only works on a Mac.'));
    execFile('osascript', ['-l', 'JavaScript', '-e', `function run(a) { ObjC.import('Foundation'); for (const p of a) { const e = $(); if (!$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(p), null, e)) throw new Error(p + ': ' + ObjC.unwrap(e.localizedDescription)); } }`, ...all],
      { maxBuffer: 1e7 }, (e, _, err) => (e ? no(new Error(`Could not move to the Bin. ${err.trim().replace(/^.*?execution error: (Error: )*|\s*\(-?\d+\)$/g, '') || e.message}`)) : ok()));
  }),
};

/** Why nothing in a finished trip can be changed. */
export const boxed = (run: Run) => `${run.name} is boxed up, so nothing in it changes any more. To go on with it, put its originals back and open it again.`;

/** Whether every original of a finished trip is back in its place. The trip stays done until the owner opens it again: they may only want to look. */
export const returned = (db: Db, run: Run): boolean => {
  const all = db.prepare('SELECT f.path FROM photo_file f JOIN shot_photo s ON s.photo_id = f.photo_id JOIN run_shot x ON x.shot_id = s.shot_id WHERE x.run_id = ?').all(run.id) as { path: string }[];
  return all.length > 0 && all.every((f) => existsSync(f.path));
};

interface File { path: string; fingerprint: string; bytes: number }
const LITTER = /^(\.DS_Store|\.localized|\._.*|Thumbs\.db)$/i;

/** This trip's own originals that are still in its folder, and whatever else is in there. Only what the tool read may go. */
async function originals(db: Db, run: Run): Promise<{ files: File[]; others: string[] }> {
  const root = await realpath(run.folder).catch(() => null);
  if (!root) return { files: [], others: [] };
  const known = new Map((db.prepare('SELECT f.path, f.fingerprint, f.bytes FROM photo_file f JOIN shot_photo s ON s.photo_id = f.photo_id JOIN run_shot x ON x.shot_id = s.shot_id WHERE x.run_id = ?').all(run.id) as File[]).map((f) => [f.path, f]));
  const files: File[] = [], others: string[] = [];
  for (const e of await readdir(run.folder, { recursive: true, withFileTypes: true })) {
    if (e.isDirectory() || LITTER.test(e.name)) continue;
    const path = join(e.parentPath, e.name), f = known.get(path);
    if (f && e.isFile() && (await stat(path)).size === f.bytes) files.push(f); else others.push(path);
  }
  return { files, others };
}

/** The folder can go as one thing when nothing else is in it, unless it is a place macOS or you need. */
const wholeFolder = (folder: string, others: string[]) => !others.length && ![homedir(), config.folder, ...['Desktop', 'Documents', 'Downloads', 'Pictures'].map((d) => join(homedir(), d))].includes(folder) && folder.split(sep).filter(Boolean).length > 1;

export const size = async (files: string[]) => (await Promise.all(files.map((f) => stat(f).then((s) => s.size, () => 0)))).reduce((a, b) => a + b, 0);

/** What the archive holds: everything you and Claude decided, and a picture of every photo. It is the data folder itself, so nothing is copied. */
async function kept(db: Db, run: Run) {
  const photos = (db.prepare('SELECT s.photo_id id FROM shot_photo s JOIN run_shot x ON x.shot_id = s.shot_id WHERE x.run_id = ?').all(run.id) as { id: string }[]).map((p) => p.id);
  const films = (await Promise.all(photos.map(async (p) => (await readdir(join(paths.films(), p)).catch(() => [])).map((f) => join(paths.films(), p, f))))).flat();
  return { photos, previews: photos.filter((p) => existsSync(previewPath(p))).length, films: films.length, bytes: await size([...photos.map(previewPath), ...films, paths.db()]) };
}

export async function planFinish(db: Db, run: Run): Promise<Plan & { files: File[]; others: string[]; albums: string[]; photos: string[] }> {
  const { files, others } = await originals(db, run), k = await kept(db, run), home = homeOf(run);
  const plans = await planExport(db, run, home), out = plans.filter((p) => copiedOut(p, run)), waiting = plans.filter((p) => p.final && !upToDate(p, run)), never = plans.filter((p) => !p.final && !out.includes(p)), bytes = files.reduce((s, f) => s + f.bytes, 0), whole = wholeFolder(run.folder, others);
  const shared = db.prepare("SELECT r.name FROM run r WHERE r.id != ? AND json_extract(r.stages, '$.finish') IS NULL AND EXISTS (SELECT 1 FROM run_shot a JOIN run_shot b ON b.shot_id = a.shot_id WHERE a.run_id = r.id AND b.run_id = ?)").get(run.id, run.id) as { name: string } | undefined;
  const queued = db.prepare("SELECT p.title FROM film_queue q JOIN proposal p ON p.id = q.proposal_id JOIN album a ON a.proposal_id = p.id WHERE p.run_id = ? AND q.problem = ''").get(run.id) as { title: string } | undefined;
  const noPicture = k.photos.length - k.previews;
  return {
    files, others, albums: out.map((p) => p.dir), photos: k.photos,
    lines: [
      // Also how it looks after a stop just before the end.
      !files.length ? `The originals are no longer in ${run.folder}, so there is nothing to move.` : `Goes to the Bin: ${whole ? `the folder ${run.folder}, with ` : ''}${n(files.length, 'original file')} (${gb(bytes)})${whole ? '' : ` from ${run.folder}`}. You can put them back until you empty the Bin.`,
      ...(others.length ? [`Stays in that folder: ${n(others.length, 'file')} this trip didn't read, or that changed since, such as ${others.slice(0, 3).map((o) => o.slice(run.folder.length + 1)).join(', ')}.`] : []),
      ...(never.length ? [`Not finalized, so never copied to a folder: ${never.map((p) => p.title).join(', ')}. ${never.length === 1 ? 'Its' : 'Their'} photos, order and film stay listed here, but the originals go with the rest.`] : []),
      `Is kept here: your marks, themes, notes, albums and film choices, Claude's answers, a ${config.prepare.previewPx} pixel picture of ${n(k.previews, 'photo')}${k.films ? ` and ${n(k.films, 'film preview')}` : ''}. That is about ${gb(k.bytes)}. New trips go on learning from it.`,
      ...(files.length && ['Desktop', 'Documents'].some((d) => run.folder.startsWith(join(homedir(), d) + sep)) ? ['If your Desktop and Documents are in iCloud Drive, they go from there and from your other devices too. Photos is separate.'] : []),
      `First, a backup goes in ${backupsOf(run)}: one text file with everything decided, by photo name. With it and the photos, the trip can be made again from nothing.`,
      'After this, the trip is closed: you can see its albums and copy the text of the posts, but change nothing. With its originals back in their folder it can be opened again.',
    ],
    problem: stagesDone(run).finish ? 'This trip is already finished.'
      : queued ? `${queued.title} is waiting for film previews, which need the originals. Let them finish, or take it out of the queue first.`
      : shared ? `${shared.name} uses some of the same photos. Finish that trip first.`
      : noPicture ? `${n(noPicture, 'photo')} would have no picture left here. Read the photos again first.`
      : waiting.length ? `${waiting.map((p) => p.title).join(', ')}: finalized, but not copied to a folder, or changed since. Copy each one under "Ready to post" first, or remove it there if you don't want it.` : undefined,
  };
}

/** Moves the originals to the Bin, once you have said the albums are in Lightroom. Stopped part-way, it carries on with what is left. */
export async function finishTrip(db: Db, log: Log, runId: number, albumsToo: boolean): Promise<void> {
  const run = getRun(db, String(runId)), p = await log.stage('check', () => planFinish(db, run));
  if (p.problem) throw new Refused(p.problem);
  // Look inside every file once more: only what was read, and has a picture here, may go. A post can still be drafted afterwards, so its lens is kept.
  const keepLens = async (f: File, head: Buffer) => { if (db.prepare('SELECT 1 FROM photo p JOIN photo_file f ON f.photo_id = p.id WHERE f.fingerprint = ? AND COALESCE(p.lens, \'\') = \'\'').get(f.fingerprint)) db.prepare('UPDATE photo SET lens = ? WHERE id = (SELECT photo_id FROM photo_file WHERE fingerprint = ?)').run(await lensOf(f.path, head), f.fingerprint); };
  const sure: File[] = [];
  await log.stage('check every original', async (progress) => {
    for (const [i, f] of p.files.entries()) { const { id, head } = await fingerprint(f.path); if (id === f.fingerprint) { sure.push(f); await keepLens(f, head); } else { p.others.push(f.path); log.event('left', { file: f.path, why: 'changed since it was read' }); } progress(i + 1, p.files.length); }
  });
  await backupStage(db, log, run); // nothing moves without one. It comes after the lenses, so that it has those too
  if (sure.length) await log.stage('move to the Bin', async (progress) => {
    if (wholeFolder(run.folder, p.others)) { log.event('binning', { folder: run.folder, files: sure.length }); await bin.move([run.folder]); }
    else for (let i = 0; i < sure.length; i += 50) { const some = sure.slice(i, i + 50).map((f) => f.path); log.event('binning', { files: some }); await bin.move(some); progress(i + some.length, sure.length); }
  });
  if (albumsToo && p.albums.length) await log.stage('move the album copies to the Bin', async () => { log.event('binning', { albums: p.albums }); await bin.move(p.albums); });
  // The small raw copies are of no use without the originals' trip, and Lightroom's own catalog must not keep any of them.
  await log.stage('clear what was ready for films', () => forget(db, log, p.photos));
  // Page-sized copies are made again whenever a page needs them.
  await log.stage('clear small copies', () => clearCopies(new Set(p.photos)));
  // One that stopped would wait for you for ever: without the originals it can't be made.
  db.prepare('DELETE FROM film_queue WHERE proposal_id IN (SELECT id FROM proposal WHERE run_id = ?)').run(runId);
  finishStage(db, runId, 'finish', { files: sure.length, bytes: sure.reduce((s, f) => s + f.bytes, 0), left: p.others.length, albums: albumsToo ? p.albums.length : 0 });
  log.event('finished-trip', { files: sure.length, left: p.others.length });
}
