/** One small page app. Every change goes to the server, which answers with the new state. */
const $ = (id) => document.getElementById(id);
const main = $('main');
let S = null;            // the state from the server
let splitting = null;    // outing being split
let typed = null;        // a place name being typed, kept when the page is drawn again: { start, text }
let drawing = false;     // the page is being drawn again, which takes the focus out of a box without anyone leaving it
let listAsked = 0;       // the trip whose place list was asked for since this page opened
let saving = Promise.resolve(); // the marks still on their way to the server
let markAt = null;       // position in the marking order
let idea = '';           // what is typed in the box on the themes page
let markMore = false;    // carry on marking after there are enough
const openThemes = new Set();
let openMore = false, openRest = false; // the lower parts of an album page
let reveal = false;      // show albums that didn't pass
let revealNo = false;    // show the themes you removed
let T = { trips: [], job: null, canChoose: false, atLogin: null }; // the trips page
let job = null;          // the step that is running, or the last one that ended
let filming = null;      // Lightroom making film previews, or how that last ended. It runs beside job
let queue = { items: [], held: '' }; // the albums waiting for film previews, and why they can't start
let copy = null;         // the album being copied to a folder, or the last one that was
let asking = null;       // the step whose plan is on show: { step, lines, problem }
let fresh = null;        // the new trip being set up: { folder, name, lines, problem, same }

/** Builds an element. Text always goes in as text, never as HTML. */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(3).filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}
/** Puts these on the page. Lists are flattened, and empty bits left out. */
const show = (...kids) => main.replaceChildren(...kids.flat(3).filter((x) => x !== null && x !== undefined && x !== false));
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const signed = (n, unit = '') => `${n > 0 ? '+' : '−'}${Math.abs(n)}${unit}`;
const src = (shot, size = 360) => (S?.picker.shots[shot] ? frameSrc(S.picker.shots[shot].lead, size) : `/photo/${shot}/${size}`);
const frameSrc = (photo, size) => `/frame/${photo}/${size}`;
const info = (shot) => S.picker.shots[shot];
const img = (shot, size, alt) => h('img', { src: src(shot, size), loading: 'lazy', alt: alt ?? `${info(shot).name}, ${info(shot).when}` });

const RATIO = { portrait: 3 / 4, landscape: 3 / 2 };
/** How a photo sits in its album. r is the shape it is shown in, own its own shape, keep the share that stays, and at where the crop is, from 0 to 1. side means the crop moves sideways, and cut that there is one. src/shape.ts works it out the same way. */
function sits(p, s) {
  const own = info(s).ratio, want = RATIO[p?.album?.shape], r = want ?? own, keep = Math.min(own / r, r / own);
  return { own, r, keep, at: p?.album?.crops[s] ?? .5, side: own > r, cut: keep <= .995 };
}
/** Shows what is in this box in the album's shape, with the photo's crop. The pictures fill the box, so nothing has to be made again. */
function shaped(box, p, s) {
  const x = sits(p, s), at = `${x.at * 100}%`;
  box.style.setProperty('--r', x.r); box.style.setProperty('--at', x.side ? `${at} 50%` : `50% ${at}`); return box;
}
const sumOf = (p, shots) => shots.reduce((n, s) => n + sits(p, s).r, 0);

let toastTimer;
function toast(text, undo) {
  $('toast').replaceChildren(h('p', { className: 'row' }, text, undo && h('button', { onclick: () => { $('toast').replaceChildren(); undo(); } }, 'Undo')));
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').replaceChildren(), undo ? 10000 : 6000);
}

/** The address holds the page and the trip, such as #albums/3, so reloading and Back keep your place. */
const where = () => { const [page, trip, id] = location.hash.slice(1).split('/'); return { page: PAGES[page] ? page : 'trips', trip, id: Number(id) }; };
const link = (page, trip = S?.trip?.id) => (page === 'trips' ? '#trips' : `#${page}/${trip}`);
async function load() {
  await saving;
  const { page, trip } = where();
  if (page === 'trips') { T = await (await fetch('/api/trips')).json(); job = T.job; filming = T.filming; queue = T.queue; copy = null; }
  else {
    const r = await fetch(`/api/state${trip ? `?trip=${encodeURIComponent(trip)}` : ''}`), s = await r.json();
    if (!r.ok || !s.trip) { location.replace('#trips'); return load(); }
    if (S?.trip?.id !== s.trip.id) { markAt = null; markMore = false; idea = ''; asking = null; openThemes.clear(); }
    S = s; job = s.job; filming = s.filming; queue = s.queue; copy = s.copy;
  }
  follow();
}
async function post(what, body) {
  let r, data;
  try {
    r = await fetch(`/api/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip: S?.trip?.id, ...body }) });
    data = await r.json();
  } catch { toast('The tool is not running. Start it again with: npm run albums -- serve'); return null; }
  if (!r.ok) { toast(data.error); if (r.status === 409) { await load(); draw(); } return null; }
  return data;
}

// ---- running a step ----
const DOING = { prepare: 'Reading the photos', look: 'Claude is looking', suggest: 'Finding albums', gather: 'Finding photos', steer: 'Finding more themes', films: 'Making film previews', finish: 'Finishing the trip', reset: 'Resetting the trip' };
const running = () => job?.state === 'running';
const copying = () => copy?.state === 'running';
/** A step of Claude's or a read that you asked for. Claude's own search for themes is background work: it makes way for these. */
const busy_ = () => running() && !job.early;
const live = (j) => j?.state === 'running', making_ = () => live(filming), readying = () => [queue.ready?.state, queue.ready?.spares?.state].some((s) => s === 'working' || s === 'waiting') || !!queue.ready?.other || ahead().items.length > 0 && !ahead().problem;
/** Film previews the tool makes before you ask: the one running now, what is still to come, and what stopped it. The rest of the film work is what you asked for. */
const ahead = () => ({ items: [], left: [], problem: '', ...queue.early }), early_ = () => making_() && !!filming.early, early_ahead = (p, kind = 'three') => ahead().items.some((x) => x.album === p.id && x.kind === kind), asked_ = () => making_() && !filming.early;
let timer;
const toldReady = new Set(); // the trips whose photos were already said to be ready. Swapping one in can undo that for a moment
/** Asks how the running step is getting on, and refreshes the page once it ends. */
function follow() {
  clearTimeout(timer);
  if (!running() && !making_() && !copying() && !readying()) return;
  timer = setTimeout(async () => {
    let now;
    const were = [job, filming, copy].map((j) => (live(j) ? j : null)), had = queue.ready;
    try { now = await (await fetch(`/api/job${S && where().page !== 'trips' ? `?trip=${S.trip.id}` : ''}`)).json(); } catch { return follow(); }
    job = now.job; filming = now.filming; queue = now.queue; copy = now.copy;
    // The next one can have started already, so how the last one ended is in "last".
    const overs = were.flatMap((was, i) => { if (!was) return []; const is = [job, filming, copy][i], last = [now.last, now.lastFilms][i]; return is?.started === was.started ? (live(is) ? [] : [is]) : [last?.started === was.started ? last : was]; });
    const readied = had && had.state !== 'done' && queue.ready?.state === 'done' && had.trip === queue.ready.trip;
    // One run finds photos for several themes, so each is shown as soon as its own are found.
    const another = live(were[0]) && live(job) && job.step === 'gather' && were[0].stage !== job.stage;
    if (!overs.length && !readied && !another && live(job) === !!were[0] && live(filming) === !!were[1] && had?.state === queue.ready?.state) { tick(); return follow(); }
    await load(); draw();
    if (readied && !toldReady.has(had.trip)) { toldReady.add(had.trip); toast(`${queue.ready.name}: every photo is ready for films.`); }
    for (const over of overs) ended(over);
  }, running() || making_() || copying() ? 1000 : 4000);
}
/** Says how a step ended. */
function ended(over) {
  if (over.step === 'export') { if (over.state === 'done') toast(`${over.title ?? over.name}: ${over.title ? 'copied to its folder' : 'your albums are copied to folders'}.`); return; }
  if (over.step === 'films' && over.state === 'stopped') toast(`${over.title}: ${over.kind === 'whole' ? 'the whole album stopped. Its "Whole album" step' : 'the film previews stopped. Its "Compare films" step'} says why.`);
  if (over.state === 'done') {
    // A new trip only has a page once its photos are read.
    const made = over.step === 'prepare' && over.trip === null && T.trips.find((t) => t.name === over.name);
    if (made && where().page === 'trips') location.hash = link('home', made.id);
    toast(`${over.title ?? over.name}: ${{ prepare: 'the photos are ready.', look: 'Claude has looked at every photo.', suggest: S?.gate?.hidden ? `Claude's themes are ready. Write ${S.gate.need - S.gate.have} more of your own to see them.` : "Claude's themes are here.", gather: 'Claude has found the photos that fit.', steer: 'Claude has finished looking.', films: over.kind === 'whole' ? 'the whole album is ready in your films.' : 'your film previews are ready.', finish: 'the originals are in the Bin. Everything else is kept.', reset: 'it is cleared. Your photos were not touched.' }[over.step]}`);
    if (over.step === 'reset') startAgain(over.trip);
  }
}
let before = null; // the trip being reset: { trip, folder, name, again }
/** Once a trip is cleared, its folder and name are filled in on the first page, so reading it again is one press. */
async function startAgain(trip) {
  if (S?.trip?.id === trip) S = null;
  const b = before; before = null;
  if (b?.trip !== trip || !b.again || fresh || where().page !== 'trips') return;
  const p = await post('folder', { folder: b.folder }); if (p) { fresh = { ...p, name: b.name }; draw(); }
}
/** Shows how far things are, in place, so nothing you are pointing at is taken away. */
function tick() {
  for (const x of document.querySelectorAll('#side [data-say]')) { const p = S.picker.proposals.find((y) => y.id === Number(x.dataset.say)); if (p?.album) x.textContent = standing(p).say; }
  if ($('status')) sync($('status'), statusBox());
  if ($('jobsay')) { const w = jobWords(); $('jobsay').textContent = w.say; $('jobsay').classList.toggle('machine', w.busy); $('jobsay').classList.toggle('back', !!w.back); }
}
/** Makes an element on the page say what a fresh one says. What didn't change stays, so a button you are pressing or a list you opened isn't taken away. */
function sync(old, now) {
  const same = (a, b) => a.nodeType === b.nodeType && (a.nodeType !== 1 || a.tagName === b.tagName && a.dataset.of === b.dataset.of && a.childNodes.length === b.childNodes.length && (!a.matches('a, button') || a.textContent === b.textContent && a.href === b.href));
  if (!same(old, now)) return old.replaceWith(now);
  if (old.nodeType !== 1) { if (old.data !== now.data) old.data = now.data; return; }
  if (old.className !== now.className) old.className = now.className;
  for (const k of ['aria-label', 'max', 'value']) if (now.hasAttribute(k)) old.setAttribute(k, now.getAttribute(k)); else old.removeAttribute(k);
  const fresh = [...now.childNodes]; [...old.childNodes].forEach((x, i) => sync(x, fresh[i]));
}
/** The stages that count things you know, and what those are. The rest count batches or comparisons, which look like a wrong number of photos, so they show a percentage. */
const COUNTS = { 'read photos': 'photos', 'get the photos ready': 'photos', 'put the films on the photos': 'pictures', 'check every original': 'files', 'move to the Bin': 'files' }, ALONE = ['finish', 'reset']; // those two never wait in the queue
/** Comparing films counts films, because every film is on the same few photos: "470 of 578 pictures" was read as a number of photos. */
const howFar = (j, short) => (!j.total ? '' : j.stage === 'put the films on the photos' && j.kind !== 'whole' ? `${j.done} of ${count(j.total, 'film')}${j.photos && !short ? `, on ${count(j.photos, 'photo')}` : ''}` : j.stage === 'put the films on the photos' && j.photos && !short ? `${j.done} of ${count(j.total, 'picture')}, ${count(j.photos, 'photo')} in ${count(j.films, 'film')}` : COUNTS[j.stage] ? `${j.done} of ${j.total} ${COUNTS[j.stage]}` : `${Math.floor((100 * j.done) / j.total)}%`);
/** What a stage does, as the pages say it. Reading finds the groups of near-identical photos, and Claude later picks one from each, so the two must not sound alike. */
const STAGES = { 'read photos': 'Reading photos', 'group near-identical photos': 'Finding near-identical photos', 'choose the best of near-identical photos': 'Picking the best photo from each group', 'describe every photo': 'Describing every photo', 'group photos of the same subject': 'Matching up subjects', 'guess the places': 'Naming the places' };
const stageOf = (j) => STAGES[j.stage] ?? j.stage[0].toUpperCase() + j.stage.slice(1);
/** The running step in a few words, such as "Making previews, 128 of 207 films". */
const doing = (j) => `${j.step === 'films' ? (j.stage === 'get the photos ready' ? 'Getting its photos ready' : j.kind === 'whole' ? 'Making the whole album' : 'Making previews') : DOING[j.step]}${j.total ? `, ${howFar(j, true)}` : ''}`;
const stop = (j, all) => post('stop', { films: j.step === 'films', all });
/** Says on a page that something is being worked on. How far it is, and Stop, are only in the status, so they are never there twice. */
const onIt = (words, back) => h('p', { className: `onit ${back ? 'back' : ''}` }, words);
/** How the last try ended, when it didn't finish. */
const ending = (job_ = job) => h('div', { className: 'ended' }, h('p', { className: 'warn' }, job_.state === 'paused' ? "Paused: your Claude plan's allowance is used up for now. Try again once it resets." : job_.state === 'interrupted' ? 'Stopped before it finished.' : `It stopped: ${job_.error}`),
  h('p', { className: 'small quiet' }, 'Finished work is kept, so trying again carries on from there.', job_.logs && ' Logs: ', job_.logs && h('code', {}, job_.logs)));
const failed = (j = job) => j && !live(j) && j.state !== 'done';
async function ask(step, more) { const p = await post('plan', { step, ...more }); if (p) { asking = { step, ...more, ...p }; draw(); } }
async function start(step, more) { const r = await post('run', { step, ...more }); if (r) { job = r.job ?? job; filming = r.filming ?? filming; copy = r.copy ?? copy; queue = r.queue ?? queue; asking = null; follow(); draw(); } return r; }
async function album(action) { const s = await post('album', { action, rev: S.rev }); if (s) { S = s; draw(); } return s; }
async function place(edit) {
  const was = placesDone(), s = await post('place', { edit });
  if (s) { S = s; job = s.job; queue = s.queue; follow(); draw(); if (!was && ['confirm', 'name'].includes(edit.do)) afterPlaces(); }
  return s;
}
const placesDone = () => setupSteps().find((s) => s.page === 'places').done;
/** Confirming the last place finishes that step, so the next one opens. Coming back to change something later doesn't move you on. */
function afterPlaces() {
  const next = setupSteps().find((s) => !s.done);
  if (!placesDone() || ready() || !next || where().page !== 'places') return;
  location.hash = link(next.page); // no message: it would cover the buttons there, and the panel ticks the step off
}

// ---- photo viewer ----
/** One photo, as large as the window. On an album page it can also be chosen from here. */
function view(list, at, choose) {
  const box = $('big'), paint = () => {
    const s = list[at], x = info(s), mine = choose && album_().album.shots.includes(s);
    // Each button has its own place, whatever the name or the number of frames, so it doesn't move from photo to photo.
    box.replaceChildren(img(s, 1620), h('div', { className: 'viewer' },
      h('button', { onclick: () => step(-1), disabled: at === 0 }, 'Previous'), h('div', { className: 'about' }, h('span', {}, `${x.name} · ${x.when}`),
      choose && x.frames.length > 0 && h('span', { className: 'row' }, 'Similar frames: ', x.frames.map((f, i) => h('button', { ariaPressed: String(f.id === x.lead), 'aria-label': `Frame ${i + 1}, ${f.name}`, onclick: () => frame(s, f.id).then(paint) }, i + 1)))),
      choose && h('button', { className: `choose ${mine ? '' : 'main'}`, onclick: () => choose(s).then(paint) }, mine ? 'Take out' : 'Choose'),
      h('button', { onclick: () => step(1), disabled: at === list.length - 1 }, 'Next'), h('button', { onclick: () => box.close() }, 'Close')));
  };
  const step = (d) => { at = Math.max(0, Math.min(list.length - 1, at + d)); paint(); };
  box.onkeydown = (e) => { if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); };
  paint(); box.showModal();
}
const photo = (s, list, extra = {}) => h('button', { className: 'ph', type: 'button', onclick: () => view(list, list.indexOf(s)), 'aria-label': `Open ${info(s).name}` }, img(s, extra.size));

/** An album as a post: one large photo at a time, swiped in order, in the album's shape. Until it has one, tall photos are trimmed to 4:5 and wide ones have bands. Its place is kept when the page redraws. */
function post45(p, list, { draw = (s) => img(s, 1620), open = (i) => view(list, i), key = 'reel', start = 0, moved = () => {} } = {}) {
  if (!list.length) return h('div', { className: 'post' }, h('p', { className: 'quiet empty' }, 'It has no example photos.'));
  const at = () => Math.max(0, Math.min(list.length - 1, Math.round(reel.scrollLeft / (reel.clientWidth || 1))));
  const go = (i) => reel.scrollTo({ left: i * reel.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  const reel = h('div', { className: 'reel', tabIndex: 0, role: 'group', 'aria-label': `${p.title}, ${count(list.length, 'photo')}`, 'data-keep': `${key}-${p.id}`, onscroll: () => mark(),
    onkeydown: (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d && e.target === reel) { e.preventDefault(); go(at() + d); } } },
  list.map((s, i) => shaped(h('button', { className: `slide ${info(s).wide && !p.album?.shape ? 'wide' : ''}`, type: 'button', tabIndex: -1, onclick: () => open(i), 'aria-label': `Open ${info(s).name} full screen` }, draw(s)), p, s)));
  if (p.album?.shape) reel.style.setProperty('--post', RATIO[p.album.shape]);
  // Greyed out at the ends, never hidden: a click there would land on the photo and open it full screen.
  const back = h('button', { className: 'turn back', 'aria-label': 'Previous photo', onclick: () => go(at() - 1) }, '‹'), next = h('button', { className: 'turn next', 'aria-label': 'Next photo', onclick: () => go(at() + 1) }, '›');
  const where = h('span', { className: 'where' }), dots = h('div', { className: 'dots', 'aria-hidden': 'true' }, list.length > 1 && list.map(() => h('i')));
  let width = 0, now = 0; // a resize must not lose the photo you are on
  const mark = () => { if (width && reel.clientWidth !== width) return; const i = now = at(); where.textContent = `${i + 1}/${list.length}`; back.ariaDisabled = String(i === 0); next.ariaDisabled = String(i === list.length - 1); [...dots.children].forEach((d, k) => d.classList.toggle('on', k === i)); if (width) moved(i); };
  mark(); now = start;
  new ResizeObserver(() => { const first = !width; width = reel.clientWidth; if (!first || start) reel.scrollTo({ left: now * width, behavior: 'instant' }); mark(); }).observe(reel);
  return Object.assign(h('div', { className: 'post' }, h('div', { className: 'frame' }, reel, list.length > 1 && [back, next, where]), dots), { go });
}

// ---- trips ----
const days = (t) => { const a = t.from.replace(/,? \d\d:\d\d$/, ''), b = t.to.replace(/,? \d\d:\d\d$/, ''); return !a || a === b ? a : `${a} to ${b}`; };
function trips() {
  const mine = job && job.step === 'prepare' && job.trip === null, making = mine && running();
  show(h('h1', {}, 'Your trips'), statusBox(),
    T.trips.length ? h('ul', { className: 'trips' }, T.trips.map((t) => h('li', {}, h('a', { href: link('home', t.id) },
      h('span', { className: 'covers' }, t.covers.map((s) => h('img', { src: frameSrc(s, 360), alt: '', loading: 'lazy' }))),
      h('span', { className: 'what' }, h('strong', {}, t.name), h('span', { className: 'small quiet' }, [days(t), count(t.photos, 'photo'), t.picked && `${count(t.picked, 'album')} picked`].filter(Boolean).join(' · ')),
        h('span', { className: 'small' }, running() && job.trip === t.id ? `${DOING[job.step]}…` : t.finished ? 'Finished' : `Next: ${t.next}`))))))
      : !making && h('p', { className: 'quiet' }, 'None yet. Start with a folder of photos from one trip.'),
    !making && newTrip(mine && failed()),
    T.atLogin !== null && h('section', { className: 'new' }, h('label', { className: 'row' }, h('input', { type: 'checkbox', checked: T.atLogin, onchange: async (e) => { const r = await post('login', { on: e.target.checked }); T.atLogin = r ? r.atLogin : T.atLogin; draw(); } }), 'Start this tool when I log in to my Mac'),
      h('p', { className: 'small quiet' }, 'It runs in the background, so this page always works. Turning this off changes what happens at the next log-in, and leaves it running for now.')));
}
function newTrip(stopped) {
  if (stopped && !fresh) return h('section', { className: 'new' }, h('h2', {}, job.name), h('p', { className: 'small quiet' }, job.folder), ending(),
    h('div', { className: 'row' }, h('button', { className: 'main', onclick: () => create(job.folder, job.name) }, 'Try again'), h('button', { onclick: () => { fresh = { folder: '' }; draw(); } }, 'Choose another folder')));
  const f = fresh ?? { folder: '' };
  const check = async (folder) => { const p = await post('folder', { folder }); if (p) { fresh = p; draw(); } };
  const path = h('input', { type: 'text', id: 'folder', value: f.folder, placeholder: '~/Pictures/Lisbon', spellcheck: false, autocomplete: 'off', onkeydown: (e) => { if (e.key === 'Enter') check(path.value); }, oninput: () => { if (fresh?.lines) { fresh = { folder: path.value }; document.querySelector('.found')?.remove(); } } });
  const name = f.lines && h('input', { type: 'text', id: 'name', value: f.name, maxLength: 80, oninput: () => { fresh.name = name.value; }, onkeydown: (e) => { if (e.key === 'Enter') create(f.folder, name.value); } });
  return h('section', { className: 'new' }, h('h2', {}, 'Start a new trip'), h('p', { className: 'quiet' }, 'Pick the folder that holds the photos. They are only read, never changed.'),
    h('div', { className: 'row' }, T.canChoose && h('button', { className: f.lines ? '' : 'main', onclick: async (e) => { e.target.disabled = true; const r = await post('choose', {}); e.target.disabled = false; if (r?.folder) check(r.folder); } }, 'Choose a folder…'),
      h('label', { htmlFor: 'folder', className: 'quiet small' }, T.canChoose ? 'or paste its path' : 'Folder'), path, h('button', { onclick: () => check(path.value) }, 'Look inside')),
    f.lines && h('div', { className: 'found' }, f.lines.map((l) => h('p', {}, l)),
      f.problem ? h('p', { className: 'warn' }, f.problem) : [
        f.same && h('p', { className: 'warn' }, 'This folder is already in ', h('a', { href: link('home', f.same.id) }, f.same.name), '. A new trip would share its photos, including the ones already in albums.'),
        h('div', { className: 'row' }, h('label', { htmlFor: 'name' }, 'Name'), name, h('button', { className: 'main', onclick: () => create(f.folder, name.value) }, busy_() ? 'Add to the queue' : 'Read the photos')),
        h('p', { className: 'small quiet' }, busy_() ? (asked().length ? 'It will wait for its turn.' : `It will wait until ${onceDone()}.`) : 'This makes a small JPEG of every photo and finds the near-identical ones. Nothing goes to Claude yet.')]));
}
async function create(folder, name) { const r = await post('new', { folder, name }); if (r) { fresh = null; job = r.job; queue = r.queue; follow(); draw(); if (asked().some((x) => x.trip === null && x.name === name.trim())) toast(`${name.trim()} is in the queue.`); } }

// ---- a step the tool runs ----
const checkbox = (key, words) => h('label', { className: 'tickbox' }, h('input', { type: 'checkbox', checked: !!asking[key], onchange: (e) => { asking[key] = e.target.checked; draw(); } }), words);
/** What you asked for in Claude's lane that hasn't started, in turn, and this trip's own for one step. */
const asked = () => queue.asked?.items ?? [], waitsHere = (step) => (where().page === 'trips' ? undefined : asked().find((x) => x.step === step && x.trip === S.trip.id));
const WAITS = { prepare: 'Reading the photos', look: "Claude's look at your photos", suggest: "Claude's own themes", gather: 'Finding photos', steer: 'Finding more themes' };
/** The end of "once ...", for what waits behind the running step. */
function onceDone() {
  if (job.trip === null) return `the photos of ${job.name} have been read`;
  const here = where().page !== 'trips' && job.trip === S.trip.id, of = here ? '' : ` for ${job.name}`;
  return { prepare: `the photos${here ? '' : ` of ${job.name}`} have been read`, look: `Claude has looked at the photos${here ? '' : ` of ${job.name}`}`, suggest: `Claude has found themes${of}`, gather: here ? 'Claude has found photos for your themes' : `Claude has found photos${of}`, steer: `Claude has found the themes you asked for${here ? '' : ` in ${job.name}`}`, finish: `${job.name} is finished`, reset: `${job.name} is cleared` }[job.step];
}
const waitingWords = (q) => { const before = q ? asked().filter((x) => !x.problem && x.id < q.id).length : asked().filter((x) => !x.problem).length;
  return q?.problem ? '' : busy_() ? (before ? `${nth(before + 1)} in line. It starts by itself.` : `It starts by itself once ${onceDone()}.`) : q?.step === 'prepare' ? 'It starts by itself once the copying or film previews that use its photos have finished.' : queue.asked?.spent ? "Your Claude plan's allowance is used up for now. Start it once that resets." : 'It is about to start.'; };
const changeAsked = (body) => post('asked', { ...body, ...ofTrip(null) }).then((s) => { if (s) { job = s.job; queue = s.queue; follow(); draw(); } });
const waitingButtons = (q, look) => [!running() && (q.problem || q.step !== 'prepare') && h('button', { className: look, onclick: () => changeAsked({ start: q.id }) }, q.problem ? 'Try again' : 'Start now'), h('button', { className: look, onclick: () => changeAsked({ remove: q.id }) }, 'Take out')];
/** Its button, then what it would do, then how far it is, then how it ended. */
function runner(step, label, { wait = '', look = 'main', okay = 'Go ahead', ticks, ready = () => true, more } = {}) {
  const here = job?.trip === S.trip.id && job.step === step, plan = asking?.step === step && asking, ours = busy_() && job.trip === S.trip.id, later = busy_() && !ALONE.includes(step) && !(ours && ALONE.includes(job.step)), held = busy_() && !later && !(step === 'reset' && ours && job.step !== 'finish'), q = waitsHere(step);
  if (here && running()) return onIt(`${titleOf(job)} now.`, job.early);
  if (q) return h('div', { className: 'found' }, h('p', { className: q.problem ? 'warn' : '' }, q.problem || `This is in the queue. ${waitingWords(q)}`), h('div', { className: 'row' }, waitingButtons(q)));
  return h('div', { className: 'runner' }, here && failed() && !plan && ending(),
    plan ? h('div', { className: 'found' }, plan.lines.map((l) => h('p', { className: 'lines' }, l)), later && !plan.problem && h('p', { className: 'lines' }, waitingWords()), plan.problem ? h('p', { className: 'warn' }, plan.problem) : ticks?.(plan),
      h('div', { className: 'row' }, !plan.problem && h('button', { className: 'main', disabled: !ready(plan) || held, onclick: async (e) => { const b = e.currentTarget; b.disabled = true; if (step === 'reset') before = { trip: S.trip.id, folder: S.trip.folder, name: S.trip.name, again: plan.again }; if (!await start(step, more?.(plan))) b.disabled = false; } }, later ? 'Add to the queue' : okay), h('button', { onclick: () => { asking = null; draw(); } }, plan.problem ? 'Close' : 'Cancel')))
      : h('div', { className: 'row' }, h('button', { className: look, disabled: held || !!wait, onclick: () => ask(step) }, here && failed() ? 'Try again' : label),
        (wait || later || held) && h('span', { className: 'small quiet' }, wait || (later ? (asked().length ? 'It will wait for its turn.' : `It will wait until ${onceDone()}.`) : `You can start this once ${job.title ?? job.name} has finished: ${DOING[job.step].toLowerCase().replace('claude', 'Claude')}.`))));
}

// ---- set-up: once per trip ----
const ready = () => !S.gate.hidden; // Claude's themes are there to see, so albums can start
const written = () => S.gate.have >= S.gate.need; // your own ideas, so Claude's no longer have to wait for them
/** Your shortlist of themes is done, or you went on to an album's photos already. Until then the albums wait behind it. */
const begun = () => S.shortlisted || albumsNow().some((p) => p.album.shots.length);
async function toAlbums() { const s = S.shortlisted ? S : await post('shortlisted', {}); if (s) { S = s; location.hash = landing('home'); } }
function setupSteps() {
  const d = S.done, marks = Object.keys(S.marking.marks).length, open = S.places.filter((p) => !p.confirmed).length, busy = (step) => job?.trip === S.trip.id && job.step === step && running();
  return [
    { page: 'read', t: 'Read the photos', done: !!d.prepare, say: busy('prepare') ? 'Reading' : waitsHere('prepare') ? 'In the queue' : d.prepare ? `${d.prepare.photos} photos` : 'Not read yet', work: busy('prepare') },
    { page: 'look', t: 'Let Claude look', done: !!d.look, say: busy('look') ? 'Claude is looking' : waitsHere('look') ? 'In the queue' : d.look ? 'Every photo has a note' : 'Claude describes every photo', work: busy('look') },
    { page: 'places', t: 'Check the places', done: !!d.look && !open, say: !d.look ? 'Claude names them first' : open ? `${open} to confirm` : `${count(S.places.length, 'outing')} confirmed` },
    { page: 'mark', t: 'Mark what you like', done: marks >= S.marking.enough || !!d.suggest, say: marks >= S.marking.enough || d.suggest ? `${marks} marked` : !d.look && !marks ? 'Best once Claude has looked' : `${marks} of about ${S.marking.ask}` },
    { page: 'ideas', t: ready() && !S.gate.revealed ? 'Get album ideas' : `Write ${S.gate.need} ideas of your own`, done: ready() || written(), say: `${S.gate.have} written so far` },
  ];
}
/** At the end of a set-up page: the way to the next one. */
function onward(page) {
  const all = setupSteps(), i = all.findIndex((s) => s.page === page), next = all[i + 1];
  return all[i].done && h('p', { className: 'onward' }, ready() ? h('a', { className: 'btn', href: link('home') }, 'Back to your albums') : h('a', { className: 'btn main', href: link(next.page) }, `Next: ${next.t[0].toLowerCase()}${next.t.slice(1)}`));
}
function readPage() {
  const d = S.done.prepare;
  show(h('h1', {}, 'Read the photos'), h('p', { className: 'small quiet' }, S.trip.folder),
    h('p', {}, d ? `${d.photos} photos, ${d.shots} after grouping near-identical ones. ${S.done.finish ? 'If you put the originals back from the Bin, read them again.' : 'Added more to the folder? Read it again.'}` : 'This makes a small JPEG of every photo and finds the near-identical ones.'),
    runner('prepare', d ? 'Read again' : 'Read the photos', { look: d ? '' : 'main' }), onward('read'));
}
function lookPage() {
  const d = S.done.look, read = S.done.prepare;
  show(h('h1', {}, 'Let Claude look'),
    // Lightroom's own progress sits beside this step, so it has to be clear that nothing here waits for it.
    !d && read && h('p', {}, h('strong', {}, `Your ${count(read.photos, 'photo')} ${read.photos === 1 ? 'has' : 'have'} been read${busy_() ? '' : ', so you can start this now'}.`), ` Reading them made a small JPEG of each one, and those are what Claude looks at.${read.shots < read.photos ? ` It also put near-identical photos into groups. Each group counts as one, which leaves ${read.shots}.` : ''}`),
    !d && readying() && h('p', { className: 'quiet' }, 'Lightroom is still getting photos ready for films. That is separate, and this step doesn\'t wait for it.'),
    h('p', {}, d ? 'Every photo has a note, and the places have names.' : 'Claude picks the best photo from each near-identical group, describes every photo and names the places. The next steps need this, so it comes first. You can leave this page while it works.'),
    runner('look', d ? 'Look again' : 'Start', { look: d ? '' : 'main' }), onward('look'));
}

// ---- finish ----
function finishPage() {
  const d = S.done.finish, left = uploads().filter((p) => p.album.copy?.state !== 'done'), never = albumsNow().filter((p) => !p.album.upload && p.album.shots.length && p.album.copy?.state !== 'done'), names = (list, at) => h('ul', { className: 'plainlist' }, list.map((p) => h('li', {}, h('a', { href: at(p) }, p.title), !p.album.film && h('span', { className: 'quiet' }, ', no film yet'))));
  show(h('h1', {}, 'Finish the trip'), h('p', {}, d ? `${count(d.files, 'original')} went to the Bin on ${new Date(d.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}. Your marks, themes and albums are kept, with a picture of every photo.` : 'Once the albums you chose are in Lightroom, this moves the originals to the Bin. It keeps everything you decided and a picture of every photo.'),
    !d && left.length > 0 && h('div', { className: 'found' }, h('p', {}, `You chose ${left.length === 1 ? 'this album' : 'these albums'} to upload, but ${left.length === 1 ? 'it is' : 'they are'} not copied to a folder yet, or changed since. That has to come first.`), names(left, () => link('upload'))),
    !d && never.length > 0 && h('div', { className: 'found' }, h('p', {}, h('strong', {}, `${count(never.length, 'album')} not copied. `), `You didn't choose ${never.length === 1 ? 'it' : 'them'} to upload. That is fine, and you can still finish. But once the originals are gone, ${never.length === 1 ? 'it' : 'they'} can't be copied any more.`), names(never, () => link('upload'))),
    !d && runner('finish', 'See what goes', { look: left.length ? '' : 'main', okay: 'Move to the Bin', ready: (plan) => !!plan.sure, more: (plan) => ({ sure: true, albumsToo: !!plan.albumsToo }),
      ticks: (plan) => [checkbox('sure', 'The albums I want are in Lightroom, and the originals are safe somewhere else, such as Photos.'), plan.albums > 0 && checkbox('albumsToo', `Move the ${count(plan.albums, 'copied album folder')} to the Bin too. Only do this once Lightroom has finished uploading them.`)] }));
}

// ---- reset ----
function resetPage() {
  const busy = (j) => live(j) && j.trip === S.trip.id && j.step !== 'reset', now = [job, filming].filter(busy), waits = [...asked(), ...queue.items].some((q) => q.trip === S.trip.id);
  show(h('h1', {}, 'Reset the trip'), h('p', {}, 'This clears the trip away, so you can start again from its photos or leave it at that. Your photos stay where they are.'),
    (now.length > 0 || waits) && h('p', {}, now.length ? `${now.map(titleOf).join(' and ')} is running for this trip. It is stopped first, and anything that waits is taken out.` : 'What waits in the queue for this trip is taken out first.'),
    runner('reset', 'See what goes', { okay: 'Reset the trip', more: (plan) => ({ albumsToo: !!plan.albumsToo }), ticks: (plan) => plan.albums > 0 && checkbox('albumsToo', `Move ${plan.albums === 1 ? 'the copied album folder' : `the ${plan.albums} copied album folders`} to the Bin too. Leave this off if you still need ${plan.albums === 1 ? 'it' : 'them'} for Lightroom.`) }));
}

// ---- places ----
/** Names the outing, which confirms it too. */
const nameIt = (o, name) => { if (typed?.start === o.start) typed = null; return place({ do: 'name', start: o.start, name }); };
const nameButton = (o, x) => h('button', { className: 'name', title: x.kind ? `${x.kind}, ${x.away}` : null, onmousedown: (e) => e.preventDefault(), onclick: () => nameIt(o, x.name) }, x.name);
/** The name of an outing. As you type it offers real places, and forgives a wrong letter or two. What you type yourself is always fine. */
function placeInput(o) {
  const id = `names-${o.start}`, list = h('ul', { id, className: 'offers', role: 'listbox', hidden: true, 'aria-label': 'Places' });
  let at = -1, all = [], wait, asked = 0, done = false;
  const shut = () => { clearTimeout(wait); asked++; list.hidden = true; at = -1; box.setAttribute('aria-expanded', 'false'); box.removeAttribute('aria-activedescendant'); };
  const commit = async (name) => { done = true; shut(); box.value = name; if (await nameIt(o, name)) return; done = false; typed = { start: o.start, text: name }; }; // not saved, so what you typed stays
  const pick = (x) => commit(x.name);
  const mark = (i) => { at = i; [...list.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === at))); if (at < 0) box.removeAttribute('aria-activedescendant'); else { box.setAttribute('aria-activedescendant', `${id}-${at}`); list.children[at].scrollIntoView({ block: 'nearest' }); } };
  const look = async () => {
    const mine = ++asked, q = box.value.trim(); if (q.length < 2) return shut();
    try { const r = await fetch(`/api/names?trip=${S.trip.id}&start=${o.start}&q=${encodeURIComponent(q)}`); if (!r.ok || mine !== asked) return; const found = await r.json(); if (mine !== asked) return; all = found; } catch { return; }
    if (!all.length || !box.isConnected || document.activeElement !== box) return shut();
    // Pressing one must not leave the box first, or the half-typed name would be saved.
    list.replaceChildren(...all.map((x, i) => h('li', { id: `${id}-${i}`, role: 'option', 'aria-selected': 'false', onmousedown: (e) => e.preventDefault(), onclick: () => pick(x) }, h('span', {}, x.name), h('span', { className: 'small quiet' }, [x.kind, x.away].filter(Boolean).join(', ')))));
    list.hidden = false; at = -1; box.setAttribute('aria-expanded', 'true'); list.scrollIntoView({ block: 'nearest' });
  };
  const save = () => { if (done || drawing) return; shut(); const name = box.value.trim(); if (name === o.name) typed = null; else commit(name); };
  const box = h('input', { type: 'text', value: typed?.start === o.start ? typed.text : o.name, placeholder: 'Name this place', 'data-name': o.start, autocomplete: 'off', spellCheck: 'false', role: 'combobox', 'aria-expanded': 'false', 'aria-autocomplete': 'list', 'aria-controls': id, 'aria-label': `Place for ${o.from}`,
    oninput: () => { typed = { start: o.start, text: box.value }; clearTimeout(wait); wait = setTimeout(look, 150); },
    onblur: () => { if (document.hasFocus()) save(); }, // going to another window isn't finishing
    onkeydown: (e) => {
      if (e.isComposing) return;
      if (['ArrowDown', 'ArrowUp'].includes(e.key) && !list.hidden) { e.preventDefault(); const n = all.length; mark(e.key === 'ArrowDown' ? (at + 1 >= n ? -1 : at + 1) : at < 0 ? n - 1 : at - 1); }
      else if (e.key === 'Enter') { if (at >= 0 && !list.hidden) pick(all[at]); else save(); }
      else if (e.key === 'Escape') { if (!list.hidden) shut(); else { typed = null; box.value = o.name; } }
    } });
  return h('div', { className: 'placename' }, box, list);
}
/** Gets the list of real places the first time a trip needs it. The page can be used meanwhile. */
async function getPlaceList() { const trip = S.trip.id; listAsked = trip; S.placeList = { state: 'getting' }; draw(); const s = await post('place-list', {}); if (S?.trip?.id === trip) { if (s) S = s; else S.placeList = { state: 'failed', problem: 'the tool did not answer' }; if (where().page === 'places') draw(); } }
function placeList() {
  const l = S.placeList, got = l.state === 'ready';
  if (l.state === 'none' && listAsked !== S.trip.id) setTimeout(() => { if (where().page === 'places' && listAsked !== S.trip.id) getPlaceList(); });
  return h('p', { className: 'small quiet' }, l.state === 'failed' ? ['The list of real places could not be fetched, so there are no suggestions: ', l.problem, '. ', h('button', { className: 'plain small', onclick: getPlaceList }, 'Try again')]
    : got ? ['Start typing and it suggests real places. Your own words are fine too. The list is kept on this Mac, and comes from ', h('a', { href: 'https://www.geonames.org', target: '_blank', rel: 'noreferrer' }, 'GeoNames'), ' (', h('a', { href: 'https://creativecommons.org/licenses/by/4.0/', target: '_blank', rel: 'noreferrer' }, 'CC BY 4.0'), ').']
    : 'Fetching a list of real places for this country, once. Where your photos were taken stays on this Mac.');
}
function places() {
  const open = S.places.filter((p) => !p.confirmed).length;
  show(h('h1', {}, 'Where was this?'),
    h('p', {}, 'Each row is one outing: photos with no long gap between them. Fix any name that is wrong. Place albums are built from these.'),
    h('p', { className: 'quiet' }, open ? `${open} of ${S.places.length} still to confirm.` : 'All confirmed.', ' ', open > 1 && h('button', { onclick: async () => { for (const o of S.places.filter((p) => !p.confirmed && p.name)) if (!await place({ do: 'confirm', start: o.start, confirmed: true })) return; } }, 'Confirm all named ones')),
    placeList(),
    S.places.map((o, i) => {
      const cut = splitting === o.start, firsts = S.places.slice(0, i).filter((x) => x.sameAs === null), near = o.maybeSameAs && firsts.find((x) => x.start === o.maybeSameAs);
      return h('section', { className: 'place', 'aria-label': o.name || 'Unnamed place' },
        h('div', { className: 'row' },
          placeInput(o),
          h('button', { ariaPressed: String(o.confirmed), disabled: !o.name, onclick: () => place({ do: 'confirm', start: o.start, confirmed: !o.confirmed }) }, o.confirmed ? '✓ Confirmed' : 'Confirm')),
        h('p', { className: 'small quiet' }, `${o.from} to ${o.to.slice(0, -5) === o.from.slice(0, -5) ? o.to.slice(-5) : o.to} · ${count(o.shots.length, 'photo')}`, o.sameAs !== null && ' · a return visit'),
        !o.confirmed && o.why && h('p', { className: 'small warn' }, o.why),
        o.meant && h('p', { className: 'row meant' }, h('span', {}, 'Did you mean'), nameButton(o, { name: o.meant })),
        o.near.length > 0 && h('div', { className: 'row names', role: 'group', 'aria-label': 'Places close to these photos' }, h('span', { className: 'small quiet' }, 'Close by'), o.near.map((x) => nameButton(o, x))),
        cut && h('p', { className: 'warn' }, 'Press the first photo of the new place.'),
        h('div', { className: `strip ${cut ? 'splitting' : ''}`, 'data-keep': `place-${o.start}` }, o.shots.map((s, n) => cut ? h('button', { className: 'ph', disabled: n === 0, 'aria-label': `Start a new place at ${info(s).name}`, onclick: () => { splitting = null; place({ do: 'split', at: s }); } }, img(s)) : photo(s, o.shots))),
        h('div', { className: 'row small' },
          o.shots.length > 1 && h('button', { className: 'plain', onclick: () => { splitting = cut ? null : o.start; draw(); } }, cut ? 'Cancel' : 'Split it'),
          i > 0 && h('button', { className: 'plain', onclick: () => place({ do: 'join', start: o.start }) }, 'Join to the one before'),
          firsts.length > 0 && h('select', { 'aria-label': 'Return visit', onchange: (e) => place({ do: 'same', start: o.start, as: e.target.value ? Number(e.target.value) : null }) },
            h('option', { value: '' }, 'Not a return visit'), firsts.map((x) => h('option', { value: x.start, selected: x.start === o.sameAs }, `Return to ${x.name || x.from}`))),
          near && o.sameAs === null && h('span', { className: 'quiet' }, `Close to ${near.name || 'an earlier outing'}.`)));
    }), onward('places'));
}

// ---- marking ----
let markedOut = 0; // the trip that had enough marks when this page last looked
const KEYS = { yes: 'Q', maybe: 'W', no: 'E' }; // left, middle and right, as the buttons are
function marking() {
  const { order, ask, enough, marks } = S.marking, done = Object.keys(marks).length, ideas = !!S.done.suggest;
  // Marking doesn't ask for the page again, and the last mark needed can set off Claude's own search.
  if (done >= enough && !ideas && markedOut !== S.trip.id) { markedOut = S.trip.id; saving.then(load).then(draw); }
  marking.set = null;
  if (done >= enough && !markMore) return show(h('h1', {}, "You've done enough"),
    h('p', {}, `You marked ${count(done, 'photo')}. That's plenty for Claude to learn your taste, so there's no need to mark the rest.`),
    h('div', { className: 'row enough' }, h('a', { className: 'btn main', href: ready() ? link('home') : link('ideas') }, ready() ? 'Back to your albums' : `Next: write ${S.gate.need} ideas of your own`), h('button', { onclick: () => { markMore = true; draw(); } }, 'Mark more anyway')),
    h('p', { className: 'small quiet' }, ideas ? "More marks won't change the themes you have. They count the next time you ask Claude for new themes." : 'More marks can help a little, but they are optional.'));
  // Where you were, also after the page reloads, such as for a new version. Otherwise the first one without a mark.
  const spot = `mark-${S.trip.id}`;
  if (markAt === null) { let was = null; try { was = order.indexOf(Number(sessionStorage.getItem(spot))); } catch { /* private window */ } markAt = was > 0 ? was : Math.max(0, order.findIndex((s) => !marks[s])); }
  const s = order[markAt], put = (mark) => { if (mark) marks[s] = mark; else delete marks[s]; };
  // The next photo comes at once and the mark is saved behind it, so keys pressed fast each count for the photo they were meant for. One that can't be saved brings its photo back.
  const set = (mark) => { const at = markAt, was = marks[s], next = was === mark ? null : mark; put(next); if (next && markAt < order.length - 1) markAt++; saving = saving.then(() => post('mark', { shot: s, mark: next })).then((ok) => { if (!ok) { put(was); markAt = at; if (where().page === 'mark') draw(); } }); draw(); };
  try { sessionStorage.setItem(spot, s); } catch { /* private window */ }
  const choice = (mark, label) => h('button', { ariaPressed: String(marks[s] === mark), onclick: () => set(mark) }, label, h('span', { className: 'keys' }, ` (${KEYS[mark]})`));
  show(h('h1', {}, 'Would you be happy to post this one?'),
    h('p', { className: 'quiet' }, done < enough ? `This is a sample, not every photo. About ${ask} is enough for Claude to learn your taste, and a no teaches it as much as a yes.` : [`${done} marked, which is already enough. Stop whenever you like. `, h('button', { className: 'plain', onclick: () => { markMore = false; draw(); } }, "I'm done")]),
    h('div', { className: 'mark' }, done < enough && h('progress', { max: enough, value: done, 'aria-label': 'Photos marked' }),
      // The photo is fitted into an area that is the same for every one, so nothing around it moves.
      h('div', { className: 'canvas' }, Object.assign(img(s, 1620), { loading: 'eager', decoding: 'sync' })),
      h('div', { className: 'choices' }, choice('yes', 'Yes'), choice('maybe', 'Maybe'), choice('no', 'No')),
      h('div', { className: 'turns' }, h('button', { disabled: markAt === 0, onclick: () => { markAt--; draw(); } }, 'Back'), h('span', { className: 'small quiet' }, done < enough ? `${done} of about ${ask} marked` : `${done} marked`, h('span', { className: 'keys' }, ' · keys: Q, W, E and arrows')), h('button', { disabled: markAt === order.length - 1, onclick: () => { markAt++; draw(); } }, 'Skip'))));
  for (const n of [1, 2]) if (order[markAt + n]) new Image().src = src(order[markAt + n], 1620);
  marking.set = set;
}
addEventListener('keydown', (e) => {
  if (where().page !== 'mark' || !S?.trip || e.metaKey || e.ctrlKey || e.altKey || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || !marking.set) return;
  if (e.repeat && e.key.length === 1) return; // a key held down is one mark
  const mark = { q: 'yes', w: 'maybe', e: 'no', y: 'yes', m: 'maybe', n: 'no' }[e.key.toLowerCase()]; // Y, M and N were the keys before
  if (mark) marking.set(mark);
  else if (e.key === 'ArrowLeft' && markAt > 0) { markAt--; draw(); } else if (e.key === 'ArrowRight' && markAt < S.marking.order.length - 1) { markAt++; draw(); }
});

// ---- themes ----
const KIND = { colour: 'Colour', light: 'Light', shape: 'Shape', subject: 'Subject', place: 'One place' };
function themes() {
  if (S.gate.hidden) return location.replace(link('ideas'));
  const all = S.picker.proposals.filter((p) => !p.cleared), no = S.picker.proposals.filter((p) => p.cleared), left = all.filter((p) => !p.album);
  const own = left.filter((p) => p.own), asked = left.filter((p) => p.axis === 'asked'), claudes = left.filter((p) => !p.own && p.axis !== 'asked'), passed = claudes.filter((p) => p.passed), failed = claudes.filter((p) => !p.passed);
  show(h('h1', {}, 'Themes'), h('p', { className: 'quiet' }, 'Go through the themes and shortlist the ones you want as albums. Remove the ones you don\'t like. When you are done, you go through the albums one by one.'), yourList(), compared(), ideaBox(true),
    own.length > 0 && [h('h1', { className: 'later' }, 'Themes you wrote'), own.map(ownCard)],
    (asked.length > 0 || S.directions.some((d) => !d.found)) && [h('h1', { className: 'later' }, 'Themes you asked for'), S.directions.filter((d) => !d.found).map(directionLine), asked.map(card)],
    h('h1', { className: 'later' }, "Claude's themes"), h('p', {}, 'Ideas for albums, each with a few example photos. Once you shortlist one, Claude finds every photo that could fit it, while you go on here.'),
    h('p', { className: 'small quiet hint' }, 'Tall photos are trimmed to 4:5 here, and wide ones have space above and below. In its album, you say whether it is portrait or landscape. Press a photo to see all of it.'),
    passed.length ? passed.map(card) : h('p', { className: 'quiet' }, claudes.length || no.length ? 'None left here.' : 'Nothing here.'),
    failed.length > 0 && h('details', { className: 'section', open: reveal, ontoggle: (e) => { reveal = e.target.open; } }, h('summary', {}, `Didn't pass the checks (${failed.length})`), h('p', { className: 'quiet' }, 'The link was hard to see, or the photos were too alike. You can still shortlist them.'), failed.map(card)),
    removed(no),
    h('details', { className: 'section' }, h('summary', {}, `Leftovers you like (${S.picker.leftovers.length})`), h('p', { className: 'quiet' }, 'Photos you like, or probably like, that are in no album. Ask for new themes below to use these.'), h('div', { className: 'grid' }, S.picker.leftovers.map((s) => photo(s, S.picker.leftovers)))),
    h('section', { className: 'section' }, h('h2', {}, 'New themes from Claude'), h('p', { className: 'quiet' }, 'Marked more photos, or said what you think of the albums? Claude takes that into account. It replaces the themes above that you have not shortlisted, asked for or commented on.'), runner('suggest', 'Get new themes', { look: '' })));
  if (S.done.finish) return;
  const n = albumsNow().length, open = left.filter((p) => p.passed || p.own || p.axis === 'asked').length;
  foot(n ? `${count(n, 'theme')} shortlisted${open ? `, ${open} left to go through` : ''}` : 'Nothing shortlisted yet', h('button', { className: 'main', id: 'toalbums', disabled: !n, onclick: toAlbums }, S.shortlisted ? 'Go to the albums' : 'Done, go to the albums'));
}
/** The themes you want as albums, out of the list below but always in sight above it. */
const yourList = () => { const list = albumsNow(); return list.length > 0 && h('section', { className: 'later', 'aria-labelledby': 'listed' }, h('h2', { id: 'listed' }, `Your shortlist (${list.length})`), h('ul', { className: 'listed' }, list.map((p) => { const cover = p.album.shots[0] ?? p.examples[0] ?? p.members[0]; return h('li', { id: `a${p.id}` }, cover ? img(cover, 360, '') : h('span', { className: 'nocover' }), h('div', {}, h('strong', {}, p.title), p.album.shots.length > 0 && h('span', { className: 'small quiet' }, `${count(p.album.shots.length, 'photo')} chosen`)), !S.done.finish && h('button', { className: 'small', 'aria-label': `Take ${p.title} off the shortlist`, onclick: () => unpick(p) }, 'Take off')); }))); };
const searching = () => running() && job.trip === S.trip.id && job.step === 'suggest';
/** What Claude's own search still waits for you to do: it builds on the places and learns from the marks. */
const searchNeeds = () => setupSteps().find((s) => !s.done && s.page !== 'ideas');
/** How Claude's own themes are coming along. It looks for them by itself, so there is only something to press after it stopped. */
function theirs(short) {
  const { held, problem } = S.search, q = waitsHere('suggest'), needs = searchNeeds(), then = short > 0 ? '' : ' They show up here as soon as they are ready.', go = (label) => h('div', { className: 'row' }, h('button', { className: 'main', onclick: () => start('suggest') }, label));
  if (S.gate.ready) return h('p', {}, `Claude's themes are ready. Write ${short} more to see them.`);
  if (searching()) return onIt(`Claude is finding its own themes, without seeing yours.${then}`, true);
  if (q) return h('div', { className: 'found' }, h('p', { className: q.problem ? 'warn' : '' }, q.problem || `Claude's own search is in the queue. ${waitingWords(q)}`), h('div', { className: 'row' }, waitingButtons(q)));
  if (held) return h('div', { className: 'found' }, held.state === 'interrupted' ? h('p', {}, "You stopped Claude's search for its own themes. Finished work is kept.") : ending(held), go('Carry on'));
  if (needs) return h('p', {}, 'Claude starts on its own themes once this is done: ', h('a', { href: link(needs.page) }, needs.t.toLowerCase().replace('claude', 'Claude')), '.');
  if (problem) return h('p', { className: 'warn' }, problem);
  if (queue.asked?.spent && !running()) return h('div', { className: 'found' }, h('p', {}, "Your Claude plan's allowance is used up for now."), go('Start now'));
  return h('p', { className: 'quiet' }, `Claude looks for its own themes next, by itself.${then}`);
}
/** A new trip: your ideas come first, with your photos to look through. Nothing here gives Claude's away. */
function ownFirst() {
  const { have, need } = S.gate, shown = !S.gate.hidden;
  // Claude's themes can arrive while you are in the middle of something here. Then they wait behind a button.
  if (shown && !(draw.at === location.hash && (idea.trim() || $('big').open))) return location.replace(link('themes'));
  const own = S.picker.proposals.filter((p) => p.own && !p.cleared), away = S.picker.proposals.filter((p) => p.own && p.cleared), left = own.filter((p) => !p.album), short = need - have;
  show(h('h1', {}, 'Your ideas first'),
    h('p', {}, `Look through your photos and write ${need} themes you can see in them. Rough ones are fine, and nothing judges them. Claude looks for its own meanwhile, and you see those once you have ${need}.`),
    h('ol', { className: 'earned', 'aria-label': `${Math.min(have, need)} of ${need} written` }, Array.from({ length: need }, (_, i) => h('li', { className: i < have ? 'on' : '' }, i < have ? '✓' : i + 1)), h('span', { className: 'quiet' }, short > 0 ? `${count(short, 'idea')} to go` : 'All done')),
    shown ? h('p', { className: 'row' }, "Claude's themes are here.", h('a', { className: 'btn main', href: link('themes') }, 'See all the themes')) : theirs(short),
    yourList(), ideaBox(true),
    left.length > 0 && [h('h1', { className: 'later' }, 'Themes you wrote'), left.map(ownCard)],
    removed(away),
    h('h1', { className: 'later' }, 'Your photos'), h('p', { className: 'quiet' }, 'The whole trip, in the order you took it. Press one to see it larger.'),
    S.places.map((o) => h('section', { className: 'browse' }, h('h3', {}, o.name || 'Somewhere', h('span', { className: 'quiet small' }, ` ${o.from}`)), h('div', { className: 'grid' }, o.shots.map((s) => photo(s, S.picker.order))))));
}

/** After the reveal: where the two of you met, and what only one of you saw. */
function compared() {
  if (!S.compare.length) return null;
  const by = new Map(S.picker.proposals.map((p) => [p.id, p])), met = new Set(S.compare.flatMap((c) => c.close.map((x) => x.id))), only = S.picker.proposals.filter((p) => !p.own && p.axis !== 'asked' && p.passed && !p.cleared && !met.has(p.id));
  const box = h('details', { className: 'compared', open: remember(`compared-${S.trip.id}`) !== 'closed', ontoggle: () => remember(`compared-${S.trip.id}`, box.open ? 'open' : 'closed') }, h('summary', {}, h('h1', {}, "Your ideas and Claude's")),
    h('ul', {}, S.compare.map((c) => h('li', {}, h('strong', {}, by.get(c.own).title), h('p', { className: 'quiet' }, !c.looked ? 'Claude is still finding photos for this one.' : c.close.length ? ['Claude saw something close: ', c.close.slice(0, 3).map((x, i) => [i ? ', ' : '', h('a', { href: `#a${x.id}`, onclick: (e) => { e.preventDefault(); const card = document.getElementById(`a${x.id}`); card ? (card.closest('details:not([open])')?.setAttribute('open', ''), card.scrollIntoView({ behavior: 'instant' })) : by.get(x.id).album && (location.hash = albumLink(by.get(x.id))); } }, by.get(x.id).title), ` (${x.shared} of its ${x.of} examples fit yours)`]), '.'] : 'Only you saw this.')))),
    only.length > 0 && [h('strong', {}, 'Only Claude saw'), h('ul', { className: 'only' }, only.map((p) => h('li', {}, p.title)))]);
  return box;
}
/** Where you say what you are after. What is typed is kept while the page redraws. */
function ideaBox(under) {
  const box = h('textarea', { id: 'idea', value: idea, rows: 2, maxLength: 500, placeholder: S.gate.hidden ? 'Something you keep noticing in these photos' : 'For example: quiet corners with nobody in them', 'aria-labelledby': 'idea-label', oninput: () => { idea = box.value; },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send('theme'); } } });
  const send = async (what) => { const was = S.gate.hidden, s = await post(what, { text: box.value }); if (!s) return; idea = ''; S = s; job = s.job; queue = s.queue; follow(); draw(); if (was && !S.gate.hidden) return toast(`That's ${S.gate.need}. Here are Claude's themes too.`); const q = waitsHere(what === 'theme' ? 'gather' : 'steer'); toast(q ? `Added. ${waitingWords(q)}` : 'Added. Claude is looking now.'); };
  return h('section', { className: `idea ${under ? 'later' : ''}` }, h('h1', { id: 'idea-label' }, 'Your own idea'),
    h('p', { className: 'quiet' }, 'A subject, a colour, a mood, a place. Write it however it comes to you.'), box,
    h('div', { className: 'row' }, h('button', { className: 'main', onclick: () => send('theme') }, 'Find photos for this'), !S.gate.hidden && h('button', { onclick: () => send('direction') }, 'Ask Claude for themes like this')),
    h('p', { className: 'small quiet' }, !S.gate.hidden ? '"Find photos" keeps your idea exactly as you wrote it, and takes about a minute. "Ask Claude" uses it as a direction and suggests up to three new themes, which takes a minute or two.' : 'Claude keeps your idea exactly as you wrote it, and finds the photos that could fit. You choose which ones to use.'));
}
/** A short theme is its own title, so it isn't shown twice. */
const sameWords = (p) => p.detail.same.toLowerCase().replace(/[.\s]+$/, '') === p.title.toLowerCase();
/** The theme that photos are being found for right now. */
const themeOf = (j) => j?.step === 'gather' && /^find photos for (.+)$/s.exec(j.stage)?.[1];
/** What Claude is doing about a theme you wrote or a direction you gave. */
const looking_ = (step, words, now, also) => { const here = job?.trip === S.trip.id && job.step === step; return here && running() && now ? onIt(step === 'gather' ? 'Claude is finding its photos.' : 'Claude is looking.') : here && running() || waitsHere(step) ? h('p', { className: 'quiet' }, 'Waiting its turn.') : h('div', {}, here && failed() && ending(), h('div', { className: 'row' }, h('button', { onclick: () => start(step) }, words), also)); };
const directionLine = (d) => h('div', { className: 'found' }, h('p', {}, h('strong', {}, d.text)), d.found === 0 ? h('p', { className: 'quiet' }, "Claude found nothing new for this that your photos could carry. Try other words, or use \"Find photos for this\" to look for yourself.") : looking_('steer', 'Look now', d === S.directions.find((x) => x.found === null)));
/** A theme in your words. Its photos are the closest fits, and nothing scores the idea. */
function ownCard(p) {
  return h('article', { className: 'album own', id: `a${p.id}` }, h('h2', {}, p.title), !sameWords(p) && h('p', { className: 'facts' }, p.detail.same),
    p.gathered ? [h('p', { className: 'small quiet' }, p.examples.length ? `${count(p.fitting, 'photo')} ${p.fitting === 1 ? 'fits' : 'fit'}. ${p.fitting > p.examples.length ? 'The closest ones:' : ''}` : 'No photo is a close fit. You can still look through all of them.'), p.examples.length > 0 && h('div', { className: 'overview' }, p.examples.map((s) => photo(s, p.examples)))] : looking_('gather', 'Find the photos', themeOf(job) === p.title, !waitsHere('gather') && !(running() && job.step === 'gather' && job.trip === S.trip.id) && removeButton(p)),
    (p.gathered || waitsHere('gather') || running() && job.step === 'gather' && job.trip === S.trip.id) && h('div', { className: 'row' }, p.gathered && listButton(p), removeButton(p)));
}
/** Puts a theme on the shortlist and stays here, for the next one. */
const listButton = (p) => h('button', { className: 'main', 'data-list': p.id, 'aria-label': `Shortlist ${p.title}`, onclick: () => decided(p, () => post('album', { action: { do: 'pick', proposal: p.id }, rev: S.rev })).then((s) => s && toast(`${p.title} is on your shortlist.`, () => album({ do: 'undo' }))) }, 'Shortlist');
/** Once you decide on a theme it leaves the list. The next one takes its place on the screen, and the focus goes to that one's Remove, never to its Shortlist. */
async function decided(p, send) {
  const list = [...document.querySelectorAll('[data-remove]')].map((b) => b.dataset.remove), at = list.indexOf(String(p.id)), next = list[at + 1], y = $(`a${p.id}`)?.getBoundingClientRect().top, s = await send();
  if (!s) return;
  S = s; job = s.job ?? job; queue = s.queue ?? queue; follow(); draw();
  if (next && y !== undefined) scrollBy({ top: $(`a${next}`).getBoundingClientRect().top - y, behavior: 'instant' });
  (document.querySelector(`[data-remove="${next ?? list[at - 1]}"]`) ?? main).focus({ preventScroll: true });
  return s;
}
/** Takes a theme off the list. What is typed in its note goes along, also when it isn't saved yet. */
const removeButton = (p) => h('button', { 'data-remove': p.id, 'aria-label': `Remove ${p.title}`, onclick: (e) => verdict(p, 'no', e.target.closest('article').querySelector('textarea')?.value ?? p.note) }, 'Remove');
/** The themes you removed, folded away and small, so they are out of sight but never lost. */
const removed = (ps) => ps.length > 0 && h('details', { className: 'section', open: revealNo, ontoggle: (e) => { revealNo = e.target.open; } }, h('summary', {}, `Removed (${ps.length})`), h('p', { className: 'quiet' }, "Claude won't suggest these again, unless you bring them back."),
  h('ul', { className: 'removed' }, ps.map((p) => h('li', { id: `a${p.id}` }, h('div', { className: 'thumbs' }, (p.own ? p.examples : p.members).slice(0, 3).map((s, i, few) => photo(s, few))),
    h('div', { className: 'what' }, h('strong', {}, p.title), !sameWords(p) && h('span', { className: 'small quiet' }, p.detail.same), p.note && h('span', { className: 'small quiet' }, `You wrote: ${p.note}`)),
    h('button', { 'aria-label': `Bring back ${p.title}`, onclick: () => verdict(p, '', p.note) }, 'Bring back')))));
const albumLink = (p) => `#album/${S.trip.id}/${p.id}`;

function card(p) {
  const open = openThemes.has(p.id), post = post45(p, p.members), d = p.detail;
  const thumb = (s, i) => h('button', { className: 'ph', onclick: () => post.go(i), 'aria-label': `Show ${info(s).name}` }, img(s, 360));
  const line = (t) => (/[.!?]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`);
  return h('article', { className: 'album', id: `a${p.id}` },
    h('div', { className: 'spread' }, post, h('div', { className: 'about' },
      h('h2', {}, p.title), h('p', { className: 'small quiet' }, `${d.asked ? `You asked for: ${d.asked}` : KIND[p.axis] ?? p.axis} · ${count(p.members.length, 'example')}`),
      h('p', { className: 'facts' }, line(d.same), ' ', h('span', { className: 'quiet' }, line(d.different))),
      h('div', { className: 'overview' }, p.members.map(thumb)),
      d.failedWhy && h('p', { className: 'small warn' }, d.failedWhy),
      h('div', { className: 'row' }, listButton(p), removeButton(p),
        h('button', { 'aria-expanded': String(open), onclick: () => { open ? openThemes.delete(p.id) : openThemes.add(p.id); draw(); } }, open ? 'Close' : 'Details')))),
    open && h('div', {}, checks(p), opinion(p)));
}

const checks = (p) => { const d = p.detail; return [h('h3', {}, 'What the checks said about the examples'), h('div', { className: 'scores' }, h('span', {}, `Obvious without a title ${d.scores.obvious}`), h('span', {}, `Variety ${d.scores.variety}`), h('span', {}, `Photos ${d.scores.strength}`), h('span', {}, `Interest ${d.scores.interest}`), h('span', {}, 'out of 10')),
  d.strangerSaid[0] && h('p', { className: 'small' }, `Seen without its title, Claude said: “${d.strangerSaid[0]}”`), d.weakest && h('p', { className: 'small' }, `Weakest point: ${d.weakest}`)]; };
function opinion(p) {
  const say = (v, label) => h('button', { ariaPressed: String(p.verdict === v), onclick: () => verdict(p, p.verdict === v ? '' : v, note.value) }, label);
  const note = h('textarea', { value: p.note, placeholder: 'Anything to change?', 'aria-label': `Note on ${p.title}`, onchange: () => verdict(p, p.verdict, note.value) });
  return [h('h3', {}, 'What do you think?'), h('p', { className: 'small quiet' }, 'Claude reads your verdicts and notes the next time you get new themes. Not for you? Press Remove.'), h('div', { className: 'row' }, say('post', 'Would post'), say('nearly', 'Nearly')), h('br'), note];
}

// ---- one album ----
const album_ = () => S.picker.proposals.find((p) => p.id === where().id && p.album);
const remember = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* private window */ } };
let looking = 'photos'; // or 'order'
let lastAlbum = null, openTall = false;

// ---- portrait or landscape ----
/** Which way round the album is. You say so, whenever you like, and nothing is chosen for you. */
function shapeBox(p, a) {
  const wide = a.strong.filter((s) => info(s).wide).length, tall = a.strong.length - wide;
  const pick = (shape, label, say) => h('button', { className: 'way', ariaPressed: String(a.shape === shape), 'data-shape': shape, onclick: () => a.shape !== shape && change({ do: 'shape', album: a.id, shape }) }, h('i', { className: shape }), h('span', {}, label, h('small', {}, say)));
  return h('div', { className: `ways ${a.shape ? '' : 'ask'}`, role: 'group', 'aria-label': 'Which way round is this album?' }, h('strong', {}, a.shape ? 'This album is' : 'Which way round is this album?'),
    h('div', { className: 'row' }, pick('portrait', 'Portrait', wide ? `${tall} upright, ${wide} wide to crop` : `${tall} upright`), pick('landscape', 'Landscape', `${wide} wide`)),
    h('p', { className: 'small quiet', id: 'wayssay' }, waysSay(a)));
}
function waysSay(a) {
  const odd = a.shape === 'landscape' ? a.shots.filter((s) => !info(s).wide).length : 0;
  return odd ? `${count(odd, 'photo')} you chose ${odd === 1 ? 'is' : 'are'} upright. ${odd === 1 ? 'It stays, cropped,' : 'They stay, cropped,'} until you take ${odd === 1 ? 'it' : 'them'} out.` : a.shape ? 'You can change this at any time.' : 'Instagram gives every photo in a post one shape. You can look around first and decide later.';
}
const showCuts = () => remember('cuts') !== 'off';
/** The first photo in sight, and where it is, to come back to it when the wall changes shape. */
const topCell = () => { const c = [...document.querySelectorAll('.cell')].find((x) => x.getBoundingClientRect().bottom > $('top').offsetHeight); return c && { c, y: c.getBoundingClientRect().top }; };
const stay = (was) => { if (was) scrollBy({ top: was.c.getBoundingClientRect().top - was.y, behavior: 'instant' }); };
/** Moves a photo's crop on the page. It is saved once you let go. */
function moveCrop(s, at) { const p = album_(); p.album.crops[s] = Math.max(0, Math.min(1, at)); document.querySelectorAll(`.cell[data-shot="${s}"]`).forEach((b) => paintCell(b, p)); }
let cropping = null; // a crop moved with the arrow keys, not saved yet
function saveCrop(s, wait = 0) { clearTimeout(cropping?.timer); const go = () => { cropping = null; const a = album_()?.album; return a && change({ do: 'crop', album: a.id, shot: s, at: a.crops[s] }); }; if (!wait) return go(); cropping = { go, shot: s, timer: setTimeout(go, wait) }; }
/** Dragging a photo moves its crop. Without a drag it is a press, which chooses the photo. */
function drag(pick, s) {
  let d = null, dragged = false;
  pick.addEventListener('pointerdown', (e) => { dragged = false; const x = sits(album_(), s); if (e.button || !x.cut || (e.pointerType === 'touch' && !x.side)) return; d = { ...x, x: e.clientX, y: e.clientY, from: x.at, box: pick.getBoundingClientRect() }; });
  pick.addEventListener('pointermove', (e) => {
    if (!d) return;
    const by = d.side ? e.clientX - d.x : e.clientY - d.y;
    if (!dragged) { if (Math.hypot(e.clientX - d.x, e.clientY - d.y) <= 6) return; dragged = true; pick.setPointerCapture(e.pointerId); }
    // Over the whole photo you move the frame. In the cropped one you move the photo behind it, so it goes the other way.
    const long = d.side ? d.box.width : d.box.height, whole = showCuts(), room = (1 - d.keep) * (whole ? long : long / d.keep);
    moveCrop(s, d.from + (whole ? by : -by) / room);
  });
  const end = () => { if (d && dragged) { saveCrop(s); setTimeout(() => { dragged = false; }); } d = null; };
  pick.addEventListener('pointerup', end); pick.addEventListener('pointercancel', end);
  pick.addEventListener('click', (e) => { if (dragged) { dragged = false; e.stopImmediatePropagation(); return; } choose(s); });
  pick.addEventListener('keydown', (e) => {
    const x = sits(album_(), s), way = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!way || !x.cut || /Up|Down/.test(e.key) === x.side || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault(); if (cropping && cropping.shot !== s) cropping.go(); moveCrop(s, x.at + way * .05); saveCrop(s, 600);
  });
}

// ---- where every album is ----
const STEPS = ['Choose photos', 'Compare films', 'Whole album'];
const albumsNow = () => S.picker.proposals.filter((p) => p.album).sort((a, b) => a.album.id - b.album.id);
const stepLink = (p, at) => [albumLink, filmLink, wholeLink][at - 1](p);
/** Photos and a film are all an album needs before you can pick it to upload. */
const candidate = (p) => p.album.shots.length > 0 && !!p.album.film;
/** Where an album you picked to upload has got to. */
function sending(p) {
  const c = p.album.copy?.state, is = (kind, say) => ({ kind, say });
  if (copying() && (copy.album === p.id || !copy.album && copy.trip === S.trip.id && c !== 'done')) return is('work', 'Copying to its folder');
  if (S.done.finish) return is('done', 'Copied');
  return c === 'done' ? is('done', 'Copied') : c === 'old' ? is('you', 'Changed since you copied it') : is('you', 'Not copied yet');
}
const uploads = () => albumsNow().filter((p) => p.album.upload), candidates = () => albumsNow().filter((p) => candidate(p) && !p.album.upload);
/** The step an album is on, in words, and whose turn it is: yours, the machine's, or nobody's for now. Worked out each time, never stored. */
function standing(p) {
  const a = p.album, w = a.whole, v = a.previews, mine = queue.items.filter((x) => x.album === p.id), live = mine.find(making), wait = mine.find((x) => !x.problem), is = (at, kind, say) => ({ at, kind, say }), end = a.whole.looks.length ? 3 : 2, film = (q) => (q.kind === 'whole' ? 3 : 2);
  if (live) return is(film(live), 'work', doing(filming));
  if (wait && !queue.held) return is(film(wait), 'work', `Waiting its turn${wait.kind === 'whole' ? `, ${count(wait.looks.length, 'film')}` : ''}`);
  if (mine.length) return is(film(mine[0]), 'you', mine[0].kind === 'whole' ? 'The whole album stopped' : 'Film previews stopped');
  if (S.done.finish) return is(candidate(p) ? end : 1, 'done', a.upload ? 'Copied' : 'Not copied');
  if (!a.shots.length) return !a.gathered && running() && job.step === 'gather' ? is(1, 'work', 'Claude is finding photos') : is(1, 'you', 'Choose its photos');
  if (a.film) return is(end, 'done', a.upload ? 'Chosen to upload' : 'Film chosen');
  if (w.looks.length && !missing(w, w.looks).pictures) return is(3, 'you', `Ready in ${count(w.looks.length, 'film')}. Pick one`);
  // Made ahead of time, while you are still choosing: that is what waits for you.
  if (v.photos.some((x) => x.stand) || v.status !== 'ready' && !v.kept.length && (filmJob(p) && early_() || early_ahead(p))) return is(1, 'you', `${a.shots.length} chosen so far`);
  if (v.made && v.kept.length) return is(2, 'you', `${v.kept.length} of ${S.looks.length} films shortlisted`);
  if (v.made) return is(2, 'you', v.status === 'ready' ? 'Film previews ready' : 'Some film previews made');
  return is(1, 'you', `${a.shots.length} chosen so far`);
}
/** Which steps have something to show for them. Every step can be opened at any time. */
const passed = (p) => { const a = p.album; return [a.shots.length > 0, !!a.film || a.previews.kept.length > 0, a.whole.photos.length > 0 && !missing(a.whole, a.whole.looks).pictures]; };

function albumPage() {
  const p = album_();
  if (!p) return location.replace(link('home'));
  if (lastAlbum !== p.id) { lastAlbum = p.id; looking = 'photos'; openMore = openRest = openTall = false; }
  const a = p.album, tab = (k, label) => h('button', { ariaPressed: String(looking === k), 'data-tab': k, onclick: () => { looking = k; draw(); scrollTo(0, 0); } }, label);
  show(!sameWords(p) && h('p', { className: 'quiet' }, p.detail.same),
    h('div', { className: 'row', role: 'group', 'aria-label': 'Show' }, tab('photos', 'All that could fit'), tab('order', `Your choice, in order (${a.shots.length})`), h('button', { className: 'plain', onclick: () => unpick(p) }, 'Remove this album')),
    looking === 'photos' ? choosing(p, a) : ordering(p, a));
  bar(p);
}

/** Puts the theme back with the others. The choices come back with Undo. */
async function unpick(p) {
  const n = p.album.shots.length, here = where().page, s = await post('album', { action: { do: 'unpick', album: p.album.id }, rev: S.rev });
  if (!s) return;
  S = s; if (ALBUM[here]) location.hash = begun() && albumsNow().length ? landing('home') : link('themes'); else draw();
  toast(`${p.title} is back with the other themes.${n ? ` Undo brings back ${n === 1 ? 'the photo' : `the ${n} photos`} you chose.` : ''}`, () => album({ do: 'undo' }));
}

function choosing(p, a) {
  const size = h('input', { type: 'range', id: 'size', min: 260, max: 1000, step: 20, value: remember('size') ?? 420, oninput: () => { main.style.setProperty('--tall', `${size.value}px`); remember('size', size.value); } });
  main.style.setProperty('--tall', `${size.value}px`);
  const labels = h('input', { type: 'checkbox', id: 'labels', checked: remember('labels') !== 'off', onchange: () => { remember('labels', labels.checked ? 'on' : 'off'); main.classList.toggle('nolabels', !labels.checked); } });
  main.classList.toggle('nolabels', !labels.checked);
  const mine = job?.trip === S.trip.id && job.step === 'gather', seen = new Set([...a.strong, ...a.loose]), flat = a.shape === 'landscape', wide = (s) => info(s).wide, others = S.picker.order.filter((s) => !seen.has(s));
  // A landscape album is made of wide photos. Upright ones can still be used, but lose more than half, so they are folded away.
  const strong = flat ? a.strong.filter(wide) : a.strong, loose = flat ? a.loose.filter(wide) : a.loose, tall = flat ? [...a.strong, ...a.loose].filter((s) => !wide(s)) : [], rest = flat ? [...others.filter(wide), ...others.filter((s) => !wide(s))] : others;
  const cuts = h('input', { type: 'checkbox', id: 'cuts', checked: showCuts(), onchange: () => { remember('cuts', cuts.checked ? 'on' : 'off'); const top = topCell(); repaint(); hint.textContent = said(); stay(top); } });
  const said = () => `${count(strong.length, flat ? 'wide photo' : 'photo')} that ${strong.length === 1 ? 'fits' : 'fit'}, closest first. ${!a.shape ? 'Press a photo to choose it, and again to take it out.' : flat ? 'Press a photo to choose it, and again to take it out. Nothing is cut off a photo shot at 3:2.' : cuts.checked ? 'The bright part is what Instagram shows. Drag it to move it, and press a photo to choose it.' : 'Each is shown as it would look in the post. Drag a photo to move its crop, and press it to choose it.'}`, hint = h('p', { className: 'quiet small hint' }, said());
  const grid = (list) => h('div', { className: `wall ${flat ? 'flat' : ''}` }, list.map((s) => cell(p, s, list)), h('i'));
  const part = (label, list, open, set, note) => { const box = h('details', { className: 'section', open, ontoggle: () => { set(box.open); if (box.open && !box.querySelector('.wall')) box.append(grid(list)); } }, h('summary', {}, label), note && h('p', { className: 'quiet small' }, note), open && grid(list)); return list.length > 0 && box; };
  return [shapeBox(p, a), h('div', { className: 'row tools' }, h('label', { htmlFor: 'size' }, 'Photo size'), size, a.shape && h('label', { className: 'row' }, cuts, "Show what's cut off"), !p.own && h('label', { className: 'row' }, labels, "Label Claude's examples")),
    !a.gathered && (mine && running() ? h('div', { className: 'found' }, onIt('Claude is finding more photos that fit. You can start choosing now.'))
      : waitsHere('gather') ? h('p', { className: 'found' }, `Claude will look for more photos that fit. ${waitingWords(waitsHere('gather'))} You can start choosing now.`)
      : h('div', { className: 'found' }, mine && failed() && ending(), h('p', {}, p.own ? 'Claude can look through the trip for photos that fit.' : 'These are only the photos from the suggestion. Claude can look through the rest of the trip for more that fit.'), h('button', { className: 'main', onclick: () => start('gather') }, 'Find every photo that fits'))),
    hint, grid(strong),
    part(`Upright photos that fit the theme (${tall.length})`, tall, openTall, (v) => { openTall = v; }, 'Cropping an upright photo to landscape keeps less than half of it. You can still use one.'),
    part(`Show more: ${count(loose.length, 'looser fit')}`, loose, openMore, (v) => { openMore = v; }),
    part(`All other photos from the trip (${rest.length})`, rest, openRest, (v) => { openRest = v; })];
}

/** One photo in the wall. Pressing it chooses it; the corner button shows it larger. */
function cell(p, s, list) {
  const x = info(s), box = h('div', { className: 'cell', 'data-shot': s });
  const pick = h('button', { className: 'pick' }, h('span', { className: 'whole' }, img(s, 1620), h('span', { className: 'keeps' })), h('span', { className: 'badge' }));
  drag(pick, s);
  box.append(pick,
    h('button', { className: 'larger', 'aria-label': `See ${x.name} larger`, title: 'See it larger', onclick: () => view(list, list.indexOf(s), choose) }, '⤢'),
    h('div', { className: 'under small' }, p.members.includes(s) && h('span', { className: 'example quiet' }, "Claude's example"),
      x.frames.length > 0 && h('span', { className: 'frames' }, h('span', { className: 'quiet' }, `${x.frames.length} similar frames`), x.frames.map((f) => h('button', { className: 'ph', 'data-frame': f.id, 'aria-label': `Use frame ${f.name}`, onclick: () => frame(s, f.id) }, h('img', { src: frameSrc(f.id, 360), alt: '', loading: 'lazy' }))))));
  paintCell(box, p);
  return box;
}
/** Changes a cell in place, so choosing a photo never makes the wall flicker or jump. */
function paintCell(box, p) {
  const s = Number(box.dataset.shot), x = info(s), at = p.album.shots.indexOf(s), pick = box.querySelector('.pick');
  box.classList.toggle('chosen', at >= 0);
  pick.ariaPressed = String(at >= 0);
  pick.setAttribute('aria-label', at >= 0 ? `Take out ${x.name}` : `Choose ${x.name}`);
  box.querySelector('.badge').textContent = at >= 0 ? at + 1 : '';
  box.querySelectorAll('[data-frame]').forEach((f) => { f.ariaPressed = String(f.dataset.frame === x.lead); });
  const im = pick.querySelector('img'), want = src(s, 1620);
  if (im.getAttribute('src') !== want) im.src = want;
  const c = shaped(box, p, s) && sits(p, s), whole = c.cut && showCuts(), pc = (n) => `${n * 100}%`, off = (1 - c.keep) * c.at;
  box.classList.toggle('cropped', whole); box.dataset.moves = c.cut ? c.side ? 'side' : 'up' : '';
  if (whole) { box.style.setProperty('--r', c.own); Object.assign(box.querySelector('.keeps').style, c.side ? { left: pc(off), width: pc(c.keep), top: 0, height: '100%' } : { top: pc(off), height: pc(c.keep), left: 0, width: '100%' }); }
  pick.title = c.cut ? `Keeps ${Math.round(c.keep * 100)}% of the photo. Drag to move the crop${c.side ? ', or use the left and right arrow keys' : ', or use the up and down arrow keys'}.` : '';
}
function repaint() { const p = album_(), ways = $('wayssay'); if (ways) ways.textContent = waysSay(p.album); document.querySelectorAll('.cell').forEach((b) => paintCell(b, p)); document.querySelector('[data-tab=order]').textContent = `Your choice, in order (${p.album.shots.length})`; bar(p); frameUp(); }
/** One change at a time, in the order you made them, so a quick press right after a drag isn't refused as out of date. */
let changing = Promise.resolve();
function change(action) {
  if (cropping && action.do !== 'crop') cropping.go();
  return changing = changing.then(async () => { const was = album_()?.album.shape, s = await post('album', { action, rev: S.rev }); if (!s) return; S = s; looking === 'photos' && where().page === 'album' && album_()?.album.shape === was ? repaint() : draw(); });
}
const choose = (s) => { const a = album_().album; return change({ do: a.shots.includes(s) ? 'remove' : 'add', album: a.id, shot: s }); };
async function frame(shot, id) { const s = await post('frame', { shot, photo: id }); if (s) { S = s; looking === 'photos' ? repaint() : draw(); } }

function bar(p) {
  const a = p.album;
  $('bar').hidden = false;
  $('bar').replaceChildren(h('div', { className: 'tray' }, a.shots.length ? a.shots.map((s) => shaped(h('button', { className: 'ph', 'aria-label': `See ${info(s).name} larger`, onclick: () => view(a.shots, a.shots.indexOf(s)) }, img(s, 360, '')), p, s)) : h('span', { className: 'quiet' }, 'Nothing chosen yet')),
    h('div', { className: 'row' }, S.picker.undo && h('button', { onclick: () => change({ do: 'undo' }), title: `Undo ${S.picker.undo}` }, 'Undo'), h('span', {}, `${a.shots.length} chosen`), a.shots.length > 0 && h('a', { className: `btn ${passed(p)[1] ? '' : 'main'}`, href: filmLink(p) }, 'Compare films')));
}

/** The photos you chose, as the post they make, and their order. */
function ordering(p, a) {
  const move = (i, by) => { const o = [...a.shots]; [o[i], o[i + by]] = [o[i + by], o[i]]; album({ do: 'order', album: a.id, shots: o }); };
  if (!a.shots.length) return h('p', { className: 'later' }, 'Nothing chosen yet. Press the photos you want under "All that could fit".');
  return h('div', { className: 'spread later' }, h('div', {}, post45(p, a.shots), !a.shape && h('p', { className: 'small quiet' }, 'This album is not portrait or landscape yet. ', h('button', { className: 'plain', onclick: () => { looking = 'photos'; draw(); scrollTo(0, 0); } }, 'Choose which'))), h('ol', { className: `edit ${a.shape ? 'one-shape' : ''}` }, a.shots.map((s, i) => h('li', {}, shaped(photo(s, a.shots, { size: 900 }), p, s), h('p', {}, h('strong', {}, i ? i + 1 : '1, cover'), ` ${info(s).name}`),
    h('div', { className: 'row' }, h('button', { disabled: i === 0, onclick: () => move(i, -1), 'aria-label': `Move ${info(s).name} earlier` }, '←'), h('button', { disabled: i === a.shots.length - 1, onclick: () => move(i, 1), 'aria-label': `Move ${info(s).name} later` }, '→'), h('button', { onclick: () => album({ do: 'remove', album: a.id, shot: s }) }, 'Take out'))))));
}

/** Every album with a film beside the others, for you to choose which to upload. Nothing is chosen for you, and only those are copied to folders. */
function uploadPage() {
  const list = albumsNow().filter((p) => p.album.upload || candidate(p)), rest = albumsNow().filter((p) => !list.includes(p)), over = !!S.done.finish, broke = copy?.trip === S.trip.id && ['stopped', 'interrupted'].includes(copy.state);
  show(h('h1', {}, 'Choose what to upload'), h('p', { className: 'quiet' }, over ? 'The trip is finished, so nothing more can be copied.' : 'Every album with a film is here. Choose the ones you want to upload, then copy their photos to folders. The others stay as they are.'), broke && ending(copy),
    list.length ? h('div', { className: 'picks' }, list.map((p) => pickRow(p, over))) : h('div', { className: 'found' }, h('p', {}, 'No album has a film yet. Choose its photos, compare the films, and press "Use this film" on the one you want. Then it appears here.')),
    rest.length > 0 && !over && [h('h2', { className: 'later' }, 'Not ready yet'), h('ul', { className: 'plainlist' }, rest.map((p) => h('li', {}, h('a', { href: stepLink(p, standing(p).at) }, p.title), h('span', { className: 'quiet' }, p.album.shots.length ? ', no film yet' : ', no photos yet'))))]);
  if (!list.length || over) return;
  const mine = uploads(), togo = mine.filter((p) => sending(p).kind === 'you').length;
  foot(!mine.length ? 'Nothing chosen yet' : copying() ? 'Copying to folders' : togo ? `${count(mine.length, 'album')} chosen${togo < mine.length ? `, ${togo} to copy` : ''}` : `${count(mine.length, 'album')} copied, ready to import into Lightroom`,
    mine.length && !togo && !copying() ? h('a', { className: 'btn main', href: link('finish') }, 'Finish the trip') : h('button', { className: 'main', disabled: !togo || copying(), onclick: () => start('export', {}) }, togo > 1 ? `Copy ${togo} albums to folders` : 'Copy to a folder'));
}
/** One album on that page: all of it in its film, whether you chose it, and where its copies are. */
function pickRow(p, over) {
  const a = p.album, x = a.upload && sending(p), look = S.looks.find((l) => lookName(l) === a.film), made = new Map(a.whole.photos.map((y) => [y.shot, look && y.done.includes(look.id) && y.photo])), short = a.shots.filter((s) => !made.get(s)).length, id = `pick-${p.id}`;
  const strip = h('div', { className: 'whole-strip', 'data-keep': id }, h('div', {}, a.shots.map((s) => { const b = shaped(photo(s, a.shots, { size: 900 }), p, s); if (made.get(s)) b.querySelector('img').src = filmSrc(made.get(s), look.id); return b; })));
  strip.style.setProperty('--sum', sumOf(p, a.shots));
  return h('section', { className: a.upload ? 'picked' : '', 'aria-labelledby': id },
    h('div', { className: 'head' }, h('div', {}, h('h2', { id }, h('a', { href: stepLink(p, standing(p).at) }, p.title)), h('p', { className: 'quiet small' }, `${count(a.shots.length, 'photo')}${a.shape && `, ${a.shape}`}${a.film && `, ${a.film}`}${short && a.film ? `. ${short === a.shots.length ? 'Shown' : `${count(short, 'photo')} shown`} without the film, which isn't made yet.` : ''}`)),
      !over && h('button', { className: 'choose', ariaPressed: String(a.upload), onclick: () => album({ do: 'upload', album: a.id, on: !a.upload }) }, a.upload ? 'Chosen to upload' : 'Choose')),
    strip, x && h('p', { className: 'small next' }, h('span', { className: x.kind }, x.say), !over && a.copy?.state === 'done' && x.kind !== 'work' && [' to ', h('code', {}, a.copy.dir)]));
}
/** The strip along the bottom: what you have settled, and the way on from here. */
function foot(say, ...ways) { $('bar').hidden = false; $('bar').replaceChildren(h('strong', { className: 'say' }, say), h('div', { className: 'row' }, ways)); }
/** On the film pages, once an album has its film, that way on is always in sight. Changing the film stays as easy as before. */
function wayOn(p) {
  const list = albumsNow(), at = list.indexOf(p), next = [...list.slice(at + 1), ...list.slice(0, at)].find((x) => standing(x).kind === 'you'), on = next && h('a', { className: 'btn main', href: stepLink(next, standing(next).at), title: next.title }, 'Next album');
  if (!candidate(p)) return next && standing(p).kind === 'work' ? foot('Lightroom is working on this album.', on) : void ($('bar').hidden = true);
  foot(`${p.album.film} is this album's film.`, on, h('a', { className: `btn ${next ? '' : 'main'}`, href: link('upload') }, 'Choose what to upload'));
}

// ---- films ----
let trying = null; // the photos being chosen for an album's previews: { album, shots, order }
const filmLink = (p) => `#films/${S.trip.id}/${p.id}`, shortLink = (p) => `#shortlist/${S.trip.id}/${p.id}`, wholeLink = (p) => `#whole/${S.trip.id}/${p.id}`, onFilms = (page) => page === 'films' || page === 'shortlist' || page === 'whole';
const filmSrc = (photo, look, size = 900) => `/film/${photo}/${look}/${size}`;
const filmJob = (p, kind = 'three') => filming?.kind === kind && filming.trip === S.trip.id && filming.album === p.id;
const lookName = (l) => (S.looks.filter((x) => x.name === l.name).length > 1 ? `${l.name} (${l.grp})` : l.name);

const making = (q) => making_() && filming.album === q.album && filming.kind === q.kind;
/** The albums that haven't started yet, in turn. */
const waiting = () => queue.items.filter((q) => !q.problem && !making(q));
const nth = (n) => `${n}${n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th'}`;
/** An album at the step its films belong to. */
const toFilms = (q) => `#${q.kind === 'whole' ? 'whole' : 'films'}/${q.trip}/${q.album}`;
async function queued(change) { const s = await post('film-queue', change); if (s) { S = s; job = s.job; filming = s.filming; queue = s.queue; follow(); draw(); } return s; }
/** Changes an album's turn. The focus goes along with it, so pressing again moves the same one. */
async function turn(q, to) {
  const s = await queued({ move: q.id, to, ...ofTrip(q.trip) }); if (!s) return;
  const row = document.querySelector(`#status li[data-of="${q.id}"]`); (row?.querySelector(`[data-turn=${to}]:not(:disabled)`) ?? row?.querySelector('[data-turn]:not(:disabled)'))?.focus({ preventScroll: true });
  if (to === 'now' && making_() && queue.yielding) toast(`${q.title} goes next. ${filming.title} carries on after it.`);
}
/** On the album's own page: its turn is up, whatever is being made. */
const makeNow = (q) => !queue.held && !queue.yielding && h('button', { onclick: () => turn(q, 'now') }, 'Make it now');
async function enqueue(p, looks) { const r = await start('films', { album: p.id, looks }), at = waiting().findIndex((q) => q.album === p.id && q.kind === (looks ? 'whole' : 'three')); if (r && at >= 0) toast(`${p.title} is ${at ? `${nth(at + 1)} in the queue` : 'next in the queue'}.`); }
/** Opening an album's films or the whole album, or choosing the photos for the films, asks for what its own photos still lack. It then goes before the background work. */
async function openFilms() {
  const { page } = where(), whole = page === 'whole', p = (page === 'films' || whole) && album_();
  if (!p || (whole ? !untried(p.album.whole) : p.album.film || !p.album.previews.photos.some((x) => !x.stand && x.done.length + x.failed.length < S.looks.length))) return;
  const at = location.hash, s = await post('film-open', { proposal: p.id, whole });
  if (s && at === location.hash) { S = s; job = s.job; filming = s.filming; queue = s.queue; follow(); }
}
/** The top of the film step: which photos the films go on, and whether previews are not made, being made or ready. */
function filmPanel(p, a) {
  const v = a.previews, live = filmJob(p) && making_(), plan = asking?.step === 'films' && asking.album === p.id && asking, more = { album: p.id };
  const stand = v.photos.filter((x) => x.stand).length, soon = !live && early_ahead(p) && !ahead().problem, left = ahead().left.find((x) => x.album === p.id && x.problem);
  const at = waiting().findIndex((q) => q.album === p.id && q.kind === 'three'), wait = at >= 0, broke = queue.items.find((q) => q.album === p.id && q.kind === 'three' && q.problem), pick = picking(p);
  const own = v.photos.length - stand, yours = own > 0 && stand > 0 && v.photos.every((x) => x.stand || x.done.length + x.failed.length >= S.looks.length); // your photos are done, and only those standing in are left
  const said = yours && (live || soon) ? `Your ${own === 1 ? 'photo is' : `${own} photos are`} ready to compare. The ${stand === 1 ? 'one' : count(stand, 'photo')} standing in ${stand === 1 ? 'follows' : 'follow'} in the background.`
    : live && early_() ? 'Previews are being made in the background. Look at the finished ones now, or carry on choosing photos.' : live ? `Lightroom is putting every film on ${!own ? 'these photos' : `${count(filming.photos ?? own, 'photo')} from your album`}, so you can compare them. Your shortlist goes on the whole album by itself.`
    : wait ? `${at ? `${nth(at + 1)} in the queue` : 'Next in the queue'} for film previews. ${queue.held ? 'The queue has stopped.' : 'It starts by itself. You can work on another album.'}`
    : !v.photos.length ? 'No previews yet. Choose some photos for this album first.'
    : v.status === 'ready' ? `${count(S.looks.length, 'film')} on ${count(v.photos.length, 'photo')}, ready to compare.`
    : soon ? `${v.made ? `${madeWords(v)} The rest are` : 'Previews are'} made in the background, once Lightroom is free. You don't need to wait here.`
    : v.status === 'some' ? madeWords(v)
    : S.lightroom ? 'Lightroom can put every film in your pack on three photos from this album, so you can compare them side by side.' : 'Lightroom needs a one-off setup on this Mac before it can make previews.';
  const swap = !live && a.shots.length > v.photos.length && h('button', { className: 'plain', onclick: () => { const shots = v.photos.map((x) => x.shot); trying = { album: p.id, shots, order: [...shots, ...a.shots.filter((s) => !shots.includes(s))] }; draw(); } }, 'Choose different photos');
  // Once there is something to compare, the films come first and this is one line.
  if (v.status === 'ready' && !live && !wait && !broke && !pick) return h('p', { className: 'ready' }, said, ' ', stand > 0 && h('span', { className: 'quiet' }, standInWords(v, stand)), stand > 0 && ' ', stand > 0 && h('a', { href: albumLink(p) }, 'Choose photos'), swap);
  return h('div', { className: 'found first' }, h('p', { className: 'state-line' }, said), broke ? ending({ state: 'stopped', error: broke.problem, logs: broke.logs }) : left && !live && !wait && !plan ? ending({ state: 'stopped', error: left.problem, logs: left.logs }) : filmJob(p) && !filming.early && failed(filming) && !plan && !wait && ending(filming),
      wait && queue.held && h('p', { className: 'warn' }, queue.held),
      v.photos.length > 0 && (pick ? tryOn(p, a) : [h('div', { className: 'three' }, v.photos.map((x) => h('div', {}, img(x.shot, 360)))),
        h('p', { className: 'small quiet' }, stand ? `${standInWords(v, stand)}${own && !yours && live && !early_() ? ` ${stand === 1 ? 'It is' : 'They are'} done after yours.` : ''}` : v.photos.every((x) => v.suggested.includes(x.shot)) ? 'Suggested because they differ most in light and colour. ' : 'The films go on these. ', swap)]),
      !live && !wait && !pick && v.status !== 'ready' && readyHere(p, v.photos),
      plan && [plan.lines.map((l) => h('p', { className: 'lines' }, l)), plan.problem && h('p', { className: 'warn' }, plan.problem)],
      !pick && h('div', { className: 'row' }, plan ? [!plan.problem && h('button', { className: 'main', onclick: () => enqueue(p) }, 'Go ahead'), h('button', { onclick: () => { asking = null; draw(); } }, plan.problem ? 'Close' : 'Cancel')]
        : [live && h('button', { onclick: () => load().then(draw) }, 'Show the ones made so far'), !a.shots.length && h('a', { className: 'btn main', href: albumLink(p) }, 'Choose photos'),
          wait ? [queue.held && h('button', { className: 'main', onclick: () => queued({}) }, 'Try again'), makeNow(waiting()[at]), h('button', { onclick: () => queued({ remove: waiting()[at].id }) }, 'Take out of the queue')]
            // During a run there is nothing to weigh up: it only joins the queue, and can be taken out again.
            : !live && v.photos.length > 0 && S.lightroom && v.status !== 'ready' && h('button', { className: v.made || soon || !a.shots.length ? '' : 'main', onclick: () => (asked_() || soon ? enqueue(p) : ask('films', more)) }, soon && !asked_() ? 'Make now' : asked_() ? v.made ? 'Add the rest to the queue' : 'Add to the queue' : v.made ? 'Make the rest' : 'Make film previews')]));
}
const standInWords = (v, n) => (n === v.photos.length ? 'These photos fit the theme and stand in until you choose your own. They are not in your album.' : `Until you have chosen three photos, ${n === 1 ? 'one that fits' : `${n} that fit`} the theme ${n === 1 ? 'stands' : 'stand'} in.`);
/** How many films can be compared on all of the photos. After a photo is swapped, none may be. */
const madeWords = (v) => { const n = S.looks.filter((l) => v.photos.every((x) => x.done.includes(l.id) || x.failed.includes(l.id))).length; return n ? `${n} of ${S.looks.length} films are on ${v.photos.length > 1 ? `all ${v.photos.length} photos` : 'the photo'}.` : 'Some previews are made.'; };
const picking = (p) => trying?.album === p.id && !(filmJob(p) && making_());
/** The film the album has, and other ways to name one. */
const filmNamed = (p, a) => [a.film && h('p', { className: 'chosenfilm' }, h('strong', {}, a.film), h('span', { className: 'quiet small' }, ' is the film for this album.'), h('button', { className: 'plain', onclick: () => album({ do: 'film', album: a.id, film: '' }) }, 'Clear')),
    h('details', { className: 'byname', open: byName, ontoggle: (e) => { byName = e.target.open; } }, h('summary', {}, "Choose by name, or see Claude's ideas"), h('p', { className: 'small quiet' }, "These only save a film's name for your edit notes. They don't make a preview."),
      h('p', {}, h('label', {}, 'Film: ', h('select', { onchange: (e) => album({ do: 'film', album: a.id, film: e.target.value }) }, h('option', { value: '' }, 'Not chosen'), names(a.film).map((f) => h('option', { value: f, selected: f === a.film }, f))))),
      h('p', { className: 'small quiet' }, p.detail.lookInWords), h('div', { className: 'films' }, p.detail.films.map((f) => h('button', { ariaPressed: String(f.film === a.film), onclick: () => album({ do: 'film', album: a.id, film: f.film }) }, f.film, h('span', {}, f.reason, f.variant && ` Try the ${f.variant} variant.`)))))];
let byName = false;
const names = (now) => { const all = S.looks.length ? S.looks.map(lookName) : S.films.map((f) => f.name); return now && !all.includes(now) ? [now, ...all] : all; };
/** Every photo of the album, to choose the ones that show the films. */
function tryOn(p, a) {
  const want = a.previews.photos.length, full = trying.shots.length >= want, set = (shots) => { trying.shots = shots; draw(); };
  return [h('p', {}, `Choose ${want} photos to see the films on. ${trying.shots.length} of ${want} chosen.`, full && h('span', { className: 'quiet' }, ' Press one to take it out first.')),
    h('div', { className: 'row' }, h('button', { className: 'main', disabled: !full, onclick: async () => { const s = await post('film-photos', { proposal: p.id, shots: trying.shots }); if (s) { S = s; trying = null; await openFilms(); draw(); } } }, 'Use these photos'), h('button', { onclick: () => set([...a.previews.suggested]) }, `Suggest ${want}`), h('button', { onclick: () => { trying = null; draw(); } }, 'Cancel')),
    h('div', { className: 'tryon', 'data-keep': 'tryon' }, trying.order.filter((s) => a.shots.includes(s)).map((s) => { const at = trying.shots.indexOf(s); return h('button', { className: 'ph', ariaPressed: String(at >= 0), disabled: at < 0 && full, 'aria-label': `${at < 0 ? 'Use' : 'Take out'} ${info(s).name}`, onclick: () => set(at < 0 ? [...trying.shots, s] : trying.shots.filter((x) => x !== s)) }, img(s, 360), at >= 0 && h('span', { className: 'badge' }, at + 1)); })),
    a.previews.made > 0 && h('p', { className: 'small quiet' }, 'Previews are kept for each photo, so only a new photo needs making.')];
}

const filmsMade = (p) => S.looks.filter((l) => p.album.previews.photos.some((x) => x.done.includes(l.id)));
const shortlisted = (p) => filmsMade(p).filter((l) => p.album.previews.kept.includes(l.id));
/** A kind of film in plain words: "RNI FILMS 5 BW - Pro" is "Black and white". */
const kindName = (grp) => { const short = grp.replace(/^RNI\s+(All\s+)?Films\s*\d*/i, '').replace(/\bPro\b/i, '').replace(/^[\s–-]+|[\s–-]+$/g, ''); return /^BW$/i.test(short) ? 'Black and white' : short || grp; };
let filmGroup = '';
/** Every film on the album's three photos, in the pack's own order. None is marked as better than another. */
function filmsPage() {
  const p = album_();
  if (!p) return location.replace(link('home'));
  const v = p.album.previews, live = filmJob(p) && making_(), made = filmsMade(p), groups = [...new Set(made.map((l) => l.grp))];
  if (!groups.includes(filmGroup)) filmGroup = '';
  const list = groups.flatMap((g) => (!filmGroup || g === filmGroup ? made.filter((l) => l.grp === g) : []));
  const bad = v.photos.reduce((n, x) => n + x.failed.length, 0), pick = picking(p);
  show(filmPanel(p, p.album), bad > 0 && !live && h('p', { className: 'warn' }, `Lightroom could not do ${count(bad, 'preview')}.`), filmNamed(p, p.album),
    made.length > 0 && !pick && [h('p', { className: 'quiet' }, 'Shortlist a film and Lightroom puts it on the whole album by itself. Press one to see it large. Before the film, each photo only had its brightness evened out, the same way every time.'), h('div', { className: 'row tools' }, sizeTool(),
      groups.length > 1 && h('select', { 'aria-label': 'Kind of film', onchange: (e) => { filmGroup = e.target.value; draw(); } }, h('option', { value: '' }, `All ${made.length} films${made.length < S.looks.length ? ' so far' : ''}`), groups.map((g) => h('option', { value: g, selected: g === filmGroup }, `${kindName(g)} (${made.filter((l) => l.grp === g).length})`))), offSwitch(), h('span', { id: 'short', className: 'row' })),
      !filmGroup && groups.length > 1 && outline(groups, made), filmWall(p, list)]);
  shortTools(p);
  fit();
}
/** Only the films on the shortlist, to take off one by one until one is left. */
function shortlistPage() {
  const p = album_();
  if (!p) return location.replace(link('home'));
  const list = shortlisted(p);
  show(list.length ? [h('p', { className: 'quiet' }, 'Take films off until you are left with the one you like. You can put back any you take off.'), h('div', { className: 'row tools' }, sizeTool(), offSwitch(), h('span', { id: 'short', className: 'row' })), filmWall(p, list)]
      : [h('div', { className: 'row tools' }, h('span', { id: 'short', className: 'row' })), h('p', {}, 'No films on your shortlist. ', h('a', { href: filmLink(p) }, 'Look through all the films'), ' and press Shortlist on the ones you like.')]);
  shortTools(p);
  fit();
}
/** The row's share of the window, so every step of the slider does something and the end fills the width. */
function sizeTool() {
  const size = h('input', { type: 'range', id: 'size', min: 25, max: 100, step: 1, value: remember('film-row') ?? 70, oninput: () => { held ??= pinned() ? filmAt() : null; main.style.setProperty('--film', `${size.value}%`); remember('film-row', size.value); fit(); goToFilm(held); }, onchange: () => { held = null; } });
  main.style.setProperty('--film', `${size.value}%`);
  return [h('label', { htmlFor: 'size' }, 'Size'), size];
}
let held = null; // the film to keep in view while the slider moves
const pinned = () => document.querySelector('.tools').getBoundingClientRect().top <= $('top').offsetHeight + 1;
function filmWall(p, list) {
  const all = where().page === 'films', ready = all ? p.album.previews.photos.filter((x) => x.base) : []; // the shortlist is films only
  return h('div', { className: 'filmwall' }, ready.length > 0 && h('figure', { 'data-at': 'base' }, h('div', { className: 'shots' }, ready.map((x) => filmImg(x, 'base', 'Without a film'))), h('figcaption', {}, h('strong', {}, 'Without a film'))),
    list.map((l, i) => [all && l.grp !== list[i - 1]?.grp && h('h2', { 'data-kind': l.grp }, kindName(l.grp)), filmCard(p, l, list)]));
}
/** The kinds of film, down the right of the page, to jump to. Where the photos leave no room for it, it folds into a button. */
function outline(groups, made) {
  const go = (g) => { const box = document.querySelector('.outline'); if (box.classList.contains('over')) box.open = false; document.querySelector(`.filmwall [data-kind="${CSS.escape(g)}"]`).scrollIntoView({ behavior: 'instant' }); markKind(); };
  return h('div', { className: 'side' }, h('details', { className: 'outline' }, h('summary', {}, 'Film types'), h('nav', { 'aria-label': 'Film types' }, groups.map((g) => h('button', { className: 'plain', 'data-to': g, onclick: () => go(g) }, h('span', {}, kindName(g)), h('span', { className: 'quiet' }, String(made.filter((l) => l.grp === g).length)))))));
}
/** Marks the kind of film that is on the screen now. */
function markKind() {
  if (!document.querySelector('.outline')) return;
  if (!document.querySelector('.tools')) return;
  const line = document.querySelector('.tools').getBoundingClientRect().bottom + innerHeight / 3, all = [...document.querySelectorAll('.filmwall [data-kind]')], now = (all.filter((x) => x.getBoundingClientRect().top < line).at(-1) ?? all[0])?.dataset.kind;
  document.querySelectorAll('.outline [data-to]').forEach((b) => { if (b.dataset.to === now) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
}
addEventListener('scroll', () => requestAnimationFrame(markKind), { passive: true });
/** In the row that stays at the top: how many are shortlisted, and the way between the two pages. */
function shortTools(p) {
  const box = $('short'), all = where().page === 'films', n = shortlisted(p).length;
  box?.replaceChildren(...[h('span', { id: 'kept', className: n ? '' : 'quiet' }, n ? `${n} on your shortlist` : 'Nothing on your shortlist yet'), putBack(p),
    all ? n > 0 && h('a', { className: 'btn main', href: shortLink(p) }, 'Compare my shortlist') : h('a', { className: 'btn', href: filmLink(p) }, 'All the films'), !all && n > 0 && h('a', { className: 'btn main', href: wholeLink(p) }, 'See the whole album in these')].filter(Boolean));
}
/** Films taken off on the shortlist and whole-album pages, latest last. Kept while the tab is open, so an update doesn't lose them. */
const offKey = (p) => `off-${S.trip.id}-${p.id}`;
const takenOff = (p) => { try { return (JSON.parse(sessionStorage.getItem(offKey(p))) ?? []).filter((id) => !p.album.previews.kept.includes(id) && (where().page === 'whole' ? S.looks : filmsMade(p)).some((l) => l.id === id)); } catch { return []; } };
const setTakenOff = (p, ids) => { try { sessionStorage.setItem(offKey(p), JSON.stringify(ids)); } catch { /* private window */ } };
const takeOff = (p, l) => { setTakenOff(p, [...takenOff(p).filter((id) => id !== l.id), l.id]); return changeFilm('film-keep', { proposal: p.id, look: l.id, keep: false }); };
function putBack(p) {
  const whole = where().page === 'whole', off = whole || where().page === 'shortlist' ? takenOff(p) : [], last = S.looks.find((l) => l.id === off.at(-1));
  return last && h('button', { 'data-undo': last.id, onclick: async () => { if (whole) wholeFilm = last.id; if (!await changeFilm('film-keep', { proposal: p.id, look: last.id, keep: true })) return; document.querySelector(`[data-look="${last.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'instant' }); filmView.go?.(last.id); } }, `Undo: put back ${lookName(last)}`);
}
/** After the rows change size: asks for the larger pictures once they are needed, and gives the outline its place. */
function fit() {
  if (!document.querySelector('.tools')) return;
  fitRows(); main.style.setProperty('--tools', `${document.querySelector('.tools').offsetHeight}px`);
  document.querySelectorAll('.filmwall .shots').forEach((row) => { const large = row.clientWidth / Math.max(1, row.children.length) * devicePixelRatio > 700; row.querySelectorAll('img').forEach((i) => { if (large && i.src.endsWith('/900')) i.src = i.src.replace(/900$/, '1620'); }); });
  const box = document.querySelector('.outline'), wall = document.querySelector('.filmwall'), row = wall?.querySelector('figure');
  if (box && row) { const gap = (wall.clientWidth - row.clientWidth) / 2, over = gap < 185; wall.style.setProperty('--clear', `${over ? Math.max(0, 122 - gap) : 0}px`); if (over !== box.classList.contains('over') || !box.dataset.set) { box.classList.toggle('over', over); box.open = !over; box.dataset.set = '1'; } }
  markKind();
}
addEventListener('resize', fit);
/** The film in the middle of the window and which part of it, to come back to it when the rows change size or the page loads again. */
const middle = () => ($('top').offsetHeight + document.querySelector('.tools').offsetHeight + innerHeight) / 2;
function filmAt() {
  if (!document.querySelector('.filmwall') || scrollY === 0) return null;
  const mid = middle(), far = (r) => Math.max(r.top - mid, mid - r.bottom, 0);
  const [x, r] = [...document.querySelectorAll('.filmwall [data-at]')].map((f) => [f, f.getBoundingClientRect()]).reduce((a, b) => (far(b[1]) < far(a[1]) ? b : a));
  return { film: x.dataset.at, part: (mid - r.top) / r.height };
}
function goToFilm(at) { const x = at && document.querySelector(`.filmwall [data-at="${at.film}"]`); if (x) { const r = x.getBoundingClientRect(); scrollBy({ top: r.top + at.part * r.height - middle(), behavior: 'instant' }); } }
addEventListener('pagehide', () => { try { sessionStorage.setItem('film-at', JSON.stringify({ hash: location.hash, at: filmAt() })); } catch { /* private window */ } });
function backToFilm() { try { const was = JSON.parse(sessionStorage.getItem('film-at')); if (was?.hash === location.hash && performance.getEntriesByType('navigation')[0]?.type === 'reload') goToFilm(was.at); } catch { /* nothing kept */ } }
/** A photo with a film on it, and under the same frame the photo without, so that swapping them moves nothing and loads nothing. */
function filmImg(x, look, name, size = 900) {
  const one = (l, alt, className) => h('img', { src: filmSrc(x.photo, l, size), loading: 'lazy', decoding: 'sync', alt: `${alt}, ${info(x.shot).name}`, className });
  const box = h('span', { className: 'pic' }, one(look, name, 'with'), look !== 'base' && x.base && one('base', 'Without a film', 'without'));
  return shaped(box, album_(), x.shot);
}
/** Shows every photo without its film, or with it again. */
let filmsOff = false;
function takeFilms(off) { filmsOff = off; document.body.classList.toggle('filmsoff', off); document.querySelectorAll('.offswitch').forEach((b) => { b.ariaPressed = String(off); }); }
const offSwitch = () => h('button', { className: 'offswitch', ariaPressed: String(filmsOff), title: 'Show every photo without its film (Space)', onclick: () => takeFilms(!filmsOff) }, 'Without films', h('kbd', {}, 'Space'));
// Space does the same from anywhere on these pages. If you got to a control with the Tab key, Space works that control, as usual.
let tabbed = false, spaceTaken = false;
addEventListener('pointerdown', () => { tabbed = false; }, true);
addEventListener('keydown', (e) => {
  if (e.key === 'Tab') tabbed = true;
  if (e.key !== ' ' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !onFilms(where().page) || e.target.matches('textarea, input:not([type=range])') || (tabbed && e.target.matches('button, select, summary'))) return;
  e.preventDefault(); spaceTaken = true;
  if (!e.repeat) takeFilms(!filmsOff);
}, true);
addEventListener('keyup', (e) => { if (e.key === ' ' && spaceTaken) { e.preventDefault(); spaceTaken = false; } }, true);
function filmCard(p, l, list) {
  const has = p.album.previews.photos.filter((x) => x.done.includes(l.id)), name = lookName(l), box = h('figure', { 'data-look': l.id, 'data-at': l.id });
  box.append(h('button', { className: 'shots', 'aria-label': `See ${name} large`, onclick: () => filmView(p.id, list, list.indexOf(l)) }, has.map((x) => filmImg(x, l.id, name))), h('figcaption', {}, h('span', {}, h('strong', {}, name), h('span', { className: 'small quiet' }, ` ${kindName(l.grp)}`)), h('span', { className: 'row' })));
  paintFilm(box, p, l);
  return box;
}
function paintFilm(box, p, l) {
  const using = p.album.film === lookName(l);
  box.classList.toggle('using', using);
  const row = box.querySelector('figcaption .row'), focus = [...row.children].indexOf(document.activeElement);
  row.replaceChildren(...filmButtons(p, l)); row.children[focus]?.focus({ preventScroll: true });
}
function filmButtons(p, l) {
  const kept = p.album.previews.kept.includes(l.id), using = p.album.film === lookName(l);
  if (where().page === 'whole') return [kept && h('button', { 'aria-label': `Take ${lookName(l)} off the shortlist`, onclick: () => takeOff(p, l) }, 'Take off'), useFilm(p, l, using)].filter(Boolean);
  const keep = where().page === 'shortlist' ? h('button', { 'aria-label': `Take ${lookName(l)} off`, onclick: () => takeOff(p, l) }, 'Take off')
    : h('button', { ariaPressed: String(kept), onclick: () => changeFilm('film-keep', { proposal: p.id, look: l.id, keep: !kept }) }, kept ? 'On my shortlist' : 'Shortlist');
  return [keep, useFilm(p, l, using)].filter(Boolean);
}
const useFilm = (p, l, using) => h('button', { ariaPressed: String(using), onclick: () => changeFilm('album', { action: { do: 'film', album: p.album.id, film: using ? '' : lookName(l) }, rev: S.rev }).then((ok) => { if (ok && using) toast(`${p.title} has no film now${p.album.upload ? ', so it is no longer chosen to upload' : ''}.`); }) }, using ? "This album's film" : 'Use this film');
/** Changes the page in place, so a wall of pictures never jumps. */
async function changeFilm(what, body) {
  const s = await post(what, body);
  if (!s) return false;
  S = s; const p = album_(); if (!p) return true; // you have left the page
  frameUp();
  if (where().page === 'whole') { draw(); return true; }
  const cards = [...document.querySelectorAll('[data-look]')];
  if (where().page === 'shortlist' && what === 'film-keep' && (body.keep || cards.length < 2)) draw();
  else for (const b of cards) if (where().page === 'shortlist' && !p.album.previews.kept.includes(b.dataset.look)) b.remove(); else paintFilm(b, p, S.looks.find((l) => l.id === b.dataset.look));
  if (onFilms(where().page)) { shortTools(p); fit(); }
  if (onFilms(where().page)) wayOn(p);
  filmView.paint?.();
  return true;
}
/** One film on all three photos, as large as the window, with a way to see the same photos without it. */
function filmView(id, list, at) {
  const box = $('big');
  const step = (d) => { at = Math.max(0, Math.min(list.length - 1, at + d)); paint(); };
  filmView.go = (look) => { at = shortlisted(album_()).findIndex((l) => l.id === look); paint(); };
  const paint = filmView.paint = () => {
    const p = album_();
    if (where().page === 'shortlist') { list = shortlisted(p); if (!list.length) return box.close(); at = Math.max(0, Math.min(list.length - 1, at)); }
    const l = list[at], has = p.album.previews.photos.filter((x) => x.done.includes(l.id));
    const shots = h('div', { className: 'shots' }, has.map((x) => filmImg(x, l.id, lookName(l), 1620)));
    shots.style.setProperty('--sum', sumOf(p, has.map((x) => x.shot))); shots.style.setProperty('--gaps', has.length - 1);
    box.replaceChildren(shots, h('div', { className: 'viewer' },
      h('button', { onclick: () => step(-1), disabled: at === 0 }, 'Previous'), offSwitch(), h('div', { className: 'about' }, h('span', {}, h('strong', {}, lookName(l)), ` · ${at + 1} of ${list.length}`)),
      h('span', { className: 'row' }, putBack(p), filmButtons(p, l)),
      h('button', { onclick: () => step(1), disabled: at === list.length - 1 }, 'Next'), h('button', { onclick: () => box.close() }, 'Close')));
  };
  box.onkeydown = (e) => { if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); };
  box.addEventListener('close', () => { filmView.paint = filmView.go = null; }, { once: true });
  paint(); box.showModal();
}

// ---- the whole album in film ----
let wholeFilm = '', wholeSide = remember('whole-side') === 'on', wholeAt = 0, wholeOf = 0;
/** What Lightroom still has to make for these films, and roughly how long that takes. One it couldn't do counts as missing, so it can be tried again. */
/** Whether Lightroom still has to try any film on any photo here. One it could not do was tried. */
const untried = (w) => w.photos.some((x) => w.looks.some((l) => !x.done.includes(l) && !x.failed.includes(l)));
function missing(w, looks) {
  const need = w.photos.map((x) => ({ fresh: !x.ready, n: looks.filter((l) => !x.done.includes(l)).length })), pictures = need.reduce((n, x) => n + x.n, 0);
  return { pictures, mins: Math.max(1, Math.round((pictures * S.filmSecs.picture + need.filter((x) => x.n && x.fresh).length * S.filmSecs.photo) / 60)) };
}
/** One photo in every film, stacked, so that changing the film moves nothing. */
function filmStack(x, looks, size = 1620) {
  const one = (l, className) => h('img', { src: filmSrc(x.photo, l, size), loading: 'lazy', decoding: 'sync', alt: `${info(x.shot).name}${l === 'base' ? ' without a film' : `, ${lookName(S.looks.find((y) => y.id === l))}`}`, className, 'data-film': l });
  const box = h('span', { className: 'stack' }, x.base ? one('base', 'without') : img(x.shot, size), looks.map((l) => (x.done.includes(l) ? one(l, 'with') : h('span', { className: 'with notyet', 'data-film': l }, h('span', {}, x.failed.includes(l) ? 'Lightroom could not do this one' : 'Not made in this film yet')))));
  return shaped(box, album_(), x.shot);
}
/** Shows this film in everything on the page, without redrawing it. */
function setWhole(l) {
  wholeFilm = l;
  document.querySelectorAll('.stack [data-film]').forEach((i) => i.classList.toggle('on', i.dataset.film === l));
  document.querySelectorAll('[data-to-film]').forEach((b) => { b.ariaPressed = String(b.dataset.toFilm === l); });
  const p = album_(), look = S.looks.find((x) => x.id === l); $('wholeuse')?.replaceChildren(...filmButtons(p, look));
}
const filmTabs = (looks) => h('div', { className: 'row filmtabs', role: 'group', 'aria-label': 'Film' }, looks.map((l, i) => h('button', { 'data-to-film': l, title: i < 9 ? `Press ${i + 1}` : '', onclick: () => setWhole(l) }, lookName(S.looks.find((x) => x.id === l)), i < 9 && looks.length > 1 && h('kbd', {}, i + 1))));

/** The album as it would look in each film you are considering: as a post you swipe through, or a row for each film. */
function wholePage() {
  const p = album_();
  if (!p) return location.replace(link('home'));
  if (wholeOf !== p.id) { wholeOf = p.id; wholeAt = 0; wholeFilm = ''; }
  const w = p.album.whole, looks = w.looks, own = looks.find((l) => lookName(S.looks.find((x) => x.id === l)) === p.album.film), need = missing(w, looks), just = own && missing(w, [own]);
  if (!looks.includes(wholeFilm)) wholeFilm = own ?? looks[0];
  wholeAt = Math.min(wholeAt, Math.max(0, w.photos.length - 1));
  const live = filmJob(p, 'whole') && making_(), at = waiting().findIndex((q) => q.album === p.id && q.kind === 'whole'), wait = at >= 0, broke = queue.items.find((q) => q.album === p.id && q.kind === 'whole' && q.problem);
  const words = (n, x) => `${count(x.pictures, 'picture')}, about ${count(x.mins, 'minute')}`, add = asked_() ? 'Add to the queue' : 'Make them';
  if (!looks.length || !w.photos.length) return show(h('p', {}, !p.album.shots.length ? 'Choose some photos for this album first.' : 'Shortlist the films you like first. Lightroom then puts each one on every photo here by itself, so you can compare the album from start to end.'), h('div', { className: 'row' }, h('a', { className: 'btn main', href: p.album.shots.length ? filmLink(p) : albumLink(p) }, p.album.shots.length ? 'Compare films' : 'Choose photos'), putBack(p)));
  const box = live ? [h('p', { className: 'state-line' }, `Lightroom is putting ${looks.length > 1 ? `your ${looks.length} films` : lookName(S.looks.find((x) => x.id === looks[0]))} on the whole album. You can work on another one.`), h('button', { onclick: () => load().then(draw) }, 'Show the ones made so far')]
    : wait ? [h('p', { className: 'state-line' }, `${at ? `${nth(at + 1)} in the queue` : 'Next in the queue'}, in ${count(waiting()[at].looks.length, 'film')}. ${queue.held ? 'The queue has stopped.' : 'It starts by itself.'}`), queue.held && h('p', { className: 'warn' }, queue.held),
      h('div', { className: 'row' }, queue.held && h('button', { className: 'main', onclick: () => queued({}) }, 'Try again'), makeNow(waiting()[at]), h('button', { onclick: () => queued({ remove: waiting()[at].id }) }, 'Take out of the queue'))]
    : early_ahead(p, 'whole') && !ahead().problem ? h('p', { className: 'state-line' }, `${count(need.pictures, 'picture')} still to make. Lightroom does it by itself, in the background.`)
    : need.pictures ? [broke ? ending({ state: 'stopped', error: broke.problem, logs: broke.logs }) : filmJob(p, 'whole') && failed(filming) && ending(filming), !untried(w) && h('p', {}, `Lightroom could not make ${count(need.pictures, 'picture')}.`),
      untried(w) && h('p', {}, `${looks.length > 1 ? `All ${looks.length} films` : lookName(S.looks.find((x) => x.id === looks[0]))} on ${count(w.photos.length, 'photo')}: ${words(looks, need)} still to make. Lightroom does it in the background.`),
      readyHere(p, w.photos), h('div', { className: 'row' }, h('button', { className: 'main', onclick: () => enqueue(p, looks) }, add), looks.length > 1 && just?.pictures > 0 && h('button', { onclick: () => enqueue(p, [own]) }, `Only ${p.album.film} (${words([own], just)})`))] : null;
  const anything = w.photos.some((x) => x.done.length), side = wholeSide && looks.length > 1, flip = (on) => { wholeSide = on; remember('whole-side', on ? 'on' : 'off'); draw(); };
  show(h('p', { className: 'quiet' }, 'For choosing a film. These are previews with only the brightness evened out, not finished photos. The edit is still yours to do in Lightroom.'), box && h('div', { className: 'found' }, box),
    anything && [h('div', { className: 'row tools' }, looks.length > 1 && h('div', { className: 'row', role: 'group', 'aria-label': 'Show' }, h('button', { ariaPressed: String(!side), onclick: () => flip(false) }, 'One film'), h('button', { ariaPressed: String(side), onclick: () => flip(true) }, 'All films')), side ? rowTools() : filmTabs(looks), offSwitch(), putBack(p), !side && h('span', { id: 'wholeuse', className: 'row' })),
      side ? albumRows(p, w) : oneFilm(p, w)]);
  setWhole(wholeFilm); fit();
}
function oneFilm(p, w) {
  const list = w.photos.map((x) => x.shot), of = new Map(w.photos.map((x) => [x.shot, x]));
  const post = post45(p, list, { key: 'whole', start: wholeAt, draw: (s) => filmStack(of.get(s), w.looks), open: (i) => wholeView(p, i), moved: (i) => { wholeAt = i; document.querySelectorAll('.whole .overview .ph').forEach((b, k) => b.setAttribute('aria-current', String(k === i))); } });
  const box = h('div', { className: 'whole one' }, post, h('div', { className: 'overview' }, w.photos.map((x, i) => h('button', { className: 'ph', 'aria-label': `Show ${info(x.shot).name}`, 'aria-current': String(i === wholeAt), onclick: () => post.go(i) }, filmStack(x, w.looks, 360)))));
  if (p.album.shape) box.style.setProperty('--post', RATIO[p.album.shape]);
  return box;
}
/** A row for every film, with the whole album from left to right. All rows scroll sideways as one, so each photo stays under itself. */
function albumRows(p, w) {
  const row = (l) => {
    const look = S.looks.find((x) => x.id === l), name = lookName(look);
    return h('section', { className: p.album.film === name ? 'using' : '', 'aria-label': name, 'data-look': l }, h('div', { className: 'head' }, h('strong', {}, name), h('span', { className: 'row' }, filmButtons(p, look))),
      h('div', { className: 'along' }, w.photos.map((x, i) => { const s = filmStack(x, [l], 900); s.querySelector('[data-film]:not(.without)').classList.add('stay'); return h('button', { className: 'ph', 'aria-label': `See ${info(x.shot).name} large in ${name}`, onclick: () => { setWhole(l); wholeView(p, i); } }, s); })));
  };
  const box = h('div', { className: 'whole rows', tabIndex: 0, role: 'group', 'aria-label': 'The whole album in each film', 'data-keep': `rows-${p.id}`, onscroll: () => markAlong() }, w.looks.map(row));
  box.style.setProperty('--sum', sumOf(p, w.photos.map((x) => x.shot))); box.style.setProperty('--gaps', w.photos.length - 1); return box;
}
/** How tall the rows are: at the least, all of the album fits the width, unless that makes the photos too small to judge. */
function fitRows() {
  const box = document.querySelector('.rows'), size = $('size'); if (!box) return;
  const all = (box.clientWidth - 8 - 6 * Number(box.style.getPropertyValue('--gaps'))) / Number(box.style.getPropertyValue('--sum')), least = Math.min(Math.max(all, 110), innerHeight * .45), most = Math.max(least, innerHeight * .75);
  box.style.setProperty('--wide', `${box.clientWidth - 8}px`); box.style.setProperty('--h', `${Math.floor(least + (most - least) * size.value / 100)}px`); markAlong();
}
function markAlong() {
  const box = document.querySelector('.rows'), on = $('along'), far = box.scrollWidth - box.clientWidth; if (!on) return;
  on.hidden = far < 2; const [back, next] = on.children; back.disabled = box.scrollLeft < 2; next.disabled = box.scrollLeft > far - 2;
}
const slideRows = (d) => { const box = document.querySelector('.rows'); box.scrollBy({ left: d * box.clientWidth * .8, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }); };
/** The size of the rows, and the way along an album that is wider than the window. */
const rowTools = () => [h('label', { htmlFor: 'size' }, 'Size'), h('input', { type: 'range', id: 'size', min: 0, max: 100, value: remember('album-row') ?? 0, oninput: (e) => { remember('album-row', e.target.value); fitRows(); } }),
  h('span', { id: 'along', className: 'row', hidden: true }, h('button', { 'aria-label': 'Earlier photos', onclick: () => slideRows(-1) }, '←'), h('button', { 'aria-label': 'Later photos', onclick: () => slideRows(1) }, '→'))];
/** One photo as large as the window. The film can be changed here too. */
function wholeView(p, at) {
  const box = $('big'), w = p.album.whole, last = w.photos.length - 1;
  const step = (d) => { at = Math.max(0, Math.min(last, at + d)); paint(); };
  const paint = () => {
    box.replaceChildren(h('div', { className: 'fitted' }, filmStack(w.photos[at], w.looks)), h('div', { className: 'row' }, h('button', { onclick: () => step(-1), disabled: at === 0 }, 'Previous'), h('span', {}, `${at + 1} of ${last + 1}`), filmTabs(w.looks), offSwitch(), h('span', { className: 'row' }, h('button', { onclick: () => step(1), disabled: at === last }, 'Next'), h('button', { onclick: () => box.close() }, 'Close'))));
    setWhole(wholeFilm);
  };
  box.onkeydown = (e) => { if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); };
  box.addEventListener('close', () => { document.querySelector('.whole.one .reel')?.scrollTo({ left: at * document.querySelector('.whole.one .reel').clientWidth, behavior: 'instant' }); }, { once: true });
  paint(); box.showModal();
}
// 1, 2, 3 change the film.
addEventListener('keydown', (e) => { const l = where().page === 'whole' && /^[1-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey && album_()?.album.whole.looks[e.key - 1]; if (l) setWhole(l); });

/** Saves what you think. "No" is what Remove says: it takes a theme you haven't picked off the list, and can be undone. */
async function verdict(p, v, note) {
  const was = p.verdict, send = () => post('verdict', { proposal: p.id, verdict: v, note });
  if (v !== 'no' || p.cleared || p.album) { const s = await send(); if (s) { S = s; draw(); } return; }
  if (await decided(p, send)) toast(`Removed ${p.title}. It's at the bottom of the page.`, () => verdict({ ...p, cleared: true }, was, note));
}

// ---- frame ----
const PAGES = { trips: ['Your trips', trips], home: ['Trip', null], albums: ['Trip', null], setup: ['Set-up', null], read: ['Set-up', readPage], look: ['Set-up', lookPage], places: ['Places', places], mark: ['Mark', marking], ideas: ['Your ideas', ownFirst], themes: ['Themes', themes], album: ['Choose photos', albumPage], films: ['Compare films', filmsPage], shortlist: ['Shortlist', shortlistPage], whole: ['Whole album', wholePage], upload: ['Choose what to upload', uploadPage], finish: ['Finish', finishPage], reset: ['Reset', resetPage] };
const SETUP = ['read', 'look', 'places', 'mark', 'ideas'], ALBUM = { album: 1, films: 2, shortlist: 2, whole: 3 };
/** Where a trip opens: set-up until that is done, then the first album that waits for you. */
function landing(page) {
  const list = albumsNow(), p = list.find((x) => standing(x).kind === 'you') ?? list.find((x) => standing(x).kind === 'work');
  if (page === 'setup' || !ready()) return link((setupSteps().find((s) => !s.done) ?? { page: ready() ? 'places' : 'ideas' }).page);
  if (list.length && !begun()) return link('themes');
  return p ? stepLink(p, standing(p).at) : list.length ? link(S.done.finish ? 'finish' : 'upload') : link('themes');
}

// The side panel. In a wide window it stays until you hide it, and that is remembered. In a narrow one it opens over the page and closes once you choose something.
const narrow = matchMedia('(max-width: 900px)');
let drawer = false;
const folded = () => (narrow.matches ? !drawer : remember('panel') === 'off');
function fold(away) { if (narrow.matches) drawer = !away; else remember('panel', away ? 'off' : 'on'); const at = document.querySelector('.tools') ? filmAt() : null; frameUp(); fit(); goToFilm(at); (away ? $('unfold') : $('fold'))?.focus({ preventScroll: true }); }
narrow.addEventListener('change', () => { drawer = false; if (S || where().page === 'trips') { frameUp(); fit(); } });

const albumItem = (p) => { const x = standing(p), page = where(), on = ALBUM[page.page] && page.id === p.id, cover = p.album.shots[0] ?? p.examples[0] ?? p.members[0]; return h('li', { className: `item ${x.kind}` }, h('a', { href: stepLink(p, x.at), 'aria-current': on ? 'true' : null }, cover ? img(cover, 360, '') : h('span', { className: 'nocover' }), h('span', {}, h('strong', {}, p.title), h('span', { className: 'say', 'data-say': p.id }, x.say),
  h('span', { className: 'pips', role: 'img', 'aria-label': `Step ${x.at} of 3, ${STEPS[x.at - 1].toLowerCase()}` }, STEPS.map((_, i) => h('i', { className: i + 1 < x.at || x.kind === 'done' ? 'past' : i + 1 === x.at ? 'now' : '' })))))); };
/** The trip from start to end, the same on every page: where you are in it, and a way to every part. Set-up opens into its steps while you are in it, and albums are always listed. */
function tripFlow(page) {
  const list = albumsNow(), on = SETUP.includes(page) ? 1 : page === 'themes' ? 2 : ALBUM[page] ? 3 : page === 'upload' ? 4 : page === 'finish' ? 5 : 0, sent = uploads(), free = candidates().length, copyOut = sent.filter((p) => sending(p).kind === 'you').length, busy = sent.some((p) => sending(p).kind === 'work'), steps = setupSteps(), at = steps.find((s) => !s.done), yours = list.filter((p) => standing(p).kind === 'you').length, over = list.filter((p) => standing(p).kind === 'done').length, go = begun();
  const more = S.picker.proposals.filter((p) => !p.cleared && !p.album && (p.passed || p.own || p.axis === 'asked')).length;
  // Claude's own themes stay out of sight until yours are written. Then Themes opens as soon as they are made, and until that leads to the page that says how it is going.
  const suits = S.gate.hidden && written(), looking = suits && searching(), stuck = suits && !looking && !waitsHere('suggest') && (S.search.held || searchNeeds() || S.search.problem), first = list.find((p) => standing(p).kind === 'you') ?? list[0];
  const themesSay = looking ? 'Claude is finding its own' : S.search.held && stuck ? "Claude's search has stopped" : stuck ? 'After places and marks' : suits ? "Claude's own are next" : !ready() ? 'After set-up' : list.length ? `${list.length} shortlisted${more ? `, ${more} left` : ''}` : more ? `${more} to go through` : 'Write your own, or ask for more';
  const stage = (n, t, href, say, { done, kind = '', go } = {}, inside) => {
    const words = [h('span', { className: 'num', 'aria-hidden': 'true' }, done ? '✓' : n), h('span', {}, h('strong', {}, t), h('span', { className: 'say' }, say))];
    return h('li', { className: `stage ${done ? 'done' : ''} ${kind}` }, href ? h('a', { href, onclick: go && ((e) => { e.preventDefault(); go(); }), 'aria-current': on === n ? (inside ? 'true' : 'page') : null }, words) : h('span', { className: 'shut' }, words), inside);
  };
  const sub = (s) => h('li', { className: s.work ? 'work' : s === at ? 'you' : '' }, h('a', { href: link(s.page), 'aria-current': s.page === page ? 'page' : null }, h('span', { 'aria-hidden': 'true' }, s.done ? '✓' : ''), h('span', {}, s.t, !s.done && h('span', { className: 'say' }, s.say))));
  const flow = h('ol', { className: 'flow', 'aria-label': 'This trip, step by step' },
    stage(1, 'Set-up', link('setup'), !at || ready() ? 'Photos, places and marks' : 'Once per trip', { done: ready() || !at }, (on === 1 || !ready() && at) && h('ul', { className: 'subs' }, steps.filter((s) => s.page !== 'ideas' || !ready()).map(sub))),
    stage(2, 'Themes', ready() ? link('themes') : suits && link('ideas'), themesSay, { done: ready() && S.shortlisted, kind: looking ? 'back' : stuck || ready() && !S.shortlisted ? 'yours' : '' }),
    stage(3, 'Albums', first && stepLink(first, standing(first).at), !list.length ? 'After your shortlist' : !go ? `${list.length} to go through next` : `${over} of ${list.length} done${yours ? `, ${yours} waiting for you` : ''}`, { done: S.shortlisted && over > 0 && over === list.length, kind: go && yours ? 'yours' : '', go: !go && ready() && toAlbums }, go && list.length > 0 && h('ul', { className: 'items' }, list.map(albumItem))),
    stage(4, 'Choose what to upload', list.length && link('upload'), busy ? 'Copying to folders' : copyOut ? `${copyOut} to copy to folders` : sent.length ? `${count(sent.length, 'album')} copied` : free && !S.done.finish ? `${free} to choose from` : 'Once an album has a film', { kind: busy ? 'work' : copyOut && !S.done.finish ? 'yours' : '' }),
    stage(5, 'Finish the trip', link('finish'), S.done.finish ? 'The originals are in the Bin' : 'Once those are in Lightroom', { done: !!S.done.finish }));
  flow.style.setProperty('--albums', list.length);
  return flow;
}

// ---- status ----
// One place, always there, that says what the tool is doing for you, how far it is, and what has to wait for it.
/** What can't go on until this step ends. Said on every one, also when that is nothing. */
function waitsFor(j) {
  const here = where().page !== 'trips' && j.trip === S.trip.id;
  if (j.step === 'prepare') return here && S.done.look ? "Claude's steps and new film previews wait for this." : 'Every other step of this trip waits for this.';
  if (j.step === 'look') return here && S.done.look ? "Claude's other steps wait for this." : 'Checking the places and finding themes wait for this.';
  if (j.step === 'suggest') return "Only Claude's themes wait for this.";
  if (j.step === 'gather') return "Only this theme's photos wait for it.";
  if (j.step === 'steer') return 'Only the new themes wait for this.';
  if (j.step === 'films') return j.kind === 'whole' ? 'Only the whole-album pictures of this album wait for it.' : "Only this album's film previews wait for it.";
  if (ALONE.includes(j.step)) return 'Leave the rest of this trip until this has finished.';
  return 'Nothing waits for this.';
}
const carryOn = (j) => (['prepare', 'finish', 'reset', 'export'].includes(j.step) ? '' : j.step === 'look' && !(where().page !== 'trips' && S.done.look) ? 'You can already mark photos.' : j.step === 'suggest' ? 'You can mark photos and write your own.' : 'You can carry on with everything else.');
const toJob = (j) => (j.step === 'films' ? toFilms(j) : j.step === 'export' ? link('upload', j.trip) : j.trip === null ? '#trips' : link({ prepare: 'read', look: 'look', suggest: 'ideas', finish: 'finish', reset: 'reset' }[j.step] ?? 'themes', j.trip));
/** What a step is for. It leads to its page, and is only text on that page: a trip still being read has no page of its own, only the start page. */
const aboutLink = (j, text) => { const to = toJob(j); return (to === '#trips' ? where().page === 'trips' : to === location.hash) ? h('p', { className: 'small' }, text) : h('a', { className: 'small', href: to }, text); };
/** One thing in the status: what it is, what it is for, how far, and what waits for it. `more` is left out when there are several things to show. */
const entry = (of, kind, title, { about, bar, far, say, more, warn, actions = [] }) => h('div', { className: `entry ${kind}`, 'data-of': of }, h('strong', {}, title), about, bar && h('progress', { ...(bar.total ? { max: bar.total, value: bar.done } : {}), 'aria-label': title }), far && h('p', { className: 'small far' }, far),
  actions.filter(Boolean).length > 0 && h('div', { className: 'acts' }, actions), warn && h('p', { className: 'small warn' }, warn), say && h('p', { className: 'small' }, say, more && h('span', { className: 'more' }, ` ${more}`)));
const small = (label, onclick, about) => h('button', { className: 'plain small', onclick, 'aria-label': about ?? null }, label);
const titleOf = (j) => (j.step === 'export' ? (j.album ? 'Copying an album to its folder' : 'Copying albums to their folders') : j.step === 'films' && j.kind === 'whole' ? 'Making the whole album in film' : j.step === 'suggest' ? 'Claude is finding themes' : j.step === 'gather' ? 'Claude is finding photos' : j.step === 'steer' ? 'Claude is finding more themes' : DOING[j.step]);
function jobEntry(j) {
  const theme = themeOf(j), stage = theme ? '' : stageOf(j), here = where().page !== 'trips' && j.trip === S.trip.id;
  const about = j.title || theme || (here ? '' : j.name), title = titleOf(j);
  return entry(j.step === 'export' ? 'copy' : j.step === 'films' ? 'films' : 'job', j.early ? 'back' : 'on', title, { about: about && aboutLink(j, about), bar: j,
    far: !j.total ? stage : COUNTS[j.stage] || !stage ? howFar(j) : `${stage}: ${howFar(j)}`, say: j.step === 'films' && queue.yielding ? `Pausing, so ${waiting()[0]?.title ?? 'another album'} can go first. Its finished pictures are kept, and it carries on after that.` : waitsFor(j), more: carryOn(j), actions: [j.step !== 'export' && small('Stop', () => stop(j))] });
}
/** A step of Claude's that stopped by itself. You may have been away when it did. */
function stoppedEntry(j) {
  if (where().page === 'trips' || j?.trip !== S.trip.id || j.step === 'suggest' && S.search.held || !['paused', 'stopped'].includes(j.state)) return null;
  return entry('ended', 'you', `${titleOf(j)}: ${j.state === 'paused' ? 'paused' : 'stopped'}`, { say: j.state === 'paused' ? "Your Claude plan's allowance is used up for now." : 'It ended before it was done. Finished work is kept.', actions: [h('a', { className: 'small', href: toJob(j) }, 'See why, and try again')] });
}
/** Claude's own first search for themes, while it waits for its turn, or for you after it stopped. */
const aloneEntry = (a) => entry(`alone-${a.trip}`, 'calm', "Claude's own themes: waiting", { about: tripName(a), say: busy_() ? `It starts by itself once ${onceDone()}.` : queue.asked.spent ? "Your Claude plan's allowance is used up for now." : '', actions: [queue.asked.spent && !running() && small('Start now', () => start('suggest', ofTrip(a.trip)))] });
const heldSays = (x) => (x.state === 'paused' ? "Your Claude plan's allowance is used up for now." : x.state === 'stopped' ? 'It ended before it was done. Finished work is kept.' : 'You stopped it. Finished work is kept.');
const heldEntry = () => { const x = where().page !== 'trips' && S.search.held; return x && entry('held', x.state === 'interrupted' ? '' : 'you', `Claude's own themes: ${x.state === 'paused' ? 'paused' : 'stopped'}`, { say: heldSays(x), actions: [small('Carry on', () => start('suggest'))] }); };
/** The start page has no trip of its own, so what is pressed there says which one it means. */
const ofTrip = (trip) => (where().page === 'trips' ? { trip } : {}), tripName = (r) => where().page === 'trips' && h('a', { className: 'small', href: link('home', r.trip) }, r.name);
const getReady = (on, label) => small(label, () => post('ready', { on, ...ofTrip(queue.ready.trip) }).then((s) => { if (s) { queue = s.queue; follow(); draw(); } }));
/** Lightroom getting the trip's photos ready for films. Only film previews wait for this. */
function readyEntry(r) {
  const of = `${r.done} of ${r.total} photos`;
  if (r.state === 'off') return entry('ready', '', 'Films not ready yet', { say: 'Lightroom can get every photo ready in the background, so film previews start right away.', actions: [getReady(true, `Start, about ${span(r.mins)}`)] });
  if (r.state === 'stopped') return entry('ready', '', 'Getting photos ready: stopped', { bar: r, far: of, warn: r.problem, actions: [getReady(true, 'Try again')] });
  if (r.state === 'paused') return entry('ready', '', 'Getting photos ready: paused', { bar: r, far: of, say: 'Only film previews need this.', actions: [getReady(true, 'Carry on')] });
  return entry('ready', 'back', 'Getting photos ready for films', { about: tripName(r), bar: r, far: of, warn: r.problem && `${r.problem} It tries again by itself.`,
    say: r.problem ? '' : r.state === 'waiting' ? (making_() ? `Waiting while ${filming.early ? '' : 'your '}film previews are made.` : queue.held ? 'Waiting until Lightroom can be opened.' : r.other ? `Waiting while Lightroom gets ${r.other} ready.` : 'Starting.') : `About ${span(r.mins)} left. Only film previews need this.`, more: r.problem || r.state === 'waiting' ? '' : 'You can carry on with everything else.', actions: [getReady(false, 'Pause')] });
}
/** The other shots of near-identical photos. They come last, and hardly anything needs them, so this is quieter. */
function spareEntry({ spares: s, problem }) {
  const far = `${s.done} of ${s.total} spare photos`, what = 'These are the other shots of near-identical photos.';
  if (s.state === 'stopped') return entry('spares', 'calm', 'Spare photos: stopped', { bar: s, far, warn: problem, say: 'Film previews work without them.', actions: [getReady(true, 'Try again')] });
  if (s.state === 'paused') return entry('spares', 'calm', 'Spare photos: paused', { bar: s, far, say: 'Film previews work without them.', actions: [getReady(true, 'Carry on')] });
  if (s.state === 'waiting') return entry('spares', 'calm', 'Spare photos: waiting', { far, actions: [getReady(false, 'Pause')] });
  return entry('spares', 'calm back', 'Getting spare photos ready', { bar: s, far, say: `In the background, about ${span(s.mins)} left. ${what} Nothing waits for them, unless you swap one into an album.`, actions: [getReady(false, 'Pause')] });
}
let queueOpen = true;
/** The albums that come next. Lightroom takes them one at a time. */
function queueEntry() {
  const list = waiting();
  if (!list.length) return null;
  return h('div', { className: 'entry', 'data-of': 'queue' }, queue.held && h('p', { className: 'small warn' }, queue.held, ' ', small('Try again', () => queued(ofTrip(list[0].trip)))),
    h('details', { open: queueOpen, ontoggle: (e) => { queueOpen = e.target.open; } }, h('summary', {}, `${count(list.length, 'album')} waiting`, h('span', { className: 'small' }, `Next: ${list[0].title}`)),
      h('ol', {}, list.map((q, i) => h('li', { 'data-of': q.id }, h('span', {}, h('a', { href: toFilms(q) }, q.title), h('span', { className: 'small' }, `${q.kind === 'whole' ? `Whole album in ${count(q.looks.length, 'film')}` : 'Film previews'}${q.togo ? `. Paused, ${count(q.togo, q.kind === 'whole' ? 'picture' : 'film')} to go` : ''}`)),
        h('div', { className: 'turns' }, list.length > 1 && [['up', '↑', !i], ['down', '↓', i === list.length - 1]].map(([to, sign, disabled]) => h('button', { className: 'arrow', 'data-turn': to, disabled, 'aria-label': `Move ${q.title} ${to}`, title: `Move ${to}`, onclick: () => turn(q, to) }, sign)),
          !queue.held && !queue.yielding && h('button', { className: 'plain small', 'data-turn': 'now', 'aria-label': `Make ${q.title} now`, onclick: () => turn(q, 'now') }, 'Make now'), h('button', { className: 'plain small', 'aria-label': `Take ${q.title} out of the queue`, onclick: () => queued({ remove: q.id, ...ofTrip(q.trip) }) }, 'Take out'))))),
      asked_() && small('Stop, and empty the queue', () => stop(filming, true))));
}
/** Film previews for the themes you picked, made before you ask for them. */
function earlyEntry() {
  const { items, problem } = ahead(), j = early_() ? filming : null, next = waiting()[0], one = items[0], also = j ? items : items.slice(1);
  if (!j && !one) return null;
  const whole = (x) => x.kind === 'whole', now = (x) => small('Make now', () => start('films', { album: x.album, trip: x.trip, looks: whole(x) ? x.looks : undefined }), `Make film previews for ${x.title} now`), name = (x) => h('a', { className: 'small', href: toFilms(x) }, x.title);
  const skip = (x) => small('Skip', () => post('early', { leave: x.album, whole: whole(x), trip: x.trip }).then((s) => { if (s) { queue = s.queue; filming = s.filming; follow(); draw(); } }), `Skip film previews for ${x.title}`);
  const more = also.length > 0 && h('details', { open: earlyOpen, ontoggle: (e) => { earlyOpen = e.target.open; } }, h('summary', { className: 'small' }, `${count(also.length, 'more album')} after it`), h('ol', {}, also.map((x) => h('li', { 'data-of': x.album }, name(x), h('div', { className: 'turns' }, now(x), skip(x))))));
  const e = j ? entry('early', 'back', whole(j) ? 'Putting your shortlist on the whole album' : 'Making film previews for a theme you shortlisted', { about: name(j), bar: j, far: j.total && COUNTS[j.stage] ? howFar(j) : stageOf(j),
    say: next && !queue.held ? `Pausing, so ${next.title} can go first. Its finished pictures are kept, and it carries on after that.` : 'Nothing waits for this. If you ask Lightroom for something, that goes first and this carries on afterwards.', actions: [small('Stop', () => stop(j))] })
    : problem ? entry('early', '', 'Film previews: stopped', { about: name(one), warn: problem, actions: [small('Try again', () => post('early', ofTrip(one.trip)).then((s) => { if (s) { queue = s.queue; filming = s.filming; follow(); draw(); } }))] })
    : entry('early', 'calm', whole(one) ? 'Your shortlist on the whole album: waiting' : 'Film previews for a theme you shortlisted: waiting', { about: name(one), say: queue.held ? 'Waiting until Lightroom can be opened.' : asked_() ? 'Waiting while what you asked for is made.' : 'It starts by itself once you have stopped choosing photos for a minute.', actions: [now(one), skip(one)] });
  if (more) e.append(more);
  return e;
}
let earlyOpen = false;
/** A step you asked for that waits for its turn. A new trip has no page yet. */
const askedEntry = (q) => { const here = where().page !== 'trips' && q.trip === S.trip.id, about = [!here && q.name, q.about.length > 0 && `${q.about[0]}${q.about.length > 1 ? `, and ${q.about.length - 1} more` : ''}`].filter(Boolean).join(': '); return entry(`asked-${q.id}`, '', `${WAITS[q.step]}: ${q.problem ? 'stopped' : 'waiting'}`, { about: about && aboutLink(q, about), warn: q.problem, say: waitingWords(q), actions: waitingButtons(q, 'plain small') }); };
function statusBox() {
  const r = queue.ready, now = [busy_() && job, !early_() && filming, copy].filter(live).map(jobEntry), alone = queue.asked?.alone ?? [], prep = r && r.state !== 'done' && readyEntry(r), spare = r?.state === 'done' && r.spares && r.spares.state !== 'done' && spareEntry(r), bad = r?.bad ?? 0;
  const wait = asked(), idle = !now.length && !wait.length && !waiting().length && !readying() && !early_() && !ahead().items.length && !running() && !alone.length;
  // What you asked for comes first, and what the tool does by itself below it, in the order Lightroom takes them.
  const back = [running() && job.early && jobEntry(job), ...alone.map(aloneEntry), earlyEntry(), r?.other && r.state === 'done' && entry('other', 'calm', 'Getting another trip ready', { say: `Lightroom is working on ${r.other}. Nothing here waits for it.` }), prep, spare].filter(Boolean);
  const all = [...now, !live(job) && stoppedEntry(job), heldEntry(), ...wait.map(askedEntry), queueEntry(), (/^(job|alone.*|early)$/.test(back[0]?.dataset.of) || readying()) && h('div', { className: 'behind', 'data-of': 'behind' }, h('strong', {}, 'In the background'), h('span', { className: 'small' }, 'What you ask for goes first.')), ...back].filter(Boolean);
  return h('section', { id: 'status', className: now.length + back.length + wait.length + (waiting().length ? 1 : 0) > 1 ? 'many' : '', 'aria-label': 'Status' },
    r?.state === 'done' && h('div', { className: 'films', 'data-of': 'done' }, h('strong', {}, '✓ Films ready'), tripName(r), h('p', { className: 'small' }, bad ? `${r.done} photos are ready. ${count(bad, 'photo')} could not be, and ${bad === 1 ? 'is' : 'are'} tried again when you use ${bad === 1 ? 'it' : 'them'}.` : all.length ? 'Film previews start right away.' : `All ${r.total} photos are ready, so film previews start right away.`)),
    idle && h('p', { className: 'small idle', 'data-of': 'idle' }, 'Nothing is running.'), all);
}
const span = (mins) => (mins < 90 ? count(mins, 'minute') : `${Math.round(mins / 30) / 2} hours`);
/** The same for the photos the films would go on, where you ask for them. */
function readyHere(p, photos) {
  const all = photos.length, left = photos.filter((x) => !x.ready).length, album = p.album.ready;
  if (!all || !S.lightroom) return null;
  return h('p', { className: 'small' }, left ? `${!album.total ? `${all - left} of these ${all} photos are ready` : all === album.total ? `${all - left} of the ${all} photos are ready` : `${all - left} of these ${all} photos are ready, and ${album.done} of ${album.total} in the album`}. Lightroom gets the rest ready first, about ${count(Math.max(1, Math.round(left * S.filmSecs.photo / 60)), 'minute')}.`
    : h('strong', {}, `✓ ${all === album.total ? `All ${all} photos are ready` : 'These photos are ready'}, so Lightroom starts right away.`));
}
function panel(page) {
  const box = $('side'), spots = () => [box, box.querySelector('.flow'), box.querySelector('.items'), box.querySelector('#status')], at = spots().map((x) => x?.scrollTop ?? 0);
  box.hidden = page === 'trips' || folded();
  document.body.classList.toggle('panelled', !box.hidden);
  if (box.hidden) return box.replaceChildren();
  box.setAttribute('aria-label', 'This trip');
  box.replaceChildren(h('div', { className: 'who' }, h('div', {}, h('h2', {}, S.trip.name), h('p', { className: 'leave' }, h('a', { href: '#trips', className: 'soft' }, 'All trips'), h('a', { href: link('reset'), className: 'soft', 'aria-current': page === 'reset' ? 'page' : null }, 'Reset this trip'))), h('button', { id: 'fold', className: 'small', onclick: () => fold(true) }, 'Hide')), tripFlow(page), statusBox());
  spots().forEach((x, i) => { if (x) x.scrollTop = at[i]; });
  // On a new page, where you are has to be in view, also far down a long list of albums.
  if (panel.at !== location.hash) { panel.at = location.hash; [...box.querySelectorAll('.flow [aria-current]')].at(-1)?.scrollIntoView({ block: 'nearest', behavior: 'instant' }); }
}
/** The status in a few words, for when the panel is hidden. */
function jobWords() {
  const r = queue.ready, s = r?.spares, albums = waiting().length, n = albums + asked().length, on = [job, filming].filter(live).sort((a, b) => !!a.early - !!b.early), now = on.map(doing), back = !copying() && on.every((j) => j.early);
  if (copying()) now.push(`Copying ${copy.title ?? 'an album'}`);
  if (r?.state === 'working') now.push(`Getting photos ready, ${r.done} of ${r.total} photos`);
  if (now.length) return { busy: true, back, say: `${now[0]}${now.length > 1 ? `, and ${now.length - 1} more running` : ''}${n ? `, ${n} waiting` : ''}` };
  if (n > albums) return { busy: false, say: `${WAITS[asked()[0].step]} waiting${albums ? `, and ${count(albums, 'album')}` : ''}` };
  if (n) return { busy: !queue.held, say: queue.held ? `Queue stopped, ${n} waiting` : `${count(n, 'album')} waiting` };
  if (r?.state === 'done') return { busy: s?.state === 'working', back: true, say: `✓ Films ready${s?.state === 'working' ? `, spare photos ${s.done} of ${s.total}` : ''}` };
  return r && r.state !== 'off' ? { busy: r.state === 'waiting', back: true, say: `Ready for films: ${r.done} of ${r.total} photos${{ paused: ', paused', stopped: ', stopped' }[r.state] ?? ''}` } : { busy: false, say: 'Nothing is running' };
}
/** The top of the page: the album's steps, and a way back to the panel when it is hidden. */
function header(page) {
  const p = ALBUM[page] && album_(), hidden = page !== 'trips' && folded(), done = p && passed(p), now = hidden && jobWords();
  $('nav').replaceChildren(...[hidden && h('button', { id: 'unfold', className: 'small', onclick: () => fold(false) }, 'Show trip'), p && h('h1', {}, p.title),
    p && h('ol', { className: 'five', 'aria-label': 'Steps of this album' }, STEPS.map((t, i) => h('li', {}, h('a', { href: stepLink(p, i + 1), className: done[i] ? 'done' : '', 'aria-current': ALBUM[page] === i + 1 ? 'step' : null }, h('span', { 'aria-hidden': 'true' }, done[i] ? '✓' : i + 1), t)))),
    now && h('button', { id: 'jobsay', className: `plain small ${now.busy ? 'machine' : ''} ${now.back ? 'back' : ''}`, onclick: () => fold(false) }, now.say)].filter(Boolean));
  const five = document.querySelector('.five'), on = five?.querySelector('[aria-current]'); if (on) five.scrollLeft = on.offsetLeft + on.offsetWidth - five.offsetLeft - five.clientWidth + 20;
  $('top').hidden = !$('nav').children.length && $('fresh').hidden;
  main.style.setProperty('--top', `${$('top').offsetHeight}px`);
}
/** Everything around the page itself. */
function frameUp() { const { page } = where(); panel(page); header(page); }
addEventListener('resize', () => main.style.setProperty('--top', `${$('top').offsetHeight}px`));
function draw() {
  const at = where().page;
  if (!PAGES[at][1]) return location.replace(landing(at));
  // Redrawing must not lose your place: keep the scroll of the page and of each photo strip, and the focus.
  const y = scrollY, kept = new Map([...document.querySelectorAll('[data-keep]')].map((x) => [x.dataset.keep, x.scrollLeft])), buttons = 'button, input, select, textarea, a', on = document.activeElement, part = on?.closest('#side, #top, main, #bar'), focus = part ? [...part.querySelectorAll(buttons)].indexOf(on) : -1, caret = (on?.id === 'idea' || on?.dataset?.name) && [on.selectionStart, on.selectionEnd], box = () => (on.id === 'idea' ? $('idea') : document.querySelector(`[data-name="${on.dataset.name}"]`));
  frameUp();
  main.className = ALBUM[at] || at === 'upload' ? 'full' : '';
  document.title = at === 'trips' ? 'Your trips' : `${ALBUM[at] && album_() ? album_().title : PAGES[at][0]} · ${S.trip.name}`;
  $('bar').hidden = true;
  drawing = true; try { PAGES[at][1](); } finally { drawing = false; }
  if (onFilms(at) && album_()) wayOn(album_());
  if (draw.at === location.hash) {
    document.querySelectorAll('[data-keep]').forEach((x) => { x.scrollTo({ left: kept.get(x.dataset.keep) ?? 0, behavior: 'instant' }); });
    scrollTo(0, y); (caret ? box() : part?.querySelectorAll(buttons)[focus])?.focus({ preventScroll: true });
    if (caret) box()?.setSelectionRange(...caret);
  } else scrollTo(0, 0);
  draw.at = location.hash;
}
let filmSpot = null; // where you were among all the films, for when you come back from the shortlist
addEventListener('hashchange', async () => {
  if (draw.at?.startsWith('#films/')) filmSpot = { hash: draw.at, at: filmAt() };
  takeFilms(false); trying = null; drawer = false;
  await load(); await openFilms(); draw();
  if (filmSpot?.hash === location.hash) goToFilm(filmSpot.at);
});
load().then(openFilms).then(() => { draw(); backToFilm(); }, () => { main.textContent = 'The tool is not running. Start it with: npm run albums -- serve'; });

// ---- updates ----
// The tool updates itself. An open page loads again by itself when you come back to it, and offers to before that.
let version = null;
async function checkVersion() {
  try {
    const now = (await (await fetch('/api/version')).json()).version;
    version ??= now;
    $('fresh').hidden = now === version; if (S || T.trips.length) header(where().page);
  } catch { /* restarting, or stopped */ }
}
const typing = () => /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName ?? '') || $('big').open;
$('fresh').addEventListener('click', () => location.reload());
document.addEventListener('visibilitychange', async () => { if (document.hidden) return; await checkVersion(); if (!$('fresh').hidden && !typing()) location.reload(); });
checkVersion(); setInterval(checkVersion, 30_000);
