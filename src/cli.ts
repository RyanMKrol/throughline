import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs, promisify } from 'node:util';
import { backupsOf, backupStage, backupText, planRestore, restoreTrip } from './backup.ts';
import { bool, Claude, obj, PlanLimit } from './claude.ts';
import { config, paths } from './config.ts';
import { finishStage, getRun, openDb, runShots, stagesDone } from './db.ts';
import { exportAlbum } from './export.ts';
import { findLooks } from './looks.ts';
import { boxed, finishTrip, planFinish } from './finish.ts';
import { importAnswers, readAnswers } from './import.ts';
import { Jobs } from './jobs.ts';
import { Log } from './log.ts';
import { n, next, planAdvise, planReview, planCopies, planFilmPreviews, planGather, planLook, planPrepare, planReady, planSteer, planSuggest } from './plans.ts';
import { clearForgotten, planReset, resetTrip } from './reset.ts';
import { serve } from './server.ts';
import { wholeLooks } from './previews.ts';
import { films, inUse, leftovers, tidy } from './stages/films.ts';
import { advise } from './stages/advise.ts';
import { adviseDue } from './tips.ts';
import { ready } from './stages/ready.ts';
import { setTrying, trying } from './review.ts';
import { review } from './stages/review.ts';
import { gather } from './stages/gather.ts';
import { look } from './stages/look.ts';
import { keepUpdated, mayUpdate, supervise } from './update.ts';
import { prepare } from './stages/prepare.ts';
import { steer, suggest } from './stages/suggest.ts';

const HELP = `Finds Instagram album ideas in a folder of holiday photos.

  npm run albums -- <command>

  check <folder>            Look at a folder and test the Claude sign-in. Changes nothing.
  prepare <folder>          Read the photos, make small copies, group near-identical ones. No Claude.
  look                      Claude describes every photo and names the places.
  serve                     Open the pages. Everything can be done from there, new trips included.
  suggest                   Claude learns your taste, then suggests and checks themes for albums.
  gather                    Claude finds every photo that could fit the themes you picked or wrote.
  steer                     Claude looks for more themes in the directions you gave on the Themes page.
  advise                    Claude looks at the film previews, and names films you might have missed.
  review                    Claude has a last look at your finalized albums, with the photos you left out, and says what it would change.
  ready                     Lightroom Classic gets every photo of the trip ready, so films are quick later. No Claude.
  films                     Lightroom Classic puts every film in your pack on three photos of an album. No Claude.
  export                    Copy the photos you chose for each album into folders, with film and edit notes.
  finish                    Move the trip's originals to the Bin. Your decisions and a picture of every photo are kept.
  reset                     Forget a trip, so you can start it again. The originals stay, and a copy of the rest goes to the Bin.
  tidy                      Clear what a stopped job left in the previews catalog in Lightroom Classic. Your own catalog isn't touched.
  backup                    Save everything decided about a trip in one text file, without pictures.
  restore <file> <folder>   Make a trip again from its backup and its photos, as it was.
  status                    Show each trip and what to do next.
  import <file>             Load marks and places you already gave, matched by file name.

  prepare, look, suggest, gather, steer, advise, review, ready, films, export, finish, reset, tidy, backup, restore and import only show their plan until you add --go.

  --go           do it
  --trip <name>  which trip (default: the newest; reset always needs it)
  --album <name> which album, for films and advise
  --whole        for films: the whole album, in the films on your shortlist and the one you chose
  --name <name>  name for a new trip (default: the folder's name, or for restore the name it had)
  --without      for restore: go on without photos of the trip that aren't in the folder
  --sure         for finish: your albums are in Lightroom, and the originals are safe somewhere else
  --albums-too   for finish and reset: move the copied album folders to the Bin as well
  --to <folder>  where export puts albums (default: ~/Pictures/Throughline/<trip>/Albums)
`;
const run = promisify(execFile);
const say = (...lines: string[]) => console.log(lines.join('\n'));

/** Runs the work with a log, and always records how it ended. */
async function logged(command: string, work: (log: Log) => Promise<void>): Promise<void> {
  const log = new Log(command);
  for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => { log.end('interrupted'); say('', `Stopped. Finished work is kept, so the same command carries on from here.\nLogs: ${log.dir}`); process.exit(130); });
  // Started from a page: when the page's server goes, stop too, along with any copy of Claude still running.
  if (process.env.ALBUMS_FROM_PAGE) { process.once('disconnect', () => process.kill(-process.pid, 'SIGINT')); process.channel?.unref(); }
  try {
    await work(log);
    log.end('done');
  } catch (e) {
    const err = e as Error;
    if (err instanceof PlanLimit) { log.end('paused', { why: err.message }); say('', `Paused: your Claude plan's allowance is used up for now (${err.message}).`, 'Finished work is kept. Run the same command again once it resets.'); process.exitCode = 75; }
    else { log.end('stopped', { error: err.message }); say('', `Stopped: ${err.message}`, 'Finished work is kept, so the same command carries on from here.'); process.exitCode = 1; }
  }
  say(`Logs: ${log.dir}`);
}
const spent = (log: Log, c: Claude) => log.event('claude-total', c.used, `${n(c.used.calls, 'call')}, ${n(c.used.cached, 'answer')} reused, ${c.used.tokensIn.toLocaleString('en-GB')} tokens in, ${c.used.tokensOut.toLocaleString('en-GB')} out`);

async function main(): Promise<void> {
  const { values: o, positionals: [command, target, second] } = parseArgs({ allowPositionals: true, options: { go: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, trip: { type: 'string' }, album: { type: 'string' }, name: { type: 'string' }, to: { type: 'string' }, sure: { type: 'boolean' }, whole: { type: 'boolean' }, films: { type: 'string' }, shots: { type: 'string' }, frames: { type: 'string' }, early: { type: 'boolean' }, 'albums-too': { type: 'boolean' }, without: { type: 'boolean' } } });
  if (!command || o.help) return say(HELP);
  if (command === 'serve' && !process.env.ALBUMS_SERVING) return supervise();
  const needs = (what: string) => { if (!target) throw new Error(`Say which ${what}: npm run albums -- ${command} <${what}>`); return target; };
  const plan = (...lines: string[]) => say(...lines, '', 'This is only the plan. Nothing has changed. Add --go to do it.');

  if (command === 'check' || command === 'prepare') {
    const { folder, name: own, lines, problem } = await planPrepare(needs('folder')), name = o.name ?? own;
    if (command === 'prepare') {
      if (!o.go) return plan(...lines, ...(problem ? [problem] : []), `Trip name: ${name}`, 'Would read the photos (never change them), make small copies without location data, group near-identical ones and split the trip into outings.');
      if (problem) throw new Error(problem);
      const db = openDb();
      await logged('prepare', async (log) => { await prepare(db, log, folder, name); });
      return process.exitCode ? undefined : say(`Next: npm run albums -- ${next(db, getRun(db, name)).command}`);
    }
    say(...lines);
    const version = await run(config.claudeBin, ['--version']).then((r) => r.stdout.trim(), () => null);
    if (!version) { process.exitCode = 1; return say('Claude Code was not found. Install it and sign in.'); }
    return logged('check', async (log) => { await new Claude(log).ask({ name: 'sign-in', model: config.claude.strong, effort: 'low', system: 'Answer briefly.', text: `Set ok to true. (${new Date().toISOString()})`, schema: obj({ ok: bool }) }); say(`Claude Code ${version} is signed in and answering.`); });
  }

  const db = openDb();
  if (command === 'restore') {
    if (!target || !second) throw new Error('Say which backup and which folder of photos: npm run albums -- restore <file> <folder>');
    const p = await planRestore(db, target, second, o.name);
    if (p.problem || !o.go) return p.problem ? say(...p.lines, p.problem) : plan(...p.lines, ...(p.missing && !o.without ? ['Add --without to go on without those photos.'] : []));
    return logged('restore', async (log) => { const id = await restoreTrip(db, log, p.file, p.folder, o.name, !!o.without); say('', `${getRun(db, String(id)).name} is back, and matches its backup.`); });
  }
  if (command === 'status') {
    const runs = db.prepare('SELECT name FROM run ORDER BY id DESC').all() as { name: string }[];
    if (!runs.length) return say('No trips yet. Start with: npm run albums -- prepare <folder> --go');
    for (const { name } of runs) { const r = getRun(db, name), done = stagesDone(r), shots = runShots(db, r.id); say(`${r.name}: ${n(shots.length, 'photo')} after grouping, ${shots.filter((s) => s.mark).length} marked`, `  finished: ${Object.entries(done).filter(([k]) => k !== 'held' && k !== 'trying').map(([k, v]) => `${k} (${v.at.slice(0, 16).replace('T', ' ')} UTC)`).join(', ') || 'nothing yet'}`, `  next: ${next(db, r).command}`); }
    return say(`Data: ${config.home}`, `Logs: ${paths.logs()}`);
  }
  if (!['serve', 'look', 'suggest', 'gather', 'steer', 'advise', 'review', 'films', 'ready', 'export', 'finish', 'reset', 'tidy', 'import', 'backup'].includes(command)) throw new Error(`There is no command called "${command}". Run it with --help to see them all.`);
  if (command === 'tidy') {
    if (!leftovers()) return say('Nothing is left in Lightroom.');
    if (!o.go) return plan('Would take the copies a stopped job left out of the previews catalog, and delete them. Lightroom Classic opens in the background if it is closed.');
    if (inUse()) return say('Lightroom is busy with a job, which clears them when it ends.');
    return logged('tidy', (log) => tidy(log));
  }
  if (command === 'serve') {
    const log = new Log('serve'); await clearForgotten(db).catch((e: Error) => log.event('not-cleared', { why: e.message }));
    const jobs = new Jobs(log), copying = new Jobs(log), lightroom = new Jobs(log), seen = { change: 0 }, server = await serve(db, log, config.port, jobs, seen, copying, lightroom);
    say('', `Open http://localhost:${(server.address() as { port: number }).port}`, 'Press Ctrl+C to stop.', `Logs: ${log.dir}`);
    for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => { log.end('stopped'); process.exit(0); });
    const now = (lane: Jobs) => (lane.busy ? lane.current : null);
    keepUpdated(log, () => mayUpdate({ claude: now(jobs), copying: now(copying), lightroom: now(lightroom), up: process.uptime() * 1000, still: Date.now() - seen.change }), () => log.end('done', { why: 'restarting with a new version' }));
    return;
  }
  const r = getRun(db, o.trip);
  if (stagesDone(r).finish && !['backup', 'finish', 'reset'].includes(command)) throw new Error(boxed(r));
  const albumNamed = () => {
    const albums = db.prepare('SELECT p.id, p.title, a.film FROM album a JOIN proposal p ON p.id = a.proposal_id WHERE p.run_id = ? ORDER BY a.id').all(r.id) as { id: number; title: string; film: string }[];
    const a = albums.find((x) => String(x.id) === o.album || x.title.toLowerCase() === o.album?.toLowerCase());
    if (!a) throw new Error(`Say which album with --album. ${albums.length ? `You have: ${albums.map((x) => x.title).join(', ')}` : 'You have none yet.'}`);
    return a;
  };
  if (command === 'backup') {
    if (!o.go) { const t = backupText(db, r.id); return plan(`Would save ${r.name} as one text file (${n(Math.ceil(t.length / 1000), 'KB', 'KB')}) in ${backupsOf(r)}. It was tried just now: the file alone gives back everything decided about the trip.`); }
    return logged('backup', async (log) => { const b = await backupStage(db, log, r); say('', b.fresh ? `Saved: ${b.file}` : `Nothing changed since the last one: ${b.file}`); });
  }
  if (command === 'import') {
    const answers = readAnswers(JSON.parse(readFileSync(needs('file'), 'utf8')));
    if (!o.go) return plan(`Would load ${n(Object.keys(answers.marks).length, 'mark')} and ${n(answers.places.length, 'place')} into ${r.name}. Existing marks on the same photos are replaced, and so are its outings.`);
    return logged('import', (log) => log.stage('import', async () => { const x = importAnswers(db, r.id, answers); log.event('imported', x); }));
  }
  if (command === 'films') {
    const a = albumNamed(), only = o.whole ? o.films?.split(',') ?? wholeLooks(db, a.id, a.film) : undefined;
    if (!o.go) { const p = await planFilmPreviews(db, r, a.id, only); return plan(...p.lines, ...(p.problem ? [p.problem] : [])); }
    return logged('films', (log) => films(db, log, r.id, a.id, undefined, only, o.early, o.shots?.split(',').map(Number), o.frames?.split(','))); // shots: photos the last look brings up. early: the pages started it before the owner asked
  }
  if (command === 'ready') {
    const p = planReady(db, r);
    if (p.problem) return say(p.problem);
    return o.go ? logged('ready', (log) => ready(db, log, r.id)) : plan(...p.lines);
  }
  if (command === 'finish') {
    const p = await planFinish(db, r);
    if (p.problem || !o.go) return p.problem ? say(...p.lines, p.problem) : plan(...p.lines, 'It also needs --sure, which says the albums you want are in Lightroom and the originals are safe somewhere else.');
    if (!o.sure) throw new Error('Add --sure once the albums you want are in Lightroom and the originals are safe somewhere else, such as Photos.');
    return logged('finish', (log) => finishTrip(db, log, r.id, !!o['albums-too']));
  }
  if (command === 'reset') {
    if (!o.trip) throw new Error('Say which trip to reset with --trip.');
    const p = await planReset(db, r);
    if (!o.go) return plan(...p.lines, ...(p.albums.length ? [`Its copied album folders stay, unless you add --albums-too: ${p.albums.join(', ')}`] : []));
    return logged('reset', (log) => resetTrip(db, log, r.id, !!o['albums-too']));
  }
  if (command === 'export') {
    const { home, albums, lines, problem } = await planCopies(db, r, o.to, o.album ? albumNamed().id : undefined);
    if (problem) return say(problem);
    if (!o.go) return plan(...lines);
    return logged('export', async (log) => {
      const failed: string[] = [], looks = await findLooks();
      // One album's missing photo shouldn't hold up the others.
      for (const a of albums) await log.stage(`export ${a.title}`, () => exportAlbum(log, r, a, looks)).catch((e) => { failed.push(`${a.title}: ${e.message}`); });
      if (failed.length) throw new Error(`${failed.length} of ${albums.length} albums were not exported. ${failed.join(' ')}`);
      finishStage(db, r.id, 'export', { albums: albums.length, home });
      say('', `Your albums are in ${home}`);
    });
  }
  const adviseAll: typeof look = async (db, log, claude, run) => { const only = o.album ? albumNamed().id : 0; for (const { album } of adviseDue(db, r)) if (!only || album === only) await advise(db, log, claude, run, album); };
  // The pages give the photos to Lightroom's own lane, and start this again after. In Terminal it does that itself.
  const lastLook: typeof look = async (db, log, claude, run) => {
    const only = o.album ? albumNamed().id : 0; await review(db, log, claude, run, only);
    for (let t = trying(getRun(db, String(run))); t && !process.env.ALBUMS_FROM_PAGE; t = trying(getRun(db, String(run)))) {
      for (const w of t.wants) await films(db, log, run, w.album, undefined, [w.look], true, w.shots, w.frames).catch((e: Error) => log.event('not-in-film', { why: e.message }));
      setTrying(db, run, { ...t, go: true }); await review(db, log, claude, run, only);
    }
  };
  type Asks = 'look' | 'suggest' | 'gather' | 'steer' | 'advise' | 'review';
  const work = { look, suggest, gather, steer, advise: adviseAll, review: lastLook }[command as Asks], p = { look: planLook, suggest: planSuggest, gather: planGather, steer: planSteer, advise: planAdvise, review: (d: typeof db, x: typeof r) => planReview(d, x, o.album ? albumNamed().id : 0) }[command as Asks](db, r);
  if (p.problem) return say(p.problem);
  if (!o.go) return plan(`Trip: ${r.name}`, ...p.lines);
  await logged(command, async (log) => { const c = new Claude(log); try { await work(db, log, c, r.id); } finally { spent(log, c); } });
  if (!process.exitCode) say(`Next: npm run albums -- ${next(db, getRun(db, String(r.id))).command}`);
}

main().catch((e) => { console.error((e as Error).message); process.exitCode = 1; });
