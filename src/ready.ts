import { existsSync, readdirSync } from 'node:fs';
import { config, paths } from './config.ts';
import { getRun, stagesDone, type Db } from './db.ts';
import type { Job, Jobs } from './jobs.ts';
import { filmPath, isSetUp } from './previews.ts';
import type { FilmQueue } from './queue.ts';

interface Row { photo: string; name: string; mark: string | null; predicted: number | null; chosen: number; base: string | null; bad: number; open: number }
/** The trip's photos in the order to get them ready: chosen ones, then the likeliest to be chosen. Groups of near-identical photos wait until last while Claude hasn't said which one to keep, or the wrong one would be done. Which are ready is worked out here, never stored. */
export function readyOrder(db: Db, run: number): { rows: (Row & { ready: boolean })[]; left: Row[]; spares: Row[]; spare: { total: number; bad: number } } {
  let raw: Set<string>; try { raw = new Set(readdirSync(paths.raw())); } catch { raw = new Set(); }
  const isDone = (r: Row) => !!r.base && raw.has(`${r.photo}.dng`) && existsSync(filmPath(r.photo, 'base'));
  const rows = (db.prepare(`SELECT s.lead_id photo, p.name, t.mark, t.predicted, a.shot_id IS NOT NULL chosen, b.base, u.photo_id IS NOT NULL bad,
      s.lead_by = 'measured' AND (SELECT COUNT(*) FROM shot_photo g WHERE g.shot_id = s.id) > 1 open
    FROM run_shot x JOIN shot s ON s.id = x.shot_id JOIN photo p ON p.id = s.lead_id LEFT JOIN taste t ON t.shot_id = s.id LEFT JOIN album_shot a ON a.shot_id = s.id
    LEFT JOIN film_base b ON b.photo_id = s.lead_id LEFT JOIN film_unready u ON u.photo_id = s.lead_id WHERE x.run_id = ? ORDER BY x.position`).all(run) as Row[])
    .map((r) => ({ ...r, ready: isDone(r) }));
  const worth = (r: Row) => (r.chosen ? 1000 : r.open ? -2 : r.mark === 'yes' ? 500 : r.mark === 'maybe' ? 300 : r.mark === 'no' ? -1 : r.predicted ?? 50);
  // The other frames of each group, which you can still swap in. A swap makes one the group's own photo, and so moves it to the front.
  const others = (db.prepare(`SELECT g.photo_id photo, p.name, NULL mark, NULL predicted, 0 chosen, b.base, u.photo_id IS NOT NULL bad, 0 open
    FROM run_shot x JOIN shot s ON s.id = x.shot_id JOIN shot_photo g ON g.shot_id = s.id AND g.photo_id <> s.lead_id JOIN photo p ON p.id = g.photo_id LEFT JOIN album_shot a ON a.shot_id = s.id
    LEFT JOIN film_base b ON b.photo_id = g.photo_id LEFT JOIN film_unready u ON u.photo_id = g.photo_id WHERE x.run_id = ? ORDER BY a.shot_id IS NULL, x.position`).all(run) as Row[]).map((r) => ({ ...r, ready: isDone(r) }));
  return { rows, spares: others.filter((r) => !r.ready && !r.bad), spare: { total: others.length, bad: others.filter((r) => !r.ready && r.bad).length }, left: rows.filter((r) => !r.ready && !r.bad).sort((a, b) => worth(b) - worth(a)) };
}
export const readySecs = (db: Db) => Number((db.prepare("SELECT value FROM meta WHERE key = 'ready-secs'").get() as { value: string } | undefined)?.value ?? config.lightroom.photoSecs);

export interface Ready { trip: number; name: string; done: number; total: number; bad: number; state: 'off' | 'working' | 'waiting' | 'paused' | 'stopped' | 'done'; mins: number; problem: string;
  /** The name of another trip that Lightroom is getting ready now, which this one waits for. */
  other?: string;
  /** The other frames of near-identical photos, done once the rest are. Null when the trip has none, or getting ready is off. `done` and `total` count these alone. */
  spares: { done: number; total: number; bad: number; mins: number; state: 'working' | 'waiting' | 'paused' | 'stopped' | 'done' } | null }
const TRIES = 3;

/**
 * Gets every photo of a trip ready for films while you do other things. It shares Lightroom with the film queue, and always lets that go first.
 * It carries on after a restart, and tries again by itself a few times when something goes wrong.
 */
export class Preparer {
  /** A trip whose originals are being read again or moved. Nothing starts on it meanwhile. */
  hold: number | null = null;
  private tries = 0; private again = 0; private timer?: NodeJS.Timeout; private halted: (() => void)[] = [];
  /** Starts whatever background work is next. The server makes it start film previews for picked themes first. */
  wake: () => void = () => this.next();
  constructor(private db: Db, private lightroom: Jobs, private queue: FilmQueue, private retryMs = 300_000) {}

  /** What the pages show about this trip, or about the one being got ready now when none is named. Null when Lightroom isn't set up, or the trip is finished. */
  state(trip = this.working?.trip ?? null): Ready | null {
    if (trip === null) return null;
    const run = getRun(this.db, String(trip));
    if (!isSetUp() || stagesDone(run).finish) return null;
    const { rows, left, spares, spare } = readyOrder(this.db, trip), row = this.row(trip), bad = rows.filter((r) => r.bad && !r.ready).length, working = this.working?.trip === trip;
    const others = !working && (this.lightroom.busy || this.queue.list().some((q) => !q.problem));
    const now = !row || !row.on ? 'paused' : working ? 'working' : others || !row.problem || this.tries < TRIES ? 'waiting' : 'stopped', mins = (n: number) => Math.max(1, Math.round((n * readySecs(this.db)) / 60));
    return { trip, name: run.name, other: this.working && !working ? this.working.name : undefined, done: rows.length - left.length - bad, total: rows.length, bad, mins: mins(left.length), problem: row?.problem ?? '',
      state: !left.length ? 'done' : !row ? 'off' : now, spares: row && spare.total ? { done: spare.total - spare.bad - spares.length, ...spare, mins: mins(spares.length), state: !spares.length ? 'done' : now === 'working' && left.length ? 'waiting' : now } : null };
  }
  private row(trip: number) { return this.db.prepare('SELECT "on", problem FROM film_ready WHERE run_id = ?').get(trip) as { on: number; problem: string } | undefined; }
  private get working(): Job | null { const j = this.lightroom.current; return this.lightroom.busy && j?.step === 'ready' ? j : null; }

  /** Starts, carries on or pauses. */
  set(trip: number, on: boolean): void {
    this.db.prepare(`INSERT INTO film_ready (run_id, "on") VALUES (?,?) ON CONFLICT DO UPDATE SET "on" = excluded."on", problem = ''`).run(trip, on ? 1 : 0);
    this.tries = 0; this.again = 0;
    if (on) this.wake(); else if (this.working?.trip === trip) this.lightroom.stop();
  }

  /** Starts on the newest trip with photos left, unless Lightroom is busy or something you asked for is waiting. It is called whenever that may have changed. */
  next(): void {
    if (this.lightroom.busy || this.queue.held || !isSetUp() || this.queue.list().some((q) => !q.problem) || this.tries >= TRIES || Date.now() < this.again) return;
    for (const { id } of this.db.prepare('SELECT run_id id FROM film_ready WHERE "on" = 1 ORDER BY run_id DESC').all() as { id: number }[]) {
      const run = getRun(this.db, String(id));
      if (id === this.hold || stagesDone(run).finish) continue;
      const { left, spares } = readyOrder(this.db, id);
      if (!left.length && !spares.length) continue;
      this.lightroom.start({ step: 'ready', trip: id, name: run.name }); return;
    }
  }

  ended(job: Job): void {
    if (job.step !== 'ready') return;
    for (const f of this.halted.splice(0)) f();
    if (job.state === 'interrupted') return; // paused by you, or making way for the queue
    const problem = job.state === 'done' ? '' : job.error || 'It stopped before it finished.';
    this.db.prepare('UPDATE film_ready SET problem = ? WHERE run_id = ?').run(problem, job.trip);
    if (!problem) { this.tries = 0; return; }
    // Quitting Lightroom is a way of saying no, so it isn't opened again until you ask.
    this.tries = job.error.endsWith(' was closed.') ? TRIES : this.tries + 1; this.again = Date.now() + this.retryMs * this.tries;
    clearTimeout(this.timer); this.timer = setTimeout(() => this.wake(), this.retryMs * this.tries + 50); this.timer.unref();
  }

  /** Lightroom was quit during other work. That is a no to this as well. */
  quit(problem: string): void { this.tries = TRIES; this.db.prepare('UPDATE film_ready SET problem = ? WHERE "on" = 1').run(problem); }

  /** Stops the background work for good, before a trip's originals are moved or read again. Resolves once Lightroom has let go of them. */
  async halt(trip: number): Promise<void> {
    this.hold = trip;
    if (this.working?.trip !== trip) return;
    const gone = new Promise<void>((ok) => this.halted.push(ok)); this.lightroom.stop(); await gone;
  }
}
