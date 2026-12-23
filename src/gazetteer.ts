import Database from 'better-sqlite3';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { createInflateRaw } from 'node:zlib';
import { config, paths } from './config.ts';
import type { Db } from './db.ts';
import type { Log } from './log.ts';
import { km } from './outings.ts';
import { readOutings } from './places.ts';

/**
 * Names of real places, kept on this Mac, to offer while you name an outing. They come from GeoNames (CC BY 4.0).
 * Only whole country files are asked for, so nobody learns where in a country your photos were taken.
 */
export interface Offer { name: string; kind: string; away: string }
interface Row { id: number; name: string; key: string; lat: number; lon: number; kind: string; fame: number; pop: number }
type Point = [number, number];

/** GeoNames has hundreds of kinds. These are the ones people name photos after, what the page calls them, and how much each counts against distance. */
const KINDS: Record<string, [string, number]> = {
  PPL: ['area', 2.2], PPLX: ['area', 2.6], PPLA: ['town', 1.5], PPLA2: ['town', 1.5], PPLA3: ['town', 1.5], PPLA4: ['town', 1.5], PPLC: ['town', 1.5], PPLL: ['area', .8], PPLF: ['area', .8],
  RSTN: ['station', .6], MTRO: ['station', .6], TMPL: ['temple', .9], SHRN: ['shrine', .9], CH: ['church', .8], CTRR: ['religious centre', .8], MSTY: ['monastery', 1.4], MSQE: ['mosque', 1.2], CSTL: ['castle', 2.6], PAL: ['palace', 2.6], MUS: ['museum', 1.2], MNMT: ['monument', 1.6], TOWR: ['tower', 1.6], MKT: ['market', 1.8], ZOO: ['zoo', 1.8],
  GDN: ['garden', 1.8], RUIN: ['ruins', 1.6], ANS: ['ancient site', 1.6], HSTS: ['historic site', 1.6], ARCH: ['arch', 1.6], LTHSE: ['lighthouse', 1.4], OPRA: ['opera house', 1.6], THTR: ['theatre', .9], STDM: ['stadium', 1], AMUS: ['amusement park', 1.6], BDG: ['bridge', .8], PIER: ['pier', 1.4], SQR: ['square', 2.2], MALL: ['shopping centre', .7], WALL: ['wall', 1], FT: ['fort', 1.6], PYR: ['pyramid', 2.4], TMB: ['tomb', 1], GATE: ['gate', 1.2], AIRP: ['airport', .8],
  PRK: ['park', 2.2], AREA: ['area', 1.6], RGN: ['area', .8], ST: ['street', 1.4], PROM: ['promenade', 1.6], ISL: ['island', 1.8], MT: ['mountain', 1.2], PK: ['mountain', 1.2], VLC: ['volcano', 1.8], HLL: ['hill', 1], BCH: ['beach', 2], CAPE: ['cape', 1.2], VAL: ['valley', 1], CNYN: ['canyon', 1.6], GRGE: ['gorge', 1.6], CLF: ['cliffs', 1.4], LK: ['lake', 1.6], FLLS: ['waterfall', 1.8], BAY: ['bay', 1],
};
const AREAS = ['area', 'town'];

/** Letters and digits only, with no accents or capitals, so "Sensō-ji", "Senso Ji" and "sensoji" are the same. */
export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** The name as people write it in English. A station lends its name to the streets around it, so it goes without the word station. */
function tidy(name: string, code: string, country: string): string {
  if (code === 'RSTN' || code === 'MTRO') name = name.replace(/[ -](Eki|Station|Railway Station|Metro Station)$/i, '');
  if (code.startsWith('PPL')) name = cityName(name, country);
  if (country !== 'JP') return name;
  return plain(name).replace(/[ -]Jinja$/i, ' Shrine').replace(/[ -]K[oō]en$/i, ' Park').replace(/[ -](Ji|In|Dera)$/i, (_, w) => `-${w.toLowerCase()}`).replace(/ (castle|shrine|temple|park|palace)$/, (w) => w.replace(/[a-z]/, (c) => c.toUpperCase())).replace(/([a-z]ji|[a-z]dera) (Temple|Shrine)$/, '$1');
}

const cityName = (name: string, country: string) => (country === 'JP' ? plain(name).replace(/-(shi|ku)$| City$/, '') : name);

/** How many letters have to change for q to be the start of key, up to max. A swap of two neighbours counts as one. */
export function typos(q: string, key: string, max: number): number {
  const n = q.length, m = Math.min(key.length, n + max);
  let before: number[] = [], last = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const row = [i];
    for (let j = 1; j <= m; j++) {
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + +(q[i - 1] !== key[j - 1]));
      if (i > 1 && j > 1 && q[i - 1] === key[j - 2] && q[i - 2] === key[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    if (Math.min(...row) > max) return max + 1;
    before = last; last = row;
  }
  return Math.min(...last);
}

const box = ([lat, lon]: Point, r: number) => { const a = r / 111, b = a / Math.max(.05, Math.cos((lat * Math.PI) / 180)); return [lat - a, lat + a, lon - b, lon + b]; };
const away = (d: number) => (d < .15 ? 'here' : d < 1 ? `${Math.round(d * 10) * 100} m away` : d < 10 ? `${d.toFixed(1)} km away` : `${Math.round(d)} km away`);

/** Reads the one text file inside a zip, line by line, so a whole country never has to be in memory at once. */
async function* linesIn(zip: Buffer, name: string): AsyncGenerator<string> {
  const end = zip.lastIndexOf('PK\x05\x06', undefined, 'latin1');
  if (end < 0) throw new Error(`${name} did not arrive whole.`);
  for (let at = zip.readUInt32LE(end + 16), left = zip.readUInt16LE(end + 10); left--;) {
    const size = zip.readUInt32LE(at + 20), n = zip.readUInt16LE(at + 28), skip = zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32), start = zip.readUInt32LE(at + 42);
    if (zip.toString('utf8', at + 46, at + 46 + n) === name) {
      const from = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28), raw = zip.subarray(from, from + size), out = createInflateRaw();
      const text = zip.readUInt16LE(at + 10) ? Readable.from([raw]).on('error', (e) => out.destroy(e)).pipe(out) : Readable.from([raw]);
      yield* createInterface({ input: text, crlfDelay: Infinity }); return;
    }
    at += 46 + n + skip;
  }
  throw new Error(`${name} is not in the file that arrived.`);
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS got (what TEXT PRIMARY KEY, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS city (id INTEGER PRIMARY KEY, name TEXT, key TEXT, country TEXT, lat REAL, lon REAL, pop INTEGER);
CREATE INDEX IF NOT EXISTS city_at ON city (lat, lon); CREATE INDEX IF NOT EXISTS city_key ON city (key);
CREATE TABLE IF NOT EXISTS place (id INTEGER PRIMARY KEY, name TEXT, key TEXT, country TEXT, lat REAL, lon REAL, kind TEXT, fame INTEGER, pop INTEGER);
CREATE INDEX IF NOT EXISTS place_at ON place (lat, lon);
CREATE TABLE IF NOT EXISTS called (id INTEGER PRIMARY KEY, place INTEGER, key TEXT);
CREATE INDEX IF NOT EXISTS called_key ON called (key);
CREATE VIRTUAL TABLE IF NOT EXISTS called_like USING fts5 (key, content = 'called', content_rowid = 'id', tokenize = 'trigram');`;

export interface ListState { state: 'none' | 'getting' | 'ready' | 'failed'; problem: string }

export class Gazetteer {
  private db: Database.Database | null = null;
  private working: Promise<void> | null = null;
  private problem = '';
  constructor(private log: Log, private from = config.gazetteer.from, private waitMs = 2000) {}

  private open(): Database.Database | null {
    if (!this.db && existsSync(paths.placeList())) this.db = new Database(paths.placeList(), { readonly: true });
    return this.db;
  }
  private has(what: string): boolean { return !!this.open()?.prepare('SELECT 1 FROM got WHERE what = ?').get(what); }
  close(): void { this.db?.close(); this.db = null; this.kept.clear(); }

  state(db: Db, run: number): ListState {
    if (this.working) return { state: 'getting', problem: '' };
    if (this.problem) return { state: 'failed', problem: this.problem };
    return { state: this.has('cities') && this.countries(db, run).every((c) => this.has(c)) ? 'ready' : 'none', problem: '' };
  }

  /** Gets what this trip still lacks. A second ask while it is busy waits for the first. */
  get(db: Db, run: number): Promise<void> {
    return this.working ??= (async () => {
      this.problem = '';
      try {
        if (!this.has('cities')) await this.add('cities', 'cities500');
        for (const c of this.countries(db, run)) if (!this.has(c)) await this.add(c, c);
      } catch (e) { this.problem = (e as Error).message; this.log.event('place-list-failed', { error: this.problem }); }
    })().finally(() => { this.working = null; });
  }

  private async fetch(file: string): Promise<Buffer> {
    for (let tries = 1; ; tries++) {
      let why: string, again = true;
      try {
        const r = await fetch(`${this.from}/${file}.zip`, { signal: AbortSignal.timeout(300_000) });
        if (r.ok) return Buffer.from(await r.arrayBuffer());
        why = `GeoNames answered ${r.status}`; again = r.status >= 500 || r.status === 429;
      } catch (e) { why = (e as Error).cause ? String(((e as Error).cause as Error).message || (e as Error).message) : (e as Error).message; }
      if (!again || tries === 3) throw new Error(why);
      this.log.event('place-list-retry', { file, why }); await new Promise((ok) => setTimeout(ok, this.waitMs * tries));
    }
  }

  /** Adds one file to a copy of the list and then swaps it in, so stopping halfway leaves the old list as it was. */
  private async add(what: string, file: string): Promise<void> {
    const began = Date.now(), at = paths.placeList(), next = `${at}.new`;
    this.log.event('place-list-start', { what });
    const zip = await this.fetch(file);
    mkdirSync(dirname(at), { recursive: true });
    for (const x of [next, `${next}-journal`]) rmSync(x, { force: true });
    if (existsSync(at)) await this.open()!.backup(next);
    const db = new Database(next); let rows = 0;
    try {
      db.pragma('journal_mode = MEMORY'); db.pragma('synchronous = OFF'); db.exec(SCHEMA);
      const city = db.prepare('INSERT OR IGNORE INTO city VALUES (?,?,?,?,?,?,?)'), place = db.prepare('INSERT OR IGNORE INTO place VALUES (?,?,?,?,?,?,?,?,?)'), called = db.prepare('INSERT INTO called (place, key) VALUES (?,?)'), like = db.prepare('INSERT INTO called_like (rowid, key) VALUES (?,?)');
      const put = db.transaction((some: string[][]) => {
        for (const [id, local, latin, others, lat, lon, , code, country, , , , , , pop] of some) {
          const name = /\p{Script=Latin}/u.test(local) || !latin ? local : latin; // some rows only have a name in their own script
          if (what === 'cities') { if (/^PPL(A\d?|C|)$/.test(code)) { city.run(+id, cityName(name, country), fold(cityName(name, country)), country, +lat, +lon, +pop); rows++; } continue; }
          if (!KINDS[code]) continue;
          const nice = tidy(name, code, country), alts = others ? others.split(',') : [], keys = new Set([nice, name, local, ...alts].map(fold).filter((k) => k.length > 2 || (k.length > 1 && /[^\x00-\x7f]/.test(k))));
          place.run(+id, nice, fold(nice), country, +lat, +lon, code, alts.length, +pop); rows++;
          for (const k of keys) like.run(called.run(+id, k).lastInsertRowid, k);
        }
      });
      let some: string[][] = [];
      for await (const l of linesIn(zip, `${file}.txt`)) { some.push(l.split('\t')); if (some.length === 2000) { put(some); some = []; await new Promise(setImmediate); } }
      put(some);
      if (!rows) throw new Error(`There are no places in ${file}.txt.`);
      db.prepare('INSERT INTO got VALUES (?,?)').run(what, new Date().toISOString());
    } catch (e) { db.close(); rmSync(next, { force: true }); throw e; }
    db.close(); this.close(); renameSync(next, at);
    this.log.event('place-list-done', { what, places: rows, megabytes: Math.round(zip.length / 1e5) / 10, secs: (Date.now() - began) / 1000 });
  }

  /** The middle of each outing's GPS positions. The middle one of each number, so one stray position doesn't move it. */
  private centres(db: Db, run: number): Map<number, Point> {
    const at = new Map((db.prepare('SELECT x.shot_id id, p.lat, p.lon FROM run_shot x JOIN shot s ON s.id = x.shot_id JOIN photo p ON p.id = s.lead_id WHERE x.run_id = ? AND p.lat IS NOT NULL AND p.lon IS NOT NULL').all(run) as { id: number; lat: number; lon: number }[]).map((r) => [r.id, r]));
    const mid = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1];
    return new Map(readOutings(db, run).flatMap((o) => { const ps = o.shots.flatMap((s) => at.get(s) ?? []); return ps.length ? [[o.start, [mid(ps.map((p) => p.lat)), mid(ps.map((p) => p.lon))]] as const] : []; }));
  }

  /** The countries of the trip: from GPS, or from the cities in the names when no photo has it. */
  private countries(db: Db, run: number): string[] {
    const list = this.open(); if (!list) return [];
    const from = [...this.centres(db, run).values()].flatMap((c) => this.city(c, '', true)?.country ?? []);
    if (from.length) return [...new Set(from)].sort();
    const votes = new Map<string, number>();
    for (const o of readOutings(db, run)) { const c = list.prepare('SELECT country FROM city WHERE key = ? ORDER BY pop DESC').get(fold(o.name.split(',').at(-1)!)) as { country: string } | undefined; if (c) votes.set(c.country, (votes.get(c.country) ?? 0) + 1); }
    return [...votes].sort((a, b) => b[1] - a[1]).slice(0, 1).map(([c]) => c);
  }

  /** The city people would say a place is in: big ones reach further. Never the place itself. With `any`, however far it is. */
  private city(p: Point, not: string, any = false): { name: string; key: string; country: string; pop: number } | null {
    const near = this.open()!.prepare('SELECT name, key, country, lat, lon, pop FROM city WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?').all(...box(p, any ? 150 : 80)) as { name: string; key: string; country: string; lat: number; lon: number; pop: number }[];
    let best = null, most = -1;
    for (const c of near) { const d = km(p, [c.lat, c.lon]), pull = (c.pop + 1) / (d + 3) ** 2; if (!any && d > 5 + Math.sqrt(c.pop) / 40) continue; if (c.key !== not && pull > most) { most = pull; best = c; } }
    return best;
  }
  private full(r: { name: string; key: string; lat: number; lon: number }): string {
    const c = this.city([r.lat, r.lon], ''); if (!c || c.key === r.key && c.pop > 200_000) return r.name; const other = c.key === r.key ? this.city([r.lat, r.lon], r.key) : c; return other ? `${r.name}, ${other.name}` : r.name;
  }
  private worth = (r: Row) => KINDS[r.kind][1] + .5 * Math.log(1 + Math.max(0, r.fame - 4)) + .12 * Math.log(1 + r.pop);

  /** Good names for an outing, before anything is typed: the best known places around it, with at least one area. */
  private near(c: Point): Offer[] {
    const all = (this.open()!.prepare('SELECT * FROM place WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?').all(...box(c, config.gazetteer.nearKm)) as Row[])
      .map((r) => ({ r, d: km(c, [r.lat, r.lon]), kind: KINDS[r.kind][0] })).filter((x) => x.d <= config.gazetteer.nearKm && !(x.kind === 'town' && x.r.pop > 200_000)).map((x) => ({ ...x, score: this.worth(x.r) - 2.6 * x.d + (AREAS.includes(x.kind) || x.kind === 'station' || x.d > .4 ? 0 : 1.2) })).sort((a, b) => b.score - a.score);
    // A station only stands in for an area that has no name of its own here.
    // Little temples and churches are everywhere, so only the first two are offered.
    const seen = new Set<string>(); let little = 0; const some = all.filter((x) => {
      if (KINDS[x.r.kind][1] < 1 && x.kind !== 'station' && this.worth(x.r) < 1.2 && ++little > 2) return false;
      if (x.kind === 'station' && all.some((y) => y.kind !== 'station' && y.r.key === x.r.key)) return false; return !seen.has(x.r.key) && !!seen.add(x.r.key); });
    const n = config.gazetteer.offer, top = some.slice(0, n), area = some.find((x) => AREAS.includes(x.kind));
    if (area && !top.includes(area)) top.splice(n - 1, 1, area);
    return top.map((x) => ({ name: this.full(x.r), kind: x.kind, away: away(x.d) }));
  }

  /** Places that start with what was typed, or nearly do. Close to the outing first, then well-known ones. */
  find(db: Db, run: number, start: number, typed: string, mine = true): Offer[] {
    const list = this.open(), [first, ...rest] = typed.split(','), q = fold(first), then = fold(rest.join('')), out: (Offer & { score: number })[] = [];
    if (q.length < 2) return [];
    const max = q.length < 4 ? 0 : q.length < 7 ? 1 : q.length < 11 ? 2 : 3, centres = this.centres(db, run), c = centres.get(start), around = c ? [c] : [...centres.values()];
    const dist = (p: Point) => Math.min(...around.map((a) => km(a, p)));
    // Names you gave before come first: one place should have one name.
    if (mine) for (const { name } of db.prepare("SELECT DISTINCT name FROM outing WHERE name <> '' AND confirmed = 1 AND NOT (run_id = ? AND start_shot = ?)").all(run, start) as { name: string }[]) { const wrong = typos(q, fold(name), max); if (wrong <= max) out.push({ name, kind: 'you used this before', away: '', score: 6 - 4 * wrong }); }
    if (list) {
      const found = new Map<number, Row & { wrong: number; exact: boolean }>();
      const add = (rows: (Row & { said: string })[]) => { for (const r of rows) { const wrong = r.said.startsWith(q) ? 0 : typos(q, r.said, max), old = found.get(r.id); if (q.length < 4 && /^[\x00-\x7f]+$/.test(q) && !r.key.startsWith(q)) continue; if (wrong <= max && (!old || wrong < old.wrong || (wrong === old.wrong && r.said === q))) found.set(r.id, { ...r, wrong, exact: r.said === q }); } };
      const pick = 'SELECT p.*, k.key said FROM called k JOIN place p ON p.id = k.place', grams = max ? [...new Set(Array.from({ length: q.length - 2 }, (_, i) => `"${q.slice(i, i + 3)}"`))].join(' OR ') : '';
      const spots = around.slice(0, 40).map((a) => box(a, 40)), all = spots.length ? [Math.min(...spots.map((b) => b[0])), Math.max(...spots.map((b) => b[1])), Math.min(...spots.map((b) => b[2])), Math.max(...spots.map((b) => b[3]))] : null;
      for (const b of [all, null]) {
        const inside = b ? ' AND p.lat BETWEEN ? AND ? AND p.lon BETWEEN ? AND ?' : '', at = b ?? [];
        add(list.prepare(`${pick} WHERE k.key >= ? AND k.key < ?${inside} ORDER BY k.key = ? DESC, p.fame + p.pop / 1000 DESC LIMIT 400`).all(q, `${q}\uffff`, ...at, q) as any);
        if (grams) add(list.prepare(`SELECT p.*, k.key said FROM called_like f JOIN called k ON k.id = f.rowid JOIN place p ON p.id = k.place WHERE called_like MATCH ?${inside} ORDER BY f.rank LIMIT 300`).all(grams, ...at) as any);
      }
      const good = [...found.values()].map((r) => { const d = around.length ? dist([r.lat, r.lon]) : null; return { r, d, score: this.worth(r) - 4 * r.wrong + (r.exact ? 1.5 : 0) - 1.3 * Math.log(1 + (d ?? 0)) }; }).sort((a, b) => b.score - a.score);
      for (const { r, d, score } of good.slice(0, then ? 200 : 40)) {
        if (r.wrong && d !== null && d > 150) continue;
        const name = this.full(r);
        if (then && !fold(name.split(',').slice(1).join('')).startsWith(then.slice(0, 4))) continue;
        if (then || score > good[0].score - 6) out.push({ name, kind: KINDS[r.kind][0], away: d === null || !c ? '' : away(d), score });
      }
      if (!around.length || !out.length) for (const r of list.prepare('SELECT * FROM city WHERE key >= ? AND key < ? ORDER BY pop DESC LIMIT 5').all(q, `${q}\uffff`) as Row[]) out.push({ name: r.name, kind: 'town', away: '', score: 0 });
    }
    const seen = new Set<string>();
    return out.sort((a, b) => b.score - a.score).filter((x) => !seen.has(fold(x.name)) && !!seen.add(fold(x.name))).slice(0, 7).map(({ name, kind, away }) => ({ name, kind, away }));
  }

  /** For each outing: names to press, and the spelling you may have meant when the name is almost, but not quite, a place close by. */
  offers(db: Db, run: number): Map<number, { near: Offer[]; meant: string | null }> {
    const out = new Map<number, { near: Offer[]; meant: string | null }>(); if (!this.open()) return out;
    const at = this.centres(db, run);
    for (const o of readOutings(db, run)) {
      const c = at.get(o.start); if (!c) continue;
      const near = this.once(`near ${c}`, () => this.near(c)), meant = this.once(`meant ${c} ${o.name}`, () => this.meant(c, o.name));
      out.set(o.start, { near: o.confirmed ? [] : near.filter((x) => fold(x.name.split(',')[0]) !== fold(o.name.split(',')[0]) && x.name !== meant), meant });
    }
    return out;
  }
  /** The pages ask for these after every change, and they stay the same until the list does. */
  private kept = new Map<string, unknown>();
  private once<T>(key: string, work: () => T): T { if (!this.kept.has(key)) this.kept.set(key, work()); return this.kept.get(key) as T; }
  private meant(c: Point, name: string): string | null {
    const q = fold(name.split(',')[0]); if (q.length < 6) return null;
    const max = q.length < 9 ? 1 : 2, rows = this.open()!.prepare('SELECT p.*, k.key said FROM place p JOIN called k ON k.place = p.id WHERE p.lat BETWEEN ? AND ? AND p.lon BETWEEN ? AND ?').all(...box(c, config.gazetteer.meantKm)) as (Row & { said: string })[];
    if (rows.some((r) => r.said === q)) return null;
    const close = rows.map((r) => ({ r, wrong: Math.abs(r.said.length - q.length) > max ? 9 : Math.max(typos(q, r.said, max), typos(r.said, q, max)) })).filter((x) => x.wrong <= max && x.r.key.length >= 6).sort((a, b) => a.wrong - b.wrong || +(a.r.said !== a.r.key) - +(b.r.said !== b.r.key) || this.worth(b.r) - this.worth(a.r))[0];
    return close ? this.full(close.r) : null;
  }
}
