import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from './config.ts';
import type { Log } from './log.ts';
import { Refused } from './picker.ts';
import type { Step } from './plans.ts';

export interface Job {
  step: Step | 'tidy'; trip: number | null; name: string; folder: string | null; album?: number; title?: string; kind?: 'three' | 'whole' | 'ideas'; looks?: string[]; half?: boolean; albumsToo?: boolean; early?: boolean; before?: boolean; shots?: number[]; frames?: string[]; films?: number; photos?: number; file?: string; less?: boolean; // file is the backup a trip is brought back from, and less that some of its photos may be missing; early is for previews nobody asked for yet, before says it was early until they were asked for, films and photos are how many it works on, and shots the photos those go on; album is the theme's number, title its title; looks are the films for a whole album, or the one for photos the last look brings up (kind ideas); half says that a last look ended to wait for those, and carries on after
  state: 'running' | 'done' | 'paused' | 'stopped' | 'interrupted';
  stage: string; done: number; total: number; started: string; error: string; logs: string;
  since?: number; from?: number; // when this stage first said how far it was, and how far that was. The pages work out from these how long is left
}
const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * Runs a step for the pages, one at a time. It is the same command you would type in Terminal, in a process
 * of its own, so it keeps its own log and a crash can't take the pages down. It ends when the pages do.
 */
export class Jobs {
  current: Job | null = null;
  /** The one before it. When one follows straight after another, this is how the pages learn how it ended. */
  last: Job | null = null;
  private child: ChildProcess | null = null;
  private stopping: ChildProcess | null = null;
  /** Called after a step ends, once another could start. */
  onEnd: (job: Job) => void = () => {};
  constructor(private log: Log) {}

  start(what: { step: Job['step']; trip: number | null; name: string; folder?: string; album?: number; title?: string; kind?: Job['kind']; looks?: string[]; albumsToo?: boolean; early?: boolean; shots?: number[]; frames?: string[]; file?: string; less?: boolean }): Job {
    if (this.child) throw new Refused(`Wait for ${this.current!.name} to finish first, or stop it.`);
    const args = what.file ? ['restore', what.file, what.folder!, `--name=${what.name}`, ...(what.less ? ['--without'] : [])] : what.step === 'prepare' ? ['prepare', what.folder!, `--name=${what.name}`] : what.step === 'tidy' ? ['tidy'] : [what.step, `--trip=${what.trip}`, ...(what.album ? [`--album=${what.album}`] : []), ...(what.looks ? ['--whole', `--films=${what.looks.join(',')}`] : []), ...(what.kind === 'ideas' ? [`--shots=${what.shots!.join(',')}`, ...(what.frames?.length ? [`--frames=${what.frames.join(',')}`] : [])] : []), ...(what.early ? ['--early'] : []), ...(what.step === 'finish' ? ['--sure'] : []), ...(what.albumsToo ? ['--albums-too'] : [])];
    this.last = this.current;
    const job: Job = this.current = { ...what, folder: what.folder ?? null, state: 'running', stage: 'starting', done: 0, total: 0, started: new Date().toISOString(), error: '', logs: '' };
    const child = this.child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args, '--go'], { cwd: ROOT, env: { ...process.env, ALBUMS_FROM_PAGE: '1' }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], detached: true });
    this.log.event('job-start', { step: what.step, trip: what.name, pid: child.pid });
    let stderr = '', how = '';
    child.stderr!.setEncoding('utf8').on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    child.on('message', (m: any) => {
      if (m.event === 'run-start') job.logs = m.dir;
      else if (m.event === 'stage-start') Object.assign(job, { stage: m.stage, done: 0, total: 0, since: undefined, from: undefined });
      else if (m.event === 'step') Object.assign(job, job.since === undefined && { since: Date.now(), from: m.done }) && Object.assign(job, { done: m.done, total: m.total, films: m.films, photos: m.photos });
      else if (m.event === 'run-end') { how = m.how; job.error = m.error ?? m.why ?? ''; }
    });
    const ended = (code: number | null) => {
      if (this.child !== child) return;
      this.child = null;
      job.state = code === 0 ? 'done' : code === 75 || how === 'paused' ? 'paused' : code === 130 || code === null || how === 'interrupted' ? 'interrupted' : 'stopped';
      if (job.state === 'stopped') job.error ||= stderr.trim() || `It ended with code ${code}.`;
      this.log.event('job-end', { step: job.step, trip: job.name, how: job.state, error: job.error || undefined, logs: job.logs });
      this.onEnd(job);
    };
    child.on('error', (e) => { stderr = e.message; ended(1); });
    child.on('close', ended);
    return job;
  }

  get busy(): boolean { return !!this.child; }

  /** Stops the step and any copy of Claude it started. Finished work is kept. */
  stop(): void {
    if (!this.child?.pid) throw new Refused('Nothing is running.');
    if (this.stopping === this.child) return; // a second one would cut its tidying short
    this.stopping = this.child;
    process.kill(-this.child.pid, 'SIGINT');
  }
}

/** Opens a folder in Finder. Swapped out in tests. */
export const finder = {
  can: process.platform === 'darwin',
  open: (dir: string) => new Promise<void>((ok, no) => execFile('open', [dir], (e) => (e ? no(new Refused('Finder could not open that folder. It may have been moved.')) : ok()))),
  /** The Lightroom that syncs to an iPad, not Classic. */
  lightroom: () => new Promise<void>((ok, no) => execFile('open', ['-b', 'com.adobe.lightroomCC'], (e) => (e ? no(new Refused("Lightroom isn't on this Mac. It comes with your Adobe plan, in the Creative Cloud app.")) : ok()))),
};

let choosing = false;
/** The Mac's own window to choose a folder, or a backup. A web page can't learn where one is, but this can. Null when cancelled. */
export async function chooseFolder(backup = false): Promise<string | null> {
  if (process.platform !== 'darwin') throw new Refused('Type or paste the folder instead.');
  if (choosing) throw new Refused('The folder window is already open. It may be behind this one.');
  choosing = true;
  try {
    return await new Promise((ok, no) => execFile('osascript', ['-e', 'activate', '-e', `POSIX path of (choose ${backup ? 'file with prompt "Choose a Throughline backup" of type {"json", "public.json"}' : 'folder with prompt "Choose a folder of photos"'}${existsSync(config.folder) ? ' default location ((POSIX file (system attribute "ALBUMS_START")) as alias)' : ''})`], { env: { ...process.env, ALBUMS_START: config.folder } }, (e, out, err) =>
      (!e ? ok(out.trim().replace(/(.)\/$/, '$1')) : /-128/.test(err) ? ok(null) : no(new Refused('The folder window could not be opened. Type or paste the folder instead.')))));
  } finally { choosing = false; }
}
