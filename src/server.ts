import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { config, paths } from './config.ts';
import { getRun, runShots, stagesDone, type Db, type Run } from './db.ts';
import { filmPack } from './films.ts';
import { Gazetteer } from './gazetteer.ts';
import { chooseFolder, finder, Jobs } from './jobs.ts';
import { previewPath, writeAtomic } from './images.ts';
import type { Log } from './log.ts';
import { setStartAtLogin, startsAtLogin } from './login.ts';
import { copies, homeOf } from './export.ts';
import { Chat } from './chat.ts';
import { Posts } from './post.ts';
import { Claude } from './claude.ts';
import { backupFor, backupsOf, planRestore, saveBackup } from './backup.ts';
import { AskedQueue, WAITS, type Waits } from './asked.ts';
import { Early } from './early.ts';
import { boxed, planFinish, returned } from './finish.ts';
import { addDirection, addTheme, compare, directions, gate, renameTheme, reopen, settle, shortlisted, unasked } from './ideas.ts';
import { markingOrder } from './marking.ts';
import { act, pickerState, Refused, rev, setFrame, setVerdict, Stale, ungathered } from './picker.ts';
import { editPlace, readOutings } from './places.ts';
import { folderPath, makePlace, next, planCopies, planFilmPreviews, planAdvise, planGather, planReview, planSteer, planLook, planPrepare, planReady, planSuggest, STEPS, type Step } from './plans.ts';
import { filmed, filmPath, isSetUp, lookNamed, keepFilm, looksFound, setFilmPhotos } from './previews.ts';
import { FilmQueue } from './queue.ts';
import { planReset } from './reset.ts';
import { closeReview, moreLike, pickedFor, putLast, reviewState, turnDown } from './review.ts';
import { Preparer, readySecs } from './ready.ts';
import { when } from './stages/look.ts';
import { showTips } from './tips.ts';
import { Tidier } from './tidy.ts';
import { pageVersion } from './update.ts';

const FILES: Record<string, [string, string]> = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'], '/headline.woff2': ['headline.woff2', 'font/woff2'], '/icon.svg': ['icon.svg', 'image/svg+xml'], '/touch-icon.png': ['touch-icon.png', 'image/png'] };
const SIZES = [360, 900, config.prepare.previewPx];

/** What a trip whose originals went to the Bin still answers to: showing its folders, saving a backup, and the two ways back. Everything else about it is over. */
const BOXED = ['open', 'backup', 'prepare', 'reset'];

/** The pages. Answers only to this Mac, and only to requests its own pages make. */
export function serve(db: Db, log: Log, port: number = config.port, jobs = new Jobs(log), seen = { change: 0 }, copying = new Jobs(log), lightroom = new Jobs(log), claude: Pick<Claude, 'ask'> = new Claude(log)): Promise<Server> {
  // The chat only reads, so it answers beside everything else and has no place in any queue.
  const chat = new Chat(db, claude), posts = new Posts(db, claude); // so do drafts of posts
  // Lightroom's work and Claude's use nothing of each other's, so they run side by side.
  // Copying an album out is quick and only reads the originals, so it has a place of its own and never waits for Lightroom or Claude.
  const names = new Gazetteer(log);
  const queue = new FilmQueue(db, lightroom), preparer = new Preparer(db, lightroom, queue), early = new Early(db, lightroom, queue, preparer), tidier = new Tidier(lightroom);
  // What you asked for in Claude's lane while it was busy. Picking or writing a theme, or giving a direction, asks for its photos or themes too.
  const asked = new AskedQueue(db, jobs, lightroom, copying, preparer, early);
  const wake = () => void asked.next().catch((e: Error) => log.event('page-error', { url: 'what waits for Claude', error: e.message }));
  /** What a theme or direction needs from Claude. It is saved either way, so a refusal here is no reason to say it failed. */
  const also = (step: Waits, run: Run) => asked.ask(step, run.id, run.name).catch((e: Error) => { if (!(e instanceof Refused)) throw e; });
  // Three lanes run side by side: Claude, Lightroom and copying. In Lightroom's, what you asked for goes first, then previews for picked themes, then getting photos ready.
  /** The trip being reset, from the moment you press it. Nothing else can be done to it. */
  let leaving: number | null = null;
  const waiting: { lane: Jobs; go: () => void }[] = [], over = (lane: Jobs) => { for (const w of waiting.splice(0)) if (w.lane === lane) w.go(); else waiting.push(w); };
  /** Stops what this lane is doing for a trip. Resolves once it has let go. */
  const halt = async (lane: Jobs, trip: number) => { if (!lane.busy || lane.current!.trip !== trip) return; const gone = new Promise<void>((go) => waiting.push({ lane, go })); lane.stop(); await gone; };
  /** Stops and takes out everything that runs or waits for a trip, then resets it. */
  async function reset(run: Run, albumsToo: boolean) {
    const now = jobs.busy ? jobs.current! : null;
    if (now && !now.early && (now.trip !== run.id || now.step === 'finish')) throw new Refused(`Wait for ${now.name} to finish first, or stop it.`);
    if (copying.busy && copying.current!.trip === run.id) throw new Refused('Wait until the album being copied is finished.');
    leaving = preparer.hold = run.id; asked.hold = true;
    try {
      db.prepare('DELETE FROM asked WHERE run_id = ?').run(run.id);
      db.prepare('DELETE FROM film_queue WHERE proposal_id IN (SELECT id FROM proposal WHERE run_id = ?)').run(run.id);
      await asked.makeWay(); await Promise.all([chat.stop(run.id), posts.stop(run.id), halt(jobs, run.id), halt(lightroom, run.id)]);
      preparer.hold = run.id; // a step that was just about to start may have let go of it
      return jobs.start({ step: 'reset', trip: run.id, name: run.name, albumsToo });
    } catch (e) { leaving = preparer.hold = null; background(); throw e; } finally { asked.hold = false; if (!jobs.busy) wake(); }
  }
  /** What Lightroom and copying are doing for a theme goes by the title it has now, also when Claude has just given it one. */
  function retitled() {
    for (const j of [jobs.current, lightroom.current, lightroom.last, copying.current, copying.last]) if (j?.album && j.title) j.title = (db.prepare('SELECT title FROM proposal WHERE id = ?').get(j.album) as { title: string } | undefined)?.title ?? j.title;
  }
  /** A page may still ask about a trip that has just been reset. */
  const known = (trip: string | null) => (trip && db.prepare('SELECT 1 FROM run WHERE id = ?').get(Number(trip)) ? Number(trip) : undefined);
  const background = preparer.wake = () => { early.next(); preparer.next(); tidier.next(); };
  lightroom.onEnd = (job) => { tidier.ended(job); queue.ended(job); preparer.ended(job); early.ended(job); early.shortlists(); queue.next(); background(); wake(); over(lightroom); };
  copying.onEnd = () => wake();
  jobs.onEnd = (job) => {
    if (job.step === 'reset') leaving = null;
    if (['finish', 'reset'].includes(job.step) && job.state === 'done') tidier.owe();
    if (['prepare', 'finish', 'reset'].includes(job.step) && leaving === null) { preparer.hold = null; background(); }
    // As soon as a trip's photos are read, Lightroom starts on them in the background.
    if (job.step === 'prepare' && job.state === 'done') { const run = getRun(db, job.trip === null ? job.name : String(job.trip)); if (isSetUp() && !job.file) preparer.set(run.id, true); } // one that was brought back has its own say in that
    if (job.step === 'gather') retitled(), background(); // there may be photos to stand in now
    asked.ended(job); if (job.step === 'review') background(); // it may wait for photos in a film now, or have ideas to show in one
    wake(); over(jobs);
  };
  /** How many seconds Lightroom takes for a film on one photo, and to get a photo ready. */
  const secs = () => ({ picture: Number((db.prepare("SELECT value FROM meta WHERE key = 'film-secs'").get() as { value: string } | undefined)?.value ?? 0.63), photo: readySecs(db) });
  /** Lightroom's part of what the pages show: film previews being made, what waits, and the photos being got ready. */
  const films = (trip?: number) => ({ filming: lightroom.current?.step === 'films' ? lightroom.current : null, queue: { ...queue.state, early: early.state, ready: preparer.state(trip), asked: asked.state, tidying: tidier.working, writing: posts.writing, secs: secs(), looks: looksFound(db).length } });
  const server = createServer(async (req, res) => {
    const send = (code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    try {
      const own = (server.address() as { port: number }).port, at = [`http://127.0.0.1:${own}`, `http://localhost:${own}`, ...(config.address ? [new URL(config.address).origin] : [])];
      // A website you visit could point its own name at this Mac. Checking the name it asked for stops that.
      if (!at.some((a) => new URL(a).host === req.headers.host)) return send(403, { error: 'This page only works from this Mac, or the address set in ALBUMS_ADDRESS.' });
      res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('cross-origin-resource-policy', 'same-origin');
      const url = new URL(req.url ?? '/', at[0]);
      if (req.method === 'GET') {
        const page = FILES[url.pathname];
        if (page) { res.writeHead(200, { 'content-type': page[1], 'cache-control': 'no-cache' }); return void res.end(readFileSync(new URL(`./web/${page[0]}`, import.meta.url))); }
        const photo = url.pathname.match(/^\/photo\/(\d+)\/(\d+)$/);
        if (photo) return await sendPhoto((db.prepare('SELECT lead_id FROM shot WHERE id = ?').get(Number(photo[1])) as { lead_id: string } | undefined)?.lead_id, Number(photo[2]));
        const frame = url.pathname.match(/^\/frame\/(\w+)\/(\d+)$/);
        if (frame) return await sendPhoto((db.prepare('SELECT id FROM photo WHERE id = ?').get(frame[1]) as { id: string } | undefined)?.id, Number(frame[2]), true);
        const film = url.pathname.match(/^\/film\/(\w+)\/(\w+)\/(\d+)$/);
        if (film) return await sendPicture(filmPath(film[1], film[2]), `film-${film[1]}-${film[2]}`, Number(film[3]), 'private, max-age=600');
        if (url.pathname === '/api/trips') return send(200, { trips: trips(), job: jobs.current, ...films(), canChoose: process.platform === 'darwin', atLogin: process.platform === 'darwin' ? startsAtLogin() : null });
        if (url.pathname === '/api/version') return send(200, { version: pageVersion() });
        if (posts.busy) seen.change = Date.now();
        if (url.pathname === '/api/job') return send(200, { job: jobs.current, last: jobs.last, lastFilms: lightroom.last?.step === 'films' ? lightroom.last : null, ...films(known(url.searchParams.get('trip'))), copy: copying.current });
        if (url.pathname === '/api/chat') { if (chat.busy) seen.change = Date.now(); const trip = known(url.searchParams.get('trip')); return send(200, trip ? chat.state(trip) : { lines: [], doing: null }); } // an update waits while you wait for an answer
        if (url.pathname === '/api/alike') return send(200, moreOf(getRun(db, url.searchParams.get('trip') ?? '').id, Number(url.searchParams.get('album')), Number(url.searchParams.get('shot'))));
        if (url.pathname === '/api/post') return send(200, await posts.state(getRun(db, url.searchParams.get('trip') ?? ''), Number(url.searchParams.get('album'))));
        if (url.pathname === '/api/posts') return send(200, await posts.all(getRun(db, url.searchParams.get('trip') ?? '')));
        if (url.pathname === '/api/names') return send(200, names.find(db, getRun(db, url.searchParams.get('trip') ?? '').id, Number(url.searchParams.get('start')), (url.searchParams.get('q') ?? '').slice(0, 120)));
        if (url.pathname === '/api/state') return send(200, await state(url.searchParams.get('trip') ?? undefined));
        return send(404, { error: 'Not found' });
      }
      if (req.method !== 'POST' || !url.pathname.startsWith('/api/')) return send(405, { error: 'Not allowed' });
      const origin = req.headers.origin;
      if ((origin && !at.includes(origin)) || !req.headers['content-type']?.startsWith('application/json')) return send(403, { error: 'Not allowed' });
      seen.change = Date.now();
      const b = await readJson(req), what = url.pathname.slice(5);
      if (what === 'login') { if (process.platform !== 'darwin') throw new Refused('This only works on a Mac.'); await setStartAtLogin(b.on === true); log.event('change', { what, on: b.on === true }); return send(200, { atLogin: startsAtLogin() }); }
      if (what === 'choose') return send(200, { folder: await chooseFolder(b.backup === true) });
      if (what === 'stop') { if (!b.films) jobs.stop(); else { const now = lightroom.busy ? lightroom.current : null, mine = b.all === true ? queue.list() : []; for (const a of [...(now?.step === 'films' ? [now] : []), ...mine.filter((q) => !q.problem)]) early.leave(a.album!, a.kind ?? 'three'); if (now?.early) lightroom.stop(); else queue.stop(b.all === true); } return send(200, { ok: true }); }
      if (what === 'folder') {
        const typed = String(b.folder ?? ''); if (!typed.trim()) throw new Refused('Choose a folder first.');
        const p = await planPrepare(typed), same = db.prepare('SELECT id, name FROM run WHERE folder = ?').get(p.folder);
        // A trip that was here before comes back with everything, if its backup is found. One the person points at goes first.
        const file = b.file ? String(b.file) : same ? null : await backupFor(p.folder).catch(() => null), back = file ? await planRestore(db, file, p.folder, String(b.name ?? '')) : null;
        return send(200, { ...p, same: same ?? null, backup: back });
      }
      if (what === 'trip-folder') { // a folder for a new trip's photos, opened in Finder so you can drop them in
        const folder = await makePlace(String(b.name ?? '').slice(0, 80)); log.event('change', { what });
        if (finder.can) await finder.open(folder);
        return send(200, { folder });
      }
      if (what === 'new') {
        const name = String(b.name ?? '').trim().slice(0, 80);
        if (!name) throw new Refused('Give the trip a name.');
        // Preparing under a name that exists would replace that trip's photos.
        if (db.prepare('SELECT 1 FROM run WHERE name = ? COLLATE NOCASE').get(name)) throw new Refused(`You already have a trip called ${name}. Choose another name.`);
        if (b.file) { const p = await planRestore(db, String(b.file), String(b.folder ?? ''), name); if (p.problem) throw new Refused(p.problem); if (p.missing && b.less !== true) throw new Refused('Some photos of this trip are missing. Say that it may go on without them.'); }
        await asked.ask('prepare', null, name, folderPath(String(b.folder ?? '')), 0, b.file ? { file: folderPath(String(b.file)), less: b.less === true } : undefined);
        return send(200, { job: jobs.current, ...films() });
      }
      if (what === 'asked') { if (b.remove) asked.remove(Number(b.remove)); else await asked.go(Number(b.start)); return send(200, { job: jobs.current, ...films(Number(b.trip) || undefined) }); }
      const run = getRun(db, String(b.trip));
      if (leaving === run.id) throw new Refused(`${run.name} is being reset.`);
      if (stagesDone(run).finish && !(BOXED.includes(what) || ['plan', 'run'].includes(what) && BOXED.includes(b.step))) throw new Stale(boxed(run));
      if (what === 'chat') {
        if (b.do === 'ask') chat.ask(run, b.text, b.spot); else if (b.do === 'again') chat.again(run); else if (b.do === 'stop') await chat.stop(run.id); else if (b.do === 'clear') await chat.clear(run.id); else if (b.do === 'restore') chat.restore(run.id); else throw new Refused('Unknown action.');
        log.event('change', { what, do: b.do }); return send(200, chat.state(run.id)); // the words stay out of the log
      }
      if (what === 'backup') { const s = await saveBackup(db, run); log.event('change', { what, ...s }); return send(200, { ...s, dir: dirname(s.file) }); }
      if (what === 'open' && b.backups) { if (!existsSync(backupsOf(run))) throw new Refused('No backup has been saved yet.'); await finder.open(backupsOf(run)); return send(200, { ok: true }); }
      if (what === 'open') { // an album's folder in Finder, or the one they are all in. The page never says which path
        if (b.lightroom) { await finder.lightroom(); return send(200, { ok: true }); }
        const album = b.album ? albumOf(run.id, Number(b.album)) : null, at = [...(await copies(db, run, homeOf(run))).entries()], dir = album ? at.find(([id, c]) => id === album.id && c.state !== 'none')?.[1].dir : at.some(([, c]) => c.state !== 'none') ? homeOf(run) : undefined;
        if (!dir) throw new Refused(album ? 'That album has no folder yet.' : 'Nothing is copied to a folder yet.');
        await finder.open(dir); return send(200, { ok: true });
      }
      if (what === 'post' && b.do === 'missing') { posts.missing(run); return send(200, await posts.all(run)); }
      if (what === 'post') {
        const album = Number(b.album); albumOf(run.id, album);
        if (b.text !== undefined) posts.save(album, b.text);
        if (b.do === 'write') posts.write(run, album); else if (b.do !== 'save') throw new Refused('Unknown action.');
        log.event('change', { what, do: b.do, album }); return send(200, await posts.state(run, album)); // nor do these
      }
      if (what === 'alike') { const album = Number(b.album), m = moreOf(run.id, album, Number(b.shot)); if (isSetUp()) early.show(album, m.list.map((x) => x.shot)); return send(200, { ...m, coming: early.coming(album) }); }
      if (what === 'plan' || what === 'run') {
        const step = b.step as Step; if (!STEPS.includes(step)) throw new Refused('Unknown step.');
        if (what === 'run' && step === 'finish' && b.sure !== true) throw new Refused('Say that your albums are in Lightroom first.');
        if (what === 'run' && step === 'films') {
          // It may start much later, so anything already wrong is said now.
          const album = Number(b.album), looks = Array.isArray(b.looks) ? b.looks.map(String) : undefined, p = await planFilmPreviews(db, run, album, looks);
          if (p.problem) throw new Refused(p.problem);
          early.clear(album, looks ? 'whole' : 'three');
          const chosen = albumOf(run.id, album).shots; if (looks) queue.whole(album, looks, true); else queue.add(run.id, album, chosen); background();
          log.event('change', { what: 'film-queue', add: album, whole: !!looks });
          return send(200, { job: jobs.current, ...films(run.id) });
        }
        if (what === 'run' && WAITS.includes(step as Waits)) {
          const one = step === 'review' && b.album ? Number(b.album) : 0; if (one) albumOf(run.id, one);
          const p = step === 'suggest' ? planSuggest(db, run) : step === 'gather' ? planGather(db, run) : step === 'steer' ? planSteer(db, run) : step === 'review' ? planReview(db, run, one) : null;
          if (p?.problem) throw new Refused(p.problem);
          await asked.ask(step as Waits, run.id, run.name, step === 'prepare' ? run.folder : '', one); if (one) putLast(db, run.id, one);
          log.event('change', { what: 'asked', step, trip: run.id });
          return send(200, { job: jobs.current, ...films(run.id) });
        }
        if (what === 'run' && step === 'advise') { await asked.retry(); return send(200, { job: jobs.current, ...films(run.id) }); }
        if (what === 'run' && step === 'reset') return send(200, { job: await reset(run, b.albumsToo === true), ...films() });
        if (what === 'run' && step === 'finish' && copying.busy) throw new Refused('Wait until the album being copied is finished.');
        if (what === 'run' && step === 'finish' && posts.writing.some((x) => x.trip === run.id)) throw new Refused('Wait until Claude has written the text for your posts.'); // nothing can be written once the trip is done
        if (what === 'run' && step === 'finish' && lightroom.busy && lightroom.current!.step === 'films' && !lightroom.current!.early && lightroom.current!.trip === run.id) throw new Refused('Wait until the film previews being made are finished, or stop them first.');
        if (what === 'run' && step === 'export') {
          if (jobs.busy && ['finish', 'prepare'].includes(jobs.current!.step)) throw new Refused(`Wait for ${jobs.current!.name} to finish first.`);
          const album = b.album ? Number(b.album) : undefined, p = await planCopies(db, run, undefined, album);
          if (p.problem) throw new Refused(p.problem);
          return send(200, { copy: copying.start({ step, trip: run.id, name: run.name, album, title: p.albums.length === 1 ? p.albums[0].title : undefined }) });
        }
        if (what === 'run' && step === 'finish') {
          asked.hold = true; // so that nothing takes its place once Claude's own search has stopped
          try {
            await asked.makeWay(); await chat.stop(run.id);
            if (!jobs.busy) { await preparer.halt(run.id); await early.halt(run.id); }
            return send(200, { job: jobs.start({ step, trip: run.id, name: run.name, albumsToo: b.albumsToo === true }) });
          } finally { asked.hold = false; if (!jobs.busy) wake(); }
        }
        if (what === 'run') throw new Refused('Unknown step.');
        const p = step === 'prepare' ? await planPrepare(run.folder) : step === 'look' ? planLook(db, run) : step === 'suggest' ? planSuggest(db, run) : step === 'gather' ? planGather(db, run) : step === 'steer' ? planSteer(db, run) : step === 'advise' ? planAdvise(db, run) : step === 'review' ? planReview(db, run, Number(b.album ?? 0)) : step === 'films' ? await planFilmPreviews(db, run, Number(b.album)) : step === 'ready' ? planReady(db, run) : step === 'finish' ? await planFinish(db, run) : step === 'reset' ? await planReset(db, run) : await planCopies(db, run, undefined, b.album ? Number(b.album) : undefined);
        return send(200, { lines: p.lines, problem: p.problem ?? null, again: (p as { again?: boolean }).again ?? false, albums: (p as { albums?: unknown[] }).albums?.length ?? 0 });
      }
      if (what === 'mark') {
        if (![null, 'yes', 'maybe', 'no'].includes(b.mark)) throw new Refused('Unknown mark.');
        if (!db.prepare('SELECT 1 FROM run_shot WHERE run_id = ? AND shot_id = ?').get(run.id, b.shot)) throw new Refused('That photo is not in this trip.');
        db.prepare('INSERT INTO taste (shot_id, mark) VALUES (?,?) ON CONFLICT(shot_id) DO UPDATE SET mark = excluded.mark').run(b.shot, b.mark);
      } else if (what === 'place') editPlace(db, run.id, b.edit);
      else if (what === 'place-list') await names.get(db, run.id);
      else if (what === 'album') { act(db, b.action, Number(b.rev)); if (b.for) pickedFor(db, run.id, String(b.for), Number(b.action.shot)); if (b.action.do === 'pick') { early.clear(Number(b.action.proposal)); early.clear(Number(b.action.proposal), 'whole'); if (ungathered(db, run.id).length) await also('gather', run); } if (['add', 'remove', 'swap'].includes(b.action.do)) early.touch(Number(b.action.album)); if (b.action.do === 'narrowed') early.settle(Number(b.action.album)); }
      else if (what === 'theme') { addTheme(db, run.id, b.text); reopen(db, run.id); await also('gather', run); }
      else if (what === 'theme-title') { const { was, now } = renameTheme(db, run.id, Number(b.proposal), b.title), j = jobs.current; if (j?.step === 'gather' && j.trip === run.id && j.stage === `find photos for ${was}`) j.stage = `find photos for ${now}`; retitled(); }
      else if (what === 'shortlisted') settle(db, run.id);
      else if (what === 'direction') { if (gate(db, run.id).hidden) throw new Refused('Write your own themes first. Then you can ask Claude for more.'); addDirection(db, run.id, b.text); reopen(db, run.id); await also('steer', run); }
      else if (what === 'review') { if (b.done) closeReview(db, run.id); else turnDown(db, run.id, String(b.off ?? ''), b.back === true); }
      else if (what === 'frame') setFrame(db, Number(b.shot), String(b.photo), !!b.back);
      else if (what === 'verdict') setVerdict(db, Number(b.proposal), String(b.verdict ?? ''), String(b.note ?? ''));
      else if (what === 'film-photos' || what === 'film-keep') {
        const album = albumOf(run.id, Number(b.proposal));
        if (what === 'film-keep') { keepFilm(db, Number(b.proposal), String(b.look), !!b.keep); if (b.keep) early.keep(Number(b.proposal)); } // it goes on the whole album by itself
        else {
          if (queue.making(Number(b.proposal), 'three') && !lightroom.current!.early) throw new Refused('Wait until the previews being made are finished, or stop them first.');
          setFilmPhotos(db, Number(b.proposal), album.shots, (Array.isArray(b.shots) ? b.shots : []).map(Number));
        }
      } else if (what === 'film-tips') { const a = albumOf(run.id, Number(b.proposal)); showTips(db, Number(b.proposal), a.tips.list.map((t) => t.look)); }
      else if (what === 'ready') { if (b.on === true) early.problem = ''; preparer.set(run.id, b.on === true); }
      else if (what === 'film-open') { const album = Number(b.proposal), a = albumOf(run.id, album), kind = b.whole ? 'whole' as const : 'three' as const; if (early.opened(album, kind)) { if (b.whole) queue.whole(album, a.whole.looks, true); else queue.add(run.id, album, a.shots); } }
      else if (what === 'early') { if (b.leave) { albumOf(run.id, Number(b.leave)); early.leave(Number(b.leave), b.ideas ? 'ideas' : b.whole ? 'whole' : 'three'); } else early.problem = ''; }
      else if (what === 'film-queue') { if (b.remove) { const q = queue.list().find((x) => x.id === Number(b.remove)); queue.remove(Number(b.remove)); if (q) early.leave(q.album, q.kind); } else if (b.move) { if (!['up', 'down', 'now'].includes(b.to)) throw new Refused('Unknown move.'); queue.move(Number(b.move), b.to); } else queue.go(); } else return send(404, { error: 'Not found' });
      if (what !== 'mark') background();
      wake(); // the last place or mark is what Claude's own search for themes waits for
      log.event('change', { what, ...(b.action ?? b.edit ?? { shot: b.shot, photo: b.photo, mark: b.mark, proposal: b.proposal, verdict: b.verdict }) });
      return send(200, what === 'mark' ? { ok: true } : await state(String(run.id)));
    } catch (e) {
      const err = e as Error, code = err instanceof Stale ? 409 : 400;
      if (!(err instanceof Stale || err instanceof Refused)) log.event('page-error', { url: req.url, error: err.message });
      if (!res.headersSent) send(code, { error: err.message }); else res.destroy();
    }

    async function sendPhoto(lead: string | undefined, want: number, fixed = false): Promise<void> {
      if (!lead) return send(404, { error: 'Not found' });
      // One frame never changes. The best of a near-identical set can, so that is kept only briefly.
      return sendPicture(previewPath(lead), `${lead}-page`, want, fixed ? 'private, max-age=31536000, immutable' : 'private, max-age=600');
    }

    async function sendPicture(file: string, name: string, want: number, cache: string): Promise<void> {
      if (!SIZES.includes(want) || !existsSync(file)) return send(404, { error: 'Not found' });
      if (want !== config.prepare.previewPx) {
        const small = join(paths.copies(), `${name}-${want}.jpg`);
        if (!existsSync(small)) await writeAtomic(small, await sharp(file).resize(want, want, { fit: 'inside' }).jpeg({ quality: 80 }).toBuffer());
        file = small;
      }
      res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': cache });
      createReadStream(file).on('error', () => res.destroy()).pipe(res);
    }
  });

  function albumOf(trip: number, proposal: number) {
    const a = pickerState(db, trip).proposals.find((x) => x.id === proposal)?.album;
    if (!a) throw new Refused('That album is no longer picked.');
    return a;
  }

  /** Photos of the same thing as this one, for an album, with their picture in its film where there is one. */
  function moreOf(run: number, album: number, shot: number) {
    const a = albumOf(run, album), look = lookNamed(db, a.film);
    return { list: moreLike(db, run, a, shot).map((s) => ({ shot: s, photo: (look && filmed(db, s, look.id)) ?? null })), coming: early.coming(album) };
  }

  function trips() {
    return (db.prepare('SELECT * FROM run ORDER BY id DESC').all() as Run[]).map((r) => {
      const t = db.prepare('SELECT MIN(p.taken) a, MAX(p.taken) b, COUNT(*) n FROM run_shot x JOIN shot s ON s.id = x.shot_id JOIN photo p ON p.id = s.lead_id WHERE x.run_id = ?').get(r.id) as { a: number | null; b: number | null; n: number };
      const covers = (db.prepare("SELECT s.lead_id id FROM run_shot x JOIN shot s ON s.id = x.shot_id LEFT JOIN taste t ON t.shot_id = x.shot_id WHERE x.run_id = ? ORDER BY t.mark = 'yes' DESC, t.predicted DESC, x.position LIMIT 4").all(r.id) as { id: string }[]).map((x) => x.id);
      const picked = (db.prepare('SELECT COUNT(*) n FROM album a JOIN proposal p ON p.id = a.proposal_id WHERE p.run_id = ?').get(r.id) as { n: number }).n;
      return { id: r.id, name: r.name, folder: r.folder, photos: (stagesDone(r).prepare as { photos?: number } | undefined)?.photos ?? t.n, from: when(t.a), to: when(t.b), covers, picked, finished: !!stagesDone(r).finish, next: next(db, r).words };
    });
  }

  async function state(trip?: string) {
    const runs = db.prepare('SELECT id, name FROM run ORDER BY id DESC').all() as { id: number; name: string }[];
    if (!runs.length) return { trips: [], trip: null, job: jobs.current };
    const run = getRun(db, trip), shots = runShots(db, run.id), order = markingOrder(shots), g = gate(db, run.id), picker = pickerState(db, run.id);
    // Not sent at all, so they can't be seen by accident.
    if (g.hidden) { picker.proposals = picker.proposals.filter((p) => p.own || p.album); picker.leftovers = []; }
    const offers = names.offers(db, run.id), at = await copies(db, run, homeOf(run));
    return {
      trips: runs, trip: { id: run.id, name: run.name, folder: run.folder }, job: jobs.current, copy: copying.current, ...films(run.id), done: stagesDone(run), costs: { look: planLook(db, run).calls, review: planReview(db, run).calls, problem: planSuggest(db, run).problem ?? '' }, config: { minMarks: config.taste.minMarks },
      films: filmPack().films.map((f) => ({ name: f.name, kind: f.kind })), pack: filmPack().pack, looks: looksFound(db), lightroom: isSetUp(), filmSecs: secs(),
      placeList: names.state(db, run.id),
      places: readOutings(db, run.id).map((o) => { const t = o.shots.map((s) => shots.find((x) => x.id === s)?.taken ?? null).filter((x) => x !== null); return { ...o, near: offers.get(o.start)?.near ?? [], meant: offers.get(o.start)?.meant ?? null, from: when(t[0] ?? null), to: when(t.at(-1) ?? null) }; }),
      marking: { ask: order.ask, order: order.order, marks: Object.fromEntries(shots.filter((s) => s.mark).map((s) => [s.id, s.mark])) },
      picker: { ...picker, proposals: picker.proposals.map((p) => ({ ...p, album: p.album && { ...p.album, copy: at.get(p.album.id) ?? null } })) }, review: reviewState(db, run, picker.proposals, early.shown), gate: g, shortlisted: shortlisted(db, run.id), search: asked.search(run), compare: g.revealed ? compare(db, run.id) : [], directions: directions(db, run.id), home: homeOf(run), backup: existsSync(backupsOf(run)) ? backupsOf(run) : null, returned: !!stagesDone(run).finish && returned(db, run), canOpen: finder.can, rev: rev(db),
    };
  }

  return new Promise((resolve, reject) => { server.once('error', (e: NodeJS.ErrnoException) => reject(e.code === 'EADDRINUSE' ? new Error(`Port ${port} is in use. The tool may already be open at http://localhost:${port}. To use another port, set ALBUMS_PORT.`) : e)); server.listen(port, '127.0.0.1', () => { resolve(server); early.shortlists(); queue.next(); background(); asked.nameThemes(); wake(); }); });
}

async function readJson(req: IncomingMessage): Promise<any> {
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > 100_000) throw new Refused('That request is too large.'); }
  try { return JSON.parse(body); } catch { throw new Refused('That request could not be read.'); }
}
