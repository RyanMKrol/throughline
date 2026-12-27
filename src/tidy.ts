import type { Job, Jobs } from './jobs.ts';
import { isSetUp } from './previews.ts';
import { answering, inUse, leftovers } from './stages/films.ts';

const TRIES = 3;

/**
 * Clears what a stopped job left in Lightroom, once Lightroom has nothing else to do. A job that is stopped ends at once, and the next one
 * clears up after it. This is for when no next one comes: the trip was reset or finished, or you paused the work.
 */
export class Tidier {
  /** A trip has ended, so Lightroom may be opened for this, once. Otherwise it waits until you have it open. */
  private owed = false; private tries = 0; private again = 0; private timer?: NodeJS.Timeout;
  constructor(private lightroom: Jobs, private retryMs = 300_000, private lookMs = 60_000) {}

  get working(): boolean { return this.lightroom.busy && this.lightroom.current?.step === 'tidy'; }
  /** A trip was reset or finished: nothing of it may stay in Lightroom. */
  owe(): void { this.owed = true; this.tries = 0; this.again = 0; }

  /** Called whenever Lightroom may have become free, after everything else had its chance to start. */
  next(): void {
    clearTimeout(this.timer);
    if (this.lightroom.busy || !isSetUp()) return; // this runs again once it is free
    if (!leftovers()) { this.owed = false; return; }
    if (this.tries >= TRIES) return;
    if (Date.now() < this.again || inUse() || !(this.owed || answering())) { this.timer = setTimeout(() => this.next(), this.lookMs); this.timer.unref(); return; }
    this.lightroom.start({ step: 'tidy', trip: null, name: 'the tidying up in Lightroom' });
  }

  ended(job: Job): void {
    if (job.step !== 'tidy') { if (job.state === 'done') this.tries = 0; return; }
    this.owed = false;
    if (job.state === 'done') this.tries = 0; else { this.tries++; this.again = Date.now() + this.retryMs * this.tries; }
  }
}
