import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { config, paths } from './config.ts';
import type { Db, Facts, Shot } from './db.ts';
import { Refused } from './refused.ts';

export const catalogPath = () => join(config.lightroom.folder, config.lightroom.catalog);
/** The small raw copy films go on. A photo that has one, and a picture without a film, is ready: making a film picture then takes under a second. */
export const rawPath = (photo: string) => join(paths.raw(), `${photo}.dng`);
export const isReady = (photo: string) => existsSync(rawPath(photo)) && existsSync(filmPath(photo, 'base'));
/** How many of an album's photos are ready. */
export const readyIn = (chosen: number[], shots: Map<number, Shot>) => ({ done: chosen.filter((s) => isReady(shots.get(s)!.lead)).length, total: chosen.length });
export const filmPath = (photo: string, look: string) => join(paths.films(), photo, `${look}.jpg`);

/**
 * Photos that differ most from each other in light, contrast and colour, so a film that suits them all suits the album.
 * Starts from the most typical one, then adds whichever is least like those already in.
 */
export function contrasting(shots: Pick<Shot, 'id' | 'facts'>[], want: number, start: number[] = []): number[] {
  const keys = ['light', 'contrast', 'colour', 'warmth'] as const satisfies (keyof Facts)[];
  const spread = keys.map((k) => { const v = shots.map((s) => s.facts[k] ?? 0), mean = v.reduce((a, b) => a + b, 0) / (v.length || 1); return { mean, by: Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (v.length || 1)) || 1 }; });
  const at = new Map(shots.map((s) => [s.id, keys.map((k, i) => ((s.facts[k] ?? 0) - spread[i].mean) / spread[i].by)]));
  const far = (a: number[], b: number[]) => Math.hypot(...a.map((x, i) => x - b[i])), out = start.filter((s) => at.has(s)).slice(0, want);
  while (out.length < Math.min(want, shots.length)) {
    const score = (id: number) => (out.length ? Math.min(...out.map((o) => far(at.get(id)!, at.get(o)!))) : -Math.hypot(...at.get(id)!));
    out.push(shots.map((s) => s.id).filter((id) => !out.includes(id)).reduce((a, b) => (score(b) > score(a) ? b : a)));
  }
  return out;
}

export interface LookRow { id: string; name: string; grp: string }
export const looksFound = (db: Db) => db.prepare('SELECT id, name, grp FROM look ORDER BY position').all() as LookRow[];

/** Photos you cut from an album you are still narrowing down. Films already on one stay to look at, and it only makes way for another once you are done, so cutting never starts previews over. */
const justCut = (db: Db, proposal: number) => (db.prepare('SELECT c.shot_id FROM album_cut c JOIN album a ON a.id = c.album_id WHERE a.proposal_id = ? AND a.narrowed = 0').all(proposal) as { shot_id: number }[]).map((r) => r.shot_id);
/** The photos to try films on: the ones you chose, if they are still in the album, made up to three. */
export function filmShots(db: Db, proposal: number, chosen: number[], shots: Map<number, Shot>): number[] {
  const cut = justCut(db, proposal), mine = (db.prepare('SELECT shot_id FROM film_photo WHERE proposal_id = ? ORDER BY position').all(proposal) as { shot_id: number }[]).map((r) => r.shot_id).filter((s) => shots.has(s) && (chosen.includes(s) || cut.includes(s)));
  // One that stood in before you chose it has its pictures already.
  if (mine.length < config.lightroom.photos) mine.push(...standIns(db, proposal, shots).filter((s) => chosen.includes(s) && !mine.includes(s)));
  return contrasting([...new Set([...chosen, ...mine])].flatMap((s) => shots.get(s) ?? []), config.lightroom.photos, mine);
}

/** Photos that stand in for an album's own while it has fewer than three. */
export function standIns(db: Db, proposal: number, shots: Map<number, Shot>): number[] {
  const row = db.prepare('SELECT stand FROM film_early WHERE proposal_id = ?').get(proposal) as { stand: string } | undefined;
  return row ? (JSON.parse(row.stand) as number[]).filter((s) => shots.has(s)) : [];
}
/** What the films go on: the album's own photos, filled up with stand-ins to three. */
export function showing(db: Db, proposal: number, chosen: number[], shots: Map<number, Shot>): number[] {
  const own = filmShots(db, proposal, chosen, shots);
  return [...own, ...standIns(db, proposal, shots).filter((s) => !chosen.includes(s) && !own.includes(s))].slice(0, Math.max(own.length, config.lightroom.photos));
}

/** What is made for each of these photos. Pictures are kept by photo and film, so everything that shows films shares them. */
function made(db: Db, using: number[], shots: Map<number, Shot>, known: Set<string>) {
  return using.map((shot) => {
    const photo = shots.get(shot)!.lead, base = db.prepare('SELECT base FROM film_base WHERE photo_id = ?').get(photo) as { base: string } | undefined;
    const rows = (db.prepare('SELECT look_id, problem FROM film_render WHERE photo_id = ?').all(photo) as { look_id: string; problem: string }[]).filter((r) => known.has(r.look_id));
    return { shot, photo, ready: !!base && isReady(photo), base: base ? JSON.parse(base.base) as Record<string, number> : null, done: rows.filter((r) => !r.problem).map((r) => r.look_id), failed: rows.filter((r) => r.problem).map((r) => r.look_id) };
  });
}

/** What the pages show about an album's film previews. Whether they are ready is worked out here, never stored. */
export function filmState(db: Db, proposal: number, chosen: number[], shots: Map<number, Shot>, looks = looksFound(db)) {
  const cut = justCut(db, proposal), photos = made(db, showing(db, proposal, chosen, shots), shots, new Set(looks.map((l) => l.id))).map((p) => ({ ...p, stand: !chosen.includes(p.shot), cut: cut.includes(p.shot) }));
  const n = photos.reduce((s, p) => s + p.done.length, 0), tried = n + photos.reduce((s, p) => s + p.failed.length, 0), all = photos.length * looks.length;
  return { photos, suggested: contrasting(chosen.flatMap((s) => shots.get(s) ?? []), config.lightroom.photos), made: n, all, status: !n ? 'none' as const : tried < all ? 'some' as const : 'ready' as const, kept: (db.prepare('SELECT look_id FROM film_kept WHERE proposal_id = ?').all(proposal) as { look_id: string }[]).map((r) => r.look_id) };
}

/** What a run goes on when the owner asked for it: first the album's own photos, and photos standing in only once nothing of those is left to make. */
export function askedShots(db: Db, proposal: number, chosen: number[], shots: Map<number, Shot>, looks = looksFound(db)): number[] {
  const { photos } = filmState(db, proposal, chosen, shots, looks), own = photos.filter((p) => !p.stand);
  return (own.some((p) => lacks(p, looks)) ? own : photos).map((p) => p.shot);
}
export const lacks = (p: { done: string[]; failed: string[] }, looks: LookRow[]) => p.done.length + p.failed.length < looks.length;

/** The films to see the whole album in: the shortlist, and the album's own film when it is in the pack. */
export function wholeLooks(db: Db, proposal: number, film: string, looks = looksFound(db)): string[] {
  const kept = new Set((db.prepare('SELECT look_id FROM film_kept WHERE proposal_id = ?').all(proposal) as { look_id: string }[]).map((r) => r.look_id));
  return looks.filter((l) => kept.has(l.id) || named(l, film)).map((l) => l.id);
}
export const named = (l: LookRow, film: string) => l.name === film || `${l.name} (${l.grp})` === film;
/** The film in the pack with the name an album goes by. */
export const lookNamed = (db: Db, film: string): LookRow | undefined => (film ? looksFound(db).find((l) => named(l, film)) : undefined);
/** The films you took off an album's shortlist, or had as its film before, latest first. One that is back on it, or is its film again, is not among them. */
export function setAside(db: Db, proposal: number, film: string, looks = looksFound(db)): string[] {
  const now = wholeLooks(db, proposal, film, looks), known = new Set(looks.map((l) => l.id));
  return (db.prepare('SELECT look_id id FROM film_aside WHERE proposal_id = ? ORDER BY at DESC, look_id').all(proposal) as { id: string }[]).map((r) => r.id).filter((l) => known.has(l) && !now.includes(l));
}
const putAside = (db: Db, proposal: number, look: string) => db.prepare('INSERT INTO film_aside (proposal_id, look_id, at) VALUES (?,?, (SELECT COALESCE(MAX(at), 0) + 1 FROM film_aside WHERE proposal_id = ?)) ON CONFLICT DO UPDATE SET at = excluded.at').run(proposal, look, proposal);
/** The album gets another film. The one it had stays at hand, also when it was never on the shortlist. */
export function filmLeft(db: Db, proposal: number, film: string): void { const l = film && looksFound(db).find((x) => named(x, film)); if (l) putAside(db, proposal, l.id); }
/** The whole album in those films, and what there is of it in the ones set aside. Photos added later are simply not made yet. */
export const wholeState = (db: Db, chosen: number[], shots: Map<number, Shot>, looks: string[], aside: string[] = []) => ({ looks, photos: made(db, looks.length || aside.length ? chosen : [], shots, new Set([...looks, ...aside])) });

/** How many pictures there are of these photos in these films. */
const pictures = (db: Db, shots: number[], looks: string[], only = '') => !shots.length || !looks.length ? 0 : (db.prepare(`SELECT COUNT(DISTINCT s.id || ' ' || r.look_id) n FROM shot s JOIN film_render r ON r.photo_id = s.lead_id WHERE s.id IN (${shots.map(() => '?').join()}) AND r.look_id IN (${looks.map(() => '?').join()}) ${only}`).get(...shots, ...looks) as { n: number }).n;
/** Whether any of these photos still has to be tried in any of these films. One Lightroom could not do was tried. */
export const untried = (db: Db, shots: number[], looks: string[]) => pictures(db, shots, looks) < shots.length * looks.length;
/** Which of these frames still have to be tried in this film. A frame is one of a group of near-identical photos, also when it isn't the one in use. */
export const untriedFrames = (db: Db, frames: string[], look: string): string[] => frames.filter((f) => !db.prepare('SELECT 1 FROM film_render WHERE photo_id = ? AND look_id = ?').get(f, look));
/** The photo to show for a shot in this film, once that picture is made. */
export const filmed = (db: Db, shot: number, look: string): string | undefined => (db.prepare("SELECT s.lead_id id FROM shot s JOIN film_render r ON r.photo_id = s.lead_id WHERE s.id = ? AND r.look_id = ? AND r.problem = ''").get(shot, look) as { id: string } | undefined)?.id;
/** The same, where one Lightroom could not do counts as missing. */
export const lacking = (db: Db, shots: number[], looks: string[]) => pictures(db, shots, looks, "AND COALESCE(r.problem, '') = ''") < shots.length * looks.length;

/** Shows the films on these photos of the album. Previews are kept by photo, so only a new photo's are missing. */
export function setFilmPhotos(db: Db, proposal: number, chosen: number[], want: number[]): void {
  const n = Math.min(config.lightroom.photos, chosen.length);
  if (want.some((s) => !chosen.includes(s))) throw new Refused('One of those photos is not in this album.');
  if (want.length !== n || new Set(want).size !== n) throw new Refused(`Choose ${n} different photos.`);
  db.transaction(() => {
    db.prepare('DELETE FROM film_photo WHERE proposal_id = ?').run(proposal);
    want.forEach((s, i) => db.prepare('INSERT INTO film_photo (proposal_id, shot_id, position) VALUES (?,?,?)').run(proposal, s, i));
  })();
}

/** Puts a film on the shortlist, or takes it off. Its pictures stay either way. */
export function keepFilm(db: Db, proposal: number, look: string, keep: boolean): void {
  if (!db.prepare('SELECT 1 FROM look WHERE id = ?').get(look)) throw new Refused('That film is no longer in your pack.');
  db.transaction(() => {
    if (keep) { db.prepare('INSERT OR IGNORE INTO film_kept (proposal_id, look_id) VALUES (?,?)').run(proposal, look); db.prepare('DELETE FROM film_aside WHERE proposal_id = ? AND look_id = ?').run(proposal, look); }
    else if (db.prepare('DELETE FROM film_kept WHERE proposal_id = ? AND look_id = ?').run(proposal, look).changes) putAside(db, proposal, look);
  })();
}

export const isSetUp = () => existsSync(catalogPath());
