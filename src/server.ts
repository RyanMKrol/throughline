import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { join } from 'node:path';
import sharp from 'sharp';
import { config, paths } from './config.ts';
import { getRun, runShots, stagesDone, type Db, type Run } from './db.ts';
import { filmPack } from './films.ts';
import { Gazetteer } from './gazetteer.ts';
import { chooseFolder, Jobs } from './jobs.ts';
import { previewPath, writeAtomic } from './images.ts';
import type { Log } from './log.ts';
import { setStartAtLogin, startsAtLogin } from './login.ts';
import { copies, exportHome } from './export.ts';
import { Early } from './early.ts';
import { planFinish } from './finish.ts';
import { addDirection, addTheme, compare, directions, gate, reveal, unasked, waitForThemes, waitingForThemes } from './ideas.ts';
import { markingOrder } from './marking.ts';
import { act, pickerState, Refused, rev, setFrame, setVerdict, Stale, ungathered } from './picker.ts';
import { editPlace, readOutings } from './places.ts';
import { folderPath, next, planCopies, planFilmPreviews, planGather, planSteer, planLook, planPrepare, planReady, planSuggest, STEPS, type Step } from './plans.ts';
import { filmPath, isSetUp, keepFilm, looksFound, setFilmPhotos } from './previews.ts';
import { FilmQueue } from './queue.ts';
import { Preparer, readySecs } from './ready.ts';
import { when } from './stages/look.ts';
import { pageVersion } from './update.ts';

const FILES: Record<string, [string, string]> = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] };
const SIZES = [360, 900, config.prepare.previewPx];

/** The pages. Answers only to this Mac, and only to requests its own pages make. */
export function serve(db: Db, log: Log, port: number = config.port, jobs = new Jobs(log), seen = { change: 0 }, copying = new Jobs(log), lightroom = new Jobs(log)): Promise<Server> {
  // Lightroom's work and Claude's use nothing of each other's, so they run side by side.
  // Copying an album out is quick and only reads the originals, so it has a place of its own and never waits for Lightroom or Claude.
  // Picking or writing a theme sends Claude looking for photos that fit it, and so does giving it a direction. If something else is running, it starts after that.
  const lookNext = (trip: number) => { const step = ungathered(db, trip).length ? 'gather' : unasked(db, trip).length ? 'steer' : null; if (step && !jobs.busy) jobs.start({ step, trip, name: getRun(db, String(trip)).name }); };
  /** Claude's own themes, asked for while something else was running. Called whenever a step ends. */
  const themesNext = () => {
    for (const { trip, name } of waitingForThemes(db)) {
      if (jobs.busy) return;
      waitForThemes(db, trip, false);
      if (!planSuggest(db, getRun(db, String(trip))).problem) jobs.start({ step: 'suggest', trip, name });
    }
  };
  const names = new Gazetteer(log);
  const queue = new FilmQueue(db, lightroom), preparer = new Preparer(db, lightroom, queue), early = new Early(db, lightroom, queue, preparer);
  // Three lanes run side by side: Claude, Lightroom and copying. In Lightroom's, what you asked for goes first, then previews for picked themes, then getting photos ready.
  const background = preparer.wake = () => { early.next(); preparer.next(); };
  lightroom.onEnd = (job) => { queue.ended(job); preparer.ended(job); early.ended(job); queue.next(); background(); };
  jobs.onEnd = (job) => {
    if (job.step === 'prepare' || job.step === 'finish') { preparer.hold = null; background(); }
    // With the plan's allowance used up, Claude could do nothing more, so what waits goes on waiting.
    if (job.state === 'paused') return;
    if (job.state !== 'done') return themesNext();
    // As soon as a trip's photos are read, Lightroom starts on them in the background.
    if (job.step === 'prepare') { const run = getRun(db, job.trip === null ? job.name : String(job.trip)); if (isSetUp()) preparer.set(run.id, true); }
    if (job.step === 'gather') background(); // there may be photos to stand in now
    if (job.trip !== null) lookNext(job.trip);
    themesNext();
  };
  /** Lightroom's part of what the pages show: film previews being made, what waits, and the photos being got ready. */
  const films = (trip?: number) => ({ filming: lightroom.current?.step === 'films' ? lightroom.current : null, queue: { ...queue.state, early: early.state, ready: preparer.state(trip), themes: waitingForThemes(db) } });
  const server = createServer(async (req, res) => {
    const send = (code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    try {
      const own = (server.address() as { port: number }).port, hosts = [`127.0.0.1:${own}`, `localhost:${own}`];
      // A website you visit could point its own name at this Mac. Checking the name it asked for stops that.
      if (!hosts.includes(req.headers.host ?? '')) return send(403, { error: 'This page only works from this Mac.' });
      res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('cross-origin-resource-policy', 'same-origin');
      const url = new URL(req.url ?? '/', `http://${hosts[0]}`);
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
        if (url.pathname === '/api/job') return send(200, { job: jobs.current, last: jobs.last, lastFilms: lightroom.last?.step === 'films' ? lightroom.last : null, ...films(Number(url.searchParams.get('trip')) || undefined), copy: copying.current });
        if (url.pathname === '/api/names') return send(200, names.find(db, getRun(db, url.searchParams.get('trip') ?? '').id, Number(url.searchParams.get('start')), (url.searchParams.get('q') ?? '').slice(0, 120)));
        if (url.pathname === '/api/state') return send(200, await state(url.searchParams.get('trip') ?? undefined));
        return send(404, { error: 'Not found' });
      }
      if (req.method !== 'POST' || !url.pathname.startsWith('/api/')) return send(405, { error: 'Not allowed' });
      const origin = req.headers.origin;
      if ((origin && !hosts.some((h) => origin === `http://${h}`)) || !req.headers['content-type']?.startsWith('application/json')) return send(403, { error: 'Not allowed' });
      seen.change = Date.now();
      const b = await readJson(req), what = url.pathname.slice(5);
      if (what === 'login') { if (process.platform !== 'darwin') throw new Refused('This only works on a Mac.'); await setStartAtLogin(b.on === true); log.event('change', { what, on: b.on === true }); return send(200, { atLogin: startsAtLogin() }); }
      if (what === 'choose') return send(200, { folder: await chooseFolder() });
      if (what === 'stop') { if (!b.films) jobs.stop(); else { const now = lightroom.busy ? lightroom.current : null, mine = b.all === true ? queue.list() : []; for (const a of [...(now?.step === 'films' && now.kind === 'three' ? [now.album!] : []), ...mine.filter((q) => q.kind === 'three' && !q.problem).map((q) => q.album)]) early.leave(a); if (now?.early) lightroom.stop(); else queue.stop(b.all === true); } return send(200, { ok: true }); }
      if (what === 'folder') {
        const typed = String(b.folder ?? ''); if (!typed.trim()) throw new Refused('Choose a folder first.');
        const p = await planPrepare(typed), same = db.prepare('SELECT id, name FROM run WHERE folder = ?').get(p.folder);
        return send(200, { ...p, same: same ?? null });
      }
      if (what === 'new') {
        const name = String(b.name ?? '').trim().slice(0, 80);
        if (!name) throw new Refused('Give the trip a name.');
        // Preparing under a name that exists would replace that trip's photos.
        if (db.prepare('SELECT 1 FROM run WHERE name = ? COLLATE NOCASE').get(name)) throw new Refused(`You already have a trip called ${name}. Choose another name.`);
        return send(200, { job: jobs.start({ step: 'prepare', trip: null, name, folder: folderPath(String(b.folder ?? '')) }) });
      }
      const run = getRun(db, String(b.trip));
      if (what === 'plan' || what === 'run') {
        const step = b.step as Step; if (!STEPS.includes(step)) throw new Refused('Unknown step.');
        if (what === 'run' && step === 'finish' && b.sure !== true) throw new Refused('Say that your albums are in Lightroom first.');
        if (what === 'run' && step === 'films') {
          // It may start much later, so anything already wrong is said now.
          const album = Number(b.album), looks = Array.isArray(b.looks) ? b.looks.map(String) : undefined, p = await planFilmPreviews(db, run, album, looks);
          if (p.problem) throw new Refused(p.problem);
          if (!looks) early.clear(album);
          queue.add(run.id, album, albumOf(run.id, album).shots, looks); background();
          log.event('change', { what: 'film-queue', add: album, whole: !!looks });
          return send(200, { job: jobs.current, ...films(run.id) });
        }
        if (what === 'run' && step === 'suggest') {
          const { problem } = planSuggest(db, run), now = jobs.busy ? jobs.current! : null;
          if (problem) throw new Refused(problem);
          // Reading a trip again or finishing it changes what there is to look at, so nothing is lined up behind those.
          if (!now || !(now.trip === run.id && ['suggest', 'prepare', 'finish'].includes(now.step))) {
            waitForThemes(db, run.id, !!now);
            log.event('change', { what: 'themes-wait', trip: run.id, waits: !!now });
            return send(200, { job: now ?? jobs.start({ step, trip: run.id, name: run.name }), ...films(run.id) });
          }
        }
        const originals = step === 'finish' || step === 'prepare';
        if (what === 'run' && originals && copying.busy) throw new Refused('Wait until the album being copied is finished.');
        if (what === 'run' && originals && lightroom.busy && lightroom.current!.step === 'films' && !lightroom.current!.early && lightroom.current!.trip === run.id) throw new Refused('Wait until the film previews being made are finished, or stop them first.');
        if (what === 'run' && step === 'ready') throw new Refused('Unknown step.');
        if (what === 'run' && originals && !jobs.busy) { await preparer.halt(run.id); await early.halt(run.id); }
        if (what === 'run' && step === 'export') {
          if (jobs.busy && ['finish', 'prepare'].includes(jobs.current!.step)) throw new Refused(`Wait for ${jobs.current!.name} to finish first.`);
          const album = b.album ? Number(b.album) : undefined, p = await planCopies(db, run, undefined, album);
          if (p.problem) throw new Refused(p.problem);
          return send(200, { copy: copying.start({ step, trip: run.id, name: run.name, album, title: p.albums.length === 1 ? p.albums[0].title : undefined }) });
        }
        if (what === 'run') return send(200, { job: jobs.start({ step, trip: run.id, name: run.name, folder: step === 'prepare' ? run.folder : undefined, albumsToo: step === 'finish' && b.albumsToo === true }) });
        const p = step === 'prepare' ? await planPrepare(run.folder) : step === 'look' ? planLook(db, run) : step === 'suggest' ? planSuggest(db, run) : step === 'gather' ? planGather(db, run) : step === 'steer' ? planSteer(db, run) : step === 'films' ? await planFilmPreviews(db, run, Number(b.album)) : step === 'ready' ? planReady(db, run) : step === 'finish' ? await planFinish(db, run) : await planCopies(db, run, undefined, b.album ? Number(b.album) : undefined);
        return send(200, { lines: p.lines, problem: p.problem ?? null, albums: (p as { albums?: unknown[] }).albums?.length ?? 0 });
      }
      if (what === 'mark') {
        if (![null, 'yes', 'maybe', 'no'].includes(b.mark)) throw new Refused('Unknown mark.');
        if (!db.prepare('SELECT 1 FROM run_shot WHERE run_id = ? AND shot_id = ?').get(run.id, b.shot)) throw new Refused('That photo is not in this trip.');
        db.prepare('INSERT INTO taste (shot_id, mark) VALUES (?,?) ON CONFLICT(shot_id) DO UPDATE SET mark = excluded.mark').run(b.shot, b.mark);
      } else if (what === 'place') editPlace(db, run.id, b.edit);
      else if (what === 'place-list') await names.get(db, run.id);
      else if (what === 'album') { act(db, b.action, Number(b.rev)); if (b.action.do === 'pick') { early.clear(Number(b.action.proposal)); lookNext(run.id); } if (['add', 'remove', 'move'].includes(b.action.do)) early.touch(Number(b.action.album), Number(b.action.to)); }
      else if (what === 'theme') { addTheme(db, run.id, b.text); lookNext(run.id); }
      else if (what === 'themes-wait') waitForThemes(db, run.id, false);
      else if (what === 'reveal') reveal(db, run.id);
      else if (what === 'direction') { if (gate(db, run.id).hidden) throw new Refused("See Claude's themes first. Then you can ask for more."); addDirection(db, run.id, b.text); lookNext(run.id); }
      else if (what === 'frame') setFrame(db, Number(b.shot), String(b.photo));
      else if (what === 'verdict') setVerdict(db, Number(b.proposal), String(b.verdict ?? ''), String(b.note ?? ''));
      else if (what === 'film-photos' || what === 'film-keep') {
        const album = albumOf(run.id, Number(b.proposal));
        if (what === 'film-keep') keepFilm(db, Number(b.proposal), String(b.look), !!b.keep);
        else {
          if (queue.making(Number(b.proposal), 'three') && !lightroom.current!.early) throw new Refused('Wait until the previews being made are finished, or stop them first.');
          setFilmPhotos(db, Number(b.proposal), album.shots, (Array.isArray(b.shots) ? b.shots : []).map(Number));
        }
      } else if (what === 'ready') { if (b.on === true) early.problem = ''; preparer.set(run.id, b.on === true); }
      else if (what === 'early') { if (b.leave) { albumOf(run.id, Number(b.leave)); early.leave(Number(b.leave)); } else early.problem = ''; }
      else if (what === 'film-queue') { if (b.remove) { const q = queue.list().find((x) => x.id === Number(b.remove)); queue.remove(Number(b.remove)); if (q?.kind === 'three') early.leave(q.album); } else if (b.move) { if (!['up', 'down', 'now'].includes(b.to)) throw new Refused('Unknown move.'); queue.move(Number(b.move), b.to); } else queue.go(); } else return send(404, { error: 'Not found' });
      if (what !== 'mark') background();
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

  function trips() {
    return (db.prepare('SELECT * FROM run ORDER BY id DESC').all() as Run[]).map((r) => {
      const t = db.prepare('SELECT MIN(p.taken) a, MAX(p.taken) b, COUNT(*) n FROM run_shot x JOIN shot s ON s.id = x.shot_id JOIN photo p ON p.id = s.lead_id WHERE x.run_id = ?').get(r.id) as { a: number | null; b: number | null; n: number };
      const covers = (db.prepare("SELECT x.shot_id id FROM run_shot x LEFT JOIN taste t ON t.shot_id = x.shot_id WHERE x.run_id = ? ORDER BY t.mark = 'yes' DESC, t.predicted DESC, x.position LIMIT 4").all(r.id) as { id: number }[]).map((x) => x.id);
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
    const offers = names.offers(db, run.id), at = await copies(db, run, (stagesDone(run).export as { home?: string } | undefined)?.home ?? exportHome(run));
    return {
      trips: runs, trip: { id: run.id, name: run.name, folder: run.folder }, job: jobs.current, copy: copying.current, ...films(run.id), done: stagesDone(run), config: { minMarks: config.taste.minMarks },
      films: filmPack().films.map((f) => ({ name: f.name, kind: f.kind })), pack: filmPack().pack, looks: looksFound(db), lightroom: isSetUp(), filmSecs: { picture: Number((db.prepare("SELECT value FROM meta WHERE key = 'film-secs'").get() as { value: string } | undefined)?.value ?? 0.63), photo: readySecs(db) },
      placeList: names.state(db, run.id),
      places: readOutings(db, run.id).map((o) => { const t = o.shots.map((s) => shots.find((x) => x.id === s)?.taken ?? null).filter((x) => x !== null); return { ...o, near: offers.get(o.start)?.near ?? [], meant: offers.get(o.start)?.meant ?? null, from: when(t[0] ?? null), to: when(t.at(-1) ?? null) }; }),
      marking: { ask: order.ask, enough: order.enough, order: order.order, marks: Object.fromEntries(shots.filter((s) => s.mark).map((s) => [s.id, s.mark])) },
      picker: { ...picker, proposals: picker.proposals.map((p) => ({ ...p, album: p.album && { ...p.album, copy: at.get(p.album.id) ?? null } })) }, gate: g, compare: g.revealed ? compare(db, run.id) : [], directions: directions(db, run.id), rev: rev(db),
    };
  }

  return new Promise((resolve, reject) => { server.once('error', (e: NodeJS.ErrnoException) => reject(e.code === 'EADDRINUSE' ? new Error(`Port ${port} is in use. The tool may already be open at http://localhost:${port}. To use another port, set ALBUMS_PORT.`) : e)); server.listen(port, '127.0.0.1', () => { resolve(server); queue.next(); background(); const first = waitingForThemes(db)[0]; if (first) { lookNext(first.trip); themesNext(); } }); });
}

async function readJson(req: IncomingMessage): Promise<any> {
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > 100_000) throw new Refused('That request is too large.'); }
  try { return JSON.parse(body); } catch { throw new Refused('That request could not be read.'); }
}
