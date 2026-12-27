import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.ts';
import type { Job } from './jobs.ts';
import type { Log } from './log.ts';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** The pages stop with this code when a new version is in place, and are started again. */
const RESTART = 64;
type Run = (cmd: string, ...args: string[]) => Promise<string>;
const runIn = (cwd: string): Run => (cmd, ...args) => new Promise((ok, no) => execFile(cmd, args, { cwd, timeout: 180_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -oBatchMode=yes' } }, (e, out, err) => (e ? no(new Error(err.trim() || e.message)) : ok(out.trim()))));

/** Changes when the page's own files do, so an open page knows to load again. */
export function pageVersion(dir = join(ROOT, 'src', 'web')): string {
  const hash = createHash('sha256');
  for (const f of readdirSync(dir).sort()) hash.update(readFileSync(join(dir, f)));
  return hash.digest('hex').slice(0, 12);
}

/**
 * Brings this copy up to date with main on GitHub. It only ever moves forward, and leaves a copy alone
 * that is on another branch or has changes of its own. Says what the change needs: nothing, a page reload or a restart.
 */
export async function update(root = ROOT, skip = '', run = runIn(root)): Promise<'none' | 'page' | 'restart'> {
  if (await run('git', 'rev-parse', '--abbrev-ref', 'HEAD') !== 'main' || await run('git', 'status', '--porcelain', '--untracked-files=no')) return 'none';
  await run('git', 'fetch', '--quiet', 'origin', 'main');
  const old = await run('git', 'rev-parse', 'HEAD'), latest = await run('git', 'rev-parse', 'origin/main');
  if (old === latest || latest === skip || await run('git', 'merge-base', old, latest) !== old) return 'none';
  const files = (await run('git', 'diff', '--name-only', old, latest)).split('\n');
  await run('git', 'merge', '--quiet', '--ff-only', latest);
  if (files.includes('package-lock.json')) {
    try { await run('npm', 'install', '--no-audit', '--no-fund'); } catch (e) { await run('git', 'reset', '--quiet', '--keep', old); throw e; }
  }
  return files.some((f) => /^(src|package)/.test(f) && !f.startsWith('src/web/')) ? 'restart' : 'page';
}

/** Updating by itself runs whatever is newest on GitHub, so each copy has to ask for it: `git config albums.autoupdate true`. */
export const updatesItself = (root = ROOT, run = runIn(root)): Promise<boolean> => run('git', 'config', '--type=bool', '--get', 'albums.autoupdate').then((v) => v === 'true', () => false);

/**
 * Whether an update may restart the pages now. Film previews and getting photos ready don't hold it up: there is often no gap between
 * them for hours, their pictures are kept, and the queue is in the database, so they carry on after it. Each restart costs Lightroom a
 * little, so while it works they are `updateGapMs` apart, and changes that land together go in together. Everything else is finished first.
 * `up` is how long the pages have been running, and `still` how long since the last change on a page.
 */
export function mayUpdate({ claude, copying, lightroom, up, still }: { claude: Pick<Job, 'early'> | null; copying: object | null; lightroom: Pick<Job, 'step'> | null; up: number; still: number }): boolean {
  if ((claude && !claude.early) || copying || still <= 20_000) return false;
  return !lightroom || (lightroom.step !== 'tidy' && up >= config.updateGapMs);
}

/** Looks for a new version now and then, while nothing is running and nobody is in the middle of something. */
export function keepUpdated(log: Log, quiet: () => boolean, stop: () => void, every = 120_000): void {
  let last = '';
  const look = async () => {
    if (quiet() && await updatesItself()) {
      try {
        const need = await update(ROOT, process.env.ALBUMS_SKIP);
        if (need !== 'none') log.event('updated', { needs: need });
        // A step can start while the update downloads. The new version then waits for it.
        if (need === 'restart') return restart();
        last = '';
      } catch (e) { const why = (e as Error).message; if (why !== last) log.event('update-failed', { error: last = why }); }
    }
    setTimeout(look, every).unref();
  };
  const restart = () => { if (!quiet()) return void setTimeout(restart, 5_000).unref(); stop(); process.exit(RESTART); };
  setTimeout(look, 5_000).unref();
}

/** Runs the pages, and starts them again after an update. A new version that won't start is taken back. */
export function supervise(): void {
  const git = runIn(ROOT);
  let skip = '', before = '', updated = false;
  const start = async () => {
    const head = await git('git', 'rev-parse', 'HEAD').catch(() => ''), began = Date.now();
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'serve'], { cwd: ROOT, env: { ...process.env, ALBUMS_SERVING: '1', ALBUMS_SKIP: skip }, stdio: 'inherit' });
    current = child;
    child.on('exit', async (code) => {
      if (code === RESTART) { before = head; updated = true; return start(); }
      if (updated && code && Date.now() - began < 15_000 && before) {
        console.log('The new version did not start, so the one before it is back.');
        skip = head; updated = false;
        await git('git', 'reset', '--quiet', '--keep', before); await git('npm', 'install', '--no-audit', '--no-fund').catch(() => {});
        return start();
      }
      process.exit(code ?? 1);
    });
  };
  let current: ReturnType<typeof spawn> | undefined;
  process.on('SIGINT', () => { /* Ctrl+C reaches the pages too; wait for them to finish */ });
  for (const s of ['SIGTERM', 'SIGHUP'] as const) process.on(s, () => current?.kill('SIGTERM'));
  void start();
}
