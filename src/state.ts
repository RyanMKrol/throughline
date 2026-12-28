import { basename } from 'node:path';
import type { Db } from './db.ts';
import { standingNow } from './review.ts';

// Everything the tool knows about a trip, to and from words: photos by file name, films by film name. No pictures and no coordinates.
// Each column of each table is listed below, as kept or as left out with the reason. Saving stops at a column that isn't, so nothing new can go missing unnoticed.

/** What a value holds. The names of things (shot, photo, look and so on) are numbers in the database and get another one elsewhere. plain is said only of what never holds such a number. A ? in front means it can be left empty. */
export type Kind = 'shot' | 'photo' | 'look' | 'theme' | 'album' | 'run' | 'direction' | 'chat' | 'event';
type Shape = 'plain' | 'json' | Kind | `?${Kind}` | 'idea' | { list: Shape } | { map: [Shape, Shape] } | { obj: Record<string, Shape> };
interface Left { left: string }
/** in: a value kept as JSON text in its column. */
type Column = Shape | { in: Shape } | Left;
const left = (why: string): Left => ({ left: why }), text = (shape: Shape) => ({ in: shape });

const AGAIN = 'read from the photo again', WORK = 'work that was under way, or why it stopped', PICTURE = 'pictures, which Lightroom makes again';
const IDEA: Shape = { obj: { what: 'plain', shot: 'shot', frame: '?photo', out: '?shot', rather: '?shot', beside: { list: 'shot' }, why: 'plain' } };
const LOOKS: Shape = { list: 'look' }, SHOTS: Shape = { list: 'shot' }, THEMES: Shape = { list: 'theme' };
const PLACED: Shape = { list: { obj: { shot_id: 'shot', album_id: 'album', position: 'plain' } } };

export const TABLES: Record<string, Record<string, Column> | Left> = {
  photo: { id: 'photo', name: 'plain', taken: 'plain', lat: left(`${AGAIN}. The file only says that there was a location`), lon: left(AGAIN), width: 'plain', height: 'plain', facts: text('json'), lens: 'plain' },
  photo_file: { fingerprint: 'plain', photo_id: 'photo', path: left('where the photos are is said when the trip is brought back. The file name is kept'), bytes: 'plain' },
  shot: { id: 'shot', lead_id: 'photo', lead_by: 'plain', note: text('json'), scene: 'plain' },
  shot_photo: { photo_id: 'photo', shot_id: 'shot' },
  run: { id: 'run', name: 'plain', folder: left('said when the trip is brought back'), created: 'plain', stages: text({ obj: { prepare: 'json', look: 'json', suggest: 'json', themes: 'json', export: 'json', held: 'json', reveal: 'json' } }) },
  run_shot: { run_id: 'run', shot_id: 'shot', position: 'plain' },
  outing: { run_id: 'run', start_shot: 'shot', name: 'plain', source: 'plain', why: 'plain', sure: 'plain', confirmed: 'plain', same_as: '?shot', maybe_same_as: '?shot' },
  taste: { shot_id: 'shot', mark: 'plain', predicted: 'plain', reason: 'plain' },
  proposal: {
    id: 'theme', run_id: 'run', title: 'plain', axis: 'plain', passed: 'plain', rank: 'plain',
    detail: text({ obj: { named: 'plain', same: 'plain', different: 'plain', weakest: 'plain', lookInWords: 'plain', place: 'plain', scores: 'json', strangerSaid: 'json', pack: 'plain', films: 'json', failedWhy: 'plain', asked: 'plain',
      fixes: { list: { obj: { shot: 'shot', exposure: 'plain', warmth: 'plain', tint: 'plain', note: 'plain' } } } } }),
  },
  proposal_shot: { proposal_id: 'theme', shot_id: 'shot', role: 'plain', position: 'plain' },
  direction: { id: 'direction', run_id: 'run', text: 'plain', found: 'plain' },
  album: { id: 'album', proposal_id: 'theme', title: 'plain', film: 'plain', shape: 'plain', upload: left('no longer used'), status: left('only in older databases, always the same, and never read'), final: 'plain', target: 'plain', narrowed: 'plain' },
  album_shot: { shot_id: 'shot', album_id: 'album', position: 'plain' },
  album_cut: { shot_id: 'shot', album_id: 'album', position: 'plain' },
  album_crop: { shot_id: 'shot', album_id: 'album', at: 'plain' },
  gathered: { proposal_id: 'theme', at: 'plain' },
  fit: { proposal_id: 'theme', shot_id: 'shot', score: 'plain' },
  verdict: { proposal_id: 'theme', verdict: 'plain', note: 'plain' },
  event: {
    id: 'event', at: 'plain', action: 'plain', undone: left('steps you undid already do nothing any more'),
    detail: text({ obj: { do: 'plain', album: 'album', proposal: 'theme', shot: 'shot', out: 'shot', shots: SHOTS, at: 'plain', film: 'plain', shape: 'plain', size: 'plain', on: 'plain', what: 'plain' } }),
    before: text({ obj: { album: { list: { obj: { id: 'album', proposal_id: 'theme', title: 'plain', film: 'plain', shape: 'plain', upload: 'plain', final: 'plain', target: 'plain', narrowed: 'plain' } } }, album_shot: PLACED, album_cut: PLACED, album_crop: { list: { obj: { shot_id: 'shot', album_id: 'album', at: 'plain' } } } } }),
  },
  look: left("the films in your pack, read from the pack again"),
  film_base: { photo_id: 'photo', base: text('json') },
  film_ready: { run_id: 'run', on: 'plain', problem: left(WORK) },
  film_unready: left(WORK),
  film_render: left(PICTURE),
  film_photo: { proposal_id: 'theme', shot_id: 'shot', position: 'plain' },
  film_kept: { proposal_id: 'theme', look_id: 'look' },
  film_aside: { proposal_id: 'theme', look_id: 'look', at: 'plain' },
  film_queue: left(WORK),
  film_early: { proposal_id: 'theme', stand: text(SHOTS), off: 'plain', problem: left(WORK), logs: left(WORK) },
  film_tip: { proposal_id: 'theme', photos: text({ list: 'photo' }), picks: text({ list: { obj: { look: 'look', why: 'plain', like: LOOKS } } }), shown: text(LOOKS) },
  post: { proposal_id: 'theme', text: 'plain', stats: text('json'), openings: text('json'), at: 'plain', shots: text(SHOTS) },
  asked: left(WORK),
  chat: { id: 'chat', run_id: 'run', who: 'plain', text: 'plain', spot: text({ obj: { page: 'plain', album: 'theme', film: 'look' } }), show: text({ obj: { films: { list: { obj: { album: 'theme', look: 'look' } } }, photos: SHOTS, albums: THEMES } }), problem: 'plain', gone: 'plain' },
  review: {
    run_id: 'run', done: 'plain', seen: text({ map: ['theme', 'plain'] }), off: text({ list: 'idea' }), picks: text({ map: ['idea', 'shot'] }),
    result: text({ obj: { say: 'plain', order: THEMES, late: THEMES, albums: { list: { obj: { album: 'theme', say: 'plain', better: 'plain', fresh: 'plain', ideas: { list: IDEA } } } }, notes: { list: { obj: { what: 'plain', albums: THEMES, why: 'plain' } } } } }),
  },
  meta: { key: 'plain', value: 'plain' },
};
/** Loose facts. The rest of them are counters and timings that start again by themselves. */
export const META: Record<string, true | Left> = { 'album-size': true, rev: left('counts changes, for pages that are open'), 'used-run': left('worked out again'), 'used-album': left('worked out again'), 'film-secs': left('how fast this Mac is'), 'ready-secs': left('how fast this Mac is'), 'early-problem': left(WORK), forgotten: left('photos of a trip that was reset') };
/** Steps that aren't kept: a trip that comes back with its photos isn't finished, and nothing is under way in it. */
const NOT_STAGES = ['finish', 'trying'];

export type Row = Record<string, any>;
export type Rows = Record<string, Row[]>;
const isLeft = (c: unknown): c is Left => typeof c === 'object' && c !== null && 'left' in c;
const kept = Object.entries(TABLES).filter((t): t is [string, Record<string, Column>] => !isLeft(t[1]));

/** What the database can hold that nobody has said is kept or left out. */
export function uncovered(db: Db): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).flatMap(({ name }) => {
    const t = TABLES[name]; if (!t) return [name]; if (isLeft(t)) return [];
    return (db.prepare('SELECT name FROM pragma_table_info(?)').all(name) as { name: string }[]).filter((c) => !(c.name in t)).map((c) => `${name}.${c.name}`);
  }).concat((db.prepare('SELECT key FROM meta').all() as { key: string }[]).filter((m) => !(m.key in META)).map((m) => `meta.${m.key}`));
}

/** Stands for a photo that isn't there any more. What needs it goes with it. */
const GONE = Symbol('gone');
type Change = (kind: Kind, value: any) => any;
/** Whether something nobody described could hold the number of a photo, theme or film. If so it can't be kept safely. */
function risky(v: unknown): boolean {
  if (typeof v === 'number') return true;
  if (typeof v === 'string') return /^\d+$|^[a-z]+:\d+|[0-9a-f]{16}/.test(v);
  return typeof v === 'object' && v !== null && (Array.isArray(v) ? v.some(risky) : Object.entries(v).some(([k, x]) => risky(k) || risky(x)));
}
/** Goes through a value and changes every number of a photo, theme, album or film in it. */
function walk(shape: Shape, v: any, to: Change, at: string): any {
  if (shape === 'plain' || shape === 'json' || v === null || v === undefined || v === '' && typeof shape === 'object') return v;
  if (shape === 'idea') { // an idea's key: what:theme:photo, and then the photo it replaces or the frame it is about
    const [what, theme, shot, ...rest] = String(v).split(':'); if (!shot) return v;
    const all = [to('theme', Number(theme)), to('shot', NUM.test(shot) ? Number(shot) : shot), ...rest.map((x) => (what === 'frame' ? to('photo', x) : to('shot', NUM.test(x) ? Number(x) : x)))];
    return all.includes(GONE) ? GONE : [what, ...all].join(':');
  }
  if (typeof shape === 'string') { const out = to(shape.replace('?', '') as Kind, v); return out === GONE && shape[0] === '?' ? null : out; }
  if ('list' in shape) { if (!Array.isArray(v)) throw new Error(`${at} isn't a list`); return v.map((x) => walk(shape.list, x, to, at)).filter((x) => x !== GONE); }
  if (typeof v !== 'object') throw new Error(`${at} isn't what it should be`);
  if ('map' in shape) return Object.fromEntries(Object.entries(v).map(([k, x]) => [walk(shape.map[0], NUM.test(k) ? Number(k) : k, to, at), walk(shape.map[1], x, to, at)] as const).filter((e) => !e.includes(GONE as any)));
  const out: Row = {};
  for (const [k, x] of Object.entries(v)) {
    const s = Object.hasOwn(shape.obj, k) ? shape.obj[k] : undefined;
    if (!s && risky(x)) throw new Error(`${at}.${k} is new, and may point to a photo or a theme`);
    const y = s ? walk(s, x, to, `${at}.${k}`) : x;
    if (y === GONE) return GONE;
    if (!(y === null && x !== null)) out[k] = y; // one that could be left empty is left out
  }
  return out;
}
const NUM = /^-?\d+$/;
/** Changes the numbers in all rows. A row about something that is gone goes too. */
function change(rows: Rows, to: Change): Rows {
  return Object.fromEntries(kept.map(([t, cols]) => [t, (rows[t] ?? []).flatMap((r) => {
    const out: Row = {};
    for (const [k, v] of Object.entries(r)) { const c = cols[k]; out[k] = c === undefined || isLeft(c) ? v : walk(typeof c === 'object' && 'in' in c ? c.in : c, v, to, `${t}.${k}`); if (out[k] === GONE) return []; }
    return [out];
  })]));
}

const T = '(SELECT id FROM proposal WHERE run_id = $run)', A = `(SELECT id FROM album WHERE proposal_id IN ${T})`, S = '(SELECT value FROM json_each($shots))', P = `(SELECT photo_id FROM shot_photo WHERE shot_id IN ${S})`;
const WHERE: Record<string, string> = {
  run: 'id = $run', proposal: `id IN ${T}`, album: `id IN ${A}`, shot: `id IN ${S}`, photo: `id IN ${P}`,
  ...Object.fromEntries(['run_shot', 'outing', 'direction', 'chat', 'review', 'film_ready'].map((t) => [t, 'run_id = $run'])),
  ...Object.fromEntries(['album_shot', 'album_cut', 'album_crop'].map((t) => [t, `album_id IN ${A}`])),
  ...Object.fromEntries(['proposal_shot', 'gathered', 'fit', 'verdict', 'film_photo', 'film_kept', 'film_aside', 'film_early', 'film_tip', 'post'].map((t) => [t, `proposal_id IN ${T}`])),
  ...Object.fromEntries(['shot_photo', 'taste'].map((t) => [t, `shot_id IN ${S}`])), ...Object.fromEntries(['photo_file', 'film_base'].map((t) => [t, `photo_id IN ${P}`])),
};
const OF_PHOTOS = ['shot', 'photo', 'shot_photo', 'taste', 'photo_file', 'film_base'];
/** Stands in for how an album is now, where that is also how Claude last saw it. */
const AS_NOW = 'as it is now';

/** Everything kept about a trip, as it stands. JSON is read, and what is left out isn't there. */
export function collect(db: Db, run: number): Rows {
  const lost = uncovered(db); if (lost.length) throw new Error(`Nobody has said whether this belongs in a trip's file: ${lost.join(', ')}. See src/state.ts.`);
  const rows: Rows = {};
  const read = (t: string, args: Row) => {
    const cols = TABLES[t] as Record<string, Column>;
    rows[t] = (db.prepare(`SELECT * FROM ${t} WHERE ${WHERE[t]} ORDER BY rowid`).all(args) as Row[]).map((r) => clean(cols, r, t));
  };
  for (const t of Object.keys(WHERE)) if (!OF_PHOTOS.includes(t)) read(t, { run });
  for (const r of rows.run) for (const s of NOT_STAGES) delete r.stages[s];
  if (rows.review[0]) { const now = standingNow(db, run), seen = rows.review[0].seen; for (const k of Object.keys(seen)) if (seen[k] === now[k]) seen[k] = AS_NOW; }
  const size = db.prepare("SELECT key, value FROM meta WHERE key = 'album-size'").all() as Row[]; rows.meta = size;
  rows.event = steps(db, run);
  // The photos of the trip, any others its themes, albums or chat still point to, and those you took out of its folder: their marks still count.
  const shots = new Set<number>(), folder = (db.prepare('SELECT folder FROM run WHERE id = ?').get(run) as { folder: string }).folder;
  change(rows, (kind, v) => { if (kind === 'shot') shots.add(Number(v)); return v; });
  for (const r of db.prepare("SELECT s.shot_id id, f.path FROM photo_file f JOIN shot_photo s ON s.photo_id = f.photo_id WHERE s.shot_id NOT IN (SELECT shot_id FROM run_shot)").all() as { id: number; path: string }[]) if (r.path.startsWith(`${folder}/`)) shots.add(r.id);
  for (const t of OF_PHOTOS) read(t, { shots: JSON.stringify([...shots]) });
  return tidy(rows);
}
function clean(cols: Record<string, Column>, r: Row, t: string): Row {
  const out: Row = {};
  for (const [k, c] of Object.entries(cols)) if (!isLeft(c)) out[k] = typeof c === 'object' && 'in' in c ? parse(r[k]) : r[k];
  if (t === 'photo') out.gps = r.lat !== null;
  if (t === 'photo_file') out.file = basename(r.path);
  return out;
}
const parse = (s: string | null) => (s === null ? null : s === '' ? '' : JSON.parse(s));

/** The steps you could still undo in this trip, each with its own albums as they stood before. */
function steps(db: Db, run: number): Row[] {
  const themes = new Set((db.prepare('SELECT id FROM proposal WHERE run_id = ?').all(run) as { id: number }[]).map((r) => r.id)), all = new Set((db.prepare('SELECT id FROM proposal').all() as { id: number }[]).map((r) => r.id)), shots = new Set((db.prepare('SELECT id FROM shot').all() as { id: number }[]).map((r) => r.id)), out: Row[] = [];
  for (const e of db.prepare('SELECT * FROM event WHERE undone = 0 ORDER BY id DESC').all() as Row[]) {
    const r = clean(TABLES.event as Record<string, Column>, e, 'event'), b = r.before as Record<string, Row[]>;
    // One that would put back a theme that is gone can't be undone any more, and neither can any before it.
    if ((b.album ?? []).some((a) => !all.has(a.proposal_id)) || ['album_shot', 'album_cut', 'album_crop'].some((t) => (b[t] ?? []).some((x) => !shots.has(x.shot_id)))) break;
    const mine = new Set((b.album ?? []).filter((a) => themes.has(a.proposal_id)).map((a) => a.id));
    if (!(r.detail.proposal !== undefined ? themes.has(r.detail.proposal) : mine.has(r.detail.album))) continue;
    for (const t of Object.keys(b)) b[t] = b[t].filter((x) => mine.has(t === 'album' ? x.id : x.album_id));
    out.unshift(r);
  }
  return out;
}

const by = (...keys: string[]) => (a: Row, b: Row) => { for (const k of keys) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1; return 0; };
/** Puts what has no order of its own in one, so that two sets of rows can be held against each other. */
function tidy(rows: Rows): Rows {
  for (const e of rows.event ?? []) for (const [t, list] of Object.entries(e.before as Record<string, Row[]>)) list.sort(t === 'album' ? by('id') : by('album_id', 'shot_id'));
  return rows;
}
const flat = (v: any): any => (Array.isArray(v) ? v.map(flat) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, flat(v[k])])) : v);
/** Every row that isn't the same in both, in words. The order counts for the films you shortlisted. */
export function differences(a: Rows, b: Rows): string[] {
  return kept.flatMap(([t]) => {
    const [x, y] = [a, b].map((r) => (r[t] ?? []).map((row) => JSON.stringify(flat(row))));
    const missing = x.filter((r) => !y.includes(r)), extra = y.filter((r) => !x.includes(r));
    if (missing.length || extra.length) return [`${t}: ${missing.length} not the same, such as ${(missing[0] ?? extra[0]).slice(0, 200)}`];
    if (x.length !== y.length) return [`${t}: ${x.length} rows and ${y.length}`];
    const order = (r: Rows) => JSON.stringify([...(r.film_kept ?? [])].sort(by('proposal_id')).map((k) => k.look_id));
    return t === 'film_kept' && order(a) !== order(b) ? ['film_kept: in another order'] : [];
  });
}

export interface Film { id: string; name: string; group: string }
export interface TripFile {
  about: string[]; format: number; saved: string; check: string;
  trip: Row; photos: Record<string, Row>; places: Row[]; themes: Row[]; directions: Row[]; chat: Row[]; lastLook: Row | null; undo: Row[]; films: Record<string, Film>; files: Record<string, Row>;
}
export const FORMAT = 1;

/** A name for every one of these. Where two have the same, the second gets something added. */
function names<R>(rows: R[], id: (r: R) => any, name: (r: R) => string, more: (r: R) => string): Map<any, string> {
  const out = new Map<any, string>(), used = new Set<string>(), count = new Map<string, number>(), low = (s: string) => s.toLowerCase();
  for (const r of rows) count.set(low(name(r)), (count.get(low(name(r))) ?? 0) + 1);
  for (const r of rows) { let s = name(r); if (count.get(low(s))! > 1) s = `${s} (${more(r)})`; for (let n = 2, was = s; used.has(low(s)); n++) s = `${was} #${n}`; used.add(low(s)); out.set(id(r), s); }
  return out;
}
const clock = (t: number | null) => (t === null ? 'no time' : new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' '));
const time = (t: number | null) => { if (t === null) return null; const s = new Date(t * 1000).toISOString().replace('Z', ''); return untime(s) === t ? s : t; };
const untime = (s: string | number | null) => (typeof s === 'string' ? Date.parse(`${s}Z`) / 1000 : s);
const pick = (r: Row, ...without: string[]) => Object.fromEntries(Object.entries(r).filter(([k]) => !without.includes(k)));
const group = (rows: Row[], key: string) => { const m = new Map<any, Row[]>(); for (const r of rows) m.set(r[key], [...(m.get(r[key]) ?? []), r]); return m; };
const flags = (r: Row, ...keys: string[]) => ({ ...r, ...Object.fromEntries(keys.filter((k) => k in r).map((k) => [k, !!r[k]])) }), bits = (r: Row, ...keys: string[]) => ({ ...r, ...Object.fromEntries(keys.filter((k) => k in r).map((k) => [k, Number(r[k])])) });

/** A trip's rows in words, laid out to be read: photos first, then places, themes with their albums, and the rest. */
export function inWords(raw: Rows, looks: { id: string; name: string; grp: string }[]): Omit<TripFile, 'about' | 'format' | 'saved' | 'check'> {
  const photo = names([...raw.photo].sort(by('taken', 'name', 'id')), (p) => p.id, (p) => p.name, (p) => clock(p.taken)), shot = new Map(raw.shot.map((s) => [s.id, photo.get(s.lead_id)!]));
  const film = names(looks, (l) => l.id, (l) => l.name, (l) => l.grp), found = new Map(looks.map((l) => [l.id, l])), films: Record<string, Film> = {};
  const rows = change(raw, (kind, v) => {
    if (kind === 'photo') return photo.get(v) ?? `gone:${v}`;
    if (kind === 'shot') return shot.get(v) ?? `gone:${v}`;
    if (kind !== 'look') return v;
    const name = film.get(v) ?? v, l = found.get(v); films[name] = { id: v, name: l?.name ?? '', group: l?.grp ?? '' }; return name;
  });
  const number = new Map(raw.shot.map((s) => [shot.get(s.id)!, s.id])), id = new Map([...photo].map(([k, v]) => [v, k]));
  const [run] = rows.run, position = new Map(rows.run_shot.map((r) => [r.shot_id, r.position])), frames = group(rows.shot_photo, 'shot_id'), taste = new Map(rows.taste.map((r) => [r.shot_id, r])), light = new Map(rows.film_base.map((r) => [r.photo_id, r.base])), own = group(rows.photo_file, 'photo_id');
  const of = (t: string, key = 'proposal_id') => { const g = group(rows[t], key); return (id: number) => g.get(id) ?? []; };
  const to = (list: Row[], value: string, key = 'shot_id') => Object.fromEntries([...list].sort(by(value)).map((r) => [r[key], r[value]]));
  const [examples, fits, gathered, verdict, tried, kept, aside, early, tip, post, album] = ['proposal_shot', 'fit', 'gathered', 'verdict', 'film_photo', 'film_kept', 'film_aside', 'film_early', 'film_tip', 'post', 'album'].map((t) => of(t)), [inside, cut, crops] = ['album_shot', 'album_cut', 'album_crop'].map((t) => of(t, 'album_id'));
  const some = (name: string, v: unknown) => (v === undefined || (typeof v === 'object' && v !== null && !Object.keys(v).length) ? {} : { [name]: v });
  return {
    trip: { number: run.id, ...pick(run, 'id'), ...(rows.film_ready[0] && { readyForFilms: !!rows.film_ready[0].on }), ...(rows.meta[0] && { usualSize: rows.meta[0].value }) },
    photos: Object.fromEntries([...rows.shot].sort((a, b) => (position.get(a.id) ?? Infinity) - (position.get(b.id) ?? Infinity) || a.id - b.id || 0).map((s) => { const t = taste.get(s.id), f = frames.get(s.id) ?? [], at = position.get(s.id);
      return [s.id, { number: number.get(s.id), ...(at === undefined ? { notInTrip: true } : { place: at }), ...(t && { mark: t.mark, chanceOfYes: t.predicted, because: t.reason }), scene: s.scene, chosenBy: s.lead_by, ...(f.length > 1 && { frames: f.map((x) => x.photo_id) }), note: s.note }]; })),
    places: rows.outing.map((o) => flags(pick(o, 'run_id'), 'sure', 'confirmed')),
    themes: rows.proposal.map((p) => {
      const [a] = album(p.id), all = examples(p.id);
      return { number: p.id, ...flags(pick(p, 'id', 'run_id'), 'passed'), ...some('verdict', verdict(p.id).map((v) => pick(v, 'proposal_id'))[0]), ...some('examples', to(all.filter((x) => x.role === 'member'), 'position')), ...some('spares', to(all.filter((x) => x.role === 'spare'), 'position')),
        ...some('photosFound', gathered(p.id)[0]?.at), ...some('fits', to(fits(p.id), 'score')),
        ...(a && { album: { number: a.id, ...flags(pick(a, 'id', 'proposal_id'), 'final', 'narrowed'), photos: to(inside(a.id), 'position'), ...some('cut', to(cut(a.id), 'position')), ...some('crops', to(crops(a.id), 'at')) } }),
        ...some('filmsTriedOn', to(tried(p.id), 'position')), ...some('shortlist', kept(p.id).map((r) => r.look_id)), ...some('filmsSetAside', to(aside(p.id), 'at', 'look_id')), ...some('madeEarly', early(p.id).map((r) => pick(r, 'proposal_id'))[0]), ...some('claudesFilms', tip(p.id).map((r) => pick(r, 'proposal_id'))[0]), ...some('post', post(p.id).map((r) => pick(r, 'proposal_id'))[0]) };
    }),
    directions: rows.direction.map((d) => ({ number: d.id, ...pick(d, 'id', 'run_id') })), chat: rows.chat.map((c) => ({ number: c.id, ...flags(pick(c, 'id', 'run_id'), 'gone') })),
    lastLook: rows.review[0] ? flags(pick(rows.review[0], 'run_id'), 'done') : null, undo: shorter(rows.event), films: Object.fromEntries(Object.entries(films).sort()),
    files: Object.fromEntries([...rows.photo].sort(by('taken', 'name', 'id')).map((p) => [p.id, { ...pick(p, 'id', ...(p.name === p.id ? ['name'] : [])), id: id.get(p.id), taken: time(p.taken), ...(light.has(p.id) && { brightness: light.get(p.id) }), files: (own.get(p.id) ?? []).map((f) => pick(f, 'photo_id')) }])),
  };
}

/** Undo steps, each with only what had changed in the albums since the step before it. */
function shorter(events: Row[]): Row[] {
  let was: Record<string, Row> = {};
  return events.map((e) => {
    const b = e.before as Record<string, Row[]>, now: Record<string, Row> = {}, before: Record<string, Row | null> = {};
    for (const a of b.album ?? []) now[a.id] = { album: pick(a, 'id'), photos: {}, cut: {}, crops: {} };
    for (const [t, name, value] of PARTS) for (const r of b[t] ?? []) now[r.album_id][name][r.shot_id] = r[value];
    for (const id of new Set([...Object.keys(was), ...Object.keys(now)])) {
      if (!now[id]) { before[id] = null; continue; }
      const diff = Object.fromEntries(Object.entries(now[id]).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(was[id]?.[k])));
      if (Object.keys(diff).length) before[id] = diff;
    }
    was = now; const lacks = ['album', ...PARTS.map((p) => p[0])].filter((t) => !(t in b));
    return { number: e.id, at: e.at, action: e.action, detail: e.detail, ...(lacks.length && { lacks }), before };
  });
}
const PARTS = [['album_shot', 'photos', 'position'], ['album_cut', 'cut', 'position'], ['album_crop', 'crops', 'at']] as const;
function longer(steps: Row[]): Row[] {
  let now: Record<string, Row> = {};
  return steps.map(({ number, lacks = [], before, ...e }) => {
    now = { ...now }; for (const [id, diff] of Object.entries(before as Record<string, Row | null>)) if (diff) now[id] = { ...now[id], ...diff }; else delete now[id];
    const all = Object.entries(now).map(([id, x]) => [Number(id), x] as const);
    const b: Record<string, Row[]> = { album: all.map(([id, x]) => ({ id, ...x.album })), ...Object.fromEntries(PARTS.map(([t, name, value]) => [t, all.flatMap(([id, x]) => Object.entries(x[name]).map(([shot, v]) => ({ shot_id: shot, album_id: id, [value]: v })))])) };
    for (const t of lacks) delete b[t];
    return { id: number, ...e, before: b };
  });
}

/** The other way round: rows again, still with names in place of numbers. */
export function fromWords(d: TripFile): Rows {
  const run_id = d.trip.number, rows: Rows = Object.fromEntries(kept.map(([t]) => [t, []])), of = (map: Record<string, any> | undefined, value: string, key = 'shot_id') => Object.entries(map ?? {}).map(([k, v]) => ({ [key]: k, [value]: v }));
  const { number, readyForFilms, usualSize, ...run } = d.trip; rows.run.push({ id: number, ...run });
  if (readyForFilms !== undefined) rows.film_ready.push({ run_id, on: Number(readyForFilms) });
  if (usualSize !== undefined) rows.meta.push({ key: 'album-size', value: usualSize });
  for (const [id, { taken, brightness, files, id: _, ...p }] of Object.entries(d.files)) {
    rows.photo.push({ name: id, ...p, id, taken: untime(taken) }); if (brightness !== undefined) rows.film_base.push({ photo_id: id, base: brightness });
    for (const f of files) rows.photo_file.push({ ...f, photo_id: id });
  }
  for (const [id, s] of Object.entries(d.photos)) {
    rows.shot.push({ id, lead_id: id, lead_by: s.chosenBy, note: s.note, scene: s.scene });
    for (const f of s.frames ?? [id]) rows.shot_photo.push({ photo_id: f, shot_id: id });
    if (s.place !== undefined) rows.run_shot.push({ run_id, shot_id: id, position: s.place });
    if (s.mark !== undefined) rows.taste.push({ shot_id: id, mark: s.mark, predicted: s.chanceOfYes, reason: s.because });
  }
  rows.outing = d.places.map((o) => ({ run_id, ...bits(o, 'sure', 'confirmed') }));
  for (const t of d.themes) {
    const { number: proposal_id, verdict, examples, spares, photosFound, fits, album, filmsTriedOn, shortlist, filmsSetAside, madeEarly, claudesFilms, post, ...p } = t, add = (table: string, list: Row[]) => { for (const r of list) rows[table].push({ proposal_id, ...r }); };
    rows.proposal.push({ id: proposal_id, run_id, ...bits(p, 'passed') });
    for (const [table, one] of [['verdict', verdict], ['film_early', madeEarly], ['film_tip', claudesFilms], ['post', post]] as const) if (one) add(table, [one]);
    add('proposal_shot', [...of(examples, 'position').map((r) => ({ ...r, role: 'member' })), ...of(spares, 'position').map((r) => ({ ...r, role: 'spare' }))]);
    if (photosFound) add('gathered', [{ at: photosFound }]);
    add('fit', of(fits, 'score')); add('film_photo', of(filmsTriedOn, 'position')); add('film_kept', (shortlist ?? []).map((look_id: string) => ({ look_id }))); add('film_aside', of(filmsSetAside, 'at', 'look_id'));
    if (!album) continue;
    const { number: album_id, photos, cut, crops, ...a } = album; rows.album.push({ id: album_id, proposal_id, ...bits(a, 'final', 'narrowed') });
    for (const [table, map, value] of [['album_shot', photos, 'position'], ['album_cut', cut, 'position'], ['album_crop', crops, 'at']] as const) for (const r of of(map, value)) rows[table].push({ album_id, ...r });
  }
  rows.direction = d.directions.map(({ number, ...r }) => ({ id: number, run_id, ...r })); rows.chat = d.chat.map(({ number, ...r }) => ({ id: number, run_id, ...bits(r, 'gone') }));
  if (d.lastLook) rows.review.push({ run_id, ...bits(d.lastLook, 'done') });
  rows.event = longer(d.undo);
  return rows;
}

/** The numbers everything gets here, by the number it had. */
export type Numbers = Record<'run' | 'theme' | 'album' | 'direction' | 'chat' | 'event' | 'shot', Map<number, number>>;
const TABLE = { run: 'run', theme: 'proposal', album: 'album', direction: 'direction', chat: 'chat', event: 'event', shot: 'shot' } as const;
/** The same numbers as before where nothing here has them, so pages, copied albums and Claude's saved answers still fit. Otherwise new ones, in the same order. */
export function numbers(db: Db, d: TripFile): Numbers {
  const had = { run: [d.trip.number], theme: d.themes.map((t) => t.number), album: d.themes.flatMap((t) => (t.album ? [t.album.number] : [])), direction: d.directions.map((x) => x.number), chat: d.chat.map((x) => x.number), event: d.undo.map((x) => x.number), shot: Object.values(d.photos).map((s) => s.number) };
  // An album you put back since is only in the steps to undo.
  for (const s of d.undo) for (const id of Object.keys(s.before)) if (!had.album.includes(Number(id))) had.album.push(Number(id));
  return Object.fromEntries(Object.entries(TABLE).map(([kind, table]) => {
    const list = [...new Set<number>(had[kind as keyof typeof had])].sort((a, b) => a - b), taken = db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`), top = (db.prepare(`SELECT COALESCE(MAX(id), 0) n FROM ${table}`).get() as { n: number }).n, used = Number((db.prepare('SELECT value FROM meta WHERE key = ?').get(`used-${table}`) as { value: string } | undefined)?.value ?? 0);
    const same = !list.some((n) => taken.get(n)); return [kind, new Map(list.map((n, i) => [n, same ? n : Math.max(top, used) + 1 + i]))];
  })) as Numbers;
}

/** Rows with the numbers they get here. missing is the photos that aren't there: what is about those alone is left out. */
export function forHere(db: Db, d: TripFile, no: Numbers, missing: Set<string> = new Set()): Rows {
  const named = fromWords(d), looks = db.prepare('SELECT id, name, grp FROM look').all() as { id: string; name: string; grp: string }[];
  if (missing.size) without(named, missing);
  const there = new Set(named.shot.map((s) => s.id)), other = (n: number, taken: boolean) => (taken ? -Math.abs(n) : n), shots = new Set((db.prepare('SELECT id FROM shot').all() as { id: number }[]).map((r) => r.id)), themes = new Set((db.prepare('SELECT id FROM proposal').all() as { id: number }[]).map((r) => r.id));
  const film = (name: string) => { const f = d.films[name]; return !f ? name : (looks.find((l) => l.id === f.id) ?? looks.find((l) => f.name && l.name === f.name && l.grp === f.group))?.id ?? f.id; };
  return tidy(change(named, (kind, v) => {
    const s = String(v);
    if (kind === 'photo') return missing.has(s) ? GONE : d.files[s]?.id ?? s.replace(/^gone:/, '');
    if (kind === 'look') return film(s);
    // One that was gone already, such as a theme an old chat was about, must not come to mean another one.
    if (kind === 'shot') return there.has(s) ? no.shot.get(d.photos[s].number) : d.photos[s] ? GONE : other(Number(s.replace(/^gone:/, '')), shots.has(Number(s.replace(/^gone:/, ''))) || [...no.shot.values()].includes(Number(s.replace(/^gone:/, ''))));
    return no[kind].get(v) ?? (kind === 'theme' && v ? other(v, themes.has(v) || [...no.theme.values()].includes(v)) : v);
  }));
}

/** Takes photos that aren't there out of the rows: another frame stands in where there is one, and a place starts at its next photo. */
function without(rows: Rows, missing: Set<string>): void {
  const facts = new Map(rows.photo.map((p) => [p.id, p.facts])), order = [...rows.run_shot].sort(by('position')).map((r) => r.shot_id);
  rows.photo = rows.photo.filter((p) => !missing.has(p.id)); rows.event = [];
  const lost = new Set<string>();
  for (const s of rows.shot) {
    if (!missing.has(s.lead_id)) continue;
    const rest = rows.shot_photo.filter((f) => f.shot_id === s.id && !missing.has(f.photo_id)).map((f) => f.photo_id as string);
    if (rest.length) { s.lead_id = rest.sort((a, b) => facts.get(b).sharp - facts.get(a).sharp)[0]; s.lead_by = 'measured'; } else lost.add(s.id);
  }
  rows.shot = rows.shot.filter((s) => !lost.has(s.id));
  const starts = new Set(rows.outing.map((o) => o.start_shot)), now = new Map<string, string | null>();
  for (const o of rows.outing) { let i = order.indexOf(o.start_shot); while (lost.has(order[i]) && i + 1 < order.length && !starts.has(order[i + 1])) i++; now.set(o.start_shot, lost.has(order[i]) ? null : order[i]); }
  rows.outing = rows.outing.filter((o) => now.get(o.start_shot)).map((o) => ({ ...o, start_shot: now.get(o.start_shot), same_as: now.get(o.same_as) ?? null, maybe_same_as: now.get(o.maybe_same_as) ?? null }));
  for (const a of rows.album) if (rows.album_shot.some((x) => x.album_id === a.id) && !rows.album_shot.some((x) => x.album_id === a.id && !lost.has(x.shot_id))) Object.assign(a, { narrowed: 0, final: 0 });
}

/** Puts the rows in. path says where each file is, and gps where each photo was taken. */
export function insert(db: Db, rows: Rows, folder: string, path: (fingerprint: string, file: string) => string, gps: (photo: string) => { lat: number; lon: number } | undefined): void {
  const run = rows.run[0].id, put = (t: string, r: Row) => {
    const cols = TABLES[t] as Record<string, Column>, row: Row = {};
    for (const [k, v] of Object.entries(r)) { const c = cols[k]; if (c !== undefined && !isLeft(c)) row[k] = typeof c === 'object' && 'in' in c && v !== null && v !== '' ? JSON.stringify(v) : v; }
    if (t === 'run') row.folder = folder; if (t === 'photo_file') row.path = path(r.fingerprint, r.file); if (t === 'photo' && r.gps) Object.assign(row, gps(r.id));
    const k = Object.keys(row); db.prepare(`INSERT ${t === 'photo' || t === 'photo_file' || t === 'meta' ? 'OR IGNORE ' : ''}INTO ${t} (${k.map((x) => `"${x}"`).join()}) VALUES (${k.map(() => '?').join()})`).run(...Object.values(row));
  };
  for (const t of ['run', 'photo', 'photo_file', 'shot', 'shot_photo', 'run_shot', 'outing', 'taste', 'film_base', 'proposal', 'proposal_shot', 'direction', 'album', 'album_shot', 'album_cut', 'album_crop', 'gathered', 'fit', 'verdict', 'event', 'film_ready', 'film_photo', 'film_kept', 'film_aside', 'film_early', 'film_tip', 'post', 'chat', 'meta']) for (const r of rows[t]) put(t, r);
  for (const r of rows.review) { const now = standingNow(db, run); put('review', { ...r, seen: Object.fromEntries(Object.entries(r.seen as Record<string, string>).map(([k, v]) => [k, v === AS_NOW ? now[k] ?? '' : v])) }); }
}
