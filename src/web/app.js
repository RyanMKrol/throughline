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
let markMore = null;     // carrying on after there are enough: 'more' for new photos, 'again' for the ones that have a mark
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

// ---- the look every page shares: a table, prints and a red pencil ----
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** A number from 0 to 1 that is always the same for a photo, so a print lies the same way each time the page is drawn. */
const rnd = (n) => { const x = Math.sin(n * 91.7 + 3.1) * 43758.5; return x - Math.floor(x); };
/** The red pencil: a loop drawn by hand round what you picked, with a white edge so it shows on red photos too. There are three, so neighbours don't look the same. */
const LOOPS = ['M27 2 C8 2.5 2 9 2.5 29 C3 50 1 72 3 87 C5 98.5 16 98.5 41 98 C66 97.5 85 100 94 96 C99.5 92 97.5 74 98 52 C98.5 28 99 11 93 4.5 C86 0 60 2 41 2.5 C30 3 21 5 14 9', 'M68 2.5 C40 1 14 1.5 6 5 C0 10 3 34 2 54 C1.5 76 1 91 7 96 C16 100 46 97 66 98 C84 98.5 95 98 97.5 89 C99 76 97 56 98 38 C98.5 18 97.5 7 88 3 C80 1 66 3.5 56 7', 'M17 5 C5 9 2 20 2.5 42 C3 62 1.5 80 4 91 C9 99.5 32 98 54 97.5 C76 97.5 90 99.5 96 93 C99 84 97.5 62 97.5 44 C97.5 24 98.5 8 91 4 C78 .5 50 2.5 34 2 C22 2 12 5 8 12'];
function loop(n = 0) {
  const make = (tag, props) => { const x = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(props)) x.setAttribute(k, v); return x; }, d = LOOPS[Math.abs(n) % 3];
  const s = make('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', class: 'loop', 'aria-hidden': 'true' }); s.append(make('path', { d, class: 'under' }), make('path', { d, class: 'pencil' })); return s;
}
/** The colour of the table under a page. An album in a film has the ground of that kind of film. Before that, and for a theme, it is the ground closest to its photos, worked out here once from the small pictures and kept in this browser. Pages about the whole trip have the house colour. */
const HOUSE = 3, finding = new Set();
function groundOfPhotos(key, shots) {
  const name = `ground-${key}`, was = remember(name); if (was) return Number(was);
  const some = shots.filter((_, i) => i % Math.ceil(shots.length / 24) === 0);
  if (some.length > 2 && !finding.has(name)) { finding.add(name); measure(some).then((g) => { remember(name, g); if (S) setTable(); }, () => {}); } // a picture that isn't there yet is tried again on the next visit
  return HOUSE;
}
async function measure(shots) {
  const c = document.createElement('canvas'); c.width = c.height = 24; const g = c.getContext('2d', { willReadFrequently: true }); let x = 0, y = 0, n = 0;
  for (const s of shots) {
    const im = new Image(); im.src = src(s); await im.decode(); g.drawImage(im, 0, 0, 24, 24); const { data } = g.getImageData(0, 0, 24, 24);
    for (let i = 0; i < data.length; i += 4) { const [r, gr, b] = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255], v = Math.max(r, gr, b), d = v - Math.min(r, gr, b); n++; if (!d) continue; const hue = (v === r ? ((gr - b) / d + 6) % 6 : v === gr ? (b - r) / d + 2 : (r - gr) / d + 4) * Math.PI / 3, k = (d / v) ** 2 * v; x += k * Math.cos(hue); y += k * Math.sin(hue); }
  }
  const hue = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360; // a vivid colour counts for more than a pale one
  return Math.hypot(x, y) / n < .045 ? 0 : hue < 17 || hue >= 275 ? 1 : hue < 42 ? 3 : hue < 150 ? 5 : hue < 195 ? 2 : 4;
}
const groundOfTheme = (p) => { const look = p.album?.film && S.looks.find((l) => lookName(l) === p.album.film); return look ? groundOf(look.grp) : `var(--ground-${groundOfPhotos(p.id, p.examples.length ? p.examples : p.members)})`; };
function setTable() {
  const { page, id } = where(), p = page === 'themes' ? S.picker.proposals.find((x) => x.id === themeNow) : page !== 'trips' && (ALBUM[page] || page === 'review') && S.picker.proposals.find((x) => x.id === id && x.album), one = page === 'whole' && !wholeSide && S.looks.find((l) => l.id === wholeFilm);
  const dark = p && page === 'films' && developing(p); document.body.classList.toggle('darkroom', !!dark);
  document.body.style.setProperty('--table', dark ? '#34090a' : one ? groundOf(one.grp) : p ? groundOfTheme(p) : `var(--ground-${HOUSE})`);
}

/** A photo as a print: white paper round it, in its own shape. */
const snap = (s, size = 900, { tag = 'div', cls = '', ...more } = {}, ...kids) => { const e = h(tag, { className: `snap ${cls}`, ...more }, img(s, size, tag === 'button' ? '' : undefined), kids); e.style.setProperty('--r', info(s).ratio); return e; };
/** A picture goes from where it was to where it lives now. */
function fly(from, to, src) {
  if (!from || !to || still()) return;
  const r = to.getBoundingClientRect(), f = h('img', { src, alt: '', className: 'flying' }); Object.assign(f.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` }); document.body.append(f); to.style.visibility = 'hidden';
  const x = from.left + from.width / 2 - r.left - r.width / 2, y = from.top + from.height / 2 - r.top - r.height / 2, k = from.width / (r.width || 1);
  f.animate([{ transform: `translate(${x}px, ${y}px) scale(${k})` }, { transform: `translate(${x * .4}px, ${y * .55 - 50}px) scale(${1 + (k - 1) * .45}) rotate(6deg)`, offset: .5 }, { transform: 'none' }], { duration: 520, easing: 'cubic-bezier(.4, 0, .2, 1)' }).finished.finally(() => { f.remove(); to.style.visibility = ''; });
}
/** A print you left goes off the table by itself, to the left, or up for a maybe. What comes next is there at once, so nothing waits for it. */
function slideOff(node, up) {
  if (!node || still()) return; const r = node.getBoundingClientRect(), g = node.cloneNode(true); g.querySelectorAll('.stamp').forEach((x) => x.remove());
  g.className = `${node.className} off-table`; g.classList.remove('deal', 'loose', 'held'); g.setAttribute('aria-hidden', 'true'); Object.assign(g.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` }); g.style.removeProperty('--x'); g.style.removeProperty('--y'); g.style.removeProperty('--turn'); document.body.append(g);
  g.animate([{ transform: 'none', opacity: 1 }, { transform: up ? 'translateY(-420px) rotate(4deg)' : 'translateX(-620px) rotate(-16deg)', opacity: 0 }], { duration: 300, easing: 'ease-in' }).finished.finally(() => g.remove());
}
const stamps = (yes, no, up) => [h('span', { className: 'stamp yes', 'aria-hidden': 'true' }, yes), h('span', { className: 'stamp no', 'aria-hidden': 'true' }, no), up && h('span', { className: 'stamp up', 'aria-hidden': 'true' }, up)];
/** Something you pick up and drop: to the right is yes, to the left no, and up is maybe where there is one. The page isn't drawn again while you hold it. */
function pickUp(node, { yes, no, up }) {
  let from = null, x = 0, y = 0;
  const say = (c, v) => { const s = node.querySelector(`.stamp.${c}`); if (s) s.style.opacity = Math.max(0, v); }, rising = () => !!up && -y > Math.abs(x);
  const move = () => { node.style.setProperty('--x', `${x}px`); node.style.setProperty('--y', `${y}px`); node.style.setProperty('--turn', `${x / 28}deg`); say('yes', rising() ? 0 : x / 110); say('no', rising() ? 0 : -x / 110); say('up', rising() ? -y / 90 : 0); };
  const end = (keep) => { if (!from) return; from = null; node.classList.remove('held'); const again = sorting?.again; sorting = null; if (keep && rising() && y < -110) return up(); if (keep && !rising() && Math.abs(x) > 120) return x > 0 ? yes() : no(); x = y = 0; move(); if (again) draw(); };
  node.classList.add('loose');
  node.addEventListener('pointerdown', (e) => { if (sorting || e.button || !e.isPrimary || e.target.closest('button, a, input, textarea, select')) return; from = [e.clientX, e.clientY]; node.setPointerCapture(e.pointerId); node.classList.add('held'); node.classList.remove('deal'); sorting = { stop: () => end(false), again: false }; });
  node.addEventListener('pointermove', (e) => { if (!from || !e.isPrimary) return; x = e.clientX - from[0]; y = up ? Math.min(24, e.clientY - from[1]) : 0; move(); });
  node.addEventListener('pointerup', () => end(true)); for (const k of ['pointercancel', 'lostpointercapture']) node.addEventListener(k, () => end(false));
  return node;
}
/** The switch some pages have between one thing at a time and all of them. Kept in this browser. */
const allAtOnce = (key) => remember(`view-${key}`) === 'all';
const oneOrAll = (key) => h('div', { className: 'row switch', role: 'group', 'aria-label': 'Show' }, [['one', 'One at a time'], ['all', 'All at once']].map(([v, label]) => h('button', { ariaPressed: String(allAtOnce(key) === (v === 'all')), 'data-view': v, onclick: () => { remember(`view-${key}`, v); draw(); scrollTo(0, 0); } }, label)));
/** The question a page asks, with what it is about below it, and what else you can do there in the corner. */
const asks_ = (title, say, ...corner) => h('header', { className: 'question' }, h('div', {}, h('h1', {}, title), say && h('p', { className: 'quiet' }, say)), corner.some(Boolean) && h('div', { className: 'row corner' }, corner));
/** The tray along the bottom: what it holds in words, the things themselves, and the way on. */
function trayOf(say, items, ...ways) { $('bar').hidden = false; $('bar').replaceChildren(...[h('strong', { className: 'say' }, say), items, h('div', { className: 'row' }, ways)].filter(Boolean)); }

// Pages that fill the window leave room for the tray, however many rows it needs.
new ResizeObserver(([e]) => { const tall = e.target.offsetHeight; if (tall) document.documentElement.style.setProperty('--bar', `${tall}px`); }).observe(document.querySelector('#bar'));
let toastTimer;
function toast(text, undo) {
  ([$('jobs'), $('naming'), $('spread')].find((d) => d.open) ?? document.body).append($('toast')); // over all jobs, or a title being typed, when those are open
  $('toast').replaceChildren(h('p', { className: 'row' }, text, undo && h('button', { onclick: () => { $('toast').replaceChildren(); undo(); } }, 'Undo')));
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').replaceChildren(), undo ? 10000 : 6000);
}

/** The address holds the page and the trip, such as #albums/3, so reloading and Back keep your place. */
const where = () => { const [page, trip, id, from] = location.hash.slice(1).split('/'); return { page: PAGES[page] ? page : 'trips', trip, id: Number(id), from }; };
let edits = 0; // what the page has changed so far. What was read before the last of it is out of date
/** A trip whose originals went to the Bin is done. It has one page, and every other address of it leads there. */
const shut = () => where().page !== 'trips' && !!S?.done?.finish;
const link = (page, trip = S?.trip?.id) => (page === 'trips' ? '#trips' : `#${page}/${trip}`);
async function load() {
  await saving;
  const { page, trip } = where();
  if (page === 'trips') { T = await (await fetch('/api/trips')).json(); job = T.job; filming = T.filming; queue = T.queue; copy = null; }
  else {
    const seen = edits, r = await fetch(`/api/state${trip ? `?trip=${encodeURIComponent(trip)}` : ''}`), s = await r.json();
    if (seen !== edits) return load(); // it would undo on the page what you did meanwhile, and refuse what you do next
    if (!r.ok || !s.trip) { location.replace('#trips'); return load(); }
    if (S?.trip?.id !== s.trip.id) { markAt = null; markMore = null; idea = ''; asking = null; openThemes.clear(); }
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
  edits++; return data;
}

// ---- running a step ----
const DOING = { prepare: 'Reading the photos', look: 'Claude is looking', suggest: 'Finding albums', gather: 'Finding photos', steer: 'Finding more themes', advise: 'Claude is trying films', review: 'Claude is having a last look', films: 'Making film previews', finish: 'Finishing the trip', reset: 'Resetting the trip' };
const doingNow = (j) => (j.file ? 'Bringing the trip back' : DOING[j.step]); // from its backup
const running = () => job?.state === 'running';
const copying = () => copy?.state === 'running';
/** A step of Claude's or a read that you asked for. Claude's own search for themes is background work: it makes way for these. */
const busy_ = () => running() && !job.early;
const live = (j) => j?.state === 'running', making_ = () => live(filming), readying = () => [queue.ready?.state, queue.ready?.spares?.state].some((s) => s === 'working' || s === 'waiting') || !!queue.ready?.other || ahead().items.length > 0 && !ahead().problem || !!queue.tidying;
/** Film previews the tool makes before you ask: the one running now, what is still to come, and what stopped it. The rest of the film work is what you asked for. */
const ahead = () => ({ items: [], left: [], problem: '', ...queue.early }), early_ = () => making_() && !!filming.early, early_ahead = (p, kind = 'three') => ahead().items.some((x) => x.album === p.id && x.kind === kind), asked_ = () => making_() && !filming.early;
let timer;
const toldReady = new Set(); // the trips whose photos were already said to be ready. Swapping one in can undo that for a moment
/** Asks how the running step is getting on, and refreshes the page once it ends. */
function follow() {
  clearTimeout(timer);
  if (!running() && !making_() && !copying() && !readying() && !queue.writing?.length) return;
  timer = setTimeout(async () => {
    let now;
    const were = [job, filming, copy].map((j) => (live(j) ? j : null)), had = queue.ready, wrote = queue.writing?.length ?? 0;
    try { now = await (await fetch(`/api/job${S && where().page !== 'trips' ? `?trip=${S.trip.id}` : ''}`)).json(); } catch { return follow(); }
    job = now.job; filming = now.filming; queue = now.queue; copy = now.copy;
    // The next one can have started already, so how the last one ended is in "last".
    const overs = were.flatMap((was, i) => { if (!was) return []; const is = [job, filming, copy][i], last = [now.last, now.lastFilms][i]; return is?.started === was.started ? (live(is) ? [] : [is]) : [last?.started === was.started ? last : was]; });
    const readied = had && had.state !== 'done' && queue.ready?.state === 'done' && had.trip === queue.ready.trip;
    if ((wrote || queue.writing?.length) && where().page === 'upload' && wrote !== queue.writing?.length) { await openPosts(false); return draw(); }
    // One run finds photos for several themes, so each is shown as soon as its own are found.
    const another = live(were[0]) && live(job) && job.step === 'gather' && were[0].stage !== job.stage;
    if (!overs.length && !readied && !another && live(job) === !!were[0] && live(filming) === !!were[1] && had?.state === queue.ready?.state) { tick(); await fillIn(); return follow(); }
    await load();
    // What Claude found among the films changes one button there, so a wall of pictures you are going through stays as it is.
    if (overs.length && overs.every((x) => x.step === 'advise') && !another && !readied && where().page === 'films' && album_() && $('kept')) { frameUp(); shortTools(album_()); wayOn(album_()); } else draw();
    if (readied && !toldReady.has(had.trip)) { toldReady.add(had.trip); toast(`${queue.ready.name}: every photo is ready for films.`); }
    for (const over of overs) ended(over);
  }, running() || making_() || copying() || queue.writing?.length ? 1000 : 4000);
}
/** Says how a step ended. */
function ended(over) {
  if (over.half) return; // Claude is waiting for Lightroom, and goes on after
  if (over.kind === 'ideas') { if (over.state === 'stopped') toast(`${over.title}: some photos couldn't be put in its film. ${over.error}`); return; }
  if (over.step === 'advise') return; // you find out on the way to your whole album
  if (over.step === 'export') { if (over.state === 'done') toast(`${over.title ?? over.name}: ${over.title ? 'copied to its folder' : 'your albums are copied to folders'}.`); return; }
  if (over.step === 'films' && over.state === 'stopped') toast(`${over.title}: ${over.kind === 'whole' ? 'the whole album stopped. Its "Pick the film" step' : 'the film previews stopped. Its "Compare films" step'} says why.`);
  if (over.state === 'done') {
    // A new trip only has a page once its photos are read.
    const made = over.step === 'prepare' && over.trip === null && T.trips.find((t) => t.name === over.name);
    if (made && where().page === 'trips') location.hash = link('home', made.id);
    toast(`${over.title ?? over.name}: ${{ prepare: over.file ? 'back, just as it was.' : 'every photo is in.', look: 'Claude has seen every photo.', suggest: S?.gate?.hidden ? `Claude's themes are in. Write ${S.gate.need - S.gate.have} more of your own to see them.` : "Claude's themes are in.", gather: over.stage === 'name your themes' ? 'your themes have titles.' : 'the photos are found.', steer: 'Claude has finished looking.', review: 'Claude has had its last look.', films: over.kind === 'whole' ? 'the whole album is in your films.' : 'film previews are in.', finish: "that's a wrap. The originals are in the Bin.", reset: 'all cleared. Your photos were not touched.' }[over.step]}`);
    if (over.step === 'reset') startAgain(over.trip);
  }
}
let before = null; // the trip being reset: { trip, folder, name, again }
/** Once a trip is cleared, its folder and name are filled in on the first page, so reading it again is one press. */
async function startAgain(trip) {
  if (S?.trip?.id === trip) S = null;
  const b = before; before = null;
  if (b?.trip !== trip || !b.again || fresh || where().page !== 'trips') return;
  const p = await post('folder', { folder: b.folder }); if (p) { fresh = { ...p, name: b.name, anew: true }; draw(); }
}
/** Shows how far things are, in place, so nothing you are pointing at is taken away. */
function tick() {
  for (const x of document.querySelectorAll('#side [data-say]')) { const p = S.picker.proposals.find((y) => y.id === Number(x.dataset.say)); if (!p?.album) continue; const now = standing(p), item = x.closest('.item'); if (item && !item.classList.contains(now.kind)) item.replaceWith(albumItem(p)); else x.textContent = now.say; }
  settleAlbums();
  if ($('status')) sync($('status'), statusBox());
  paintJobs();
  if ($('going') && album_()) $('going').textContent = goingWords(album_());
  if ($('jobsay')) { const w = jobWords(); $('jobsay').textContent = w.say; $('jobsay').classList.toggle('machine', w.busy); $('jobsay').classList.toggle('back', !!w.back); }
}
/** Makes an element on the page say what a fresh one says. What didn't change stays, so a button you are pressing or a list you opened isn't taken away. */
function sync(old, now) {
  const same = (a, b) => a.nodeType === b.nodeType && (a.nodeType !== 1 || a.tagName === b.tagName && a.dataset.of === b.dataset.of && a.childNodes.length === b.childNodes.length && (!a.matches('a, button') || a.textContent === b.textContent && a.href === b.href));
  if (!same(old, now)) return old.replaceWith(now);
  if (old.nodeType !== 1) { if (old.data !== now.data) old.data = now.data; return; }
  if (old.className !== now.className) old.className = now.className;
  for (const k of ['aria-label', 'aria-valuenow', 'max', 'value', 'style', 'disabled']) if (now.hasAttribute(k)) old.setAttribute(k, now.getAttribute(k)); else old.removeAttribute(k);
  const fresh = [...now.childNodes]; [...old.childNodes].forEach((x, i) => sync(x, fresh[i]));
}
/** The stages that count things you know, and what those are. The rest count batches or comparisons, which look like a wrong number of photos, so they show a percentage. */
const COUNTS = { 'read photos': 'photos', 'match the photos': 'photos', 'get the photos ready': 'photos', 'put the films on the photos': 'pictures', 'check every original': 'files', 'move to the Bin': 'files', 'go through the photos left out': 'albums', 'look at each album': 'albums' }, ALONE = ['finish', 'reset']; // those two never wait in the queue
/** Comparing films counts films, because every film is on the same few photos: "470 of 578 pictures" was read as a number of photos. */
const howFar = (j, short) => (!j.total ? '' : j.stage === 'put the films on the photos' && j.kind === 'ideas' ? `${j.done} of ${count(j.total, 'photo')}` : j.stage === 'put the films on the photos' && j.kind !== 'whole' ? `${j.done} of ${count(j.total, 'film')}${j.photos && !short ? `, on ${count(j.photos, 'photo')}` : ''}` : j.stage === 'put the films on the photos' && j.photos && !short ? `${j.done} of ${count(j.total, 'picture')}, ${count(j.photos, 'photo')} in ${count(j.films, 'film')}` : COUNTS[j.stage] ? `${j.done} of ${j.total} ${COUNTS[j.stage]}` : `${Math.floor((100 * j.done) / j.total)}%`);
/** What a stage does, as the pages say it. The pages call near-identical photos lookalikes. Reading finds them, and Claude later picks the best of each set, so the two must not sound alike. */
const STAGES = { 'read photos': 'Reading photos', 'match the photos': 'Matching your photos', 'put the trip back': 'Putting everything back', 'save a backup': 'Saving a backup', 'group near-identical photos': 'Spotting lookalikes', 'choose the best of near-identical photos': 'Picking the best of the lookalikes', 'describe every photo': 'Writing a note on every photo', 'group photos of the same subject': 'Matching up subjects', 'guess the places': 'Naming the places', 'go through the photos left out': 'Going through what you left out', 'look at each album': 'Going over each album', 'look at them together': 'Picturing them on your feed' };
const stageOf = (j) => STAGES[j.stage] ?? j.stage[0].toUpperCase() + j.stage.slice(1);
/** The running step in a few words, such as "Making previews, 128 of 207 films". */
const doing = (j) => `${j.step === 'films' ? (j.stage === 'get the photos ready' ? 'Getting its photos ready' : j.kind === 'whole' ? 'Making the whole album' : j.kind === 'ideas' ? "Trying Claude's picks in your film" : 'Making previews') : doingNow(j)}${j.total ? `, ${howFar(j, true)}` : ''}`;
const stop = (j, all) => post('stop', { films: j.step === 'films', all });
/** Says on a page that something is being worked on. How far it is, and Stop, are only in the status, so they are never there twice. */
const onIt = (words, back) => h('p', { className: `onit ${back ? 'back' : ''}` }, words);
/** How the last try ended, when it didn't finish. */
const ending = (job_ = job) => h('div', { className: 'ended' }, h('p', { className: 'warn' }, job_.state === 'paused' ? "Paused: your Claude plan's allowance is used up for now. Try again once it resets." : job_.state === 'interrupted' ? 'Stopped before it finished.' : `It stopped: ${job_.error}`),
  h('p', { className: 'small quiet' }, 'Nothing is lost. Trying again carries on from there.', job_.logs && ' Logs: ', job_.logs && h('code', {}, job_.logs)));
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
/** One photo, as large as the window. On an album page it can also be chosen from here. With an album (its theme's number) it shows as it will be posted: in the album's shape, your crop and its film. On the last look it can be taken out from here too. */
function view(list, at, choose, id) {
  const box = $('big'), paint = () => {
    const p = id && albumsNow().find((y) => y.id === id), out = p && where().page === 'review'; if (out) { list = p.album.shots; at = Math.min(at, list.length - 1); }
    const s = list[at], x = info(s), mine = choose && album_().album.shots.includes(s);
    // Each button has its own place, whatever the name or the number of frames, so it doesn't move from photo to photo.
    box.replaceChildren(p ? h('div', { className: 'fitted' }, shaped(h('div', { className: 'stack' }, h('img', { src: inFilm(p, s, 1620) || src(s, 1620), alt: `${info(s).name}, as it is in the album` })), p, s)) : bigImg(s, 1620), h('div', { className: 'viewer' },
      h('button', { onclick: () => step(-1), disabled: at === 0 }, 'Previous'), h('div', { className: 'about' }, h('span', {}, `${x.name} · ${x.when}${choose && standout(album_(), s) && remember('labels') !== 'off' ? " · Claude's standout" : ''}`),
      choose && x.frames.length > 0 && h('span', { className: 'row' }, 'Similar frames: ', x.frames.map((f, i) => h('button', { ariaPressed: String(f.id === x.lead), 'aria-label': `Frame ${i + 1}, ${f.name}`, onclick: () => frame(s, f.id).then(paint) }, i + 1)))),
      choose && h('button', { className: `choose ${mine ? '' : 'main'}`, onclick: () => choose(s).then(paint) }, pressWords(mine)),
      out && [h('button', { disabled: !(canUndo() && undoing.album === id), onclick: async (e) => { e.currentTarget.disabled = true; await undoIt(); paint(); } }, 'Undo'), h('button', { disabled: list.length < 2, onclick: async (e) => { e.currentTarget.disabled = true; await takeOut(p, s); paint(); } }, 'Take it out')],
      h('button', { onclick: () => step(1), disabled: at === list.length - 1 }, 'Next'), h('button', { onclick: () => box.close() }, 'Close')));
  };
  const step = (d) => { at = Math.max(0, Math.min(list.length - 1, at + d)); paint(); };
  swipes(box, step);
  box.onkeydown = (e) => { if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); };
  paint(); box.showModal();
}
const photo = (s, list, extra = {}) => h('button', { className: 'ph', type: 'button', onclick: () => view(list, list.indexOf(s), null, extra.album), 'aria-label': `Open ${info(s).name}` }, bigImg(s, extra.size));

/** On a touch screen a swipe goes to the next or the previous one. Not while the picture is pinched larger, nor on something that scrolls sideways itself. */
function swipes(box, step) {
  let from = null;
  box.ontouchstart = (e) => { from = e.touches.length === 1 && (visualViewport?.scale ?? 1) < 1.05 && !e.target.closest('.filmtabs, input') ? e.touches[0] : null; };
  box.ontouchend = (e) => { if (!from) return; const to = e.changedTouches[0], x = to.clientX - from.clientX, y = to.clientY - from.clientY; from = null; if (Math.abs(x) > 50 && Math.abs(x) > 2 * Math.abs(y)) step(x < 0 ? 1 : -1); };
  box.ontouchcancel = () => { from = null; };
}

/** An album as a post: one large photo at a time, swiped in order, in the album's shape. Until it has one, tall photos are trimmed to 4:5 and wide ones have bands. Its place is kept when the page redraws. */
function post45(p, list, { draw = (s) => bigImg(s, 1620), open = (i) => view(list, i), key = 'reel', start = 0, moved = () => {} } = {}) {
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
      h('span', { className: 'pile covers', 'aria-hidden': 'true' }, t.covers.map((s) => h('img', { src: frameSrc(s, 900), alt: '', onload: (e) => e.target.classList.toggle('wide', e.target.naturalWidth > e.target.naturalHeight) }))),
      h('span', { className: 'what' }, h('strong', {}, t.name), h('span', { className: 'small quiet' }, [days(t), count(t.photos, 'photo'), t.picked && `${count(t.picked, 'album')}${t.finished ? '' : ' picked'}`].filter(Boolean).join(' · ')),
        h('span', { className: 'small' }, running() && job.trip === t.id ? `${doingNow(job)}…` : t.finished ? 'All boxed up' : `Next: ${t.next}`))))))
      : !making && h('p', { className: 'quiet' }, 'Nothing here yet. Been anywhere nice?'),
    !making && newTrip(mine && failed()),
    T.atLogin !== null && h('section', { className: 'new' }, h('label', { className: 'row' }, h('input', { type: 'checkbox', checked: T.atLogin, onchange: async (e) => { const r = await post('login', { on: e.target.checked }); T.atLogin = r ? r.atLogin : T.atLogin; draw(); } }), 'Start this tool when I log in to my Mac'),
      h('p', { className: 'small quiet' }, 'So this page always works. Changes count from your next log-in.')));
}
function newTrip(stopped) {
  if (stopped && !fresh) return h('section', { className: 'new' }, h('h2', {}, job.name), h('p', { className: 'small quiet' }, job.folder), ending(),
    h('div', { className: 'row' }, h('button', { className: 'main', onclick: () => create(job.folder, job.name, job.file && { file: job.file, less: job.less }) }, 'Try again'), job.file && /in that folder/.test(job.error) && h('button', { onclick: () => create(job.folder, job.name, { file: job.file, less: true }) }, 'Go on without them'), h('button', { onclick: () => { fresh = { folder: '' }; draw(); } }, 'Choose another folder')));
  const f = fresh ?? { folder: '' }, looks = !f.lines && !!f.made;
  const check = async (folder, file) => { const p = await post('folder', { folder, file }); if (p) { fresh = p; draw(); } };
  const old = f.lines && !f.problem && f.backup, read = !old || f.anew || !!old.problem; // a backup that goes with these photos comes first, unless you want to start with nothing
  const path = h('input', { type: 'text', id: 'folder', value: f.folder, placeholder: '~/Pictures/Lisbon', spellcheck: false, autocomplete: 'off', onkeydown: (e) => { if (e.key === 'Enter') check(path.value); }, oninput: () => { if (fresh?.lines) { fresh = { folder: path.value }; document.querySelector('.found')?.remove(); } } });
  const name = f.lines && h('input', { type: 'text', id: 'name', value: f.name, maxLength: 80, oninput: () => { fresh.name = name.value; }, onkeydown: (e) => { if (e.key === 'Enter') create(f.folder, name.value); } });
  const make = async () => { const r = await post('trip-folder', { name: called.value }); if (r) { fresh = { folder: r.folder, made: true }; draw(); } };
  const called = h('input', { type: 'text', id: 'called', placeholder: 'Lisbon', maxLength: 80, autocomplete: 'off', onkeydown: (e) => { if (e.key === 'Enter') make(); } });
  return h('section', { className: 'new' }, h('h2', {}, 'New trip'), h('p', { className: 'quiet' }, 'Pick a folder of photos. Nothing in it gets changed.'),
    h('div', { className: 'row' }, T.canChoose && h('button', { className: f.lines || looks ? '' : 'main', onclick: async (e) => { e.target.disabled = true; const r = await post('choose', {}); e.target.disabled = false; if (r?.folder) check(r.folder); } }, 'Choose a folder…'),
      h('label', { htmlFor: 'folder', className: 'quiet small' }, T.canChoose ? 'or paste its path' : 'Folder'), path, h('button', { className: looks ? 'main' : '', onclick: () => check(path.value) }, 'Look inside')),
    looks ? h('p', { className: 'made' }, `${T.canChoose ? 'Your folder is open in Finder. ' : 'Your folder is there. '}Drop the photos in, then press "Look inside".`)
      : !f.lines && h('div', { className: 'row made' }, h('label', { htmlFor: 'called', className: 'quiet small' }, 'Photos not in a folder yet? Name the trip'), called, h('button', { onclick: make }, 'Make a folder')),
    f.lines && h('div', { className: 'found' }, f.lines.map((l) => h('p', {}, l)),
      f.problem ? h('p', { className: 'warn' }, f.problem) : [
        old && tripBackup(f, old),
        read && f.same && h('p', { className: 'warn' }, 'You already have this folder in ', h('a', { href: link('home', f.same.id) }, f.same.name), '. A new trip would share its photos.'),
        read && h('div', { className: 'row' }, h('label', { htmlFor: 'name' }, 'Name'), name, h('button', { className: 'main', onclick: () => create(f.folder, name.value) }, busy_() ? 'Add to the queue' : 'Read the photos')),
        h('p', { className: 'small quiet' }, busy_() ? (asked().length ? 'It will wait for its turn.' : `It will wait until ${onceDone()}.`) : read ? 'Makes small copies and groups the lookalikes. Nothing goes to Claude yet.' : 'Makes small copies again. Nothing goes to Claude.'),
        !old && !f.same && h('p', { className: 'small quiet' }, 'Was this trip here before? ', h('button', { className: 'link', onclick: () => pickBackup(f, check) }, 'Use its backup')),
        f.typing && !old && h('div', { className: 'row' }, h('label', { htmlFor: 'backupfile', className: 'quiet small' }, 'Backup'), h('input', { type: 'text', id: 'backupfile', spellcheck: false, autocomplete: 'off', placeholder: '~/Pictures/Lisbon 2026-05-01 12.00.json', onkeydown: (e) => { if (e.key === 'Enter') check(f.folder, e.target.value); } }))]));
}
/** A trip that was here before: its backup goes with the photos in this folder, and brings everything back. */
function tripBackup(f, b) {
  const main = f.anew ? '' : 'main';
  return h('div', { className: 'backup' }, h('h3', {}, "You've been here before"), h('p', {}, `There is a backup of ${b.trip} from ${new Date(b.saved).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}. It brings back your marks, places, themes, albums and films, just as they were.`),
    h('details', {}, h('summary', {}, 'What happens'), b.lines.map((l) => h('p', { className: 'small quiet' }, l))),
    b.problem ? h('p', { className: 'warn' }, b.problem) : [
      b.missing > 0 && h('label', { className: 'tickbox' }, h('input', { type: 'checkbox', checked: !!f.less, onchange: (e) => { fresh.less = e.target.checked; draw(); } }), `${count(b.missing, 'photo')} of this trip ${b.missing === 1 ? "isn't" : "aren't"} in this folder. Go on without ${b.missing === 1 ? 'it' : 'them'}.`),
      h('div', { className: 'row' }, h('button', { className: main, disabled: b.missing > 0 && !f.less, onclick: () => create(f.folder, b.name, { file: b.file, less: !!f.less }) }, busy_() ? 'Add to the queue' : 'Bring it back'), !f.anew && h('button', { onclick: () => { fresh.anew = true; draw(); } }, 'Start with nothing'))]);
}
async function pickBackup(f, check) {
  if (T.canChoose) { const r = await post('choose', { backup: true }); if (r?.folder) check(f.folder, r.folder); return; }
  fresh.typing = !fresh.typing; draw();
}
async function create(folder, name, back) { const r = await post('new', { folder, name, ...back }); if (r) { fresh = null; job = r.job; queue = r.queue; follow(); draw(); if (asked().some((x) => x.trip === null && x.name === name.trim())) toast(`${name.trim()} is in the queue.`); } }

// ---- a step the tool runs ----
const checkbox = (key, words) => h('label', { className: 'tickbox' }, h('input', { type: 'checkbox', checked: !!asking[key], onchange: (e) => { asking[key] = e.target.checked; draw(); } }), words);
/** What you asked for in Claude's lane that hasn't started, in turn, and this trip's own for one step. */
const asked = () => queue.asked?.items ?? [], waitsHere = (step) => (where().page === 'trips' ? undefined : asked().find((x) => x.step === step && x.trip === S.trip.id));
const WAITS = { prepare: 'Reading the photos', look: "Claude's look at your photos", suggest: "Claude's own themes", gather: 'Finding photos', steer: 'Finding more themes', review: "Claude's last look" };
/** The end of "once ...", for what waits behind the running step. */
function onceDone() {
  if (job.trip === null) return `the photos of ${job.name} have been read`;
  const here = where().page !== 'trips' && job.trip === S.trip.id, of = here ? '' : ` for ${job.name}`;
  return { prepare: `the photos${here ? '' : ` of ${job.name}`} have been read`, look: `Claude has looked at the photos${here ? '' : ` of ${job.name}`}`, suggest: `Claude has found themes${of}`, gather: here ? 'Claude has found photos for your themes' : `Claude has found photos${of}`, steer: `Claude has found the themes you asked for${here ? '' : ` in ${job.name}`}`, review: `Claude has had its last look${of}`, finish: `${job.name} is finished`, reset: `${job.name} is cleared` }[job.step];
}
const waitingWords = (q) => { const before = q ? asked().filter((x) => !x.problem && x.id < q.id).length : asked().filter((x) => !x.problem).length;
  return q?.problem ? '' : busy_() ? (before ? `${nth(before + 1)} in line. It starts by itself.` : `It starts by itself once ${onceDone()}.`) : q?.step === 'prepare' ? 'It starts by itself once the copying or film previews that use its photos have finished.' : queue.asked?.spent ? "Your Claude plan's allowance is used up for now. Start it once that resets." : 'It is about to start.'; };
const changeAsked = (body) => post('asked', { ...body, ...ofTrip(null) }).then((s) => { if (s) { job = s.job; queue = s.queue; follow(); draw(); } });
const waitingButtons = (q, look) => [!running() && (q.problem || q.step !== 'prepare') && h('button', { className: look, onclick: () => changeAsked({ start: q.id }) }, q.problem ? 'Try again' : 'Start now'), h('button', { className: look, onclick: () => changeAsked({ remove: q.id }) }, 'Take out')];
/** The button for a step, then how far it is, then how it ended. One press starts it, and the note beside it says what it costs. Only the steps that put things in the Bin show what goes first, and ask. */
function runner(step, label, { wait = '', look = 'main', note = '', okay, ticks, ready = () => true, more, album = 0 } = {}) {
  const asks = ALONE.includes(step), here = job?.trip === S.trip.id && job.step === step && (!album || !job.album || job.album === album), plan = asks && asking?.step === step && asking, ours = busy_() && job.trip === S.trip.id, later = busy_() && !asks && !(ours && ALONE.includes(job.step)), held = busy_() && !later && !(step === 'reset' && ours && job.step !== 'finish'), q = album ? asked().find((x) => x.step === step && x.trip === S.trip.id && (!x.album || x.album === album)) : waitsHere(step); // album is for a step that is for one album
  if (here && running()) return onIt(`${titleOf(job)} now.`, job.early);
  if (step === 'review' && S.review.trying && (!album || !S.review.trying.only || S.review.trying.only === album)) return onIt('Lightroom is putting the photos Claude is considering in your films. Then it goes on.', S.review.trying.early);
  if (q) return h('div', { className: 'found' }, h('p', { className: q.problem ? 'warn' : '' }, q.problem || `This is in the queue. ${waitingWords(q)}`), h('div', { className: 'row' }, waitingButtons(q)));
  const go = async (e, more) => { const b = e.currentTarget; b.disabled = true; if (step === 'reset') before = { trip: S.trip.id, folder: S.trip.folder, name: S.trip.name, again: plan.again }; if (!await start(step, album ? { album } : more)) b.disabled = false; };
  const say = wait || (later ? (asked().length ? 'It will wait for its turn.' : `It will wait until ${onceDone()}.`) : held ? `You can start this once ${job.title ?? job.name} has finished: ${doingNow(job).toLowerCase().replace('claude', 'Claude')}.` : '');
  return h('div', { className: 'runner' }, here && failed() && !plan && ending(),
    plan ? h('div', { className: 'found' }, plan.lines.map((l) => h('p', { className: 'lines' }, l)), plan.problem ? h('p', { className: 'warn' }, plan.problem) : ticks?.(plan),
      h('div', { className: 'row' }, !plan.problem && h('button', { className: 'main', disabled: !ready(plan) || held, onclick: (e) => go(e, more?.(plan)) }, okay), h('button', { onclick: () => { asking = null; draw(); } }, plan.problem ? 'Close' : 'Cancel')))
      : [h('div', { className: 'row' }, h('button', { className: look, disabled: held || !!wait, onclick: (e) => (asks ? ask(step) : go(e)) }, here && failed() ? 'Try again' : label), say && h('span', { className: 'small quiet' }, say)), note && !wait && h('p', { className: 'small quiet cost' }, note)]);
}
/** What a step takes out of the Claude plan, said beside its button. */
const cost = (calls) => `Uses your Claude plan: about ${calls} requests. No GPS is sent.`;

/** The top of a set-up page: a headline, a line or two, and some of the trip's photos as a pile of prints. While Claude looks, it goes through the pile. */
const hero = (title, shots, live, ...kids) => h('section', { className: 'hero' }, h('div', { className: 'words' }, h('h1', {}, title), kids), pile(shots, live));
function pile(shots, live) {
  if (shots.length < 3) return null;
  const n = Math.min(5, shots.length), some = Array.from({ length: Math.min(40, shots.length) }, (_, i, all = Math.min(40, shots.length)) => shots[Math.floor((i * shots.length) / all)]);
  let next = n, busy = false;
  const print = (s) => h('img', { src: src(s, 900), alt: '', className: info(s).wide ? 'wide' : '' });
  const box = h('div', { className: 'pile', 'aria-hidden': 'true', onclick: () => deal() }, some.slice(0, n).map(print));
  /** Slides the top print off, and puts another one under the pile. */
  const deal = () => { if (busy) return; busy = true; const top = box.lastElementChild; top.classList.add('dealt'); setTimeout(() => { top.remove(); box.prepend(print(some[next++ % some.length])); busy = false; }, 380); };
  if (live && !matchMedia('(prefers-reduced-motion: reduce)').matches) { const t = setInterval(() => (box.isConnected ? deal() : clearInterval(t)), 2200); }
  return box;
}

// ---- set-up: once per trip ----
const ready = () => !S.gate.hidden; // Claude's themes are there to see, so albums can start
const written = () => S.gate.have >= S.gate.need; // your own ideas, so Claude's no longer have to wait for them
/** Themes opens with your own ideas. Claude's join them there whenever they are made, so you never wait for its search. */
const themesOpen = () => ready() || written();
/** Your shortlist of themes is done, or you went on to an album's photos already. Until then the albums wait behind it. */
const begun = () => S.shortlisted || albumsNow().some((p) => p.album.shots.length);
async function toAlbums() { const s = S.shortlisted ? S : await post('shortlisted', {}); if (s) { S = s; location.hash = landing('home'); } }
function setupSteps() {
  const d = S.done, marks = Object.keys(S.marking.marks).length, open = S.places.filter((p) => !p.confirmed).length, busy = (step) => job?.trip === S.trip.id && job.step === step && running();
  return [
    { page: 'read', t: 'Read the photos', done: !!d.prepare, say: busy('prepare') ? 'Reading' : waitsHere('prepare') ? 'In the queue' : d.prepare ? `${d.prepare.photos} photos` : 'Not read yet', work: busy('prepare') },
    { page: 'look', t: 'Let Claude look', done: !!d.look, say: busy('look') ? 'Claude is looking' : waitsHere('look') ? 'In the queue' : d.look ? 'Every photo has a note' : 'A note on every photo', work: busy('look') },
    { page: 'places', t: 'Check the places', done: !!d.look && !open, say: !d.look ? 'Claude names them first' : open ? `${open} to confirm` : `${count(S.places.length, 'outing')} confirmed` },
    { page: 'mark', t: 'Mark what you like', done: marks >= S.marking.ask || !!d.suggest, say: marks >= S.marking.ask || d.suggest ? `${marks} marked` : !d.look && !marks ? 'Best once Claude has looked' : `${marks} of ${S.marking.ask}` },
    { page: 'ideas', t: ready() && !S.gate.revealed ? 'Get album ideas' : `Write ${S.gate.need} ideas of your own`, done: ready() || written(), say: `${S.gate.have} of ${S.gate.need} written` },
  ];
}
/** At the end of a set-up page: the way to the next one. */
function onward(page) {
  const all = setupSteps(), i = all.findIndex((s) => s.page === page), next = all[i + 1];
  return all[i].done && (ready() ? h('a', { className: 'btn', href: link('home') }, 'Back to your albums') : h('a', { className: 'btn main', href: link(next.page) }, `Next: ${next.t[0].toLowerCase()}${next.t.slice(1)}`));
}
function readPage() {
  const d = S.done.prepare, live = running() && job.step === 'prepare' && job.trip === S.trip.id;
  show(hero(live ? 'Reading your photos' : d ? `${count(d.photos, 'photo')}, all in` : 'First, the photos', S.picker.order, live,
    h('p', {}, live || !d ? 'Small copies get made and lookalikes get grouped. Your originals stay as they are.' : d.shots < d.photos ? `That's ${d.shots} once the lookalikes are grouped.` : 'No lookalikes in there.'),
    h('p', { className: 'onward' }, onward('read')), runner('prepare', d ? 'Read again' : 'Read the photos', { look: d ? '' : 'main', note: !d || live ? '' : 'Only if you added more to the folder.' }), h('p', { className: 'small quiet' }, S.trip.folder)));
}
function lookPage() {
  const d = S.done.look, live = running() && job.step === 'look' && job.trip === S.trip.id;
  show(hero(live ? 'Claude is looking' : d ? 'Claude has seen it all' : 'Let Claude look', S.picker.order, live,
    h('p', {}, live ? 'No need to wait here. You can already mark photos.' : d ? 'Every photo has a note, and every place has a name.' : 'It picks the best of the lookalikes, writes a note on every photo and names the places.'),
    // Lightroom's own progress sits beside this step, so it has to be clear that nothing here waits for it.
    !d && !live && readying() && h('p', { className: 'quiet' }, "Lightroom is busy in the background. This doesn't wait for it."),
    h('p', { className: 'onward' }, onward('look')), runner('look', d ? 'Look again' : 'Show Claude the photos', { look: d ? '' : 'main', note: cost(S.costs.look) })));
}

// ---- a backup, and clearing up ----
let kept_ = null; // the backup saved last on this page: { trip, file }
/** Everything decided about the trip in one text file. It was asked for before the originals go, but is there at any time. */
function keepSafe() {
  const mine = kept_?.trip === S.trip.id && kept_;
  return h('section', { className: 'keepsafe', 'aria-labelledby': 'keephead' }, h('div', { className: 'inner' }, h('div', {}, h('h2', { id: 'keephead' }, 'Want a backup?'),
    h('p', {}, 'One text file with every mark, place, theme, album and film, by photo name. With it and your photos, this trip can come back just as it is now.'),
    mine && h('p', { className: 'state-line' }, 'Saved, and tried out: it brings everything back.'), mine && h('p', { className: 'small quiet path' }, mine.file),
    h('div', { className: 'row' }, h('button', { onclick: async (e) => { e.target.disabled = true; const r = await post('backup', {}); e.target.disabled = false; if (r) { kept_ = { trip: S.trip.id, file: r.file }; draw(); if (!r.fresh) toast('Nothing changed since your last backup.'); } } }, mine ? 'Save it again' : 'Save a backup'),
      mine && S.canOpen && h('button', { onclick: () => post('open', { backups: true }) }, 'Show in Finder')))));
}
/** The end of the last page, apart from the posts: the originals can go to the Bin. It takes three presses, and nothing leads to it. */
function tidyUp() {
  const left = posts_().filter((p) => p.album.copy?.state !== 'done'), never = albumsNow().filter((p) => !p.album.final && p.album.shots.length && p.album.copy?.state !== 'done');
  const heap = pile(S.picker.order, false), box = heap && h('div', { className: 'boxed', 'aria-hidden': 'true' }, heap, theBox());
  return h('section', { className: 'tidyup', 'aria-labelledby': 'tidyhead' }, h('div', { className: 'inner' }, h('div', {}, h('h2', { id: 'tidyhead' }, 'Clean up?'),
    h('p', {}, "No rush. Once your albums are in Lightroom, this trip's originals can go to the Bin. Everything you decided stays, with a picture of every photo. A backup is saved first."),
    left.length > 0 && h('p', { className: 'small' }, `First copy ${left.length === 1 ? left[0].title : `the ${left.length} albums that aren't in their folders`}.`),
    never.length > 0 && h('p', { className: 'small' }, `Not finalized, so not copied: ${never.map((p) => p.title).join(', ')}. That's fine, but once the originals go, ${never.length === 1 ? 'it' : 'they'} can't be.`),
    runner('finish', 'See what goes', { look: '', okay: 'Move to the Bin', ready: (plan) => !!plan.sure, more: (plan) => ({ sure: true, albumsToo: !!plan.albumsToo }),
      ticks: (plan) => [checkbox('sure', 'My albums are in Lightroom, and the originals are safe somewhere else, such as Photos.'), plan.albums > 0 && checkbox('albumsToo', `Move the ${count(plan.albums, 'copied album folder')} to the Bin too. Only once Lightroom has finished uploading them.`)] })), box));
}

/** The box a trip's photos go in, with its name on the label. */
const theBox = () => h('div', { className: 'box' }, h('div', { className: 'tag' }, h('strong', {}, S.trip.name), `${count(S.done.prepare?.photos ?? S.picker.order.length, 'photo')}, ${count(albumsNow().length, 'album')}`));
let unpacking = false; // whether the part about getting the trip back is open
async function lookAgain() { const was = S?.returned; if (document.hidden || !shut() || where().page !== 'boxed') return; await load(); if (S.returned !== was || !shut()) draw(); }
document.addEventListener('visibilitychange', lookAgain); // the originals may have been put back meanwhile
/** Moves each post up under the one above it in its column, so a short one leaves no gap. They stay in the order of their rows. */
function stacked(list) {
  const lay = () => { for (const x of list.children) x.style.gridColumn = ''; // or the columns of a wider window still count
    const css = getComputedStyle(list), n = css.gridTemplateColumns.split(' ').length, gap = parseFloat(css.columnGap); [...list.children].forEach((x, i) => { x.style.gridColumn = i % n + 1; x.style.gridRowEnd = `span ${Math.ceil(x.offsetHeight + gap)}`; }); };
  const seen = new ResizeObserver(lay); for (const x of [list, ...list.children]) seen.observe(x); return list;
}
/** The only page of a trip whose originals went to the Bin. It is done, so there are no steps, no chat and nothing to change. What is left is each album as its post, with the text to read and copy, and the way back. */
function boxedPage() {
  const d = S.done.finish, said = S.review.result?.order ?? [], at = (p) => (said.includes(p.id) ? said.indexOf(p.id) : said.length), list = albumsNow().filter((p) => p.album.shots.length).sort((a, b) => b.album.final - a.album.final || at(a) - at(b)), copies = list.some((p) => p.album.copy && p.album.copy.state !== 'none');
  // Without its originals there is nothing to open, so there is no button either.
  const opening = job?.trip === S.trip.id && job.step === 'prepare' && (running() || failed()) || !!waitsHere('prepare') || S.returned, row = (title, say, ...ways) => h('li', {}, h('div', {}, h('h3', {}, title), h('p', {}, say)), h('div', { className: 'row' }, ways));
  show(h('section', { className: 'wrapped' }, h('div', {}, h('h1', {}, 'All boxed up'),
    h('p', { className: 'lead' }, `${S.trip.name} is done. ${d.files ? `${count(d.files, 'original')} went` : 'Its originals went'} to the Bin on ${new Date(d.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}. What you liked is remembered for your next trip.`),
    h('a', { className: 'btn main', href: '#trips' }, 'On to the next one')), h('div', { className: 'boxed', 'aria-hidden': 'true' }, theBox())),
  list.length > 0 && stacked(h('ul', { className: 'keepsakes', 'aria-label': 'The albums' }, list.map((p) => { const a = p.album, text = captions.by[p.id]?.text?.trim();
    return h('li', { className: 'keepsake' }, post45(p, a.shots, { key: 'post', draw: (s) => picOf(p, s, 900, info(s).name), open: (i) => view(a.shots, i, null, p.id) }),
      h('div', { className: 'under' }, h('div', {}, h('h2', {}, p.title), h('p', { className: 'small quiet' }, [count(a.shots.length, 'photo'), a.film].filter(Boolean).join(' · '))),
        text && [h('p', { className: 'words' }, text.split(/(\d+(?:-\d+)?mm(?: f\/\d+(?:\.\d+)?)?)/).map((x, i) => (i % 2 ? h('span', { className: 'lens' }, x) : x))), h('button', { 'aria-label': `Copy the text for ${p.title}`, onclick: () => copyWords(text, 'Copied. Paste it into Instagram.') }, 'Copy text')])); }))),
  h('details', { className: 'unpack', open: unpacking || opening, ontoggle: (e) => { unpacking = e.target.open; } }, h('summary', {}, 'Need it back?'), h('ul', {},
    row('Open it again', S.returned ? ['The originals are back in ', folderWords(S.trip.folder), '. The trip stays closed until you open it, and then carries on where you left it.'] : ['Put the originals back in ', folderWords(S.trip.folder), ', then come back here. A button shows up that carries on where you left it.'], opening && runner('prepare', 'Open it again', { look: '' })),
    row('The backup', S.backup ? ['One text file with everything you decided, in ', folderWords(S.backup), '.'] : 'One text file with everything you decided, by photo name.', S.backup && S.canOpen && h('button', { onclick: () => post('open', { backups: true }) }, 'Show in Finder'), h('button', { onclick: async (e) => { e.target.disabled = true; const r = await post('backup', {}); if (!r) return void (e.target.disabled = false); await load(); draw(); toast(r.fresh ? 'Saved, and tried out: it brings everything back.' : 'Nothing changed since your last backup.'); } }, 'Save a backup')),
    copies && row('The album folders', ['Still in ', folderWords(S.home), '.'], S.canOpen && h('button', { onclick: () => openFolder() }, 'Open the folder')),
    row('Clear it', 'Takes the trip out of here. Do this first if you have exported the photos again: a new trip with them then offers your backup.', h('a', { className: 'btn', href: link('reset') }, 'Clear this trip')))));
}

// ---- reset ----
function resetPage() {
  const busy = (j) => live(j) && j.trip === S.trip.id && j.step !== 'reset', now = [job, filming].filter(busy), waits = [...asked(), ...queue.items].some((q) => q.trip === S.trip.id);
  show(h('h1', {}, shut() ? 'Clear this trip?' : 'Start this trip over?'), h('p', {}, shut() ? 'This takes its marks, themes and albums out of here, and new trips no longer learn from them. A backup is saved first.' : 'This clears your marks, themes and albums. Your photos stay where they are, and a backup is saved first.'),
    (now.length > 0 || waits) && h('p', {}, now.length ? `${now.map(titleOf).join(' and ')} stops first, and so does anything waiting.` : 'Anything waiting for this trip is taken out first.'),
    runner('reset', 'See what goes', { okay: shut() ? 'Clear the trip' : 'Reset the trip', more: (plan) => ({ albumsToo: !!plan.albumsToo }), ticks: (plan) => plan.albums > 0 && checkbox('albumsToo', `Move ${plan.albums === 1 ? 'the copied album folder' : `the ${plan.albums} copied album folders`} to the Bin too. Leave this off if you still need ${plan.albums === 1 ? 'it' : 'them'} for Lightroom.`) }),
    shut() && h('p', { className: 'row' }, h('a', { href: link('boxed') }, 'Never mind, keep it')));
}

// ---- places ----
/** Names the outing, which confirms it too. */
const nameIt = (o, name) => { if (typed?.start === o.start) typed = null; return place({ do: 'name', start: o.start, name }); };
const nameButton = (o, x, then) => h('button', { className: 'name', title: x.kind ? `${x.kind}, ${x.away}` : null, onmousedown: (e) => e.preventDefault(), onclick: async () => { if (await nameIt(o, x.name)) then?.(); } }, x.name);
/** The name of an outing. As you type it offers real places, and forgives a wrong letter or two. What you type yourself is always fine. Choosing a name goes on to the next outing where they come one at a time (then), and only leaving the box doesn't. */
function placeInput(o, then) {
  const id = `names-${o.start}`, list = h('ul', { id, className: 'offers', role: 'listbox', hidden: true, 'aria-label': 'Places' });
  let at = -1, all = [], wait, asked = 0, done = false;
  const shut = () => { clearTimeout(wait); asked++; list.hidden = true; at = -1; box.setAttribute('aria-expanded', 'false'); box.removeAttribute('aria-activedescendant'); };
  const commit = async (name, left) => { done = true; shut(); box.value = name; if (await nameIt(o, name)) return left || then?.(); done = false; typed = { start: o.start, text: name }; }; // not saved, so what you typed stays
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
  const save = (left) => { if (done || drawing) return; shut(); const name = box.value.trim(); if (name !== o.name) return void commit(name, left); typed = null; if (!left && then && name) thatsRight(o); };
  const box = h('input', { type: 'text', value: typed?.start === o.start ? typed.text : o.name, placeholder: 'Name this place', 'data-name': o.start, autocomplete: 'off', spellCheck: 'false', role: 'combobox', 'aria-expanded': 'false', 'aria-autocomplete': 'list', 'aria-controls': id, 'aria-label': `Place for ${o.from}`,
    oninput: () => { typed = { start: o.start, text: box.value }; clearTimeout(wait); wait = setTimeout(look, 150); },
    onblur: () => { if (document.hasFocus()) save(true); }, // going to another window isn't finishing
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
  return h('p', { className: 'small quiet' }, l.state === 'failed' ? ["Couldn't fetch the list of real places, so there are no suggestions: ", l.problem, '. ', h('button', { className: 'plain small', onclick: getPlaceList }, 'Try again')]
    : got ? ['Start typing for real places, or use your own words. The list stays on this Mac and comes from ', h('a', { href: 'https://www.geonames.org', target: '_blank', rel: 'noreferrer' }, 'GeoNames'), ' (', h('a', { href: 'https://creativecommons.org/licenses/by/4.0/', target: '_blank', rel: 'noreferrer' }, 'CC BY 4.0'), ').']
    : 'Fetching place names for this country, just once. Your locations stay on this Mac.');
}
let placeAt = null, lastPlace = '';     // the outing on the table, and the one its prints were last dealt for
const whenWas = (o) => `${o.from} to ${o.to.slice(0, -5) === o.from.slice(0, -5) ? o.to.slice(-5) : o.to} · ${count(o.shots.length, 'photo')}${o.sameAs !== null ? ' · a return visit' : ''}`;
const allRight = (open) => open > 1 && h('button', { onclick: async () => { for (const o of S.places.filter((p) => !p.confirmed && p.name)) if (!await place({ do: 'confirm', start: o.start, confirmed: true })) return; } }, 'Confirm all the named ones');
/** Cutting an outing in two, joining it to the one before, or saying that it is a return visit. */
function placeTools(o, i, then) {
  const cut = splitting === o.start, firsts = S.places.slice(0, i).filter((x) => x.sameAs === null), near = o.maybeSameAs && firsts.find((x) => x.start === o.maybeSameAs);
  return h('div', { className: 'row small tweaks' },
    o.shots.length > 1 && h('button', { className: 'plain', onclick: () => { splitting = cut ? null : o.start; draw(); } }, cut ? 'Cancel' : 'Split it'),
    i > 0 && h('button', { className: 'plain', onclick: () => { placeAt = S.places[i - 1].start; place({ do: 'join', start: o.start }); } }, 'Join to the one before'),
    firsts.length > 0 && h('select', { 'aria-label': 'Return visit', onchange: async (e) => { if (await place({ do: 'same', start: o.start, as: e.target.value ? Number(e.target.value) : null })) then?.(); } },
      h('option', { value: '' }, 'Not a return visit'), firsts.map((x) => h('option', { value: x.start, selected: x.start === o.sameAs }, `Return to ${x.name || x.from}`))),
    near && o.sameAs === null && h('span', { className: 'quiet' }, `Close to ${near.name || 'an earlier outing'}.`));
}
const meantName = (o, then) => o.meant && h('p', { className: 'row meant' }, h('span', {}, 'Did you mean'), nameButton(o, { name: o.meant }, then));
const nearNames = (o, then) => o.near.length > 0 && h('div', { className: 'row names', role: 'group', 'aria-label': 'Places close to these photos' }, h('span', { className: 'small quiet' }, 'Close by'), o.near.map((x) => nameButton(o, x, then)));
/** To split an outing you press the first photo of the new place. */
const splitter = (o) => o.shots.map((s, n) => h('button', { className: 'ph', disabled: n === 0, 'aria-label': `Start a new place at ${info(s).name}`, onclick: () => { splitting = null; place({ do: 'split', at: s }); } }, img(s)));
/** One outing at a time, or all of them in a list. */
function places() {
  const open = S.places.filter((p) => !p.confirmed).length;
  if (!allAtOnce('places') && S.places.length) return onePlace(open);
  show(asks_('Where was this?', 'Each row is one outing. Fix any name that looks wrong.', allRight(open), S.places.length > 1 && oneOrAll('places')),
    h('p', { className: 'quiet' }, open ? `${open} of ${S.places.length} to go.` : 'All confirmed.'),
    placeList(),
    S.places.map((o, i) => {
      const cut = splitting === o.start;
      return h('section', { className: 'place', 'aria-label': o.name || 'Unnamed place' },
        h('div', { className: 'row' },
          placeInput(o),
          h('button', { ariaPressed: String(o.confirmed), disabled: !o.name, onclick: () => place({ do: 'confirm', start: o.start, confirmed: !o.confirmed }) }, o.confirmed ? '✓ Confirmed' : 'Confirm')),
        h('p', { className: 'small quiet' }, whenWas(o)),
        !o.confirmed && o.why && h('p', { className: 'small warn' }, o.why),
        meantName(o), nearNames(o),
        cut && h('p', { className: 'warn' }, 'Press the first photo of the new place.'),
        h('div', { className: `strip ${cut ? 'splitting' : ''}`, 'data-keep': `place-${o.start}` }, cut ? splitter(o) : o.shots.map((s) => photo(s, o.shots))),
        placeTools(o, i));
    }), h('p', { className: 'onward' }, onward('places')));
}
/** The outing on the table: its photos, and its name as large as the question. Every outing is in the tray, in the order you went. */
function onePlace(open) {
  const o = S.places.find((x) => x.start === placeAt) ?? S.places.find((x) => !x.confirmed) ?? S.places[0], i = S.places.indexOf(o), cut = splitting === o.start, dealt = lastPlace !== `${S.trip.id} ${o.start}`, then = () => nextPlace(o); placeAt = o.start; lastPlace = `${S.trip.id} ${o.start}`;
  const few = o.shots.length > 6 ? Array.from({ length: 6 }, (_, n) => o.shots[Math.floor(n * o.shots.length / 6)]) : o.shots, half = few.length > 3 ? Math.ceil(few.length / 2) : few.length, lines = [few.slice(0, half), few.slice(half)].filter((x) => x.length); // two rows, so the photos are large enough to tell where it was
  const row = h('div', { className: 'thrown', style: `--sum: ${Math.max(...lines.map((x) => x.reduce((n, s) => n + info(s).ratio, 0)))}; --many: ${half}; --rows: ${lines.length}` }, lines.map((x, k) => h('div', {}, x.map((s, j, _, n = k * half + j) => snap(s, 900, { tag: 'button', type: 'button', cls: `ph ${dealt ? 'deal' : ''}`, 'aria-label': `Open ${info(s).name}`, style: `--turn: ${(j - (x.length - 1) / 2) * 2.6 + rnd(s) * 3 - 1.5}deg; --wait: ${n * 45}ms`, onclick: () => view(o.shots, o.shots.indexOf(s)) })))));
  show(asks_('Where was this?', whenWas(o), allRight(open), S.places.length > 1 && oneOrAll('places')),
    cut ? h('section', { className: 'cutting' }, h('p', { className: 'warn' }, 'Press the first photo of the new place.'), h('div', { className: 'grid splitting' }, splitter(o)), placeTools(o, i, then))
      : h('section', { className: 'scene outing', 'aria-label': o.name || 'Unnamed place' }, row, o.shots.length > few.length && h('button', { className: 'plain small', onclick: () => view(o.shots, 0) }, `See all ${o.shots.length}`),
        h('div', { className: 'naming' }, placeInput(o, then), !o.confirmed && o.why && h('p', { className: 'small warn' }, o.why), meantName(o, then), nearNames(o, then),
          h('div', { className: 'row' }, (open > 0 || !o.confirmed) && h('button', { className: 'main big', id: 'right', disabled: !o.name && typed?.start !== o.start, onmousedown: (e) => e.preventDefault(), onclick: () => thatsRight(o) }, o.confirmed ? 'Next one' : "That's right")), placeTools(o, i, then), placeList())));
  const at = h('div', { className: 'tray stops', 'data-keep': 'stops', role: 'group', 'aria-label': 'Every outing' }, S.places.map((x) => h('button', { className: `ph stop ${x.confirmed ? 'on' : ''}`, 'aria-current': x === o ? 'true' : null, 'aria-label': `${x.name || 'Unnamed place'}, ${x.from}${x.confirmed ? ', confirmed' : ''}`, title: x.name || 'Unnamed place', onclick: () => { splitting = null; placeAt = x.start; draw(); } }, img(x.shots[0], 360, ''), h('i', { 'aria-hidden': 'true' }, x.confirmed ? '✓' : ''))));
  trayOf(open ? `${open} to go` : 'All confirmed', at, onward('places'));
  if (dealt) requestAnimationFrame(() => at.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' }));
}
/** The name is right, or what you typed is. */
async function thatsRight(o) {
  const name = typed?.start === o.start ? typed.text.trim() : o.name; if (!name) return;
  if (name !== o.name ? await nameIt(o, name) : o.confirmed || await place({ do: 'confirm', start: o.start, confirmed: true })) nextPlace(o);
}
/** On to the next outing that still needs you. The way to say yes to it has the focus, so Enter goes through them all. */
function nextPlace(o) {
  if (where().page !== 'places') return; const all = S.places, i = all.findIndex((x) => x.start === o.start), next = [...all.slice(i + 1), ...all.slice(0, i)].find((x) => !x.confirmed);
  if (next) placeAt = next.start; draw(); $('right')?.focus({ preventScroll: true });
}

// ---- marking ----
let lastMark = null;     // the photo on the table, which only drops in when it is another one
let markedOut = 0; // the trip that had enough marks when this page last looked
const KEYS = { yes: 'Q', maybe: 'W', no: 'E' }; // left, middle and right, as the buttons are
function marking() {
  const { order, ask, marks } = S.marking, done = Object.keys(marks).length, ideas = !!S.done.suggest;
  // Marking doesn't ask for the page again, and the last mark needed can set off Claude's own search.
  if (done >= ask && !ideas && markedOut !== S.trip.id) { markedOut = S.trip.id; saving.then(load).then(draw); }
  marking.set = null;
  // Kept for the tab, so a page that loads itself again, such as for a new version, goes on where you were.
  const spot = `mark-${S.trip.id}`, mode = `more-${S.trip.id}`, go = (to, at) => { markMore = to; markAt = at; try { if (to) sessionStorage.setItem(mode, to); else sessionStorage.removeItem(mode); if (at === null) sessionStorage.removeItem(spot); } catch { /* private window */ } draw(); };
  if (markMore === null) { try { markMore = sessionStorage.getItem(mode) ?? ''; } catch { markMore = ''; } }
  if (done >= ask && !markMore) return show(hero("That's plenty", order.filter((s) => marks[s] === 'yes'), false,
    h('p', {}, `${count(done, 'photo')} marked, enough for Claude to learn your taste.`),
    h('div', { className: 'row enough' }, h('a', { className: 'btn main', href: ready() ? link('home') : link(written() ? 'themes' : 'ideas') }, ready() ? 'Back to your albums' : written() ? 'Next: go through your themes' : `Next: write ${S.gate.need} ideas of your own`), h('button', { onclick: () => go('again', 0) }, 'Change my marks'), done < order.length && h('button', { onclick: () => go('more', null) }, 'Mark more photos')),
    ideas && h('p', { className: 'small quiet' }, 'New marks count the next time you ask for themes.')));
  // Going through them again shows only the photos that have a mark, from the first. Pressing the mark one already has keeps it and goes on.
  const again = done >= ask && markMore === 'again', list = again ? order.filter((x) => marks[x]) : order;
  // Where you were. Otherwise the first one without a mark.
  if (markAt === null) { let was = null; try { was = list.indexOf(Number(sessionStorage.getItem(spot))); } catch { /* private window */ } markAt = was > 0 ? was : Math.max(0, list.findIndex((s) => !marks[s])); }
  const s = list[markAt = Math.min(markAt, list.length - 1)], put = (mark) => { if (mark) marks[s] = mark; else delete marks[s]; };
  // The next photo comes at once and the mark is saved behind it, so keys pressed fast each count for the photo they were meant for. One that can't be saved brings its photo back.
  const set = (mark) => { const at = markAt, was = marks[s], next = was === mark && !again ? null : mark, last = markAt >= list.length - 1, card = document.querySelector('.canvas .snap'), was_ = card?.getBoundingClientRect(); put(next); if (next && next !== 'yes' && !last) slideOff(card, next === 'maybe'); if (next && !last) markAt++; saving = saving.then(() => post('mark', { shot: s, mark: next })).then((ok) => { if (!ok) { put(was); markAt = at; if (where().page === 'mark') draw(); } }); if (again && last) go('', null); else draw(); if (where().page !== 'mark') return;
    if (next === 'yes') fly(was_, document.querySelector(`#bar [data-shot="${s}"]`), src(s, 1620)); };
  try { sessionStorage.setItem(spot, s); } catch { /* private window */ }
  const choice = (mark, label) => h('button', { ariaPressed: String(marks[s] === mark), onclick: () => set(mark) }, label, h('span', { className: 'keys' }, ` (${KEYS[mark]})`));
  const card = pickUp(h('div', { className: `snap ${lastMark !== s ? 'deal' : ''}`, style: `--r: ${info(s).ratio}` }, Object.assign(img(s, 1620), { loading: 'eager', decoding: 'sync', draggable: false }), stamps('Yes!', 'Nope', 'Maybe')), { yes: () => dropped('yes'), no: () => dropped('no'), up: () => dropped('maybe') }), yes = order.filter((x) => marks[x] === 'yes'); lastMark = s;
  const dropped = (mark) => (marks[s] === mark && !again ? (markAt = Math.min(markAt + 1, list.length - 1), draw()) : set(mark)); // the mark it has already: dropping it there again keeps it
  show(asks_('Would you post it?', done < ask ? done >= ask * .85 ? 'Nearly there.' : done >= ask / 2 ? 'Over halfway. Claude is getting the idea.' : 'Go with your gut. A no helps as much as a yes.' : again ? 'The mark it has is outlined. Press it to keep it, or pick another.' : `${done} marked, and that's plenty. Stop whenever you like.`),
    h('div', { className: 'mark' },
      // The photo is fitted into an area that is the same for every one, so nothing around it moves.
      h('div', { className: 'canvas' }, card),
      h('div', { className: 'choices' }, choice('yes', 'Yes'), choice('maybe', 'Maybe'), choice('no', 'No')),
      h('div', { className: 'turns' }, h('button', { disabled: markAt === 0, onclick: () => { markAt--; draw(); } }, 'Back'), h('span', { className: 'small quiet' }, again ? `${markAt + 1} of ${list.length}` : done < ask ? `${done} of ${ask} marked` : `${done} marked`, h('span', { className: 'keys' }, ' · keys: Q, W, E and arrows')), h('button', { disabled: markAt === list.length - 1, onclick: () => { markAt++; draw(); } }, 'Skip'))));
  const kept = h('div', { className: 'tray', 'data-keep': 'yes' }, yes.map((x) => { const b = shaped(photo(x, yes, { size: 360 }), null, x); b.dataset.shot = x; return b; }));
  trayOf(yes.length ? `${yes.length} you'd post` : 'Your yeses land here', kept, done < ask ? h('progress', { max: ask, value: done, 'aria-label': 'Photos marked' }) : h('button', { className: again ? '' : 'main', onclick: () => go('', null) }, "I'm done"));
  requestAnimationFrame(() => { const b = kept.querySelector(`[data-shot="${list.slice(0, markAt).findLast((x) => marks[x] === 'yes')}"]`); if (b) kept.scrollLeft = b.offsetLeft - kept.offsetLeft - kept.clientWidth + b.offsetWidth + 20; });
  for (const n of [1, 2]) if (list[markAt + n]) new Image().src = src(list[markAt + n], 1620);
  marking.set = set; marking.last = list.length - 1;
}
addEventListener('keydown', (e) => {
  if (where().page !== 'mark' || $('jobs').open || !S?.trip || e.metaKey || e.ctrlKey || e.altKey || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || !marking.set) return;
  if (e.repeat && e.key.length === 1) return; // a key held down is one mark
  const mark = { q: 'yes', w: 'maybe', e: 'no', y: 'yes', m: 'maybe', n: 'no' }[e.key.toLowerCase()]; // Y, M and N were the keys before
  if (mark) marking.set(mark);
  else if (e.key === 'ArrowLeft' && markAt > 0) { markAt--; draw(); } else if (e.key === 'ArrowRight' && markAt < marking.last) { markAt++; draw(); }
});

// ---- themes ----
const KIND = { colour: 'Colour', light: 'Light', shape: 'Shape', subject: 'Subject', place: 'One place' };
let themeBack = null;    // how to take back the last answer there: { trip, rev, go }
let themeNow = null;     // the theme on the table, where they come one at a time
let lastTheme = null;    // and the one its prints were last thrown for
let writing = false;     // the card for an idea of your own is out
/** One theme at a time, or all of them as small piles. */
function themes() {
  if (!themesOpen()) return location.replace(link('ideas'));
  const all = S.picker.proposals.filter((p) => !p.cleared), no = S.picker.proposals.filter((p) => p.cleared), left = all.filter((p) => !p.album);
  const own = left.filter((p) => p.own), asked = left.filter((p) => p.axis === 'asked'), claudes = left.filter((p) => !p.own && p.axis !== 'asked'), passed = claudes.filter((p) => p.passed), failed = claudes.filter((p) => !p.passed), waits = S.directions.filter((d) => !d.found), deck = [...own, ...asked, ...passed];
  const corner = [h('button', { id: 'gotidea', 'aria-expanded': String(writing || !!idea), onclick: () => { writing = !(writing || idea); idea = ''; draw(); if (writing) $('idea')?.focus({ preventScroll: true }); } }, writing || idea ? 'Never mind' : 'Got an idea?'), oneOrAll('themes')], one = !allAtOnce('themes'), top = asks_('Which themes make the cut?', one && deck.length ? `${count(deck.length, 'theme')} left to see${ready() ? '' : ". Claude's join them soon"}` : 'Shortlist the ones you love. Remove the rest.', ...corner);
  const batch = () => h('section', { className: 'section' }, h('h2', {}, 'Want a fresh batch?'), h('p', { className: 'quiet' }, "Claude's themes above are replaced, using your latest marks and notes. The ones you shortlisted, asked for or commented on stay."), runner('suggest', 'Get new themes', { look: '', wait: S.costs.problem, note: cost('100 to 150') }));
  if (one) {
    themeNow = writing || idea ? null : deck.find((p) => p.id === themeNow) ? themeNow : deck[0]?.id ?? null; setTable(); const p = deck.find((x) => x.id === themeNow), n = albumsNow().length;
    if (p) show(top, oneTheme(p));
    else if (writing || idea) show(top, h('section', { className: 'scene idea' }, h('div', { className: 'snap note big-note' }, ideaBox())));
    else { lastTheme = null; show(top, h('section', { className: 'bravo' }, n > 0 && fanOf(albumsNow().map((x) => x.album.shots[0] ?? x.examples[0] ?? x.members[0]).filter(Boolean)), h('h2', {}, n ? `${count(n, 'album')} in the making` : ready() ? 'Nothing caught your eye?' : 'More on the way'), h('p', {}, n ? 'Now fill them, one by one.' : ready() ? 'Bring some back under "All at once", or write your own.' : 'Your own are all sorted.'), takeBack()), waits.map(directionLine), !ready() ? theirs(0) : batch()); }
  } else { themeNow = null; const group = (title, list, make = heap) => list.length > 0 && [h('h2', { className: 'later' }, title), h('div', { className: 'heaps' }, list.map(make))];
    show(top, (writing || idea) && h('div', { className: 'snap note big-note' }, ideaBox()), yourList(), group('From you', own), (asked.length > 0 || waits.length > 0) && [h('h2', { className: 'later' }, 'You asked for these'), waits.map(directionLine), h('div', { className: 'heaps' }, asked.map(heap))],
      ready() ? group('From Claude', passed) || h('p', { className: 'quiet later' }, "None of Claude's left here.") : [h('h2', { className: 'later' }, 'From Claude'), theirs(0)],
      failed.length > 0 && h('details', { className: 'section', open: reveal, ontoggle: (e) => { reveal = e.target.open; } }, h('summary', {}, `Long shots (${failed.length})`), h('p', { className: 'quiet' }, 'The link was hard to see, or the photos were too alike. You might disagree.'), h('div', { className: 'heaps' }, failed.map(heap))),
      removed(no), compared(),
      ready() && [h('details', { className: 'section' }, h('summary', {}, `Good photos without an album (${S.picker.leftovers.length})`), h('p', { className: 'quiet' }, 'You like these, or probably would.'), h('div', { className: 'contact' }, S.picker.leftovers.map((s) => shaped(photo(s, S.picker.leftovers), null, s)))), batch()]); }
  const picked = albumsNow(), open = left.filter((p) => p.passed || p.own || p.axis === 'asked').length;
  trayOf(picked.length ? `${count(picked.length, 'theme')} shortlisted${open && !one ? `, ${open} to go` : ''}` : 'Nothing shortlisted yet', picked.length > 0 && h('div', { className: 'tray piles', 'data-keep': 'themes' }, picked.map(trayPile)), h('button', { className: `${one && themeNow ? '' : 'main'}`, id: 'toalbums', disabled: !picked.length, onclick: toAlbums }, S.shortlisted ? 'Go to the albums' : 'Done, go to the albums'));
}
/** A shortlisted theme in the tray. Pressing it puts it back, or opens the album once it holds photos, so none are lost by a slip. */
function trayPile(p) {
  const n = p.album.shots.length, two = [p.album.shots[1] ?? p.examples[1] ?? p.members[1], p.album.shots[0] ?? p.examples[0] ?? p.members[0]].filter(Boolean), say = `${p.title}. ${n ? `Open it, with ${count(n, 'photo')} chosen` : 'Press to put it back'}`;
  return h('button', { className: 'ph trayPile', 'data-theme': p.id, title: say, 'aria-label': say, onclick: () => (n ? (location.hash = albumLink(p)) : unpick(p)) }, two.map((s) => img(s, 360, '')), !two.length && h('span', { className: 'nocover' }));
}
/** A few photos side by side like a hand of cards. */
const fanOf = (shots) => { const few = shots.slice(0, 7), mid = (few.length - 1) / 2; return h('div', { className: 'hand', 'aria-hidden': 'true', style: `--many: ${few.length}` }, few.map((s, i) => snap(s, 900, { cls: 'deal', style: `--turn: ${(i - mid) * 5}deg; --y: ${(i - mid) ** 2 * 5}px; --wait: ${i * 50}ms` }))); };
/** Whose idea a theme is, and where the two of you met. */
function whose(p) {
  if (p.detail.asked) return `You asked for: ${p.detail.asked}`;
  const by = (id) => S.picker.proposals.find((x) => x.id === id)?.title;
  if (p.own) { const c = S.compare.find((x) => x.own === p.id); return c?.close.length ? 'Yours, and Claude saw it too' : 'Yours'; }
  const c = S.compare.find((x) => x.close.some((y) => y.id === p.id)); return c ? `Claude's, close to your ${by(c.own)}` : "Claude's";
}
const sentence = (s) => (!s?.trim() ? '' : /[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);
/** What a theme is about, in a line or two under its name. */
const aboutTheme = (p) => (p.own ? !sameWords(p) && h('p', { className: 'facts' }, p.detail.same) : h('p', { className: 'facts' }, sentence(p.detail.same), ' ', h('span', { className: 'quiet' }, sentence(p.detail.different))));
const detailsButton = (p) => !p.own && h('button', { className: 'plain small', 'aria-expanded': String(openThemes.has(p.id)), onclick: () => { openThemes.has(p.id) ? openThemes.delete(p.id) : openThemes.add(p.id); draw(); } }, openThemes.has(p.id) ? 'Close' : 'Details');
/** Says what you did with a theme, and how to take it back: beside the buttons where they come one at a time, because a message would cover those. */
const themeSaid = (say, go) => { themeBack = { trip: S.trip.id, rev: S.rev, go }; if (allAtOnce('themes')) toast(say, go); else { $('toast').replaceChildren(); draw(); } };
const takeBack = () => themeBack?.trip === S.trip.id && themeBack.rev === S.rev && h('button', { className: 'plain', onclick: () => { const { go } = themeBack; themeBack = null; go(); } }, 'Undo');
/** Prints with nothing on them yet, for a theme that has no photos. */
const unmade = () => [0, 1, 2].map((i) => h('div', { className: 'snap unmade', style: `--r: .8; --turn: ${(i - 1) * 6}deg` }, h('i')));
/** A theme on the table: its photos thrown down, its name, and one question. Drag it, press a button, or use the arrow keys. */
function oneTheme(p) {
  const photos = p.own ? p.examples : p.members, few = photos.slice(0, 6), half = few.length > 3 ? Math.ceil(few.length / 2) : few.length, lines = [few.slice(0, half), few.slice(half)].filter((x) => x.length), dealt = lastTheme !== p.id; lastTheme = p.id;
  const finding = p.own && !p.gathered, busy = finding && (waitsHere('gather') || running() && job.step === 'gather' && job.trip === S.trip.id), open = openThemes.has(p.id);
  const thrown = few.length > 0 && h('div', { className: 'thrown', style: `--sum: ${Math.max(...lines.map((x) => x.reduce((n, s) => n + info(s).ratio, 0)))}; --many: ${half}; --rows: ${lines.length}` }, lines.map((x, k) => h('div', {}, x.map((s, j, _, n = k * half + j) => snap(s, 900, { cls: dealt ? 'deal' : '', style: `--turn: ${rnd(s) * 11 - 5.5}deg; --y: ${rnd(s + 7) * 26 - 13}px; --wait: ${n * 50}ms` })))));
  const box = h('article', { className: 'album theme', id: `a${p.id}` }, open ? h('div', { className: 'found' }, checks(p), opinion(p)) : [stamps('Yes!', 'Nope'), thrown || h('div', { className: 'thrown', style: '--sum: 2.4; --many: 3; --rows: 1', 'aria-hidden': 'true' }, h('div', {}, unmade()))],
    h('div', { className: 'called' }, h('span', { className: 'whose' }, h('i', { className: p.own ? 'you' : 'claude', 'aria-hidden': 'true' }), whose(p)), h('div', { className: 'titled' }, h('h2', {}, p.title), renameButton(p)), aboutTheme(p),
      p.own && p.gathered && !p.examples.length && h('p', { className: 'small quiet' }, 'No close fits. You can still look through all of them.'), finding && looking_('gather', 'Find the photos', themeOf(job) === p.title, false), h('div', { className: 'row' }, photos.length > 0 && h('button', { className: 'plain small', onclick: () => view(photos, 0) }, `See all ${photos.length} photos`), detailsButton(p))),
    h('div', { className: 'row answers' }, removeButton(p, 'Leave it'), (!finding || busy) && h('button', { className: 'main', 'data-list': p.id, 'aria-label': `Shortlist ${p.title}`, onclick: () => keepTheme(p) }, 'Shortlist'), takeBack()));
  return open ? box : pickUp(box, { yes: () => keepTheme(p), no: () => box.querySelector('[data-remove]').click() });
}
/** Puts the theme on the table on the shortlist: its first photo goes to the tray, and the next theme is thrown down. */
async function keepTheme(p) {
  const pic = document.querySelector('.theme .snap img'), from = pic?.getBoundingClientRect(), what = pic?.src;
  if (await shortlist(p)) fly(from, document.querySelector(`#bar [data-theme="${p.id}"] img:last-of-type`), what); else draw();
}
addEventListener('keydown', (e) => {
  const c = { ArrowRight: 'list', ArrowLeft: 'remove' }[e.key]; if (!c || where().page !== 'themes' || !themeNow || e.repeat || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]') || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || e.target.closest?.('#side, #chat')) return;
  const b = document.querySelector(`.theme [data-${c}]`); if (b) { e.preventDefault(); b.click(); }
});
/** A theme as a small pile, for seeing all of them at once. */
function heap(p) {
  const photos = p.own ? p.examples : p.members, few = photos.slice(0, 3).reverse(), finding = p.own && !p.gathered, busy = finding && (waitsHere('gather') || running() && job.step === 'gather' && job.trip === S.trip.id), open = openThemes.has(p.id);
  return h('article', { className: `album heap ${open ? 'open' : ''}`, id: `a${p.id}` }, h('button', { className: 'heapof', type: 'button', disabled: !photos.length, 'aria-label': `See the photos of ${p.title}`, onclick: () => view(photos, 0) }, few.length ? few.map((s) => h('span', {}, img(s, 360, ''))) : [0, 1, 2].map(() => h('span', {}, h('i')))),
    h('div', { className: 'titled' }, h('h2', {}, p.title), renameButton(p)), h('p', { className: 'small quiet' }, whose(p)), aboutTheme(p), p.detail.failedWhy && h('p', { className: 'small warn' }, p.detail.failedWhy), finding && looking_('gather', 'Find the photos', themeOf(job) === p.title, false),
    h('div', { className: 'row' }, (!finding || busy) && listButton(p, ''), removeButton(p), detailsButton(p)), open && h('div', { className: 'found' }, checks(p), opinion(p)));
}
/** The themes you want as albums, each circled. */
const yourList = () => { const list = albumsNow(); return list.length > 0 && h('section', { className: 'later', 'aria-labelledby': 'listed' }, h('h2', { id: 'listed' }, `Your shortlist (${list.length})`), h('ul', { className: 'heaps listed' }, list.map((p) => { const few = [...new Set([...p.album.shots, ...p.examples, ...p.members])].slice(0, 3).reverse(); return h('li', { className: 'heap', id: `a${p.id}` }, h('a', { className: 'heapof', href: albumLink(p), 'aria-label': `Open ${p.title}` }, few.length ? few.map((s) => h('span', {}, img(s, 360, ''))) : [0, 1, 2].map(() => h('span', {}, h('i'))), loop(p.id)), h('div', { className: 'titled' }, h('strong', {}, p.title), renameButton(p)), p.album.shots.length > 0 && h('p', { className: 'small quiet' }, `${count(p.album.shots.length, 'photo')} chosen`), h('button', { className: 'plain small', 'aria-label': `Take ${p.title} off the shortlist`, onclick: () => unpick(p) }, 'Take off')); }))); };
const searching = () => running() && job.trip === S.trip.id && job.step === 'suggest';
/** What Claude's own search still waits for you to do: it builds on the places and learns from the marks. */
const searchNeeds = () => setupSteps().find((s) => !s.done && s.page !== 'ideas');
/** How Claude's own themes are coming along. It looks for them by itself, so there is only something to press after it stopped. */
function theirs(short) {
  const { held } = S.search, { problem } = S.costs, q = waitsHere('suggest'), needs = searchNeeds(), then = short > 0 ? '' : where().page === 'themes' ? ' They land here as soon as they are ready.' : ' They join yours on Themes as soon as they are ready.', go = (label) => h('div', { className: 'row' }, h('button', { className: 'main', onclick: () => start('suggest') }, label));
  if (S.gate.ready) return h('p', {}, `Claude's themes are in. Write ${short} more to see them.`);
  if (searching()) return onIt(`Claude is hunting for its own themes, without peeking at yours.${then}`, true);
  if (q) return h('div', { className: 'found' }, h('p', { className: q.problem ? 'warn' : '' }, q.problem || `Claude's own search is in the queue. ${waitingWords(q)}`), h('div', { className: 'row' }, waitingButtons(q)));
  if (held) return h('div', { className: 'found' }, held.state === 'interrupted' ? h('p', {}, "You stopped Claude's search for its own themes. Finished work is kept.") : ending(held), go('Carry on'));
  if (needs) return h('p', {}, 'Claude starts on its own themes once this is done: ', h('a', { href: link(needs.page) }, needs.t.toLowerCase().replace('claude', 'Claude')), '.');
  if (problem) return h('p', { className: 'warn' }, problem);
  if (queue.asked?.spent && !running()) return h('div', { className: 'found' }, h('p', {}, "Your Claude plan's allowance is used up for now."), go('Start now'));
  return h('p', { className: 'quiet' }, `Claude hunts for its own themes next.${then}`);
}
/** A new trip: your ideas come first, with your photos to look through. Nothing here gives Claude's away. */
function ownFirst() {
  const { have, need } = S.gate, shown = !S.gate.hidden;
  // Claude's themes can arrive while you are in the middle of something here. Then they wait behind a button.
  if (shown && !(draw.at === location.hash && (idea.trim() || $('big').open || $('naming').open))) return location.replace(link('themes'));
  const own = S.picker.proposals.filter((p) => p.own && !p.cleared), away = S.picker.proposals.filter((p) => p.own && p.cleared), short = need - have, turn = (i) => `--turn: ${[-1.3, .8, -.6, 1.1][i % 4]}deg`;
  const empty = Math.max(0, need - own.length - 1);
  show(asks_(short > 0 ? 'You go first' : `That's your ${need}`, short > 0 ? `Look through your photos and write ${need} themes you spot. Then you see Claude's too.` : 'Ready when you are. You can still add more here.'),
    h('div', { className: 'cards' }, own.map((p, i) => ideaCard(p, turn(i))), blankCard(own.length, turn(own.length)), Array.from({ length: empty }, (_, i) => h('div', { className: 'snap note later-on', 'aria-hidden': 'true', style: turn(own.length + 1 + i) }, own.length + 2 + i))),
    shown ? null : theirs(short),
    removed(away),
    h('h1', { className: 'later' }, 'Your photos'), h('p', { className: 'quiet' }, 'The whole trip, in order. Press one to see it larger.'),
    S.places.map((o) => h('section', { className: 'browse' }, h('h3', {}, o.name || 'Somewhere', h('span', { className: 'quiet small' }, ` ${o.from}`)), h('div', { className: 'contact' }, o.shots.map((s) => shaped(photo(s, S.picker.order), null, s))))));
  const covers = own.map((p) => p.examples[0]).filter(Boolean);
  trayOf(shown ? "Claude's themes are in" : short > 0 ? `${count(short, 'idea')} to go` : `${count(own.length, 'idea')} of yours`, covers.length > 0 && h('div', { className: 'tray' }, covers.map((s) => shaped(photo(s, covers, { size: 360 }), null, s))),
    shown ? h('a', { className: 'btn main', href: link('themes') }, 'See all the themes') : h(short > 0 ? 'button' : 'a', short > 0 ? { className: 'main', disabled: true } : { className: 'btn main', href: link('themes') }, 'Go through your themes'));
}
/** One of your ideas as a card on the table, with the photos found for it so far. */
function ideaCard(p, style) {
  const finding = waitsHere('gather') || running() && job.step === 'gather' && job.trip === S.trip.id;
  return h('article', { className: 'snap note', id: `a${p.id}`, style }, h('div', {}, h('h2', {}, p.title), !sameWords(p) && h('p', { className: 'small quiet' }, p.detail.same)),
    p.gathered ? [h('p', { className: 'small quiet' }, p.examples.length ? `${count(p.fitting, 'photo')} ${p.fitting === 1 ? 'fits' : 'fit'}` : 'No close fits. You can still look through all of them.'), p.examples.length > 0 && h('div', { className: 'few' }, p.examples.slice(0, 4).map((s) => photo(s, p.examples)))] : looking_('gather', 'Find the photos', themeOf(job) === p.title, !finding && !p.album && removeButton(p)),
    h('div', { className: 'row' }, p.album ? [h('span', { className: 'small quiet' }, 'On your shortlist'), h('button', { className: 'plain small', 'aria-label': `Take ${p.title} off the shortlist`, onclick: () => unpick(p) }, 'Take off')] : (p.gathered || finding) && [p.gathered && listButton(p, ''), removeButton(p)], renameButton(p)));
}
/** The next idea, still blank. */
const blankCard = (n, style) => h('div', { className: 'snap note blank', style }, ideaText(['Something you keep noticing', 'A colour, a mood, a place', 'Rough is good'][n] ?? 'Another one?', { 'aria-label': 'Your idea', rows: 3 }), h('div', { className: 'row' }, h('button', { className: 'main', onclick: () => sendIdea('theme') }, 'Find photos for this')));

/** After the reveal: where the two of you met, and what only one of you saw. */
function compared() {
  if (!S.compare.length) return null;
  const by = new Map(S.picker.proposals.map((p) => [p.id, p])), met = new Set(S.compare.flatMap((c) => c.close.map((x) => x.id))), only = S.picker.proposals.filter((p) => !p.own && p.axis !== 'asked' && p.passed && !p.cleared && !met.has(p.id));
  const box = h('details', { className: 'compared section', open: remember(`compared-${S.trip.id}`) === 'open', ontoggle: () => remember(`compared-${S.trip.id}`, box.open ? 'open' : 'closed') }, h('summary', {}, 'Great minds? You and Claude'),
    h('ul', {}, S.compare.map((c) => h('li', {}, h('strong', {}, by.get(c.own).title), h('p', { className: 'quiet' }, !c.looked ? 'Claude is still finding photos for this one.' : c.close.length ? ['Claude saw something close: ', c.close.slice(0, 3).map((x, i) => [i ? ', ' : '', h('a', { href: `#a${x.id}`, onclick: (e) => { e.preventDefault(); const card = document.getElementById(`a${x.id}`); card ? (card.closest('details:not([open])')?.setAttribute('open', ''), card.scrollIntoView({ behavior: 'instant' })) : by.get(x.id).album && (location.hash = albumLink(by.get(x.id))); } }, by.get(x.id).title), ` (${x.shared} of its ${x.of} examples fit yours)`]), '.'] : 'Only you saw this.')))),
    only.length > 0 && [h('strong', {}, 'Only Claude saw'), h('ul', { className: 'only' }, only.map((p) => h('li', {}, p.title)))]);
  return box;
}
/** The box for an idea. What is typed is kept while the page redraws. */
const ideaText = (placeholder, more) => { const box = h('textarea', { id: 'idea', value: idea, maxLength: 500, placeholder, ...more, oninput: () => { idea = box.value; },
  onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendIdea('theme'); } } }); return box; };
async function sendIdea(what) {
  const was = S.gate.hidden, s = await post(what, { text: $('idea').value }); if (!s) return; idea = ''; writing = false; S = s; job = s.job; queue = s.queue; follow(); draw();
  if (was && !S.gate.hidden) return toast(`That's ${S.gate.need}. Here are Claude's themes too.`); const q = waitsHere(what === 'theme' ? 'gather' : 'steer'); toast(q ? `Added. ${waitingWords(q)}` : 'Added. Claude is looking now.');
}
/** Where you say what you are after. */
function ideaBox() {
  const box = ideaText(S.gate.hidden ? 'Something you keep noticing in these photos' : 'For example: quiet corners with nobody in them', { 'aria-labelledby': 'idea-label', rows: 2 });
  return h('section', { className: 'askbox' }, h('h2', { id: 'idea-label' }, 'Got an idea?'),
    h('p', { className: 'quiet' }, 'A subject, a colour, a mood, a place.'), box,
    h('div', { className: 'row' }, h('button', { className: 'main', onclick: () => sendIdea('theme') }, 'Find photos for this'), !S.gate.hidden && h('button', { onclick: () => sendIdea('direction') }, 'Ask Claude for themes like this')),
    h('p', { className: 'small quiet' }, !S.gate.hidden ? '"Find photos" keeps your words and gives them a short title. "Ask Claude" suggests up to three new themes.' : 'Claude keeps your words, gives them a short title and finds photos to match. You choose from them.'));
}
/** Another title for a theme you wrote. Nothing else about it changes. It is asked over the page, so nothing being drawn again below can take it away while you type. */
function rename(p) {
  const box = $('naming'), title = h('input', { type: 'text', id: 'title', value: p.title, maxLength: 60, required: true, autocomplete: 'off', 'aria-labelledby': 'naminghead', 'aria-describedby': 'namingsay' }), go = h('button', { className: 'main' }, 'Save');
  const done = async (e) => {
    e.preventDefault(); title.value = title.value.trim(); if (!title.reportValidity() || go.disabled) return;
    go.disabled = true; const s = await retitle(p, title.value); go.disabled = false;
    if (!s) return;
    const was = p.title, now = titled(s, p); box.close(); redraw(s);
    if (now !== was) toast(`Now called ${now}.`, () => retitle(p, was).then((x) => x && redraw(x)));
  };
  box.replaceChildren(h('form', { onsubmit: done }, h('h1', { id: 'naminghead' }, 'Rename your theme'), h('blockquote', { className: 'quiet' }, p.detail.same), title, h('p', { className: 'small quiet', id: 'namingsay' }, 'Only the title changes. Your photos and films stay as they are.'), h('div', { className: 'acts' }, h('button', { type: 'button', onclick: () => box.close() }, 'Cancel'), go)));
  box.onclose = () => { document.body.append($('toast')); document.querySelector(`[data-rename="${p.id}"]`)?.focus({ preventScroll: true }); };
  box.showModal(); title.focus(); title.select();
}
$('naming').addEventListener('keydown', (e) => e.stopPropagation()); // a digit or a space in a title is not a shortcut of the page below
const renameButton = (p) => p.own && h('button', { className: 'plain small rename', 'data-rename': p.id, 'aria-label': `Rename ${p.title}`, onclick: () => rename(p) }, 'Rename');
const retitle = (p, title) => post('theme-title', { proposal: p.id, title }), titled = (s, p) => s.picker.proposals.find((x) => x.id === p.id).title;
const redraw = (s) => { S = s; job = s.job; filming = s.filming; queue = s.queue; copy = s.copy; follow(); draw(); };
/** A short theme is its own title, so it isn't shown twice. */
const sameWords = (p) => p.detail.same.toLowerCase().replace(/[.\s]+$/, '') === p.title.toLowerCase();
/** The theme that photos are being found for right now. */
const themeOf = (j) => j?.step === 'gather' && /^find photos for (.+)$/s.exec(j.stage)?.[1];
/** What Claude is doing about a theme you wrote or a direction you gave. */
const looking_ = (step, words, now, also) => { const here = job?.trip === S.trip.id && job.step === step; return here && running() && now ? onIt(step === 'gather' ? 'Claude is finding its photos.' : 'Claude is looking.') : here && running() || waitsHere(step) ? h('p', { className: 'quiet' }, 'Waiting its turn.') : h('div', {}, here && failed() && ending(), h('div', { className: 'row' }, h('button', { onclick: () => start(step) }, words), also)); };
const directionLine = (d) => h('div', { className: 'found' }, h('p', {}, h('strong', {}, d.text)), d.found === 0 ? h('p', { className: 'quiet' }, 'Nothing new for this one. Try other words, or press "Find photos for this" with these.') : looking_('steer', 'Look now', d === S.directions.find((x) => x.found === null)));
/** Puts a theme on the shortlist and stays here, for the next one. */
const listButton = (p, look = 'main') => h('button', { className: look, 'data-list': p.id, 'aria-label': `Shortlist ${p.title}`, onclick: () => shortlist(p) }, 'Shortlist');
const shortlist = (p) => decided(p, () => post('album', { action: { do: 'pick', proposal: p.id }, rev: S.rev })).then((s) => { if (s) themeSaid(`${p.title} is on your shortlist.`, () => { themeNow = p.id; album({ do: 'undo' }); }); return s; });
/** Once you decide on a theme it leaves the list. The next one takes its place on the screen, and the focus goes to that one's Remove, never to its Shortlist. */
async function decided(p, send) {
  const list = [...document.querySelectorAll('[data-remove]')].map((b) => b.dataset.remove), at = list.indexOf(String(p.id)), next = list[at + 1], y = $(`a${p.id}`)?.getBoundingClientRect().top, s = await send();
  if (!s) return;
  S = s; job = s.job ?? job; queue = s.queue ?? queue; follow(); draw();
  // Near the end of the list the page may be too short to scroll that far, so it gets the room.
  if (next && y !== undefined) { const by = $(`a${next}`).getBoundingClientRect().top - y, short = scrollY + by + innerHeight - document.documentElement.scrollHeight; if (short > 0) main.style.minHeight = `${main.offsetHeight + short}px`; scrollBy({ top: by, behavior: 'instant' }); }
  (document.querySelector(`[data-remove="${next ?? list[at - 1]}"]`) ?? main).focus({ preventScroll: true });
  return s;
}
/** Takes a theme off the list. What is typed in its note goes along, also when it isn't saved yet. */
const removeButton = (p, label = 'Remove') => h('button', { 'data-remove': p.id, 'aria-label': `Remove ${p.title}`, onclick: (e) => verdict(p, 'no', e.target.closest('article').querySelector('textarea')?.value ?? p.note) }, label);
/** The themes you removed, folded away and small, so they are out of sight but never lost. */
const removed = (ps) => ps.length > 0 && h('details', { className: 'section', open: revealNo, ontoggle: (e) => { revealNo = e.target.open; } }, h('summary', {}, `Removed (${ps.length})`), h('p', { className: 'quiet' }, "Claude won't suggest these again."),
  h('ul', { className: 'removed' }, ps.map((p) => h('li', { id: `a${p.id}` }, h('div', { className: 'thumbs' }, (p.own ? p.examples : p.members).slice(0, 3).map((s, i, few) => photo(s, few))),
    h('div', { className: 'what' }, h('strong', {}, p.title), !sameWords(p) && h('span', { className: 'small quiet' }, p.detail.same), p.note && h('span', { className: 'small quiet' }, `You wrote: ${p.note}`)),
    h('button', { 'aria-label': `Bring back ${p.title}`, onclick: () => verdict(p, '', p.note) }, 'Bring back')))));
const albumLink = (p) => `#album/${S.trip.id}/${p.id}${backTo(p)}`;

const checks = (p) => { const d = p.detail; return [h('h3', {}, 'How the examples scored'), h('div', { className: 'scores' }, h('span', {}, `Obvious without a title ${d.scores.obvious}`), h('span', {}, `Variety ${d.scores.variety}`), h('span', {}, `Photos ${d.scores.strength}`), h('span', {}, `Interest ${d.scores.interest}`), h('span', {}, 'out of 10')),
  d.strangerSaid[0] && h('p', { className: 'small' }, `Seen without its title, Claude said: “${d.strangerSaid[0]}”`), d.weakest && h('p', { className: 'small' }, `Weakest point: ${d.weakest}`)]; };
function opinion(p) {
  const say = (v, label) => h('button', { ariaPressed: String(p.verdict === v), onclick: () => verdict(p, p.verdict === v ? '' : v, note.value) }, label);
  const note = h('textarea', { value: p.note, placeholder: 'Anything to change?', 'aria-label': `Note on ${p.title}`, onchange: () => verdict(p, p.verdict, note.value) });
  return [h('h3', {}, 'What do you think?'), h('p', { className: 'small quiet' }, 'Claude reads this before it suggests more.'), h('div', { className: 'row' }, say('post', 'Would post'), say('nearly', 'Nearly')), h('br'), note];
}

// ---- one album ----
const album_ = () => S.picker.proposals.find((p) => p.id === where().id && p.album);
const remember = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* private window */ } };
let lastAlbum = null, openTall = false;

// ---- portrait or landscape ----
/** Which way round the album is. You say so, whenever you like, and nothing is chosen for you. */
function shapeBox(p, a) {
  const pick = (shape, label) => h('button', { className: 'way', ariaPressed: String(a.shape === shape), 'data-shape': shape, onclick: () => a.shape !== shape && change({ do: 'shape', album: a.id, shape }) }, h('i', { className: shape }), label);
  return h('div', { className: `row switch ways ${a.shape ? '' : 'ask'}`, role: 'group', 'aria-label': 'Which way round is this album?' }, !a.shape && h('strong', {}, 'Which way round?'), pick('portrait', 'Portrait'), pick('landscape', 'Landscape'));
}
function waysSay(a) {
  const odd = a.shape === 'landscape' ? a.shots.filter((s) => !info(s).wide).length : 0;
  return odd ? `${count(odd, 'photo')} you chose ${odd === 1 ? 'is' : 'are'} upright, so ${odd === 1 ? 'it gets' : 'they get'} cropped.` : '';
}
/** Nothing after choosing photos opens for an album with photos until you have said which way round it is. */
const needsShape = (p) => p.album.shots.length > 0 && !p.album.shape;
const sayShape = (p, shape) => change({ do: 'shape', album: p.album.id, shape });
/** The question on a page of its own, with one of your photos in both shapes. It comes before you choose photos, where it can wait, and in place of a film page, where it can't. One press answers it and goes on. */
function askShape(p, later = false) {
  const a = p.album, one = a.shots[0] ?? a.standouts[0] ?? a.strong[0] ?? p.members[0], wide = a.strong.filter((s) => info(s).wide).length, say = later && a.gathered && a.strong.length > 0;
  const way = (shape, label, more, turn) => { const print = h('span', { className: 'snap deal', style: `--r: ${RATIO[shape]}; --turn: ${turn}deg` }, one ? h('img', { src: src(one, 1620), alt: '' }) : h('i')); return h('button', { 'data-shape': shape, onclick: () => sayShape(p, shape).then(openFilms).then(draw) }, print, h('strong', {}, label), more && h('span', { className: 'quiet' }, more)); };
  show(asks_('Portrait or landscape?', 'Instagram gives every photo in a post one shape. You can change it later.', later && h('button', { onclick: () => { remember(`shape-later-${a.id}`, 'yes'); draw(); } }, 'Show me the photos first')),
    h('div', { className: 'shapes', role: 'group', 'aria-label': 'Which way round is this album?' }, way('portrait', 'Portrait', say && (wide ? 'Wide photos fit too, cropped' : count(a.strong.length, 'photo')), -2), way('landscape', 'Landscape', say && (wide ? `Only the ${wide} wide ones` : 'None of these are wide'), 1.5)));
}
/** Moves a photo's crop on the page. It is saved once you let go. */
function moveCrop(s, at) { const p = album_(); p.album.crops[s] = Math.max(0, Math.min(1, at)); document.querySelectorAll(`.cell[data-shot="${s}"]`).forEach((b) => paintCell(b, p)); }
let cropping = null; // a crop moved with the arrow keys, not saved yet
function saveCrop(s, wait = 0) { clearTimeout(cropping?.timer); const go = () => { cropping = null; const a = album_()?.album; return a && change({ do: 'crop', album: a.id, shot: s, at: a.crops[s] }); }; if (!wait) return go(); cropping = { go, shot: s, timer: setTimeout(go, wait) }; }
/** Dragging a photo you chose moves its crop. Without a drag it is a press, which chooses the photo or takes it out. */
function drag(pick, s) {
  let d = null, dragged = false;
  pick.addEventListener('pointerdown', (e) => { dragged = false; const x = sits(album_(), s); if (e.button || !x.cut) return; d = { ...x, touch: e.pointerType === 'touch', waits: e.pointerType === 'touch' && !x.side, held: false, x: e.clientX, y: e.clientY, from: x.at, on: album_().album.shots.includes(s), box: pick.getBoundingClientRect() }; if (d.touch && d.on) d.hold = setTimeout(() => { d.held = dragged = true; pick.setPointerCapture(e.pointerId); pick.classList.add('held'); }, 300); });
  pick.addEventListener('pointermove', (e) => {
    if (!d || d.waits && !d.held) return;
    const by = d.side ? e.clientX - d.x : e.clientY - d.y;
    if (!dragged) { if (Math.hypot(e.clientX - d.x, e.clientY - d.y) <= 6) return; dragged = true; pick.setPointerCapture(e.pointerId); }
    if (d.on) moveCrop(s, d.from + by / ((1 - d.keep) * (d.side ? d.box.width : d.box.height)));
  });
  // Up and down is also how the page scrolls, so there a finger holds the photo first.
  pick.addEventListener('touchmove', (e) => { if (d?.held) e.preventDefault(); }, { passive: false });
  pick.addEventListener('contextmenu', (e) => { if (d?.touch) e.preventDefault(); });
  const end = () => { clearTimeout(d?.hold); pick.classList.remove('held'); if (d && dragged) { if (d.on) saveCrop(s); setTimeout(() => { dragged = false; }); } d = null; };
  pick.addEventListener('pointerup', end); pick.addEventListener('pointercancel', end);
  pick.addEventListener('click', (e) => { if (dragged) { dragged = false; e.stopImmediatePropagation(); return; } choose(s); });
  pick.addEventListener('keydown', (e) => {
    const x = sits(album_(), s), way = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!way || !x.cut || !album_().album.shots.includes(s) || /Up|Down/.test(e.key) === x.side || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault(); if (cropping && cropping.shot !== s) cropping.go(); moveCrop(s, x.at + way * .05); saveCrop(s, 600);
  });
}

// ---- where every album is ----
/** An album's steps, in order. This is the only list of them: the bars, the numbers, the links and the order in the panel all follow from it.
 *  `done` says whether there is something in it. An `auto` step happens by itself, so nothing at the top leads to it. */
const STEPS = [
  { id: 'photos', t: 'Choose photos', to: (p) => albumLink(p), pages: ['album'], done: (a) => a.shots.length > 0 },
  { id: 'narrow', t: 'Narrow down', to: (p) => narrowLink(p), pages: ['narrow'], done: (a) => a.narrowed },
  { id: 'made', t: 'Film previews', to: (p) => filmLink(p), pages: [], auto: true, done: (a) => !!a.film || a.previews.kept.length > 0 || a.previews.status === 'ready' && !a.previews.photos.some((x) => x.stand) },
  { id: 'films', t: 'Compare films', to: (p) => filmLink(p), pages: ['films', 'missed'], done: (a) => !!a.film || a.previews.kept.length > 0 },
  { id: 'album', t: 'Album previews', to: (p) => wholeLink(p), pages: [], auto: true, done: (a) => !!a.film || a.whole.looks.length > 0 && a.whole.photos.length > 0 && !missing(a.whole, a.whole.looks).pictures },
  { id: 'whole', t: 'Pick the film', to: (p) => wholeLink(p), pages: ['whole', 'done'], done: (a) => !!a.film }];
const stepAt = (id) => STEPS.findIndex((s) => s.id === id), stepDone = (p, id) => STEPS[stepAt(id)].done(p.album);
const albumsNow = () => S.picker.proposals.filter((p) => p.album).sort((a, b) => a.album.id - b.album.id);
const stepLink = (p, id) => STEPS[stepAt(id)].to(p);
/** Photos and a film are all an album needs before you can finalize it. */
const candidate = (p) => p.album.narrowed && p.album.shots.length > 0 && !!p.album.film;
/** Where the copies of a finalized album have got to. */
function sending(p) {
  const c = p.album.copy?.state, is = (kind, say) => ({ kind, say });
  if (copying() && (copy.album === p.id || !copy.album && copy.trip === S.trip.id && c !== 'done')) return is('work', 'Copying to its folder');
  if (c === 'done') return is('done', 'In its folder');
  return c === 'old' ? is('you', 'Needs copying again') : is('you', 'Not copied yet');
}
/** The albums that get posted: every one you finalized. */
const posts_ = () => albumsNow().filter((p) => p.album.final);
/** The step an album is on, in words, and its `kind`: `you` when it waits for you, `work` while it is being worked on, `queued` when that has yet to start, `done` once you finalized it. Worked out each time, never stored. */
function standing(p) {
  const a = p.album, w = a.whole, v = a.previews, mine = queue.items.filter((x) => x.album === p.id), live = mine.find(making), wait = mine.find((x) => !x.problem), is = (at, kind, say) => ({ at, kind, say }), end = a.whole.looks.length ? 'whole' : 'films', film = (q) => (q.kind === 'whole' ? 'album' : v.kept.length ? 'films' : 'made');
  // Films that are on every photo can be looked at while the others are made.
  const some = w.photos.length ? w.looks.filter((l) => w.photos.every((x) => x.done.includes(l))).length : 0, so = (q, say) => (q.kind === 'whole' && some ? `${some} of ${count(w.looks.length, 'film')} ready to see` : say);
  // Until you say these are the ones, that is what waits for you, whatever is being made meanwhile.
  if (a.shots.length && !a.narrowed) { const n = a.shots.length, over = n - a.target; return over > 0 ? is('narrow', 'you', `${n} chosen, ${over} to cut`) : a.cut.length ? is('narrow', 'you', `Down to ${n}. Happy?`) : is('photos', 'you', `${n} chosen so far`); }
  if (a.final && !needsShape(p)) return is(end, 'done', a.copy?.state === 'done' ? 'In its folder' : 'Finalized'); // also while its last previews are still being made
  if (live && !(a.film && live.kind === 'whole')) return is(film(live), 'work', so(live, doing(filming)));
  if (wait && !(a.film && wait.kind === 'whole') && !queue.held) return is(film(wait), 'queued', so(wait, `Waiting its turn${wait.kind === 'whole' ? `, ${count(wait.looks.length, 'film')}` : ''}`));
  if (mine.length && !(a.film && mine[0].kind === 'whole' && !mine[0].problem)) return is(film(mine[0]), 'you', mine[0].kind === 'whole' ? 'The whole album stopped' : 'Film previews stopped');
  const ask = needsShape(p), which = 'Portrait or landscape?';
  if (!a.shots.length) return !a.gathered && running() && job.step === 'gather' ? is('photos', 'work', 'Claude is finding photos') : is('photos', 'you', 'Choose its photos');
  if (a.film) return ask ? is(end, 'you', which) : is(end, 'you', 'Film chosen. Finalize it');
  if (w.looks.length && !missing(w, w.looks).pictures) return is('whole', 'you', ask ? which : `Ready in ${count(w.looks.length, 'film')}. Pick one`);
  // Nobody has to press anything for the previews, so an album you have narrowed down waits for them, also when they are made in the background.
  if (v.status !== 'ready' && !v.kept.length) { if (filmJob(p) && early_()) return is('made', 'work', doing(filming)); if (early_ahead(p) && !ahead().problem) return is('made', 'queued', 'Film previews come next'); }
  if (v.made && v.kept.length) return is('films', 'you', ask ? which : `${v.kept.length} of ${S.looks.length} films shortlisted`);
  if (v.made) return v.status === 'ready' ? is('films', 'you', ask ? which : 'Film previews ready') : is('made', 'you', ask ? which : 'Some film previews made');
  return is('made', 'you', ask ? which : 'Ready for its films');
}
/** Your albums in the order of the panel: the one with the most left to do first. On the same step, one that waits for you goes before one being made, and that before one in the queue. Finished albums come last. */
const TURN = { you: 0, work: 1, queued: 2, done: 3 };
function inTurn() {
  const at = new Map(albumsNow().map((p) => { const x = standing(p); return [p, (x.kind === 'done' ? STEPS.length : stepAt(x.at)) * 10 + TURN[x.kind]]; }));
  return [...at.keys()].sort((a, b) => at.get(a) - at.get(b)); // equal ones stay as they were picked
}

function albumPage() {
  const p = album_();
  if (!p) return location.replace(link('home'));
  if (lastAlbum !== p.id) { lastAlbum = p.id; openMore = openRest = openTall = false; }
  const a = p.album;
  if (!a.shape && !a.shots.length && !remember(`shape-later-${a.id}`)) return askShape(p, true);
  show(asks_('Circle the ones you like', sameWords(p) ? 'More than you need. You narrow them down next.' : p.detail.same, shapeBox(p, a)), choosing(p, a),
    h('p', { className: 'section' }, h('button', { className: 'plain', onclick: () => unpick(p) }, 'Remove this album')));
  bar(p);
}

/** Puts the theme back with the others. The choices come back with Undo. */
async function unpick(p) {
  const n = p.album.shots.length, here = where().page, s = await post('album', { action: { do: 'unpick', album: p.album.id }, rev: S.rev });
  if (!s) return;
  S = s; themeNow = p.id; if (ALBUM[here]) location.hash = begun() && albumsNow().length ? landing('home') : link('themes'); else draw();
  (here === 'themes' ? themeSaid : toast)(`${p.title} is back with the other themes.${n ? ` Undo brings back ${n === 1 ? 'the photo' : `the ${n} photos`} you chose.` : ''}`, () => album({ do: 'undo' }));
}

/** How large the photos in the wall are. Each page keeps its own: large to choose by, and small enough to see the album together when you narrow it down. */
function photoSize(key = 'size', min = 260, start = 420) {
  const size = h('input', { type: 'range', id: 'size', min, max: 1000, step: 20, value: remember(key) ?? start, oninput: () => { main.style.setProperty('--tall', `${size.value}px`); remember(key, size.value); } });
  main.style.setProperty('--tall', `${size.value}px`);
  return [h('label', { htmlFor: 'size' }, 'Photo size'), size];
}
function choosing(p, a) {
  const labels = h('input', { type: 'checkbox', id: 'labels', checked: remember('labels') !== 'off', onchange: () => { remember('labels', labels.checked ? 'on' : 'off'); main.classList.toggle('nolabels', !labels.checked); } });
  main.classList.toggle('nolabels', !labels.checked);
  const mine = job?.trip === S.trip.id && job.step === 'gather', seen = new Set([...a.strong, ...a.loose]), flat = a.shape === 'landscape', wide = (s) => info(s).wide, others = S.picker.order.filter((s) => !seen.has(s));
  // A landscape album is made of wide photos. Upright ones can still be used, but lose more than half, so they are folded away.
  const timed = remember('wall-order') === 'time', nth = timed && new Map(S.picker.order.map((s, i) => [s, i])), sorted = (list) => (timed ? [...list].sort((x, y) => nth.get(x) - nth.get(y)) : list); // the trip's own order is the order the photos were taken in
  const strong = sorted(flat ? a.strong.filter(wide) : a.strong), loose = sorted(flat ? a.loose.filter(wide) : a.loose), tall = sorted(flat ? [...a.strong, ...a.loose].filter((s) => !wide(s)) : []), rest = sorted(flat ? [...others.filter(wide), ...others.filter((s) => !wide(s))] : others);
  const by = (time, label) => h('button', { ariaPressed: String(timed === time), onclick: () => { remember('wall-order', time ? 'time' : 'fit'); draw(); } }, label);
  const hint = h('p', { className: 'quiet small hint' }, `${count(strong.length, flat ? 'wide photo' : 'photo')} that ${strong.length === 1 ? 'fits' : 'fit'}, ${timed ? 'in the order you took them' : 'closest first'}. ${a.shape && !flat ? ` ${dragging} the bright part of one you chose to set its crop.` : ''}`);
  const grid = (list) => h('div', { className: `wall ${flat ? 'flat' : ''}` }, list.map((s) => cell(p, s, list)), h('i'));
  const part = (label, list, open, set, note) => { const box = h('details', { className: 'section', open, ontoggle: () => { set(box.open); if (box.open && !box.querySelector('.wall')) box.append(grid(list)); } }, h('summary', {}, label), note && h('p', { className: 'quiet small' }, note), open && grid(list)); return list.length > 0 && box; };
  return [h('p', { className: 'small quiet', id: 'wayssay' }, waysSay(a)), h('div', { className: 'row tools' }, photoSize(), h('div', { className: 'row', role: 'group', 'aria-label': 'Sort by' }, h('span', { 'aria-hidden': 'true' }, 'Sort by'), by(false, 'Best fit'), by(true, 'Time taken')), a.standouts.length > 0 && h('label', { className: 'row' }, labels, star(), `Claude's standouts (${a.standouts.length})`)),
    !a.gathered && (mine && running() ? h('div', { className: 'found' }, onIt('Claude is still finding more. Start choosing now.'))
      : waitsHere('gather') ? h('p', { className: 'found' }, `Claude will find more. ${waitingWords(waitsHere('gather'))} Start choosing now.`)
      : h('div', { className: 'found' }, mine && failed() && ending(), h('p', {}, p.own ? 'Claude can find the photos for this.' : 'So far these are just the examples. Claude can find the rest.'), h('button', { className: 'main', onclick: () => start('gather') }, 'Find every photo that fits'))),
    hint, grid(strong),
    part(`Upright photos that fit the theme (${tall.length})`, tall, openTall, (v) => { openTall = v; }, 'Cropped to landscape, less than half of each is left.'),
    part(`Show more: ${count(loose.length, 'looser fit')}`, loose, openMore, (v) => { openMore = v; }),
    part(`All other photos from the trip (${rest.length})`, rest, openRest, (v) => { openRest = v; })];
}

/** Marks a photo Claude would start with. It is only a hint, so it stays clear of the circle that says what you chose. */
const standout = (p, s) => p.album.standouts.includes(s), star = (title) => h('span', { className: 'star', ...(title && { title }), 'aria-hidden': 'true' }, h('i'));
/** What moves a photo or its crop: a finger has to hold it first, because a swipe scrolls. */
const touch = matchMedia('(pointer: coarse)').matches, dragging = touch ? 'Hold, then drag' : 'Drag';
/** One photo in the wall. Pressing it chooses it; the corner button shows it larger. */
function cell(p, s, list) {
  const x = info(s), box = h('div', { className: 'cell', 'data-shot': s });
  const pick = h('button', { className: 'pick' }, h('span', { className: 'whole' }, bigImg(s, 1620), h('span', { className: 'keeps' })), loop(s), h('span', { className: 'badge' }), standout(p, s) && star("One of Claude's standouts for this theme"));
  drag(pick, s);
  box.append(pick,
    h('button', { className: 'larger', 'aria-label': `See ${x.name} larger`, title: 'See it larger', onclick: () => view(list, list.indexOf(s), choose) }, '⤢'),
    h('div', { className: 'under small' }, x.frames.length > 0 && h('span', { className: 'frames' }, h('span', { className: 'quiet' }, `${x.frames.length} similar frames`), x.frames.map((f) => h('button', { className: 'ph', 'data-frame': f.id, 'aria-label': `Use frame ${f.name}`, onclick: () => frame(s, f.id) }, h('img', { src: frameSrc(f.id, 360), alt: '', loading: 'lazy' }))))));
  paintCell(box, p);
  return box;
}
/** Changes a cell in place, so choosing a photo never makes the wall flicker or jump. */
function paintCell(box, p) {
  const s = Number(box.dataset.shot), x = info(s), at = p.album.shots.indexOf(s), pick = box.querySelector('.pick');
  if (at >= 0 && box.dataset.was === 'out') box.classList.add('pop'); else if (at < 0) box.classList.remove('pop');
  box.dataset.was = at >= 0 ? 'in' : 'out'; box.classList.toggle('chosen', at >= 0);
  pick.ariaPressed = String(at >= 0);
  pick.setAttribute('aria-label', `${pressWords(at >= 0)} ${x.name}${standout(p, s) ? ", one of Claude's standouts" : ''}`);
  box.querySelector('.badge').textContent = at >= 0 ? at + 1 : '';
  box.querySelectorAll('[data-frame]').forEach((f) => { f.ariaPressed = String(f.dataset.frame === x.lead); });
  const im = pick.querySelector('img'), want = bigSrc(s, 1620);
  if (im.getAttribute('src') !== want) im.src = want;
  // Every photo shows whole. Only one you chose shows its crop, so there is something to drag once there is something to decide.
  const c = sits(p, s), cut = at >= 0 && c.cut, pc = (n) => `${n * 100}%`, off = (1 - c.keep) * c.at;
  box.style.setProperty('--r', c.own); box.classList.toggle('cropped', cut); box.dataset.moves = cut ? c.side ? 'side' : 'up' : '';
  if (cut) Object.assign(box.querySelector('.keeps').style, c.side ? { left: pc(off), width: pc(c.keep), top: 0, height: '100%' } : { top: pc(off), height: pc(c.keep), left: 0, width: '100%' });
  pick.title = cut ? `Keeps ${Math.round(c.keep * 100)}% of the photo. Drag to move the crop${c.side ? ', or use the left and right arrow keys' : ', or use the up and down arrow keys'}.` : '';
}
/** What a press on a photo does: choosing on one page, cutting on the next. */
const pressWords = (mine) => (where().page === 'narrow' ? mine ? 'Cut' : 'Bring back' : mine ? 'Take out' : 'Choose');
function repaint() { const p = album_(), ways = $('wayssay'); if (ways) ways.textContent = waysSay(p.album); document.querySelectorAll('.cell').forEach((b) => paintCell(b, p)); bar(p); frameUp(); }
/** One change at a time, in the order you made them, so a quick press right after a drag isn't refused as out of date. */
let changing = Promise.resolve();
function change(action, more) {
  if (cropping && action.do !== 'crop') cropping.go();
  if (aiming && action.do !== 'target') aiming.go();
  return changing = changing.then(async () => { const was = album_()?.album.shape, s = await post('album', { action, rev: S.rev, ...more }); if (!s) return; S = s; job = s.job; filming = s.filming; queue = s.queue; follow(); album_()?.album.shape !== was ? draw() : where().page === 'album' ? repaint() : where().page === 'narrow' ? narrowAgain() : where().page === 'review' && saves ? null : draw(); return s; });
}
const choose = (s) => { const a = album_().album; return change({ do: !a.shots.includes(s) ? 'add' : where().page === 'narrow' ? 'cut' : 'remove', album: a.id, shot: s }); };
async function frame(shot, id) { const s = await post('frame', { shot, photo: id }); if (s) { S = s; where().page === 'album' ? repaint() : draw(); } }

/** The album's photos in the tray, in their order. In a film once it has one and they are made. Where you put them in order (`sorts`), a drag moves one, and so do the arrow keys. */
function photoTray(p, sorts) {
  const { shots } = p.album; sorts &&= shots.length > 1;
  const tile = (s, n) => shaped(h('button', { className: 'ph', 'aria-label': sorts ? `${n + 1}: ${info(s).name}${n ? '' : ', the cover'}. The arrow keys move it` : `See ${info(s).name} larger`, onclick: () => view(p.album.shots, p.album.shots.indexOf(s), null, p.id) }, h('img', { src: (where().page === 'done' || sorts && returning(p)) && inFilm(p, s, 360) || src(s, 360), alt: '', loading: 'lazy' })), p, s);
  if (!sorts) return h('div', { className: 'tray', 'data-keep': 'tray' }, shots.map(tile));
  const list = h('ol', { className: 'tray order', 'data-keep': 'tray', 'aria-label': `${p.title}, in order` }, shots.map((s, n) => h('li', { 'data-shot': s, title: n ? null : 'The cover' }, tile(s, n)))); sortable(list); byArrows(list); return list;
}
function bar(p) {
  const a = p.album;
  if (returning(p)) return backFoot(p, h('a', { className: 'btn', href: narrowLink(p) }, 'Narrow down'));
  $('bar').hidden = false;
  $('bar').replaceChildren(a.shots.length ? photoTray(p) : h('div', { className: 'tray' }, h('span', { className: 'quiet' }, 'Nothing chosen yet')),
    h('div', { className: 'row' }, S.picker.undo && h('button', { onclick: () => change({ do: 'undo' }), title: `Undo ${S.picker.undo}` }, 'Undo'), a.shots.length > 0 && h('span', {}, `${a.shots.length} chosen`), !a.shots.length ? null : a.narrowed ? h('a', { className: `btn ${candidate(p) ? '' : 'main'}`, href: filmLink(p) }, 'Compare films') : h('a', { className: 'btn main', href: narrowLink(p) }, 'Narrow down')));
}

// ---- narrow down ----
/** From everything you might want to the photos you post. Cutting is all there is to do here: the size only guides you, up to what a post can hold. */
function narrowPage() {
  const p = album_();
  if (!p) return location.replace(link('home'));
  if (lastAlbum !== p.id) { lastAlbum = p.id; openMore = openRest = openTall = openCut = false; }
  const a = p.album;
  if (!a.shots.length && !a.cut.length) return show(h('h1', {}, 'Nothing to narrow down yet'), h('p', { className: 'quiet' }, 'Choose every photo you might want first.'), h('a', { className: 'btn main', href: albumLink(p) }, 'Choose photos'));
  const step = (d, label) => h('button', { 'data-aim': d, 'aria-label': label, onclick: () => aim(p, d) }, d < 0 ? '−' : '+');
  show(h('header', { className: 'question' }, h('div', {}, h('h1', { id: 'tocut', 'aria-live': 'polite' }), h('p', { className: 'quiet' }, `Press a photo to cut it.${a.shape ? ` ${dragging} the bright part to set its crop.` : ''}${a.shots.length > 1 ? ` ${dragging} the small ones below to change the order.` : ''}`)),
      h('div', { className: 'row corner' }, !a.shape && a.shots.length > 0 && shapeBox(p, a), h('div', { className: 'dial', role: 'group', 'aria-label': 'How many photos to aim for' }, h('span', {}, 'Aim for'), step(-1, 'Aim for one fewer'), h('strong', { id: 'aimed' }), step(1, 'Aim for one more')))),
    h('div', { className: 'row tools' }, photoSize('narrow-size', 200, 300)),
    [h('div', { className: 'wall narrow' }, a.shots.map((s) => cell(p, s, a.shots)), h('i')),
      h('details', { id: 'cut', className: 'section', open: openCut, ontoggle: (e) => { openCut = e.target.open; } }, h('summary', {}), h('div', { className: 'cuts' }))]);
  narrowSays(p);
}
let openCut = false;
/** What changes with every cut, without touching the photos. */
function narrowSays(p) {
  const a = p.album, n = a.shots.length, want = a.target, most = S.picker.max, over = n - want;
  $('tocut').textContent = !n ? 'You cut them all' : over > 0 && a.narrowed ? `${n} photos, all in` : over > 0 ? `${n} down to ${want}` : over ? `${count(n, 'photo')}, room for ${-over} more` : `Down to ${n}. Nice.`;
  $('aimed').textContent = want; for (const b of document.querySelectorAll('[data-aim]')) b.disabled = want + Number(b.dataset.aim) < 1 || want + Number(b.dataset.aim) > most;
  const box = $('cut'); if (box) {
    box.hidden = !a.cut.length; box.firstChild.textContent = `On the cutting room floor (${a.cut.length})`;
    box.lastChild.replaceChildren(...[...a.cut].reverse().map((s) => h('div', {}, photo(s, a.cut), h('button', { className: 'small', 'data-back': s, 'aria-label': `Bring back ${info(s).name}`, onclick: () => choose(s) }, 'Bring back'))));
  }
  if (sorting) return void (sorting.again = true); // the tray holds the photo being dragged
  const old = document.querySelector('#bar .order'), was = old?.scrollLeft ?? 0, on = old?.contains(document.activeElement) && document.activeElement.closest('li').dataset.shot;
  narrowTray(p, a, n, over, most); const list = document.querySelector('#bar .order'); if (!list) return;
  list.scrollLeft = was; if (on) list.querySelector(`[data-shot="${on}"] .ph`)?.focus({ preventScroll: true });
}
function narrowTray(p, a, n, over, most) {
  if (returning(p)) return backFoot(p, h('a', { className: 'btn', href: albumLink(p) }, 'Choose more'), n > 0 && photoTray(p, true));
  trayOf(over > 0 && a.narrowed ? `Keeping all ${n}` : over > 0 ? `${over} more to cut${n > most ? `. Instagram takes ${most} at most.` : ''}` : n ? 'These are the ones' : 'Bring some back, or choose others', n > 0 && photoTray(p, true), S.picker.undo && h('button', { onclick: () => change({ do: 'undo' }), title: `Undo ${S.picker.undo}` }, 'Undo'), h('a', { className: 'btn spare', href: albumLink(p) }, 'Choose more'),
    n > 0 && (a.narrowed ? h('a', { className: `btn ${candidate(p) ? '' : 'main'}`, href: filmLink(p) }, 'Compare films') : h('button', { id: 'narrowed', className: over > 0 ? '' : 'main', onclick: () => (over > 0 ? askSure(p) : narrowed(p)) }, over > 0 ? `Keep all ${n}` : 'Done, compare films')));
}
const narrowed = (p) => change({ do: 'narrowed', album: p.album.id }).then((s) => { if (s) location.hash = filmLink(p); });
/** More photos than you aimed for, or than a post takes: it asks once, and then it is up to you. */
function askSure(p) {
  const box = $('sure'), n = p.album.shots.length, most = S.picker.max, close = () => box.close();
  box.replaceChildren(h('h2', { id: 'surehead' }, 'Are you sure?'), h('p', { id: 'suresay' }, n > most ? `That's ${n} photos. Instagram takes ${most} at most in one post, and you aimed for ${p.album.target}.` : `That's ${n} photos. You aimed for ${p.album.target}.`),
    h('div', { className: 'row' }, h('button', { id: 'cutmore', onclick: close }, 'Keep cutting'), h('button', { className: 'main', onclick: () => { close(); narrowed(p); } }, `Yes, keep all ${n}`)));
  box.showModal(); $('cutmore').focus();
}
$('sure').addEventListener('click', (e) => { if (e.target === $('sure')) $('sure').close(); }); // beside it
/** After a change: a photo you cut leaves the wall, and the others stay as they are, without being loaded again. */
function narrowAgain() {
  const p = album_(), cells = [...document.querySelectorAll('.wall.narrow .cell')], of = (b) => Number(b.dataset.shot);
  if (saves) return; // another order is on its way, and the page has it already
  if (!p || !p.album.shots.length || p.album.shots.some((s) => !cells.some((b) => of(b) === s))) return draw();
  const left = cells.filter((b) => !p.album.shots.includes(of(b))), on = left.find((b) => b.contains(document.activeElement)), next = on && (cells.slice(cells.indexOf(on)).find((b) => !left.includes(b)) ?? cells.findLast((b) => !left.includes(b)));
  left.forEach((b) => b.remove()); cells.forEach((b) => left.includes(b) || paintCell(b, p));
  const wall = document.querySelector('.wall.narrow'), stay = [...wall.querySelectorAll('.cell')], sorted = p.album.shots.map((s) => stay.find((b) => of(b) === s)); if (sorted.some((b, i) => b !== stay[i])) glideAlong(wall, () => wall.prepend(...sorted)); const ways = $('wayssay'); if (ways) ways.textContent = waysSay(p.album);
  narrowSays(p); frameUp(); next?.querySelector('.pick').focus({ preventScroll: true });
}
let aiming = null; // a new size, not saved yet, so pressing a few times is one change
function aim(p, d) {
  p.album.target += d; clearTimeout(aiming?.timer); narrowSays(p);
  const go = () => { clearTimeout(aiming?.timer); aiming = null; return change({ do: 'target', album: p.album.id, size: p.album.target }); };
  aiming = { go, timer: setTimeout(go, 500) };
}

/* Putting the album in order: in the tray on Narrow down, and in the strip of the last look. There a drag moves the photo itself, and never its crop. */
let saves = 0;    // orders on their way to be saved. Until the last one is, the page is ahead of what comes back, and isn't drawn again
let owed = false; // it was asked to be, meanwhile
const shotsIn = (list) => [...list.children].filter((x) => x.dataset.shot).map((x) => Number(x.dataset.shot));
/** Changes the list and lets every photo slide from where it was. */
function glideAlong(list, go) {
  const was = new Map([...list.children].map((x) => [x, [x.offsetLeft, x.offsetTop]])); go();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const x of list.children) { const [l, t] = was.get(x), dx = l - x.offsetLeft, dy = t - x.offsetTop; if (dx || dy) x.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 180, easing: 'ease-out' }); }
}
/** One place along with the arrow keys. The focus goes along with the photo, so you can press again. */
const byArrows = (list) => list.addEventListener('keydown', (e) => {
  const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key], li = e.target.closest('li'), to = by < 0 ? li?.previousElementSibling : li?.nextElementSibling; if (!by || !e.target.matches('.ph') || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault(); if (!to?.dataset.shot) return; glideAlong(list, () => (by < 0 ? to.before(li) : to.after(li))); li.querySelector('.ph').focus(); saveOrder(list);
});
async function saveOrder(list) {
  const a = album_().album, was = a.shots, shots = a.shots = shotsIn(list);
  if (where().page === 'review') return saveStrip(list, was, shots);
  saves++; const ok = await change({ do: 'order', album: a.id, shots }); saves--; if (!ok) a.shots = was;
  if (where().page !== 'narrow' || saves) return;
  if (ok && !owed) narrowAgain(); else draw();
}
/** The same from the strip of the last look, where the page is drawn again once the last one is saved. The focus stays on the photo that moved. */
async function saveStrip(list, was, shots) {
  const p = album_(), on = list.contains(document.activeElement) && document.activeElement.closest('li').dataset.shot, root = list.closest('dialog') ?? main;
  saves++; const ok = await dealt(p, () => change({ do: 'order', album: p.album.id, shots }), () => change({ do: 'undo' })); saves--; if (!ok) p.album.shots = was;
  if (where().page !== 'review' || saves) return; draw(); if (on) root.querySelector(`ol [data-shot="${on}"] .ph`)?.focus({ preventScroll: true });
}
let sorting = null; // the photo being pressed or dragged to another place. The page isn't drawn again under it
/** Dragging a photo moves it, and the others make room. Where it goes is decided by the middle of the photo you see moving, not by the pointer: held by its edge, it would have to go nearly a whole photo too far. A finger holds it first, because a swipe scrolls. Near the top or the bottom the page scrolls along. Esc puts it back. */
function sortable(list) {
  let d = null, dragged = false;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const lift = () => {
    const { x, li } = d, pic = li.querySelector('.ph'), r = pic.getBoundingClientRect(), w = Math.min(r.width, 260), k = w / r.width, copy = pic.cloneNode(true);
    copy.className = 'ph lifted'; copy.tabIndex = -1; copy.ariaHidden = 'true'; Object.assign(copy.style, { width: `${w}px`, height: `${r.height * k}px` }); (list.closest('dialog') ?? document.body).append(copy);
    Object.assign(d, { copy, dx: (x - r.left) * k, dy: (d.y - r.top) * k, midX: w / 2, midY: r.height * k / 2, was: [...list.children], up: true }); dragged = true;
    list.setPointerCapture(d.id); li.classList.add('gap'); document.body.classList.add('sorting');
    follow_(); d.frame = requestAnimationFrame(edge);
  };
  const follow_ = () => { d.copy.style.transform = `translate(${d.x - d.dx}px, ${d.y - d.dy}px)`; };
  /** The place nearest to the middle of the dragged photo: first the row, then the photo in it. Worked out from the layout, because the photos themselves may still be sliding. */
  const place = () => {
    const o = list.getBoundingClientRect(), x = d.x - d.dx + d.midX - o.left + list.offsetLeft + list.scrollLeft, y = d.y - d.dy + d.midY - o.top + list.offsetTop, all = [...list.children].filter((c) => c.dataset.shot);
    const up = (c) => Math.abs(y - c.offsetTop - c.offsetHeight / 2), side = (c) => Math.abs(x - c.offsetLeft - c.offsetWidth / 2) - (c === d.li ? 4 : 0), row = Math.min(...all.map(up)), to = all.filter((c) => up(c) < row + 2).reduce((a, b) => (side(b) < side(a) ? b : a)); // where it is wins a tie, so it never flickers
    if (to !== d.li) glideAlong(list, () => (all.indexOf(to) > all.indexOf(d.li) ? to.after(d.li) : to.before(d.li)));
  };
  let then = 0;
  const edge = (now) => {
    if (!d?.up) return;
    if (list.matches('.tray')) { const o = list.getBoundingClientRect(), by = d.x < o.left + 50 ? d.x - o.left - 50 : d.x > o.right - 50 ? d.x - o.right + 50 : 0, x = list.scrollLeft; list.scrollLeft += Math.max(-1, Math.min(1, by / 50)) * .7 * Math.min(40, now - (then || now)); if (list.scrollLeft !== x) place(); then = now; return void (d.frame = requestAnimationFrame(edge)); }
    const over = list.closest('dialog'), top = over ? over.querySelector('header').getBoundingClientRect().bottom : $('top').getBoundingClientRect().bottom, foot = over || $('bar').hidden ? innerHeight : $('bar').getBoundingClientRect().top, near = 90, push = d.y < top + near ? -(top + near - d.y) : d.y > foot - near ? d.y - foot + near : 0, room = over ?? document.scrollingElement, y = room.scrollTop;
    if (push) { room.scrollBy({ top: Math.max(-1, Math.min(1, push / near)) * 1.1 * Math.min(40, now - (then || now)), behavior: 'instant' }); if (room.scrollTop !== y) place(); }
    then = now; d.frame = requestAnimationFrame(edge);
  };
  const end = (keep) => {
    const was = d; d = null; if (!was) return; clearTimeout(was.hold); const again = sorting?.again; sorting = null;
    if (!was.up) return void (again && setTimeout(draw)); // after the press has done what it does
    cancelAnimationFrame(was.frame); then = 0; setTimeout(() => { dragged = false; });
    if (!keep) glideAlong(list, () => list.append(...was.was));
    was.li.classList.remove('gap'); document.body.classList.remove('sorting');
    const pic = was.li.querySelector('.ph'), a = was.copy.getBoundingClientRect(), b = pic.getBoundingClientRect(); was.copy.remove();
    if (!still && list.isConnected) pic.animate([{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width})`, transformOrigin: '0 0', zIndex: 2 }, { transform: 'none', transformOrigin: '0 0', zIndex: 2 }], { duration: 180, easing: 'ease-out' });
    const saved = was.was.some((x, i) => x !== list.children[i]) && saveOrder(list);
    if (again) Promise.resolve(saved).then(() => ['narrow', 'review'].includes(where().page) && draw());
  };
  list.addEventListener('pointerdown', (e) => {
    if (d || sorting) return; dragged = false; const li = e.target.closest('.ph')?.closest('li'); if (!li || e.button || !e.isPrimary || list.children.length < 2) return;
    d = { li, id: e.pointerId, x: e.clientX, y: e.clientY, fromX: e.clientX, fromY: e.clientY, touch: e.pointerType === 'touch' }; if (d.touch) d.hold = setTimeout(lift, 300);
    sorting = { stop: () => end(false), again: false }; addEventListener('pointerup', (u) => { if (u.pointerId === d?.id) end(false); }, { once: true }); // let go beside the photo
  });
  list.addEventListener('pointermove', (e) => {
    if (!d || e.pointerId !== d.id) return; if (!d.up && !d.touch && !e.buttons) return end(false); // let go outside the photo before it was a drag
    d.x = e.clientX; d.y = e.clientY;
    if (!d.up) { if (Math.hypot(d.x - d.fromX, d.y - d.fromY) <= 6) return; if (d.touch) return end(false); d.x = d.fromX; d.y = d.fromY; lift(); d.x = e.clientX; d.y = e.clientY; }
    follow_(); place();
  });
  // Only Esc, or the browser taking a finger over to scroll, puts it back.
  for (const [k, keep] of [['pointerup', true], ['lostpointercapture', true], ['pointercancel', false]]) list.addEventListener(k, (e) => { if (e.pointerId === d?.id) end(keep); });
  list.addEventListener('touchmove', (e) => { if (d?.up) e.preventDefault(); }, { passive: false });
  list.addEventListener('contextmenu', (e) => { if (d?.touch) e.preventDefault(); });
  list.addEventListener('dragstart', (e) => e.preventDefault());
  list.addEventListener('click', (e) => { if (dragged) { dragged = false; e.stopPropagation(); e.preventDefault(); } }, true);
}
addEventListener('keydown', (e) => { if (e.key === 'Escape' && sorting) { e.preventDefault(); sorting.stop(); } });

// ---- ready to post ----
/** The last page: every finalized album as the post it will be, with its text and its folder. Clearing up comes at the very end. */
function postsPage() {
  const said = S.review.result?.order ?? [], at = (p) => (said.includes(p.id) ? said.indexOf(p.id) : said.length), list = posts_().sort((a, b) => at(a) - at(b)), rest = albumsNow().filter((p) => !p.album.final), broke = copy?.trip === S.trip.id && ['stopped', 'interrupted'].includes(copy.state);
  const some = list.some((p) => p.album.copy && p.album.copy.state !== 'none');
  show(asks_('Ready to post', !list.length ? 'Finalize an album and it shows up here, with its text and its folder.' : [`${count(list.length, 'post')}${list.length > 1 && said.length > 1 ? ', in the order Claude would put them up' : ''}. Copy the text and change what you like. ${some ? 'The photos are in ' : 'The photos go to folders, ready for Lightroom.'}`, some && folderWords(S.home), some && '.']), broke && h('div', { className: 'pad' }, ending(copy)),
    list.length > 0 && h('div', { className: 'posts' }, list.map(postRow)),
    rest.length > 0 && h('div', { className: 'pad' }, h('h2', { className: 'later' }, 'Not ready yet'), h('ul', { className: 'plainlist' }, rest.map((p) => h('li', {}, h('a', { href: stepLink(p, standing(p).at) }, p.title), h('span', { className: 'quiet' }, !p.album.shots.length ? ', no photos yet' : !p.album.narrowed ? ', to narrow down first' : !p.album.film ? ', no film yet' : ', to finalize'))))),
    some && intoLightroom(list), keepSafe(), tidyUp());
  if (!list.length) return;
  const togo = list.filter((p) => sending(p).kind === 'you').length, ask = list.filter((p) => needsShape(p) && sending(p).kind === 'you').length, open = S.canOpen && some && h('button', { onclick: () => openFolder() }, 'Open the folder');
  const next = some && h('button', { className: togo || copying() ? '' : 'main', onclick: () => document.querySelector('.intolr')?.scrollIntoView({ block: 'start', behavior: still() ? 'instant' : 'smooth' }) }, 'Into Lightroom');
  const covers = h('div', { className: 'tray', 'data-keep': 'posts' }, list.map((p) => { const b = h('button', { className: 'ph', 'aria-label': `Go to ${p.title}`, title: p.title, onclick: () => $(`pick-${p.id}`)?.closest('section').scrollIntoView({ block: 'start', behavior: still() ? 'instant' : 'smooth' }) }, picOf(p, p.album.shots[0], 360)); return shaped(b, p, p.album.shots[0]); }));
  trayOf(copying() ? 'Copying to folders' : ask ? `${count(ask, 'album')} to make portrait or landscape first` : togo ? `${togo} to copy to ${togo > 1 ? 'folders' : 'a folder'}` : list.length > 1 ? `All ${list.length} are in their folders` : "It's in its folder", covers, open, next,
    (togo > 0 || copying()) && h('button', { className: 'main', disabled: ask > 0 || copying(), onclick: () => start('export', {}) }, togo > 1 ? `Copy ${togo} albums to folders` : 'Copy to a folder'));
}
/** A folder the way Finder shows it, without the way to your home folder. */
const folderWords = (dir) => h('span', { className: 'dir', title: dir }, dir.replace(/^\/(Users|home)\/[^/]+\//, '').replace(/^\//, '').split('/').join(' › '));
const openFolder = (p) => post('open', { album: p?.id });
/** Getting the albums into Lightroom, for someone with nobody to ask. Lightroom makes no folders or albums from ours, so those are made by hand, and this hands over every name and location to paste. The steps are the ones tried in Lightroom itself. */
function intoLightroom(list) {
  const copyButton = (text, label, say) => h('button', { className: 'small', 'aria-label': say, onclick: () => copyWords(text, 'Copied. Paste it into Lightroom.') }, label), menu = (...way) => h('strong', {}, way.join(' › '));
  return h('section', { className: 'intolr', 'aria-labelledby': 'lrhead' }, h('div', { className: 'inner' },
    h('div', {}, h('h2', { id: 'lrhead' }, 'Into Lightroom'), h('p', {}, `Do this on your Mac, in Lightroom (not Lightroom Classic). Your albums then sync to your iPad, and raw photos bring their ${S.looks.length ? 'film, brightness and ' : ''}crop.`), S.canOpen && h('button', { onclick: () => post('open', { lightroom: true }) }, 'Open Lightroom')),
    h('div', {}, h('h3', {}, 'Once for this trip'),
      h('ol', {}, h('li', {}, 'Choose ', menu('Edit', 'Albums', 'Create Folder'), ' and call it ', h('strong', {}, 'Throughline'), '. Have it from another trip? Skip this. ', copyButton('Throughline', 'Copy name', 'Copy the name Throughline')),
        h('li', {}, 'Click that folder and make another inside it, called ', h('strong', {}, S.trip.name), '. ', copyButton(S.trip.name, 'Copy name', `Copy the name ${S.trip.name}`)))),
    h('div', {}, h('h3', {}, 'Then for each album'),
      h('ol', {}, h('li', {}, 'Click the ', h('strong', {}, S.trip.name), ' folder, choose ', menu('Edit', 'Albums', 'Create Album'), ' and paste the name.'),
        h('li', {}, 'Click the new album and choose ', menu('File', 'Add Photos'), '.'),
        h('li', {}, 'Press ', h('kbd', {}, 'Cmd'), ' ', h('kbd', {}, 'Shift'), ' ', h('kbd', {}, 'G'), ', paste the location and press Return.'),
        h('li', {}, 'Press ', h('strong', {}, 'Review for Import'), ', then ', h('strong', {}, 'Add Photos'), ' at the top right.')), h('p', { className: 'small quiet' }, 'Adding an album again? Delete its old photos in Lightroom first, or they get skipped.')),
    h('ul', { className: 'handover' }, list.map((p) => { const x = sending(p), ok = x.kind === 'done' && p.album.copy; return h('li', {}, h('div', {}, h('strong', {}, p.title), h('span', { className: `small ${ok ? 'quiet' : x.kind}` }, ok ? count(p.album.shots.length, 'photo') : x.say)), ok && h('div', { className: 'row' }, copyButton(p.title, 'Copy name', `Copy the name of ${p.title}`), copyButton(p.album.copy.dir, 'Copy location', `Copy the location of ${p.title}`))); }))));
}
/** Where this album's other films are: the ones it was compared in, or every film when it has no others. */
const otherFilms = (p) => `#${p.album.whole.looks.length + p.album.aside.length > 1 ? 'whole' : 'films'}/${S.trip.id}/${p.id}/${where().page === 'review' ? 'review' : 'upload'}`;
/** One post: its photos to swipe through, as people will see them, then the text, and where the files are. */
function postRow(p) {
  const a = p.album, ask = needsShape(p), x = sending(p), look = S.looks.find((l) => lookName(l) === a.film), n = a.shots.length, short = a.shots.filter((s) => !inFilm(p, s, 900)).length, soon = look && coming(p), id = `pick-${p.id}`, there = a.copy && a.copy.state !== 'none';
  return h('section', { className: 'topost', 'aria-labelledby': id, style: `--ground: ${groundOfTheme(p)}; --post: ${RATIO[a.shape] ?? .8}` }, h('div', { className: 'inner' },
    post45(p, a.shots, { key: 'post', draw: (s) => picOf(p, s, 1620, info(s).name), open: (i) => view(a.shots, i, null, p.id) }),
    h('div', { className: 'with' }, h('h2', { id }, p.title),
      h('div', { className: 'small facts' }, h('p', {}, `${count(n, 'photo')}${a.shape && `, ${a.shape}`}${n > S.picker.max ? `. Instagram takes ${S.picker.max} at most.` : ''}`, h('a', { href: `#narrow/${S.trip.id}/${p.id}/upload`, 'aria-label': `Change the photos of ${p.title}` }, 'Change photos')),
        h('p', { className: 'infilm' }, a.film, h('a', { href: otherFilms(p), 'aria-label': `Change the film of ${p.title}` }, 'Change film')),
        short > 0 && h('p', { className: 'nofilm' }, h('span', { className: soon ? 'work' : 'quiet' }, soon ? `${short === n ? 'All' : short} on the way in this film.` : `${short === n ? 'Shown' : `${count(short, 'photo')} shown`} without the film, which isn't made yet.`), look && !soon && h('a', { href: `#whole/${S.trip.id}/${p.id}/upload`, 'aria-label': `Make the film pictures of ${p.title}` }, short === 1 ? 'Make it' : 'Make them'))),
      ask && h('div', { className: 'row' }, h('span', { className: 'you small' }, 'Portrait or landscape?'), ['portrait', 'landscape'].map((s) => h('button', { 'data-shape': s, onclick: () => sayShape(p, s) }, s === 'portrait' ? 'Portrait' : 'Landscape'))),
      caption(p),
      h('div', { className: 'where-it-is' }, h('p', { className: 'small' }, h('strong', { className: x.kind === 'done' ? '' : x.kind }, x.say), there && h('span', { className: 'quiet' }, folderWords(a.copy.dir))), there && S.canOpen && h('button', { 'aria-label': `Open the folder of ${p.title}`, onclick: () => openFolder(p) }, 'Open folder')),
      h('button', { className: 'plain small', 'aria-label': `Remove ${p.title}`, onclick: () => unpick(p) }, 'Remove this album'))));
}

// ---- the last look ----
/** Claude is at it, or about to be: you asked, and it waits for its turn. */
const eyesOn = () => !!S.review.trying || running() && job.step === 'review' && job.trip === S.trip.id || !!waitsHere('review') && !waitsHere('review').problem;
/** Whether Claude is looking at one album again, or will: not when it goes over all of them. */
const lookingAt = (id) => (running() && job.step === 'review' && job.trip === S.trip.id && job.album === id || S.review.trying?.only === id ? 'now' : asked().some((q) => q.step === 'review' && q.trip === S.trip.id && q.album === id && !q.problem) ? 'next' : '');
const placeOf = (s) => S.places.find((o) => o.shots.includes(s))?.name ?? '';
/** The albums Claude went over, in the order it would post them, each with what it said. Those you asked it to look at again come last. */
function lookedOver() {
  const r = S.review.result, by = new Map(albumsNow().map((p) => [p.id, p])), order = r.order.map((id) => by.get(id)).filter(Boolean), said = new Map(r.albums.map((x) => [x.album, x]));
  const list = [...order, ...r.albums.map((x) => by.get(x.album)).filter((p) => p && !order.includes(p))].filter((p) => said.has(p.id)).sort((a, b) => r.late.indexOf(a.id) - r.late.indexOf(b.id)).map((p) => ({ p, ...said.get(p.id), look: lookingAt(p.id) }));
  return { by, order, list };
}
/** How many ideas an album has left, in words. */
function lookWords(y) {
  if (y.look) return y.look === 'now' ? 'Claude is looking' : 'Claude is next';
  const n = toSort(y).length, fresh = y.no || y.ideas.length > n ? 0 : y.fresh;
  if (n) return fresh === n ? count(n, 'new idea') : `${count(n, 'idea')}${fresh ? `, ${fresh} new` : ''}`;
  return y.fresh === 0 && !y.no && !y.ideas.length ? 'Nothing new' : y.ideas.length || y.no ? '✓ All sorted' : 'Good as it is';
}
/** What Claude says about your albums before you go: how they sit together as covers on a profile, and then album by album, one idea at a time. It only suggests, and an album changes only when you do something here. */
function reviewPage() {
  const { result: r, final, open, changed, done } = S.review, all = albumsNow(), at = eyesOn(), short = all.length - final;
  const broke = job?.trip === S.trip.id && job.step === 'review' && !job.album && failed(), better = r?.albums.some((x) => x.again === 'better'), note = cost(S.costs.review);
  if (!r) {
    const covers = all.filter((p) => p.album.final).flatMap((p) => p.album.shots.slice(0, 3));
    if (final && !short) foot("Posting doesn't wait for this.", h('a', { className: 'btn', href: link('upload') }, 'See your posts'));
    return show(hero('One last look', covers, at && running(), h('p', {}, 'Before you head to Lightroom, Claude goes over your albums with fresh eyes: each one next to the photos you left out, then all of them together as your feed. It suggests, you decide.'),
      !final ? h('p', { className: 'quiet' }, 'Finalize an album first. Once they all are, this starts by itself.') : [short > 0 && !at && h('p', { className: 'quiet' }, `${count(short, 'album')} still to finalize. It's best once they're all in, and then it starts by itself.`), runner('review', 'Look now', { look: short ? '' : 'main', note })]));
  }
  const { by, order, list } = lookedOver(), x = list.find((y) => y.p.id === where().id), left = list.reduce((n, y) => n + (y.look ? 0 : toSort(y).length), 0), looking = list.filter((y) => y.look);
  const deck = h('section', { className: 'deck', style: '--ground: var(--table)', 'aria-label': 'One last look' },
    x ? albumDeck(x, list) : h('div', { className: 'table' }, h('div', { className: 'feedroom' }, order.length > 1 && profile(order), h('div', { className: 'feedtell' }, h('h1', {}, open ? "Here's how it lands" : "That's a feed"), h('p', { className: 'lead' }, r.say),
      order.length > 1 && h('p', { className: 'small quiet' }, 'The covers, in the order Claude would post them. Number 1 goes up first.'),
      r.notes.length > 0 && h('ul', { className: 'notes' }, r.notes.map((n) => h('li', {}, h('p', {}, n.why), h('p', { className: 'small links' }, n.albums.map((id) => by.get(id)).filter(Boolean).map((p) => h('a', { href: n.what === 'film' ? otherFilms(p) : `#narrow/${S.trip.id}/${p.id}/review`, 'aria-label': `Change the ${n.what === 'film' ? 'film' : 'photos'} of ${p.title}` }, `${p.title}: ${n.what === 'film' ? 'change film' : 'change photos'}`)))))),
      left > 0 && ((y) => h('div', { className: 'row' }, h('a', { className: 'btn main', href: deckLink(y.p.id) }, `Start with ${y.p.title}`)))(list.find((y) => !y.look && toSort(y).length)),
      (at || broke || changed || better) && h('div', { className: 'again' }, (changed || better) && !at && h('p', { className: 'small quiet' }, changed ? "Your albums or marks have changed since. That's fine, but Claude can look again: at all of them here, or at one on its own page." : 'Claude can now look for better versions of your photos too: in all of them here, or in one on its own page.'), runner('review', 'Look again', { look: '', note }))))));
  show(deck);
  foot(left ? `${count(left, 'idea')} left. Take them or leave them.` : looking.length ? `Claude is still looking at ${looking.length === 1 ? looking[0].p.title : count(looking.length, 'album')}.` : 'All sorted', done ? h('a', { className: `btn ${open ? '' : 'main'}`, href: link('upload') }, 'See your posts') : h('button', { className: open ? '' : 'main', onclick: async () => { const s = await post('review', { done: true }); if (s) { S = s; location.hash = link('upload'); } } }, 'See your posts'));
}
const deckLink = (id) => `${link('review')}${id ? `/${id}` : ''}`;
const toSort = (x) => x.ideas.filter((i) => i.state === 'open');
const picOf = (p, s, size = 900, alt = '') => h('img', { src: inFilm(p, s, size) || src(s, size), alt, draggable: false });
/** Your covers the way Instagram shows them: three wide, 3:4, the newest first. What you posted before shows as empty ones. */
function profile(order) {
  const cells = order.map((p, i) => { const s = p.album.shots[0], x = sits(p, s), b = h('a', { href: deckLink(p.id), 'aria-label': `${i + 1}: ${p.title}` }, picOf(p, s), h('span', { className: 'badge' }, i + 1));
    b.style.setProperty('--at', p.album.shape === 'portrait' ? (x.side ? `${x.at * 100}% 50%` : `50% ${x.at * 100}%`) : '50% 50%'); return b; }).reverse();
  return h('div', { className: 'grid3', role: 'group', 'aria-label': 'Your covers on your profile' }, cells, Array.from({ length: (3 - (cells.length % 3)) % 3 }, () => h('span', { 'aria-hidden': 'true' })));
}
const IDEAS = { add: ['Room for one more?', 'Add it'], swap: ['Trade these two?', 'Swap them'], cut: ['One too many?', 'Cut it'], cover: ['Open with this one?', 'Make it the cover'], frame: ['Is this one better?', 'Use this one'] };
/** A swap whose photo has already left the album is one to add. */
const kindOf = (p, i) => (i.what === 'swap' && !p.album.shots.includes(i.out) ? 'add' : i.what);
/** What you want different about an idea, by its key: out is the photo to make room, shot the one to bring in. You see it on the print before anything changes. */
const yours = new Map(), yourKey = (i) => `${S.trip.id} ${i.key}`, want = (i, x) => yours.set(yourKey(i), { ...yours.get(yourKey(i)), ...x });
function asPicked(p, i) {
  const { out, shot, cut } = yours.get(yourKey(i)) ?? {}, { shots } = p.album;
  if (cut && i.beside?.includes(cut)) return { ...i, shot: cut, beside: [i.shot, ...i.beside.filter((s) => s !== cut)], mine: true, why: 'You would rather cut this one.' };
  if (shot && shot !== i.shot && !shots.includes(shot)) i = { ...i, shot, mine: true, have: false, why: "You picked this one in place of Claude's." };
  return out && shots.includes(out) ? { ...i, what: 'swap', out, was: i.what } : i;
}
let begunDeck = new Set();            // the albums whose ideas you had dealt
let lastPrint = '';                       // the print on top. It only drops in when it is another one
const printKey = (i) => `${i.key} ${i.shot} ${i.out ?? ''}`;
let undoing = null;                       // how to take back what you did last here, and the album it was in
const canUndo = () => undoing && undoing.trip === S.trip.id && (undoing.rev === undefined || undoing.rev === S.rev);
async function undoIt() { const u = undoing; if (!canUndo()) return; undoing = null; if (await u.go()) { if (location.hash !== deckLink(u.album)) location.hash = deckLink(u.album); } else undoing = u; draw(); }
const undoButton = () => canUndo() && h('button', { onclick: (e) => { e.currentTarget.disabled = true; undoIt(); } }, 'Undo');
/** Does something to an album from this page, and remembers how to take it back. An album change can be taken back until the next one. */
async function dealt(p, go, back, album = true) {
  const was = undoing, mine = undoing = { trip: S.trip.id, album: p.id, go: back }, s = await go(); if (!s) { undoing = was; return; }
  if (album) mine.rev = S.rev; return s;
}
const sayNo = async (key, back) => { const s = await post('review', { off: key, back }); if (s) { S = s; draw(); } return s; };

/** One album: first who it is and what Claude makes of it, then its ideas as a pile of prints, and then how it came out. */
function albumDeck(x, list) {
  const { p } = x, a = p.album, ideas = toSort(x).map((y) => asPicked(p, y)), i = ideas[0], few = a.shots.slice(0, 7), mid = (few.length - 1) / 2, dealtKey = `${S.trip.id}-${p.id}`;
  const fan = () => h('div', { className: 'fan', 'aria-hidden': 'true', style: `--few: ${few.length}; --r: ${Math.max(...few.map((s) => sits(p, s).r))}` }, few.map((s, n) => { const e = picOf(p, s); shaped(e, p, s); e.style.setProperty('--tilt', `${(n - mid) * 5}deg`); e.style.setProperty('--drop', `${(n - mid) ** 2 * 3}px`); e.style.setProperty('--wait', `${n * 45}ms`); return e; }));
  if (x.look) begunDeck.delete(dealtKey); // what comes of it is dealt from the start
  if (i && !x.look && !begunDeck.has(dealtKey)) return h('div', { className: 'table' }, h('div', { className: 'intro' }, fan(), h('h1', {}, p.title), h('p', { className: 'lead' }, x.say),
    h('button', { className: 'main big', onclick: () => { begunDeck.add(dealtKey); draw(); document.querySelector('.deck .acts .main')?.focus({ preventScroll: true }); } }, ideas.length > 1 ? `Deal me ${ideas.length} ideas` : 'Show me the idea'), h('p', { className: 'small quiet' }, 'Drag a print right for yes, left for no. Or use the buttons.')));
  const tools = h('p', { className: 'small links' }, h('a', { href: `#narrow/${S.trip.id}/${p.id}/review`, 'aria-label': `Change the photos of ${p.title}`, onclick: () => { lastAlbum = p.id; openMore = openRest = openTall = openCut = false; } }, 'Change photos'), h('a', { href: otherFilms(p), 'aria-label': `Change the film of ${p.title}` }, 'Change film'));
  // Only when it has something to go on: you changed the album, or it can now look for more than it did.
  const broke = job?.trip === S.trip.id && job.step === 'review' && job.album === p.id && failed(), atIt = running() && job.step === 'review' && job.trip === S.trip.id && (!job.album || job.album === p.id) || S.review.trying && (!S.review.trying.only || S.review.trying.only === p.id) || asked().some((q) => q.step === 'review' && q.trip === S.trip.id && (!q.album || q.album === p.id));
  const again = a.final && (x.again || broke || atIt) && h('div', { className: 'relook' }, !atIt && h('p', {}, x.again === 'better' ? 'Claude can now look for better versions of your photos too.' : x.again ? "You've changed this album since Claude looked." : ''), runner('review', 'Look again', { look: '', note: `Only at this album. ${cost(3)}`, album: p.id }));
  if (!i || x.look) {
    lastPrint = ''; const yes = x.ideas.filter((y) => y.state === 'taken').length, todo = list.find((y) => y !== x && !y.look && toSort(y).length), next = x.look ? todo : list[list.indexOf(x) + 1] ?? todo, none = !x.ideas.length && !x.no, nothing = x.fresh === 0 && none;
    return [h('div', { className: 'table' }, h('div', { className: 'intro' }, fan(), h('h1', {}, x.look ? (x.look === 'now' ? 'Claude is looking again' : 'Claude looks at this next') : nothing ? 'Nothing new this time' : none ? 'Nothing to change here' : yes ? `${count(yes, 'change')} later, it's looking good` : 'Kept just as you had it'), x.look ? h('p', { className: 'lead' }, next ? 'Go on with the others. This one waits for you at the end.' : 'What it finds will be here.') : none ? h('p', { className: 'lead' }, x.say) : null, h('p', { className: 'quiet' }, p.title),
      h('div', { className: 'row' }, undoButton(), next ? h('a', { className: 'btn main', href: deckLink(next.p.id) }, `Next: ${next.p.title}`) : h('a', { className: 'btn main', href: deckLink(0) }, 'See the feed again')))), h('div', { className: 'below' }, prints(p, null), again, tools)];
  }
  const top = printCard(p, i, true), what = kindOf(p, i), press = IDEAS[what][1], name = `${info(i.shot).name}, ${p.title}`;
  return [h('h1', { className: 'deckname' }, p.title), h('div', { className: 'table' }, ideas.slice(1, 3).map((y, n) => { const c = printCard(p, y); c.style.setProperty('--turn', `${[4, -5][n]}deg`); c.style.setProperty('--sum', top.style.getPropertyValue('--sum')); return c; }).reverse(), top),
    h('div', { className: 'below' }, h('div', { className: 'row acts' }, h('button', { 'aria-label': `No thanks: ${name}`, onclick: () => toss(top, p, i, false) }, 'No thanks'), h('button', { className: 'main', 'aria-label': `${press}: ${name}`, onclick: () => toss(top, p, i, true) }, press),
      ['add', 'swap'].includes(what) && h('button', { onclick: () => pickSwap(p, i), 'aria-label': `Pick a photo to swap for ${name}` }, what === 'swap' ? 'Swap another' : 'Swap'), ['add', 'swap'].includes(what) && h('button', { 'aria-label': `Find more like ${name}`, onclick: () => moreLike(p, i) }, 'More like this'), i.was === 'add' && h('button', { 'aria-label': `Just add it: ${name}`, onclick: () => { want(i, { out: 0 }); toss(top, p, { ...i, what: 'add' }, true); } }, 'Just add it'), undoButton()), prints(p, i), again, tools)];
}
/** An idea as a print on the pile. Drag it right to take it, and left to leave it. */
function printCard(p, i, top) {
  const what = kindOf(p, i), a = p.album, frame = what === 'frame', other = top && (what === 'swap' ? i.out : what === 'cover' ? a.shots[0] : frame ? i.shot : 0), plain = a.film && !(frame ? i.photo : inFilm(p, i.shot, 900)), wider = frame && albumsNow().filter((y) => y.album.shots.includes(i.shot)).length > 1, place = ['add', 'swap'].includes(what) && placeOf(i.shot);
  const one = (s, cls, say) => h('figure', {}, shaped(h('div', { className: `ph ${cls}` }, picOf(p, s, 1620, top ? `${say || IDEAS[what][0]} ${info(s).name}` : '')), p, s), say && h('figcaption', { className: 'small' }, say));
  const stays = top && what === 'cut' ? i.beside ?? [] : [], rs = other ? [sits(p, other).r, sits(p, i.shot).r] : [i.shot, ...stays].map((s) => sits(p, s).r), many = rs.length > 1, claudes = S.review.result.albums.find((x) => x.album === p.id)?.ideas.find((x) => x.key === i.key)?.shot;
  const stay = (s) => { const f = one(s, '', 'Stays'); f.append(h('button', { className: 'small', 'aria-label': `Cut ${info(s).name} instead`, onclick: () => { want(i, { cut: s === claudes ? 0 : s }); draw(); document.querySelector('.deck .acts .main')?.focus({ preventScroll: true }); } }, 'Cut this one instead')); return f; };
  // What is there now and what would take its place, side by side, so there is nothing to press to compare them.
  const pics = other ? [one(other, '', what === 'cover' ? 'The cover now' : frame ? 'The one you have' : 'Goes out'), one(i.shot, 'coming', what === 'cover' ? 'The new cover' : frame ? 'Taken just before or after' : 'Comes in')] : [one(i.shot, 'coming', stays.length ? 'Goes out' : ''), ...stays.map(stay)], sum = rs.reduce((n, r) => n + r, 0);
  if (frame && other) pics[1].querySelector('img').src = frameIn(p, i, 1620);
  const c = h('article', { className: `print ${top ? 'top' : ''} ${many ? 'pair' : ''} ${rs.length > 2 ? 'versus' : ''} ${sum > 2 ? 'flat' : ''} ${top && lastPrint !== printKey(i) ? 'arrive' : ''}`, 'data-idea': i.key, inert: !top, style: `--sum: ${sum}; --cols: ${many ? rs.map((r) => `${r}fr`).join(' ') : '1fr'}` }, top && [h('span', { className: 'stamp yes', 'aria-hidden': 'true' }, 'Yes!'), h('span', { className: 'stamp no', 'aria-hidden': 'true' }, 'Nope')], h('div', { className: 'pics' }, pics),
    h('div', { className: 'cap' }, h('h2', {}, IDEAS[what][0]), h('p', {}, i.why), i.have && h('p', { className: 'have' }, 'You already have one much like it in here.'), (place || plain || wider) && h('p', { className: 'from' }, [place, wider && 'It changes in every album that has this photo', plain && `shown without ${a.film} for now`].filter(Boolean).join(', '))));
  if (!top) return c;
  lastPrint = printKey(i);
  let from = null, by = 0;
  const move = (v) => { by = v; c.style.setProperty('--x', `${v}px`); c.style.setProperty('--turn', `${v / 26}deg`); c.querySelector('.yes').style.opacity = Math.max(0, v / 110); c.querySelector('.no').style.opacity = Math.max(0, -v / 110); };
  const end = (keep) => { if (from === null) return; from = null; c.classList.remove('held'); const again = sorting?.again; sorting = null; if (keep && Math.abs(by) > 120) return toss(c, p, i, by > 0); move(0); if (again) draw(); };
  c.addEventListener('pointerdown', (e) => { if (tossing || sorting || e.button || !e.isPrimary || e.target.closest('button')) return; from = e.clientX; c.setPointerCapture(e.pointerId); c.classList.add('held'); c.classList.remove('arrive'); sorting = { stop: () => end(false), again: false }; });
  c.addEventListener('pointermove', (e) => { if (from !== null && e.isPrimary) move(e.clientX - from); });
  c.addEventListener('pointerup', () => end(true)); for (const k of ['pointercancel', 'lostpointercapture']) c.addEventListener(k, () => end(false));
  return c;
}
/** A near-identical photo in the album's film, or without it as long as that isn't made. */
const frameIn = (p, i, size) => { const look = S.looks.find((l) => lookName(l) === p.album.film); return look && i.photo ? filmSrc(i.photo, look.id, size) : frameSrc(i.frame, size); };
const useFrame = async (shot, photo, back) => { const s = await post('frame', { shot, photo, back }); if (s) { S = s; draw(); } return s; };
let tossing = false; // a print is on its way off the pile
/** Takes the idea on top, or leaves it. A photo that comes in flies to its place in the strip. */
async function toss(c, p, i, yes) {
  if (tossing) return; tossing = true; const a = p.album, what = kindOf(p, i), stays = yes && what !== 'cut', at = c.querySelector('.ph.coming').getBoundingClientRect(), keys = document.activeElement === document.body || !!document.activeElement?.closest('.deck'), still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!stays && !still) { c.classList.remove('arrive'); c.classList.add('gone'); c.style.setProperty('--x', `${yes ? 700 : -700}px`); c.style.setProperty('--turn', `${yes ? 25 : -25}deg`); await new Promise((r) => setTimeout(r, 260)); }
  const was = info(i.shot).lead, s = yes && what === 'frame' ? await dealt(p, () => useFrame(i.shot, i.frame), () => useFrame(i.shot, was, true), false) : yes ? await dealt(p, () => change(what === 'add' ? { do: 'add', album: a.id, shot: i.shot } : what === 'swap' ? { do: 'swap', album: a.id, shot: i.shot, out: i.out } : what === 'cut' ? { do: 'cut', album: a.id, shot: i.shot } : { do: 'order', album: a.id, shots: [i.shot, ...a.shots.filter((x) => x !== i.shot)] }, i.mine && { for: i.key }), () => change({ do: 'undo' }))
    : await dealt(p, () => sayNo(i.key, false), () => sayNo(i.key, true), false);
  tossing = false; if (!s) { lastPrint = ''; return where().page === 'review' && draw(); }
  if (where().page !== 'review') return; if (stays) flyIn(at, p, i.shot); if (keys) document.querySelector('.deck .main')?.focus({ preventScroll: true });
}
/** The photo you took goes from the pile to its place in the strip. */
function flyIn(from, p, s) {
  const to = document.querySelector(`.prints [data-shot="${s}"] .ph`); if (!to || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const r = to.getBoundingClientRect(), f = shaped(picOf(p, s), p, s); f.className = 'flying'; Object.assign(f.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` }); document.body.append(f); to.style.visibility = 'hidden';
  const x = from.left + from.width / 2 - r.left - r.width / 2, y = from.top + from.height / 2 - r.top - r.height / 2, k = from.width / r.width;
  f.animate([{ transform: `translate(${x}px, ${y}px) scale(${k})` }, { transform: `translate(${x * .35}px, ${y * .5 - 60}px) scale(${1 + (k - 1) * .45}) rotate(5deg)`, offset: .5 }, { transform: 'none' }], { duration: 620, easing: 'cubic-bezier(.4, 0, .2, 1)' }).finished.finally(() => { f.remove(); to.style.visibility = ''; });
}
const takeOut = (p, s) => dealt(p, () => change({ do: 'cut', album: p.album.id, shot: s }), () => change({ do: 'undo' }));
/** Takes a photo out of the album, the same as cutting it on Narrow down. Undo puts it back in its place. */
async function outOfStrip(e, p, s, n) {
  const box = e.currentTarget.closest('ol'), root = box.closest('dialog') ?? main, keys = e.detail === 0; for (const b of box.querySelectorAll('.off')) b.disabled = true;
  if (!await takeOut(p, s)) return where().page === 'review' && draw();
  if (keys) { const all = root.querySelectorAll('ol .off'); (all[Math.min(n, all.length - 1)] ?? root.querySelector('.main'))?.focus({ preventScroll: true }); }
}
/** The album as small prints, in order. The cross on each takes it out, except for the last one. Drag one to another place, or move the one that has the focus with the arrow keys. What an idea is about has a ring, and one to add has a place kept for it. The number under it is what is in the album now, without that place. */
function prints(p, i) {
  const a = p.album, what = i && kindOf(p, i), hot = what === 'swap' ? i.out : ['cut', 'cover', 'frame'].includes(what) ? i.shot : 0, sorts = a.shots.length > 1;
  const list = h('ol', { className: `prints ${sorts ? 'order' : ''}`, 'aria-label': `${p.title}, in order` }, a.shots.map((s, n) => { const b = shaped(photo(s, a.shots, { size: 360, album: p.id }), p, s), film = inFilm(p, s, 360); if (film) b.querySelector('img').src = film; b.setAttribute('aria-label', `${n + 1}: ${info(s).name}${n ? '' : ', the cover'}${sorts ? '. The arrow keys move it' : ''}`); return h('li', { 'data-shot': s, className: s === hot ? 'hot' : '' }, b, sorts && h('button', { className: 'off', 'aria-label': `Take ${info(s).name} out of ${p.title}`, title: 'Take it out', onclick: (e) => outOfStrip(e, p, s, n) }, '×')); }),
    what === 'add' && h('li', { className: 'slot', style: `--r: ${sits(p, i.shot).r}`, 'aria-hidden': 'true' })); // in the list, so it goes on in the last row
  if (sorts) { sortable(list); byArrows(list); }
  const box = h('div', { className: 'printrow' }, list, h('div', { className: 'printhint' }, h('strong', { className: 'many' }, count(a.shots.length, 'photo')), sorts && h('p', { className: 'small quiet' }, `${dragging} to change the order. The first one is the cover.`), h('button', { id: 'seebig', onclick: () => openSpread(p, hot && { shot: hot, what }) }, 'See it big')));
  box.style.setProperty('--sum', sumOf(p, a.shots) + (what === 'add' ? sits(p, i.shot).r : 0)); box.style.setProperty('--many', a.shots.length + (what === 'add')); return box;
}
/** The whole album over the window, big enough to compare its photos, in its film and your crops. What you do here is done to the album, so the page below follows. */
let spreadOf = 0, spreadHot = null;
/** What the idea says about the photo it is about. That one keeps its ring here, for as long as it is in the album, and the view opens at it. */
const ABOUT = { swap: 'goes out?', cut: 'goes out?', cover: 'the new cover?', frame: 'has another version' };
function openSpread(p, hot) { spreadOf = p.id; spreadHot = hot || null; paintSpread(); const box = $('spread'); box.showModal(); box.scrollTop = 0; $('spreaddone').focus({ preventScroll: true }); if (hotInSight() < 1) toHot(); }
const toHot = () => $('spread').querySelector('.hot')?.scrollIntoView({ block: 'center' });
/** How much of that photo is in sight, from 0 to 1. */
function hotInSight() { const li = $('spread').querySelector('.hot'); if (!li) return 1; const r = li.getBoundingClientRect(), top = $('spread').querySelector('header').getBoundingClientRect().bottom; return Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, top)) / r.height; }
function paintSpread() {
  const box = $('spread'), room = box.firstElementChild, p = album_(), a = p?.album; if (where().page !== 'review' || p?.id !== spreadOf || !a?.shots.length) return box.close();
  const sorts = a.shots.length > 1, old = new Map([...room.querySelectorAll('ol img')].map((x) => [x.getAttribute('src'), x])), y = box.scrollTop, on = room.contains(document.activeElement) && document.activeElement, at = on && { id: on.id, shot: on.closest('li')?.dataset.shot };
  const size = h('input', { type: 'range', id: 'spreadsize', min: 140, max: 1000, step: 20, value: remember('spread') ?? (innerWidth < 700 ? 200 : 380), oninput: () => { const stay = spreadHot && hotInSight() > .5; room.style.setProperty('--tall', `${size.value}px`); remember('spread', size.value); if (stay && hotInSight() < 1) toHot(); } }); room.style.setProperty('--tall', `${size.value}px`);
  const pic = (s) => { const url = inFilm(p, s, 1620) || src(s, 1620); return old.get(url) ?? h('img', { src: url, alt: '', draggable: false }); }; // the same picture again, so nothing blinks
  const about = (s, n) => (s !== spreadHot?.shot || (spreadHot.what === 'cover' && !n) ? '' : `: ${ABOUT[spreadHot.what]}`);
  const list = h('ol', { className: sorts ? 'order' : '', 'aria-label': `${p.title}, in order` }, a.shots.map((s, n) => shaped(h('li', { 'data-shot': s, className: s === spreadHot?.shot ? 'hot' : '' }, h('button', { className: 'ph', type: 'button', 'aria-label': `${n + 1}: ${info(s).name}${n ? '' : ', the cover'}${about(s, n)}. Open it larger${sorts ? ', or move it with the arrow keys' : ''}`, onclick: () => view(a.shots, n, null, p.id) }, pic(s)), sorts && h('button', { className: 'off', 'aria-label': `Take ${info(s).name} out of ${p.title}`, title: 'Take it out', onclick: (e) => outOfStrip(e, p, s, n) }, '×'), h('span', { className: 'small' }, n ? n + 1 : '1, the cover', about(s, n))), p, s)));
  if (sorts) { sortable(list); byArrows(list); }
  room.replaceChildren(h('header', {}, h('div', {}, h('h2', { id: 'spreadhead' }, p.title), h('p', { className: 'small' }, `${count(a.shots.length, 'photo')}${a.film ? ` in ${a.film}` : ''}`)), h('label', { htmlFor: 'spreadsize' }, 'Photo size'), size,
    h('button', { id: 'spreadundo', disabled: !(canUndo() && undoing.album === p.id), onclick: undoIt }, 'Undo'), h('button', { id: 'spreaddone', className: 'main', onclick: () => box.close() }, 'Done')), sorts && h('p', { className: 'small how' }, touch ? 'Press a photo to see it larger. Hold it, then drag, to move it.' : 'Press a photo to see it larger, or drag it to another place.'), list);
  box.scrollTop = y; if (at) (at.shot ? room.querySelector(`[data-shot="${at.shot}"] .ph`) : at.id && $(at.id))?.focus({ preventScroll: true });
}
$('spread').addEventListener('close', () => $('seebig')?.focus({ preventScroll: true }));
addEventListener('keydown', (e) => {
  const yes = { ArrowRight: true, ArrowLeft: false }[e.key], c = where().page === 'review' && document.querySelector('.print.top'); if (yes === undefined || !c || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || sorting || document.querySelector('dialog[open]') || e.target.closest?.('.prints, #side, #chat, #top, textarea, input')) return;
  const p = album_(), i = S.review.result?.albums.find((x) => x.album === p?.id)?.ideas.find((x) => x.key === c.dataset.idea); if (!i) return; e.preventDefault(); toss(c, p, asPicked(p, i), yes);
});
/** You choose which photo makes room, so an album doesn't have to grow. The one Claude would take out is marked, when it has one. The print then shows the two side by side, and nothing has changed yet. */
function pickSwap(p, i) {
  const box = $('swap'), a = p.album, hint = i.out ?? i.rather, close = () => box.close();
  const take = (out) => { want(i, { out }); close(); draw(); document.querySelector('.deck .main')?.focus({ preventScroll: true }); };
  const shown = shaped(h('span', { className: 'ph' }), p, i.shot), fig = h('figure', {}, shown); shown.append(h('img', { src: inFilm(p, i.shot, 900) || src(i.shot, 900), alt: '' }));
  box.replaceChildren(h('header', {}, fig, h('div', {}, h('h2', { id: 'swaphead' }, 'Which one makes room?'), h('p', { className: 'quiet' }, `Press a photo of ${p.title}, and you see the two side by side.`)), h('button', { onclick: close }, 'Never mind')),
    h('div', { className: 'outs' }, a.shots.map((s, n) => { const b = shaped(h('button', { className: `ph ${s === hint ? 'rather' : ''}`, 'data-out': s, 'aria-label': `Take out ${info(s).name}${s === hint ? ', as Claude would' : ''}`, onclick: () => take(s) }, h('img', { src: inFilm(p, s, 900) || src(s, 900), alt: '' })), p, s); return h('div', {}, b, h('p', { className: 'small' }, s === hint ? h('strong', {}, "Claude's pick") : n ? n + 1 : '1, cover')); })));
  box.showModal(); box.scrollTop = 0;
}
/** Other photos of the trip that show the same thing, in the album's film as Lightroom gets to them. The one you press goes on the print, and nothing has changed yet. */
let likeTimer;
async function moreLike(p, i) {
  const box = $('swap'), a = p.album, claudes = S.review.result.albums.find((x) => x.album === p.id).ideas.find((x) => x.key === i.key).shot, close = () => box.close(), ask = { trip: S.trip.id, album: p.id, shot: claudes };
  const take = (shot) => { want(i, { shot: shot === claudes ? 0 : shot }); close(); draw(); document.querySelector('.deck .acts .main')?.focus({ preventScroll: true }); };
  const say = h('p', { className: 'quiet' }, 'Looking through the trip…'), grid = h('div', { className: 'outs alikes' });
  const tile = (s) => { const b = shaped(h('button', { className: `ph ${s === i.shot ? 'rather' : ''}`, 'data-like': s, 'aria-label': `Use ${info(s).name}${s === claudes ? ", Claude's pick" : ''}`, onclick: () => take(s) }, h('img', { src: inFilm(p, s, 900) || src(s, 900), alt: '' })), p, s); return h('div', {}, b, h('p', { className: 'small' }, s === claudes ? h('strong', {}, "Claude's pick") : placeOf(s))); };
  box.replaceChildren(h('header', {}, h('div', {}, h('h2', { id: 'swaphead' }, 'More like this'), say), h('button', { onclick: close }, 'Never mind')), grid); box.showModal(); box.scrollTop = 0;
  const heard = (r) => { // the pictures in the film come in one by one, and nothing moves for it
    const films = S.review.result?.albums.find((x) => x.album === p.id)?.films, bare = r.list.filter((x) => !x.photo).length; if (!films) return;
    for (const { shot, photo } of r.list) if (photo) { films[shot] = photo; const img = grid.querySelector(`[data-like="${shot}"] img`), now = inFilm(p, shot, 900); if (img && now && img.getAttribute('src') !== now) img.src = now; }
    say.textContent = !r.list.length ? "Nothing else on this trip looks like it. You can still pick any photo under Change photos." : `Press one to see it on the print.${bare && r.coming ? ` Lightroom is putting ${bare === r.list.length ? 'them' : `the last ${bare}`} in ${a.film}.` : bare ? ` ${bare === r.list.length ? 'They are' : `${bare} ${bare === 1 ? 'is' : 'are'}`} shown without ${a.film}.` : ''}`;
    clearTimeout(likeTimer); if (bare && r.coming) likeTimer = setTimeout(async () => { if (!grid.isConnected || !box.open) return; try { const x = await fetch(`/api/alike?${new URLSearchParams(ask)}`); if (x.ok) heard(await x.json()); } catch { /* the page says so elsewhere */ } }, 1200);
  };
  const r = await post('alike', ask); if (!grid.isConnected || !box.open) return; if (!r) return close();
  grid.replaceChildren(tile(claudes), ...r.list.map((x) => tile(x.shot))); heard(r);
}
$('swap').addEventListener('click', (e) => { if (e.target === $('swap')) $('swap').close(); }); // beside it

// ---- the text that goes with a post ----
let captions = { trip: 0, by: {} }; // by album: { text, doing, problem, asks, unread }, and `typed` while a change here isn't saved yet
/** Takes in what the server says. What is being typed stays. */
function heard(all) {
  for (const [id, s] of Object.entries(all)) {
    const now = captions.by[id] ??= {}, text = now.typed ? now.text : s.text; Object.assign(now, s, { text });
    if (now.before === undefined || now.doing) continue;
    const old = now.before; now.before = undefined; if (now.text !== old && !now.problem) toast('A new opening.', () => { wroteIn(id, old); draw(); });
  }
}
/** Gets the texts for the page. Claude drafts the ones that aren't there yet by itself, once for each album. */
async function openPosts(first = true) {
  if (!['upload', 'boxed'].includes(where().page) || !S) return;
  const trip = S.trip.id; if (captions.trip !== trip) captions = { trip, by: {} };
  await saving; let all; try { const r = await fetch(`/api/posts?trip=${trip}`); if (!r.ok) return; all = await r.json(); } catch { return; }
  if (first && !shut() && Object.values(all).some((x) => x.text === null && !x.doing && !x.problem)) all = await post('post', { do: 'missing' }) ?? all;
  if (S?.trip?.id !== trip) return; heard(all); noteWriting();
}
/** Has the page look again soon while Claude writes, and the status say so. */
function noteWriting() { queue.writing = [...(queue.writing ?? []).filter((x) => x.trip !== S.trip.id), ...posts_().filter((p) => captions.by[p.id]?.doing).map((p) => ({ trip: S.trip.id, album: p.id, title: p.title }))]; follow(); }
function wroteIn(id, text) {
  const c = captions.by[id], trip = captions.trip; c.text = text; c.typed = true; clearTimeout(c.timer);
  c.save = () => { clearTimeout(c.timer); c.save = null; saving = saving.then(() => post('post', { do: 'save', album: Number(id), text, trip })).then(() => { const now = captions.by[id]; if (now?.text === text) now.typed = false; }); }; c.timer = setTimeout(() => c.save?.(), 600);
}
const saveTyped = () => { for (const c of Object.values(captions.by)) c.save?.(); };
/** Other first lines, or the first draft. What you changed below them stays, and Undo brings the old ones back. */
async function write(p) {
  const c = captions.by[p.id]; saveTyped(); await saving; const was = c?.text ?? undefined;
  const s = await post('post', { do: 'write', album: p.id }); if (!s) return;
  if (captions.by[p.id]) captions.by[p.id].before = was; heard({ [p.id]: s }); noteWriting(); draw();
}
async function copyText(p) {
  const text = captions.by[p.id].text.trim(); saveTyped();
  try { await navigator.clipboard.writeText(text); } catch { document.querySelector(`[data-name="text-${p.id}"]`)?.select(); return toast('It is selected. Press Cmd+C to copy it.'); }
  toast('Copied. Paste it into Instagram.');
}
/** A name or a location, for another app. When the browser won't copy it, the message shows it. */
async function copyWords(text, say) { try { await navigator.clipboard.writeText(text); } catch { return toast(`Your browser didn't copy it. It is: ${text}`); } toast(say); }
/** The text on a slip of paper, to change and copy. */
function caption(p) {
  const c = captions.by[p.id]; if (!c) return h('div', { className: 'slip' }, h('p', { className: 'quiet' }, 'Getting the text…'));
  if (c.text === null) return h('div', { className: 'slip' }, c.doing ? onIt('Claude is writing something to go with it.') : [c.problem && h('p', { className: 'warn' }, c.problem), h('button', { 'aria-label': `Draft the text for ${p.title}`, onclick: () => write(p) }, c.problem ? 'Try again' : 'Draft the text')]);
  const left = h('span', { className: 'small quiet' }), say = (n) => { left.textContent = n > 1900 ? `${2200 - n} characters left` : c.asks ? 'New openings use a little of your Claude plan' : ''; }; say(c.text.length);
  return h('div', { className: 'slip' }, h('textarea', { 'data-name': `text-${p.id}`, maxLength: 2200, spellCheck: true, readOnly: c.doing, 'aria-label': `The text for ${p.title}`, value: c.text, oninput: (e) => { wroteIn(p.id, e.target.value); say(e.target.value.length); } }),
    c.doing && onIt('Claude is thinking of others.'), c.problem && h('p', { className: 'warn' }, c.problem), c.unread > 0 && h('p', { className: 'small quiet' }, `Couldn't find the lens of ${count(c.unread, 'photo')}: the original isn't where it was.`),
    h('div', { className: 'row' }, h('button', { 'aria-label': `Copy the text for ${p.title}`, onclick: () => copyText(p) }, 'Copy text'), h('button', { className: 'plain', disabled: c.doing, 'aria-label': `Another opening for ${p.title}`, onclick: () => write(p) }, 'Another opening'), left));
}

/** One you were shown as more like an idea's is there in the film too. */
const likeIn = (p, s) => { const photo = S.review.result?.albums.find((y) => y.album === p.id)?.films?.[s]; return photo && { photo }; };
/** This photo in the album's own film, once that picture is made. */
function inFilm(p, s, size) {
  const look = p.album.film && S.looks.find((l) => lookName(l) === p.album.film), x = look ? p.album.whole.photos.find((y) => y.shot === s) : undefined;
  // A photo Claude would bring in isn't in the album yet, but is there in its film all the same.
  const pick = look && !x && (S.review.result?.albums.find((y) => y.album === p.id)?.ideas.find((i) => i.shot === s && i.photo && !i.frame) ?? likeIn(p, s));
  return x?.done.includes(look.id) ? filmSrc(x.photo, look.id, size) : pick ? filmSrc(pick.photo, look.id, size) : null;
}
/** Narrowing down from the page with the posts shows the photos the way they will be posted: in the album's film. */
const bigSrc = (s, size) => { const p = where().page === 'narrow' && album_(); return p && goingBack(p) && inFilm(p, s, size) || src(s, size); };
const bigImg = (s, size) => { const x = img(s, size), want = bigSrc(s, size); if (want !== x.getAttribute('src')) x.src = want; return x; };
/** You came from the page with the posts to change this album's photos. It stays finalized meanwhile, unless you cut them all. */
const returning = (p) => goingBack(p) && !!p.album.film;
function backFoot(p, way, items) {
  const a = p.album, n = a.shots.length, most = S.picker.max, plain = a.shots.filter((s) => !inFilm(p, s, 360)).length;
  trayOf(!n ? 'No photos left, so this album is no longer finalized' : n > most ? `${n} photos. Instagram takes ${most} at most.` : `${count(n, 'photo')}${!plain ? `, all in ${a.film}` : coming(p) ? `. ${plain} on the way in ${a.film}` : ''}`, items,
    S.picker.undo && h('button', { onclick: () => change({ do: 'undo' }), title: `Undo ${S.picker.undo}` }, 'Undo'), way,
    a.final ? wayBack(p) : n > 0 && h('button', { className: 'main', onclick: async () => { if (await change({ do: 'narrowed', album: a.id }) && await change({ do: 'final', album: a.id, on: true })) location.hash = backPage(p); } }, goingBack(p) === 'review' ? 'Finalize it again' : 'Put it back with your posts'));
}
/** The strip along the bottom: what you have settled, and the way on from here. */
function foot(say, ...ways) { $('bar').hidden = false; $('bar').replaceChildren(h('strong', { className: 'say' }, say), h('div', { className: 'row' }, ways)); }
/** The album to go on to from this one: the first that waits for you, or else the first that isn't finished. Its page says what is being made. */
const nextAlbum = (p) => { const left = inTurn().filter((x) => x !== p && standing(x).kind !== 'done'); return left.find((x) => standing(x).kind === 'you') ?? left[0]; };
const doneLink = (p) => `#done/${S.trip.id}/${p.id}`;
/** You are done with this album, which gets a page of its own. From there you go on to the next one, or to Claude's last look. */
async function finalize(p) {
  const here = location.hash; if (!await change({ do: 'final', album: p.album.id, on: true })) return;
  if (!goingBack(p)) { if (location.hash === here) location.hash = doneLink(p); return; }
  toast(`${p.title} is finalized.`, () => change({ do: 'final', album: p.album.id, on: false }));
}
/** The album you just finalized, in its film. */
function donePage() {
  const p = album_(); if (!p?.album.final) return location.replace(p ? wholeLink(p) : link('home'));
  const a = p.album, next = nextAlbum(p), n = Math.min(7, a.shots.length), mid = (n - 1) / 2;
  show(h('section', { className: 'bravo' }, h('div', { className: 'hand asposted', 'aria-hidden': 'true', style: `--many: ${n}` }, a.shots.slice(0, n).map((s, i) => { const e = h('div', { className: 'snap deal', style: `--turn: ${(i - mid) * 5}deg; --y: ${(i - mid) ** 2 * 5}px; --wait: ${i * 60}ms` }, h('img', { src: inFilm(p, s, 900) ?? src(s, 900), alt: '' })); return shaped(e, p, s); })),
    h('h2', {}, `${p.title} is done`), h('p', {}, `${count(a.shots.length, 'photo')} in ${a.film}`)));
  const undo = h('button', { onclick: async () => { if (await change({ do: 'final', album: a.id, on: false })) location.hash = wholeLink(p); } }, 'Undo');
  trayOf(next ? 'Finalized' : 'Every album is finalized.', photoTray(p), undo, next ? h('a', { className: 'btn main', href: stepLink(next, standing(next).at), title: next.title }, 'Next album') : S.review.done ? h('a', { className: 'btn main', href: link('upload') }, 'See your posts') : h('a', { className: 'btn main', href: link('review') }, 'One last look'));
}
/** On the film pages, once an album has its film, that way on is always in sight. Changing the film stays as easy as before. */
function wayOn(p) {
  if (goingBack(p) && p.album.final) return foot(`${p.album.film} is this album's film.`, wayBack(p));
  const next = nextAlbum(p), on = next && h('a', { className: 'btn main', href: stepLink(next, standing(next).at), title: next.title }, 'Next album');
  if (where().page === 'missed') return foot(`${p.album.previews.kept.length} on your shortlist.`, h('a', { className: 'btn main', href: wholeLink(p), onclick: allFilms }, 'Compare my shortlist'));
  const films = where().page === 'films', short = films && p.album.film && toShort(p);
  if (p.album.shots.length && !p.album.narrowed && !(films && $('kept'))) return foot('Not narrowed down yet.', h('a', { className: 'btn main', href: narrowLink(p) }, 'Narrow down'));
  const listing = where().page === 'films' && p.album.previews.kept.length > 0; // with a shortlist, the way on is to compare it
  if (!candidate(p)) return next && standing(next).kind === 'you' && !listing && ['work', 'queued'].includes(standing(p).kind) ? foot(standing(p).kind === 'work' ? 'Lightroom is working on this album.' : 'This album is in the queue.', on) : films && $('kept') ? undefined : void ($('bar').hidden = true);
  if (!p.album.final) return foot(`${p.album.film} is this album's film.`, short, h('button', { className: 'main', onclick: () => finalize(p) }, 'Finalize album'));
  foot(next ? `Finalized, in ${p.album.film}.` : 'Every album is finalized.', short, on || (S.review.done ? h('a', { className: 'btn main', href: link('upload') }, 'See your posts') : h('a', { className: 'btn main', href: link('review') }, 'One last look')));
}

// ---- films ----
let trying = null; // the photos being chosen for an album's previews: { album, shots, order }
/** The page you came from to give this album another film or other photos, and go back to: uploading, or the last look. The address says so, so it lasts from one of its pages to the other. */
const backPage = (p) => (goingBack(p) === 'review' ? deckLink(p.id) : link(goingBack(p))), goingBack = (p) => (['upload', 'review'].includes(where().from) && where().id === p.id ? where().from : ''), backTo = (p) => (goingBack(p) ? `/${goingBack(p)}` : ''), wayBack = (p) => h('a', { className: 'btn main', href: backPage(p) }, goingBack(p) === 'review' ? 'Back to the last look' : 'Back to your posts');
const narrowLink = (p) => `#narrow/${S.trip.id}/${p.id}${backTo(p)}`, filmLink = (p) => `#films/${S.trip.id}/${p.id}${backTo(p)}`, wholeLink = (p) => `#whole/${S.trip.id}/${p.id}${backTo(p)}`, missedLink = (p) => `#missed/${S.trip.id}/${p.id}`, onFilms = (page) => ['films', 'missed', 'whole'].includes(page);
const filmSrc = (photo, look, size = 900) => `/film/${photo}/${look}/${size}`;
const filmJob = (p, kind = 'three') => filming?.kind === kind && filming.trip === S.trip.id && filming.album === p.id;
const lookName = (l) => (S.looks.filter((x) => x.name === l.name).length > 1 ? `${l.name} (${l.grp})` : l.name);

const making = (q) => making_() && filming.album === q.album && filming.kind === q.kind;
/** The albums that haven't started yet, in turn. */
const waiting = () => queue.items.filter((q) => !q.problem && !making(q));
const nth = (n) => `${n}${n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th'}`;
/** An album at the step its films belong to. */
const toFilms = (q) => q.kind === 'ideas' ? link('review', q.trip) : `#${q.kind === 'whole' ? 'whole' : 'films'}/${q.trip}/${q.album}`;
async function queued(change) { const s = await post('film-queue', change); if (s) { S = s; job = s.job; filming = s.filming; queue = s.queue; follow(); draw(); } return s; }
/** Changes an album's turn. The focus goes along with it, so pressing again moves the same one. */
async function turn(q, to) {
  const from = rowsAt(), s = await queued({ move: q.id, to, ...ofTrip(q.trip) }); if (!s) return;
  slide(from);
  const row = document.querySelector(`#jobs li[data-of="${q.id}"]`); (row?.querySelector(`[data-turn=${to}]:not(:disabled)`) ?? row?.querySelector('[data-turn]:not(:disabled)'))?.focus({ preventScroll: true });
  if (to === 'now' && making_() && queue.yielding) toast(`${q.title} goes next. ${filming.title} carries on after it.`);
}
/** On the album's own page: its turn is up, whatever is being made. */
const makeNow = (q) => !queue.held && !queue.yielding && h('button', { onclick: () => turn(q, 'now') }, 'Make it now');
async function enqueue(p, looks) { const r = await start('films', { album: p.id, looks }), at = waiting().findIndex((q) => q.album === p.id && q.kind === (looks ? 'whole' : 'three')); if (r && at >= 0) toast(`${p.title} is ${at ? `${nth(at + 1)} in the queue` : 'next in the queue'}.`); }
/** Opening an album's films or the whole album, or choosing the photos for the films, asks for what its own photos still lack. It then goes before the background work. */
async function openFilms() {
  const { page } = where(), whole = page === 'whole', p = (page === 'films' || whole) && album_();
  if (!p || needsShape(p) || (whole ? !untried(p.album.whole) : p.album.film || !p.album.previews.photos.some((x) => !x.stand && x.done.length + x.failed.length < S.looks.length))) return;
  const at = location.hash, s = await post('film-open', { proposal: p.id, whole });
  if (s && at === location.hash) { S = s; job = s.job; filming = s.filming; queue = s.queue; follow(); }
}
/** Whether this album's first film previews are being made, or will be by themselves, with nothing to compare yet. Then its page is a darkroom. */
const developing = (p) => !needsShape(p) && !p.album.film && !picking(p) && p.album.previews.photos.length > 0 && !filmsMade(p).length && !queue.held && (filmJob(p) && making_() || waiting().some((q) => q.album === p.id && q.kind === 'three') || early_ahead(p) && !ahead().problem);
/** The top of the film step: which photos the films go on, and whether previews are not made, being made or ready. */
function filmPanel(p, a) {
  const v = a.previews, live = filmJob(p) && making_();
  const stand = v.photos.filter((x) => x.stand).length, soon = !live && early_ahead(p) && !ahead().problem, left = ahead().left.find((x) => x.album === p.id && x.problem);
  const at = waiting().findIndex((q) => q.album === p.id && q.kind === 'three'), wait = at >= 0, broke = queue.items.find((q) => q.album === p.id && q.kind === 'three' && q.problem), pick = picking(p);
  const own = v.photos.length - stand, yours = own > 0 && stand > 0 && v.photos.every((x) => x.stand || x.done.length + x.failed.length >= S.looks.length); // your photos are done, and only those standing in are left
  const said = yours && (live || soon) ? `Your ${own === 1 ? 'photo is' : `${own} photos are`} ready to compare. ${stand === 1 ? 'The stand-in follows' : 'The stand-ins follow'} in the background.`
    : live && early_() ? 'Films are being tried on in the background. Look at the finished ones now.' : live ? `Trying every film on ${!own ? 'these photos' : `${count(filming.photos ?? own, 'photo')} from your album`}.`
    : wait ? `${at ? `${nth(at + 1)} in the queue` : 'Next in the queue'}. ${queue.held ? 'The queue has stopped.' : 'It starts by itself.'}`
    : !v.photos.length ? 'Choose some photos for this album first.'
    : v.status === 'ready' ? `${count(S.looks.length, 'film')} on ${count(v.photos.length, 'photo')}, ready to compare.`
    : soon ? `${v.made ? `${madeWords(v)} The rest make themselves` : 'Previews make themselves'} once Lightroom is free.`
    : v.status === 'some' ? madeWords(v)
    : S.lightroom ? 'See three of your photos in every film, side by side.' : 'Lightroom needs a one-off setup on this Mac first.';
  const swap = !live && a.shots.length > v.photos.length && h('button', { className: 'plain', onclick: () => { const shots = v.photos.map((x) => x.shot); trying = { album: p.id, shots, order: [...shots, ...a.shots.filter((s) => !shots.includes(s))] }; draw(); } }, 'Swap photos');
  // Once there is something to compare, the films come first and this is one line.
  if (v.status === 'ready' && !live && !wait && !broke && !pick) return h('p', { className: 'ready' }, said, ' ', stand > 0 && h('span', { className: 'quiet' }, standInWords(v, stand)), stand > 0 && ' ', v.photos.some((x) => x.stand && !x.cut) && h('a', { href: albumLink(p) }, 'Choose photos'), swap);
  return h('div', { className: `found first ${developing(p) ? 'inbath' : ''}` }, h('p', { className: 'state-line' }, said), broke ? ending({ state: 'stopped', error: broke.problem, logs: broke.logs }) : left && !live && !wait ? ending({ state: 'stopped', error: left.problem, logs: left.logs }) : filmJob(p) && !filming.early && failed(filming) && !wait && ending(filming),
      wait && queue.held && h('p', { className: 'warn' }, queue.held),
      v.photos.length > 0 && (pick ? tryOn(p, a) : [developing(p) ? h('div', { className: 'bath' }, v.photos.map((x, i) => { const e = h('div', { className: 'snap dev', style: `--turn: ${[-2, .8, 1.8][i % 3]}deg; --wait: ${i * -1.7}s` }, img(x.shot, 900)); return shaped(e, p, x.shot); })) : h('div', { className: 'three' }, v.photos.map((x) => h('div', {}, img(x.shot, 360)))),
        h('p', { className: 'small quiet' }, stand ? `${standInWords(v, stand)}${own && !yours && live && !early_() ? ` ${stand === 1 ? 'It is' : 'They are'} done after yours.` : ''}` : v.photos.every((x) => v.suggested.includes(x.shot)) ? 'Picked because they differ most in light and colour. ' : 'The films go on these. ', swap)]),
      !live && !wait && !pick && v.status !== 'ready' && readyHere(p, v.photos),
      !pick && h('div', { className: 'row' }, [live && h('button', { onclick: () => load().then(draw) }, 'Show the ones made so far'), !a.shots.length && h('a', { className: 'btn main', href: albumLink(p) }, 'Choose photos'),
          wait ? [queue.held && h('button', { className: 'main', onclick: () => queued({}) }, 'Try again'), makeNow(waiting()[at]), h('button', { onclick: () => queued({ remove: waiting()[at].id }) }, 'Take out of the queue')]
            : !live && v.photos.length > 0 && S.lightroom && v.status !== 'ready' && [h('button', { className: v.made || soon || !a.shots.length ? '' : 'main', onclick: () => enqueue(p) }, soon && !asked_() ? 'Make now' : asked_() ? v.made ? 'Add the rest to the queue' : 'Add to the queue' : v.made ? 'Make the rest' : 'Make film previews'), h('span', { className: 'small quiet' }, `About ${count(threeMins(v), 'minute')} in Lightroom. You can carry on.`)]]));
}
/** Roughly how long Lightroom needs for the films these photos still lack. */
const threeMins = (v) => Math.max(1, Math.round(v.photos.reduce((n, x) => n + (S.looks.length - x.done.length) * S.filmSecs.picture + (x.ready ? 0 : S.filmSecs.photo), 0) / 60));
const standInWords = (v, n) => (v.photos.some((x) => x.cut) ? `${count(v.photos.filter((x) => x.cut).length, 'photo')} here ${v.photos.filter((x) => x.cut).length === 1 ? 'is' : 'are'} cut. Once you are done narrowing down, another takes its place.` : n === v.photos.length ? 'Stand-ins until you choose your own. They are not in your album.' : `${n === 1 ? 'One is a stand-in' : `${n} are stand-ins`} until you have chosen three.`);
/** How many films can be compared on all of the photos. After a photo is swapped, none may be. */
const madeWords = (v) => { const n = S.looks.filter((l) => v.photos.every((x) => x.done.includes(l.id) || x.failed.includes(l.id))).length; return n ? `${n} of ${S.looks.length} films are on ${v.photos.length > 1 ? `all ${v.photos.length} photos` : 'the photo'}.` : 'Some previews are made.'; };
const picking = (p) => trying?.album === p.id && !(filmJob(p) && making_());
/** The film the album has, and other ways to name one. */
const filmNamed = (p, a) => [a.film && h('p', { className: 'chosenfilm' }, h('strong', {}, a.film), h('span', { className: 'quiet small' }, ' is the film for this album.'), h('button', { className: 'plain', onclick: () => album({ do: 'film', album: a.id, film: '' }) }, 'Clear')),
    h('details', { className: 'byname', open: byName, ontoggle: (e) => { byName = e.target.open; } }, h('summary', {}, S.looks.length ? 'Pick by name' : "Pick by name, or see Claude's ideas"), h('p', { className: 'small quiet' }, 'This saves the name for your edit. No preview.'),
      h('p', {}, h('label', {}, 'Film: ', h('select', { onchange: (e) => album({ do: 'film', album: a.id, film: e.target.value }) }, h('option', { value: '' }, 'Not chosen'), names(a.film).map((f) => h('option', { value: f, selected: f === a.film }, f))))),
      // With previews to look at, Claude keeps its films to itself until you have a shortlist. Those come from the pictures, and these are only names.
      !S.looks.length && h('p', { className: 'small quiet' }, p.detail.lookInWords), !S.looks.length && h('div', { className: 'films' }, p.detail.films.map((f) => h('button', { ariaPressed: String(f.film === a.film), onclick: () => album({ do: 'film', album: a.id, film: f.film }) }, f.film, h('span', {}, f.reason, f.variant && ` Try the ${f.variant} variant.`)))))];
let byName = false;
const names = (now) => { const all = S.looks.length ? S.looks.map(lookName) : S.films.map((f) => f.name); return now && !all.includes(now) ? [now, ...all] : all; };
/** Every photo of the album, to choose the ones that show the films. */
function tryOn(p, a) {
  const want = a.previews.photos.length, full = trying.shots.length >= want, set = (shots) => { trying.shots = shots; draw(); };
  return [h('p', {}, `Pick ${want} photos to try the films on. ${trying.shots.length} of ${want} chosen.`, full && h('span', { className: 'quiet' }, ' Press one to take it out first.')),
    h('div', { className: 'row' }, h('button', { className: 'main', disabled: !full, onclick: async () => { const s = await post('film-photos', { proposal: p.id, shots: trying.shots }); if (s) { S = s; trying = null; await openFilms(); draw(); } } }, 'Use these photos'), h('button', { onclick: () => set([...a.previews.suggested]) }, `Suggest ${want}`), h('button', { onclick: () => { trying = null; draw(); } }, 'Cancel')),
    h('div', { className: 'tryon', 'data-keep': 'tryon' }, trying.order.filter((s) => a.shots.includes(s)).map((s) => { const at = trying.shots.indexOf(s); return h('button', { className: 'ph', ariaPressed: String(at >= 0), disabled: at < 0 && full, 'aria-label': `${at < 0 ? 'Use' : 'Take out'} ${info(s).name}`, onclick: () => set(at < 0 ? [...trying.shots, s] : trying.shots.filter((x) => x !== s)) }, img(s, 360), at >= 0 && h('span', { className: 'badge' }, at + 1)); })),
    a.previews.made > 0 && h('p', { className: 'small quiet' }, 'Previews are kept, so only new photos take time.')];
}

const filmsMade = (p) => S.looks.filter((l) => p.album.previews.photos.some((x) => x.done.includes(l.id)));
const shortlisted = (p) => filmsMade(p).filter((l) => p.album.previews.kept.includes(l.id));
/** A kind of film in plain words: "RNI FILMS 5 BW - Pro" is "Black and white". */
/** The background a kind of film has on every page that shows films. */
const groundOf = (grp) => `var(--ground-${[...new Set(S.looks.map((l) => l.grp))].indexOf(grp) % 6})`;
const kindName = (grp) => { const short = grp.replace(/^RNI\s+(All\s+)?Films\s*\d*/i, '').replace(/\bPro\b/i, '').replace(/^[\s–-]+|[\s–-]+$/g, ''); return /^BW$/i.test(short) ? 'Black and white' : short || grp; };
let filmGroup = '';
let filmOrder = null; // the order the films are in for this visit: { album, ids }
/** These films in an order made up for this visit, so that no film gains from always coming first. One that is made meanwhile goes after the others, so nothing you are looking at changes places. */
function shuffled(p, made) {
  if (filmOrder?.album !== p.id) filmOrder = { album: p.id, ids: [] };
  const { ids } = filmOrder, from = ids.length; ids.push(...made.map((l) => l.id).filter((id) => !ids.includes(id)));
  for (let i = ids.length - 1; i > from; i--) { const j = from + Math.floor(Math.random() * (i - from + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
  return [...made].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
}
/** Every film on the album's three photos. The kinds are in the pack's own order, and the films of each are shuffled. None is marked as better than another. */
function filmsPage() {
  const p = album_();
  if (!p) return location.replace(link('home'));
  const v = p.album.previews, live = filmJob(p) && making_(), made = filmsMade(p), mixed = shuffled(p, made), groups = [...new Set(made.map((l) => l.grp))];
  if (!groups.includes(filmGroup)) filmGroup = '';
  const list = groups.flatMap((g) => (!filmGroup || g === filmGroup ? mixed.filter((l) => l.grp === g) : []));
  const bad = v.photos.reduce((n, x) => n + x.failed.length, 0), pick = picking(p), top = filmPanel(p, p.album), quick = top.matches('.ready'); // one line once there is something to compare
  show(asks_(p.album.film ? `In ${p.album.film}` : made.length ? 'Which film suits it?' : developing(p) ? 'In the darkroom' : 'Which film suits it?', made.length > 0 && !pick ? 'Shortlist the ones you like. They go on the whole album by themselves. Press one to see it large.' : developing(p) && 'Every film goes on these photos. Do another album meanwhile, or stay and watch.'), !quick && top, bad > 0 && !live && h('p', { className: 'warn' }, `Lightroom could not do ${count(bad, 'preview')}.`),
    h('div', { className: 'row filmmore' }, quick && top, filmNamed(p, p.album), p.album.tips.seen && !p.album.film && h('a', { href: missedLink(p) }, "See Claude's picks again")),
    made.length > 0 && !pick && [h('div', { className: 'row tools' }, sizeTool(),
      groups.length > 1 && h('select', { 'aria-label': 'Kind of film', onchange: (e) => { filmGroup = e.target.value; draw(); } }, h('option', { value: '' }, `All ${made.length} films${made.length < S.looks.length ? ' so far' : ''}`), groups.map((g) => h('option', { value: g, selected: g === filmGroup }, `${kindName(g)} (${made.filter((l) => l.grp === g).length})`))), offSwitch()),
      !filmGroup && groups.length > 1 && outline(groups, made), filmWall(p, list)]);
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
const pinned = () => document.querySelector('.tools')?.getBoundingClientRect().top <= $('top').offsetHeight + 1;
function filmWall(p, list) {
  const ready = p.album.previews.photos.filter((x) => x.base);
  const shown = [...new Set(list.map((l) => l.grp))];
  return h('div', { className: 'filmwall' }, ready.length > 0 && h('figure', { 'data-at': 'base' }, h('div', { className: 'shots' }, ready.map((x) => filmImg(x, 'base', 'Without a film'))), h('figcaption', {}, h('span', {}, h('strong', {}, 'Without a film'), h('span', { className: 'small quiet' }, ' Only the brightness is evened out')))),
    shown.map((g, i) => { const films = list.filter((l) => l.grp === g), next = shown[i + 1]; return h('section', { className: 'kind', 'data-kind': g, style: `--ground: ${groundOf(g)}` },
      h('div', { className: 'kindbar' }, h('div', {}, h('h2', {}, kindName(g)), h('span', { className: 'quiet nth' }, `1 of ${films.length}`), next && h('button', { className: 'small', onclick: () => goToKind(next) }, `Next: ${kindName(next)}`))),
      films.map((l) => filmCard(p, l, list))); }));
}
/** Puts the start of a kind of film right under the controls. Its name is pinned there, so it can't be scrolled to itself. From the top of the page it takes two goes, because the controls only move up to their place on the way. */
function goToKind(g) {
  const kind = document.querySelector(`.kind[data-kind="${CSS.escape(g)}"]`), tools = document.querySelector('.tools');
  for (let i = 0; i < 2; i++) scrollBy({ top: kind.getBoundingClientRect().top - tools.getBoundingClientRect().bottom + 1, behavior: 'instant' });
  markKind();
}
/** The kinds of film, down the right of the page, to jump to. Where the photos leave no room for it, it folds into a button. */
function outline(groups, made) {
  const go = (g) => { const box = document.querySelector('.outline'); if (box.classList.contains('over')) box.open = false; goToKind(g); };
  return h('div', { className: 'side' }, h('details', { className: 'outline' }, h('summary', {}, 'Film types'), h('nav', { 'aria-label': 'Film types' }, groups.map((g) => h('button', { className: 'plain', 'data-to': g, onclick: () => go(g) }, h('span', {}, kindName(g)), h('span', { className: 'quiet' }, String(made.filter((l) => l.grp === g).length)))))));
}
/** Marks the kind of film that is on the screen now, and says beside its name which of its films is the first in sight. */
function markKind() {
  if (!document.querySelector('.tools') || !document.querySelector('.kind')) return;
  for (const k of document.querySelectorAll('.kind')) {
    const b = k.getBoundingClientRect(); if (b.bottom < 0 || b.top > innerHeight) continue;
    const films = [...k.querySelectorAll('figure')], edge = document.querySelector('.tools').getBoundingClientRect().bottom + k.querySelector('.kindbar').offsetHeight, first = films.findIndex((f) => { const r = f.getBoundingClientRect(); return (r.top + r.bottom) / 2 > edge; });
    const nth = k.querySelector('.nth'), words = `${first < 0 ? films.length : first + 1} of ${films.length}`; if (nth.textContent !== words) nth.textContent = words;
  }
  if (!document.querySelector('.outline')) return;
  const line = document.querySelector('.tools').getBoundingClientRect().bottom + innerHeight / 3, all = [...document.querySelectorAll('.filmwall [data-kind]')], now = (all.filter((x) => x.getBoundingClientRect().top < line).at(-1) ?? all[0])?.dataset.kind;
  document.querySelectorAll('.outline [data-to]').forEach((b) => { if (b.dataset.to === now) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
}
addEventListener('scroll', () => requestAnimationFrame(markKind), { passive: true });
/** The way to the whole album in the films on your shortlist. */
const toShort = (p) => shortlisted(p).length > 0 && h('a', { id: 'short', className: `btn ${p.album.film ? '' : 'main'}`, href: news(p).length ? missedLink(p) : wholeLink(p), onclick: allFilms }, 'Compare my shortlist');
/** The tray while you compare films: the ones on your shortlist, how far they are on the whole album, and the way there. */
function shortTools(p) {
  const n = shortlisted(p).length;
  if (where().page !== 'films' || !filmsMade(p).length || picking(p)) return;
  const kept = shortlisted(p), film = (l) => { const x = p.album.previews.photos.find((y) => y.done.includes(l.id)); return shaped(h('button', { className: 'ph', 'data-kept': l.id, title: lookName(l), 'aria-label': `See ${lookName(l)} large`, onclick: () => filmView(p.id, kept, kept.indexOf(l)) }, h('img', { src: filmSrc(x.photo, l.id, 360), alt: '' })), p, x.shot); };
  trayOf('', false, p.album.shots.length > 0 && !p.album.narrowed && h('a', { className: `btn ${n ? '' : 'main'}`, href: narrowLink(p) }, 'Narrow down'), toShort(p)); const words = $('bar').querySelector('.say');
  words.id = 'kept'; words.textContent = n ? `${n} on your shortlist` : 'Nothing on your shortlist yet'; if (n) words.append(h('small', { id: 'going' }, goingWords(p))); if (n) words.after(h('div', { className: 'tray', 'data-keep': 'films' }, kept.map(film)));
}
const allFilms = () => { wholeSide = true; remember('whole-side', 'on'); };
/** Films Claude would have you look at, that you haven't been shown yet. Empty until you have a shortlist, and when it has nothing to add. */
const news = (p) => (p.album.tips.seen || p.album.film ? [] : p.album.tips.list);
/** On the way to the whole album, once: a few films that are not on your shortlist. Adding one or not, the way on is one press. */
function missedPage() {
  const p = album_();
  if (!p) return location.replace(link('home'));
  const { list, seen } = p.album.tips, all = list.map((t) => S.looks.find((l) => l.id === t.look)).filter(Boolean);
  if (!all.length) return location.replace(wholeLink(p));
  if (!seen) post('film-tips', { proposal: p.id }).then((s) => { if (s && album_()?.id === p.id) { S = s; job = s.job; filming = s.filming; queue = s.queue; } }); // it stops you once
  show(h('h1', {}, all.length === 1 ? 'What about this one?' : 'What about these?'), h('p', { className: 'quiet' }, `Not on your shortlist, but Claude would give ${all.length === 1 ? 'it' : 'them'} a second look. Take what you like, or just carry on.`), h('div', { className: 'row' }, offSwitch()),
    h('div', { className: 'filmwall missed' }, all.map((l) => { const card = filmCard(p, l, all), on = p.album.previews.photos.filter((x) => x.done.includes(l.id)); card.style.setProperty('--sum', sumOf(p, on.map((x) => x.shot))); card.style.setProperty('--gaps', on.length - 1); card.querySelector('figcaption > span').append(h('span', { className: 'why' }, list.find((t) => t.look === l.id).why)); return card; })));
}
/** Whether the whole album is being made in the shortlist, or will be without you doing anything. */
const coming = (p) => { const q = queue.items.find((x) => x.album === p.id && x.kind === 'whole'); return q ? !q.problem && !queue.held : early_ahead(p, 'whole') && !ahead().problem; };
const goingWords = (p) => (filmJob(p, 'whole') && making_() ? 'Going on the whole album now' : coming(p) ? 'Going on the whole album soon' : p.album.whole.photos.length && !missing(p.album.whole, p.album.whole.looks).pictures ? 'On the whole album' : '');
/** A film you take off is only set aside. It stays at the bottom of the whole album, with the pictures it has. */
async function takeOff(p, l) { if (await changeFilm('film-keep', { proposal: p.id, look: l.id, keep: false })) toast(`${lookName(l)} is set aside. It's at the bottom of the page.`, () => bringBack(p, l)); }
/** Back on the shortlist, and into view. What it lacks on the whole album is made by itself. */
async function bringBack(p, l) { wholeFilm = l.id; if (await changeFilm('film-keep', { proposal: p.id, look: l.id, keep: true })) document.querySelector(`.rows:not(.aside) [data-look="${l.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'instant' }); }
let openAside = false, asideOf = '';
/** The films you set aside, folded away under the ones you are comparing. From the page with the posts they are open, because that is what you came for. */
function setAside(p, w) {
  if (asideOf !== location.hash) { asideOf = location.hash; openAside = goingBack(p); }
  const list = p.album.aside; if (!list.length || !w.photos.length) return false;
  const rows = () => albumRows(p, { ...w, looks: list }, 'aside');
  const box = h('details', { id: 'aside', className: 'section', open: openAside, ontoggle: () => { openAside = box.open; if (box.open && !box.querySelector('.rows')) { box.append(rows()); fitRows(); } } }, h('summary', {}, `Set aside (${list.length})`), h('p', { className: 'quiet small' }, 'Films you had before. Bring one back, and what it still lacks is made by itself.'), openAside && rows());
  return box;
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
const middle = () => ($('top').offsetHeight + document.querySelector('.tools').offsetHeight + (document.querySelector('.kindbar')?.offsetHeight ?? 0) + innerHeight) / 2;
function filmAt() {
  if (!document.querySelector('.filmwall') || !document.querySelector('.tools') || scrollY === 0) return null; // Claude's picks have no controls above them
  const mid = middle(), far = (r) => Math.max(r.top - mid, mid - r.bottom, 0);
  const [x, r] = [...document.querySelectorAll('.filmwall [data-at]')].map((f) => [f, f.getBoundingClientRect()]).reduce((a, b) => (far(b[1]) < far(a[1]) ? b : a));
  return { film: x.dataset.at, part: (mid - r.top) / r.height };
}
function goToFilm(at) { const x = at && document.querySelector(`.filmwall [data-at="${at.film}"]`); if (x) { const r = x.getBoundingClientRect(); scrollBy({ top: r.top + at.part * r.height - middle(), behavior: 'instant' }); } }
/** Shuffled again, the films above the one you were at may be new to you, so you come back to the start of its kind. */
function goToKindOf(at) { const l = at && S.looks.find((x) => x.id === at.film); if (l && document.querySelector(`.kind[data-kind="${CSS.escape(l.grp)}"]`)) goToKind(l.grp); }
// When the page loads itself again for an update, that is no new visit, and the films stay in their order. When you load it again, they are shuffled.
let updating = false;
const loadAgain = () => { updating = true; saving.then(() => location.reload()); }; // a mark still on its way would be lost
addEventListener('pagehide', () => { try { sessionStorage.setItem('film-at', JSON.stringify({ hash: location.hash, at: filmAt(), order: updating ? filmOrder : null })); } catch { /* private window */ } });
function lastSpot() { try { const was = JSON.parse(sessionStorage.getItem('film-at')); return was?.hash === location.hash && performance.getEntriesByType('navigation')[0]?.type === 'reload' ? was : null; } catch { return null; } }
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
  if (e.key !== ' ' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || $('jobs').open || !onFilms(where().page) || e.target.matches('textarea, input:not([type=range])') || (tabbed && e.target.matches('button, select, summary'))) return;
  e.preventDefault(); spaceTaken = true;
  if (!e.repeat) takeFilms(!filmsOff);
}, true);
addEventListener('keyup', (e) => { if (e.key === ' ' && spaceTaken) { e.preventDefault(); spaceTaken = false; } }, true);
function filmCard(p, l, list) {
  const has = p.album.previews.photos.filter((x) => x.done.includes(l.id)), name = lookName(l), box = h('figure', { 'data-look': l.id, 'data-at': l.id });
  box.append(h('button', { className: 'shots', 'aria-label': `See ${name} large`, onclick: () => filmView(p.id, list, list.indexOf(l)) }, has.map((x) => filmImg(x, l.id, name)), loop(S.looks.indexOf(l))), h('figcaption', {}, h('span', {}, h('strong', {}, name), h('span', { className: 'small quiet' }, ` ${kindName(l.grp)}`)), h('span', { className: 'row' })));
  paintFilm(box, p, l);
  return box;
}
function paintFilm(box, p, l) {
  const using = p.album.film === lookName(l);
  box.classList.toggle('using', using); box.classList.toggle('kept', p.album.previews.kept.includes(l.id));
  const row = box.querySelector('figcaption .row'), focus = [...row.children].indexOf(document.activeElement);
  row.replaceChildren(...filmButtons(p, l)); row.children[focus]?.focus({ preventScroll: true });
}
function filmButtons(p, l) {
  const kept = p.album.previews.kept.includes(l.id), using = p.album.film === lookName(l);
  const aside = p.album.aside.includes(l.id);
  if (where().page === 'whole') return [kept && !using && h('button', { 'aria-label': `Take ${lookName(l)} off the shortlist`, onclick: () => takeOff(p, l) }, 'Take off'), aside && h('button', { 'aria-label': `Bring back ${lookName(l)}`, onclick: () => bringBack(p, l) }, 'Bring back'), useFilm(p, l, using)].filter(Boolean);
  return [h('button', { ariaPressed: String(kept), onclick: (e) => keepIt(p, l, !kept, e.currentTarget.closest('figure')) }, kept ? 'On my shortlist' : aside ? 'Shortlist again' : 'Shortlist'), where().page !== 'missed' && useFilm(p, l, using)].filter(Boolean);
}
/** On or off the shortlist. The film goes from its place on the page to the tray. */
async function keepIt(p, l, keep, card) {
  const pic = keep && card?.querySelector('.pic img'), from = pic && pic.getBoundingClientRect();
  if (await changeFilm('film-keep', { proposal: p.id, look: l.id, keep }) && pic) fly(from, document.querySelector(`#bar [data-kept="${CSS.escape(l.id)}"]`), pic.src);
}
const useFilm = (p, l, using) => h('button', { ariaPressed: String(using), onclick: () => changeFilm('album', { action: { do: 'film', album: p.album.id, film: using ? '' : lookName(l) }, rev: S.rev }).then((ok) => { if (ok && using) toast(`${p.title} has no film now${p.album.final ? ', so it is no longer finalized' : ''}.`); }) }, using ? "This album's film" : 'Use this film');
/** Changes the page in place, so a wall of pictures never jumps. */
async function changeFilm(what, body) {
  const s = await post(what, body);
  if (!s) return false;
  S = s; job = s.job; filming = s.filming; queue = s.queue; follow(); const p = album_(); if (!p) return true; // you have left the page
  frameUp();
  if (where().page === 'whole') { draw(); return true; }
  for (const b of document.querySelectorAll('[data-look]')) paintFilm(b, p, S.looks.find((l) => l.id === b.dataset.look));
  if (onFilms(where().page)) { shortTools(p); fit(); }
  if (onFilms(where().page)) wayOn(p);
  filmView.paint?.();
  return true;
}
/** One film on all three photos, as large as the window, with a way to see the same photos without it. */
function filmView(id, list, at) {
  const box = $('big');
  const step = (d) => { at = Math.max(0, Math.min(list.length - 1, at + d)); paint(); };
  const paint = filmView.paint = () => {
    const p = album_(), l = list[at], has = p.album.previews.photos.filter((x) => x.done.includes(l.id));
    const shots = h('div', { className: 'shots' }, has.map((x) => filmImg(x, l.id, lookName(l), 1620)));
    shots.style.setProperty('--sum', sumOf(p, has.map((x) => x.shot))); shots.style.setProperty('--gaps', has.length - 1);
    box.replaceChildren(shots, h('div', { className: 'viewer' },
      h('button', { onclick: () => step(-1), disabled: at === 0 }, 'Previous'), offSwitch(), h('div', { className: 'about' }, h('span', {}, h('strong', {}, lookName(l)), ` · ${at + 1} of ${list.length}`)),
      h('span', { className: 'row' }, filmButtons(p, l)),
      h('button', { onclick: () => step(1), disabled: at === list.length - 1 }, 'Next'), h('button', { onclick: () => box.close() }, 'Close')));
  };
  swipes(box, step);
  box.onkeydown = (e) => { if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); };
  box.addEventListener('close', () => { filmView.paint = null; }, { once: true });
  paint(); box.showModal();
}

// ---- the whole album in film ----
let wholeFilm = '', wholeSide = remember('whole-side') !== 'off', wholeAt = 0, wholeOf = 0;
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
  const box = h('span', { className: 'stack' }, x.base ? one('base', 'without') : img(x.shot, size), looks.map((l) => (x.done.includes(l) ? one(l, 'with') : h('span', { className: 'with notyet', 'data-film': l, 'data-shot': x.shot, 'data-size': size }, h('span', {}, x.failed.includes(l) ? 'Lightroom could not do this one' : coming(album_()) && album_().album.whole.looks.includes(l) ? 'On its way' : 'Not made yet')))));
  return shaped(box, album_(), x.shot);
}
/** Puts in the pictures that were finished since the page was drawn. Nothing else changes, so nothing moves. */
let filledAt = 0;
async function fillIn() {
  const p = where().page === 'whole' && album_(); if (!p || !filmJob(p, 'whole') || !making_() || Date.now() - filledAt < 3000 || !document.querySelector('.notyet')) return;
  filledAt = Date.now(); const at = location.hash; await load(); if (at !== location.hash) return;
  const of = new Map(album_()?.album.whole.photos.map((x) => [x.shot, x]));
  for (const i of document.querySelectorAll('.notyet')) { const x = of.get(Number(i.dataset.shot)), l = i.dataset.film; if (!x?.done.includes(l)) continue; const now = filmStack(x, [l], Number(i.dataset.size)).querySelector(`[data-film="${CSS.escape(l)}"]`); now.className = i.className.replace('notyet', '').trim(); i.replaceWith(now); }
}
/** Shows this film in everything on the page, without redrawing it. */
function setWhole(l) {
  wholeFilm = l;
  document.querySelectorAll('.stack [data-film]').forEach((i) => i.classList.toggle('on', i.dataset.film === l));
  document.querySelectorAll('[data-to-film]').forEach((b) => { b.ariaPressed = String(b.dataset.toFilm === l); });
  const p = album_(), look = S.looks.find((x) => x.id === l); $('wholeuse')?.replaceChildren(...filmButtons(p, look)); setTable();
  const one = document.querySelector('.whole.one'); if (one && look) { one.style.setProperty('--ground', groundOf(look.grp)); one.querySelector('.kindname').textContent = kindName(look.grp); }
}
const filmTabs = (looks) => h('div', { className: 'row filmtabs', role: 'group', 'aria-label': 'Film' }, looks.map((l, i) => h('button', { 'data-to-film': l, title: i < 9 ? `Press ${i + 1}` : '', onclick: () => setWhole(l) }, lookName(S.looks.find((x) => x.id === l)), i < 9 && looks.length > 1 && h('kbd', {}, i + 1))));

/** The album as it would look in each film you are considering: as a post you swipe through, or a row for each film. */
function wholePage() {
  const p = album_();
  if (!p) return location.replace(link('home'));
  if (wholeOf !== p.id) { wholeOf = p.id; wholeAt = 0; wholeFilm = ''; }
  const w = p.album.whole, looks = w.looks, own = looks.find((l) => lookName(S.looks.find((x) => x.id === l)) === p.album.film), need = missing(w, looks), films = looks.length > 1 ? `your ${looks.length} films` : looks.length && lookName(S.looks.find((x) => x.id === looks[0]));
  if (!looks.includes(wholeFilm)) wholeFilm = own ?? looks[0];
  wholeAt = Math.min(wholeAt, Math.max(0, w.photos.length - 1));
  const live = filmJob(p, 'whole') && making_(), at = waiting().findIndex((q) => q.album === p.id && q.kind === 'whole'), wait = at >= 0, broke = queue.items.find((q) => q.album === p.id && q.kind === 'whole' && q.problem);
  if (!looks.length || !w.photos.length) return show(h('p', {}, !p.album.shots.length ? 'Choose some photos for this album first.' : 'Shortlist the films you like first. Then see the whole album in each one.'), h('div', { className: 'row' }, h('a', { className: 'btn main', href: p.album.shots.length ? filmLink(p) : albumLink(p) }, p.album.shots.length ? 'Compare films' : 'Choose photos')), setAside(p, w)), fitRows();
  const box = live ? h('p', { className: 'state-line' }, `Lightroom is putting ${films} on the whole album. They show up here as they come in.`)
    : wait && queue.held ? [h('p', { className: 'state-line' }, 'The queue has stopped.'), h('p', { className: 'warn' }, queue.held), h('div', { className: 'row' }, h('button', { className: 'main', onclick: () => queued({}) }, 'Try again'))]
    : wait ? [h('p', { className: 'state-line' }, `${at ? `${nth(at + 1)} in the queue` : 'Next in the queue'}. It starts by itself.`), h('div', { className: 'row' }, makeNow(waiting()[at]), h('button', { onclick: () => queued({ remove: waiting()[at].id }) }, 'Take out of the queue'))]
    : !p.album.narrowed && need.pictures ? [h('p', { className: 'state-line' }, 'This makes itself once you have narrowed the album down.'), h('div', { className: 'row' }, h('a', { className: 'btn main', href: narrowLink(p) }, 'Narrow down'))]
    : coming(p) ? h('p', { className: 'state-line' }, `Lightroom puts ${films} on the whole album in a moment.`)
    : need.pictures ? [broke ? ending({ state: 'stopped', error: broke.problem, logs: broke.logs }) : ahead().problem ? h('p', { className: 'warn' }, ahead().problem) : filmJob(p, 'whole') && failed(filming) && ending(filming),
      h('p', {}, untried(w) ? `${count(need.pictures, 'picture')} still to make, about ${count(need.mins, 'minute')} in Lightroom.` : `Lightroom could not make ${count(need.pictures, 'picture')}.`),
      readyHere(p, w.photos), h('div', { className: 'row' }, h('button', { className: 'main', onclick: () => enqueue(p, looks) }, untried(w) ? 'Make them' : 'Try those again'))] : null;
  const anything = coming(p) || w.photos.some((x) => x.done.length), side = wholeSide && looks.length > 1, flip = (on) => { wholeSide = on; remember('whole-side', on ? 'on' : 'off'); draw(); };
  show(asks_(p.album.film ? `In ${p.album.film}` : looks.length > 1 ? 'Last film standing' : 'How does it look?', `Your whole album${looks.length > 1 ? ' in each film. Take off the ones you rule out' : ''}. The real edit is yours, in Lightroom.`), box && h('div', { className: 'found' }, box),
    anything && [h('div', { className: 'row tools' }, looks.length > 1 && h('div', { className: 'row', role: 'group', 'aria-label': 'Show' }, h('button', { ariaPressed: String(!side), onclick: () => flip(false) }, 'One film'), h('button', { ariaPressed: String(side), onclick: () => flip(true) }, 'All films')), side ? rowTools() : filmTabs(looks), offSwitch(), h('a', { className: 'btn spare', href: filmLink(p) }, 'Find more films'), news(p).length > 0 && h('a', { className: 'btn', href: missedLink(p) }, `${news(p).length} more from Claude`), !side && h('span', { id: 'wholeuse', className: 'row' })),
      side ? albumRows(p, w) : oneFilm(p, w)], setAside(p, w));
  setWhole(wholeFilm); fit();
}
function oneFilm(p, w) {
  const list = w.photos.map((x) => x.shot), of = new Map(w.photos.map((x) => [x.shot, x]));
  const post = post45(p, list, { key: 'whole', start: wholeAt, draw: (s) => filmStack(of.get(s), w.looks), open: (i) => wholeView(p, i), moved: (i) => { wholeAt = i; document.querySelectorAll('.whole .overview .ph').forEach((b, k) => b.setAttribute('aria-current', String(k === i))); } });
  const box = h('div', { className: 'whole one' }, h('h2', { className: 'kindname' }), post, h('div', { className: 'overview' }, w.photos.map((x, i) => h('button', { className: 'ph', 'aria-label': `Show ${info(x.shot).name}`, 'aria-current': String(i === wholeAt), onclick: () => post.go(i) }, filmStack(x, w.looks, 360)))));
  if (p.album.shape) box.style.setProperty('--post', RATIO[p.album.shape]);
  return box;
}
/** A row for every film, with the whole album from left to right. Each kind of film is together, on its own ground. All rows scroll sideways as one, so each photo stays under itself. */
function albumRows(p, w, kind = '') {
  const row = (l) => {
    const look = S.looks.find((x) => x.id === l), name = lookName(look);
    return h('section', { className: p.album.film === name ? 'using' : '', 'aria-label': name, 'data-look': l }, h('div', { className: 'head' }, h('strong', {}, name), h('span', { className: 'row' }, filmButtons(p, look))),
      h('div', { className: 'along' }, w.photos.map((x, i) => { const s = filmStack(x, [l], 900); s.querySelector('[data-film]:not(.without)').classList.add('stay'); return h('button', { className: 'ph', 'aria-label': `See ${info(x.shot).name} large in ${name}`, onclick: () => wholeView(p, i, l) }, s); })));
  };
  const grpOf = (l) => S.looks.find((x) => x.id === l).grp, kinds = [...new Set(w.looks.map(grpOf))];
  // The films set aside go along with the others, so a photo stays under itself there too.
  const along = () => { markAlong(); for (const x of document.querySelectorAll('.rows')) if (x !== box && Math.abs(x.scrollLeft - box.scrollLeft) > 1) x.scrollTo({ left: box.scrollLeft, behavior: 'instant' }); };
  const box = h('div', { className: `whole rows ${kind}`, tabIndex: 0, role: 'group', 'aria-label': kind ? 'The whole album in each film you set aside' : 'The whole album in each film', 'data-keep': `rows-${kind}${p.id}`, onscroll: along }, kinds.map((g) => h('div', { className: 'family', 'data-kind': g, style: `--ground: ${groundOf(g)}` }, h('h2', { className: 'kindname' }, kindName(g)), w.looks.filter((l) => grpOf(l) === g).map(row))));
  box.style.setProperty('--sum', sumOf(p, w.photos.map((x) => x.shot))); box.style.setProperty('--gaps', w.photos.length - 1); return box;
}
/** How tall the rows are: at the least, all of the album fits the width, unless that makes the photos too small to judge. */
function fitRows() {
  for (const box of document.querySelectorAll('.rows')) fitRow(box, where().page === 'whole' && $('size')?.value || 0);
  markAlong();
}
function fitRow(box, size) {
  if (!box.clientWidth) return; // folded away
  const wide = box.clientWidth - 2 * parseFloat(getComputedStyle(box.firstChild).paddingLeft), all = (wide - 6 * Number(box.style.getPropertyValue('--gaps'))) / Number(box.style.getPropertyValue('--sum')), least = Math.min(Math.max(all, 110), innerHeight * .45), most = Math.max(least, innerHeight * .75);
  box.style.setProperty('--wide', `${wide}px`); box.style.setProperty('--h', `${Math.floor(least + (most - least) * size / 100)}px`);
}
function markAlong() {
  const box = document.querySelector('.rows'), on = $('along'); if (!box || !on) return;
  const far = box.scrollWidth - box.clientWidth;
  on.hidden = far < 2; const [back, next] = on.children; back.disabled = box.scrollLeft < 2; next.disabled = box.scrollLeft > far - 2;
}
const slideRows = (d) => { const box = document.querySelector('.rows'); box.scrollBy({ left: d * box.clientWidth * .8, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }); };
/** The size of the rows, and the way along an album that is wider than the window. */
const rowTools = () => [h('label', { htmlFor: 'size' }, 'Size'), h('input', { type: 'range', id: 'size', min: 0, max: 100, value: remember('album-row') ?? 0, oninput: (e) => { remember('album-row', e.target.value); fitRows(); } }),
  h('span', { id: 'along', className: 'row', hidden: true }, h('button', { 'aria-label': 'Earlier photos', onclick: () => slideRows(-1) }, '←'), h('button', { 'aria-label': 'Later photos', onclick: () => slideRows(1) }, '→'))];
/** One photo as large as the window, in this film. The film can be changed here too, and one you set aside can be held against the others. */
function wholeView(p, at, film = wholeFilm) {
  const more = p.album.whole.looks.includes(film) ? [] : [film]; setWhole(film);
  const box = $('big'), last = p.album.whole.photos.length - 1;
  const step = (d) => { at = Math.max(0, Math.min(last, at + d)); paint(); };
  const paint = () => {
    const w = (album_() ?? p).album.whole;
    box.replaceChildren(h('div', { className: 'fitted' }, filmStack(w.photos[at], [...w.looks, ...more])), h('div', { className: 'row' }, h('button', { onclick: () => step(-1), disabled: at === 0 }, 'Previous'), h('span', {}, `${at + 1} of ${last + 1}`), filmTabs([...w.looks, ...more]), offSwitch(), h('span', { className: 'row' }, h('button', { onclick: () => step(1), disabled: at === last }, 'Next'), h('button', { onclick: () => box.close() }, 'Close'))));
    setWhole(wholeFilm);
  };
  swipes(box, step);
  box.onkeydown = (e) => { if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); };
  box.addEventListener('close', () => { const { looks } = (album_() ?? p).album.whole; if (looks.length && !looks.includes(wholeFilm)) setWhole(looks[0]); document.querySelector('.whole.one .reel')?.scrollTo({ left: at * document.querySelector('.whole.one .reel').clientWidth, behavior: 'instant' }); }, { once: true });
  paint(); box.showModal();
}
// 1, 2, 3 change the film.
addEventListener('keydown', (e) => { const l = where().page === 'whole' && !$('jobs').open && /^[1-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey && album_()?.album.whole.looks[e.key - 1]; if (l) setWhole(l); });

/** Saves what you think. "No" is what Remove says: it takes a theme you haven't picked off the list, and can be undone. */
async function verdict(p, v, note) {
  const was = p.verdict, send = () => post('verdict', { proposal: p.id, verdict: v, note });
  if (v !== 'no' || p.cleared || p.album) { const s = await send(); if (s) { S = s; draw(); } return; }
  const pic = !allAtOnce('themes') && document.querySelector('.theme .thrown'); if (pic) { slideOff(pic); pic.style.visibility = 'hidden'; }
  const ok = await decided(p, send); if (!ok && pic) draw();
  if (ok) themeSaid(`Removed ${p.title}. It's ${allAtOnce('themes') ? 'at the bottom of the page' : 'under "All at once"'}.`, () => { themeNow = p.id; verdict({ ...p, cleared: true }, was, note); });
}

// ---- frame ----
const PAGES = { trips: ['Your trips', trips], home: ['Trip', null], albums: ['Trip', null], setup: ['Set-up', null], read: ['Set-up', readPage], look: ['Set-up', lookPage], places: ['Places', places], mark: ['Mark', marking], ideas: ['Your ideas', ownFirst], themes: ['Themes', themes], album: ['Choose photos', albumPage], narrow: ['Narrow down', narrowPage], films: ['Compare films', filmsPage], missed: ['What about these?', missedPage], shortlist: ['Whole album', () => location.replace(location.hash.replace('#shortlist', '#whole'))], whole: ['Pick the film', wholePage], done: ['Finalized', donePage], review: ['One last look', reviewPage], upload: ['Ready to post', postsPage], finish: ['Ready to post', () => location.replace(link('upload'))], reset: ['Reset', resetPage], boxed: ['All boxed up', boxedPage] };
const SETUP = ['read', 'look', 'places', 'mark', 'ideas'], ALBUM = Object.fromEntries(STEPS.flatMap((s) => s.pages.map((page) => [page, s.id])));
/** Where a trip opens: set-up until that is done, then the first album that waits for you. */
function landing(page) {
  const list = inTurn(), p = list.find((x) => standing(x).kind === 'you') ?? list.find((x) => standing(x).kind !== 'done');
  const undone = setupSteps().find((s) => !s.done);
  if (page === 'setup' || !themesOpen() || !ready() && undone) return link((undone ?? { page: ready() ? 'places' : 'ideas' }).page);
  if (list.length && !begun()) return link('themes');
  return p ? stepLink(p, standing(p).at) : list.length ? link(S.review.done ? 'upload' : 'review') : link('themes');
}

// The side panel. In a wide window it stays until you hide it, and that is remembered. In a narrow one it opens over the page and closes once you choose something.
const narrow = matchMedia('(max-width: 900px)');
// Its page lies under a shade meanwhile, which is the body's own. A press there closes the panel.
addEventListener('click', (e) => { if (e.target === document.body && narrow.matches && drawer) fold(true); });
let drawer = false;
const tight = matchMedia('(max-width: 1240px)'); // no room for the trip and the chat beside the page: the chat takes the trip's place
const folded = () => shut() || (narrow.matches ? !drawer : remember('panel') === 'off' || tight.matches && chatting());
function fold(away) { if (!away && tight.matches && chatting()) remember('chat', 'off'); if (narrow.matches) drawer = !away; else remember('panel', away ? 'off' : 'on'); const at = document.querySelector('.tools') ? filmAt() : null; frameUp(); fit(); goToFilm(at); (away ? $('unfold') : $('fold'))?.focus({ preventScroll: true }); }
narrow.addEventListener('change', () => { drawer = false; if (S || where().page === 'trips') { frameUp(); fit(); } });

const albumItem = (p) => { const x = standing(p), at = stepAt(x.at), page = where(), on = ALBUM[page.page] && page.id === p.id, cover = p.album.shots[0] ?? p.examples[0] ?? p.members[0]; return h('li', { className: `item ${x.kind}`, 'data-album': p.id }, h('a', { href: stepLink(p, x.at), 'aria-current': on ? 'true' : null }, cover ? img(cover, 360, '') : h('span', { className: 'nocover' }), h('span', {}, h('strong', {}, p.title), h('span', { className: 'say', 'data-say': p.id }, x.say),
  h('span', { className: 'pips', role: 'img', 'aria-label': x.kind === 'done' ? 'Finished' : `Step ${at + 1} of ${STEPS.length}, ${STEPS[at].t.toLowerCase()}` }, STEPS.map((_, i) => h('i', { className: i < at || x.kind === 'done' ? 'past' : i === at ? 'now' : '' })))))); };
/** The last look in the panel: your feed, and then each album with the ideas it has left. */
function lookItems() {
  const { order, list } = lookedOver(), { page, id } = where(), at = page === 'review' && (list.find((y) => y.p.id === id)?.p.id ?? 0), item = (to, kind, pic, title, say) => h('li', { className: `item ${kind}` }, h('a', { href: deckLink(to), 'aria-current': at === to ? 'true' : null }, pic, h('span', {}, h('strong', {}, title), say && h('span', { className: 'say' }, say))));
  const cover = (p) => (p.album.shots.length ? img(p.album.shots[0], 360, '') : h('span', { className: 'nocover' }));
  return h('ul', { className: 'items looks' }, item(0, '', h('span', { className: 'nocover minifeed' }, order.slice(0, 9).reverse().map(cover)), 'The feed', 'All together'),
    list.map((y) => item(y.p.id, y.look ? 'work' : toSort(y).length ? 'you' : '', cover(y.p), y.p.title, lookWords(y))));
}
// Albums change places as they get further, but never under your pointer, or while you go through them with the keyboard: then the list keeps its order until you leave it.
let onAlbums = false, shown = [];
const isSteady = () => onAlbums || !!document.activeElement?.matches('#side .albums :focus-visible');
function panelOrder() {
  const list = inTurn(), was = isSteady() ? shown.map((id) => list.find((p) => p.id === id)) : [], keep = was.length === list.length && was.every(Boolean);
  if (!keep) shown = list.map((p) => p.id);
  return keep ? was : list;
}
const places_ = () => new Map([...document.querySelectorAll('#side .albums .item')].map((x) => [x.dataset.album, x.offsetTop]));
/** Shows where each album went, from where it was. */
function glide(was) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const [id, top] of places_()) if (was.has(id) && was.get(id) !== top) document.querySelector(`#side .item[data-album="${id}"]`).animate([{ transform: `translateY(${was.get(id) - top}px)` }, { transform: 'none' }], { duration: 280, easing: 'ease-out' });
}
/** Puts the list in its order once you have left it. Only the albums move, so what you went on to press stays. */
function settleAlbums() {
  const box = document.querySelector('#side .albums'), old = shown.join(); if (!box || isSteady()) return;
  const was = places_(), order = panelOrder(); if (shown.join() === old) return;
  box.append(...order.map((p) => box.querySelector(`[data-album="${p.id}"]`)).filter(Boolean)); glide(was);
}
$('side').addEventListener('pointerover', (e) => { const was = onAlbums; onAlbums = !!e.target.closest('.albums'); if (was && !onAlbums) settleAlbums(); });
$('side').addEventListener('pointerleave', () => { if (onAlbums) { onAlbums = false; settleAlbums(); } });
$('side').addEventListener('focusout', (e) => { if (e.relatedTarget && e.target.closest('.albums') && !e.relatedTarget.closest('.albums')) setTimeout(settleAlbums); });

/** The trip from start to end, the same on every page: where you are in it, and a way to every part. A part opens into its steps while you are in it. Albums stay listed until every one is finalized, and then the last look takes over until you have been through it. */
function tripFlow(page) {
  const list = inTurn(), on = SETUP.includes(page) ? 1 : page === 'themes' ? 2 : ALBUM[page] ? 3 : page === 'review' ? 4 : page === 'upload' ? 5 : 0, sent = posts_(), copyOut = sent.filter((p) => sending(p).kind === 'you').length, busy = sent.some((p) => sending(p).kind === 'work'), steps = setupSteps(), at = steps.find((s) => !s.done), yours = list.filter((p) => standing(p).kind === 'you').length, making = list.some((p) => ['work', 'queued'].includes(standing(p).kind)), over = list.filter((p) => standing(p).kind === 'done').length, go = begun();
  const more = S.picker.proposals.filter((p) => !p.cleared && !p.album && (p.passed || p.own || p.axis === 'asked')).length;
  // Claude's own themes stay out of sight until yours are written. Then Themes opens with yours, and says how Claude's are coming along.
  const suits = S.gate.hidden && written(), looking = suits && searching(), stuck = suits && !looking && !waitsHere('suggest') && (S.search.held || searchNeeds() || S.costs.problem), first = list.find((p) => standing(p).kind === 'you') ?? list[0];
  const mine = S.picker.proposals.filter((p) => p.own && p.gathered && !p.cleared && !p.album).length;
  const themesSay = suits && mine && !stuck ? `${mine} to go through, Claude's to come` : looking ? 'Claude is hunting for its own' : S.search.held && stuck ? "Claude's search has stopped" : stuck ? 'After places and marks' : suits ? "Claude's own are next" : !ready() ? 'After set-up' : list.length ? `${list.length} shortlisted${more ? `, ${more} left` : ''}` : more ? `${more} to go through` : 'Write your own, or ask for more';
  // Where you can go on to from here: the next step that has something for you. Its number pulses. Only ever one, so it stays a hint, and never the one you are on.
  const all = list.length > 0 && over === list.length, toUpload = all && copyOut, sorted = sent.length > 0 && !copyOut && !busy && all;
  // Claude's last look holds nothing up. Its number pulses once there is something to read, and uploading is the way on when it is read or didn't work out.
  const last = S.review, eyes = eyesOn(), read = !!last.result && !last.done && !eyes, blind = !last.result && (queue.asked?.spent || waitsHere('review')?.problem || job?.trip === S.trip.id && job.step === 'review' && failed());
  const open = [at && !at.work && !waitsHere({ read: 'prepare', look: 'look' }[at.page]) && !ready() && 1, themesOpen() && !S.shortlisted && (mine || more && ready() || stuck) && 2, list.length && (go ? yours : themesOpen()) && 3, all && read && 4, toUpload && (last.done || blind) && 5].filter((n) => n && n !== on), next = open.find((n) => n > on) ?? open[0];
  const stage = (n, t, href, say, { done, kind = '', go, quiet } = {}, inside) => {
    const words = [h('span', { className: 'num', 'aria-hidden': 'true' }, done ? '✓' : n), h('span', {}, h('strong', {}, t), h('span', { className: 'say' }, say))];
    return h('li', { className: `stage ${done ? 'done' : ''} ${kind || (n === next ? 'yours' : '')} ${n === next ? 'next' : ''} ${quiet ? 'ahead' : ''}` }, href ? h('a', { href, onclick: go && ((e) => { e.preventDefault(); go(); }), 'aria-current': on === n ? (inside ? 'true' : 'page') : null }, words) : h('span', { className: 'shut' }, words), inside);
  };
  const sub = (s) => h('li', { className: s.work ? 'work' : s === at ? 'you' : '' }, h('a', { href: link(s.page), 'aria-current': s.page === page ? 'page' : null }, h('span', { 'aria-hidden': 'true' }, s.done ? '✓' : ''), h('span', {}, s.t, !s.done && h('span', { className: 'say' }, s.say))));
  const flow = h('ol', { className: 'flow', 'aria-label': 'This trip, step by step' },
    stage(1, 'Set-up', link('setup'), !at || ready() ? 'Photos, places and marks' : 'Once per trip', { done: ready() || !at }, (on === 1 || !ready() && at) && h('ul', { className: 'subs' }, steps.filter((s) => s.page !== 'ideas' || !ready()).map(sub))),
    stage(2, 'Themes', themesOpen() && link('themes'), themesSay, { done: themesOpen() && S.shortlisted, kind: stuck || (ready() || mine) && !S.shortlisted ? 'yours' : looking ? 'back' : '' }),
    stage(3, 'Albums', first && stepLink(first, standing(first).at), !list.length ? 'After your shortlist' : !go ? `${list.length} to go through next` : `${over} of ${list.length} done${yours ? `, ${yours} waiting for you` : ''}`, { done: S.shortlisted && over > 0 && over === list.length, kind: !go ? '' : yours ? 'yours' : making ? 'work' : '', go: !go && themesOpen() && toAlbums }, go && list.length > 0 && (on === 3 || !all) && h('ul', { className: 'items albums' }, panelOrder().map(albumItem))),
    stage(4, 'Last look', (list.some((p) => p.album.final) || last.result) && link('review'), eyes ? running() && job.step === 'review' && job.album || S.review.trying?.only || waitsHere('review')?.album ? 'Claude is looking at one again' : 'Claude is going over your albums' : last.result ? last.open ? `${count(last.open, 'idea')} from Claude` : last.done ? 'Claude has been over them' : 'Good to go, says Claude' : all && blind ? 'It stopped. Try again, or skip it' : all ? 'It starts by itself' : 'Once every album is finalized', { done: last.done && !eyes, kind: eyes ? (S.review.trying ? S.review.trying.early : running() && job.step === 'review' && job.early) ? 'back' : 'work' : read && all ? 'yours' : '', quiet: !last.result && !all }, last.result && (on === 4 || on !== 3 && all && !last.done) && lookItems()),
    stage(5, 'Post', link('upload'), busy ? 'Copying to folders' : copyOut ? `${copyOut} to copy to ${copyOut > 1 ? 'folders' : 'a folder'}` : sent.length ? `${count(sent.length, 'album')} in ${sent.length > 1 ? 'their folders' : 'its folder'}` : 'Once an album is finalized', { done: sorted, kind: busy ? 'work' : copyOut ? 'yours' : '', quiet: !sent.length }));
  flow.style.setProperty('--beat', `-${Date.now() % 2400}ms`); // the panel is drawn again often, and the pulse carries on where it was
  flow.style.setProperty('--albums', list.length);
  return flow;
}

// ---- status ----
// One place that says what the tool is doing. The panel has it in short: one line for what you asked for, one for the background. "All jobs" opens the rest over the page.
/** What can't go on until this step ends. Said on every one, also when that is nothing. */
function waitsFor(j) {
  const here = where().page !== 'trips' && j.trip === S.trip.id;
  if (j.step === 'prepare') return here && S.done.look ? "Claude's steps and new film previews wait for this." : 'The rest of this trip waits for this.';
  if (j.step === 'look') return here && S.done.look ? "Claude's other steps wait for this." : 'Checking the places and finding themes wait for this.';
  if (j.step === 'suggest') return "Only Claude's themes wait for this.";
  if (j.step === 'gather') return "Only this theme's photos wait for it.";
  if (j.step === 'advise') return 'Nothing waits for this. If you missed a good one, you hear about it when you compare your shortlist.';
  if (j.step === 'steer') return 'Only the new themes wait for this.';
  if (j.step === 'review' && j.album) return 'Its ideas change once this is done. Nothing else waits for it.';
  if (j.step === 'review') return 'Nothing waits for this. You can post whenever you like.';
  if (j.kind === 'ideas') return picksWait(j) ? "Claude's last look goes on once it has seen these." : 'Nothing waits for this.';
  if (j.step === 'films') return j.kind === 'whole' ? 'Only the whole-album pictures of this album wait for it.' : "Only this album's film previews wait for it.";
  if (ALONE.includes(j.step)) return 'Leave the rest of this trip until this has finished.';
  return 'Nothing waits for this.';
}
const carryOn = (j) => (j.step === 'look' && !(where().page !== 'trips' && S.done.look) ? ' You can already mark photos.' : '');
const toJob = (j) => (j.step === 'review' && j.album ? `#review/${j.trip}/${j.album}` : j.step === 'advise' ? `#films/${j.trip}/${j.album}` : j.step === 'films' ? toFilms(j) : j.step === 'export' ? link('upload', j.trip) : j.trip === null ? '#trips' : link({ prepare: 'read', look: 'look', suggest: 'ideas', review: 'review', finish: 'upload', reset: 'reset' }[j.step] ?? 'themes', j.trip));
/** What a step is for. It leads to its page, and is only text on that page: a trip still being read has no page of its own, only the start page. */
const aboutLink = (j, text) => { const to = toJob(j); return (to === '#trips' ? where().page === 'trips' : to === location.hash) ? h('span', { className: 'about' }, text) : h('a', { className: 'about', href: to }, text); };
const small = (label, onclick, about) => h('button', { className: 'small', onclick, 'aria-label': about ?? null }, label);
const titleOf = (j) => (j.step === 'export' ? (j.album ? 'Copying an album to its folder' : 'Copying albums to their folders') : j.kind === 'ideas' ? "Trying Claude's picks in your film" : j.step === 'films' && j.kind === 'whole' ? 'Making the whole album in film' : j.step === 'suggest' ? 'Claude is finding themes' : j.step === 'gather' ? 'Claude is finding photos' : j.step === 'steer' ? 'Claude is finding more themes' : j.step === 'advise' ? 'Claude is looking at your films' : doingNow(j));

// How long things take. Lightroom's speed is known from what it did before; any other stage is timed as it goes.
const span = (mins) => (mins < 90 ? count(mins, 'minute') : `${Math.round(mins / 30) / 2} hours`);
const PUT = 'put the films on the photos', toMins = (secs) => Math.max(1, Math.round(secs / 60)), filmPace = () => queue.secs ?? { picture: .63, photo: 3 };
/** Seconds left in the stage that is running, or null while there is nothing to go by. */
function secsLeft(j) {
  if (!live(j) || !j.total) return null;
  const did = j.done - j.from, took = (Date.now() - j.since) / 1000, left = j.total - j.done, seen = did >= 3 && took >= 8 ? left * took / did : null, pace = filmPace();
  if (j.step !== 'films') return seen;
  if (j.stage === PUT) return seen ?? left * pace.picture * (j.kind === 'whole' ? 1 : j.photos ?? 3);
  return j.stage === 'get the photos ready' ? left * pace.photo + j.total * pace.picture * (j.kind === 'whole' ? j.looks?.length ?? 1 : queue.looks ?? 0) : null;
}
const leftOf = (j) => { const s = secsLeft(j); return s === null ? '' : span(toMins(s)); };
/** Seconds an album in the queue takes. What is made of it already, here or before another went first, is left out. */
function secsFor(q) {
  const pace = filmPace(), v = albumFor(q)?.previews, shots = q.photos ?? 3;
  if (q.togo) return q.togo * pace.picture * (q.kind === 'whole' ? 1 : shots);
  if (q.kind === 'three' && v?.photos.length) return v.photos.reduce((n, x) => n + (S.looks.length - x.done.length) * pace.picture + (x.ready ? 0 : pace.photo), 0);
  return shots * pace.picture * (q.kind === 'whole' ? q.looks.length : queue.looks ?? 0);
}

// Every job is worked out once, as plain values, so the panel and the overlay always say the same.
// of: which one it is; kind: on (you asked for it), back (background), calm (waiting) or you (your turn); on: it is running now.
/** The album a job is for, when it belongs to the trip on show. */
const albumFor = (j) => (where().page !== 'trips' && j.trip === S.trip.id && S.picker.proposals.find((p) => p.id === j.album)?.album) || null;
function jobOf(j) {
  const theme = themeOf(j), stage = theme ? '' : stageOf(j), here = where().page !== 'trips' && j.trip === S.trip.id, about = j.title || theme || (here ? '' : j.name);
  return { of: j.step === 'export' ? 'copy' : j.step === 'films' ? 'films' : 'job', kind: j.early && !picksAsked(j) ? 'back' : 'on', on: true, job: j, title: titleOf(j), about: about ? () => aboutLink(j, about) : null, bar: j, left: leftOf(j),
    far: !j.total ? stage : COUNTS[j.stage] || !stage ? howFar(j) : `${stage}: ${howFar(j)}`, short: j.step === 'films' && j.stage === PUT ? howFar(j, true) : undefined, say: j.step === 'films' && queue.yielding ? `Pausing, so ${waiting()[0]?.title ?? 'another album'} can go first. It carries on after.` : waitsFor(j) + carryOn(j), actions: () => [j.step !== 'export' && small('Stop', () => stop(j), `Stop: ${titleOf(j)}`)] };
}
/** A step of Claude's that stopped by itself. You may have been away when it did. */
function stoppedJob(j) {
  if (live(j) || where().page === 'trips' || j?.trip !== S.trip.id || j.step === 'suggest' && S.search.held || !['paused', 'stopped'].includes(j.state)) return null;
  return { of: 'ended', kind: 'you', title: `${titleOf(j)}: ${j.state === 'paused' ? 'paused' : 'stopped'}`, say: j.state === 'paused' ? "Your Claude plan's allowance is used up for now." : 'It ended before it was done. Finished work is kept.', warn: j.step === 'advise' && j.state === 'stopped' && j.error, actions: () => [j.step === 'advise' ? small('Try again', () => start('advise')) : h('a', { className: 'btn small', href: toJob(j) }, 'See why, and try again')] };
}
const heldSays = (x) => (x.state === 'paused' ? "Your Claude plan's allowance is used up for now." : x.state === 'stopped' ? 'It ended before it was done. Finished work is kept.' : 'You stopped it. Finished work is kept.');
/** Claude's own first search for themes, after it stopped, or while it waits for its turn. */
const heldJob = () => { const x = where().page !== 'trips' && S.search.held; return x && { of: 'held', kind: 'you', title: `Claude's own themes: ${x.state === 'paused' ? 'paused' : 'stopped'}`, say: heldSays(x), actions: () => [small('Carry on', () => start('suggest'))] }; };
const aloneJob = (a) => ({ of: `alone-${a.trip}`, kind: 'calm', title: "Claude's own themes: waiting", about: () => tripName(a), say: busy_() ? `It starts by itself once ${onceDone()}.` : queue.asked.spent ? "Your Claude plan's allowance is used up for now." : '', actions: () => [queue.asked.spent && !running() && small('Start now', () => start('suggest', ofTrip(a.trip)))] });
/** The start page has no trip of its own, so what is pressed there says which one it means. */
const ofTrip = (trip) => (where().page === 'trips' ? { trip } : {}), tripName = (r) => where().page === 'trips' && h('a', { className: 'about', href: link('home', r.trip) }, r.name);
const getReady = (on, label) => small(label, () => post('ready', { on, ...ofTrip(queue.ready.trip) }).then((s) => { if (s) { queue = s.queue; follow(); draw(); } }));
/** Lightroom getting the trip's photos ready for films. Only film previews wait for this. */
function readyJob(r) {
  const of = 'ready', far = `${r.done} of ${r.total} photos`, bar = r;
  if (r.state === 'off') return { of, kind: 'calm', title: 'Films not ready yet', say: 'Get the photos ready in the background, and film previews start right away.', actions: () => [getReady(true, `Start, about ${span(r.mins)}`)] };
  if (r.state === 'stopped') return { of, kind: 'you', title: 'Getting photos ready: stopped', bar, far, warn: r.problem, actions: () => [getReady(true, 'Try again')] };
  if (r.state === 'paused') return { of, kind: 'calm', title: 'Getting photos ready: paused', bar, far, say: 'Only film previews need this.', actions: () => [getReady(true, 'Carry on')] };
  const waits = r.state === 'waiting', why = making_() ? `Waiting while ${filming.early ? '' : 'your '}film previews are made.` : queue.held ? 'Waiting until Lightroom can be opened.' : r.other ? `Waiting while Lightroom gets ${r.other} ready.` : 'Starting.';
  return { of, kind: 'back', on: !waits, title: 'Getting photos ready for films', about: () => tripName(r), bar, far, left: r.problem || waits ? '' : span(r.mins), warn: r.problem && `${r.problem} It tries again by itself.`, say: r.problem ? '' : waits ? why : 'Only film previews need this.', actions: () => [getReady(false, 'Pause')] };
}
/** The other shots of near-identical photos. They come last, and hardly anything needs them. */
function spareJob({ spares: s, problem }) {
  const of = 'spares', kind = 'calm', far = `${s.done} of ${s.total} spare photos`, bar = s;
  if (s.state === 'stopped') return { of, kind, title: 'Spare photos: stopped', bar, far, warn: problem, say: 'Film previews work without them.', actions: () => [getReady(true, 'Try again')] };
  if (s.state === 'paused') return { of, kind, title: 'Spare photos: paused', bar, far, say: 'Film previews work without them.', actions: () => [getReady(true, 'Carry on')] };
  if (s.state === 'waiting') return { of, kind, title: 'Spare photos: waiting', far, actions: () => [getReady(false, 'Pause')] };
  return { of, kind: 'back', on: true, title: 'Getting spare photos ready', bar, far, left: span(s.mins), say: 'The other shots of your lookalikes. Nothing waits for them, unless you swap one into an album.', actions: () => [getReady(false, 'Pause')] };
}
/** Whether Claude is waiting for these to go on with its last look, and whether you asked for that look. Then this is no background work to you. */
const picksWait = (j) => where().page !== 'trips' && j.trip === S.trip.id && !!S.review.trying, picksAsked = (j) => !!j && j.kind === 'ideas' && picksWait(j) && !S.review.trying.early;
/** Film previews for the themes you picked, made before you ask for them. */
function earlyJob() {
  const { items, problem } = ahead(), j = early_() && !picksAsked(filming) ? filming : null, next = waiting()[0], one = items[0], also = j ? items : items.slice(1);
  if (!j && !one) return null;
  const picks = (x) => x.kind === 'ideas';
  const whole = (x) => x.kind === 'whole', name = (x) => h('a', { className: 'about', href: toFilms(x) }, x.title), after = (s) => { if (s) { queue = s.queue; filming = s.filming; follow(); draw(); } };
  const now = (x) => !picks(x) && small('Make now', () => start('films', { album: x.album, trip: x.trip, looks: whole(x) ? x.looks : undefined }), `Make film previews for ${x.title} now`), skip = (x) => small('Skip', () => post('early', { leave: x.album, whole: whole(x), ideas: picks(x), trip: x.trip }).then(after), `Skip film previews for ${x.title}`);
  const list = also.length === 0 ? null : (() => h('details', { open: earlyOpen, ontoggle: (e) => { earlyOpen = e.target.open; } }, h('summary', {}, `${count(also.length, 'more album')} after it`), h('ol', {}, also.map((x) => h('li', { 'data-of': `${x.album}-${x.kind}` }, name(x), h('div', { className: 'acts' }, now(x), skip(x)))))));
  if (j) return { ...jobOf(j), of: 'early', title: whole(j) ? 'Putting your shortlist on the whole album' : picks(j) ? "Trying Claude's picks in your film" : 'Making film previews ahead of time', about: () => name(j), list, say: next && !queue.held ? `Pausing, so ${next.title} can go first. It carries on after.` : waitsFor(j) };
  if (problem) return { of: 'early', kind: 'you', title: 'Film previews: stopped', about: () => name(one), list, warn: problem, actions: () => [small('Try again', () => post('early', ofTrip(one.trip)).then(after))] };
  return { of: 'early', kind: 'calm', title: whole(one) ? 'Your shortlist on the whole album: waiting' : picks(one) ? "Claude's picks in your film: waiting" : 'Film previews ahead of time: waiting', about: () => name(one), list, say: queue.held ? 'Waiting until Lightroom can be opened.' : asked_() || picks(one) ? 'Waiting while what you asked for is made.' : 'It starts by itself once you have stopped choosing photos for a minute.', actions: () => [now(one), skip(one)] };
}
const writingJob = (x) => ({ of: `post-${x.album}`, kind: 'on', on: true, title: 'Claude is drafting a post', about: () => h('a', { className: 'about', href: link('upload', x.trip) }, x.title), say: 'Nothing waits for this.' });
let earlyOpen = false;
/** Everything there is to say: what you asked for that runs, what needs you, what waits, and the background, with what runs there first. */
function allJobs() {
  const r = queue.ready, now = [...[(!early_() || picksAsked(filming)) && filming, busy_() && job, copy].filter(live).map(jobOf), ...(queue.writing ?? []).map(writingJob)];
  const back = [running() && job.early && jobOf(job), earlyJob(), r && r.state !== 'done' && readyJob(r), r?.other && r.state === 'done' && { of: 'other', kind: 'back', on: true, title: 'Getting another trip ready', say: `Lightroom is working on ${r.other}. Nothing here waits for it.` }, r?.state === 'done' && r.spares && r.spares.state !== 'done' && spareJob(r), queue.tidying && { of: 'tidy', kind: 'back', on: true, title: 'Tidying up in Lightroom', say: 'It takes out the copies it worked on. Your own photos and catalog stay as they are.' }, ...(queue.asked?.alone ?? []).map(aloneJob)].filter(Boolean);
  const stuck = [queue.held && waiting().length > 0 && { of: 'lightroom', kind: 'you', title: 'Lightroom needs you', warn: queue.held, actions: () => [small('Try again', () => queued(ofTrip(waiting()[0].trip)))] },
    ...queue.items.filter((q) => q.problem && !making(q)).map((q) => ({ of: `film-${q.id}`, kind: 'you', title: `${q.kind === 'whole' ? 'Whole album' : 'Film previews'}: stopped`, about: () => h('a', { className: 'about', href: toFilms(q) }, q.title), warn: q.problem, actions: () => [small('Try again', () => start('films', { album: q.album, trip: q.trip, looks: q.kind === 'whole' ? q.looks : undefined }), `Try ${q.title} again`), small('Take out', () => queued({ remove: q.id, ...ofTrip(q.trip) }), `Take ${q.title} out of the queue`)] })),
    stoppedJob(job), heldJob(), ...asked().filter((q) => q.problem).map((q) => ({ of: `asked-${q.id}`, kind: 'you', title: `${WAITS[q.step]}: stopped`, about: askedFor(q), warn: q.problem, actions: () => waitingButtons(q, 'small') }))].filter(Boolean);
  // What stopped in the background is your turn too, and stays where it belongs.
  return { now, stuck, back: back.sort((a, b) => !!b.on - !!a.on), films: waiting(), claude: asked().filter((q) => !q.problem), ready: r?.state === 'done' ? r : null, needs: stuck.length + back.filter((x) => x.kind === 'you').length };
}
/** What a waiting step of Claude's is for. */
function askedFor(q) { const here = where().page !== 'trips' && q.trip === S.trip.id, text = [!here && q.name, q.about.length > 0 && `${q.about[0]}${q.about.length > 1 ? `, and ${q.about.length - 1} more` : ''}`].filter(Boolean).join(': '); return text ? () => aboutLink(q, text) : null; }
const meter = (x) => x.bar && h('progress', { ...(x.bar.total ? { max: x.bar.total, value: x.bar.done } : {}), 'aria-label': x.title });

/** The status in short, always there: what you asked for, what goes on in the background, and in small signs how much waits. */
function statusBox() {
  const { now, stuck, back, films, claude, ready, needs } = allJobs(), waits = films.length + claude.length, one = now[0] ?? stuck[0], under = back[0], more = now.length - 1;
  const line = (x, more) => h('div', { className: `line ${x.kind}`, 'data-of': x.of }, h('div', { className: 'top' }, h('strong', {}, x.title), more > 0 && h('span', { className: 'plus', title: `${more} more running` }, `+${more}`)), x.about?.(), meter(x), x.far && h('div', { className: 'top small' }, h('span', { className: 'far' }, x.short ?? x.far), h('span', { className: 'left' }, x.left ? `${x.left.replace(/ minutes?/, ' min')} left` : x.on || !x.bar ? '' : x.kind === 'back' ? 'Waiting' : '')));
  return h('section', { id: 'status', 'aria-label': 'Status' }, one && line(one, more), under && line(under, 0),
    !one && !under && h('p', { className: 'line idle', 'data-of': 'idle' }, waits ? 'Starting the next one.' : 'Nothing is running.'),
    h('button', { id: 'alljobs', type: 'button', 'aria-haspopup': 'dialog', onclick: openJobs, 'aria-label': `All jobs${waits ? `, ${waits} waiting` : ''}${needs ? `, ${needs} stopped` : ''}${ready ? ', films ready' : ''}` },
      h('span', { className: 'signs' }, waits > 0 && h('span', { className: 'waits', title: `${waits} waiting` }, h('i', {}), waits), needs > 0 && h('span', { className: 'needs', title: `${needs} stopped` }, h('i', {}, '!'), needs), ready && h('span', { className: 'isready' }, '✓ Films ready')), h('span', { className: 'open' }, 'All jobs')));
}

// ---- all jobs ----
// Everything that runs or waits, over the page you are on. Closing it leaves you where you were.
/** The pictures a job works on, for its strip of film. Empty for a trip that isn't on show. */
function framesOf(j, most) {
  if (where().page === 'trips') return (T.trips.find((t) => t.id === j.trip)?.covers ?? []).slice(0, most).map((id) => frameSrc(id, 360));
  if (j.trip !== S.trip.id) return [];
  const a = albumFor(j), v = a?.previews.photos ?? [], all = Object.keys(S.picker.shots).map(Number), known = (list) => (list ?? []).filter((s) => S.picker.shots[s]);
  const shots = !j.album ? all.filter((_, i) => i % Math.max(1, Math.floor(all.length / most)) === 0) : j.kind === 'three' ? (known(j.shots).length ? known(j.shots) : v.map((x) => x.shot)) : known(a?.shots);
  return shots.slice(0, most).map((s) => src(s));
}
/** The running job as a strip of film: negatives, that turn into pictures as far as it has got. */
const FRAMES = 6;
function strip(x) {
  const pics = framesOf(x.job, FRAMES); if (!pics.length) return meter(x);
  const all = Array.from({ length: FRAMES }, (_, i) => pics[i % pics.length]), row = (name) => h('span', { className: name }, all.map((s, i) => h('img', { src: s, alt: '', 'data-of': `${i}${s}` }))), far = x.bar.total ? x.bar.done / x.bar.total : 0;
  return h('div', { className: 'filmstrip', role: 'progressbar', 'aria-label': x.title, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.floor(far * 100), style: `--far: ${(far * 100).toFixed(1)}%` }, row('negative'), row('positive'));
}
const numbers = (x) => (x.far || x.left) && h('p', { className: 'numbers' }, h('span', { className: 'far' }, x.far), x.left && h('span', { className: 'left' }, `About ${x.left} left`));
const jobCard = (x, how) => h('article', { className: `job ${x.kind}`, 'data-of': x.of }, h('div', { className: 'head' }, h('div', {}, h('h3', {}, x.title), x.about?.()), h('div', { className: 'acts' }, x.actions?.())), how?.(x), numbers(x), x.warn && h('p', { className: 'warn' }, x.warn), x.say && h('p', { className: 'say' }, x.say), x.list?.());
/** The albums Lightroom takes next. Each says when it should be ready, so moving one shows what that does. */
function filmQueue(list) {
  let secs = asked_() ? secsLeft(filming) : 0;
  return h('section', { className: 'next', 'data-of': 'queue' }, h('div', { className: 'head' }, h('h2', {}, 'Up next in Lightroom'), asked_() && small('Stop, and empty the queue', () => stop(filming, true))),
    h('ol', { className: 'turns' }, list.map((q, i) => {
      const own = secsFor(q), pics = framesOf(q, 3); secs = secs === null || !own ? null : secs + own;
      return h('li', { 'data-of': q.id }, h('span', { className: 'nr', 'aria-hidden': 'true' }, i + 1), h('span', { className: 'trio', 'aria-hidden': 'true' }, pics.map((s, n) => h('img', { src: s, alt: '', 'data-of': `${n}${s}` }))),
        h('div', { className: 'what' }, h('a', { href: toFilms(q) }, q.title), h('span', { className: 'small quiet' }, `${q.kind === 'whole' ? `Whole album in ${count(q.looks.length, 'film')}` : 'Film previews'}${q.togo ? `. Paused, ${count(q.togo, q.kind === 'whole' ? 'picture' : 'film')} to go` : ''}`), secs !== null && !queue.held && h('span', { className: 'small quiet' }, `Ready in about ${span(toMins(secs))}`)),
        h('div', { className: 'acts' }, list.length > 1 && h('span', { className: 'arrows' }, [['up', '↑', !i], ['down', '↓', i === list.length - 1]].map(([to, sign, disabled]) => h('button', { 'data-turn': to, disabled, 'aria-label': `Move ${q.title} ${to}`, title: `Move ${to}`, onclick: () => turn(q, to) }, sign))),
          !queue.held && !queue.yielding && h('button', { className: 'small', 'data-turn': 'now', 'aria-label': `Make ${q.title} now`, onclick: () => turn(q, 'now') }, 'Make now'), small('Take out', () => queued({ remove: q.id, ...ofTrip(q.trip) }), `Take ${q.title} out of the queue`)));
    })));
}
/** Claude's steps that wait. They run in the order you asked for them. */
const claudeQueue = (list) => h('section', { className: 'next', 'data-of': 'asked' }, h('div', { className: 'head' }, h('h2', {}, 'Up next for Claude')),
  h('ol', { className: 'turns plain' }, list.map((q, i) => h('li', { 'data-of': `asked-${q.id}` }, h('span', { className: 'nr', 'aria-hidden': 'true' }, i + 1), h('div', { className: 'what' }, h('strong', {}, WAITS[q.step]), askedFor(q)?.(), h('span', { className: 'small quiet' }, waitingWords(q))), h('div', { className: 'acts' }, waitingButtons(q, 'small'))))));
function jobsSheet() {
  const { now, stuck, back, films, claude, ready } = allJobs(), waits = films.length + claude.length, bad = ready?.bad ?? 0;
  const secs = [asked_() ? secsLeft(filming) : 0, ...films.map((q) => secsFor(q) || null)], total = (asked_() || films.length) && !queue.held && secs.every((x) => x !== null) ? secs.reduce((a, b) => a + b, 0) : 0;
  const sum = !now.length && !waits ? (stuck.length ? 'Something needs you.' : back.some((x) => x.on) ? 'Nothing of yours is waiting. The background work goes on.' : 'All quiet in here.') : `${now.length ? `${now.length} on the go` : 'Nothing on the go'}${waits ? `, ${waits} waiting` : ''}.${total ? ` Your films are done in about ${span(toMins(total))}.` : ''}`;
  return h('div', { className: 'sheet' }, h('header', {}, h('div', {}, h('h1', { id: 'jobshead' }, 'In the darkroom'), h('p', {}, sum)), h('button', { id: 'jobsclose', onclick: () => $('jobs').close() }, 'Close')),
    h('div', { className: 'mine' }, stuck.map((x) => jobCard(x)), now.map((x, i) => jobCard(x, i || !x.job ? meter : strip)), !now.length && !stuck.length && h('p', { className: 'rest', 'data-of': 'rest' }, waits ? 'Starting the next one.' : 'Nothing on. Shortlist something, and it turns up here.'), films.length > 0 && filmQueue(films), claude.length > 0 && claudeQueue(claude)),
    h('aside', { 'aria-label': 'In the background' }, h('h2', {}, 'In the background'), h('p', { className: 'small quiet' }, 'What you ask for always goes first.'),
      ready && h('div', { className: 'filmsready', 'data-of': 'done' }, h('strong', {}, '✓ Films ready'), tripName(ready), h('p', { className: 'small' }, bad ? `${ready.done} photos are ready. ${count(bad, 'photo')} could not be, and ${bad === 1 ? 'is' : 'are'} tried again when you use ${bad === 1 ? 'it' : 'them'}.` : 'Every photo is ready, so film previews start right away.')),
      back.map((x) => jobCard(x, meter)), !back.length && !ready && h('p', { className: 'small quiet', 'data-of': 'none' }, 'Nothing right now.')));
}
/** Opens it. The page behind stays put, and gets the focus back when it closes. */
function openJobs() { const box = $('jobs'); if (box.open) return; box.replaceChildren(jobsSheet()); box.showModal(); $('jobsclose').focus(); }
/** Draws it again in place. What you were pressing keeps the focus, also when it moved to another row. */
function paintJobs() {
  const box = $('jobs'); if (!box.open) return;
  const on = document.activeElement, key = (x) => `${x.closest('[data-of]')?.dataset.of} ${x.getAttribute('aria-label') ?? x.textContent}`, was = box.contains(on) && key(on), at = box.scrollTop;
  sync(box.querySelector('.sheet'), jobsSheet()); box.scrollTop = at;
  if (was && !box.contains(document.activeElement)) ([...box.querySelectorAll('a, button, summary')].find((x) => key(x) === was && !x.disabled) ?? $('jobsclose')).focus({ preventScroll: true });
}
$('jobs').addEventListener('click', (e) => { if (e.target === $('jobs') || e.target.closest('a')) $('jobs').close(); }); // beside the sheet, or on to another page
$('jobs').addEventListener('close', () => { document.body.append($('toast')); ($('alljobs') ?? $('jobsay'))?.focus({ preventScroll: true }); });
/** Slides the rows of the queue from where they were to where they are now. */
function slide(from) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const x of document.querySelectorAll('#jobs .turns > li')) { const by = (from.get(x.dataset.of) ?? 0) - x.getBoundingClientRect().top; if (from.has(x.dataset.of) && Math.abs(by) > 1) x.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.3, .7, .3, 1)' }); }
}
const rowsAt = () => new Map([...document.querySelectorAll('#jobs .turns > li')].map((x) => [x.dataset.of, x.getBoundingClientRect().top]));
/** The same for the photos the films would go on, where you ask for them. */
function readyHere(p, photos) {
  const all = photos.length, left = photos.filter((x) => !x.ready).length, album = p.album.ready;
  if (!all || !S.lightroom) return null;
  return h('p', { className: 'small' }, left ? `${count(left, 'photo')} to get ready first.`
    : h('strong', {}, `✓ ${all === album.total ? `All ${all} photos are ready` : 'These photos are ready'}, so this is quick.`));
}
function panel(page) {
  const box = $('side'), spots = () => [box, box.querySelector('.flow'), box.querySelector('.albums'), box.querySelector('.looks'), box.querySelector('#status')], at = spots().map((x) => x?.scrollTop ?? 0), was = places_(), old = shown.join();
  box.hidden = page === 'trips' || folded();
  document.body.classList.toggle('panelled', !box.hidden);
  if (box.hidden) { onAlbums = false; return box.replaceChildren(); }
  box.setAttribute('aria-label', 'This trip');
  box.replaceChildren(h('div', { className: 'who' }, h('div', {}, h('h2', {}, S.trip.name), h('p', { className: 'leave' }, h('a', { href: '#trips', className: 'soft' }, 'All trips'), h('a', { href: link('reset'), className: 'soft', 'aria-current': page === 'reset' ? 'page' : null }, 'Reset this trip'))), h('button', { id: 'fold', className: 'small', onclick: () => fold(true) }, 'Hide')), tripFlow(page), chatButton(), statusBox());
  spots().forEach((x, i) => { if (x) x.scrollTop = at[i]; });
  const moved = shown.join() !== old; if (moved) glide(was);
  // On a new page, or once the album you are on has moved, where you are has to be in view, also far down a long list of albums.
  if (panel.at !== location.hash || moved) { panel.at = location.hash; [...box.querySelectorAll('.flow [aria-current]')].at(-1)?.scrollIntoView({ block: 'nearest', behavior: 'instant' }); }
}
/** The status in a few words, for when the panel is hidden. */
function jobWords() {
  const r = queue.ready, s = r?.spares, albums = waiting().length, n = albums + asked().length, on = [job, filming].filter(live).sort((a, b) => !!a.early - !!b.early), now = on.map(doing), back = !copying() && on.every((j) => j.early);
  if (copying()) now.push(`Copying ${copy.title ?? 'an album'}`);
  if (r?.state === 'working') now.push(`Getting photos ready, ${r.done} of ${r.total} photos`);
  if (now.length) return { busy: true, back, say: `${now[0]}${now.length > 1 ? `, and ${now.length - 1} more running` : ''}${n ? `, ${n} waiting` : ''}` };
  if (n > albums) return { busy: false, say: `${WAITS[asked()[0].step]} waiting${albums ? `, and ${count(albums, 'album')}` : ''}` };
  if (n) return { busy: !queue.held, say: queue.held ? `Queue stopped, ${n} waiting` : `${count(n, 'album')} waiting` };
  if (queue.tidying) return { busy: true, back: true, say: 'Tidying up in Lightroom' };
  if (r?.state === 'done') return { busy: s?.state === 'working', back: true, none: s?.state !== 'working', say: `✓ Films ready${s?.state === 'working' ? `, spare photos ${s.done} of ${s.total}` : ''}` };
  return r && r.state !== 'off' ? { busy: r.state === 'waiting', back: true, say: `Ready for films: ${r.done} of ${r.total} photos${{ paused: ', paused', stopped: ', stopped' }[r.state] ?? ''}` } : { busy: false, none: true, say: 'Nothing is running' };
}
/** The top of the page: the album's steps, and a way back to the panel when it is hidden. */
function header(page) {
  const p = ALBUM[page] && album_(), on = p && standing(p), closed = shut(), hidden = page !== 'trips' && folded(), now = hidden && (!closed || busy_() || copying() || making_() || waiting().length || asked().length) && jobWords();
  $('nav').replaceChildren(...[hidden && !closed && h('button', { id: 'unfold', className: 'small', onclick: () => fold(false) }, 'Show trip'), p && h('h1', { className: 'title', title: p.title }, p.title), p && renameButton(p),
    p && h('ol', { className: 'albumsteps', 'aria-label': 'Steps of this album' }, STEPS.map((x, i) => { const done = x.done(p.album), words = [h('span', { 'aria-hidden': 'true' }, done ? '✓' : i + 1), x.t], cls = done ? 'done' : on.at === x.id && ['work', 'queued'].includes(on.kind) ? 'work' : '';
      return h('li', {}, x.auto ? h('div', { className: cls, title: 'This happens by itself.' }, words) : h('a', { href: x.to(p), className: cls, 'aria-current': ALBUM[page] === x.id ? 'step' : null }, words)); })),
    hidden && !closed && !chatting() && chatButton(),
    now && h('button', { id: 'jobsay', className: `plain small ${now.busy ? 'machine' : ''} ${now.back ? 'back' : ''} ${now.none ? 'quietly' : ''}`, 'aria-haspopup': 'dialog', title: 'All jobs', onclick: openJobs }, now.say)].filter(Boolean));
  const bar = document.querySelector('.albumsteps'), here = bar?.querySelector('[aria-current]'); if (here) bar.scrollLeft = here.offsetLeft + here.offsetWidth - bar.offsetLeft - bar.clientWidth + 20;
  $('top').hidden = !$('nav').children.length && $('fresh').hidden;
  main.style.setProperty('--top', `${$('top').offsetHeight}px`);
}
/** Everything around the page itself. */
function frameUp() { const { page } = where(); document.body.classList.toggle('chatting', chatting()); panel(page); header(page); paintJobs(); chatUp(); } // the chat takes room, which the top of the page is measured in

// ---- the chat ----
// Beside the page, so what you ask about stays in sight. It is drawn apart from the page and the panel: neither takes away what you are typing or reading.
let talk = { trip: null, lines: [], doing: null }, unread = false, talkTimer, goTo = null; // goTo is the film to show once its page is there
const chatting = () => remember('chat') === 'on' && where().page !== 'trips' && !!S?.trip && !shut();
const chatButton = () => h('button', { className: `asks ${unread ? 'unread' : ''}`, type: 'button', 'aria-expanded': String(chatting()), 'aria-controls': 'chat', onclick: () => openChat(!chatting()) }, h('i', { 'aria-hidden': 'true' }), 'Ask Claude', unread && h('span', { className: 'say' }, 'New answer'));
function openChat(on) {
  const at = document.querySelector('.tools') ? filmAt() : null;
  remember('chat', on ? 'on' : 'off'); if (on) { unread = false; if (narrow.matches) drawer = false; }
  frameUp(); fit(); goToFilm(at); ((on ? !touch && $('say') : [...document.querySelectorAll('.asks')].at(-1)) || null)?.focus({ preventScroll: true });
}
tight.addEventListener('change', () => { if (S) { frameUp(); fit(); } });
/** Opens or closes the chat to match, and builds it once for each trip. */
function chatUp() {
  const box = $('chat'), on = chatting();
  box.hidden = !on;
  if (!S?.trip || where().page === 'trips' || shut()) return;
  if (talk.trip !== S.trip.id) { talk = { trip: S.trip.id, lines: [], doing: null }; unread = false; box.replaceChildren(); hear(); }
  if (on && !box.childElementCount) box.replaceChildren(h('div', { className: 'head' }, h('h2', { id: 'chathead' }, 'Ask Claude'), h('button', { id: 'chatover', className: 'plain small', onclick: startOver }, 'Start over'), h('button', { className: 'small', 'aria-label': 'Close the chat', onclick: () => openChat(false) }, 'Close')),
    h('div', { id: 'said', role: 'log', 'aria-label': 'Your chat with Claude', tabIndex: 0 }), sayBox());
  if (on) paintChat();
}
const draftKey = () => `say-${talk.trip}`;
function sayBox() {
  const text = h('textarea', { id: 'say', rows: 2, maxLength: 2000, placeholder: 'Ask about your albums, photos or films', 'aria-label': 'Your question', oninput: () => { try { sessionStorage.setItem(draftKey(), text.value); } catch { /* private window */ } }, onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sayIt(text.value); } } });
  try { text.value = sessionStorage.getItem(draftKey()) ?? ''; } catch { /* private window */ }
  return h('form', { onsubmit: (e) => { e.preventDefault(); sayIt(text.value); } }, text, h('div', { className: 'row' }, h('span', { className: 'small quiet' }, 'Uses your Claude plan'), h('button', { id: 'send', className: 'main' }, 'Ask')));
}
/** What you are looking at, which goes with the question. */
function spot() {
  const { page } = where(), p = ALBUM[page] && album_(), film = !p ? null : page === 'films' && document.querySelector('.tools') ? filmAt()?.film : page === 'whole' && !wholeSide ? wholeFilm : null;
  return { page, album: p?.id, film: film && film !== 'base' ? film : undefined };
}
async function tell(body) { const trip = talk.trip, s = await post('chat', body); if (!s || trip !== talk.trip) return null; talk = { trip, ...s }; chatUp(); listen(); return s; }
async function sayIt(text) {
  if (!text.trim() || talk.doing) return;
  if (await tell({ do: 'ask', text, spot: spot() })) { try { sessionStorage.removeItem(draftKey()); } catch { /* private window */ } if ($('say')?.value === text) $('say').value = ''; }
}
const startOver = () => tell({ do: 'clear' }).then((s) => { if (s) { $('say')?.focus(); toast('A clean page.', () => tell({ do: 'restore' })); } });
/** Reads the chat again, and keeps reading while Claude is answering, also when the chat is closed. */
async function hear() {
  const trip = talk.trip, was = talk.doing; let s; try { s = await (await fetch(`/api/chat?trip=${trip}`)).json(); } catch { return listen(); }
  if (trip !== talk.trip || !s.lines) return;
  talk = { trip, ...s };
  if (was && !s.doing && !chatting() && s.lines.at(-1)?.who === 'claude') { unread = true; frameUp(); } else chatUp();
  listen();
}
function listen() { clearTimeout(talkTimer); if (talk.doing) talkTimer = setTimeout(hear, 700); }
/** Things to ask from here, for when you don't know where to begin. */
function openers() {
  const page = where().page, p = ALBUM[page] && album_(), films = albumsNow().filter((x) => x.album.film).length;
  if (p && onFilms(page)) return [p.album.previews.kept.length > 1 && 'Help me choose between the films on my shortlist', 'Which kind of film would suit these photos?', albumsNow().length > 1 && 'Is this one too close to my other albums?'];
  if (p) return [p.album.shots.length > 2 && 'Which of these photos say the same thing twice?', "What's missing from this album?", 'What should come first?'];
  if (['upload', 'review'].includes(page) || films > 1) return ['Do any of my albums look too alike?', 'Which albums go well together on my feed?', 'What did I shortlist earlier that I could use instead?'];
  return [albumsNow().length > 1 && 'Do any of my themes overlap?', 'What did I photograph most?', 'What should I do next?'];
}
/** A film on an album, to press: it takes you to that film among all of them, where you can shortlist or use it. */
function filmHint({ album, look }) {
  const p = S.picker.proposals.find((x) => x.id === album && x.album), l = S.looks.find((x) => x.id === look); if (!p || !l) return null;
  const has = p.album.previews.photos.filter((x) => x.done.includes(look)), at = p.album.film === lookName(l) ? "This album's film" : p.album.previews.kept.includes(look) ? 'On your shortlist' : p.album.aside.includes(look) ? 'You set it aside earlier' : kindName(l.grp);
  return h('a', { className: 'hint', href: filmLink(p), onclick: (e) => { goTo = look; if (location.hash === filmLink(p)) { e.preventDefault(); showFilm(); } } },
    has.length > 0 && h('span', { className: 'shots' }, has.map((x) => shaped(h('span', { className: 'pic' }, h('img', { src: filmSrc(x.photo, look, 360), alt: '', loading: 'lazy' })), p, x.shot))),
    h('span', {}, h('strong', {}, lookName(l)), h('span', { className: 'say' }, `${p.title} · ${at}`)));
}
/** Goes to the film pressed in the chat, once its page is drawn. */
function showFilm() {
  if (!goTo || where().page !== 'films') return;
  if (filmGroup && !document.querySelector(`[data-look="${goTo}"]`)) { filmGroup = ''; draw(); }
  const x = document.querySelector(`.filmwall [data-look="${goTo}"]`); goTo = null; if (!x) return;
  const top = document.querySelector('.tools').getBoundingClientRect().bottom + (document.querySelector('.kindbar')?.offsetHeight ?? 0);
  scrollBy({ top: x.getBoundingClientRect().top - Math.max(top + 12, (top + innerHeight - x.offsetHeight) / 2), behavior: 'instant' });
  x.classList.add('found-it'); setTimeout(() => x.classList.remove('found-it'), 2400); markKind();
}
function chatLine(l) {
  if (l.who === 'you') return h('div', { className: 'mine-said' }, h('p', {}, l.text), l.problem && h('div', { className: 'row' }, h('span', { className: 'warn small' }, l.problem), l === talk.lines.at(-1) && h('button', { className: 'small', onclick: () => tell({ do: 'again' }) }, 'Ask again')));
  const photos = (l.show.photos ?? []).filter(info), shown = (l.show.films ?? []).map((f) => f.album), albums = (l.show.albums ?? []).filter((id) => !shown.includes(id)).flatMap((id) => S.picker.proposals.find((p) => p.id === id) ?? []);
  return h('div', { className: 'claude-said' }, l.text.split(/\n+/).filter(Boolean).map((x) => h('p', {}, x)), (l.show.films ?? []).map(filmHint),
    photos.length > 0 && h('div', { className: 'thumbs' }, photos.map((s) => photo(s, photos))),
    albums.length > 0 && h('div', { className: 'row' }, albums.map((p) => h('a', { className: 'btn small', href: p.album ? stepLink(p, standing(p).at) : link('themes') }, p.title))));
}
/** Draws the conversation again when something in it changed. It stays at the end, unless you scrolled up to read. */
function paintChat() {
  const box = $('said'); if (!box) return;
  const now = JSON.stringify([talk, S.rev, talk.lines.length ? '' : location.hash]); if (box.dataset.now === now) return;
  const more = Number(box.dataset.n) !== talk.lines.length, end = more || box.scrollHeight - box.scrollTop - box.clientHeight < 60; box.dataset.now = now; box.dataset.n = talk.lines.length;
  box.replaceChildren(...(talk.lines.length ? talk.lines.map(chatLine) : [h('div', { className: 'hello' }, h('p', { className: 'big' }, 'Stuck? Ask me.'), h('p', { className: 'quiet' }, 'I can see this trip, your albums and the film previews so far. I only give advice: nothing changes unless you press it.'), h('div', { className: 'openers' }, openers().filter(Boolean).map((x) => h('button', { onclick: () => sayIt(x) }, x))))]),
    ...(talk.doing ? [h('div', { className: 'row' }, onIt(`${talk.doing}…`), h('button', { className: 'small', onclick: () => tell({ do: 'stop' }) }, 'Stop'))] : []));
  $('send').disabled = !!talk.doing; $('chatover').hidden = !talk.lines.length;
  // A long answer is read from its start.
  const last = box.lastElementChild; if (!talk.lines.length) box.scrollTop = 0; else if (end) box.scrollTop = last?.className === 'claude-said' && more ? last.offsetTop - box.offsetTop - 12 : box.scrollHeight;
}
addEventListener('resize', () => main.style.setProperty('--top', `${$('top').offsetHeight}px`));
function draw() {
  const at = where().page;
  if (shut() && !['boxed', 'reset'].includes(at)) return location.replace(link('boxed'));
  if (!PAGES[at][1] || at === 'boxed' && !shut()) return location.replace(landing(at));
  if (sorting) { if (draw.at === location.hash) return void (sorting.again = true); sorting.stop(); }
  if (saves && draw.at === location.hash) return void (owed = true); // the last order saved draws it
  owed = false;
  // Redrawing must not lose your place: keep the scroll of the page and of each photo strip, and the focus.
  const y = scrollY, kept = new Map([...document.querySelectorAll('[data-keep]')].map((x) => [x.dataset.keep, x.scrollLeft])), buttons = 'button, input, select, textarea, a', on = document.activeElement, part = on?.closest('#side, #top, main, #bar'), focus = part ? [...part.querySelectorAll(buttons)].indexOf(on) : -1, caret = (on?.id === 'idea' || on?.dataset?.name) && [on.selectionStart, on.selectionEnd], box = () => (on.id === 'idea' ? $('idea') : document.querySelector(`[data-name="${on.dataset.name}"]`));
  const spot = draw.at === location.hash && document.querySelector('.filmwall') && pinned() ? filmAt() : null; // films made since may come in above the one you are at
  if (draw.at !== location.hash) main.style.minHeight = '';
  frameUp();
  main.className = ALBUM[at] || ['upload', 'review'].includes(at) ? 'full' : '';
  document.title = at === 'trips' ? 'Your trips' : `${ALBUM[at] && album_() ? album_().title : PAGES[at][0]} · ${S.trip.name}`;
  $('bar').hidden = true; setTable();
  drawing = true; const film = onFilms(at) && album_(), asks = film && needsShape(film); try { asks ? askShape(film) : PAGES[at][1](); } finally { drawing = false; }
  if (film && !asks) wayOn(film);
  if (draw.at === location.hash) {
    document.querySelectorAll('[data-keep]').forEach((x) => { x.scrollTo({ left: kept.get(x.dataset.keep) ?? 0, behavior: 'instant' }); });
    scrollTo(0, y); goToFilm(spot); (caret ? box() : part?.querySelectorAll(buttons)[focus])?.focus({ preventScroll: true });
    if (caret) box()?.setSelectionRange(...caret);
  } else scrollTo(0, 0);
  draw.at = location.hash; if ($('spread').open) paintSpread();
}
let filmSpot = null; // where you were among all the films, for when you come back
addEventListener('hashchange', async () => {
  const came = draw.at?.match(/^#(?:album|narrow|films|whole)\/\d+\/(\d+)\/(?:upload|review)$/)?.[1];
  if (draw.at?.startsWith('#films/')) filmSpot = { hash: draw.at, at: filmAt() };
  // Going to your shortlist and back is one visit. Anywhere else ends it, and next time the films are shuffled again.
  const { page, id } = where(), same = onFilms(page) && filmOrder?.album === id; if (!same) filmOrder = null;
  saveTyped(); takeFilms(false); trying = null; drawer = false; $('jobs').close(); $('sure').close(); $('naming').close(); $('spread').close();
  if (where().from && where().page === 'whole') wholeSide = true; // to see them all at once
  if (asking?.step === 'finish') asking = null; await load(); await openFilms(); await openPosts(); draw();
  if (filmSpot?.hash === location.hash && !goTo) (same ? goToFilm : goToKindOf)(filmSpot.at);
  showFilm(); goTo = null;
  if (came && where().page === 'upload') $(`pick-${came}`)?.closest('section').scrollIntoView({ block: 'start', behavior: 'instant' }); // back at the album you changed
});
const last = lastSpot(); filmOrder = last?.order ?? null;
load().then(openFilms).then(() => openPosts()).then(() => { draw(); (last?.order ? goToFilm : goToKindOf)(last?.at); }, () => { main.textContent = 'The tool is not running. Start it with: npm run albums -- serve'; });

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
const typing = () => /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName ?? '') || $('big').open || $('jobs').open || $('sure').open || $('naming').open || $('spread').open || $('swap').open;
$('fresh').addEventListener('click', loadAgain);
document.addEventListener('visibilitychange', async () => { if (document.hidden) return; await checkVersion(); if (!$('fresh').hidden && !typing()) loadAgain(); });
checkVersion(); setInterval(checkVersion, 30_000);
