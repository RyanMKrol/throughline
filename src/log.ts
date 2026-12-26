import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './config.ts';

type Fields = Record<string, unknown>;
/** When a page started this run, tell it what is happening. */
const tell = (m: Fields) => { if (process.env.ALBUMS_FROM_PAGE && process.connected) process.send!(m, () => { /* the page has gone; the log is still kept */ }); };

/**
 * One folder per command run, kept afterwards:
 *   journal.jsonl  one JSON object per event
 *   run.log        what the screen showed
 */
export class Log {
  readonly dir: string;
  private ended = false;

  constructor(command: string, private quiet = false) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    this.dir = join(paths.logs(), `${stamp}-${command}-${process.pid}`);
    mkdirSync(this.dir, { recursive: true });
    this.event('run-start', { command, pid: process.pid });
    tell({ event: 'run-start', dir: this.dir });
  }

  event(event: string, fields: Fields = {}, say?: string): void {
    const at = new Date().toISOString();
    appendFileSync(join(this.dir, 'journal.jsonl'), JSON.stringify({ at, event, ...fields }) + '\n');
    if (event === 'stage-start' || event === 'run-end') tell({ event, ...fields });
    const detail = say ?? Object.entries(fields).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' ');
    const line = `${at.slice(11, 19)} ${event.padEnd(13)} ${detail}`;
    appendFileSync(join(this.dir, 'run.log'), line + '\n');
    if (!this.quiet) console.log(line);
  }

  /** Runs one named stage: logs start, finish or failure with timing, and progress on long ones. */
  async stage<T>(name: string, work: (progress: (done: number, total: number, of?: { films: number; photos: number }) => void) => Promise<T>): Promise<T> {
    const t = Date.now();
    let latest = '';
    const secs = () => Math.round((Date.now() - t) / 100) / 10;
    this.event('stage-start', { stage: name });
    const tick = setInterval(() => this.event('progress', { stage: name, done: latest || 'working', secs: secs() }), 60_000);
    try {
      const out = await work((done, total, of) => { latest = `${done}/${total}`; tell({ event: 'step', done, total, ...of }); });
      this.event('stage-finish', { stage: name, secs: secs() });
      return out;
    } catch (e) {
      this.event('stage-fail', { stage: name, secs: secs(), error: (e as Error).message });
      throw e;
    } finally {
      clearInterval(tick);
    }
  }

  /** Records how the run ended, once: the first ending is the real one. */
  end(how: 'done' | 'paused' | 'stopped' | 'interrupted' | 'crashed', fields: Fields = {}): void {
    if (this.ended) return;
    this.ended = true;
    this.event('run-end', { how, ...fields });
  }
}

/** Runs jobs a few at a time. On a failure no new job starts, and the first error is the one thrown. */
export async function pool<T, R>(items: T[], size: number, work: (item: T, index: number) => Promise<R>, onDone?: (done: number) => void): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0, done = 0, failed = false, first: unknown;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        out[i] = await work(items[i], i);
        onDone?.(++done);
      } catch (e) {
        if (!failed) { failed = true; first = e; }
      }
    }
  }));
  if (failed) throw first;
  return out;
}
