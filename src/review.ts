import { createHash } from 'node:crypto';
import { alike, likeness } from './alike.ts';
import { config } from './config.ts';
import { finishStage, runShots, stagesDone, type Db, type Run, type Shot } from './db.ts';
import { shortlisted } from './ideas.ts';
import type { pickerState } from './picker.ts';
import { readOutings } from './places.ts';
import { filmed, lookNamed, untried } from './previews.ts';
import { Refused } from './refused.ts';

// The last look: Claude goes over every finalized album, with the photos left out beside it, and then over all of them as a grid. It only ever suggests.

/** One change to one album. shot is the photo it is about: the one to bring in, to cut, or to put first. out is the one it takes the place of. rather, on an add, is the one Claude would take out if the album shouldn't grow. */
export interface Idea { what: 'add' | 'swap' | 'cut' | 'cover'; shot: number; out?: number; rather?: number; why: string }
export interface Review {
  say: string;
  /** Albums by their theme's number, in the order to post them. */
  order: number[];
  albums: { album: number; say: string; ideas: Idea[] }[];
  /** How albums sit together. */
  notes: { what: 'film' | 'photos' | 'mix'; albums: number[]; why: string }[];
  /** Albums that could still be made from the photos in none. theme says it in words, to ask Claude for more like it. */
}
interface Row { seen: string; result: string; off: string; done: number; picks: string }
type Theme = ReturnType<typeof pickerState>['proposals'][number];

const rowOf = (db: Db, run: number) => db.prepare('SELECT seen, result, off, done, picks FROM review WHERE run_id = ?').get(run) as Row | undefined;
const finals = (db: Db, run: number) => db.prepare('SELECT a.id, a.proposal_id p, a.film, a.shape, a.final FROM album a JOIN proposal p ON p.id = a.proposal_id WHERE p.run_id = ? ORDER BY a.id').all(run) as { id: number; p: number; film: string; shape: string; final: number }[];
const shotsIn = (db: Db, album: number) => (db.prepare('SELECT shot_id id FROM album_shot WHERE album_id = ? ORDER BY position').all(album) as { id: number }[]).map((r) => r.id);

/** How every finalized album stands, and your marks (under 0), so that a change since the last look shows. */
export function standingNow(db: Db, run: number): Record<string, string> {
  const short = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 12);
  const marks = db.prepare('SELECT t.shot_id, t.mark FROM taste t JOIN run_shot r ON r.shot_id = t.shot_id WHERE r.run_id = ? AND t.mark IS NOT NULL ORDER BY t.shot_id').all(run);
  return Object.fromEntries([[0, short(marks)], ...finals(db, run).filter((a) => a.final).map((a) => {
    const crops = db.prepare('SELECT c.shot_id, c.at FROM album_crop c JOIN album_shot x ON x.album_id = c.album_id AND x.shot_id = c.shot_id WHERE c.album_id = ? ORDER BY c.shot_id').all(a.id);
    return [a.p, short([shotsIn(db, a.id), a.film, a.shape, crops])];
  })]);
}
const changed = (db: Db, run: number, row: Row) => JSON.stringify(standingNow(db, run)) !== row.seen;

/** Why Claude can't have its last look now, or nothing when it can. */
export function reviewProblem(db: Db, run: Run): string | undefined {
  if (stagesDone(run).finish) return 'This trip is finished, so its albums stay as they are.';
  if (!finals(db, run.id).some((a) => a.final)) return 'Finalize an album first.';
  const row = rowOf(db, run.id);
  return row && !changed(db, run.id, row) ? 'Claude has had its last look, and nothing has changed since.' : undefined;
}

/**
 * Whether Claude can have its last look by itself: once a trip, when every album is finalized and all its photos are there in its film.
 * After that it is up to you, because each change would start it again.
 */
export function reviewDue(db: Db, run: Run): boolean {
  if (stagesDone(run).finish || trying(run) || rowOf(db, run.id) || !shortlisted(db, run.id)) return false;
  const all = finals(db, run.id);
  return all.length > 0 && all.every((a) => { const look = lookNamed(db, a.film); return !!a.final && !(look && untried(db, shotsIn(db, a.id), [look.id])); });
}

export function saveReview(db: Db, run: number, seen: Record<string, string>, result: Review): void {
  db.prepare("INSERT INTO review (run_id, seen, result) VALUES (?,?,?) ON CONFLICT(run_id) DO UPDATE SET seen = excluded.seen, result = excluded.result, done = 0, picks = '{}'").run(run, JSON.stringify(seen), JSON.stringify(result)); setTrying(db, run, null);
}

/** Photos Lightroom puts in the film of an album they aren't in. */
export interface FilmWant { album: number; look: string; shots: number[] }
/**
 * A last look under way, waiting for Lightroom: Claude judges a photo only once it has it in the album's film. The step ends there, so Claude's lane is free
 * meanwhile, and starts again once the pictures are there. Its finished calls are kept, so it carries on where it was.
 * early says that nobody asked for it, and go that it should carry on with the pictures there are.
 */
export interface Trying { early: boolean; go: boolean; wants: FilmWant[] }
export const trying = (run: Run): Trying | null => (stagesDone(run) as unknown as { trying?: Trying }).trying ?? null;
export function setTrying(db: Db, run: number, t: Trying | null): void {
  if (t) finishStage(db, run, 'trying', { ...t }); else db.prepare("UPDATE run SET stages = json_remove(stages, '$.trying') WHERE id = ?").run(run);
}

/** Photos an idea would bring in, each with the album's film as it is now, so you see them the way they would sit there. Changing the film makes them again in the new one. */
function ideaShots(db: Db, run: Run): FilmWant[] {
  const row = rowOf(db, run.id), out: FilmWant[] = []; if (!row) return out;
  const off = new Set(JSON.parse(row.off) as string[]), by = new Map(finals(db, run.id).map((a) => [a.p, a]));
  const picks = JSON.parse(row.picks) as Record<string, number>;
  for (const { album, ideas } of (JSON.parse(row.result) as Review).albums) {
    const a = by.get(album), look = a && lookNamed(db, a.film); if (!look) continue;
    const cut = (db.prepare('SELECT shot_id id FROM album_cut WHERE album_id = ?').all(a.id) as { id: number }[]).map((r) => r.id), shots = shotsIn(db, a.id);
    const open = ideas.filter((i) => (i.what === 'add' || i.what === 'swap') && !off.has(ideaKey(album, i)) && ideaState(i, { shots, cut }, picks[ideaKey(album, i)]) === 'open').map((i) => i.shot);
    if (open.length) out.push({ album, look: look.id, shots: open });
  }
  return out;
}
/** Everything the last look wants in an album's film. waits says that Claude can't go on without. What is made already is in here too. */
export function filmWants(db: Db, run: Run): (FilmWant & { waits: boolean })[] {
  if (stagesDone(run).finish) return [];
  const film = new Map(finals(db, run.id).map((a) => [a.p, lookNamed(db, a.film)?.id]));
  return [...(trying(run)?.wants ?? []).filter((w) => film.get(w.album) === w.look).map((w) => ({ ...w, waits: true })), ...ideaShots(db, run).map((w) => ({ ...w, waits: false }))];
}

const ideaKey = (album: number, i: Idea) => [i.what, album, i.shot, ...(i.out ? [i.out] : [])].join(':');
/** What you said no to. It stays away, also after another look. */
export const turnedDown = (db: Db, run: number): string[] => JSON.parse(rowOf(db, run)?.off ?? '[]') as string[];
export function turnDown(db: Db, run: number, key: string, back: boolean): void {
  if (!rowOf(db, run)) throw new Refused('Claude has not looked at these albums yet.');
  const off = turnedDown(db, run).filter((k) => k !== key); if (!back) off.push(key.slice(0, 400));
  db.prepare('UPDATE review SET off = ? WHERE run_id = ?').run(JSON.stringify(off), run);
}
/** You took another photo than the one an idea had, so the idea is answered for as long as that one is in the album. */
export function pickedFor(db: Db, run: number, key: string, shot: number): void {
  const row = rowOf(db, run); if (row) db.prepare('UPDATE review SET picks = ? WHERE run_id = ?').run(JSON.stringify({ ...JSON.parse(row.picks), [key.slice(0, 400)]: shot }), run);
}
/** Photos of the same thing as this one that could go in an album too, the closest first. */
export const moreLike = (db: Db, run: number, album: { shots: number[]; cut: number[]; shape: string }, shot: number): number[] => { const all = runShots(db, run); return alike(all, shot, leftOut(all, album), config.review.alike); };
/** You are done with it, so uploading comes next. */
export const closeReview = (db: Db, run: number): void => { db.prepare('UPDATE review SET done = 1 WHERE run_id = ?').run(run); };

/** Where an idea stands, worked out from the album as it is now: taken up already, still open, or null when it makes no sense any more. */
function ideaState(i: Idea, { shots, cut }: { shots: number[]; cut: number[] }, pick?: number): 'open' | 'taken' | null {
  if (pick && shots.includes(pick)) return 'taken'; // with another photo than Claude's
  const has = shots.includes(i.shot); if ((i.what === 'add' || i.what === 'swap') && !has && cut.includes(i.shot)) return null; // you had it in and cut it
  switch (i.what) {
    case 'add': return has ? 'taken' : 'open';
    case 'cut': return has ? 'open' : 'taken';
    case 'cover': return !has ? null : shots[0] === i.shot ? 'taken' : 'open';
    case 'swap': return has ? 'taken' : 'open'; // the one it was to replace may be gone: then you pick another
  }
}

/** What the pages show of the last look. shown is the photos you were shown as more like an idea's, by album: those have a film picture too. */
export function reviewState(db: Db, run: Run, themes: Theme[], shown = new Map<number, number[]>()) {
  const row = rowOf(db, run.id), final = themes.filter((p) => p.album?.final).length, by = new Map(themes.filter((p) => p.album?.shots.length).map((p) => [p.id, p.album!]));
  const t = trying(run), wait = t && { early: t.early }; // Claude is waiting for Lightroom
  if (!row) return { result: null, final, open: 0, changed: false, done: false, trying: wait };
  const r = JSON.parse(row.result) as Review, off = new Set(JSON.parse(row.off) as string[]);
  const picks = JSON.parse(row.picks) as Record<string, number>; let like: ReturnType<typeof likeness> | undefined;
  const inFilm = (album: number, s: number) => { const look = lookNamed(db, by.get(album)!.film); return look && filmed(db, s, look.id); };
  const albums = r.albums.filter((a) => by.has(a.album)).map((a) => ({ ...a, films: Object.fromEntries((shown.get(a.album) ?? []).flatMap((s) => { const photo = inFilm(a.album, s); return photo ? [[s, photo]] : []; })), no: a.ideas.filter((i) => off.has(ideaKey(a.album, i))).length, ideas: a.ideas.flatMap((i) => { // no is how many you said no to
    const key = ideaKey(a.album, i), album = by.get(a.album)!, state = ideaState(i, album, picks[key]);
    if (!state || off.has(key)) return [];
    const photo = (i.what === 'add' || i.what === 'swap') && inFilm(a.album, i.shot); // photo is there once it is in the album's film
    // You may have added one yourself since, or found it another way. Claude can't have known, so the idea says so.
    const have = i.what === 'add' && state === 'open' && album.shots.some((s) => (like ??= likeness(runShots(db, run.id)))(i.shot, s) >= config.review.same);
    return [{ ...i, key, state, ...(photo && { photo }), ...(have && { have }) }];
  }) }));
  return { result: { say: r.say, order: r.order.filter((id) => by.has(id)), albums, notes: r.notes.filter((x) => x.albums.every((id) => by.has(id))) }, final, open: albums.reduce((n, a) => n + a.ideas.filter((i) => i.state === 'open').length, 0), changed: changed(db, run.id, row), done: !!row.done, trying: wait };
}
export type ReviewState = ReturnType<typeof reviewState>;

/** Which place every photo was taken at. Going back to one is the same place. */
export const placesOf = (db: Db, run: number): Map<number, string> => new Map(readOutings(db, run).flatMap((o) => o.shots.map((s) => [s, o.name] as const)));

/** Photos that could still go in an album: not in it, not marked no, nothing that failed, and the right way round. */
export const leftOut = (shots: Shot[], { shots: chosen, cut, shape }: { shots: number[]; cut: number[]; shape: string }): Shot[] => shots.filter((s) => !chosen.includes(s.id) && !cut.includes(s.id) && s.mark !== 'no' && !s.note?.clear_failure && (shape !== 'landscape' || s.width > s.height));

/**
 * The photos left out of an album that Claude always gets to see beside it: first the best fits from every place that isn't in the album,
 * so a stop you forgot turns up, then the ones you marked yes, and then the closest fits from anywhere. More of a scene it has is there only when you marked it yes,
 * as it could be the better one of the two.
 * fits is every photo that fits the theme, best first.
 */
export function beside(chosen: Shot[], fits: Shot[], place: Map<number, string>, most: number = config.review.beside): Shot[] {
  const here = new Set(chosen.map((s) => place.get(s.id))), scenes = new Set(chosen.map((s) => s.scene).filter(Boolean)), per = new Map<string, number>();
  const away = fits.filter((s) => { const p = place.get(s.id); if (!p || here.has(p)) return false; const n = per.get(p) ?? 0; per.set(p, n + 1); return n < config.review.perPlace; });
  return [...new Set([...away, ...fits.filter((s) => s.mark === 'yes'), ...fits.filter((s) => !s.scene || !scenes.has(s.scene))])].slice(0, most);
}
