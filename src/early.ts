import { config } from './config.ts';
import { getRun, runShots, stagesDone, type Db } from './db.ts';
import type { Job, Jobs } from './jobs.ts';
import { findLooks, saveLooks } from './looks.ts';
import { pool } from './picker.ts';
import { contrasting, filmState, isSetUp, lacking, lacks, looksFound, lookNamed, setFilmPhotos, standIns, untried, untriedFrames, wholeLooks } from './previews.ts';
import type { FilmQueue, Kind } from './queue.ts';
import type { Preparer } from './ready.ts';
import { filmWants } from './review.ts';

/** ideas is for photos the last look wants to bring into an album, in that album's film, and for more like those that you are looking at. waits says that Claude can't go on without them. */
interface Want { album: number; waits?: boolean; kind: Kind | 'ideas'; looks: string[]; title: string; trip: number; shots: number[]; frames?: string[]; chosen: number[]; missing: boolean; own: boolean; due: number }
const settled = (w: Want) => Date.now() >= w.due;
const same = <T>(a: T[] = [], b: T[] = []) => a.length === b.length && a.every((x) => b.includes(x));
/** Which of an album's two kinds of previews are left until you ask, as film_early.off holds it. */
const BIT = { three: 1, whole: 2 } as const;
/** What a run says when Lightroom was quit in the middle of it. */
const quit = (job: Job) => job.state !== 'done' && job.error.endsWith(' was closed.');

/**
 * Makes film previews for every theme you picked before you ask, as background work: whatever is in the film queue goes first,
 * and what is made already is kept. It also puts your shortlist in that queue for every photo of the album (`shortlists`), because shortlisting is asking for it, once the album is narrowed down. What is left to do is worked out from the albums each time and never stored, so dropping a
 * theme drops its previews too. The last look's photos go first here: Claude waits for those, or you are reading about them. A new album is empty, so photos that fit its theme stand in until you have chosen your own.
 */
export class Early {
  /** Why nothing starts: Lightroom was quit or can't be opened. It waits for you, or for Lightroom to work again, also after the tool restarts. */
  get problem(): string { return (this.db.prepare("SELECT value FROM meta WHERE key = 'early-problem'").get() as { value: string } | undefined)?.value ?? ''; }
  set problem(why: string) { if (why !== this.problem) this.db.prepare("INSERT INTO meta (key, value) VALUES ('early-problem', ?) ON CONFLICT DO UPDATE SET value = excluded.value").run(why); }
  /** Photos you were shown as more like an idea's, by album. Until the tool restarts. */
  readonly shown = new Map<number, number[]>(); private watching = 0;
  private wants: Want[] = []; private changed = new Map<number, number>(); private kept = new Map<number, number>(); private timer?: NodeJS.Timeout; private given = new Set<string>(); private halted: (() => void)[] = []; private scan?: Promise<void>;
  constructor(private db: Db, private lightroom: Jobs, private queue: FilmQueue, private preparer: Preparer) {}

  /** What the pages show: the themes still to come, and those that are left until you ask, with why. */
  get state() {
    const now = this.working;
    return { problem: this.problem, items: this.wants.filter((w) => w.missing && !(w.album === now?.album && w.kind === now.kind)).map(({ album, kind, looks, title, trip }) => ({ album, kind, looks, title, trip })),
      left: this.db.prepare("SELECT proposal_id album, problem, logs FROM film_early WHERE off & 1 OR problem <> ''").all() as { album: number; problem: string; logs: string }[] };
  }
  private get working(): Job | null { const j = this.lightroom.current; return this.lightroom.busy && j?.early ? j : null; }

  /** Everything this looks after: the three photos of each album, and its shortlist on all of them. The latest album first: that is the one you are likeliest to open next. */
  private list(): Want[] {
    if (!isSetUp()) return [];
    const looks = looksFound(this.db), out: Want[] = [], ideas: Want[] = [], whole: (Want & { since: number })[] = [], trips = new Map<number, ReturnType<typeof runShots>>(), wants = new Map<number, ReturnType<typeof filmWants>>(), most = config.lightroom.photos;
    // The films are only known once the pack has been read. Without a pack there is nothing to make.
    if (!looks.length) { this.scan ??= findLooks().then((l) => { if (l.length) { saveLooks(this.db, l); this.next(); } }, () => {}); return []; }
    const rows = this.db.prepare(`SELECT a.id, p.id album, p.title, p.run_id trip, a.film, a.narrowed, (SELECT MIN(k.rowid) FROM film_kept k WHERE k.proposal_id = p.id) since, a.film = '' AND COALESCE(e.off, 0) & 1 = 0 AND COALESCE(e.problem, '') = '' AND NOT EXISTS (SELECT 1 FROM film_queue q WHERE q.proposal_id = p.id AND q.kind = 'three') three,
      COALESCE(e.off, 0) & 2 = 0 AND NOT EXISTS (SELECT 1 FROM film_queue q WHERE q.proposal_id = p.id AND q.kind = 'whole' AND q.problem <> '') whole FROM album a JOIN proposal p ON p.id = a.proposal_id LEFT JOIN film_early e ON e.proposal_id = p.id ORDER BY a.id DESC`).all() as { id: number; album: number; title: string; trip: number; film: string; narrowed: number; since: number | null; three: number; whole: number }[];
    for (const r of rows) {
      if (r.trip === this.preparer.hold || stagesDone(getRun(this.db, String(r.trip))).finish) continue;
      if (!trips.has(r.trip)) { trips.set(r.trip, runShots(this.db, r.trip)); wants.set(r.trip, filmWants(this.db, getRun(this.db, String(r.trip)))); }
      const byId = new Map(trips.get(r.trip)!.map((s) => [s.id, s])), chosen = (this.db.prepare('SELECT shot_id FROM album_shot WHERE album_id = ? ORDER BY position').all(r.id) as { shot_id: number }[]).map((x) => x.shot_id);
      const since = this.changed.get(r.album) ?? -Infinity, due = chosen.length ? since + config.lightroom.settleMs : -Infinity, of = { album: r.album, title: r.title, trip: r.trip, chosen, due };
      const film = this.shown.has(r.album) && lookNamed(this.db, r.film), mine = [...(film ? [{ album: r.album, look: film.id, shots: this.shown.get(r.album)!, waits: false }] : []), ...wants.get(r.trip)!.filter((w) => w.album === r.album)];
      if (mine.length) {
        const look = mine[0].look, left = (w: typeof mine) => w.flatMap((x) => x.shots).filter((s) => byId.has(s) && !this.given.has(`${r.album} ${look} ${s}`)), shots = [...new Set(left(mine))], framed = (w: typeof mine) => untriedFrames(this.db, [...new Set(w.flatMap((x) => ('frames' in x && x.frames) || []))].filter((f) => !this.given.has(`${r.album} ${look} ${f}`)), look), frames = framed(mine), must = mine.filter((w) => w.waits);
        if (shots.length || frames.length) ideas.push({ ...of, due: -Infinity, kind: 'ideas', looks: [look], shots, frames, missing: frames.length > 0 || untried(this.db, shots, [look]), own: true, waits: framed(must).length > 0 || untried(this.db, [...new Set(left(must))], [look]) });
      }
      if (r.whole) { const kept = r.narrowed ? wholeLooks(this.db, r.album, r.film, looks) : []; whole.push({ ...of, since: r.since ?? Infinity, kind: 'whole', looks: kept, shots: chosen, missing: untried(this.db, chosen, kept), own: true, due: Math.max(since, this.kept.get(r.album) ?? -Infinity) + config.lightroom.keepMs }); } // once narrowed down, only a photo or two gets added
      if (!r.three) continue;
      const stand = standIns(this.db, r.album, byId), short = most - chosen.length - stand.filter((s) => !chosen.includes(s)).length;
      if (short > 0) {
        // The closest fits, and of those the ones that differ most.
        const fits = pool(this.db, r.album, byId);
        const close = [...fits.strong, ...fits.loose].filter((s) => !stand.includes(s)).slice(0, config.lightroom.standFrom);
        const more = contrasting([...stand, ...close].map((s) => byId.get(s)!), stand.length + short, stand);
        if (more.length > stand.length) this.db.prepare('INSERT INTO film_early (proposal_id, stand) VALUES (?,?) ON CONFLICT DO UPDATE SET stand = excluded.stand').run(r.album, JSON.stringify(more));
      }
      const v = filmState(this.db, r.album, chosen, byId, looks), shots = v.photos.map((p) => p.shot);
      if (shots.length) out.push({ ...of, kind: 'three', looks: [], shots, missing: v.status !== 'ready', own: v.photos.some((p) => !p.stand && lacks(p, looks)) });
    }
    return [...whole.sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : 0)), ...ideas.sort((a, b) => Number(b.album === this.watching) - Number(a.album === this.watching) || Number(b.waits) - Number(a.waits)), ...out]; // shortlists in the order you began them, also when several join the queue at once
  }

  /** Brings the queue in line with your shortlists: what a whole album lacks joins it, and what nobody wants any more leaves. Called before the queue starts anything. */
  shortlists(): void {
    for (const w of this.list().filter((x) => x.kind === 'whole')) {
      const q = this.queue.list().find((x) => x.album === w.album && x.kind === 'whole'), left = q?.looks.filter((l) => w.looks.includes(l)) ?? [];
      if (!q) { if (w.missing && settled(w) && !this.problem) this.queue.whole(w.album, w.looks); continue; }
      if (this.queue.making(w.album, 'whole')) {
        // A film taken off costs a few seconds, less than starting again. Only when nothing else is left to make does it stop.
        const on = this.lightroom.current?.looks ?? [];
        if (untried(this.db, w.chosen, on.filter((l) => !w.looks.includes(l))) && !untried(this.db, w.chosen, on.filter((l) => w.looks.includes(l)))) this.queue.again();
        else if (w.missing && !same(q.looks, w.looks)) this.queue.whole(w.album, w.looks); // films you added meanwhile
        continue;
      }
      const want = w.missing ? w.looks : left; // nothing new to try: what you asked to try again
      if (!lacking(this.db, w.chosen, want)) this.queue.drop(w.album); else if (!same(q.looks, want)) this.queue.whole(w.album, want);
    }
  }

  /** Starts on the first album that lacks previews, when Lightroom has nothing to do that you asked for. Called whenever that may have changed. */
  next(): void {
    this.shortlists();
    const wants = this.wants = this.list().filter((w) => w.kind !== 'whole' || (w.missing && !this.queue.list().some((q) => q.album === w.album && q.kind === 'whole'))), now = this.working, on = now && wants.find((w) => w.album === now.album && w.kind === (now.kind === 'ideas' ? 'ideas' : 'three')), w = wants.find((x) => x.kind !== 'whole' && x.missing && settled(x));
    clearTimeout(this.timer);
    const later = wants.filter((w) => w.missing && !settled(w)).map((w) => w.due - Date.now());
    if (later.length) { this.timer = setTimeout(() => this.next(), Math.max(0, Math.min(...later)) + 20); this.timer.unref(); }
    // The theme was dropped, or its photos are different now. A promoted one is not ours any more.
    if (now) { if (!on || (on.kind === 'ideas' ? !same(on.looks, now.looks) : settled(on) && !same(on.shots, now.shots))) this.lightroom.stop(); return; }
    if (!w || this.problem || this.queue.held || this.queue.list().some((q) => !q.problem)) return;
    if (this.lightroom.busy) { if (this.lightroom.current!.step === 'ready') this.lightroom.stop(); return; } // this runs again once it has stopped
    const about = { step: 'films' as const, trip: w.trip, name: getRun(this.db, String(w.trip)).name, album: w.album, title: w.title, early: true };
    if (w.kind === 'ideas') return void this.lightroom.start({ ...about, kind: 'ideas', looks: w.looks, shots: w.shots.filter((s) => untried(this.db, [s], w.looks)), ...(w.frames?.length && { frames: w.frames }) });
    // Settled on now, so choosing more photos doesn't change them. You still can.
    if (w.chosen.length >= config.lightroom.photos && w.shots.every((s) => w.chosen.includes(s))) setFilmPhotos(this.db, w.album, w.chosen, w.shots);
    this.lightroom.start({ ...about, kind: 'three', shots: w.shots });
  }

  /** Whether Claude's last look at this trip still waits for pictures that can be made. When Lightroom was quit, or they failed, it goes on without. */
  awaits(trip: number): boolean { return !this.problem && !this.queue.held && this.list().some((w) => w.trip === trip && w.kind === 'ideas' && w.waits); }

  /**
   * You opened this album's films, so whatever its own photos lack is asked for now, and no longer background work. True when there is something to ask for.
   * The whole album goes ahead of everything then, without waiting for more films to join it. Not when you stopped it, when it failed, or when Lightroom was quit: then the page has a button for it.
   */
  opened(album: number, kind: Kind = 'three'): boolean {
    const q = this.queue.list().find((x) => x.album === album && x.kind === kind);
    if (this.problem || this.queue.held) return false;
    if (q && kind === 'three') return !q.problem && this.queue.making(album, 'three'); // it may be on photos you have swapped since
    const w = this.list().find((x) => x.album === album && x.kind === kind);
    return !!w && (kind === 'whole' ? w.missing : w.own);
  }

  /** You are looking at more photos like an idea's, so those go in the album's film first. Other background work makes way, and what it made is kept. */
  show(album: number, shots: number[]): void {
    for (const x of this.given) if (x.startsWith(`${album} `) && shots.includes(Number(x.split(' ').at(-1)))) this.given.delete(x); // you want it now, so one that was given up on gets another try
    this.shown.set(album, [...new Set([...shots, ...(this.shown.get(album) ?? [])])]); this.watching = album; const now = this.working;
    if (now && !(now.kind === 'ideas' && now.album === album) && this.list().some((w) => w.album === album && w.kind === 'ideas' && w.missing)) this.lightroom.stop(); else this.next();
  }
  /** Whether Lightroom is on those, or will be. */
  coming(album: number): boolean { return !this.problem && !this.queue.held && this.list().some((w) => w.album === album && w.kind === 'ideas' && w.missing); }
  /** You shortlisted a film. More may follow, so its album waits a moment for those. */
  keep(album: number): void { this.kept.set(album, Date.now()); this.clear(album, 'whole'); }
  /** You are still choosing photos for these albums, so their previews wait until you have paused for a moment. */
  touch(...albums: number[]): void { for (const a of albums) { const p = this.db.prepare('SELECT proposal_id id FROM album WHERE id = ?').get(a) as { id: number } | undefined; if (p) this.changed.set(p.id, Date.now()); } }
  /** You settled on its photos, so there is nothing to wait for. */
  settle(album: number): void { const p = this.db.prepare('SELECT proposal_id id FROM album WHERE id = ?').get(album) as { id: number } | undefined; if (p) { this.changed.delete(p.id); this.kept.delete(p.id); } }
  /** Leaves an album until you ask, after you stopped it or took it out of the queue. */
  leave(album: number, kind: Want['kind'] = 'three'): void {
    if (kind === 'ideas') { for (const w of this.list()) if (w.album === album && w.kind === 'ideas') this.giveUp(album, w.looks[0], w.shots, w.frames); return; }
    this.db.prepare('INSERT INTO film_early (proposal_id, off) VALUES (?,?) ON CONFLICT DO UPDATE SET off = off | excluded.off').run(album, BIT[kind]);
  }
  /** The last look shows these without the film, until the tool restarts. */
  private giveUp(album: number, look: string, shots: number[], frames: string[] = []): void { for (const f of untriedFrames(this.db, frames, look)) this.given.add(`${album} ${look} ${f}`); for (const s of shots) if (untried(this.db, [s], [look])) this.given.add(`${album} ${look} ${s}`); }
  /** You asked for this album, picked it again, or put another film on its shortlist. */
  clear(album: number, kind: Kind = 'three'): void {
    this.db.prepare('UPDATE film_early SET off = off & ~? WHERE proposal_id = ?').run(BIT[kind], album);
    if (kind === 'three') this.db.prepare("UPDATE film_early SET problem = '', logs = '' WHERE proposal_id = ?").run(album);
    else this.db.prepare("DELETE FROM film_queue WHERE proposal_id = ? AND kind = 'whole' AND problem <> ''").run(album);
  }

  /** Called when any of Lightroom's jobs ends. */
  ended(job: Job): void {
    if (job.step === 'tidy') return; // it says nothing about whether you want previews
    if (quit(job)) { this.problem = job.error; if (job.step !== 'ready') this.preparer.quit(job.error);
      // Your shortlists would open it again. They come back by themselves with it.
      this.db.prepare("DELETE FROM film_queue WHERE kind = 'whole' AND (problem = '' OR proposal_id = ?)").run(job.kind === 'whole' ? job.album : 0); }
    else if (job.state === 'done') this.problem = '';
    if (job.kind === 'whole' && job.state === 'done') {
      // One that ends without all its pictures would start again and again. It waits in the queue for you.
      const w = this.list().find((x) => x.album === job.album && x.kind === 'whole'), looks = w?.looks.filter((l) => job.looks!.includes(l)) ?? [];
      if (w && untried(this.db, w.chosen.filter((s) => job.shots!.includes(s)), looks)) this.queue.failed(job.album!, looks, 'Lightroom did not make all the pictures.', job.logs);
    }
    if (!job.early) return;
    for (const f of this.halted.splice(0)) f();
    if (job.state === 'interrupted' || quit(job)) return; // made way, or was dropped
    if (job.state !== 'done' && job.stage === 'open Lightroom') { this.problem = job.error || 'Lightroom could not be opened.'; return; }
    // One that ends without all its pictures would start again and again.
    if (job.kind === 'ideas') return this.giveUp(job.album!, job.looks![0], job.shots!, job.frames);
    const w = this.list().find((x) => x.album === job.album && x.kind === 'three'), short = job.state === 'done' && w?.missing && same(w.shots, job.shots);
    if (job.state !== 'done' || short) this.db.prepare('INSERT INTO film_early (proposal_id, problem, logs) VALUES (?,?,?) ON CONFLICT DO UPDATE SET problem = excluded.problem, logs = excluded.logs').run(job.album, job.error || 'Lightroom did not make all the pictures.', job.logs);
  }

  /** Stops before a trip's originals are moved or read again. Resolves once Lightroom has let go of them. */
  async halt(trip: number): Promise<void> {
    if (this.working?.trip !== trip) return;
    const gone = new Promise<void>((ok) => this.halted.push(ok)); this.lightroom.stop(); await gone;
  }
}
