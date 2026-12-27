import { config } from './config.ts';
import { runShots, stagesDone, type Db, type Run } from './db.ts';
import { filmState, lacks, looksFound } from './previews.ts';

/** A film Claude would have you look at. like is every film that looks almost the same on this album's photos, itself included. */
export interface Tip { look: string; why: string; like: string[] }
interface Row { photos: string; picks: string; shown: string }
const rowOf = (db: Db, proposal: number) => db.prepare('SELECT photos, picks, shown FROM film_tip WHERE proposal_id = ?').get(proposal) as Row | undefined;
const shotsIn = (db: Db, proposal: number) => (db.prepare('SELECT x.shot_id id FROM album_shot x JOIN album a ON a.id = x.album_id WHERE a.proposal_id = ? ORDER BY x.position').all(proposal) as { id: number }[]).map((r) => r.id);

/** The photos of an album that films were tried on, once each of its own has every film. Null before that. */
export function judged(db: Db, run: number, proposal: number): { photo: string; shot: number; done: string[] }[] | null {
  const looks = looksFound(db), v = filmState(db, proposal, shotsIn(db, proposal), new Map(runShots(db, run).map((s) => [s.id, s])), looks), own = v.photos.filter((p) => !p.stand);
  return own.length && !own.some((p) => lacks(p, looks)) ? own : null;
}
const keyOf = (photos: { photo: string }[]) => JSON.stringify(photos.map((p) => p.photo).sort());

/**
 * Albums whose films Claude can look at by itself: narrowed down, every film on its own photos, and no film chosen yet.
 * Once per album. Only other photos make it worth another look, and only until you have seen what Claude came up with.
 */
export function adviseDue(db: Db, run: Run): { album: number; title: string }[] {
  if (stagesDone(run).finish || looksFound(db).length < config.tips.minFilms) return [];
  return (db.prepare("SELECT p.id album, p.title FROM album a JOIN proposal p ON p.id = a.proposal_id WHERE p.run_id = ? AND a.narrowed = 1 AND a.film = '' ORDER BY a.id DESC").all(run.id) as { album: number; title: string }[]).filter(({ album }) => {
    const row = rowOf(db, album); if (row?.shown) return false;
    const photos = judged(db, run.id, album); return !!photos && row?.photos !== keyOf(photos);
  });
}

export function saveTips(db: Db, proposal: number, photos: { photo: string }[], picks: Tip[]): void {
  db.prepare("INSERT INTO film_tip (proposal_id, photos, picks) VALUES (?,?,?) ON CONFLICT DO UPDATE SET photos = excluded.photos, picks = excluded.picks WHERE shown = ''").run(proposal, keyOf(photos), JSON.stringify(picks));
}

/**
 * The films you might have missed, as the pages show them. Claude never saw your shortlist, so what is on it, was on it, or looks
 * almost the same as one of those is left out here. Before you have a shortlist nothing is sent, so nothing can lead you.
 * Once shown, the same ones stay, so adding one doesn't make it disappear.
 */
export function missed(db: Db, proposal: number, kept: string[], off: string[] = []): { list: { look: string; why: string }[]; seen: boolean } {
  const row = rowOf(db, proposal), known = new Set(looksFound(db).map((l) => l.id)), picks = row ? (JSON.parse(row.picks) as Tip[]).filter((t) => known.has(t.look)) : [], say = ({ look, why }: Tip) => ({ look, why });
  if (row?.shown) { const was = JSON.parse(row.shown) as string[]; return { list: picks.filter((t) => was.includes(t.look)).map(say), seen: true }; }
  if (!kept.length) return { list: [], seen: false };
  const had = new Set([...kept, ...off]);
  return { list: picks.filter((t) => !had.has(t.look) && !t.like.some((l) => had.has(l))).slice(0, config.tips.show).map(say), seen: false };
}
/** You are looking at them now, so they won't stop you again. */
export function showTips(db: Db, proposal: number, list: string[]): void { if (list.length) db.prepare("UPDATE film_tip SET shown = ? WHERE proposal_id = ? AND shown = ''").run(JSON.stringify(list), proposal); }
