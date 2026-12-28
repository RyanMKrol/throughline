import { finishStage, getRun, runShots, stagesDone, type Db, type Run } from './db.ts';
import type { Early } from './early.ts';
import { titleOf, unasked, untitled } from './ideas.ts';
import type { Job, Jobs } from './jobs.ts';
import { markingOrder } from './marking.ts';
import { ungathered } from './picker.ts';
import { planReview, planSuggest } from './plans.ts';
import type { Preparer } from './ready.ts';
import { Refused } from './refused.ts';
import { reviewDue, setTrying, trying } from './review.ts';
import { adviseDue } from './tips.ts';

/** The steps that can wait for their turn. Finishing or resetting a trip can't: those put things in the Bin, so they only happen while you are there. */
export const WAITS = ['prepare', 'look', 'suggest', 'gather', 'steer', 'review'] as const;
export type Waits = (typeof WAITS)[number];
export interface Asked { id: number; step: Waits; trip: number | null; name: string; folder: string; problem: string; album: number; file: string; less: number; about: string[] } // album is the theme's number when it is for one album, or 0. trip is null for a new trip; file is the backup it is brought back from, and less says that some photos may be missing; about is the themes or directions it is for

/** How a trip's first search for themes ended, when it didn't finish. It waits for you then. */
export type Held = Pick<Job, 'state' | 'error' | 'logs'>;
const heldAt = (run: Run) => (stagesDone(run) as { held?: Held }).held ?? null;
const letGo = (db: Db, run: number) => { db.prepare("UPDATE run SET stages = json_remove(stages, '$.held') WHERE id = ?").run(run); };
/**
 * Whether Claude can look for a trip's themes by itself: once per trip, and only when you have checked the places and marked enough,
 * because it learns your taste from the marks and builds albums from the places.
 */
function due(db: Db, run: Run): boolean {
  const done = stagesDone(run);
  if (!done.look || done.suggest || done.finish || done.held || db.prepare("SELECT 1 FROM asked WHERE run_id = ? AND step = 'suggest'").get(run.id)) return false;
  if (db.prepare('SELECT 1 FROM outing WHERE run_id = ? AND confirmed = 0').get(run.id)) return false;
  const shots = runShots(db, run.id);
  return shots.filter((s) => s.mark).length >= markingOrder(shots).ask && !planSuggest(db, run).problem;
}

/**
 * What you asked for in Claude's lane while something else was running there: Claude's steps, and reading photos. They run in the
 * order you asked, but photos and themes in your own words go before a trip's long search. Kept in the database, so a restart loses nothing.
 * With nothing asked for, Claude looks for a trip's first themes by itself. That makes way for whatever you ask, and carries on after it:
 * finished calls are kept, so only the few under way are lost. The other thing it does unasked is look at an album's film previews (`advise`),
 * for the films you might have missed. That is one short question, so it goes before a search that has yet to start. The same goes for
 * its last look at a trip's albums (`review`), once all of them are finalized. Halfway that waits for Lightroom, and it carries on here by itself (`halfway`).
 */
export class AskedQueue {
  /** Claude's allowance ran out. Claude's steps wait until you start one, because trying again by itself would do nothing. */
  spent = false;
  /** Nothing starts while a trip is being stopped, so that its reset gets the turn. */
  hold = false;
  /** Albums whose films Claude won't look at again by itself, because you stopped it or it failed. Until you try again, or the tool restarts. */
  private left = new Set<number>();
  /** The same for trips whose last look didn't work out. */
  private unseen = new Set<number>();
  private starting = false; private yielding = false; private alone: { trip: number; name: string }[] = []; private halted: (() => void)[] = [];
  constructor(private db: Db, private jobs: Jobs, private lightroom: Jobs, private copying: Jobs, private preparer: Preparer, private early: Early) {}

  /** alone is the trips whose first themes Claude will look for by itself, once nothing else is in the way. */
  get state() { return { items: this.list(), spent: this.spent, alone: this.alone.filter((a) => this.working?.trip !== a.trip) }; }
  /** Claude's own search, when that is what runs. */
  private get working(): Job | null { const j = this.jobs.current; return this.jobs.busy && j?.early ? j : null; }
  /** How a trip's first search ended, while it waits for you to carry on. */
  search(run: Run): { held: Held | null } { return { held: stagesDone(run).suggest ? null : heldAt(run) }; }
  /** Stops Claude's own search for something that can't wait in the queue. Resolves once it has let go. Set hold first, or it starts again. */
  async makeWay(): Promise<void> { if (!this.working) return; const gone = new Promise<void>((ok) => this.halted.push(ok)); this.yield(); await gone; }
  private yield(): void { this.yielding = true; this.jobs.stop(); }
  list(): Asked[] {
    const rows = this.db.prepare('SELECT q.id, q.step, q.run_id trip, COALESCE(r.name, q.name) name, q.folder, q.problem, q.album, q.file, q.less FROM asked q LEFT JOIN run r ON r.id = q.run_id ORDER BY q.id').all() as Omit<Asked, 'about'>[];
    return rows.flatMap((q) => {
      const about = q.step === 'gather' ? [...ungathered(this.db, q.trip!).map((x) => x.title), ...untitled(this.db, q.trip!).map((x) => titleOf(x.same))].filter((x, i, all) => all.indexOf(x) === i) : q.step === 'steer' ? unasked(this.db, q.trip!).map((x) => x.text) : q.album ? [this.title(q.album)] : [];
      return (q.step === 'gather' || q.step === 'steer') && !about.length ? [] : [{ ...q, about }]; // the theme was put away, or its photos are found
    });
  }
  private title(album: number): string { return (this.db.prepare('SELECT title FROM proposal WHERE id = ?').get(album) as { title: string } | undefined)?.title ?? ''; }
  /** Something for one album is covered by the same for all of them. */
  private doing(step: Waits, trip: number | null, album = 0): boolean { const j = this.jobs.current; return this.jobs.busy && j!.step === step && j!.trip === trip && trip !== null && (step !== 'review' || !j!.album || j!.album === album); }

  /** Starts it, or puts it at the end when something is running. */
  async ask(step: Waits, trip: number | null, name: string, folder = '', album = 0, back = { file: '', less: false }): Promise<void> {
    if (step === 'suggest' && trip !== null && heldAt(getRun(this.db, String(trip)))) { // carrying on with the first search, which stays background work
      letGo(this.db, trip); this.spent = false;
      if (due(this.db, getRun(this.db, String(trip)))) return this.next();
    }
    // Its last look waits for Lightroom. It carries on by itself, and is what you asked for now.
    if (step === 'review' && trip !== null && this.early.awaits(trip)) { const t = trying(getRun(this.db, String(trip))); if (t && (!t.only || t.only === album)) return setTrying(this.db, trip, { ...t, early: false }); }
    const now = this.jobs.busy ? this.jobs.current! : null;
    if (this.doing(step, trip, album)) { if (step === 'gather' || step === 'steer' || step === 'review') return; throw new Refused(`Wait for ${name} to finish first, or stop it.`); } // those two take up what is added
    if (trip !== null && now?.step === 'finish' && now.trip === trip) throw new Refused(`Wait for ${name} to finish first.`);
    if (trip === null && now?.step === 'prepare' && now.name.toLowerCase() === name.toLowerCase()) throw new Refused(`A trip called ${name} is being read now. Choose another name.`);
    const was = this.list().find((q) => q.step === step && q.trip === trip && (!q.album || q.album === album) && (trip !== null || q.name.toLowerCase() === name.toLowerCase()));
    if (was && trip === null) throw new Refused(`A trip called ${name} is already waiting to be read. Choose another name.`);
    if (!was) this.db.prepare('DELETE FROM asked WHERE step = ? AND run_id = ? AND album = ?').run(step, trip, album); // one that had nothing left to do
    const id = was?.id ?? Number(this.db.prepare('INSERT INTO asked (step, run_id, name, folder, album, file, less) VALUES (?,?,?,?,?,?,?)').run(step, trip, name, folder, album, back.file, +back.less).lastInsertRowid);
    await this.go(id);
  }
  /** Starts this one ahead of the others when nothing is running, also after a problem or once the allowance is back. */
  async go(id: number): Promise<void> {
    this.db.prepare("UPDATE asked SET problem = '' WHERE id = ?").run(id);
    if (this.list().find((q) => q.id === id)?.step !== 'prepare') this.spent = false;
    await this.next(id);
  }
  /** Tries again to look at films, after that failed or was stopped. */
  async retry(): Promise<void> { this.left.clear(); this.unseen.clear(); this.spent = false; await this.next(); }
  private films() {
    for (const r of this.db.prepare('SELECT * FROM run ORDER BY id DESC').all() as Run[]) for (const a of adviseDue(this.db, r)) if (!this.left.has(a.album)) return { trip: r.id, name: r.name, ...a };
    return null;
  }
  private lastLook() {
    const r = (this.db.prepare('SELECT * FROM run ORDER BY id DESC').all() as Run[]).find((x) => !this.unseen.has(x.id) && reviewDue(this.db, x));
    return r ? { trip: r.id, name: r.name } : null;
  }
  /** A last look that stopped for Lightroom, once its photos are in the film, or can't be. */
  private halfway() {
    for (const r of this.db.prepare('SELECT * FROM run ORDER BY id DESC').all() as Run[]) { const t = trying(r); if (t && !stagesDone(r).finish && !this.early.awaits(r.id)) return { trip: r.id, name: r.name, ...this.one(t.only), t }; }
    return null;
  }
  /** What a job for one album says about it. */
  private one(album = 0) { return album ? { album, title: this.title(album) } : {}; }
  remove(id: number): void {
    const q = this.list().find((x) => x.id === id);
    this.db.prepare('DELETE FROM asked WHERE id = ?').run(id);
    if (q?.step === 'suggest') this.leave(q.trip!, { state: 'interrupted', error: '', logs: '' });
  }
  /** Leaves a trip's first search until you ask, after you stopped it or it failed. */
  private leave(trip: number, { state, error, logs }: Held): void { if (!stagesDone(getRun(this.db, String(trip))).suggest) finishStage(this.db, trip, 'held', { state, error, logs }); }

  /** Reading photos again needs the originals to itself, and a trip has one last look at a time. */
  private blocked(q: Asked): boolean {
    if (q.step === 'review') { const t = trying(getRun(this.db, String(q.trip))); if (t && (t.only ?? 0) !== q.album) return true; } // another last look at this trip is halfway, and goes on first
    const l = this.lightroom.busy ? this.lightroom.current! : null;
    return q.step === 'prepare' && q.trip !== null && (this.copying.busy || l?.step === 'films' && !l.early && l.trip === q.trip);
  }
  /** Themes you wrote before Claude gave titles get one when the pages start. It is asked for once, so a failure waits for the next start. */
  nameThemes(): void {
    for (const r of this.db.prepare('SELECT * FROM run').all() as Run[]) if (!stagesDone(r).finish && untitled(this.db, r.id).length && !this.list().some((q) => q.step === 'gather' && q.trip === r.id)) this.db.prepare("INSERT INTO asked (step, run_id, name) VALUES ('gather',?,?)").run(r.id, r.name);
  }
  /** Starts the next one, if it can. Called whenever something ends. */
  async next(first?: number): Promise<void> {
    this.alone = (this.db.prepare('SELECT * FROM run ORDER BY id DESC').all() as Run[]).filter((r) => due(this.db, r)).map((r) => ({ trip: r.id, name: r.name }));
    if (this.jobs.busy && !this.working || this.starting || this.hold) return;
    const list = this.list().filter((q) => !q.problem && !(this.spent && q.step !== 'prepare') && !this.blocked(q));
    let q = list.find((x) => x.id === first) ?? list[0];
    if (q?.step === 'suggest' && q.id !== first) q = list.find((x) => x.trip === q!.trip && (x.step === 'gather' || x.step === 'steer')) ?? q;
    const half = q || this.spent ? null : this.halfway();
    if (this.working) { if ((q || half && !half.t.early) && !this.yielding) this.yield(); return; } // this runs again once it has stopped
    if (!q) { if (this.spent) return;
      if (half) { const { t, ...of } = half; setTrying(this.db, of.trip, { ...t, go: true }); this.jobs.start({ step: 'review', ...of, ...(t.early && { early: true }) }); return; }
      const f = this.films(), l = f ? null : this.lastLook(), [a] = this.alone; if (f) this.jobs.start({ step: 'advise', ...f, early: true }); else if (l) this.jobs.start({ step: 'review', ...l, early: true }); else if (a) this.jobs.start({ step: 'suggest', ...a, early: true }); return; }
    // What was true when you asked may not be now.
    const problem = q.step === 'suggest' ? planSuggest(this.db, getRun(this.db, String(q.trip))).problem : q.step === 'review' ? planReview(this.db, getRun(this.db, String(q.trip)), q.album).problem
      : q.trip === null && this.db.prepare('SELECT 1 FROM run WHERE name = ? COLLATE NOCASE').get(q.name) ? `You already have a trip called ${q.name}.` : undefined;
    if (problem) { this.db.prepare('UPDATE asked SET problem = ? WHERE id = ?').run(problem, q.id); return this.next(); }
    let started = false; this.starting = true;
    try {
      if (q.step === 'prepare' && q.trip !== null) { await this.preparer.halt(q.trip); await this.early.halt(q.trip); }
      if (this.jobs.busy || !this.list().some((x) => x.id === q!.id)) { if (this.preparer.hold === q.trip) this.preparer.hold = null; } // something else got in first, or you took it out
      else { this.jobs.start({ step: q.step, trip: q.trip, name: q.name, folder: q.step === 'prepare' ? q.folder : undefined, ...(q.file && { file: q.file, less: !!q.less }), ...this.one(q.album) }); this.remove(q.id); started = true; }
    } finally { this.starting = false; }
    if (!started) await this.next();
  }

  /** Called when a step of this lane ends, before the next one starts. */
  ended(job: Job): void {
    if (job.state === 'paused') this.spent = true;
    // It made way, or the trip is being reset. Otherwise trying again by itself would argue with you, or fail again.
    if (job.step === 'suggest' && job.state !== 'done' && !this.yielding && !this.hold) this.leave(job.trip!, job);
    // The same goes for looking at films. One that ends well but saved nothing would start again and again.
    if (job.step === 'advise' && !this.yielding && !this.hold && job.state !== 'paused' && adviseDue(this.db, getRun(this.db, String(job.trip))).some((a) => a.album === job.album)) this.left.add(job.album!);
    if (job.step === 'review') {
      const t = trying(getRun(this.db, String(job.trip)));
      if (t && job.state === 'done') { job.half = true; setTrying(this.db, job.trip!, { ...t, early: !!job.early }); }
      else if (t && !this.yielding && !this.hold && job.state !== 'paused') setTrying(this.db, job.trip!, null); // it waits for you now
    }
    if (job.step === 'review' && !this.yielding && !this.hold && job.state !== 'paused') { if (job.state === 'done') this.unseen.delete(job.trip!); else this.unseen.add(job.trip!); }
    this.yielding = false; for (const f of this.halted.splice(0)) f();
    // A theme or direction added in its last moments.
    if (job.state === 'done' && job.trip !== null && (job.step === 'gather' && ungathered(this.db, job.trip).length || job.step === 'steer' && unasked(this.db, job.trip).length) && !this.list().some((q) => q.step === job.step && q.trip === job.trip))
      this.db.prepare('INSERT INTO asked (step, run_id, name) VALUES (?,?,?)').run(job.step, job.trip, job.name);
    // Its originals are in the Bin, so there is nothing to read again.
    if (job.step === 'finish' && job.trip != null && stagesDone(getRun(this.db, String(job.trip))).finish) this.db.prepare("DELETE FROM asked WHERE run_id = ? AND step = 'prepare'").run(job.trip);
  }
}
