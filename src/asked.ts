import { getRun, stagesDone, type Db } from './db.ts';
import type { Early } from './early.ts';
import { unasked } from './ideas.ts';
import type { Job, Jobs } from './jobs.ts';
import { ungathered } from './picker.ts';
import { planSuggest } from './plans.ts';
import type { Preparer } from './ready.ts';
import { Refused } from './refused.ts';

/** The steps that can wait for their turn. Finishing or resetting a trip can't: those put things in the Bin, so they only happen while you are there. */
export const WAITS = ['prepare', 'look', 'suggest', 'gather', 'steer'] as const;
export type Waits = (typeof WAITS)[number];
export interface Asked { id: number; step: Waits; trip: number | null; name: string; folder: string; problem: string; about: string[] } // trip is null for a new trip; about is the themes or directions it is for

/**
 * What you asked for in Claude's lane while something else was running there: Claude's steps, and reading photos. They run in the
 * order you asked, but photos and themes in your own words go before a trip's long search. Kept in the database, so a restart loses nothing.
 */
export class AskedQueue {
  /** Claude's allowance ran out. Claude's steps wait until you start one, because trying again by itself would do nothing. */
  spent = false;
  /** Nothing starts while a trip is being stopped, so that its reset gets the turn. */
  hold = false;
  private starting = false;
  constructor(private db: Db, private jobs: Jobs, private lightroom: Jobs, private copying: Jobs, private preparer: Preparer, private early: Early) {}

  get state() { return { items: this.list(), spent: this.spent }; }
  list(): Asked[] {
    const rows = this.db.prepare('SELECT q.id, q.step, q.run_id trip, COALESCE(r.name, q.name) name, q.folder, q.problem FROM asked q LEFT JOIN run r ON r.id = q.run_id ORDER BY q.id').all() as Omit<Asked, 'about'>[];
    return rows.flatMap((q) => {
      const about = q.step === 'gather' ? ungathered(this.db, q.trip!).map((x) => x.title) : q.step === 'steer' ? unasked(this.db, q.trip!).map((x) => x.text) : [];
      return (q.step === 'gather' || q.step === 'steer') && !about.length ? [] : [{ ...q, about }]; // the theme was put away, or its photos are found
    });
  }
  private doing(step: Waits, trip: number | null): boolean { const j = this.jobs.current; return this.jobs.busy && j!.step === step && j!.trip === trip && trip !== null; }

  /** Starts it, or puts it at the end when something is running. */
  async ask(step: Waits, trip: number | null, name: string, folder = ''): Promise<void> {
    const now = this.jobs.busy ? this.jobs.current! : null;
    if (this.doing(step, trip)) { if (step === 'gather' || step === 'steer') return; throw new Refused(`Wait for ${name} to finish first, or stop it.`); } // those two take up what is added
    if (trip !== null && now?.step === 'finish' && now.trip === trip) throw new Refused(`Wait for ${name} to finish first.`);
    if (trip === null && now?.step === 'prepare' && now.name.toLowerCase() === name.toLowerCase()) throw new Refused(`A trip called ${name} is being read now. Choose another name.`);
    const was = this.list().find((q) => q.step === step && q.trip === trip && (trip !== null || q.name.toLowerCase() === name.toLowerCase()));
    if (was && trip === null) throw new Refused(`A trip called ${name} is already waiting to be read. Choose another name.`);
    if (!was) this.db.prepare('DELETE FROM asked WHERE step = ? AND run_id = ?').run(step, trip); // one that had nothing left to do
    const id = was?.id ?? Number(this.db.prepare('INSERT INTO asked (step, run_id, name, folder) VALUES (?,?,?,?)').run(step, trip, name, folder).lastInsertRowid);
    await this.go(id);
  }
  /** Starts this one ahead of the others when nothing is running, also after a problem or once the allowance is back. */
  async go(id: number): Promise<void> {
    this.db.prepare("UPDATE asked SET problem = '' WHERE id = ?").run(id);
    if (this.list().find((q) => q.id === id)?.step !== 'prepare') this.spent = false;
    await this.next(id);
  }
  remove(id: number): void { this.db.prepare('DELETE FROM asked WHERE id = ?').run(id); }

  /** Reading photos again needs the originals to itself. */
  private blocked(q: Asked): boolean {
    const l = this.lightroom.busy ? this.lightroom.current! : null;
    return q.step === 'prepare' && q.trip !== null && (this.copying.busy || l?.step === 'films' && !l.early && l.trip === q.trip);
  }
  /** Starts the next one, if it can. Called whenever something ends. */
  async next(first?: number): Promise<void> {
    if (this.jobs.busy || this.starting || this.hold) return;
    const list = this.list().filter((q) => !q.problem && !(this.spent && q.step !== 'prepare') && !this.blocked(q));
    let q = list.find((x) => x.id === first) ?? list[0];
    if (q?.step === 'suggest' && q.id !== first) q = list.find((x) => x.trip === q!.trip && (x.step === 'gather' || x.step === 'steer')) ?? q;
    if (!q) return;
    // What was true when you asked may not be now.
    const problem = q.step === 'suggest' ? planSuggest(this.db, getRun(this.db, String(q.trip))).problem
      : q.trip === null && this.db.prepare('SELECT 1 FROM run WHERE name = ? COLLATE NOCASE').get(q.name) ? `You already have a trip called ${q.name}.` : undefined;
    if (problem) { this.db.prepare('UPDATE asked SET problem = ? WHERE id = ?').run(problem, q.id); return this.next(); }
    let started = false; this.starting = true;
    try {
      if (q.step === 'prepare' && q.trip !== null) { await this.preparer.halt(q.trip); await this.early.halt(q.trip); }
      if (this.jobs.busy || !this.list().some((x) => x.id === q!.id)) { if (this.preparer.hold === q.trip) this.preparer.hold = null; } // something else got in first, or you took it out
      else { this.jobs.start({ step: q.step, trip: q.trip, name: q.name, folder: q.step === 'prepare' ? q.folder : undefined }); this.remove(q.id); started = true; }
    } finally { this.starting = false; }
    if (!started) await this.next();
  }

  /** Called when a step of this lane ends, before the next one starts. */
  ended(job: Job): void {
    if (job.state === 'paused') this.spent = true;
    // A theme or direction added in its last moments.
    if (job.state === 'done' && job.trip !== null && (job.step === 'gather' && ungathered(this.db, job.trip).length || job.step === 'steer' && unasked(this.db, job.trip).length) && !this.list().some((q) => q.step === job.step && q.trip === job.trip))
      this.db.prepare('INSERT INTO asked (step, run_id, name) VALUES (?,?,?)').run(job.step, job.trip, job.name);
    // Its originals are in the Bin, so there is nothing to read again.
    if (job.step === 'finish' && job.trip != null && stagesDone(getRun(this.db, String(job.trip))).finish) this.db.prepare("DELETE FROM asked WHERE run_id = ? AND step = 'prepare'").run(job.trip);
  }
}
