import { config } from './config.ts';
import { runShots, usedId, type Db, type Shot } from './db.ts';
import { filmLeft, filmState, looksFound, readyIn, setAside, wholeLooks, wholeState } from './previews.ts';
import { Refused } from './refused.ts';
import { when } from './stages/look.ts';
import { SHAPES, type Shape } from './shape.ts';
import { missed } from './tips.ts';
import type { Detail } from './stages/suggest.ts';

/** The page showed an older state than the database holds. Reload and look again. */
export class Stale extends Error { override name = 'Stale'; }
export { Refused };

export type Action =
  | { do: 'pick'; proposal: number }
  | { do: 'unpick'; album: number }
  | { do: 'remove'; album: number; shot: number }
  | { do: 'add'; album: number; shot: number }
  | { do: 'order'; album: number; shots: number[] }
  | { do: 'film'; album: number; film: string }
  | { do: 'shape'; album: number; shape: Shape }
  | { do: 'crop'; album: number; shot: number; at: number }
  | { do: 'cut'; album: number; shot: number }
  | { do: 'swap'; album: number; shot: number; out: number }
  | { do: 'target'; album: number; size: number }
  | { do: 'narrowed'; album: number }
  | { do: 'final'; album: number; on: boolean }
  | { do: 'undo' };

interface AlbumRow { id: number; proposal_id: number; title: string; film: string; shape: Shape; final: number; target: number; narrowed: number }
interface EventRow { id: number; action: string; detail: string; before: string }
const TABLES = ['album', 'album_shot', 'album_cut', 'album_crop'] as const;

export const rev = (db: Db): number => Number((db.prepare("SELECT value FROM meta WHERE key = 'rev'").get() as { value: string } | undefined)?.value ?? 0);
const albums = (db: Db) => db.prepare('SELECT * FROM album').all() as AlbumRow[];
const shotsIn = (db: Db, album: number) => (db.prepare('SELECT shot_id FROM album_shot WHERE album_id = ? ORDER BY position').all(album) as { shot_id: number }[]).map((r) => r.shot_id);
const cutFrom = (db: Db, album: number) => (db.prepare('SELECT shot_id FROM album_cut WHERE album_id = ? ORDER BY position').all(album) as { shot_id: number }[]).map((r) => r.shot_id);
/** The size to narrow albums down to when they have none of their own: the one you set last. */
const usualSize = (db: Db) => Number((db.prepare("SELECT value FROM meta WHERE key = 'album-size'").get() as { value: string } | undefined)?.value ?? config.albums.target);
const cropsIn = (db: Db, album: number) => Object.fromEntries((db.prepare('SELECT shot_id, at FROM album_crop WHERE album_id = ?').all(album) as { shot_id: number; at: number }[]).map((r) => [r.shot_id, r.at]));
const proposed = (db: Db, id: number) => db.prepare('SELECT shot_id AS shot, role FROM proposal_shot WHERE proposal_id = ? ORDER BY role, position').all(id) as { shot: number; role: 'member' | 'spare' }[];
const lastEvent = (db: Db) => db.prepare('SELECT * FROM event WHERE undone = 0 ORDER BY id DESC LIMIT 1').get() as EventRow | undefined;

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
  const e = lastEvent(db);
  if (!e) throw new Refused('There is nothing to undo.');
  const before = JSON.parse(e.before) as Record<string, Record<string, unknown>[]>;
  // A step from before albums were narrowed down knows nothing of it, so what is there now stays.
  const now = new Map(albums(db).map((a) => [a.id, a]));
  before.album = (before.album ?? []).map((r) => ('narrowed' in r ? r : { ...r, target: now.get(Number(r.id))?.target ?? 0, narrowed: now.get(Number(r.id))?.narrowed ?? 0 }));
  before.album = before.album.map((r) => ('final' in r ? r : { ...r, final: now.get(Number(r.id))?.final ?? 0 })); // nor does one from before you finalized them
  // A step holds every album there was, also those of a trip that is done by now. Those stay as they are.
  const over = new Set((db.prepare("SELECT p.id FROM proposal p JOIN run r ON r.id = p.run_id WHERE json_extract(r.stages, '$.finish') IS NOT NULL").all() as { id: number }[]).map((p) => p.id));
  if (over.size) {
    const shut = new Set([...before.album, ...now.values()].filter((a) => over.has(Number(a.proposal_id))).map((a) => Number(a.id)));
    for (const t of TABLES) { const of = (r: Record<string, unknown>) => shut.has(Number(t === 'album' ? r.id : r.album_id)); before[t] = [...(before[t] ?? []).filter((r) => !of(r)), ...(db.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[]).filter(of)]; }
    const same = (rows: Record<string, unknown>[]) => rows.map((r) => JSON.stringify(Object.entries(r).sort())).sort().join();
    if (TABLES.every((t) => same(before[t]) === same(db.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[]))) throw new Refused('There is nothing to undo.'); // it was a step of that trip
  }
  for (const t of [...TABLES].reverse()) db.prepare(`DELETE FROM ${t}`).run();
  // A step can come from an older database, through a backup, with a column that is gone since.
  const has = (t: string) => (db.prepare('SELECT name FROM pragma_table_info(?)').all(t) as { name: string }[]).map((c) => c.name);
  for (const t of TABLES) { const cols = has(t); for (const r of before[t] ?? []) { const k = Object.keys(r).filter((c) => cols.includes(c)); db.prepare(`INSERT INTO ${t} (${k.join()}) VALUES (${k.map(() => '?').join()})`).run(...k.map((c) => r[c])); } }
  db.prepare('UPDATE album SET title = (SELECT title FROM proposal WHERE id = proposal_id)').run(); // a new title is no step, so undoing one never brings the old title back
  db.prepare('UPDATE event SET undone = 1 WHERE id = ?').run(e.id);
}

/** Makes the change and returns a short description for the Undo button. */
function change(db: Db, a: Exclude<Action, { do: 'undo' }>): string {
  const { max } = config.albums;
  if (a.do === 'pick') {
    const p = db.prepare('SELECT * FROM proposal WHERE id = ?').get(a.proposal) as { id: number; title: string; detail: string } | undefined;
    if (!p) throw new Refused('That suggestion no longer exists.');
    if (db.prepare('SELECT 1 FROM album WHERE proposal_id = ?').get(p.id)) throw new Refused('You already picked this theme.');
    // It starts empty, with no film: Claude's examples are ideas, and only you choose its photos.
    db.prepare('INSERT INTO album (id, proposal_id, title, film) VALUES (?,?,?,?)').run(usedId(db, 'album') + 1, p.id, p.title, '');
    return `picking ${p.title}`;
  }
  const get = (id: number) => { const x = db.prepare('SELECT * FROM album WHERE id = ?').get(id) as AlbumRow | undefined; if (!x) throw new Refused('That album is no longer picked.'); return x; };
  const album = get(a.album);
  const now = shotsIn(db, album.id), held = () => db.prepare('UPDATE album SET final = 0 WHERE id = ?').run(album.id); // without photos or a film it isn't finished, so there is nothing to post
  /** More photos than you wanted, once you had settled on them, are candidates again. With its film chosen, an album only goes back when it no longer fits a post, and a finalized one never does: you may add a photo before you cut another. */
  const grown = (n: number, target: number) => { if (album.narrowed && !album.final && n > (album.film ? max : target)) { db.prepare('UPDATE album SET narrowed = 0 WHERE id = ?').run(album.id); held(); } };
  switch (a.do) {
    case 'unpick':
      for (const t of ['album_shot WHERE album_id', 'album_cut WHERE album_id', 'album_crop WHERE album_id', 'album WHERE id']) db.prepare(`DELETE FROM ${t} = ?`).run(album.id);
      return `putting back ${album.title}`;
    case 'remove':
    case 'cut': // the same, but it stays at hand under what you cut
      if (!now.includes(a.shot)) throw new Refused('That photo is not in this album.');
      db.prepare('DELETE FROM album_shot WHERE album_id = ? AND shot_id = ?').run(album.id, a.shot); if (now.length === 1) { held(); db.prepare('UPDATE album SET narrowed = 0 WHERE id = ?').run(album.id); }
      if (a.do === 'cut') db.prepare('INSERT INTO album_cut (shot_id, album_id, position) VALUES (?,?, (SELECT COALESCE(MAX(position), -1) + 1 FROM album_cut WHERE album_id = ?))').run(a.shot, album.id, album.id);
      return `${a.do === 'cut' ? 'cutting' : 'removing'} a photo from ${album.title}`;
    case 'add':
      if (now.includes(a.shot)) throw new Refused('That photo is already in this album.');
      if (!db.prepare('SELECT 1 FROM shot WHERE id = ?').get(a.shot)) throw new Refused('That photo no longer exists.');
      db.prepare('DELETE FROM album_cut WHERE album_id = ? AND shot_id = ?').run(album.id, a.shot);
      db.prepare('INSERT INTO album_shot (shot_id, album_id, position) VALUES (?,?,?)').run(a.shot, album.id, 1 + ((db.prepare('SELECT MAX(position) m FROM album_shot WHERE album_id = ?').get(album.id) as { m: number | null }).m ?? -1));
      grown(now.length + 1, album.target || usualSize(db));
      return `adding a photo to ${album.title}`;
    case 'swap': // the new one gets the place of the old one, which is cut
      if (!now.includes(a.out)) throw new Refused('That photo is not in this album.');
      if (now.includes(a.shot)) throw new Refused('That photo is already in this album.');
      if (!db.prepare('SELECT 1 FROM shot WHERE id = ?').get(a.shot)) throw new Refused('That photo no longer exists.');
      db.prepare('DELETE FROM album_cut WHERE album_id = ? AND shot_id = ?').run(album.id, a.shot);
      db.prepare('UPDATE album_shot SET shot_id = ? WHERE album_id = ? AND shot_id = ?').run(a.shot, album.id, a.out);
      db.prepare('INSERT INTO album_cut (shot_id, album_id, position) VALUES (?,?, (SELECT COALESCE(MAX(position), -1) + 1 FROM album_cut WHERE album_id = ?))').run(a.out, album.id, album.id);
      return `swapping a photo in ${album.title}`;
    case 'order':
      if (a.shots.length !== now.length || new Set(a.shots).size !== now.length || a.shots.some((s) => !now.includes(s))) throw new Stale('The photos in this album changed. The page has been refreshed.');
      a.shots.forEach((s, i) => db.prepare('UPDATE album_shot SET position = ? WHERE album_id = ? AND shot_id = ?').run(i, album.id, s));
      return `reordering ${album.title}`;
    case 'film': if (a.film !== album.film) filmLeft(db, album.proposal_id, album.film); db.prepare('UPDATE album SET film = ? WHERE id = ?').run(String(a.film).slice(0, 80), album.id); if (!a.film) held(); return `changing the film for ${album.title}`;
    case 'shape':
      if (!Object.hasOwn(SHAPES, a.shape)) throw new Refused('An album is portrait or landscape.');
      db.prepare('UPDATE album SET shape = ? WHERE id = ?').run(a.shape, album.id); return `making ${album.title} ${a.shape}`;
    case 'crop':
      if (!album.shape) throw new Refused('Say whether the album is portrait or landscape first.');
      if (!db.prepare('SELECT 1 FROM shot WHERE id = ?').get(a.shot)) throw new Refused('That photo no longer exists.');
      if (typeof a.at !== 'number' || !(a.at >= 0 && a.at <= 1)) throw new Refused('That crop is outside the photo.');
      db.prepare('INSERT INTO album_crop (shot_id, album_id, at) VALUES (?,?,?) ON CONFLICT (album_id, shot_id) DO UPDATE SET at = excluded.at').run(a.shot, album.id, Math.round(a.at * 1000) / 1000); return `moving a crop in ${album.title}`;
    case 'target':
      if (!Number.isInteger(a.size) || a.size < 1 || a.size > max) throw new Refused(`An album can have 1 to ${max} photos.`);
      db.prepare('UPDATE album SET target = ? WHERE id = ?').run(a.size, album.id); db.prepare("INSERT INTO meta (key, value) VALUES ('album-size', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(a.size));
      return `aiming for ${a.size} in ${album.title}`;
    case 'narrowed':
      if (!now.length) throw new Refused('Choose some photos for this album first.');
      db.prepare('UPDATE album SET narrowed = 1 WHERE id = ?').run(album.id); return `settling on the photos of ${album.title}`;
    case 'final':
      if (a.on && now.length && !album.narrowed) throw new Refused(`Narrow down ${album.title} first.`);
      if (a.on && (!now.length || !album.film)) throw new Refused(`Choose ${now.length ? 'a film' : 'photos and a film'} for ${album.title} first.`);
      if (a.on) db.prepare('UPDATE album SET final = 1 WHERE id = ?').run(album.id); else held();
      return `${a.on ? 'finalizing' : 'opening'} ${album.title}${a.on ? '' : ' again'}`;
    default: throw new Refused('Unknown action.');
  }
}

export function setVerdict(db: Db, proposal: number, verdict: string, note: string): void {
  if (!['', 'post', 'nearly', 'no'].includes(verdict)) throw new Refused('Unknown verdict.');
  if (!db.prepare('SELECT 1 FROM proposal WHERE id = ?').get(proposal)) throw new Refused('That suggestion no longer exists.');
  db.prepare('INSERT INTO verdict (proposal_id, verdict, note) VALUES (?,?,?) ON CONFLICT(proposal_id) DO UPDATE SET verdict = excluded.verdict, note = excluded.note').run(proposal, verdict, String(note).slice(0, 2000));
}

/** Uses another of the near-identical frames for this shot, everywhere. */
export function setFrame(db: Db, shot: number, photo: string, back = false): void {
  if (!db.prepare('SELECT 1 FROM shot_photo WHERE shot_id = ? AND photo_id = ?').get(shot, photo)) throw new Refused('That frame does not belong to this photo.');
  db.prepare("UPDATE shot SET lead_id = ?, lead_by = ? WHERE id = ?").run(photo, back ? 'claude' : 'you', shot); // back is Undo: then it is no choice of yours
}

/** Themes Claude has not looked for photos for yet: the ones you picked, and the ones you wrote. */
export const ungathered = (db: Db, runId: number) => db.prepare(`SELECT p.id, p.title FROM proposal p LEFT JOIN album a ON a.proposal_id = p.id WHERE p.run_id = ? AND p.id NOT IN (SELECT proposal_id FROM gathered)
  AND (a.id IS NOT NULL OR (p.axis = 'own' AND p.id NOT IN (SELECT proposal_id FROM verdict WHERE verdict = 'no'))) ORDER BY a.id IS NULL, a.id, p.id`).all(runId) as { id: number; title: string }[];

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

/**
 * The photos Claude would start with, which the album page marks: its own examples, then the closest fits you marked yes
 * or are expected to like, one from each scene. It is worked out from what Claude said before, and chooses nothing.
 */
function standouts(members: number[], strong: number[], db: Db, proposal: number, shape: Shape, shots: Map<number, Shot>): number[] {
  const close = new Set((db.prepare('SELECT shot_id FROM fit WHERE proposal_id = ? AND score >= ?').all(proposal, config.albums.standoutFit) as { shot_id: number }[]).map((r) => r.shot_id));
  const usable = strong.filter((id) => { const s = shots.get(id)!; return shape !== 'landscape' || s.width > s.height; }), mine = usable.filter((id) => members.includes(id)), scenes = new Set(mine.map((id) => shots.get(id)!.scene));
  const more = usable.filter((id) => { const s = shots.get(id)!; if (mine.includes(id) || !close.has(id) || (s.tier !== 'YES' && s.tier !== 'LIKELY YES') || (s.scene !== null && scenes.has(s.scene))) return false; scenes.add(s.scene); return true; });
  return [...mine, ...more].slice(0, config.albums.standouts);
}

/** A few photos to stand for a theme you wrote: the closest fits, from different scenes where there are enough. */
function oneEach(ids: number[], shots: Map<number, Shot>): number[] {
  const scenes = new Set<string>(), first = ids.filter((id) => { const s = shots.get(id)!.scene; if (s === null || scenes.has(s)) return s === null; scenes.add(s); return true; });
  return [...first, ...ids.filter((id) => !first.includes(id))].slice(0, config.albums.examples);
}

/** Everything the theme and album pages show. A photo can be in any number of albums. */
export function pickerState(db: Db, runId: number) {
  const all = new Map(albums(db).map((a) => [a.id, a])), used = new Set((db.prepare('SELECT DISTINCT shot_id FROM album_shot').all() as { shot_id: number }[]).map((r) => r.shot_id)), shots = runShots(db, runId), looks = looksFound(db), byId = new Map(shots.map((s) => [s.id, s]));
  const verdicts = new Map((db.prepare('SELECT * FROM verdict').all() as { proposal_id: number; verdict: string; note: string }[]).map((v) => [v.proposal_id, v]));
  const looked = new Set((db.prepare('SELECT proposal_id FROM gathered').all() as { proposal_id: number }[]).map((r) => r.proposal_id));
  const frames = new Map<number, { id: string; name: string; ratio: number }[]>();
  for (const f of db.prepare('SELECT x.shot_id, p.id, p.name, p.width, p.height FROM run_shot r JOIN shot_photo x ON x.shot_id = r.shot_id JOIN photo p ON p.id = x.photo_id WHERE r.run_id = ? ORDER BY p.taken, p.name').all(runId) as { shot_id: number; id: string; name: string; width: number; height: number }[]) frames.set(f.shot_id, [...(frames.get(f.shot_id) ?? []), { id: f.id, name: f.name, ratio: f.width / f.height }]);
  const keptIn = (id: number) => (db.prepare('SELECT look_id FROM film_kept WHERE proposal_id = ?').all(id) as { look_id: string }[]).map((r) => r.look_id);
  const proposals = (db.prepare('SELECT * FROM proposal WHERE run_id = ? ORDER BY passed DESC, rank DESC, id').all(runId) as { id: number; title: string; axis: string; passed: number; detail: string }[]).map((p) => {
    const ps = proposed(db, p.id), album = [...all.values()].find((a) => a.proposal_id === p.id), said = verdicts.get(p.id), own = p.axis === 'own', aside = album ? setAside(db, p.id, album.film, looks) : [];
    const members = ps.filter((r) => r.role === 'member').map((r) => r.shot), fits = album || own ? pool(db, p.id, byId) : null;
    return {
      id: p.id, title: p.title, axis: p.axis, passed: !!p.passed, detail: JSON.parse(p.detail) as Detail,
      own, gathered: looked.has(p.id), members, examples: own ? oneEach(fits!.strong, byId) : members, fitting: fits?.strong.length ?? 0, spares: ps.filter((r) => r.role === 'spare').map((r) => r.shot),
      state: album ? 'picked' as const : 'available' as const,
      album: album ? { id: album.id, film: album.film, shape: album.shape, crops: cropsIn(db, album.id), final: !!album.final, target: album.target || usualSize(db), narrowed: !!album.narrowed, cut: cutFrom(db, album.id), shots: shotsIn(db, album.id), gathered: looked.has(p.id), previews: filmState(db, p.id, shotsIn(db, album.id), byId, looks), ready: readyIn(shotsIn(db, album.id), byId), whole: wholeState(db, shotsIn(db, album.id), byId, wholeLooks(db, p.id, album.film, looks), aside), aside, tips: missed(db, p.id, keptIn(p.id), aside), ...fits!, standouts: standouts(members, fits!.strong, db, p.id, album.shape, byId) } : null,
      // "No" clears a theme off the page. It is worked out from the verdict, so taking the verdict back brings it back.
      cleared: !album && said?.verdict === 'no', verdict: said?.verdict ?? '', note: said?.note ?? '',
    };
  });
  const last = lastEvent(db);
  return {
    rev: rev(db), max: config.albums.max, undo: last ? (JSON.parse(last.detail) as { what: string }).what : null, order: shots.map((s) => s.id),
    shots: Object.fromEntries(shots.map((s) => [s.id, { name: s.name, when: when(s.taken), lead: s.lead, wide: s.width > s.height, ratio: s.width / s.height, frames: frames.get(s.id)!.length > 1 ? frames.get(s.id)! : [] }])),
    proposals, leftovers: shots.filter((s) => !used.has(s.id) && (s.tier === 'YES' || s.tier === 'LIKELY YES')).map((s) => s.id),
  };
}
