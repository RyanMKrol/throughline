import { existsSync } from 'node:fs';
import { mkdir, statfs } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { config } from './config.ts';
import { otherMarks, runShots, stagesDone, type Db, type Run } from './db.ts';
import { copies, exportHome, planExport, safe } from './export.ts';
import { gate, unasked, shortlisted, untitled } from './ideas.ts';
import { markingOrder } from './marking.ts';
import { ungathered } from './picker.ts';
import { readOutings } from './places.ts';
import { Refused } from './refused.ts';
import { planFilms, toMake } from './stages/films.ts';
import { scan } from './stages/prepare.ts';
import { isSetUp } from './previews.ts';
import { readyOrder, readySecs } from './ready.ts';
import { reviewProblem } from './review.ts';
import { adviseDue } from './tips.ts';
import { placeGroups } from './stages/suggest.ts';

/** What each step would do, in words. Terminal and the pages show the same plan before anything runs. */
export interface Plan { lines: string[]; problem?: string }
export const STEPS = ['prepare', 'look', 'suggest', 'gather', 'steer', 'advise', 'review', 'films', 'ready', 'export', 'finish', 'reset'] as const;
export type Step = (typeof STEPS)[number];

export const n = (x: number, one: string, many = `${one}s`) => `${x.toLocaleString('en-GB')} ${x === 1 ? one : many}`;
export const gb = (b: number) => (b < 1e8 ? `${Math.ceil(b / 1e6)} MB` : `${(b / 1e9).toFixed(1)} GB`);

/** A folder as you would type or paste it: ~ for home, and the quotes Finder and Terminal add. */
export const folderPath = (typed: string) => resolve(typed.trim().replace(/^(['"])(.*)\1$/, '$2').replace(/^~(?=\/|$)/, homedir()));

const ORIGINALS = 'Originals';
/** Makes the place for a new trip's photos in the Throughline folder, or finds it when it is there already. Its albums go beside them. */
export async function makePlace(name: string): Promise<string> {
  if (!name.trim()) throw new Refused('Give the trip a name.');
  const folder = join(config.folder, safe(name), ORIGINALS);
  if (safe(name).toLowerCase() === 'album film previews') throw new Refused('That folder is for the film previews. Choose another name.');
  await mkdir(folder, { recursive: true });
  return folder;
}

export async function planPrepare(typed: string): Promise<Plan & { folder: string; name: string }> {
  const at = folderPath(typed), inside = join(at, ORIGINALS), folder = dirname(at) === config.folder && existsSync(inside) ? inside : at;
  if (folder === config.folder) throw new Refused("That folder holds all your trips. Choose the folder of one trip in it.");
  const found = await scan(folder);
  await mkdir(config.home, { recursive: true });
  const disk = await statfs(config.home), free = disk.bavail * disk.bsize, need = found.photos.length * 1_500_000;
  const formats = Object.entries(found.formats).map(([k, v]) => `${v} ${k.slice(1).toUpperCase()}`).join(', ');
  return {
    folder, name: basename(basename(folder) === ORIGINALS && dirname(dirname(folder)) === config.folder ? dirname(folder) : folder),
    lines: [`${n(found.photos.length, 'photo')} in ${folder}${formats ? ` (${formats}, ${gb(found.bytes)})` : ''}`,
      ...(found.cloudOnly.length ? [`${n(found.cloudOnly.length, 'photo')} only in iCloud will be skipped. Download them in Finder first to include them.`] : []),
      `Working copies need about ${gb(need)}. ${gb(free)} free.`],
    problem: !found.photos.length ? 'There are no photos in this folder.' : free < need * 1.2 ? `Not enough disk space: about ${gb(need)} needed, ${gb(free)} free.` : undefined,
  };
}

export function planLook(db: Db, r: Run): Plan & { calls: number } {
  const left = runShots(db, r.id).filter((s) => !s.note).length;
  const groups = (db.prepare("SELECT COUNT(*) n FROM shot s JOIN run_shot x ON x.shot_id = s.id WHERE x.run_id = ? AND s.lead_by = 'measured' AND (SELECT COUNT(*) FROM shot_photo p WHERE p.shot_id = s.id) > 1").get(r.id) as { n: number }).n;
  const calls = Math.ceil(left / 18) + Math.ceil(groups / 8) + 2;
  return { calls, lines: [`Would send small copies (no location data) of ${n(left, 'photo')} to Claude on your plan, in about ${n(calls, 'call')}.`, 'Claude picks the best of each near-identical set, describes every photo, and names the places from those descriptions.'] };
}

export function planSuggest(db: Db, r: Run): Plan {
  const shots = runShots(db, r.id), marked = shots.filter((s) => s.mark).length, unmarked = shots.length - marked, places = placeGroups(readOutings(db, r.id), new Map(shots.map((s) => [s.id, s]))).length;
  return { lines: [`${n(marked, 'photo')} marked${marked < config.taste.minMarks ? `. At least ${config.taste.minMarks} are needed, counting other trips` : ''}. ${markingOrder(shots).ask} is enough.`,
    `Would ask Claude to predict the other ${unmarked} (about ${n(Math.ceil(unmarked / 28), 'call')}), suggest albums (4 calls, plus ${places ? `about ${places}` : 'one'} for places) and check each one (4 calls per album). Usually 100 to 150 calls in all, on your plan.`,
    'Themes you wrote, asked for, picked, or gave a verdict or note, stay. The others are replaced.'],
    problem: shots.some((s) => !s.note) ? 'Claude has to look at the photos first.' : marked + otherMarks(db, r.id, config.taste.minMarks).length < config.taste.minMarks ? `Mark at least ${config.taste.minMarks} photos first, so Claude can learn what you like.` : undefined };
}

export function planGather(db: Db, r: Run): Plan {
  const left = ungathered(db, r.id), calls = Math.ceil(runShots(db, r.id).length / config.albums.gatherBatch);
  const names = untitled(db, r.id).filter((p) => !left.some((x) => x.id === p.id)); // the others get theirs with their photos
  return { lines: [...(left.length ? [`Would ask Claude which photos could fit ${left.map((x) => x.title).join(', ')}. Up to ${n(calls, 'call')} each, on your plan.`] : []),
    ...(names.length ? [`Would ask Claude for a short title for ${n(names.length, 'theme')} you wrote, in one small call each.`] : [])],
    problem: left.length || names.length ? undefined : 'Claude has already looked for photos for every theme you picked or wrote.' };
}

export function planSteer(db: Db, r: Run): Plan {
  const left = unasked(db, r.id);
  return { lines: left.length ? [`Would ask Claude for themes in ${n(left.length, 'direction')} you gave: ${left.map((d) => d.text).join('; ')}. One call each, then 4 for every theme it finds (up to 3), on your plan.`, 'They are added to the themes you have.'] : [], problem: left.length ? undefined : 'Write what you would like more of in the box on the Themes page first.' };
}

export function planAdvise(db: Db, r: Run): Plan {
  const left = adviseDue(db, r);
  return { lines: left.length ? [`Would show Claude the film previews of ${left.map((a) => a.title).join(', ')}, with small copies of the photos in ${left.length === 1 ? 'it' : 'them'}, and ask which films you shouldn't miss. ${n(left.length, 'call')}, on your plan.`] : [], problem: left.length ? undefined : 'No album is waiting for this. It needs to be narrowed down, with its film previews made and no film chosen yet.' };
}

export function planReview(db: Db, r: Run, only = 0): Plan & { calls: number } {
  const albums = (db.prepare('SELECT p.title FROM album a JOIN proposal p ON p.id = a.proposal_id WHERE p.run_id = ? AND a.final = 1 AND (? = 0 OR p.id = ?) ORDER BY a.id').all(r.id, only, only) as { title: string }[]).map((a) => a.title), calls = albums.length * 3 + (only ? 0 : 1);
  return { calls, lines: [`Would show Claude ${n(albums.length, 'finalized album')} (${albums.join(', ')}) as you would post them, with the photos you left out and other versions of the ones you picked, and ask what it would still change. ${n(calls, 'call')}, on your plan, and one more for an album where nothing it wants to add looks good in the film.`, ...(isSetUp() ? ["Lightroom Classic puts the photos it considers in each album's film first, in the background. It works on copies."] : []), 'It only suggests. Your albums stay as they are.'], problem: reviewProblem(db, r, only) };
}

export async function planFilmPreviews(db: Db, r: Run, proposal: number, only?: string[]): Promise<Plan> {
  const p = await planFilms(db, r.id, proposal, only), left = toMake(p), secs = Number((db.prepare("SELECT value FROM meta WHERE key = 'film-secs'").get() as { value: string } | undefined)?.value ?? 0.63);
  return {
    lines: [`${p.title}: ${n(p.looks.length, 'film')} from your Lightroom pack on ${n(p.photos.length, 'photo')}${p.photos.length ? ` (${p.photos.map((x) => x.name).join(', ')})` : ''}.`,
      ...(p.photos.length && p.looks.length ? [left ? `Lightroom Classic would open in the background and make ${n(left, 'picture')}, in about ${n(Math.max(1, Math.round((left * secs + p.photos.filter((x) => !x.ready).length * readySecs(db)) / 60)), 'minute')}. It works on copies. Claude is not used.` : 'All of them are already made.'] : [])],
    problem: p.problem,
  };
}

/** The finalized albums that aren't in their folder yet, or the one with this theme's number. */
export async function planCopies(db: Db, r: Run, to?: string, proposal?: number) {
  const only = proposal && (db.prepare('SELECT id FROM album WHERE proposal_id = ?').get(proposal) as { id: number } | undefined)?.id;
  const home = to ? folderPath(to) : exportHome(r), picked = (await planExport(db, r, home)).filter((a) => a.final && (!proposal || a.id === only)), there = proposal ? null : await copies(db, r, home), albums = picked.filter((a) => there?.get(a.id)?.state !== 'done');
  return { home, albums, lines: albums.map((a) => `${a.title}: ${n(a.items.length, 'photo')}, ${gb(a.bytes)}, film ${a.film || 'not chosen'}\n  to ${a.moveTo ?? a.dir}${a.problems.map((p) => `\n  Problem: ${p}`).join('')}`), problem: albums.length ? undefined : proposal ? 'Finalize this album first.' : picked.length ? 'Every finalized album is already copied to its folder.' : 'No albums to copy. Pick a theme, choose its photos and film, then finalize it.' };
}

/** What to do next: the command for Terminal, and the same in words for the trips page. */
export function planReady(db: Db, r: Run): Plan {
  const { rows, left: main, spares } = readyOrder(db, r.id), left = [...main, ...spares], mins = Math.max(1, Math.round((left.length * readySecs(db)) / 60));
  return { lines: left.length ? [`Lightroom Classic would open in the background and get ${n(left.length, 'photo')} ready for films${spares.length ? `, with ${spares.length} spare frames of near-identical ones last` : ''}, in about ${n(mins, 'minute')}. After that a film picture takes under a second. It works on copies, and keeps about ${gb(left.length * config.lightroom.rawBytes)}. Claude is not used.`] : [], problem: !isSetUp() ? 'Lightroom needs a one-off setup on this Mac first.' : left.length ? undefined : `All ${rows.length} photos are ready for films.` };
}

export function next(db: Db, r: Run): { command: string; words: string } {
  const done = stagesDone(r), marked = (db.prepare('SELECT COUNT(*) n FROM run_shot x JOIN taste t ON t.shot_id = x.shot_id WHERE x.run_id = ? AND t.mark IS NOT NULL').get(r.id) as { n: number }).n;
  const unsure = (db.prepare('SELECT COUNT(*) n FROM outing WHERE run_id = ? AND confirmed = 0').get(r.id) as { n: number }).n;
  if (!done.look) return { command: 'look --go', words: 'let Claude look at the photos' };
  const g = gate(db, r.id), own = `write ${n(g.need - g.have, 'theme')} of your own`;
  if (!done.suggest) return marked < config.taste.minMarks
    ? { command: `serve, then mark photos (${marked} marked so far${unsure ? `, ${n(unsure, 'place')} to confirm` : ''})`, words: unsure ? 'check the places, then mark some photos' : 'mark some photos' }
    : { command: 'suggest --go', words: unsure ? 'check the places' : g.have < g.need ? own : done.held ? 'let Claude carry on with its themes' : "wait for Claude's themes" };
  if (g.hidden) return { command: `serve, then write your own themes (${g.have} of ${g.need})`, words: own };
  const [picked, chosen, final] = (['', ' AND a.id IN (SELECT album_id FROM album_shot)', ' AND a.final = 1'] as const).map((and) => (db.prepare(`SELECT COUNT(*) n FROM album a JOIN proposal p ON p.id = a.proposal_id WHERE p.run_id = ?${and}`).get(r.id) as { n: number }).n);
  if (picked && !chosen && !shortlisted(db, r.id)) return { command: 'serve, then finish your shortlist of themes', words: 'finish your shortlist of themes' };
  if (picked && !chosen) return { command: 'serve, then choose photos for your albums', words: 'choose photos for your albums' };
  if (done.finish) return { command: 'nothing, this trip is finished', words: 'nothing, this trip is finished' };
  if (picked && done.export) return { command: 'finish', words: 'carry on with your albums, or finish the trip' };
  if (final < picked) return { command: 'serve, then finalize your albums', words: 'carry on with your albums' };
  return picked ? { command: 'export --go', words: 'carry on with your albums, or copy them to folders' } : { command: 'serve, then shortlist themes', words: 'shortlist themes' };
}
