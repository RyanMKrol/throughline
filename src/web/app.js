/** One small page app. Every change goes to the server, which answers with the new state. */
const $ = (id) => document.getElementById(id);
const main = $('main');
let S = null;            // the state from the server
let splitting = null;    // outing being split
let markAt = null;       // position in the marking order
let idea = '';           // what is typed in the box on the themes page
let markMore = false;    // carry on marking after there are enough
const openThemes = new Set();
let openMore = false, openRest = false; // the lower parts of an album page
let reveal = false;      // show albums that didn't pass
let revealNo = false;    // show albums you said no to
let T = { trips: [], job: null, canChoose: false, atLogin: null }; // the trips page
let job = null;          // the step that is running, or the last one that ended
let queue = { items: [], held: '' }; // the albums waiting for film previews, and why they can't start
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

let toastTimer;
function toast(text, undo) {
  $('toast').replaceChildren(h('p', { className: 'row' }, text, undo && h('button', { onclick: () => { $('toast').replaceChildren(); undo(); } }, 'Undo')));
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').replaceChildren(), undo ? 10000 : 6000);
}

/** The address holds the page and the trip, such as #albums/3, so reloading and Back keep your place. */
const where = () => { const [page, trip, id] = location.hash.slice(1).split('/'); return { page: PAGES[page] ? page : 'trips', trip, id: Number(id) }; };
const link = (page, trip = S?.trip?.id) => (page === 'trips' ? '#trips' : `#${page}/${trip}`);
async function load() {
  const { page, trip } = where();
  if (page === 'trips') { T = await (await fetch('/api/trips')).json(); job = T.job; queue = T.queue; }
  else {
    const r = await fetch(`/api/state${trip ? `?trip=${encodeURIComponent(trip)}` : ''}`), s = await r.json();
    if (!r.ok || !s.trip) { location.replace('#trips'); return load(); }
    if (S?.trip?.id !== s.trip.id) { markAt = null; markMore = false; idea = ''; asking = null; openThemes.clear(); }
    S = s; job = s.job; queue = s.queue;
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
const DOING = { prepare: 'Reading the photos', look: 'Claude is looking', suggest: 'Finding albums', gather: 'Finding photos', steer: 'Finding more themes', films: 'Making film previews', export: 'Copying albums', finish: 'Finishing the trip' };
const running = () => job?.state === 'running';
let timer;
/** Asks how the running step is getting on, and refreshes the page once it ends. */
function follow() {
  clearTimeout(timer);
  if (!running()) return;
  timer = setTimeout(async () => {
    let now;
    const was = job;
    try { now = await (await fetch('/api/job')).json(); } catch { return follow(); }
    job = now.job; queue = now.queue;
    // The next album in the queue can have started already.
    const over = job?.started === was.started ? job : now.last?.started === was.started ? now.last : null;
    if (running() && over === job) { document.querySelectorAll('.job').forEach((x) => x.replaceWith(progress())); header(); return follow(); }
    await load(); draw();
    if (over?.step === 'films' && over.state === 'stopped') toast(`${over.title}: ${over.kind === 'whole' ? 'the whole album stopped. Its page' : "the film previews stopped. The album's page"} says why.`);
    if (over?.state === 'done') {
      // A new trip only has a page once its photos are read.
      const made = over.step === 'prepare' && over.trip === null && T.trips.find((t) => t.name === over.name);
      if (made && where().page === 'trips') location.hash = link('home', made.id);
      toast(`${over.title ?? over.name}: ${{ prepare: 'the photos are ready.', look: 'Claude has looked at every photo.', suggest: S?.gate?.hidden ? "Claude's themes are ready. Write your own to see them." : 'your album ideas are ready.', gather: 'Claude has found the photos that fit.', steer: 'Claude has finished looking.', films: over.kind === 'whole' ? 'the whole album is ready in your films.' : 'your film previews are ready.', export: 'your albums are copied.', finish: 'the originals are in the Bin. Everything else is kept.' }[over.step]}`);
    }
  }, 1000);
}
function progress() {
  const mins = Math.round((Date.now() - new Date(job.started)) / 60000), stage = job.stage[0].toUpperCase() + job.stage.slice(1);
  return h('div', { className: 'job' }, h('p', {}, `${stage}${job.total ? `: ${job.done} of ${job.total}` : ''}`, h('span', { className: 'quiet' }, mins ? ` · ${count(mins, 'minute')} so far` : '')),
    h('div', { className: 'row' }, h('progress', { ...(job.total ? { max: job.total, value: job.done } : {}), 'aria-label': stage }), h('button', { onclick: () => post('stop', {}) }, 'Stop'), job.step === 'films' && waiting().length > 0 && h('button', { onclick: () => post('stop', { all: true }) }, 'Stop, and empty the queue')));
}
/** How the last try ended, when it didn't finish. */
const ending = (job_ = job) => h('div', { className: 'ended' }, h('p', { className: 'warn' }, job_.state === 'paused' ? "Paused: your Claude plan's allowance is used up for now. Try again once it resets." : job_.state === 'interrupted' ? 'Stopped before it finished.' : `It stopped: ${job_.error}`),
  h('p', { className: 'small quiet' }, 'Finished work is kept, so trying again carries on from there.', job_.logs && ' Logs: ', job_.logs && h('code', {}, job_.logs)));
const failed = () => job && !running() && job.state !== 'done';
async function ask(step, more) { const p = await post('plan', { step, ...more }); if (p) { asking = { step, ...more, ...p }; draw(); } }
async function start(step, more) { const r = await post('run', { step, ...more }); if (r) { job = r.job; queue = r.queue ?? queue; asking = null; follow(); draw(); } return r; }
async function album(action) { const s = await post('album', { action, rev: S.rev }); if (s) { S = s; draw(); } return s; }
async function place(edit) { const s = await post('place', { edit }); if (s) { S = s; draw(); } return s; }

// ---- photo viewer ----
/** One photo, as large as the window. On an album page it can also be chosen from here. */
function view(list, at, choose) {
  const box = $('big'), paint = () => {
    const s = list[at], x = info(s), mine = choose && album_().album.shots.includes(s), other = x.taken && !mine;
    box.replaceChildren(img(s, 1620), h('div', { className: 'row' },
      h('button', { onclick: () => step(-1), disabled: at === 0 }, 'Previous'), h('span', {}, `${x.name} · ${x.when}`),
      choose && x.frames.length > 0 && h('span', { className: 'row' }, 'Similar frames: ', x.frames.map((f, i) => h('button', { ariaPressed: String(f.id === x.lead), 'aria-label': `Frame ${i + 1}, ${f.name}`, onclick: () => frame(s, f.id).then(paint) }, i + 1))),
      h('span', { className: 'row' }, choose && (other ? h('span', {}, `In ${x.taken.title}`) : h('button', { className: mine ? '' : 'main', onclick: () => choose(s).then(paint) }, mine ? 'Take out' : 'Choose')),
        h('button', { onclick: () => step(1), disabled: at === list.length - 1 }, 'Next'), h('button', { onclick: () => box.close() }, 'Close'))));
  };
  const step = (d) => { at = Math.max(0, Math.min(list.length - 1, at + d)); paint(); };
  box.onkeydown = (e) => { if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); };
  paint(); box.showModal();
}
const photo = (s, list, extra = {}) => h('button', { className: `ph ${extra.used ? 'used' : ''}`, type: 'button', onclick: () => view(list, list.indexOf(s)), 'aria-label': `Open ${info(s).name}${extra.used ? `, used in ${extra.used}` : ''}` }, img(s, extra.size), extra.used && h('span', { className: 'tag' }, `In ${extra.used}`));

/** An album as a post: one large photo at a time, swiped in order, in the shape Instagram's "Mixed" setting gives. Its place is kept when the page redraws. */
function post45(p, list, { draw = (s) => img(s, 1620), open = (i) => view(list, i), key = 'reel', start = 0, moved = () => {} } = {}) {
  if (!list.length) return h('div', { className: 'post' }, h('p', { className: 'quiet empty' }, 'All its photos are in other albums.'));
  const at = () => Math.max(0, Math.min(list.length - 1, Math.round(reel.scrollLeft / (reel.clientWidth || 1))));
  const go = (i) => reel.scrollTo({ left: i * reel.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  const reel = h('div', { className: 'reel', tabIndex: 0, role: 'group', 'aria-label': `${p.title}, ${count(list.length, 'photo')}`, 'data-keep': `${key}-${p.id}`, onscroll: () => mark(),
    onkeydown: (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d && e.target === reel) { e.preventDefault(); go(at() + d); } } },
  list.map((s, i) => h('button', { className: `slide ${info(s).wide ? 'wide' : ''}`, type: 'button', tabIndex: -1, onclick: () => open(i), 'aria-label': `Open ${info(s).name} full screen` }, draw(s))));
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
  show(h('h1', {}, 'Your trips'),
    T.trips.length ? h('ul', { className: 'trips' }, T.trips.map((t) => h('li', {}, h('a', { href: link('home', t.id) },
      h('span', { className: 'covers' }, t.covers.map((s) => h('img', { src: `/photo/${s}/360`, alt: '', loading: 'lazy' }))),
      h('span', { className: 'what' }, h('strong', {}, t.name), h('span', { className: 'small quiet' }, [days(t), count(t.photos, 'photo'), t.picked && `${count(t.picked, 'album')} picked`].filter(Boolean).join(' · ')),
        h('span', { className: 'small' }, running() && job.trip === t.id ? `${DOING[job.step]}…` : t.finished ? 'Finished' : `Next: ${t.next}`))))))
      : !making && h('p', { className: 'quiet' }, 'None yet. Start with a folder of photos from one trip.'),
    making && h('section', { className: 'new' }, h('h2', {}, `Reading ${job.name}`), h('p', { className: 'small quiet' }, job.folder), progress()),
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
        h('div', { className: 'row' }, h('label', { htmlFor: 'name' }, 'Name'), name, h('button', { className: 'main', disabled: running(), onclick: () => create(f.folder, name.value) }, 'Read the photos')),
        h('p', { className: 'small quiet' }, running() ? `Wait for ${job.name} to finish first.` : 'This makes small copies and groups near-identical photos. Nothing goes to Claude yet.')]));
}
async function create(folder, name) { const r = await post('new', { folder, name }); if (r) { fresh = null; job = r.job; follow(); draw(); } }

// ---- steps of one trip ----
const tick = (key, words) => h('label', { className: 'tickbox' }, h('input', { type: 'checkbox', checked: !!asking[key], onchange: (e) => { asking[key] = e.target.checked; draw(); } }), words);
function home() {
  const d = S.done, marks = Object.keys(S.marking.marks).length, open = S.places.filter((p) => !p.confirmed).length;
  const good = S.picker.proposals.filter((p) => p.passed && !p.own && !p.cleared), mine = S.picker.proposals.filter((p) => p.album), ready = mine.filter((p) => p.state === 'picked' && p.album.shots.length);
  const steps = [
    { t: 'Read the photos', done: !!d.prepare, p: d.prepare ? `${d.prepare.photos} photos, ${d.prepare.shots} after grouping near-identical ones. ${d.finish ? 'If you put the originals back from the Bin, read them again.' : 'Added more to the folder? Read it again.'}` : '', run: 'prepare', label: 'Read again' },
    { t: 'Let Claude look', done: !!d.look, p: d.look ? 'Every photo has a note, and the places have names.' : 'Claude describes every photo, picks the best of near-identical ones and names the places.', run: 'look', label: d.look ? 'Look again' : 'Start' },
    { t: 'Check the places', done: !!d.look && !open, p: !d.look ? 'Claude names them first.' : open ? `${count(open, 'place')} to confirm.` : `${count(S.places.length, 'outing')} confirmed.`, go: ['places', 'Places'] },
    { t: 'Mark some photos', done: marks >= S.marking.enough || !!d.suggest, p: marks >= S.marking.enough ? `${marks} marked, which is enough. You can mark more if you like.` : `${marks} marked. You only need a sample: about ${S.marking.ask} is plenty, and ${S.config.minMarks} is the least Claude can learn from.`, go: ['mark', 'Mark photos'] },
    { t: 'Get album ideas', done: !!d.suggest, p: d.suggest && S.gate.hidden ? "Claude has its themes. You'll see them once you have written your own." : d.suggest ? `${count(good.length, 'album')} passed the checks. Marked more photos, or said what you think of the albums? Run it again and Claude takes that into account.` : 'Claude learns your taste from the marks, then suggests albums and checks each one.', run: 'suggest', label: d.suggest ? 'Get new ideas' : 'Start', wait: !d.look },
    ...(S.gate.hidden || S.gate.revealed ? [{ t: `Write ${S.gate.need} themes of your own`, done: S.gate.revealed, p: S.gate.revealed ? `You wrote ${S.gate.have}.` : `${S.gate.have} written so far. Claude's themes stay hidden until then, so yours come first. You can do this while Claude works.`, go: ['themes', 'Your ideas'] }] : []),
    { t: 'Pick themes', done: mine.length > 0, p: mine.length ? `${mine.length} picked.` : 'Pick the ideas you like, or write your own. Claude then finds every photo that could fit each one.', go: ['themes', 'Themes'] },
    { t: 'Choose the photos', done: ready.length > 0, p: ready.length ? `${ready.map((p) => `${p.title}: ${p.album.shots.length}`).join(' · ')}` : 'Each theme gets its own page of large photos. Nothing is chosen until you choose it.', go: ['albums', 'Albums'] },
    { t: 'Choose a film', done: ready.length > 0 && ready.every((p) => p.album.film), p: 'Lightroom can put every film you own on three photos from an album, so you can compare them side by side.', go: ['albums', 'Albums'] },
    { t: 'Copy them to a folder', done: !!d.export, p: ['Makes a folder per album with copies of only the photos you chose, and the film notes. Nothing goes into Lightroom until you import it yourself.', d.export && ' Last copied to ', d.export && h('code', {}, d.export.home)], run: 'export', label: d.export ? 'Copy again' : 'Copy', wait: !ready.length || !!d.finish },
    { t: 'Finish the trip', done: !!d.finish, p: d.finish ? `${count(d.finish.files, 'original')} went to the Bin on ${new Date(d.finish.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}. Your marks, themes and albums are kept, with a picture of every photo.` : 'Once your albums are in Lightroom, this moves the originals to the Bin. It keeps everything you decided and a picture of every photo.', run: 'finish', label: 'See what goes', wait: !!d.finish || !d.export },
  ];
  const now = d.finish ? -1 : steps.findIndex((s) => !s.done), here = job?.trip === S.trip.id;
  show(h('h1', {}, S.trip.name), h('p', { className: 'small quiet' }, S.trip.folder), h('ol', { className: 'steps' }, steps.map((s, i) => {
    const live = here && s.run && job.step === s.run, plan = asking?.step === s.run && s.run && asking;
    return h('li', { className: s.done ? 'done' : i === now ? 'now' : '' },
      h('span', { className: 'tick', 'aria-hidden': 'true' }, s.done ? '✓' : i + 1),
      h('div', {}, h('h2', {}, s.t, s.done && h('span', { className: 'small quiet' }, ' done')), h('p', { className: 'quiet' }, s.p),
        live && running() && progress(), live && failed() && !plan && ending(),
        plan && h('div', { className: 'found' }, plan.lines.map((l) => h('p', { className: 'lines' }, l)), plan.problem && h('p', { className: 'warn' }, plan.problem),
          s.run === 'finish' && !plan.problem && [tick('sure', 'My albums are in Lightroom, and the originals are safe somewhere else, such as Photos.'), plan.albums > 0 && tick('albumsToo', `Move the ${count(plan.albums, 'copied album folder')} to the Bin too. Only do this once Lightroom has finished uploading them.`)],
          h('div', { className: 'row' }, !plan.problem && h('button', { className: 'main', disabled: s.run === 'finish' && !plan.sure, onclick: () => start(s.run, s.run === 'finish' ? { sure: true, albumsToo: !!plan.albumsToo } : undefined) }, s.run === 'finish' ? 'Move to the Bin' : 'Go ahead'), h('button', { onclick: () => { asking = null; draw(); } }, plan.problem ? 'Close' : 'Cancel')))),
      s.go ? h('a', { className: 'btn', href: link(s.go[0]) }, s.go[1]) : live && running() || plan || (s.run === 'finish' && s.done) ? h('span') : h('button', { className: i === now ? 'main' : '', disabled: running() || s.wait, title: running() ? `Wait for ${job.name} to finish first` : '', onclick: () => ask(s.run) }, live && failed() ? 'Try again' : s.label));
  })));
}

// ---- places ----
function places() {
  const open = S.places.filter((p) => !p.confirmed).length;
  show(h('h1', {}, 'Where was this?'),
    h('p', {}, 'Each row is one outing: photos with no long gap between them. Fix any name that is wrong. Place albums are built from these.'),
    h('p', { className: 'quiet' }, open ? `${open} of ${S.places.length} still to confirm.` : 'All confirmed.', ' ', open > 1 && h('button', { onclick: async () => { for (const o of S.places.filter((p) => !p.confirmed && p.name)) if (!await place({ do: 'confirm', start: o.start, confirmed: true })) return; } }, 'Confirm all named ones')),
    S.places.map((o, i) => {
      const cut = splitting === o.start, firsts = S.places.slice(0, i).filter((x) => x.sameAs === null), near = o.maybeSameAs && firsts.find((x) => x.start === o.maybeSameAs);
      return h('section', { className: 'place', 'aria-label': o.name || 'Unnamed place' },
        h('div', { className: 'row' },
          h('input', { type: 'text', value: o.name, placeholder: 'Name this place', 'aria-label': `Place for ${o.from}`, onchange: (e) => place({ do: 'name', start: o.start, name: e.target.value }) }),
          h('button', { ariaPressed: String(o.confirmed), disabled: !o.name, onclick: () => place({ do: 'confirm', start: o.start, confirmed: !o.confirmed }) }, o.confirmed ? '✓ Confirmed' : 'Confirm')),
        h('p', { className: 'small quiet' }, `${o.from} to ${o.to.slice(0, -5) === o.from.slice(0, -5) ? o.to.slice(-5) : o.to} · ${count(o.shots.length, 'photo')}`, o.sameAs !== null && ' · a return visit'),
        !o.confirmed && o.why && h('p', { className: 'small warn' }, o.why),
        cut && h('p', { className: 'warn' }, 'Press the first photo of the new place.'),
        h('div', { className: `strip ${cut ? 'splitting' : ''}`, 'data-keep': `place-${o.start}` }, o.shots.map((s, n) => cut ? h('button', { className: 'ph', disabled: n === 0, 'aria-label': `Start a new place at ${info(s).name}`, onclick: () => { splitting = null; place({ do: 'split', at: s }); } }, img(s)) : photo(s, o.shots))),
        h('div', { className: 'row small' },
          o.shots.length > 1 && h('button', { className: 'plain', onclick: () => { splitting = cut ? null : o.start; draw(); } }, cut ? 'Cancel' : 'Split it'),
          i > 0 && h('button', { className: 'plain', onclick: () => place({ do: 'join', start: o.start }) }, 'Join to the one before'),
          firsts.length > 0 && h('select', { 'aria-label': 'Return visit', onchange: (e) => place({ do: 'same', start: o.start, as: e.target.value ? Number(e.target.value) : null }) },
            h('option', { value: '' }, 'Not a return visit'), firsts.map((x) => h('option', { value: x.start, selected: x.start === o.sameAs }, `Return to ${x.name || x.from}`))),
          near && o.sameAs === null && h('span', { className: 'quiet' }, `Close to ${near.name || 'an earlier outing'}.`)));
    }));
}

// ---- marking ----
function marking() {
  const { order, ask, enough, marks } = S.marking, done = Object.keys(marks).length, ideas = !!S.done.suggest;
  marking.set = null;
  if (done >= enough && !markMore) return show(h('h1', {}, "You've done enough"),
    h('p', {}, `You marked ${count(done, 'photo')}. That's plenty for Claude to learn your taste, so there's no need to mark the rest.`),
    h('div', { className: 'row enough' }, h('a', { className: 'btn main', href: link(ideas ? 'themes' : 'home') }, ideas ? (S.gate.hidden ? 'Next: write your own ideas' : 'See your themes') : 'Next: get album ideas'), h('button', { onclick: () => { markMore = true; draw(); } }, 'Mark more anyway')),
    h('p', { className: 'small quiet' }, ideas ? "More marks won't change the themes you have. They count the next time you get album ideas, from the Steps page." : 'More marks can help a little, but they are optional.'));
  if (markAt === null) markAt = Math.max(0, order.findIndex((s) => !marks[s]));
  const s = order[markAt], set = async (mark) => { const next = marks[s] === mark ? null : mark; if (!await post('mark', { shot: s, mark: next })) return; if (next) { marks[s] = next; if (markAt < order.length - 1) markAt++; } else delete marks[s]; draw(); };
  const choice = (mark, label) => h('button', { ariaPressed: String(marks[s] === mark), onclick: () => set(mark) }, label);
  show(h('h1', {}, 'Would you be happy to post this one?'),
    h('p', { className: 'quiet' }, done < enough ? `This is a sample, not every photo. About ${ask} is enough for Claude to learn your taste, and a no teaches it as much as a yes.` : [`${done} marked, which is already enough. Stop whenever you like. `, h('button', { className: 'plain', onclick: () => { markMore = false; draw(); } }, "I'm done")]),
    h('div', { className: 'mark' }, done < enough && h('progress', { max: enough, value: done, 'aria-label': 'Photos marked' }), img(s, 900),
      h('div', { className: 'choices' }, choice('yes', 'Yes'), choice('maybe', 'Maybe'), choice('no', 'No')),
      h('div', { className: 'row' }, h('button', { disabled: markAt === 0, onclick: () => { markAt--; draw(); } }, 'Back'), h('span', { className: 'small quiet' }, done < enough ? `${done} of about ${ask} marked` : `${done} marked`, h('span', { className: 'keys' }, ' · keys: Y, M, N and arrows')), h('button', { disabled: markAt === order.length - 1, onclick: () => { markAt++; draw(); } }, 'Skip'))));
  for (const n of [1, 2]) if (order[markAt + n]) new Image().src = src(order[markAt + n], 900);
  marking.set = set;
}
addEventListener('keydown', (e) => {
  if (where().page !== 'mark' || !S?.trip || e.metaKey || e.ctrlKey || e.altKey || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || !marking.set) return;
  const mark = { y: 'yes', m: 'maybe', n: 'no' }[e.key.toLowerCase()];
  if (mark) marking.set(mark);
  else if (e.key === 'ArrowLeft' && markAt > 0) { markAt--; draw(); } else if (e.key === 'ArrowRight' && markAt < S.marking.order.length - 1) { markAt++; draw(); }
});

// ---- themes ----
const KIND = { colour: 'Colour', light: 'Light', shape: 'Shape', subject: 'Subject', place: 'One place' };
function themes() {
  if (S.gate.hidden) return ownFirst();
  const all = S.picker.proposals.filter((p) => !p.cleared), no = S.picker.proposals.filter((p) => p.cleared), left = all.filter((p) => !p.album);
  const own = left.filter((p) => p.own), asked = left.filter((p) => p.axis === 'asked'), claudes = left.filter((p) => !p.own && p.axis !== 'asked'), passed = claudes.filter((p) => p.passed), failed = claudes.filter((p) => !p.passed);
  show(compared(), ideaBox(S.compare.length > 0),
    own.length > 0 && [h('h1', { className: 'later' }, 'Themes you wrote'), own.map(ownCard)],
    (asked.length > 0 || S.directions.some((d) => !d.found)) && [h('h1', { className: 'later' }, 'Themes you asked for'), S.directions.filter((d) => !d.found).map(directionLine), asked.map(card)],
    h('h1', { className: 'later' }, "Claude's themes"), h('p', {}, 'Ideas for albums, each with a few example photos. Pick one you like, and Claude finds every photo that could fit it. Then you choose which ones to use.'),
    h('p', { className: 'small quiet hint' }, 'Shown as Instagram would: tall photos trimmed to 4:5, wide ones with space above and below. Press a photo to see all of it.'),
    passed.length ? passed.map(card) : h('p', { className: 'quiet' }, 'Nothing here.'),
    failed.length > 0 && h('details', { className: 'section', open: reveal, ontoggle: (e) => { reveal = e.target.open; } }, h('summary', {}, `Didn't pass the checks (${failed.length})`), h('p', { className: 'quiet' }, 'The link was hard to see, or the photos were too alike. You can still pick them.'), failed.map(card)),
    no.length > 0 && h('details', { className: 'section', open: revealNo, ontoggle: (e) => { revealNo = e.target.open; } }, h('summary', {}, `You said no (${no.length})`), h('p', { className: 'quiet' }, "Kept so you can bring them back. Claude won't suggest these again."), no.map((p) => (p.own ? ownCard(p) : card(p)))),
    h('details', { className: 'section' }, h('summary', {}, `Leftovers you like (${S.picker.leftovers.length})`), h('p', { className: 'quiet' }, 'Photos you like, or probably like, that are in no album. Get new ideas on the steps page to use these.'), h('div', { className: 'grid' }, S.picker.leftovers.map((s) => photo(s, S.picker.leftovers)))));
}
/** The albums you have made from themes. */
function albums() {
  const mine = S.picker.proposals.filter((p) => p.album);
  show(h('h1', {}, 'Your albums'), mine.length ? h('ul', { className: 'trips' }, mine.map(albumTile))
    : [h('p', { className: 'quiet' }, 'None yet. A theme you pick becomes an album here, and then you choose its photos.'), h('a', { className: 'btn main', href: link('themes') }, S.gate.hidden ? 'Write your ideas' : 'See the themes')]);
}
const albumTile = (p) => { const a = p.album, some = a.shots.length ? a.shots : p.examples; return h('li', {}, h('a', { href: albumLink(p) }, h('span', { className: `covers ${a.shots.length ? '' : 'faint'}` }, some.slice(0, 4).map((s) => img(s, 360, ''))),
  h('span', { className: 'what' }, h('strong', {}, p.title), h('span', { className: 'small quiet' }, p.state === 'posted' ? `Posted · ${count(a.shots.length, 'photo')}` : a.shots.length ? `${a.shots.length} chosen` : 'Nothing chosen yet'), filmTag(p)))); };
/** Where an album is with its film: being made, waiting, ready, or chosen. */
function filmTag(p) {
  const mine = queue.items.filter((x) => x.album === p.id), q = mine.find(making) ?? mine.find((x) => !x.problem) ?? mine[0], v = p.album.previews, w = p.album.whole, all = q?.kind === 'whole', tag = (text, look = '') => h('span', { className: `state ${look}` }, text);
  return q && making(q) ? tag(all ? 'Making the whole album' : 'Making film previews') : q?.problem ? tag(all ? 'Whole album stopped' : 'Film previews stopped', 'broke') : q ? tag(all ? 'Whole album queued' : 'Film previews queued') : p.album.film ? tag(`Film: ${p.album.film}`) : w.looks.length && w.photos.length && !missing(w, w.looks).pictures ? tag('Whole album ready', 'picked') : v.status === 'ready' ? tag('Film previews ready', 'picked') : v.status === 'some' && tag('Some film previews made');
}

/** A new trip: your ideas come first, with your photos to look through. Nothing here gives Claude's away. */
function ownFirst() {
  const { have, need, ready } = S.gate, own = S.picker.proposals.filter((p) => p.own && !p.cleared), away = S.picker.proposals.filter((p) => p.cleared), left = own.filter((p) => !p.album), short = need - have, making = job?.trip === S.trip.id && job.step === 'suggest' && running();
  show(h('h1', {}, 'Your ideas first'),
    h('p', {}, `Look through your photos and write ${need} themes you can see in them. Rough ones are fine, and nothing judges them. After that, you can see what Claude came up with on its own.`),
    h('ol', { className: 'earned', 'aria-label': `${Math.min(have, need)} of ${need} written` }, Array.from({ length: need }, (_, i) => h('li', { className: i < have ? 'on' : '' }, i < have ? '✓' : i + 1)), h('span', { className: 'quiet' }, short > 0 ? `${count(short, 'idea')} to go` : 'All done')),
    short <= 0 && h('div', { className: 'found' }, ready ? [h('p', {}, "Claude's themes are ready. It made them without seeing yours."), h('div', { className: 'row' }, h('button', { className: 'main', onclick: async () => { const s = await post('reveal', {}); if (s) { S = s; draw(); scrollTo(0, 0); } } }, "Show me Claude's themes"), h('span', { className: 'quiet small' }, 'Or keep writing. There is no rush.'))]
      : making ? [h('p', {}, 'Claude is still working on its themes. You can keep writing.'), progress()] : [h('p', {}, "Claude hasn't made its themes yet."), h('a', { className: 'btn main', href: link('home') }, 'Go to the steps')]),
    ideaBox(true),
    left.length > 0 && [h('h1', { className: 'later' }, 'Themes you wrote'), left.map(ownCard)],
    away.length > 0 && h('details', { className: 'section', open: revealNo, ontoggle: (e) => { revealNo = e.target.open; } }, h('summary', {}, `Put away (${away.length})`), away.map(ownCard)),
    h('h1', { className: 'later' }, 'Your photos'), h('p', { className: 'quiet' }, 'The whole trip, in the order you took it. Press one to see it larger.'),
    S.places.map((o) => h('section', { className: 'browse' }, h('h3', {}, o.name || 'Somewhere', h('span', { className: 'quiet small' }, ` ${o.from}`)), h('div', { className: 'grid' }, o.shots.map((s) => photo(s, S.picker.order))))));
}

/** After the reveal: where the two of you met, and what only one of you saw. */
function compared() {
  if (!S.compare.length) return null;
  const by = new Map(S.picker.proposals.map((p) => [p.id, p])), met = new Set(S.compare.flatMap((c) => c.close.map((x) => x.id))), only = S.picker.proposals.filter((p) => !p.own && p.axis !== 'asked' && p.passed && !met.has(p.id));
  const box = h('details', { className: 'compared', open: remember(`compared-${S.trip.id}`) !== 'closed', ontoggle: () => remember(`compared-${S.trip.id}`, box.open ? 'open' : 'closed') }, h('summary', {}, h('h1', {}, "Your ideas and Claude's")),
    h('ul', {}, S.compare.map((c) => h('li', {}, h('strong', {}, by.get(c.own).title), h('p', { className: 'quiet' }, !c.looked ? 'Claude is still finding photos for this one.' : c.close.length ? ['Claude saw something close: ', c.close.slice(0, 3).map((x, i) => [i ? ', ' : '', h('a', { href: `#a${x.id}`, onclick: (e) => { e.preventDefault(); const card = document.getElementById(`a${x.id}`); card ? (card.closest('details:not([open])')?.setAttribute('open', ''), card.scrollIntoView({ behavior: 'instant' })) : by.get(x.id).album && (location.hash = albumLink(by.get(x.id))); } }, by.get(x.id).title), ` (${x.shared} of its ${x.of} examples fit yours)`]), '.'] : 'Only you saw this.')))),
    only.length > 0 && [h('strong', {}, 'Only Claude saw'), h('ul', { className: 'only' }, only.map((p) => h('li', {}, p.title)))]);
  return box;
}
/** Where you say what you are after. What is typed is kept while the page redraws. */
function ideaBox(under) {
  const box = h('textarea', { id: 'idea', value: idea, rows: 2, maxLength: 500, placeholder: S.gate.hidden ? 'Something you keep noticing in these photos' : 'For example: quiet corners with nobody in them', 'aria-labelledby': 'idea-label', oninput: () => { idea = box.value; },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send('theme'); } } });
  const send = async (what) => { const s = await post(what, { text: box.value }); if (!s) return; idea = ''; S = s; job = s.job; follow(); draw(); toast(running() && !['gather', 'steer'].includes(job.step) ? `Added. Claude starts on it once ${job.name} has finished: ${DOING[job.step].toLowerCase()}.` : 'Added. Claude is looking now.'); };
  return h('section', { className: `idea ${under ? 'later' : ''}` }, h('h1', { id: 'idea-label' }, 'Your own idea'),
    h('p', { className: 'quiet' }, 'A subject, a colour, a mood, a place. Write it however it comes to you.'), box,
    h('div', { className: 'row' }, h('button', { className: 'main', onclick: () => send('theme') }, 'Find photos for this'), !S.gate.hidden && h('button', { onclick: () => send('direction') }, 'Ask Claude for themes like this')),
    h('p', { className: 'small quiet' }, !S.gate.hidden ? '"Find photos" keeps your idea exactly as you wrote it, and takes about a minute. "Ask Claude" uses it as a direction and suggests up to three new themes, which takes a minute or two.' : 'Claude keeps your idea exactly as you wrote it, and finds the photos that could fit. You choose which ones to use.'));
}
/** A short theme is its own title, so it isn't shown twice. */
const sameWords = (p) => p.detail.same.toLowerCase().replace(/[.\s]+$/, '') === p.title.toLowerCase();
/** What Claude is doing about a theme you wrote or a direction you gave. */
const looking_ = (step, words, also) => { const here = job?.trip === S.trip.id && job.step === step; return here && running() ? progress() : running() ? h('p', { className: 'quiet' }, `Claude starts on this once ${job.name} has finished: ${DOING[job.step].toLowerCase()}.`) : h('div', {}, here && failed() && ending(), h('div', { className: 'row' }, h('button', { onclick: () => start(step) }, words), also)); };
const directionLine = (d) => h('div', { className: 'found' }, h('p', {}, h('strong', {}, d.text)), d.found === 0 ? h('p', { className: 'quiet' }, "Claude found nothing new for this that your photos could carry. Try other words, or use \"Find photos for this\" to look for yourself.") : looking_('steer', 'Look now'));
/** A theme in your words. Its photos are the closest fits, and nothing scores the idea. */
function ownCard(p) {
  const pickIt = h('button', { className: 'main', onclick: () => album({ do: 'pick', proposal: p.id }).then((s) => { if (s) location.hash = albumLink(p); }) }, p.examples.length ? 'Choose the photos' : 'Choose photos yourself'), away = h('button', { onclick: () => verdict(p, 'no', p.note) }, 'Put it away');
  return h('article', { className: 'album own', id: `a${p.id}` }, h('h2', {}, p.title), !sameWords(p) && h('p', { className: 'facts' }, p.detail.same),
    p.gathered ? [h('p', { className: 'small quiet' }, p.examples.length ? `${count(p.fitting, 'photo')} ${p.fitting === 1 ? 'fits' : 'fit'}. ${p.fitting > p.examples.length ? 'The closest ones:' : ''}` : 'No photo is a close fit. You can still look through all of them.'), p.examples.length > 0 && h('div', { className: 'overview' }, p.examples.map((s) => photo(s, p.examples, { used: info(s).taken?.title })))] : looking_('gather', 'Find the photos', !running() && !p.cleared && away),
    (p.gathered || p.cleared || running()) && h('div', { className: 'row' }, p.gathered && pickIt, p.cleared ? h('button', { onclick: () => verdict(p, '', p.note) }, 'Bring back') : away));
}
const albumLink = (p) => `#album/${S.trip.id}/${p.id}`;

function card(p) {
  const open = openThemes.has(p.id), post = post45(p, p.members), d = p.detail;
  const thumb = (s, i) => { const used = info(s).taken?.title; return h('button', { className: `ph ${used ? 'used' : ''}`, onclick: () => post.go(i), 'aria-label': `Show ${info(s).name}${used ? `, used in ${used}` : ''}` }, img(s, 360), used && h('span', { className: 'tag' }, `In ${used}`)); };
  const line = (t) => (/[.!?]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`);
  return h('article', { className: 'album', id: `a${p.id}` },
    h('div', { className: 'spread' }, post, h('div', { className: 'about' },
      h('h2', {}, p.title), h('p', { className: 'small quiet' }, `${d.asked ? `You asked for: ${d.asked}` : KIND[p.axis] ?? p.axis} · ${count(p.members.length, 'example')}`),
      h('p', { className: 'facts' }, line(d.same), ' ', h('span', { className: 'quiet' }, line(d.different))),
      h('div', { className: 'overview' }, p.members.map(thumb)),
      d.failedWhy && h('p', { className: 'small warn' }, d.failedWhy),
      h('div', { className: 'row' }, h('button', { className: 'main', onclick: () => album({ do: 'pick', proposal: p.id }).then((s) => { if (s) location.hash = albumLink(p); }) }, 'Pick this theme'),
        p.cleared && h('button', { onclick: () => verdict(p, '', p.note) }, 'Bring back'),
        h('button', { 'aria-expanded': String(open), onclick: () => { open ? openThemes.delete(p.id) : openThemes.add(p.id); draw(); } }, open ? 'Close' : 'Details')))),
    open && h('div', {}, checks(p), opinion(p)));
}

const checks = (p) => { const d = p.detail; return [h('h3', {}, 'What the checks said about the examples'), h('div', { className: 'scores' }, h('span', {}, `Obvious without a title ${d.scores.obvious}`), h('span', {}, `Variety ${d.scores.variety}`), h('span', {}, `Photos ${d.scores.strength}`), h('span', {}, `Interest ${d.scores.interest}`), h('span', {}, 'out of 10')),
  d.strangerSaid[0] && h('p', { className: 'small' }, `Seen without its title, Claude said: “${d.strangerSaid[0]}”`), d.weakest && h('p', { className: 'small' }, `Weakest point: ${d.weakest}`)]; };
function opinion(p) {
  const say = (v, label) => h('button', { ariaPressed: String(p.verdict === v), onclick: () => verdict(p, p.verdict === v ? '' : v, note.value) }, label);
  const note = h('textarea', { value: p.note, placeholder: 'Anything to change?', 'aria-label': `Note on ${p.title}`, onchange: () => verdict(p, p.verdict, note.value) });
  return [h('h3', {}, 'What do you think?'), h('p', { className: 'small quiet' }, 'Claude reads your verdicts and notes the next time you get album ideas.', !p.album && ' "No" also clears the theme away.'), h('div', { className: 'row' }, say('post', 'Would post'), say('nearly', 'Nearly'), say('no', 'No')), h('br'), note];
}

// ---- one album ----
const album_ = () => S.picker.proposals.find((p) => p.id === where().id && p.album);
const remember = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* private window */ } };
let looking = 'photos'; // or 'album'
let lastAlbum = null;

function albumPage() {
  const p = album_();
  if (!p) return location.replace(link('albums'));
  if (lastAlbum !== p.id) { lastAlbum = p.id; looking = p.state === 'posted' ? 'album' : 'photos'; openMore = openRest = false; }
  const a = p.album, tab = (k, label) => h('button', { ariaPressed: String(looking === k), 'data-tab': k, onclick: () => { looking = k; draw(); scrollTo(0, 0); } }, label);
  show(h('p', { className: 'small' }, h('a', { href: link('albums') }, 'All albums')), h('h1', {}, p.title), !sameWords(p) && h('p', { className: 'quiet' }, p.detail.same),
    h('div', { className: 'row', role: 'group', 'aria-label': 'Show' }, tab('photos', 'Choose photos'), tab('album', `Your album (${a.shots.length})`), p.state !== 'posted' && h('button', { className: 'plain', onclick: () => unpick(p) }, 'Remove this album')),
    looking === 'photos' ? choosing(p, a) : finished(p, a));
  bar(p);
}

/** Puts the theme back with the others and frees its photos. The choices come back with Undo. */
async function unpick(p) {
  const n = album_().album.shots.length;
  if (!await album({ do: 'unpick', album: p.album.id })) return;
  toast(`${p.title} is back with the other themes.${n ? ` ${n === 1 ? 'Its photo is' : `Its ${n} photos are`} free again.` : ''}`, () => album({ do: 'undo' }));
}

function choosing(p, a) {
  const size = h('input', { type: 'range', id: 'size', min: 260, max: 1000, step: 20, value: remember('size') ?? 560, oninput: () => { main.style.setProperty('--tall', `${size.value}px`); remember('size', size.value); } });
  main.style.setProperty('--tall', `${size.value}px`);
  const labels = h('input', { type: 'checkbox', id: 'labels', checked: remember('labels') !== 'off', onchange: () => { remember('labels', labels.checked ? 'on' : 'off'); main.classList.toggle('nolabels', !labels.checked); } });
  main.classList.toggle('nolabels', !labels.checked);
  const mine = job?.trip === S.trip.id && job.step === 'gather', seen = new Set([...a.strong, ...a.loose]), rest = S.picker.order.filter((s) => !seen.has(s));
  const grid = (list) => h('div', { className: 'wall' }, list.map((s) => cell(p, s, list)), h('i'));
  const part = (label, list, open, set) => { const box = h('details', { className: 'section', open, ontoggle: () => { set(box.open); if (box.open && !box.querySelector('.wall')) box.append(grid(list)); } }, h('summary', {}, label), open && grid(list)); return list.length > 0 && box; };
  return [h('div', { className: 'row tools' }, h('label', { htmlFor: 'size' }, 'Photo size'), size, !p.own && h('label', { className: 'row' }, labels, "Label Claude's examples")),
    !a.gathered && (mine && running() ? h('div', { className: 'found' }, h('p', {}, 'Claude is looking through your photos for ones that fit. You can start choosing now.'), progress())
      : running() ? h('p', { className: 'found' }, `Claude will look for more photos that fit once ${job.name} has finished: ${DOING[job.step].toLowerCase()}.`)
      : h('div', { className: 'found' }, mine && failed() && ending(), h('p', {}, p.own ? 'Claude can look through the trip for photos that fit.' : 'These are only the photos from the suggestion. Claude can look through the rest of the trip for more that fit.'), h('button', { className: 'main', onclick: () => start('gather') }, 'Find every photo that fits'))),
    h('p', { className: 'quiet small hint' }, `${count(a.strong.length, 'photo')} that ${a.strong.length === 1 ? 'fits' : 'fit'}, closest first. Press a photo to choose it, and again to take it out.`),
    grid(a.strong),
    part(`Show more: ${count(a.loose.length, 'looser fit')}`, a.loose, openMore, (v) => { openMore = v; }),
    part(`All other photos from the trip (${rest.length})`, rest, openRest, (v) => { openRest = v; })];
}

/** One photo in the wall. Pressing it chooses it; the corner button shows it larger. */
function cell(p, s, list) {
  const x = info(s), box = h('div', { className: 'cell', 'data-shot': s });
  const ratio = x.ratio;
  box.style.setProperty('--r', ratio);
  box.append(h('button', { className: 'pick', onclick: () => choose(s) }, img(s, 1620), h('span', { className: 'badge' })),
    h('button', { className: 'larger', 'aria-label': `See ${x.name} larger`, title: 'See it larger', onclick: () => view(list, list.indexOf(s), choose) }, '⤢'),
    h('div', { className: 'under small' }, p.members.includes(s) && h('span', { className: 'example quiet' }, "Claude's example"), h('span', { className: 'elsewhere' }),
      x.frames.length > 0 && h('span', { className: 'frames' }, h('span', { className: 'quiet' }, `${x.frames.length} similar frames`), x.frames.map((f) => h('button', { className: 'ph', 'data-frame': f.id, 'aria-label': `Use frame ${f.name}`, onclick: () => frame(s, f.id) }, h('img', { src: frameSrc(f.id, 360), alt: '', loading: 'lazy' }))))));
  paintCell(box, p);
  return box;
}
/** Changes a cell in place, so choosing a photo never makes the wall flicker or jump. */
function paintCell(box, p) {
  const s = Number(box.dataset.shot), x = info(s), at = p.album.shots.indexOf(s), other = at < 0 && x.taken, pick = box.querySelector('.pick'), locked = p.state === 'posted';
  box.classList.toggle('chosen', at >= 0); box.classList.toggle('elsewhere-used', !!other);
  pick.ariaPressed = String(at >= 0); pick.disabled = locked || !!other;
  pick.setAttribute('aria-label', other ? `${x.name}, in ${x.taken.title}` : at >= 0 ? `Take out ${x.name}` : `Choose ${x.name}`);
  box.querySelector('.badge').textContent = at >= 0 ? at + 1 : '';
  box.querySelector('.elsewhere').replaceChildren(...(other ? [`In ${x.taken.title}. `, ...(x.taken.posted || locked ? [] : [h('button', { className: 'plain', onclick: () => change({ do: 'move', album: x.taken.album, shot: s, to: p.album.id }) }, 'Move it here')])] : []));
  box.querySelectorAll('[data-frame]').forEach((f) => { f.ariaPressed = String(f.dataset.frame === x.lead); });
  const im = pick.querySelector('img'), want = src(s, 1620);
  if (im.getAttribute('src') !== want) im.src = want;
  box.style.setProperty('--r', x.ratio);
}
function repaint() { const p = album_(); document.querySelectorAll('.cell').forEach((b) => paintCell(b, p)); document.querySelector('[data-tab=album]').textContent = `Your album (${p.album.shots.length})`; bar(p); }
async function change(action) { const s = await post('album', { action, rev: S.rev }); if (!s) return; S = s; looking === 'photos' && where().page === 'album' ? repaint() : draw(); }
const choose = (s) => { const a = album_().album; return change({ do: a.shots.includes(s) ? 'remove' : 'add', album: a.id, shot: s }); };
async function frame(shot, id) { const s = await post('frame', { shot, photo: id }); if (s) { S = s; looking === 'photos' ? repaint() : draw(); } }

function bar(p) {
  const a = p.album;
  $('bar').hidden = false;
  $('bar').replaceChildren(h('div', { className: 'tray' }, a.shots.length ? a.shots.map((s) => h('button', { className: 'ph', 'aria-label': `See ${info(s).name} larger`, onclick: () => view(a.shots, a.shots.indexOf(s)) }, img(s, 360, ''))) : h('span', { className: 'quiet' }, 'Nothing chosen yet')),
    h('div', { className: 'row' }, S.picker.undo && h('button', { onclick: () => change({ do: 'undo' }), title: `Undo ${S.picker.undo}` }, 'Undo'), h('span', {}, `${a.shots.length} chosen`), looking === 'photos' ? h('button', { className: 'main', disabled: !a.shots.length, onclick: () => { looking = 'album'; draw(); scrollTo(0, 0); } }, 'See the album') : h('button', { onclick: () => { looking = 'photos'; draw(); scrollTo(0, 0); } }, 'Choose photos')));
}

/** The album as it stands: how it would look posted, the order, the film, and what happens next. */
function finished(p, a) {
  const locked = p.state === 'posted', d = p.detail, film = a.film;
  const move = (i, by) => { const o = [...a.shots]; [o[i], o[i + by]] = [o[i + by], o[i]]; album({ do: 'order', album: a.id, shots: o }); };
  const post = a.shots.length ? post45(p, a.shots) : h('p', { className: 'quiet empty' }, 'Choose some photos first.');
  return [h('div', { className: 'spread later' }, post, h('div', { className: 'about' }, h('h2', {}, 'Film'), 
      filmPanel(p, a),
      h('div', { className: 'row' }, a.shots.length > 0 && !locked && h('a', { className: 'btn', href: link('home') }, 'Copy it to a folder'),
        locked ? h('button', { onclick: () => album({ do: 'unpost', album: a.id }) }, 'Marked as posted by mistake') : a.shots.length > 0 && h('button', { onclick: (e) => { if (e.target.dataset.sure) return album({ do: 'post', album: a.id }); e.target.dataset.sure = '1'; e.target.textContent = 'Press again to confirm it is on Instagram'; setTimeout(() => { delete e.target.dataset.sure; e.target.textContent = 'Mark as posted'; }, 4000); } }, 'Mark as posted')))),
    a.shots.length > 0 && [h('h3', {}, 'Order and fixes'), h('ol', { className: 'edit' }, a.shots.map((s, i) => h('li', {}, photo(s, a.shots, { size: 900 }), h('p', {}, h('strong', {}, i ? i + 1 : '1, cover'), ` ${info(s).name}`), h('p', { className: 'quiet' }, fixText(p, s)),
      !locked && h('div', { className: 'row' }, h('button', { disabled: i === 0, onclick: () => move(i, -1), 'aria-label': `Move ${info(s).name} earlier` }, '←'), h('button', { disabled: i === a.shots.length - 1, onclick: () => move(i, 1), 'aria-label': `Move ${info(s).name} later` }, '→'), h('button', { onclick: () => album({ do: 'remove', album: a.id, shot: s }) }, 'Take out')))))],
    !p.own && checks(p), opinion(p)];
}
function fixText(p, s) {
  const f = p.detail.fixes.find((x) => x.shot === s);
  if (!f) return 'Match this one by eye.';
  return [f.exposure && `Exposure ${signed(f.exposure)}`, f.warmth && `White balance ${signed(f.warmth, ' K')}`, f.tint && `Tint ${signed(f.tint)}`, f.note].filter(Boolean).join(' · ') || 'No fix needed.';
}

// ---- films ----
let trying = null; // the photos being chosen for an album's previews: { album, shots, order }
const filmLink = (p) => `#films/${S.trip.id}/${p.id}`, shortLink = (p) => `#shortlist/${S.trip.id}/${p.id}`, wholeLink = (p) => `#whole/${S.trip.id}/${p.id}`, onFilms = (page) => page === 'films' || page === 'shortlist' || page === 'whole';
const filmSrc = (photo, look, size = 900) => `/film/${photo}/${look}/${size}`;
const filmJob = (p, kind = 'three') => job?.step === 'films' && job.kind === kind && job.trip === S.trip.id && job.album === p.id;
const lookName = (l) => (S.looks.filter((x) => x.name === l.name).length > 1 ? `${l.name} (${l.grp})` : l.name);

const making = (q) => running() && job.step === 'films' && job.album === q.album && job.kind === q.kind;
/** The albums that haven't started yet, in turn. */
const waiting = () => queue.items.filter((q) => !q.problem && !making(q));
const nth = (n) => `${n}${n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th'}`;
/** Opens an album at its film part, not at choosing photos, or the whole album in film. */
const toFilms = (q, props, ...text) => q.kind === 'whole' ? h('a', { ...props, href: `#whole/${q.trip}/${q.album}` }, ...text) : h('a', { ...props, href: `#album/${q.trip}/${q.album}`, onclick: () => { lastAlbum = q.album; looking = 'album'; if (location.hash === `#album/${q.trip}/${q.album}`) draw(); } }, ...text);
async function queued(change) { const s = await post('film-queue', change); if (s) { S = s; job = s.job; queue = s.queue; follow(); draw(); } }
async function enqueue(p, looks) { const r = await start('films', { album: p.id, looks }), at = waiting().findIndex((q) => q.album === p.id && q.kind === (looks ? 'whole' : 'three')); if (r && at >= 0) toast(`${p.title} is ${at ? `${nth(at + 1)} in the queue` : 'next in the queue'}.`); }
/** Who is waiting, in turn. The album you are looking at is in bold. */
function queueList(p, kind = 'three') {
  const list = waiting();
  return list.length > 0 && h('div', { className: 'queue' }, h('h3', {}, 'Waiting for film previews'), h('ol', {}, list.map((q) => h('li', {}, q.album === p.id && q.kind === kind ? h('strong', {}, q.title) : toFilms(q, {}, q.title), q.kind === 'whole' && h('span', { className: 'quiet' }, ` · whole album, ${count(q.looks.length, 'film')}`), h('button', { className: 'plain small', 'aria-label': `Take ${q.title} out of the queue`, onclick: () => queued({ remove: q.id }) }, 'Take out')))));
}

/** The film part of an album: what is chosen, and whether previews are not made, being made or ready. */
function filmPanel(p, a) {
  const v = a.previews, locked = p.state === 'posted', live = filmJob(p) && running(), plan = asking?.step === 'films' && asking.album === p.id && asking, more = { album: p.id };
  const at = waiting().findIndex((q) => q.album === p.id && q.kind === 'three'), wait = at >= 0, broke = queue.items.find((q) => q.album === p.id && q.kind === 'three' && q.problem), pick = trying?.album === p.id && !live && !locked;
  const compare = v.made > 0 && h('a', { className: `btn ${v.status === 'ready' ? 'main' : ''}`, href: filmLink(p) }, 'Compare the films'), short = shortlisted(p);
  const said = live ? 'Previews are being made in Lightroom. You can leave this page.'
    : wait ? `${at ? `${nth(at + 1)} in the queue` : 'Next in the queue'} for film previews. ${queue.held ? 'The queue has stopped.' : `It starts by itself${running() && job.step !== 'films' ? ` once ${job.name} has finished: ${DOING[job.step].toLowerCase()}` : ''}. You can leave this page.`}`
    : !a.shots.length ? 'No previews yet. Choose some photos for this album first.'
    : v.status === 'ready' ? `Previews are ready: ${count(S.looks.length, 'film')} on ${count(v.photos.length, 'photo')}.`
    : v.status === 'some' ? `${v.made} of ${v.all} previews are made.`
    : S.lightroom ? 'No previews yet. Lightroom can put every film in your pack on three photos from this album, so you can compare them.' : 'No previews yet. Lightroom needs a one-off setup on this Mac before it can make them.';
  return [h('p', { className: 'chosenfilm' }, a.film ? [h('strong', {}, a.film), h('span', { className: 'quiet small' }, ' is the film for this album.'), !locked && h('button', { className: 'plain', onclick: () => album({ do: 'film', album: a.id, film: '' }) }, 'Clear')] : h('span', { className: 'quiet' }, 'No film chosen yet.')),
    h('div', { className: 'found' }, h('p', { className: 'state-line' }, said), live && progress(), broke ? ending({ state: 'stopped', error: broke.problem, logs: broke.logs }) : filmJob(p) && failed() && !plan && !wait && ending(),
      wait && queue.held && h('p', { className: 'warn' }, queue.held),
      v.photos.length > 0 && (pick ? tryOn(p, a) : [h('div', { className: 'three' }, v.photos.map((x) => h('div', {}, img(x.shot, 360)))),
        h('p', { className: 'small quiet' }, v.photos.every((x) => v.suggested.includes(x.shot)) ? 'Suggested because they differ most in light and colour. ' : 'The films go on these. ', !live && !locked && a.shots.length > v.photos.length && h('button', { className: 'plain', onclick: () => { const shots = v.photos.map((x) => x.shot); trying = { album: p.id, shots, order: [...shots, ...a.shots.filter((s) => !shots.includes(s))] }; draw(); } }, 'Choose different photos'))]),
      plan && [plan.lines.map((l) => h('p', { className: 'lines' }, l)), plan.problem && h('p', { className: 'warn' }, plan.problem)],
      !pick && h('div', { className: 'row' }, plan ? [!plan.problem && h('button', { className: 'main', onclick: () => enqueue(p) }, 'Go ahead'), h('button', { onclick: () => { asking = null; draw(); } }, plan.problem ? 'Close' : 'Cancel')]
        : [compare, short.length > 0 && h('a', { className: 'btn', href: shortLink(p) }, `My shortlist (${short.length})`), a.whole.looks.length > 0 && h('a', { className: 'btn', href: wholeLink(p) }, 'The whole album in film'),
          wait ? [queue.held && h('button', { className: 'main', onclick: () => queued({}) }, 'Try again'), h('button', { onclick: () => queued({ remove: waiting()[at].id }) }, 'Take out of the queue')]
            // During a run there is nothing to weigh up: it only joins the queue, and can be taken out again.
            : !live && a.shots.length > 0 && S.lightroom && v.status !== 'ready' && h('button', { className: v.made ? '' : 'main', onclick: () => (running() ? enqueue(p) : ask('films', more)) }, running() ? v.made ? 'Add the rest to the queue' : 'Add to the queue' : v.made ? 'Make the rest' : 'Make film previews')]),
      !pick && (live || wait && waiting().length > 1) && queueList(p)),
    !locked && h('details', { className: 'byname', open: byName, ontoggle: (e) => { byName = e.target.open; } }, h('summary', {}, "Choose by name, or see Claude's ideas"), h('p', { className: 'small quiet' }, "These only save a film's name for your edit notes. They don't make a preview."),
      h('p', {}, h('label', {}, 'Film: ', h('select', { onchange: (e) => album({ do: 'film', album: a.id, film: e.target.value }) }, h('option', { value: '' }, 'Not chosen'), names(a.film).map((f) => h('option', { value: f, selected: f === a.film }, f))))),
      h('p', { className: 'small quiet' }, p.detail.lookInWords), h('div', { className: 'films' }, p.detail.films.map((f) => h('button', { ariaPressed: String(f.film === a.film), onclick: () => album({ do: 'film', album: a.id, film: f.film }) }, f.film, h('span', {}, f.reason, f.variant && ` Try the ${f.variant} variant.`)))))];
}
let byName = false;
const names = (now) => { const all = S.looks.length ? S.looks.map(lookName) : S.films.map((f) => f.name); return now && !all.includes(now) ? [now, ...all] : all; };
/** Every photo of the album, to choose the ones that show the films. */
function tryOn(p, a) {
  const want = a.previews.photos.length, full = trying.shots.length >= want, set = (shots) => { trying.shots = shots; draw(); };
  return [h('p', {}, `Choose ${want} photos to see the films on. ${trying.shots.length} of ${want} chosen.`, full && h('span', { className: 'quiet' }, ' Press one to take it out first.')),
    h('div', { className: 'row' }, h('button', { className: 'main', disabled: !full, onclick: async () => { const s = await post('film-photos', { proposal: p.id, shots: trying.shots }); if (s) { S = s; trying = null; draw(); } } }, 'Use these photos'), h('button', { onclick: () => set([...a.previews.suggested]) }, `Suggest ${want}`), h('button', { onclick: () => { trying = null; draw(); } }, 'Cancel')),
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
  if (!p) return location.replace(link('albums'));
  const v = p.album.previews, live = filmJob(p) && running(), made = filmsMade(p), groups = [...new Set(made.map((l) => l.grp))];
  if (!groups.includes(filmGroup)) filmGroup = '';
  const list = groups.flatMap((g) => (!filmGroup || g === filmGroup ? made.filter((l) => l.grp === g) : []));
  const bad = v.photos.reduce((n, x) => n + x.failed.length, 0);
  show(h('p', { className: 'small' }, h('a', { href: albumLink(p) }, `Back to ${p.title}`)), h('h1', {}, `Films for ${p.title}`),
    h('p', { className: 'quiet' }, 'Every film in your pack on the same three photos. Before the film, each photo had only its brightness evened out by Lightroom, the same way for every film. Press a film to see it large. Shortlist the ones you like, then compare just those on their own page.'),
    live && h('div', { className: 'found' }, h('p', {}, 'More are being made.'), progress(), h('button', { onclick: () => load().then(draw) }, 'Show the ones made so far')),
    !live && v.status === 'some' && h('p', { className: 'warn' }, `${v.made} of ${v.all} previews are made.`, bad > 0 && ` Lightroom could not do ${bad}.`),
    made.length ? [h('div', { className: 'row tools' }, sizeTool(),
      groups.length > 1 && h('select', { 'aria-label': 'Kind of film', onchange: (e) => { filmGroup = e.target.value; draw(); } }, h('option', { value: '' }, `All ${made.length} films`), groups.map((g) => h('option', { value: g, selected: g === filmGroup }, `${kindName(g)} (${made.filter((l) => l.grp === g).length})`))), offSwitch(), h('span', { id: 'short', className: 'row' })),
      !filmGroup && groups.length > 1 && outline(groups, made), filmWall(p, list)]
      : !live && h('p', {}, 'No previews yet. ', h('a', { href: albumLink(p) }, 'Make them on the album page'), '.'));
  shortTools(p);
  fit();
}
/** Only the films on the shortlist, to take off one by one until one is left. */
function shortlistPage() {
  const p = album_();
  if (!p) return location.replace(link('albums'));
  const list = shortlisted(p);
  show(h('p', { className: 'small' }, h('a', { href: filmLink(p) }, 'Back to all the films')), h('h1', {}, `Shortlist for ${p.title}`),
    list.length ? [h('p', { className: 'quiet' }, 'Take films off until you are left with the one you like. You can put back any you take off.'), h('div', { className: 'row tools' }, sizeTool(), offSwitch(), h('span', { id: 'short', className: 'row' })), filmWall(p, list)]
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
/** Films taken off on the shortlist page, latest last. Kept while the tab is open, so an update doesn't lose them. */
const offKey = (p) => `off-${S.trip.id}-${p.id}`;
const takenOff = (p) => { try { return (JSON.parse(sessionStorage.getItem(offKey(p))) ?? []).filter((id) => !p.album.previews.kept.includes(id) && filmsMade(p).some((l) => l.id === id)); } catch { return []; } };
const setTakenOff = (p, ids) => { try { sessionStorage.setItem(offKey(p), JSON.stringify(ids)); } catch { /* private window */ } };
function putBack(p) {
  const off = where().page === 'shortlist' ? takenOff(p) : [], last = S.looks.find((l) => l.id === off.at(-1));
  return last && h('button', { onclick: async () => { if (!await changeFilm('film-keep', { proposal: p.id, look: last.id, keep: true })) return; document.querySelector(`[data-look="${last.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'instant' }); filmView.go?.(last.id); } }, `Undo: put back ${lookName(last)}`);
}
/** After the rows change size: asks for the larger pictures once they are needed, and gives the outline its place. */
function fit() {
  if (!document.querySelector('.tools')) return;
  main.style.setProperty('--top', `${$('top').offsetHeight}px`); main.style.setProperty('--tools', `${document.querySelector('.tools').offsetHeight}px`);
  document.querySelectorAll('.filmwall .shots').forEach((row) => { const large = row.clientWidth / Math.max(1, row.children.length) * devicePixelRatio > 700; row.querySelectorAll('img').forEach((i) => { if (large && i.src.endsWith('/900')) i.src = i.src.replace(/900$/, '1620'); }); });
  const box = document.querySelector('.outline'), wall = document.querySelector('.filmwall'), row = wall?.querySelector('figure');
  if (box && row) { const over = (wall.clientWidth - row.clientWidth) / 2 < 185; if (over !== box.classList.contains('over') || !box.dataset.set) { box.classList.toggle('over', over); box.open = !over; box.dataset.set = '1'; } }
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
  box.style.setProperty('--r', info(x.shot).ratio); return box;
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
  if (where().page === 'whole') return [kept && h('button', { 'aria-label': `Take ${lookName(l)} off the shortlist`, onclick: () => changeFilm('film-keep', { proposal: p.id, look: l.id, keep: false }) }, 'Take off'), useFilm(p, l, using)].filter(Boolean);
  const keep = where().page === 'shortlist' ? h('button', { 'aria-label': `Take ${lookName(l)} off`, onclick: () => { setTakenOff(p, [...takenOff(p), l.id]); changeFilm('film-keep', { proposal: p.id, look: l.id, keep: false }); } }, 'Take off')
    : h('button', { ariaPressed: String(kept), onclick: () => changeFilm('film-keep', { proposal: p.id, look: l.id, keep: !kept }) }, kept ? 'On my shortlist' : 'Shortlist');
  return [keep, useFilm(p, l, using)].filter(Boolean);
}
const useFilm = (p, l, using) => p.state !== 'posted' && h('button', { ariaPressed: String(using), onclick: () => changeFilm('album', { action: { do: 'film', album: p.album.id, film: using ? '' : lookName(l) }, rev: S.rev }).then((ok) => { if (ok && !using) toast(`${lookName(l)} is the film for ${p.title}.`); }) }, using ? "This album's film" : 'Use this film');
/** Changes the page in place, so a wall of pictures never jumps. */
async function changeFilm(what, body) {
  const s = await post(what, body);
  if (!s) return false;
  S = s; const p = album_(); if (!p) return true; // you have left the page
  if (where().page === 'whole') { draw(); return true; }
  const cards = [...document.querySelectorAll('[data-look]')];
  if (where().page === 'shortlist' && what === 'film-keep' && (body.keep || cards.length < 2)) draw();
  else for (const b of cards) if (where().page === 'shortlist' && !p.album.previews.kept.includes(b.dataset.look)) b.remove(); else paintFilm(b, p, S.looks.find((l) => l.id === b.dataset.look));
  if (onFilms(where().page)) { shortTools(p); fit(); }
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
    box.replaceChildren(h('div', { className: 'shots' }, has.map((x) => filmImg(x, l.id, lookName(l), 1620))), h('div', { className: 'row' },
      h('button', { onclick: () => step(-1), disabled: at === 0 }, 'Previous'), h('span', {}, h('strong', {}, lookName(l)), ` · ${at + 1} of ${list.length}`),
      offSwitch(), h('span', { className: 'row' }, filmButtons(p, l), putBack(p)),
      h('span', { className: 'row' }, h('button', { onclick: () => step(1), disabled: at === list.length - 1 }, 'Next'), h('button', { onclick: () => box.close() }, 'Close'))));
  };
  box.onkeydown = (e) => { if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); };
  box.addEventListener('close', () => { filmView.paint = filmView.go = null; }, { once: true });
  paint(); box.showModal();
}

// ---- the whole album in film ----
let wholeFilm = '', wholeSide = remember('whole-side') === 'on', wholeAt = 0, wholeOf = 0;
/** What Lightroom still has to make for these films, and roughly how long that takes. One it couldn't do counts as missing, so it can be tried again. */
function missing(w, looks) {
  const need = w.photos.map((x) => ({ fresh: !x.base, n: looks.filter((l) => !x.done.includes(l)).length })), pictures = need.reduce((n, x) => n + x.n, 0);
  return { pictures, mins: Math.max(1, Math.round((pictures * S.filmSecs.picture + need.filter((x) => x.n && x.fresh).length * S.filmSecs.photo) / 60)) };
}
/** One photo in every film, stacked, so that changing the film moves nothing. */
function filmStack(x, looks, size = 1620) {
  const one = (l, className) => h('img', { src: filmSrc(x.photo, l, size), loading: 'lazy', decoding: 'sync', alt: `${info(x.shot).name}${l === 'base' ? ' without a film' : `, ${lookName(S.looks.find((y) => y.id === l))}`}`, className, 'data-film': l });
  const box = h('span', { className: 'stack' }, x.base ? one('base', 'without') : img(x.shot, size), looks.map((l) => (x.done.includes(l) ? one(l, 'with') : h('span', { className: 'with notyet', 'data-film': l }, h('span', {}, x.failed.includes(l) ? 'Lightroom could not do this one' : 'Not made in this film yet')))));
  box.style.setProperty('--r', info(x.shot).ratio); return box;
}
/** Shows this film in everything on the page, without redrawing it. */
function setWhole(l) {
  wholeFilm = l;
  document.querySelectorAll('.stack [data-film]').forEach((i) => i.classList.toggle('on', i.dataset.film === l));
  document.querySelectorAll('[data-to-film]').forEach((b) => { b.ariaPressed = String(b.dataset.toFilm === l); });
  const p = album_(), look = S.looks.find((x) => x.id === l); $('wholeuse')?.replaceChildren(...filmButtons(p, look));
}
const filmTabs = (looks) => h('div', { className: 'row filmtabs', role: 'group', 'aria-label': 'Film' }, looks.map((l, i) => h('button', { 'data-to-film': l, title: i < 9 ? `Press ${i + 1}` : '', onclick: () => setWhole(l) }, lookName(S.looks.find((x) => x.id === l)), i < 9 && looks.length > 1 && h('kbd', {}, i + 1))));

/** The album as it would look in each film you are considering: as a post you swipe through, or every photo side by side. */
function wholePage() {
  const p = album_();
  if (!p) return location.replace(link('albums'));
  if (wholeOf !== p.id) { wholeOf = p.id; wholeAt = 0; wholeFilm = ''; }
  const w = p.album.whole, looks = w.looks, own = looks.find((l) => lookName(S.looks.find((x) => x.id === l)) === p.album.film), need = missing(w, looks), just = own && missing(w, [own]);
  if (!looks.includes(wholeFilm)) wholeFilm = own ?? looks[0];
  wholeAt = Math.min(wholeAt, Math.max(0, w.photos.length - 1));
  const live = filmJob(p, 'whole') && running(), at = waiting().findIndex((q) => q.album === p.id && q.kind === 'whole'), wait = at >= 0, broke = queue.items.find((q) => q.album === p.id && q.kind === 'whole' && q.problem);
  const words = (n, x) => `${count(x.pictures, 'picture')}, about ${count(x.mins, 'minute')}`, add = running() ? 'Add to the queue' : 'Make them';
  const top = [h('p', { className: 'small' }, h('a', { href: albumLink(p), onclick: () => { lastAlbum = p.id; looking = 'album'; } }, `Back to ${p.title}`), shortlisted(p).length > 0 && [' · ', h('a', { href: shortLink(p) }, 'Your shortlist')]), h('h1', {}, `${p.title}, the whole album in film`)];
  if (!looks.length || !w.photos.length) return show(top, h('p', {}, !p.album.shots.length ? 'Choose some photos for this album first.' : ['Shortlist some films first. ', h('a', { href: filmLink(p) }, 'Look through all the films')]));
  const box = live ? [h('p', { className: 'state-line' }, 'Lightroom is making the whole album. You can leave this page.'), progress(), h('button', { onclick: () => load().then(draw) }, 'Show the ones made so far'), queueList(p, 'whole')]
    : wait ? [h('p', { className: 'state-line' }, `${at ? `${nth(at + 1)} in the queue` : 'Next in the queue'}, in ${count(waiting()[at].looks.length, 'film')}. ${queue.held ? 'The queue has stopped.' : 'It starts by itself.'}`), queue.held && h('p', { className: 'warn' }, queue.held),
      h('div', { className: 'row' }, queue.held && h('button', { className: 'main', onclick: () => queued({}) }, 'Try again'), h('button', { onclick: () => queued({ remove: waiting()[at].id }) }, 'Take out of the queue')), waiting().length > 1 && queueList(p, 'whole')]
    : need.pictures ? [broke ? ending({ state: 'stopped', error: broke.problem, logs: broke.logs }) : filmJob(p, 'whole') && failed() && ending(),
      h('p', {}, `${looks.length > 1 ? `All ${looks.length} films` : lookName(S.looks.find((x) => x.id === looks[0]))} on ${count(w.photos.length, 'photo')}: ${words(looks, need)} still to make. Lightroom does it in the background.`),
      h('div', { className: 'row' }, h('button', { className: 'main', onclick: () => enqueue(p, looks) }, add), looks.length > 1 && just?.pictures > 0 && h('button', { onclick: () => enqueue(p, [own]) }, `Only ${p.album.film} (${words([own], just)})`))] : null;
  const anything = w.photos.some((x) => x.done.length), side = wholeSide && looks.length > 1, flip = (on) => { wholeSide = on; remember('whole-side', on ? 'on' : 'off'); draw(); };
  show(top, h('p', { className: 'quiet' }, 'For choosing a film. These are previews with only the brightness evened out, not finished photos. The edit is still yours to do in Lightroom.'), box && h('div', { className: 'found' }, box),
    anything && [h('div', { className: 'row tools' }, looks.length > 1 && h('div', { className: 'row', role: 'group', 'aria-label': 'Show' }, h('button', { ariaPressed: String(!side), onclick: () => flip(false) }, 'One film'), h('button', { ariaPressed: String(side), onclick: () => flip(true) }, 'Side by side')), !side && filmTabs(looks), offSwitch(), !side && h('span', { id: 'wholeuse', className: 'row' })),
      side ? sideBySide(p, w) : oneFilm(p, w)]);
  setWhole(wholeFilm); fit();
}
function oneFilm(p, w) {
  const list = w.photos.map((x) => x.shot), of = new Map(w.photos.map((x) => [x.shot, x]));
  const post = post45(p, list, { key: 'whole', start: wholeAt, draw: (s) => filmStack(of.get(s), w.looks), open: (i) => wholeView(p, i), moved: (i) => { wholeAt = i; document.querySelectorAll('.whole .overview .ph').forEach((b, k) => b.setAttribute('aria-current', String(k === i))); } });
  return h('div', { className: 'whole one' }, post, h('div', { className: 'overview' }, w.photos.map((x, i) => h('button', { className: 'ph', 'aria-label': `Show ${info(x.shot).name}`, 'aria-current': String(i === wholeAt), onclick: () => post.go(i) }, filmStack(x, w.looks, 360)))));
}
function sideBySide(p, w) {
  const grid = h('div', { className: 'whole side2' }, h('div', { className: 'heads' }, w.looks.map((l) => { const look = S.looks.find((x) => x.id === l), using = p.album.film === lookName(look); return h('div', { className: using ? 'using' : '' }, h('strong', {}, lookName(look)), h('span', { className: 'row' }, filmButtons(p, look))); })),
    w.photos.map((x, i) => h('div', { className: 'across' }, w.looks.map((l) => { const s = filmStack(x, [l], 900); s.querySelector('[data-film]:not(.without)').classList.add('stay'); return h('button', { className: 'ph', 'aria-label': `See ${info(x.shot).name} large in ${lookName(S.looks.find((y) => y.id === l))}`, onclick: () => { setWhole(l); wholeView(p, i); } }, s); }))));
  grid.style.setProperty('--n', w.looks.length); return grid;
}
/** One photo as large as the window. The film can be changed here too. */
function wholeView(p, at) {
  const box = $('big'), w = p.album.whole, last = w.photos.length - 1;
  const step = (d) => { at = Math.max(0, Math.min(last, at + d)); paint(); };
  const paint = () => {
    box.replaceChildren(filmStack(w.photos[at], w.looks), h('div', { className: 'row' }, h('button', { onclick: () => step(-1), disabled: at === 0 }, 'Previous'), h('span', {}, `${at + 1} of ${last + 1}`), filmTabs(w.looks), offSwitch(), h('span', { className: 'row' }, h('button', { onclick: () => step(1), disabled: at === last }, 'Next'), h('button', { onclick: () => box.close() }, 'Close'))));
    setWhole(wholeFilm);
  };
  box.onkeydown = (e) => { if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); };
  box.addEventListener('close', () => { document.querySelector('.whole.one .reel')?.scrollTo({ left: at * document.querySelector('.whole.one .reel').clientWidth, behavior: 'instant' }); }, { once: true });
  paint(); box.showModal();
}
// 1, 2, 3 change the film.
addEventListener('keydown', (e) => { const l = where().page === 'whole' && /^[1-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey && album_()?.album.whole.looks[e.key - 1]; if (l) setWhole(l); });

/** Saves what you think. "No" clears a theme you haven't picked off the page, and can be undone. */
async function verdict(p, v, note) {
  const s = await post('verdict', { proposal: p.id, verdict: v, note });
  if (!s) return;
  const was = p.verdict, gone = !p.cleared && s.picker.proposals.find((x) => x.id === p.id)?.cleared;
  S = s; draw();
  if (gone) toast(`${p.title} is cleared away. It's under "You said no" at the bottom.`, () => verdict({ ...p, cleared: true }, was, note));
}

// ---- frame ----
const PAGES = { trips: ['Trips', trips], home: ['Steps', home], places: ['Places', places], mark: ['Mark', marking], themes: ['Themes', themes], albums: ['Albums', albums], album: ['Album', albumPage], films: ['Films', filmsPage], shortlist: ['Shortlist', shortlistPage], whole: ['Whole album', wholePage] };
let navAt = '';
function header() {
  const { page } = where(), tab = (k, name = PAGES[k][0]) => h('a', { href: link(k), 'aria-current': k === page || ((page === 'album' || onFilms(page)) && k === 'albums') ? 'page' : null }, name);
  $('nav').replaceChildren(tab('trips'), ...(page === 'trips' ? [] : [h('span', { className: 'trip' }, S.trip.name), ...['home', 'places', 'mark', 'themes', 'albums'].map((k) => tab(k))]));
  // In a narrow window the tabs scroll, so bring the current one into view when it changes.
  const nav = $('nav'), on = nav.querySelector('[aria-current]'); if (page !== navAt && on) { navAt = page; nav.scrollLeft = on.offsetLeft + on.offsetWidth - nav.offsetLeft - nav.clientWidth + 20; }
  $('job').hidden = !running() || page === 'trips' || page === 'home' || (page === 'album' && job.step === 'gather') || (job.step === 'films' && where().id === job.album && (page === 'whole' ? job.kind === 'whole' : job.kind === 'three') && (onFilms(page) || (page === 'album' && looking === 'album')));
  if (running() && job) {
    const text = `${job.kind === 'whole' ? 'Making the whole album' : DOING[job.step]}${job.total ? ` ${job.done}/${job.total}` : ''}…`, n = job.step === 'films' ? waiting().length : 0;
    $('job').replaceChildren(job.step === 'films' ? toFilms(job, { title: `Open ${job.title}` }, text, n > 0 && ` ${n} waiting`) : h('a', { href: job.trip === null ? '#trips' : link('home', job.trip) }, text));
  }
}
function draw() {
  const at = where().page;
  header();
  main.className = at === 'album' || onFilms(at) ? 'full' : '';
  document.title = at === 'trips' ? 'Your trips' : `${PAGES[at][0]} · ${S.trip.name}`;
  $('bar').hidden = true;
  // Redrawing must not lose your place: keep the scroll of the page and of each photo strip, and the focus.
  const y = scrollY, kept = new Map([...document.querySelectorAll('[data-keep]')].map((x) => [x.dataset.keep, x.scrollLeft])), buttons = 'button, input, select, textarea, a', on = document.activeElement, focus = [...document.querySelectorAll(buttons)].indexOf(on), caret = on?.id === 'idea' && [on.selectionStart, on.selectionEnd];
  PAGES[at][1]();
  if (draw.at === location.hash) {
    document.querySelectorAll('[data-keep]').forEach((x) => { x.scrollTo({ left: kept.get(x.dataset.keep) ?? 0, behavior: 'instant' }); });
    scrollTo(0, y); (caret ? $('idea') : document.querySelectorAll(buttons)[focus])?.focus({ preventScroll: true });
    if (caret) $('idea')?.setSelectionRange(...caret);
  } else scrollTo(0, 0);
  draw.at = location.hash;
}
let filmSpot = null; // where you were among all the films, for when you come back from the shortlist
addEventListener('hashchange', async () => {
  if (draw.at?.startsWith('#films/')) filmSpot = { hash: draw.at, at: filmAt() };
  takeFilms(false); trying = null;
  await load(); draw();
  if (filmSpot?.hash === location.hash) goToFilm(filmSpot.at);
});
load().then(() => { draw(); backToFilm(); }, () => { main.textContent = 'The tool is not running. Start it with: npm run albums -- serve'; });

// ---- updates ----
// The tool updates itself. An open page loads again by itself when you come back to it, and offers to before that.
let version = null;
async function checkVersion() {
  try {
    const now = (await (await fetch('/api/version')).json()).version;
    version ??= now;
    $('fresh').hidden = now === version;
  } catch { /* restarting, or stopped */ }
}
const typing = () => /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName ?? '') || $('big').open;
$('fresh').addEventListener('click', () => location.reload());
document.addEventListener('visibilitychange', async () => { if (document.hidden) return; await checkVersion(); if (!$('fresh').hidden && !typing()) location.reload(); });
checkVersion(); setInterval(checkVersion, 30_000);
