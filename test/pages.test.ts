import { home, photo } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import sharp from 'sharp';
const { openDb, runShots } = await import('../src/db.ts');
const { Log } = await import('../src/log.ts');
const { act, pickerState, rev } = await import('../src/picker.ts');
const { filmPath, keepFilm } = await import('../src/previews.ts');
const { prepare } = await import('../src/stages/prepare.ts');
const { serve } = await import('../src/server.ts');

// Draws the pages in a real browser and looks for things that cover each other. It needs Playwright, which is not one of the app's own packages.
let chromium: any = null;
try { chromium = createRequire(import.meta.url)('playwright').chromium; } catch { /* the test is skipped */ }
let done = async () => {};
after(() => done());

test('films pages: nothing covers anything else, at any width, size or place on the page', { skip: chromium ? false : 'Playwright is not installed' }, async () => {
  const db = openDb(), log = new Log('test', true), folder = join(home, 'photos'); mkdirSync(folder);
  for (let i = 0; i < 3; i++) await photo(join(folder, `F${i}.jpg`), { seed: 40 + i * 9, minute: i * 70 });
  const run = await prepare(db, log, folder, 'A trip'), detail = { hook: '', why: '', constant: '', varies: '', strangerSaid: [], same: '', different: '', pack: '', arc: '', lookInWords: '', fixes: [], films: [], scores: {}, spares: [], caption: '' };
  const proposal = Number(db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?, 'Faces That Look Back', 'colour', 1, 0, ?)").run(run, JSON.stringify(detail)).lastInsertRowid);
  act(db, { do: 'pick', proposal }, rev(db));
  const shots = runShots(db, run), album = pickerState(db, run).proposals[0].album!.id;
  for (const s of shots) act(db, { do: 'add', album, shot: s.id }, rev(db));
  const kinds = ['BW', 'Infrared', 'Instant', 'Negative', 'Slide', 'Vintage'], looks = kinds.flatMap((k) => [1, 2, 3, 4].map((n) => ({ id: `${k}${n}`, name: `Made-up ${k} ${n}`, grp: `RNI FILMS 5 ${k} - Pro` })));
  looks.forEach((l, i) => db.prepare('INSERT INTO look (id, name, grp, position) VALUES (?,?,?,?)').run(l.id, l.name, l.grp, i));
  const picture = await sharp({ create: { width: 200, height: 300, channels: 3, background: '#865' } }).jpeg().toBuffer();
  for (const { lead } of shots) for (const id of ['base', ...looks.map((l) => l.id)]) {
    mkdirSync(dirname(filmPath(lead, id)), { recursive: true }); writeFileSync(filmPath(lead, id), picture);
    if (id === 'base') db.prepare("INSERT INTO film_base (photo_id, base) VALUES (?, '{}')").run(lead); else db.prepare("INSERT INTO film_render (photo_id, look_id, problem) VALUES (?, ?, '')").run(lead, id);
  }
  for (const id of ['BW2', 'Instant1', 'Negative3', 'Slide4']) keepFilm(db, proposal, id, true);

  const server = await serve(db, log, 0), browser = await chromium.launch(), page = await browser.newPage();
  done = async () => { await browser.close(); server.closeAllConnections(); server.close(); };
  const wrong: string[] = []; page.on('pageerror', (e: Error) => wrong.push(e.message));
  for (const name of ['films', 'shortlist', 'whole', 'side by side']) for (const width of [1000, 1530, 2200]) for (const size of name === 'films' || name === 'shortlist' ? [25, 60, 100] : [0]) {
    await page.setViewportSize({ width, height: 900 }); await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/#${name === 'side by side' ? 'whole' : name}/${run}/${proposal}`); await page.waitForSelector(size ? '[data-look]' : '.whole');
    if (!size) await page.getByRole('button', { name: name === 'whole' ? 'One film' : 'Side by side' }).click();
    for (const place of [0, 90, 0.5, 1]) {
      const found: string[] = await page.evaluate(`(${CHECK})([${size}, ${place}])`);
      wrong.push(...found.map((f) => `${name}, ${width} wide, size ${size}, scrolled ${place}: ${f}`));
    }
  }
  // The frame around every page: the side panel, the album's five steps, and the panel folded away.
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  await page.goto(at); await page.evaluate("localStorage.setItem('panel', 'on')");
  for (const panel of ['on', 'off']) for (const name of ['album', 'films', 'whole', 'edit', 'posted', 'places', 'finish']) for (const width of [390, 820, 1000, 1530, 2200]) {
    await page.setViewportSize({ width, height: 900 }); await page.evaluate(`localStorage.setItem('panel', '${panel}')`); await page.goto(`${at}#${name}/${run}/${proposal}`); await page.reload(); await page.waitForSelector('main > :not(.quiet)');
    if (width < 900 && panel === 'on') { await page.locator('#unfold').click(); await page.waitForSelector('#side a'); }
    assert.equal(await page.locator("#side").isVisible(), panel === "on", `${name} at ${width}`);
    for (const place of [0, 1]) wrong.push(...(await page.evaluate(`(${CHECK})([0, ${place}, ${width < 900 && panel === 'on'}])`) as string[]).map((f) => `${name}, ${width} wide, panel ${panel}, scrolled ${place}: ${f}`));
  }
  await page.evaluate("localStorage.setItem('panel', 'on')"); await page.reload();
  assert.deepEqual(wrong, []);

  // Space shows every photo without its film, and moves nothing. It still works after a click on a button, but a button reached with Tab keeps its own Space.
  const state = () => page.evaluate("[document.body.classList.contains('filmsoff'), scrollY, ...[...document.querySelectorAll('.pic')].map((x) => JSON.stringify(x.getBoundingClientRect()))]");
  const off = async () => (await state())[0], onList = () => page.locator('#kept').textContent();
  await page.setViewportSize({ width: 1530, height: 900 }); await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/#films/${run}/${proposal}`); await page.waitForSelector('.offswitch'); await page.waitForSelector('.filmwall h2');
  await page.locator('[data-look="Slide1"]').scrollIntoViewIfNeeded(); const before = await state();
  await page.keyboard.press('Space'); assert.deepEqual(await state(), [true, ...before.slice(1)]); await page.keyboard.press('Space'); assert.deepEqual(await state(), before);
  await page.locator('[data-look="Slide1"] figcaption button').first().click(); await page.locator('#kept', { hasText: '5 on your' }).waitFor();
  await page.keyboard.press('Space'); assert.equal(await off(), true); assert.match((await onList())!, /^5/);
  await page.locator('.offswitch').click(); assert.equal(await off(), false);
  await page.keyboard.press('Tab'); await page.locator('[data-look="Slide1"] figcaption button').first().focus(); await page.keyboard.press('Space'); await page.locator('#kept', { hasText: '4 on your' }).waitFor(); assert.equal(await off(), false);
  await page.locator('[data-look="Slide1"] .shots').click(); await page.keyboard.press('Space'); assert.equal(await off(), true); assert.equal(await page.locator('#big').evaluate((d: any) => d.open), true);

  // Changing the film of the whole album stays on the same photo, and so does opening it large and closing it.
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/#whole/${run}/${proposal}`); await page.reload(); await page.getByRole('button', { name: 'One film' }).click();
  const place = () => page.locator('.where').textContent(), film = () => page.evaluate("[...document.querySelectorAll('.one .slide')].map((s) => s.querySelector('.with.on').dataset.film).join()");
  assert.equal(await film(), 'BW2,BW2,BW2'); await page.locator('.turn.next').click(); await page.locator('.where', { hasText: '2/3' }).waitFor();
  await page.keyboard.press('3'); assert.equal(await film(), 'Negative3,Negative3,Negative3'); assert.equal(await place(), '2/3');
  await page.locator('.one .slide').nth(1).click(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('2'); await page.keyboard.press('Escape'); await page.locator('.where', { hasText: '3/3' }).waitFor(); assert.equal(await film(), 'Instant1,Instant1,Instant1');
  await page.getByRole('button', { name: 'Use this film' }).click(); await page.waitForFunction("document.querySelector('#wholeuse').textContent.includes('Instant') || document.querySelector('#wholeuse [aria-pressed=true]')"); assert.equal(pickerState(db, run).proposals[0].album!.film, 'Made-up Instant 1'); assert.equal(await place(), '3/3');
  assert.deepEqual(wrong, []);
});

/** Runs in the page. A control is fine when the thing on top at its middle and near its corners is the control itself. */
const CHECK = `async ([size, place, over]) => {
  const s = document.getElementById('size'); if (s) { s.value = size; s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')); }
  scrollTo(0, place > 0 && place <= 1 ? (document.documentElement.scrollHeight - innerHeight) * place : place);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const out = [], box = (x) => x.getBoundingClientRect(), name = (x) => x.id || x.innerText?.split('\\n')[0] || x.className, meet = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  const seen = (x) => x.checkVisibility() && (!x.closest('details:not([open])') || x.matches('summary'));
  for (const x of document.querySelectorAll(over ? '#side :is(a, button)' : '#side :is(a, button), #top :is(a, button), .tools :is(button, a, select, input, #kept), .outline.over summary, .outline button, .heads button')) {
    if (!seen(x)) continue;
    const r = box(x);
    if (x.closest('#side') && r.bottom > innerHeight) continue; // the panel scrolls
    if (x.scrollWidth > x.clientWidth + 1 && !x.matches('select')) out.push(name(x) + ' has text cut off');
    if (r.left < 0 || r.right > innerWidth) out.push(name(x) + ' is cut off');
    if (r.top < innerHeight) for (const [px, py] of [[.5, .5], [.1, .2], [.9, .2], [.1, .8], [.9, .8]]) {
      const hit = document.elementFromPoint(r.left + r.width * px, r.top + r.height * py);
      if (!x.contains(hit)) { out.push(name(x) + ' is covered by ' + (hit ? name(hit) : 'nothing')); break; }
    }
  }
  const side = document.querySelector('.outline'), bar = document.querySelector('.tools'), tools = bar && box(bar);
  if (side) for (const x of [document.querySelector('.tools'), ...document.querySelectorAll('main > p, main > h1' + (side.classList.contains('over') ? '' : ', .filmwall figure, .filmwall h2'))]) if (meet(box(side), box(x))) out.push('the outline overlaps ' + name(x));
  if (side) for (const x of document.querySelectorAll('.filmwall figcaption button')) if (box(side).left < box(x).right && box(x).left < box(side).right) out.push('the film types cover ' + name(x));
  for (const x of document.querySelectorAll('main > p, main > h1, .filmwall, .whole')) if (tools && place === 0 && meet(tools, box(x))) out.push('the controls overlap ' + name(x));
  if (document.documentElement.scrollWidth > innerWidth) out.push('the page is wider than the window');
  return out;
}`;
