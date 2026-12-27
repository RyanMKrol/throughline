import { config } from './config.ts';
import { getRun, runShots, stagesDone, type Db } from './db.ts';
import type { Job, Jobs } from './jobs.ts';
import { findLooks, saveLooks } from './looks.ts';
import { pool } from './picker.ts';
import { contrasting, filmState, isSetUp, lacks, looksFound, setFilmPhotos, standIns, untried, wholeLooks } from './previews.ts';
import type { FilmQueue, Kind } from './queue.ts';
import type { Preparer } from './ready.ts';

interface Want { album: number; kind: Kind; looks: string[]; title: string; trip: number; shots: number[]; chosen: number[]; missing: boolean; own: boolean; settled: boolean }
const same = (a: number[] = [], b: number[] = []) => a.length === b.length && a.every((x) => b.includes(x));
/** Which of an album's two kinds of previews are left until you ask, as film_early.off holds it. */
const BIT = { three: 1, whole: 2 } as const;
/** What a run says when Lightroom was quit in the middle of it. */
const quit = (job: Job) => job.state !== 'done' && job.error.endsWith(' was closed.');

/**
 * Makes film previews for every theme you picked, and your shortlist on every photo of the album, before you ask. The shortlist goes first, once the album is narrowed down, because
 * that is what you look at next. It is background work: whatever is in the film queue goes first,
 * and what is made already is kept. What is left to do is worked out from the albums each time and never stored, so dropping a
 * theme drops its previews too. A new album is empty, so photos that fit its theme stand in until you have chosen your own.
 */
export class Early {
  /** Why nothing starts: Lightroom was quit or can't be opened. It waits for you, or for Lightroom to work again, also after the tool restarts. */
  get problem(): string { return (this.db.prepare("SELECT value FROM meta WHERE key = 'early-problem'").get() as { value: string } | undefined)?.value ?? ''; }
  set problem(why: string) { if (why !== this.problem) this.db.prepare("INSERT INTO meta (key, value) VALUES ('early-problem', ?) ON CONFLICT DO UPDATE SET value = excluded.value").run(why); }
  private wants: Want[] = []; private changed = new Map<number, number>(); private timer?: NodeJS.Timeout; private halted: (() => void)[] = []; private scan?: Promise<void>;
  constructor(private db: Db, private lightroom: Jobs, private queue: FilmQueue, private preparer: Preparer) {}

  /** What the pages show: the themes still to come, and those that are left until you ask, with why. */
  get state() {
    const now = this.working;
    return { problem: this.problem, items: this.wants.filter((w) => w.missing && !(w.album === now?.album && w.kind === now.kind)).map(({ album, kind, looks, title, trip }) => ({ album, kind, looks, title, trip })),
      left: this.db.prepare("SELECT proposal_id album, problem, logs FROM film_early WHERE off & 1 OR problem <> ''").all() as { album: number; problem: string; logs: string }[] };
  }
  private get working(): Job | null { const j = this.lightroom.current; return this.lightroom.busy && j?.early ? j : null; }

  /** Everything this looks after: shortlists on whole albums, then the three photos of each. The latest album first: that is the one you are likeliest to open next. */
  private list(): Want[] {
    if (!isSetUp()) return [];
    const looks = looksFound(this.db), out: Want[] = [], whole: Want[] = [], trips = new Map<number, ReturnType<typeof runShots>>(), most = config.lightroom.photos;
    // The films are only known once the pack has been read. Without a pack there is nothing to make.
    if (!looks.length) { this.scan ??= findLooks().then((l) => { if (l.length) { saveLooks(this.db, l); this.next(); } }, () => {}); return []; }
    const rows = this.db.prepare(`SELECT a.id, p.id album, p.title, p.run_id trip, a.film, a.narrowed, a.film = '' AND COALESCE(e.off, 0) & 1 = 0 AND COALESCE(e.problem, '') = '' AND NOT EXISTS (SELECT 1 FROM film_queue q WHERE q.proposal_id = p.id AND q.kind = 'three') three,
      COALESCE(e.off, 0) & 2 = 0 AND NOT EXISTS (SELECT 1 FROM film_queue q WHERE q.proposal_id = p.id AND q.kind = 'whole') whole FROM album a JOIN proposal p ON p.id = a.proposal_id LEFT JOIN film_early e ON e.proposal_id = p.id ORDER BY a.id DESC`).all() as { id: number; album: number; title: string; trip: number; film: string; narrowed: number; three: number; whole: number }[];
    for (const r of rows) {
      if (r.trip === this.preparer.hold || stagesDone(getRun(this.db, String(r.trip))).finish) continue;
      if (!trips.has(r.trip)) trips.set(r.trip, runShots(this.db, r.trip));
      const byId = new Map(trips.get(r.trip)!.map((s) => [s.id, s])), chosen = (this.db.prepare('SELECT shot_id FROM album_shot WHERE album_id = ? ORDER BY position').all(r.id) as { shot_id: number }[]).map((x) => x.shot_id);
      const settled = !chosen.length || Date.now() - (this.changed.get(r.album) ?? 0) >= config.lightroom.settleMs, of = { album: r.album, title: r.title, trip: r.trip, chosen, settled }, kept = r.whole && r.narrowed && chosen.length ? wholeLooks(this.db, r.album, r.film, looks) : [];
      if (kept.length) whole.push({ ...of, kind: 'whole', looks: kept, shots: chosen, missing: untried(this.db, chosen, kept), own: true });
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
    return [...whole, ...out];
  }

  /** Starts on the first album that lacks previews, when Lightroom has nothing to do that you asked for. Called whenever that may have changed. */
  next(): void {
    const wants = this.wants = this.list(), now = this.working, on = now && wants.find((w) => w.album === now.album && w.kind === now.kind), w = wants.find((x) => x.missing && x.settled);
    clearTimeout(this.timer);
    const later = wants.filter((w) => w.missing && !w.settled).map((w) => config.lightroom.settleMs - Date.now() + this.changed.get(w.album)!);
    if (later.length) { this.timer = setTimeout(() => this.next(), Math.max(0, Math.min(...later)) + 20); this.timer.unref(); }
    // The theme was dropped, its photos are different now, or a film came off the shortlist. A promoted one is not ours any more.
    // A film or photo added to a whole album meanwhile doesn't stop it: that is made straight after.
    if (now) { if (!on || (on.kind === 'three' ? (on.settled && !same(on.shots, now.shots)) || w?.kind === 'whole' : now.looks!.some((l) => !on.looks.includes(l)))) this.lightroom.stop(); return; }
    if (!w || this.problem || this.queue.held || this.queue.list().some((q) => !q.problem)) return;
    if (this.lightroom.busy) { if (this.lightroom.current!.step === 'ready') this.lightroom.stop(); return; } // this runs again once it has stopped
    // Settled on now, so choosing more photos doesn't change them. You still can.
    if (w.kind === 'three' && w.chosen.length >= config.lightroom.photos && w.shots.every((s) => w.chosen.includes(s))) setFilmPhotos(this.db, w.album, w.chosen, w.shots);
    this.lightroom.start({ step: 'films', trip: w.trip, name: getRun(this.db, String(w.trip)).name, album: w.album, title: w.title, kind: w.kind, looks: w.kind === 'whole' ? w.looks : undefined, early: true, shots: w.shots });
  }

  /**
   * You opened this album's films, so whatever its own photos lack is asked for now, and no longer background work. True when there is something to ask for.
   * Not when you stopped it, when it failed, or when Lightroom was quit: then the page has a button for it.
   */
  opened(album: number, kind: Kind = 'three'): boolean {
    const q = this.queue.list().find((x) => x.album === album && x.kind === kind);
    if (this.problem || this.queue.held) return false;
    if (q && kind === 'whole') return false; // you asked already
    if (q) return !q.problem && this.queue.making(album, 'three'); // it may be on photos you have swapped since
    const w = this.list().find((x) => x.album === album && x.kind === kind);
    return !!w && (kind === 'whole' ? w.missing : w.own);
  }

  /** You are still choosing photos for these albums, so their previews wait until you have paused for a moment. */
  touch(...albums: number[]): void { for (const a of albums) { const p = this.db.prepare('SELECT proposal_id id FROM album WHERE id = ?').get(a) as { id: number } | undefined; if (p) this.changed.set(p.id, Date.now()); } }
  /** You settled on its photos, so there is nothing to wait for. */
  settle(album: number): void { const p = this.db.prepare('SELECT proposal_id id FROM album WHERE id = ?').get(album) as { id: number } | undefined; if (p) this.changed.delete(p.id); }
  /** Leaves an album until you ask, after you stopped it or took it out of the queue. */
  leave(album: number, kind: Kind = 'three'): void { this.db.prepare('INSERT INTO film_early (proposal_id, off) VALUES (?,?) ON CONFLICT DO UPDATE SET off = off | excluded.off').run(album, BIT[kind]); }
  /** You asked for this album, picked it again, or put another film on its shortlist. */
  clear(album: number, kind: Kind = 'three'): void {
    this.db.prepare('UPDATE film_early SET off = off & ~? WHERE proposal_id = ?').run(BIT[kind], album);
    if (kind === 'three') this.db.prepare("UPDATE film_early SET problem = '', logs = '' WHERE proposal_id = ?").run(album);
    else this.db.prepare("DELETE FROM film_queue WHERE proposal_id = ? AND kind = 'whole' AND problem <> ''").run(album);
  }

  /** Called when any of Lightroom's jobs ends. */
  ended(job: Job): void {
    if (quit(job)) { this.problem = job.error; if (job.step !== 'ready') this.preparer.quit(job.error); }
    else if (job.state === 'done') this.problem = '';
    if (!job.early) return;
    for (const f of this.halted.splice(0)) f();
    if (job.state === 'interrupted' || quit(job)) return; // made way, or was dropped
    if (job.state !== 'done' && job.stage === 'open Lightroom') { this.problem = job.error || 'Lightroom could not be opened.'; return; }
    // One that ends without all its pictures would start again and again.
    if (job.kind === 'whole') { // a whole album says so where one you asked for does, and waits there for you
      const mine = this.list().find((x) => x.album === job.album && x.kind === 'whole');
      if (mine && (job.state !== 'done' || untried(this.db, mine.chosen.filter((s) => job.shots?.includes(s)), mine.looks.filter((l) => job.looks?.includes(l))))) this.queue.failed(job.album!, job.looks!, job.error || 'Lightroom did not make all the pictures.', job.logs);
      return;
    }
    const w = this.list().find((x) => x.album === job.album && x.kind === 'three'), short = job.state === 'done' && w?.missing && same(w.shots, job.shots);
    if (job.state !== 'done' || short) this.db.prepare('INSERT INTO film_early (proposal_id, problem, logs) VALUES (?,?,?) ON CONFLICT DO UPDATE SET problem = excluded.problem, logs = excluded.logs').run(job.album, job.error || 'Lightroom did not make all the pictures.', job.logs);
  }

  /** Stops before a trip's originals are moved or read again. Resolves once Lightroom has let go of them. */
  async halt(trip: number): Promise<void> {
    if (this.working?.trip !== trip) return;
    const gone = new Promise<void>((ok) => this.halted.push(ok)); this.lightroom.stop(); await gone;
  }
}
