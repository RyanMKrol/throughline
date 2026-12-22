import { config } from './config.ts';
import { runShots, type Db, type Shot } from './db.ts';
import { filmState, looksFound, readyIn, wholeLooks, wholeState } from './previews.ts';
import { Refused } from './refused.ts';
import { when } from './stages/look.ts';
import type { Detail } from './stages/suggest.ts';

/** The page showed an older state than the database holds. Reload and look again. */
export class Stale extends Error { override name = 'Stale'; }
export { Refused };

export type Action =
  | { do: 'pick'; proposal: number }
  | { do: 'unpick'; album: number }
  | { do: 'remove'; album: number; shot: number }
  | { do: 'add'; album: number; shot: number }
  | { do: 'move'; album: number; shot: number; to: number }
  | { do: 'order'; album: number; shots: number[] }
  | { do: 'film'; album: number; film: string }
  | { do: 'post'; album: number }
  | { do: 'unpost'; album: number }
  | { do: 'undo' };

interface AlbumRow { id: number; proposal_id: number; title: string; film: string; status: 'picked' | 'posted' }
interface EventRow { id: number; action: string; detail: string; before: string }
const TABLES = ['album', 'album_shot'] as const;

export const rev = (db: Db): number => Number((db.prepare("SELECT value FROM meta WHERE key = 'rev'").get() as { value: string } | undefined)?.value ?? 0);
const albums = (db: Db) => db.prepare('SELECT * FROM album').all() as AlbumRow[];
const shotsIn = (db: Db, album: number) => (db.prepare('SELECT shot_id FROM album_shot WHERE album_id = ? ORDER BY position').all(album) as { shot_id: number }[]).map((r) => r.shot_id);
const takenBy = (db: Db) => new Map((db.prepare('SELECT shot_id, album_id FROM album_shot').all() as { shot_id: number; album_id: number }[]).map((r) => [r.shot_id, r.album_id]));
const proposed = (db: Db, id: number) => db.prepare('SELECT shot_id AS shot, role FROM proposal_shot WHERE proposal_id = ? ORDER BY role, position').all(id) as { shot: number; role: 'member' | 'spare' }[];
const lastEvent = (db: Db) => db.prepare('SELECT * FROM event WHERE undone = 0 ORDER BY id DESC LIMIT 1').get() as EventRow | undefined;
/** Posting happened in the real world, so undo stops there. "Marked by mistake" is the way back. */
const undoable = (e?: EventRow) => (e && e.action !== 'post' && e.action !== 'unpost' ? e : undefined);

/** Does one thing to the albums, completely or not at all. seen is the rev the page was showing. */
export function act(db: Db, a: Action, seen: number): number {
  return db.transaction(() => {
    if (rev(db) !== seen) throw new Stale('The albums changed in another tab. The page has been refreshed.');
    if (a.do === 'undo') undo(db);
    else {
      const before = JSON.stringify(Object.fromEntries(TABLES.map((t) => [t, db.prepare(`SELECT * FROM ${t}`).all()])));
      const what = change(db, a);
      db.prepare('INSERT INTO event (action, detail, before) VALUES (?,?,?)').run(a.do, JSON.stringify({ ...a, what }), before);
    }
    db.prepare("INSERT INTO meta (key, value) VALUES ('rev', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(seen + 1));
    return seen + 1;
  }).immediate();
}

function undo(db: Db): void {
  const e = undoable(lastEvent(db));
  if (!e) throw new Refused('There is nothing to undo.');
  const before = JSON.parse(e.before) as Record<string, Record<string, unknown>[]>;
  for (const t of [...TABLES].reverse()) db.prepare(`DELETE FROM ${t}`).run();
  for (const t of TABLES) for (const r of before[t]) { const k = Object.keys(r); db.prepare(`INSERT INTO ${t} (${k.join()}) VALUES (${k.map(() => '?').join()})`).run(...Object.values(r)); }
  db.prepare('UPDATE event SET undone = 1 WHERE id = ?').run(e.id);
}

/** Makes the change and returns a short description for the Undo button. */
function change(db: Db, a: Exclude<Action, { do: 'undo' }>): string {
  const { max } = config.albums;
  if (a.do === 'pick') {
    const p = db.prepare('SELECT * FROM proposal WHERE id = ?').get(a.proposal) as { id: number; title: string; detail: string } | undefined;
    if (!p) throw new Refused('That suggestion no longer exists.');
    if (db.prepare('SELECT 1 FROM album WHERE proposal_id = ?').get(p.id)) throw new Refused('You already picked this theme.');
    // It starts empty, with no film: Claude's examples are ideas, and only the photos you choose are kept from other albums.
    db.prepare('INSERT INTO album (proposal_id, title, film) VALUES (?,?,?)').run(p.id, p.title, '');
    return `picking ${p.title}`;
  }
  const get = (id: number) => { const x = db.prepare('SELECT * FROM album WHERE id = ?').get(id) as AlbumRow | undefined; if (!x) throw new Refused('That album is no longer picked.'); return x; };
  const album = get(a.album);
  if (a.do === 'unpost') {
    if (album.status !== 'posted') throw new Refused('This album is not marked as posted.');
    db.prepare("UPDATE album SET status = 'picked' WHERE id = ?").run(album.id);
    return `unmarking ${album.title}`;
  }
  const open = (x: AlbumRow) => { if (x.status === 'posted') throw new Refused(`${x.title} is posted, so it can't be changed. If that was a mistake, unmark it first.`); };
  open(album);
  const now = shotsIn(db, album.id), has = (s: number) => { if (!now.includes(s)) throw new Refused('That photo is not in this album.'); };
  const append = (s: number, to: number) => {
    const there = shotsIn(db, to);
    if (there.length >= max) throw new Refused(`That album already has ${max} photos, which is Instagram's limit.`);
    db.prepare('INSERT INTO album_shot (shot_id, album_id, position) VALUES (?,?,?)').run(s, to, 1 + ((db.prepare('SELECT MAX(position) m FROM album_shot WHERE album_id = ?').get(to) as { m: number | null }).m ?? -1));
  };
  const takeOut = (s: number) => { has(s); db.prepare('DELETE FROM album_shot WHERE shot_id = ?').run(s); };
  switch (a.do) {
    case 'unpick':
      for (const t of ['album_shot WHERE album_id', 'album WHERE id']) db.prepare(`DELETE FROM ${t} = ?`).run(album.id);
      return `putting back ${album.title}`;
    case 'remove': takeOut(a.shot); return `removing a photo from ${album.title}`;
    case 'add':
      if (takenBy(db).has(a.shot)) throw new Refused('That photo is already in an album.');
      if (!db.prepare('SELECT 1 FROM shot WHERE id = ?').get(a.shot)) throw new Refused('That photo no longer exists.');
      append(a.shot, album.id); return `adding a photo to ${album.title}`;
    case 'move': {
      const to = get(a.to); open(to);
      if (to.id === album.id) throw new Refused('It is already in that album.');
      takeOut(a.shot); append(a.shot, to.id); return `moving a photo to ${to.title}`;
    }
    case 'order':
      if (a.shots.length !== now.length || new Set(a.shots).size !== now.length || a.shots.some((s) => !now.includes(s))) throw new Stale('The photos in this album changed. The page has been refreshed.');
      a.shots.forEach((s, i) => db.prepare('UPDATE album_shot SET position = ? WHERE shot_id = ?').run(i, s));
      return `reordering ${album.title}`;
    case 'film': db.prepare('UPDATE album SET film = ? WHERE id = ?').run(String(a.film).slice(0, 80), album.id); return `changing the film for ${album.title}`;
    case 'post': if (!now.length) throw new Refused('This album has no photos yet.'); db.prepare("UPDATE album SET status = 'posted' WHERE id = ?").run(album.id); return `posting ${album.title}`;
    default: throw new Refused('Unknown action.');
  }
}

export function setVerdict(db: Db, proposal: number, verdict: string, note: string): void {
  if (!['', 'post', 'nearly', 'no'].includes(verdict)) throw new Refused('Unknown verdict.');
  if (!db.prepare('SELECT 1 FROM proposal WHERE id = ?').get(proposal)) throw new Refused('That suggestion no longer exists.');
  db.prepare('INSERT INTO verdict (proposal_id, verdict, note) VALUES (?,?,?) ON CONFLICT(proposal_id) DO UPDATE SET verdict = excluded.verdict, note = excluded.note').run(proposal, verdict, String(note).slice(0, 2000));
}

/** Uses another of the near-identical frames for this shot, everywhere. */
export function setFrame(db: Db, shot: number, photo: string): void {
  if (!db.prepare('SELECT 1 FROM shot_photo WHERE shot_id = ? AND photo_id = ?').get(shot, photo)) throw new Refused('That frame does not belong to this photo.');
  if (db.prepare("SELECT 1 FROM album_shot x JOIN album a ON a.id = x.album_id WHERE x.shot_id = ? AND a.status = 'posted'").get(shot)) throw new Refused("That photo is in a posted album, so it can't be changed.");
  db.prepare("UPDATE shot SET lead_id = ?, lead_by = 'you' WHERE id = ?").run(photo, shot);
}

/** Themes Claude has not looked for photos for yet: the ones you picked, and the ones you wrote. */
export const ungathered = (db: Db, runId: number) => db.prepare(`SELECT p.id, p.title FROM proposal p LEFT JOIN album a ON a.proposal_id = p.id WHERE p.run_id = ? AND p.id NOT IN (SELECT proposal_id FROM gathered)
  AND (a.status = 'picked' OR (a.id IS NULL AND p.axis = 'own' AND p.id NOT IN (SELECT proposal_id FROM verdict WHERE verdict = 'no'))) ORDER BY a.id IS NULL, a.id, p.id`).all(runId) as { id: number; title: string }[];

/** Every photo that could fit a theme, best first. The examples are always in it, even before Claude has looked. */
export function pool(db: Db, proposal: number, shots: Map<number, Shot>): { strong: number[]; loose: number[] } {
  const score = new Map(proposed(db, proposal).map((r) => [r.shot, r.role === 'member' ? 8 : 7]));
  for (const r of db.prepare('SELECT shot_id, score FROM fit WHERE proposal_id = ?').all(proposal) as { shot_id: number; score: number }[]) score.set(r.shot_id, Math.max(r.score, score.get(r.shot_id) ?? 0));
  const liked = (s: Shot) => (s.mark ? { yes: 100, maybe: 55, no: 0 }[s.mark] : s.predicted ?? 50);
  const all = [...score].flatMap(([id, n]) => { const s = shots.get(id); return s ? [{ id, n, liked: liked(s), no: s.mark === 'no' }] : []; }).sort((a, b) => b.n - a.n || b.liked - a.liked || a.id - b.id);
  // A photo you marked no can still fit, so it stays findable, just not first.
  const strong = all.filter((x) => x.n >= config.albums.fitStrong && !x.no);
  return { strong: strong.map((x) => x.id), loose: all.filter((x) => x.n >= config.albums.fitLoose && !strong.includes(x)).map((x) => x.id) };
}

/** A few photos to stand for a theme you wrote: the closest fits, from different scenes where there are enough. */
function oneEach(ids: number[], shots: Map<number, Shot>): number[] {
  const scenes = new Set<string>(), first = ids.filter((id) => { const s = shots.get(id)!.scene; if (s === null || scenes.has(s)) return s === null; scenes.add(s); return true; });
  return [...first, ...ids.filter((id) => !first.includes(id))].slice(0, config.albums.examples);
}

/** Everything the theme and album pages show. Which photos are taken is worked out here every time, never stored. */
export function pickerState(db: Db, runId: number) {
  const all = new Map(albums(db).map((a) => [a.id, a])), taken = takenBy(db), shots = runShots(db, runId), looks = looksFound(db), byId = new Map(shots.map((s) => [s.id, s]));
  const verdicts = new Map((db.prepare('SELECT * FROM verdict').all() as { proposal_id: number; verdict: string; note: string }[]).map((v) => [v.proposal_id, v]));
  const looked = new Set((db.prepare('SELECT proposal_id FROM gathered').all() as { proposal_id: number }[]).map((r) => r.proposal_id));
  const frames = new Map<number, { id: string; name: string; ratio: number }[]>();
  for (const f of db.prepare('SELECT x.shot_id, p.id, p.name, p.width, p.height FROM run_shot r JOIN shot_photo x ON x.shot_id = r.shot_id JOIN photo p ON p.id = x.photo_id WHERE r.run_id = ? ORDER BY p.taken, p.name').all(runId) as { shot_id: number; id: string; name: string; width: number; height: number }[]) frames.set(f.shot_id, [...(frames.get(f.shot_id) ?? []), { id: f.id, name: f.name, ratio: f.width / f.height }]);
  const proposals = (db.prepare('SELECT * FROM proposal WHERE run_id = ? ORDER BY passed DESC, rank DESC, id').all(runId) as { id: number; title: string; axis: string; passed: number; detail: string }[]).map((p) => {
    const ps = proposed(db, p.id), album = [...all.values()].find((a) => a.proposal_id === p.id), said = verdicts.get(p.id), own = p.axis === 'own';
    const members = ps.filter((r) => r.role === 'member').map((r) => r.shot), fits = album || own ? pool(db, p.id, byId) : null;
    return {
      id: p.id, title: p.title, axis: p.axis, passed: !!p.passed, detail: JSON.parse(p.detail) as Detail,
      own, gathered: looked.has(p.id), members, examples: own ? oneEach(fits!.strong, byId) : members, fitting: fits?.strong.length ?? 0, spares: ps.filter((r) => r.role === 'spare').map((r) => r.shot),
      state: album ? album.status : 'available' as const,
      album: album ? { id: album.id, film: album.film, shots: shotsIn(db, album.id), gathered: looked.has(p.id), previews: filmState(db, p.id, shotsIn(db, album.id), byId, looks), ready: readyIn(shotsIn(db, album.id), byId), whole: wholeState(db, shotsIn(db, album.id), byId, wholeLooks(db, p.id, album.film, looks)), ...fits! } : null,
      // "No" clears a theme off the page. It is worked out from the verdict, so taking the verdict back brings it back.
      cleared: !album && said?.verdict === 'no', verdict: said?.verdict ?? '', note: said?.note ?? '',
    };
  });
  const last = undoable(lastEvent(db));
  return {
    rev: rev(db), max: config.albums.max, undo: last ? (JSON.parse(last.detail) as { what: string }).what : null, order: shots.map((s) => s.id),
    shots: Object.fromEntries(shots.map((s) => [s.id, { name: s.name, when: when(s.taken), lead: s.lead, wide: s.width > s.height, ratio: s.width / s.height, frames: frames.get(s.id)!.length > 1 ? frames.get(s.id)! : [], taken: taken.has(s.id) ? { album: taken.get(s.id)!, title: all.get(taken.get(s.id)!)!.title, posted: all.get(taken.get(s.id)!)!.status === 'posted' } : null }])),
    proposals, leftovers: shots.filter((s) => !taken.has(s.id) && (s.tier === 'YES' || s.tier === 'LIKELY YES')).map((s) => s.id),
  };
}
