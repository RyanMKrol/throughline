import { constants, existsSync } from 'node:fs';
import { copyFile, link, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import Database from 'better-sqlite3';
import { backupsOf, backupStage, decided } from './backup.ts';
import { config, paths } from './config.ts';
import { getRun, stagesDone, usedId, type Db, type Run } from './db.ts';
import { copies, homeOf, safe } from './export.ts';
import { bin, size } from './finish.ts';
import { clearCopies, previewPath } from './images.ts';
import { pool, type Log } from './log.ts';
import { gb, n, type Plan } from './plans.ts';
import { rawPath } from './previews.ts';
import { classic, leaveLightroom, type Lightroom } from './stages/films.ts';

const HAS = '(SELECT value FROM json_each(?))';
const ids = (db: Db, sql: string, ...of: unknown[]) => (db.prepare(sql).all(...of) as { id: number }[]).map((r) => r.id);
/** Where a photo is used, by a trip or by one of a trip's themes, whether chosen or only suggested. */
const USES = ['proposal_shot', 'fit', 'film_photo'].map((t) => `SELECT x.shot_id id, p.run_id run FROM ${t} x JOIN proposal p ON p.id = x.proposal_id`)
  .concat(['album_shot', 'album_cut', 'album_crop'].map((t) => `SELECT x.shot_id id, p.run_id run FROM ${t} x JOIN album a ON a.id = x.album_id JOIN proposal p ON p.id = a.proposal_id`), 'SELECT shot_id id, run_id run FROM run_shot').join(' UNION ');

/** What belongs to this trip alone. A photo that another trip uses too is left out, so it keeps its mark and its pictures. */
function belongings(db: Db, run: Run) {
  const inside = (path: string) => path.startsWith(run.folder + sep);
  const used = db.prepare(USES).all() as { id: number; run: number }[], elsewhere = new Set(used.filter((u) => u.run !== run.id).map((u) => u.id)), anywhere = new Set(used.map((u) => u.id));
  // A photo you took out of the folder before reading it again is in no trip any more, but its mark would still count.
  const files = db.prepare('SELECT f.photo_id photo, f.path, s.shot_id shot FROM photo_file f LEFT JOIN shot_photo s ON s.photo_id = f.photo_id').all() as { photo: string; path: string; shot: number | null }[];
  const dropped = files.filter((f) => f.shot !== null && !anywhere.has(f.shot) && inside(f.path)).map((f) => f.shot!);
  const shots = [...new Set([...used.filter((u) => u.run === run.id).map((u) => u.id), ...dropped])].filter((s) => !elsewhere.has(s));
  // Read by a run that was stopped before it had sorted its photos.
  const loose = files.filter((f) => f.shot === null && inside(f.path)).map((f) => f.photo);
  const photos = [...new Set([...(db.prepare(`SELECT photo_id id FROM shot_photo WHERE shot_id IN ${HAS}`).all(JSON.stringify(shots)) as { id: string }[]).map((p) => p.id), ...loose])];
  return { shots, photos, proposals: ids(db, 'SELECT id FROM proposal WHERE run_id = ?', run.id), shared: ids(db, 'SELECT shot_id id FROM run_shot WHERE run_id = ?', run.id).filter((s) => elsewhere.has(s)) };
}

/** The pictures made of these photos, apart from the page-sized copies. */
async function pictures(photos: string[]): Promise<string[]> {
  const films = (await Promise.all(photos.map(async (p) => (await readdir(join(paths.films(), p)).catch(() => [])).map((f) => join(paths.films(), p, f))))).flat();
  return [...photos.flatMap((p) => [previewPath(p), rawPath(p)]).filter((f) => existsSync(f)), ...films];
}

export async function planReset(db: Db, run: Run): Promise<Plan & { albums: string[]; again: boolean }> {
  const { shots, photos, proposals, shared } = belongings(db, run), num = (sql: string, ...of: unknown[]) => (db.prepare(sql).get(...of) as { n: number }).n;
  const marks = num(`SELECT COUNT(*) n FROM taste WHERE mark IS NOT NULL AND shot_id IN ${HAS}`, JSON.stringify(shots)), picked = num(`SELECT COUNT(*) n FROM album WHERE proposal_id IN ${HAS}`, JSON.stringify(proposals)), places = num('SELECT COUNT(*) n FROM outing WHERE run_id = ? AND confirmed = 1', run.id);
  const home = homeOf(run), albums = [...(await copies(db, run, home)).values()].filter((a) => a.state !== 'none').map((a) => a.dir);
  const finished = !!stagesDone(run).finish, there = existsSync(run.folder), others = (db.prepare(`SELECT DISTINCT r.name FROM run r JOIN run_shot x ON x.run_id = r.id WHERE r.id <> ? AND x.shot_id IN ${HAS}`).all(run.id, JSON.stringify(shared)) as { name: string }[]).map((r) => r.name);
  return {
    albums, again: there && !finished,
    lines: [
      `Is cleared: ${run.name}, with ${[n(marks, 'mark'), ...(places ? [n(places, 'confirmed place')] : []), n(proposals.length, 'theme')].join(', ')} and ${n(picked, 'album')}. Also your chat with Claude about it, Claude's notes, the small pictures and the film previews of ${n(photos.length, 'photo')} (${gb(await size(await pictures(photos)))}).`,
      finished ? 'You finished this trip, so its originals already went to the Bin. To read it again, you would have to put them back first.'
        : there ? `Stays as it is: the photos themselves, in ${run.folder}. Nothing in that folder is touched, so you can read it again straight away.` : `The folder ${run.folder} is not there now. You would need it to start again.`,
      ...(shared.length ? [`${n(shared.length, 'photo')} of this trip ${shared.length === 1 ? 'is' : 'are'} also in ${others.join(', ') || 'another trip'}, and ${shared.length === 1 ? 'stays' : 'stay'} there with ${shared.length === 1 ? 'its mark' : 'their marks'}.`] : []),
      'New trips no longer learn from the marks, verdicts and notes you gave here.',
      "Claude's saved answers are kept and used again where they still fit, which saves some of your plan's allowance.",
      `There is no Undo for this.${decided(db, run.id) ? ` A backup is saved in ${backupsOf(run)} first. It is offered when you start a trip with these photos again, and brings everything back.` : ''} A copy of what is cleared goes to the Bin too.`,
    ],
  };
}

/** Forgets a trip, so it can start again. The originals are never touched. Until the last step but one nothing is lost, so a stop before that leaves the trip whole. */
export async function resetTrip(db: Db, log: Log, runId: number, albumsToo: boolean, lr: Lightroom = classic): Promise<void> {
  const run = getRun(db, String(runId)), p = await log.stage('check', () => planReset(db, run)), mine = belongings(db, run), all = await pictures(mine.photos);
  // The whole database is copied next, so a backup that can't be made is no reason to keep a trip you want gone.
  if (decided(db, run.id)) await backupStage(db, log, run).catch((e: Error) => log.event('no-backup', { why: e.message }));
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.'), folder = join(resets(), `Throughline reset, ${safe(run.name)}, ${stamp} UTC`);
  await log.stage('keep a copy', async (progress) => {
    await rm(dirname(folder), { recursive: true, force: true }); await mkdir(folder, { recursive: true }); // what a stopped one left
    await db.backup(join(folder, 'albums.sqlite'));
    const copy = new Database(join(folder, 'albums.sqlite'), { readonly: true });
    try { if (copy.pragma('quick_check', { simple: true }) !== 'ok' || !copy.prepare('SELECT 1 FROM run WHERE id = ?').get(run.id)) throw new Error('The copy of your decisions is damaged, so nothing was cleared.'); } finally { copy.close(); }
    await writeFile(join(folder, 'About this folder.txt'), `Throughline made this when ${run.name} was reset.\nalbums.sqlite holds every trip as it stood just before. The other folders hold the pictures of ${run.name} only.\nThe photos themselves are not here: they were never touched.\n`);
    // A second name for the same file, which takes no space. The trip keeps its own until it is forgotten.
    await pool(all, 16, async (f) => { const to = join(folder, f.slice(config.home.length + 1)); await mkdir(dirname(to), { recursive: true }); await link(f, to).catch(() => copyFile(f, to, constants.COPYFILE_FICLONE)); }, (done) => progress(done, all.length));
  });
  await log.stage('move the copy to the Bin', async () => { log.event('binning', { folder }); await bin.move([folder]); });
  if (albumsToo && p.albums.length) await log.stage('move the album copies to the Bin', async () => { log.event('binning', { albums: p.albums }); await bin.move(p.albums); });
  await log.stage('forget the trip', async () => forgetTrip(db, run, mine));
  await log.stage('clear its pictures', async () => {
    await clearForgotten(db);
    await rm(dirname(folder), { recursive: true, force: true });
  });
  await log.stage('clear what it left in Lightroom', () => leaveLightroom(log, lr));
  log.event('reset-trip', { photos: mine.photos.length, themes: mine.proposals.length, shared: mine.shared.length, albums: albumsToo ? p.albums.length : 0 });
}

const resets = () => join(config.home, 'resets');
/** Deletes the pictures of photos a reset has forgotten. Which ones is written down with the reset itself, so a stop in between leaves nothing behind: the pages do this when they start. */
export async function clearForgotten(db: Db): Promise<void> {
  // The copy meant for the Bin, from a reset that was stopped before it cleared anything. A recent one may still be going on.
  const s = await stat(resets()).catch(() => null); if (s && Date.now() - s.mtimeMs > 3_600_000) await rm(resets(), { recursive: true, force: true });
  // Numbers of trips are never used again, so a chat without its trip is one that was reset.
  for (const trip of await readdir(paths.chats()).catch(() => [])) if (!db.prepare('SELECT 1 FROM run WHERE id = ?').get(Number(trip))) await rm(join(paths.chats(), trip), { recursive: true, force: true });
  const row = db.prepare("SELECT value FROM meta WHERE key = 'forgotten'").get() as { value: string } | undefined; if (!row) return;
  // One you have read again since is in use.
  const gone = new Set((JSON.parse(row.value) as string[]).filter((p) => !db.prepare('SELECT 1 FROM photo WHERE id = ?').get(p)));
  for (const dir of [paths.previews(), paths.raw()]) for (const f of await readdir(dir).catch(() => [])) if (gone.has(f.split('.')[0])) await rm(join(dir, f), { force: true });
  for (const photo of gone) await rm(join(paths.films(), photo), { recursive: true, force: true });
  await clearCopies(gone, !db.prepare('SELECT 1 FROM run').get());
  db.prepare("DELETE FROM meta WHERE key = 'forgotten' AND value = ?").run(row.value);
}

type Snapshot = { album?: { id: number; proposal_id: number }[]; album_shot?: { album_id: number }[]; album_cut?: { album_id: number }[]; album_crop?: { album_id: number }[] };
function forgetTrip(db: Db, run: Run, { shots, photos, proposals }: ReturnType<typeof belongings>): void {
  const del = (what: string, list: unknown[]) => db.prepare(`DELETE FROM ${what} IN ${HAS}`).run(JSON.stringify(list));
  db.transaction(() => {
    // A page still open on this trip must not land on the next one, and a copied folder must not be taken for a new album's.
    for (const t of ['run', 'album'] as const) usedId(db, t);
    // Undo puts back all albums as they stood, so this trip's have to go from every step it could go back to. So do those of themes that went before: a new theme can get their number.
    const stay = new Set(ids(db, 'SELECT id FROM proposal WHERE run_id <> ?', run.id));
    for (const e of db.prepare('SELECT id, detail, before FROM event').all() as { id: number; detail: string; before: string }[]) {
      const d = JSON.parse(e.detail) as { album?: number; proposal?: number }, b = JSON.parse(e.before) as Snapshot, gone = new Set((b.album ?? []).filter((a) => !stay.has(a.proposal_id)).map((a) => a.id));
      if (d.proposal !== undefined && !stay.has(d.proposal) || gone.has(d.album!)) db.prepare('DELETE FROM event WHERE id = ?').run(e.id);
      else if (gone.size) db.prepare('UPDATE event SET before = ? WHERE id = ?').run(JSON.stringify({ ...b, album: b.album!.filter((a) => !gone.has(a.id)), album_shot: b.album_shot?.filter((a) => !gone.has(a.album_id)), album_cut: b.album_cut?.filter((a) => !gone.has(a.album_id)), album_crop: b.album_crop?.filter((a) => !gone.has(a.album_id)) }), e.id);
    }
    const albums = ids(db, `SELECT id FROM album WHERE proposal_id IN ${HAS}`, JSON.stringify(proposals));
    for (const t of ['album_shot', 'album_cut', 'album_crop']) del(`${t} WHERE album_id`, albums);
    for (const t of ['album', 'proposal_shot', 'fit', 'gathered', 'verdict', 'film_photo', 'film_kept', 'film_aside', 'film_queue', 'film_early', 'film_tip', 'post']) del(`${t} WHERE proposal_id`, proposals);
    for (const t of ['proposal', 'direction', 'outing', 'run_shot', 'film_ready', 'asked', 'chat', 'review']) db.prepare(`DELETE FROM ${t} WHERE run_id = ?`).run(run.id);
    db.prepare('DELETE FROM run WHERE id = ?').run(run.id);
    for (const t of ['taste', 'shot_photo']) del(`${t} WHERE shot_id`, shots);
    del('shot WHERE id', shots);
    for (const t of ['film_base', 'film_unready', 'film_render', 'photo_file']) del(`${t} WHERE photo_id`, photos);
    del('photo WHERE id', photos);
    const before = db.prepare("SELECT value FROM meta WHERE key = 'forgotten'").get() as { value: string } | undefined;
    db.prepare("INSERT INTO meta (key, value) VALUES ('forgotten', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify([...new Set([...before ? JSON.parse(before.value) as string[] : [], ...photos])]));
    db.prepare("INSERT INTO meta (key, value) VALUES ('rev', '1') ON CONFLICT(key) DO UPDATE SET value = value + 1").run(); // a page showing the albums as they were has to look again
  }).immediate();
}
