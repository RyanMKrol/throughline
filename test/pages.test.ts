import { home, photo } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import sharp from 'sharp';
const { finishStage, openDb, runShots } = await import('../src/db.ts');
const { Log } = await import('../src/log.ts');
const { act, pickerState, rev } = await import('../src/picker.ts');
const { Jobs } = await import('../src/jobs.ts'); const { addTheme, placeTitle } = await import('../src/ideas.ts');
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
  act(db, { do: 'shape', album, shape: 'landscape' }, rev(db)); // the film pages ask for it first
  const kinds = ['BW', 'Infrared', 'Instant', 'Negative', 'Slide', 'Vintage'], looks = kinds.flatMap((k) => [1, 2, 3, 4].map((n) => ({ id: `${k}${n}`, name: `Made-up ${k} ${n}`, grp: `RNI FILMS 5 ${k} - Pro` })));
  looks.forEach((l, i) => db.prepare('INSERT INTO look (id, name, grp, position) VALUES (?,?,?,?)').run(l.id, l.name, l.grp, i));
  const picture = await sharp({ create: { width: 200, height: 300, channels: 3, background: '#865' } }).jpeg().toBuffer();
  for (const { lead } of shots) for (const id of ['base', ...looks.map((l) => l.id)]) {
    mkdirSync(dirname(filmPath(lead, id)), { recursive: true }); writeFileSync(filmPath(lead, id), picture);
    if (id === 'base') db.prepare("INSERT INTO film_base (photo_id, base) VALUES (?, '{}')").run(lead); else db.prepare("INSERT INTO film_render (photo_id, look_id, problem) VALUES (?, ?, '')").run(lead, id);
  }
  for (const id of ['BW2', 'Instant1', 'Negative3', 'Slide4']) keepFilm(db, proposal, id, true);
  const tip = (look: string) => ({ look, why: 'Warm light on the wood, with calm and slightly faded shadows behind it', like: [look] });
  db.prepare("INSERT INTO film_tip (proposal_id, photos, picks) VALUES (?, '[]', ?)").run(proposal, JSON.stringify(['Vintage2', 'BW2', 'Infrared3', 'Slide1'].map(tip)));

  const server = await serve(db, log, 0), browser = await chromium.launch(), page = await browser.newPage();
  done = async () => { await browser.close(); server.closeAllConnections(); server.close(); };
  const wrong: string[] = []; page.on('pageerror', (e: Error) => wrong.push(e.message));
  for (const name of ['films', 'whole', 'side by side']) for (const width of [1000, 1530, 2200]) for (const size of name === 'films' ? [25, 60, 100] : name === 'whole' ? [0] : [0, 100]) {
    await page.setViewportSize({ width, height: 900 }); await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/#${name === 'side by side' ? 'whole' : name}/${run}/${proposal}`); await page.waitForSelector(name === 'films' ? '[data-look]' : '.whole');
    if (name === 'whole' || name === 'side by side') await page.getByRole('button', { name: name === 'whole' ? 'One film' : 'All films' }).click();
    for (const place of [0, 90, 0.5, 1]) {
      const found: string[] = await page.evaluate(`(${CHECK})([${size}, ${place}])`);
      wrong.push(...found.map((f) => `${name}, ${width} wide, size ${size}, scrolled ${place}: ${f}`));
    }
  }
  // Each kind of film has a ground of its own from edge to edge, and its name stays under the controls. Next goes to the start of the next kind.
  await page.setViewportSize({ width: 1530, height: 900 }); await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/#films/${run}/${proposal}`); await page.locator('#size').fill('70');
  const grounds: string[] = await page.locator('.kind').evaluateAll((x: any[]) => x.map((k) => (globalThis as any).getComputedStyle(k).backgroundColor)); assert.equal(grounds.length, kinds.length); assert.equal(new Set(grounds).size, kinds.length);
  const pinned = () => page.evaluate(`(() => { const t = document.querySelector('.tools').getBoundingClientRect().bottom, k = [...document.querySelectorAll('.kindbar')].find((x) => Math.abs(x.getBoundingClientRect().top - t) < 2), b = k?.parentElement.getBoundingClientRect(), m = document.querySelector('main').getBoundingClientRect(); return [k?.querySelector('h2').textContent, k?.querySelector('.nth').textContent, !!b && b.left === m.left && b.right === m.right].join(); })()`);
  await page.getByRole('button', { name: 'Next: Infrared' }).click(); assert.equal(await pinned(), 'Infrared,1 of 4,true'); await page.mouse.wheel(0, 500); await page.waitForFunction(() => (globalThis as any).document.querySelectorAll('.kind .nth')[1].textContent !== '1 of 4'); assert.match(String(await pinned()), /^Infrared,[23] of 4,true$/);
  await page.locator('.outline summary').click(); await page.locator('.outline').getByRole('button', { name: 'Slide' }).click(); assert.equal(await pinned(), 'Slide,1 of 4,true'); assert.match(await page.locator('.outline [aria-current]').textContent() ?? '', /^Slide/);
  // Compare my shortlist stops once at the films you might have missed. Adding one keeps it there, and the next time the way is straight on.
  const go = page.locator('#short a', { hasText: 'Compare my shortlist' }), cards = page.locator('.missed figure'); await go.click(); await page.waitForURL(/#missed/); await cards.first().waitFor(); assert.deepEqual(await cards.locator('strong').allInnerTexts(), ['Made-up Vintage 2', 'Made-up Infrared 3', 'Made-up Slide 1']);
  await cards.first().getByRole('button', { name: 'Shortlist' }).click(); await cards.first().getByRole('button', { name: 'On my shortlist' }).waitFor(); assert.equal(await cards.count(), 3); await page.locator('#bar').getByText('5 on your shortlist').waitFor();
  await page.setViewportSize({ width: 1530, height: 500 }); await page.evaluate('scrollTo(0, 200)'); assert.ok(await page.evaluate('scrollY > 0')); await page.evaluate("dispatchEvent(new Event('hashchange'))"); assert.equal(await cards.count(), 3); await page.evaluate('scrollTo(0, 200)'); await page.locator('.missed figure button').last().click(); await page.locator('#bar').getByText('6 on your').waitFor(); keepFilm(db, proposal, 'Slide1', false);
  await page.locator('#bar').getByRole('link', { name: 'Compare my shortlist' }).click(); await page.waitForURL(/#whole/); await page.setViewportSize({ width: 1530, height: 900 }); await page.locator('.whole').first().waitFor(); keepFilm(db, proposal, 'Vintage2', false); db.exec('DELETE FROM film_aside');
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/#films/${run}/${proposal}`); await page.reload(); await page.getByRole('link', { name: "See Claude's picks again" }).waitFor(); assert.match(await go.getAttribute('href') ?? '', /^#whole/);
  // The frame around every page: the side panel, the album's steps, and the panel folded away.
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  await page.goto(at); await page.evaluate("localStorage.setItem('panel', 'on')");
  act(db, { do: 'narrowed', album }, rev(db)); act(db, { do: 'film', album, film: 'Made-up Slide 4' }, rev(db)); act(db, { do: 'upload', album, on: true }, rev(db)); // so the strip along the bottom is there
  for (const panel of ['on', 'off']) for (const name of ['album', 'narrow', 'films', 'missed', 'whole', 'upload', 'places', 'finish', 'reset']) for (const width of [390, 820, 1000, 1530, 2200]) {
    await page.setViewportSize({ width, height: 900 }); await page.evaluate(`localStorage.setItem('panel', '${panel}')`); await page.goto(`${at}#${name}/${run}/${proposal}`); await page.reload(); await page.waitForSelector('main > :not(.quiet)');
    if (width < 900 && panel === 'on') { await page.locator('#unfold').click(); await page.waitForSelector('#side a'); }
    assert.equal(await page.locator("#side").isVisible(), panel === "on", `${name} at ${width}`);
    for (const place of [0, 1]) wrong.push(...(await page.evaluate(`(${CHECK})([0, ${place}, ${width < 900 && panel === 'on'}])`) as string[]).map((f) => `${name}, ${width} wide, panel ${panel}, scrolled ${place}: ${f}`));
  }
  // The chat, beside the page or below it. The page and the chat leave each other alone, and what is typed stays there on another page.
  await page.evaluate("localStorage.setItem('panel', 'on'); localStorage.setItem('chat', 'on')");
  for (const said of [false, true]) {
    if (said) db.prepare("INSERT INTO chat (run_id, who, text, show) VALUES (?, 'you', 'Which one?', '{}'), (?, 'claude', ?, ?)").run(run, run, 'Try this one. '.repeat(60), JSON.stringify({ films: [{ album: proposal, look: 'Slide3' }], photos: shots.map((s) => s.id), albums: [] }));
    for (const name of said ? ['themes', 'album', 'films', 'whole', 'upload'] : ['films']) for (const width of said ? [390, 820, 1000, 1530] : [390, 1300, 2200]) {
      await page.setViewportSize({ width, height: 900 }); await page.goto(`${at}#${name}/${run}/${proposal}`); await page.reload(); await page.waitForSelector(said ? '.claude-said' : '.openers button'); assert.equal(await page.locator('#side').isVisible(), width > 1240, `the panel at ${width}`);
      for (const place of [0, 1]) wrong.push(...(await page.evaluate(`(${CHECK})([0, ${place}])`) as string[]).map((f) => `${name} with the chat, ${width} wide, scrolled ${place}: ${f}`));
    }
  }
  await page.setViewportSize({ width: 1530, height: 900 }); await page.goto(`${at}#upload/${run}`); await page.locator('#say').fill('half a thou'); await page.locator('.hint').click(); await page.locator('[data-look="Slide3"].found-it').waitFor(); assert.equal(await page.locator('#say').inputValue(), 'half a thou');
  await page.getByRole('button', { name: 'Close the chat' }).click(); assert.equal(await page.locator('#chat').isVisible(), false); await page.locator('.asks').click(); assert.equal(await page.locator('#say').inputValue(), 'half a thou');
  await page.getByRole('button', { name: 'Start over' }).click(); await page.locator('.openers').waitFor(); await page.getByRole('button', { name: 'Undo' }).last().click(); await page.locator('.claude-said').waitFor();
  await page.evaluate("localStorage.setItem('chat', 'off')"); await page.reload();
  assert.equal(wrong.join('\n'), '');

  // Once an album has its film, the way on is in sight, and only albums you choose are to be copied.
  await page.setViewportSize({ width: 1530, height: 900 }); await page.goto(`${at}#whole/${run}/${proposal}`); await page.locator('#bar').getByRole('link', { name: 'One last look' }).click(); await page.waitForURL(/#review/); await page.locator('#bar').getByRole('link', { name: 'Choose what to upload' }).click(); await page.getByRole('button', { name: 'Copy to a folder' }).waitFor();
  await page.getByRole('button', { name: 'Chosen to upload' }).click(); await page.getByText('Nothing chosen yet').waitFor(); assert.equal(pickerState(db, run).proposals[0].album!.upload, false); assert.ok(await page.locator('#bar button').isDisabled());
  act(db, { do: 'film', album, film: '' }, rev(db));

  // The side panel shows the trip itself, the same on every page, so every part of it can be reached from every other.
  const flow = page.locator('#side .flow'), spot = (hasText: RegExp) => flow.locator('[aria-current=page]', { hasText }).waitFor(), press = async (name: RegExp, to: string) => { await flow.getByRole('link', { name }).click(); await page.waitForURL((u: URL) => u.hash.startsWith(to)); };
  const asWas = (db.prepare('SELECT stages FROM run WHERE id = ?').get(run) as { stages: string }).stages; finishStage(db, run, 'suggest');
  await page.setViewportSize({ width: 1530, height: 900 }); await page.goto(`${at}#films/${run}/${proposal}`); await page.reload();
  assert.deepEqual((await flow.locator('.stage > :first-child strong').allInnerTexts()), ['Set-up', 'Themes', 'Albums', 'Last look', 'Upload', 'Finish']); await press(/Themes/, '#themes'); await page.locator('main h1', { hasText: 'Themes' }).first().waitFor(); await spot(/Themes/);
  await press(/Set-up/, '#'); await flow.locator('.subs').waitFor(); await press(/Mark what you like/, '#mark'); await spot(/Mark what you like/); await press(/Finish/, '#finish'); await spot(/Finish/); await press(/Albums/, '#'); await page.waitForSelector('.albumsteps'); assert.equal(await flow.locator('.item [aria-current]').count(), 1);
  // Before Claude's themes may be seen, the panel doesn't lead to them or say how many there are.
  db.prepare('UPDATE run SET stages = ? WHERE id = ?').run(asWas, run); await page.reload(); await flow.getByText('After set-up').waitFor(); assert.equal(await flow.getByRole('link', { name: /Themes/ }).count(), 0);

  // On the whole-album page, films taken off are set aside, with Undo, and can be brought back or used at any time, also once none are left.
  const undo = page.locator('#toast').getByRole('button', { name: 'Undo' }), aside = page.locator('#aside'), its = () => pickerState(db, run).proposals.find((p) => p.id === proposal)!.album!, kept = () => its().previews.kept.length, all = kept(), settled = async (n: number) => { for (let i = 0; i < 60 && kept() !== n; i++) await page.waitForTimeout(50); assert.equal(kept(), n); };
  await page.setViewportSize({ width: 1530, height: 900 }); await page.goto(`${at}#whole/${run}/${proposal}`); await page.reload(); await page.getByRole('button', { name: 'One film' }).click(); assert.deepEqual(its().aside, []);
  for (let n = all - 1; n >= 0; n--) { await page.locator('main').getByRole('button', { name: /off the shortlist$/ }).first().click(); await settled(n); await aside.getByText(`Set aside (${all - n})`).waitFor(); }
  await page.getByText('Shortlist the films you like first.').waitFor(); await undo.click(); await settled(1); await aside.getByText(`Set aside (${all - 1})`).waitFor(); await page.reload(); await aside.locator('summary').click(); await aside.locator('section').first().waitFor();
  assert.equal(await aside.locator('section').count(), all - 1); assert.equal(await aside.locator('.notyet').count(), 0); // with the pictures they had
  for (const width of [390, 1000, 1530, 2200]) { await page.setViewportSize({ width, height: 900 }); for (const place of [0, 0.5, 1]) wrong.push(...(await page.evaluate(`(${CHECK})([0, ${place}])`) as string[]).map((f) => `set aside, ${width} wide, scrolled ${place}: ${f}`)); } assert.equal(wrong.join('\n'), ''); await page.setViewportSize({ width: 1530, height: 900 });
  for (let n = 2; n <= all; n++) { await aside.getByRole('button', { name: /^Bring back/ }).first().click(); await settled(n); if (n < all) await aside.getByText(`Set aside (${all - n})`).waitFor(); } await aside.waitFor({ state: 'detached' });

  // From the upload page you can give a finalized album one of its other films and come back. Nothing else about it changes.
  { const [first, other] = its().whole.looks, named = (id: string) => looks.find((l) => l.id === id)!.name; act(db, { do: 'film', album, film: named(first) }, rev(db)); act(db, { do: 'upload', album, on: true }, rev(db)); keepFilm(db, proposal, other, false); const was = its();
    await page.goto(`${at}#upload/${run}`); await page.reload(); await page.getByRole('link', { name: /^Change the film of/ }).click(); await aside.getByRole('button', { name: 'Use this film' }).first().click(); await page.locator('#bar').getByText(`${named(other)} is this album's film.`).waitFor();
    await page.locator('#bar').getByRole('link', { name: 'Back to upload' }).click(); await page.locator('.infilm', { hasText: named(other) }).waitFor(); const now = its();
    assert.deepEqual([now.film, now.final, now.upload, now.shots, now.crops, now.narrowed], [named(other), true, true, was.shots, was.crops, true]); keepFilm(db, proposal, other, true);
    // The same for its photos: they show in the album's film, one can go and another come in, and the album stays chosen to upload. A photo that isn't made in the film yet says so.
    const bar = page.locator('#bar'), row = page.locator('.picks section'), size = async (n: number) => { for (let i = 0; i < 60 && its().shots.length !== n; i++) await page.waitForTimeout(50); assert.deepEqual([its().shots.length, its().final, its().upload], [n, true, true]); }, gone = was.shots[0], lead = shots.find((s) => s.id === gone)!.lead;
    await row.getByRole('link', { name: /^Change the photos of/ }).click(); await page.waitForURL((u: URL) => u.hash === `#narrow/${run}/${proposal}/upload`); await bar.getByText(`3 photos, all in ${named(other)}`).waitFor(); assert.match(await page.locator('.wall.narrow img').first().getAttribute('src') ?? '', new RegExp(`^/film/.*/${other}/`));
    for (const name of ['narrow', 'album']) for (const width of [390, 1000, 1530, 2200]) { await page.setViewportSize({ width, height: 900 }); await page.goto(`${at}#${name}/${run}/${proposal}/upload`); await bar.getByRole('link', { name: 'Back to upload' }).waitFor(); for (const place of [0, 1]) wrong.push(...(await page.evaluate(`(${CHECK})([0, ${place}])`) as string[]).map((f) => `${name} from upload, ${width} wide, scrolled ${place}: ${f}`)); } assert.equal(wrong.join('\n'), '');
    await page.setViewportSize({ width: 1530, height: 900 }); await bar.getByRole('link', { name: 'Narrow down' }).click(); await page.locator(`.cell[data-shot="${gone}"] .pick`).click(); await size(2); await bar.getByText(`2 photos, all in ${named(other)}`).waitFor();
    db.prepare('DELETE FROM film_render WHERE photo_id = ? AND look_id = ?').run(lead, other); await bar.getByRole('link', { name: 'Choose more' }).click(); await page.locator('summary', { hasText: 'All other photos' }).click(); await page.locator(`.cell[data-shot="${gone}"] .pick`).click(); await size(3);
    await bar.getByRole('link', { name: 'Back to upload' }).click(); await row.getByText("1 photo shown without the film, which isn't made yet.").waitFor(); assert.equal(await row.getByRole('link', { name: /^Make the film pictures/ }).getAttribute('href'), `#whole/${run}/${proposal}/upload`);
    db.prepare("INSERT INTO film_render (photo_id, look_id, problem) VALUES (?, ?, '')").run(lead, other); await page.reload(); await row.waitFor(); assert.equal(await row.locator('.nofilm').count(), 0);
    // Its post opens over the page. Another opening keeps what was typed below, Undo brings the old one back, and closing keeps every change. Nothing in it is cut off, at any width.
    { const words = 'Every door is a different blue.', facts = 'Film look: Made-up\nWhere: Farhaven', text = page.locator('#posttext'), saved = async (want: string) => { const now = () => (db.prepare('SELECT text FROM post').get() as { text: string }).text; for (let i = 0; i < 60 && now() !== want; i++) await page.waitForTimeout(50); assert.equal(now(), want); };
      assert.equal(await row.locator('[data-post]').innerText(), 'Draft a post'); db.prepare('INSERT INTO post (proposal_id, text, stats, openings, shots) VALUES (?, ?, \'{}\', ?, ?)').run(proposal, `${words}\n\n${facts}`, JSON.stringify([words, 'Not even the dog.']), JSON.stringify(its().shots));
      await page.reload(); await row.getByText(words).waitFor(); await row.getByRole('button', { name: /^See the post/ }).click(); await text.fill(`${words}\n\n${facts}\nMine`); await page.locator('#postmore').click(); await page.locator('#toast').getByText('A new opening.').waitFor(); assert.equal(await text.inputValue(), `Not even the dog.\n\n${facts}\nMine`);
      for (const [width, height] of [[390, 700], [820, 900], [1530, 600], [2200, 1200]]) { await page.setViewportSize({ width, height }); wrong.push(...(await page.evaluate(`(() => { const d = document.getElementById('post'), b = d.getBoundingClientRect(); return [...d.querySelectorAll('button, textarea, h1')].filter((x) => x.checkVisibility()).flatMap((x) => { x.scrollIntoView({ block: 'nearest', behavior: 'instant' }); const r = x.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return r.left < b.left || r.right > b.right || x.scrollWidth > x.clientWidth + 1 || !x.contains(hit) && !hit?.closest('#toast') ? [x.id + ' is cut off or covered'] : []; }); })()`) as string[]).map((f) => `the post, ${width} wide: ${f}`)); } assert.equal(wrong.join('\n'), '');
      await page.setViewportSize({ width: 1530, height: 900 }); await page.locator('#toast').getByRole('button', { name: 'Undo' }).click(); await text.press('End'); await text.pressSequentially(' 7'); await page.locator('#postclose').click(); await saved(`${words}\n\n${facts}\nMine 7`); await row.getByText(words).waitFor(); }
    // Cutting them all takes it off the page. One press puts it back.
    await page.goto(`${at}#narrow/${run}/${proposal}/upload`); for (let n = 3; n > 0; n--) { await page.locator('.wall.narrow .pick').first().click(); await page.waitForFunction((k: number) => (globalThis as any).document.querySelectorAll('.wall.narrow .cell').length === k, n - 1); } await bar.getByText('No photos left').waitFor(); assert.equal(its().final, false);
    await page.locator('#cut').evaluate((d: any) => { d.open = true; }); for (let n = 1; n <= 3; n++) { await page.locator('#cut [data-back]').last().click(); await page.waitForFunction((k: number) => (globalThis as any).document.querySelectorAll('.wall.narrow .cell').length === k, n); }
    await bar.getByRole('button', { name: 'Put it back on upload' }).click(); await page.waitForURL((u: URL) => u.hash === `#upload/${run}`); assert.deepEqual([its().final, its().narrowed, its().shots.length], [true, true, 3]); for (const s of was.shots) assert.ok(its().shots.includes(s)); act(db, { do: 'order', album, shots: was.shots }, rev(db)); act(db, { do: 'film', album, film: '' }, rev(db)); }
  await page.goto(`${at}#whole/${run}/${proposal}`); await page.reload();

  // Each kind of film has the ground here that it has on Compare films, from edge to edge, also when the rows run past the window.
  const groundsOf = (of: string): Promise<any[]> => page.locator(of).evaluateAll((x: any[]) => { const main = x[0].closest('main').getBoundingClientRect(); return x.map((e) => { const r = e.getBoundingClientRect(); return { colour: (globalThis as any).getComputedStyle(e).backgroundColor, name: e.querySelector('h2').textContent, across: r.left <= main.left + 1 && r.right >= main.right - 1 }; }); });
  await page.goto(`${at}#films/${run}/${proposal}`); await page.waitForSelector('.kind'); const compared = new Map((await groundsOf('.kind')).map((g: any) => [g.name, g.colour]));
  await page.goto(`${at}#whole/${run}/${proposal}`); await page.waitForSelector('.whole.one'); const oneOf = await groundsOf('.whole.one'); assert.ok(oneOf[0].across); assert.equal(oneOf[0].colour, compared.get(oneOf[0].name));
  await page.getByRole('button', { name: 'All films' }).click(); for (const size of ['0', '100']) { await page.locator('#size').fill(size); const rows = await groundsOf('.family'); assert.ok(rows.length); assert.equal(new Set(rows.map((r: any) => r.name)).size, rows.length); for (const r of rows) { assert.ok(r.across, `${r.name} at ${size}`); assert.equal(r.colour, compared.get(r.name)); } }
  await page.locator('#size').fill('0'); await page.getByRole('button', { name: 'One film' }).click();
  // A row for each film holds the whole album. Made larger it runs past the window, and then all rows go along together.
  await page.getByRole('button', { name: 'All films' }).click(); assert.equal(await page.locator('.rows section').count(), all); assert.equal(await page.locator('.rows section').first().locator('.ph').count(), shots.length);
  await page.locator('#size').fill('0'); assert.equal(await page.locator('#along').isVisible(), false); await page.locator('#size').fill('100'); await page.setViewportSize({ width: 1000, height: 900 });
  if (await page.locator('#along').isVisible()) { const left = () => page.locator('.rows section .ph:first-child').evaluateAll((x: any[]) => x.map((e) => Math.round(e.getBoundingClientRect().left))), was = await left(); await page.getByRole('button', { name: 'Later photos' }).click(); await page.waitForTimeout(700); const at = await left(); assert.ok(at[0] < was[0]); assert.equal(new Set(at).size, 1); }
  await page.locator('#size').fill('0'); await page.getByRole('button', { name: 'One film' }).click(); await page.setViewportSize({ width: 1530, height: 900 });

  // A standout has a star beside the circle, clear of both buttons at the smallest size, chosen or not. It can be turned off.
  db.prepare("INSERT INTO proposal_shot VALUES (?,?,'member',0)").run(proposal, shots[0].id); await page.goto(`${at}#album/${run}/${proposal}`); await page.reload(); await page.locator('#size').fill('260'); const stars = page.locator('.cell .star');
  assert.equal(await stars.count(), 1); assert.deepEqual(await page.evaluate(`(() => { const c = document.querySelector('.cell .star').closest('.cell'), b = (q) => c.querySelector(q).getBoundingClientRect(); return [b('.badge').right <= b('.star').left, b('.star').right <= b('.larger').left]; })()`), [true, true]);
  await page.locator('#labels').uncheck(); assert.equal(await stars.isVisible(), false); await page.locator('#labels').check(); assert.equal(await stars.isVisible(), true); db.prepare('DELETE FROM proposal_shot WHERE proposal_id = ?').run(proposal);

  // An album has no shape until you say so. Then a photo you chose shows its crop, and a drag moves it. The others stay whole, and a press chooses one without moving anything.
  const albumNow = () => pickerState(db, run).proposals.find((p) => p.id === proposal)!.album!, settle = async (ok: () => boolean, what: string) => { for (let i = 0; i < 60; i++) { if (ok()) return; await page.waitForTimeout(50); } assert.fail(what); }, needs = () => albumNow().shape;
  db.prepare("UPDATE album SET shape = '' WHERE id = ?").run(album);
  await page.goto(`${at}#album/${run}/${proposal}`); await page.reload(); await page.getByText('Which way round is this album?').waitFor(); assert.equal(await page.locator('.cropped').count(), 0);
  // However you go on without a shape, the film pages ask first. One press answers, and opens the page you were going to.
  assert.equal(needs(), ''); await page.locator('#bar').getByRole('link', { name: 'Compare films' }).click(); await page.getByRole('heading', { name: 'Portrait or landscape?' }).waitFor(); assert.equal(await page.locator('.filmwall').count(), 0);
  for (const name of ['films', 'whole']) for (const width of [390, 1000, 1530, 2200]) { await page.setViewportSize({ width, height: 900 }); await page.goto(`${at}#${name}/${run}/${proposal}`); await page.reload(); await page.getByRole('heading', { name: 'Portrait or landscape?' }).waitFor(); assert.equal(await page.locator('#bar').isVisible(), false); wrong.push(...(await page.evaluate(`(${CHECK})([0, 0])`) as string[]).map((f) => `asking on ${name}, ${width} wide: ${f}`)); }
  await page.setViewportSize({ width: 1530, height: 900 }); await page.goto(`${at}#films/${run}/${proposal}`); await page.reload(); await page.locator('.bothways [data-shape=landscape]').click(); await page.locator('.filmwall').first().waitFor(); assert.equal(needs(), 'landscape');
  await page.goto(`${at}#album/${run}/${proposal}`); await page.locator('[data-shape=portrait]').click(); await page.locator('[data-shape=portrait][aria-pressed=true]').waitFor(); assert.equal(albumNow().shape, 'portrait'); await page.locator('details.section').last().evaluate((d: any) => { d.open = true; });
  const tile = page.locator('.cell').first(), shot = Number(await tile.getAttribute('data-shot')), chosen = albumNow().shots.length; await tile.scrollIntoViewIfNeeded(); await page.waitForTimeout(200);
  const pull = async (by: number) => { const r = (await tile.locator('.pick').boundingBox())!, x = r.x + r.width / 2, y = Math.max(r.y + 60, 300); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + by / 2, y); await page.mouse.move(x + by, y); await page.mouse.up(); };
  await pull(80); await settle(() => albumNow().crops[shot] > .5, 'the crop follows the drag'); assert.equal(albumNow().shots.length, chosen); const moved = albumNow().crops[shot];
  const was1 = albumNow().crops[shot]; await tile.locator('.pick').focus(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await settle(() => Math.abs(albumNow().crops[shot] - was1 - .1) < .01, 'the arrow keys move it, and it is saved');
  // Taken out, it is whole again, with nothing to drag, and its crop is kept for when you choose it again.
  const crop1 = albumNow().crops[shot], size = async () => { const r = (await tile.locator('.pick').boundingBox())!; return [r.width, r.height].map(Math.round).join('x'); }, size1 = await size();
  await tile.locator('.pick').click(); await settle(() => albumNow().shots.length === chosen - 1, 'a press still takes it out'); await page.waitForFunction(() => !(globalThis as any).document.querySelector('.cell').matches('.cropped, .chosen')); assert.equal(await size(), size1);
  await pull(80); await tile.locator('.pick').focus(); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(800); assert.equal(albumNow().crops[shot], crop1); assert.equal(albumNow().shots.length, chosen - 1);
  assert.equal(await page.locator('.cell.cropped:not(.chosen)').count(), 0); await tile.locator('.pick').click(); await page.locator('.cell.chosen.cropped').first().waitFor(); await settle(() => albumNow().shots.length === chosen, 'and puts it back'); assert.equal(albumNow().crops[shot], crop1); assert.equal(await tile.evaluate((e: any) => e.matches('.cropped')), true);
  for (const shape of ['portrait', 'landscape'] as const) { act(db, { do: 'shape', album, shape }, rev(db)); for (const name of ['album', 'narrow', 'films', 'whole', 'upload']) for (const width of [390, 1000, 1530, 2200]) {
    await page.setViewportSize({ width, height: 900 }); await page.goto(`${at}#${name}/${run}/${proposal}`); await page.reload(); await page.waitForSelector('main > :not(.quiet)');
    for (const place of [0, 90, 1]) wrong.push(...(await page.evaluate(`(${CHECK})([0, ${place}])`) as string[]).map((f) => `${shape} ${name}, ${width} wide, scrolled ${place}: ${f}`)); } }
  assert.equal(wrong.join('\n'), ''); await page.setViewportSize({ width: 1530, height: 900 });

  // Narrowing down: a press cuts a photo, a drag still only moves the crop, and a cut photo can come back. The aim guides, and only Done says that these are the ones.
  db.prepare('UPDATE album SET narrowed = 0, target = 0 WHERE id = ?').run(album); act(db, { do: 'shape', album, shape: 'portrait' }, rev(db)); act(db, { do: 'target', album, size: 2 }, rev(db));
  await page.goto(`${at}#album/${run}/${proposal}`); await page.reload(); await page.locator('#bar').getByRole('link', { name: 'Narrow down' }).click(); await page.getByRole('heading', { name: '3 down to 2' }).waitFor(); await page.getByRole('button', { name: 'Keep all 3' }).waitFor();
  for (const width of [390, 820, 1000, 1530, 2200]) for (const size of [0, 1000]) { await page.setViewportSize({ width, height: 900 }); for (const place of [0, 90, 0.5, 1]) wrong.push(...(await page.evaluate(`(${CHECK})([${size}, ${place}])`) as string[]).map((f) => `narrow, ${width} wide, size ${size}, scrolled ${place}: ${f}`)); }
  assert.equal(wrong.join('\n'), ''); await page.setViewportSize({ width: 1530, height: 900 }); await page.locator('#size').fill('300'); await page.evaluate('scrollTo(0, 0)');
  // Keeping more than you aimed for asks first, and says so when it is also more than a post takes. Nothing changes until you say yes.
  const sure = page.locator('#sure'), keep = () => page.getByRole('button', { name: /^Keep all/ }).click();
  for (const width of [390, 1530]) { await page.setViewportSize({ width, height: 900 }); await keep(); await sure.getByText("That's 3 photos. You aimed for 2.").waitFor(); const b = (await sure.boundingBox())!; assert.ok(b.x >= 0 && b.x + b.width <= width && b.height < 400); await sure.getByRole('button', { name: 'Keep cutting' }).click(); assert.equal(await sure.isVisible(), false); }
  await keep(); await page.keyboard.press('Escape'); assert.equal(await sure.isVisible(), false); assert.equal(albumNow().narrowed, false);
  await keep(); await sure.getByRole('button', { name: 'Yes, keep all 3' }).click(); await page.locator('.filmwall').first().waitFor(); assert.equal(albumNow().narrowed, true); assert.equal(albumNow().shots.length, 3); await page.goto(`${at}#narrow/${run}/${proposal}`); await page.getByText('Keeping all 3').waitFor();
  db.prepare('UPDATE album SET narrowed = 0 WHERE id = ?').run(album); await page.goto(`${at}#narrow/${run}/${proposal}`); await page.reload(); await page.locator('#size').fill('300');
  const cells = page.locator('.wall.narrow .cell'), cell2 = cells.nth(1), cut = Number(await cell2.getAttribute('data-shot')), settleCells = async (n: number) => { for (let i = 0; i < 60 && await cells.count() !== n; i++) await page.waitForTimeout(50); assert.equal(await cells.count(), n); };
  { const b = (await cell2.locator('.pick').boundingBox())!, x = b.x + b.width / 2, y = b.y + b.height / 2, had = albumNow().crops[cut]; await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 20, y); await page.mouse.move(x + 40, y); await page.mouse.up(); await settle(() => albumNow().crops[cut] !== had, 'a drag moves the crop'); assert.equal(albumNow().shots.length, 3); }
  await cell2.locator('.pick').click(); await settle(() => albumNow().shots.length === 2, 'a press cuts it'); assert.deepEqual(albumNow().cut, [cut]); await page.getByRole('button', { name: 'Done, compare films' }).waitFor(); await settleCells(2);
  await page.locator('#cut summary').click(); await page.locator(`[data-back="${cut}"]`).click(); await settle(() => albumNow().shots.length === 3, 'it comes back'); await settleCells(3); assert.deepEqual(albumNow().cut, []); await page.getByRole('heading', { name: '3 down to 2' }).waitFor();
  await page.getByRole('button', { name: 'Aim for one more' }).click(); await settle(() => albumNow().target === 3, 'the aim is saved'); assert.equal(albumNow().shots.length, 3); assert.equal(albumNow().narrowed, false);
  await page.getByRole('button', { name: 'Put in order' }).click(); await page.getByText('1, cover').waitFor(); assert.equal(wrong.push(...(await page.evaluate(`(${CHECK})([0, 0])`) as string[])), 0);
  // Here a drag moves the photo to another place, and its crop stays. Esc puts it back, a press opens it, and the arrows do the same without a mouse. Undo takes back a whole drag.
  { const its = page.locator('.order li'), on = async () => (await its.evaluateAll((x: any[]) => x.map((l) => Number(l.dataset.shot)))) as number[], was = albumNow().shots, crops = JSON.stringify(albumNow().crops), same = async (want: number[], why: string) => { await settle(() => albumNow().shots.join() === want.join(), why); for (let i = 0; i < 40 && (await on()).join() !== want.join(); i++) await page.waitForTimeout(50); assert.deepEqual(await on(), want, why); };
    const lift = async (from: number, to: number) => { await page.waitForTimeout(250); const [a, b] = [(await its.nth(from).locator('.ph').boundingBox())!, (await its.nth(to).locator('.ph').boundingBox())!]; await page.mouse.move(a.x + 60, a.y + 60); await page.mouse.down(); await page.mouse.move(a.x + 75, a.y + 60); await page.mouse.move(b.x + 50, b.y + 50, { steps: 8 }); await page.locator('.lifted').waitFor(); };
    const turned = [was[1], was[2], was[0]]; await lift(0, 2); assert.deepEqual(await on(), turned); assert.deepEqual(albumNow().shots, was); await page.keyboard.press('Escape'); assert.deepEqual(await on(), was); assert.equal(await page.locator('.lifted').count(), 0); await page.mouse.up(); assert.equal(await page.locator('#big').isVisible(), false); assert.deepEqual(albumNow().shots, was);
    await lift(0, 2); await page.mouse.up(); await same(turned, 'a drag moves the photo'); assert.equal(JSON.stringify(albumNow().crops), crops); assert.equal(await page.locator('#big').isVisible(), false); assert.match(await its.first().innerText(), /^1, cover/); assert.match(await page.locator('.reel .slide').first().getAttribute('aria-label') ?? '', new RegExp(pickerState(db, run).shots[was[1]].name));
    await page.locator('#bar').getByRole('button', { name: 'Undo' }).click(); await same(was, 'undo takes the drag back');
    await its.first().getByRole('button', { name: /later$/ }).click(); await page.keyboard.press('Enter'); await same(turned, 'two quick presses move it two places'); await its.last().getByRole('button', { name: /earlier$/ }).click(); await its.nth(1).getByRole('button', { name: /earlier$/ }).click(); await same(was, 'and back');
    await its.first().locator('.ph').click(); await page.locator('#big').waitFor(); await page.keyboard.press('Escape'); assert.equal(await page.locator('#big').isVisible(), false); }
  await page.goto(`${at}#whole/${run}/${proposal}`); await page.locator('#bar').getByRole('link', { name: 'Narrow down' }).click(); await page.getByRole('button', { name: 'Done, compare films' }).click(); await page.locator('.filmwall').first().waitFor(); assert.equal(albumNow().narrowed, true);

  // How far the photos are with being ready for films, in every state it can be in, beside a step of Claude's and film previews that run at the same time.
  const now = { state: 'running', trip: run, name: 'A trip', started: new Date().toISOString(), logs: '', error: '', done: 3, total: 9 };
  let mock: any = {};
  await page.route(/api\/(state|job)/, async (r: any) => { const s = await (await r.fetch()).json(); await r.fulfill({ json: { ...s, ...mock, queue: { ...s.queue, ready: { trip: run, name: 'A trip', done: 212, total: 410, bad: 0, mins: 80, problem: '', spares: { done: 12, total: 191, bad: 0, mins: 20, state: mock.ready?.state === 'done' ? 'working' : 'waiting' }, ...mock.ready }, asked: { items: mock.asked ?? [], spent: false, alone: mock.alone ?? [] }, ...(mock.items && { items: mock.items }), ...(mock.early && { early: mock.early }), yielding: !!mock.yielding } } }); });
  const says = { off: 'Films not ready yet', working: 'Getting photos ready for films', waiting: 'Getting photos ready for films', paused: 'Getting photos ready: paused', stopped: 'Getting photos ready: stopped', done: 'Films ready' };
  for (const [state, words] of Object.entries(says)) for (const width of [390, 1000, 1530]) {
    mock = { ready: { state, problem: state === 'stopped' ? 'Lightroom Classic was closed.' : '' }, ...(state === 'waiting' && { job: { ...now, step: 'look', stage: 'describe the photos' }, filming: { ...now, step: 'films', stage: 'put on the films', kind: 'three', album: proposal, title: 'Faces That Look Back' } }) };
    await page.setViewportSize({ width, height: 900 }); await page.goto(`${at}#films/${run}/${proposal}`); await page.reload(); await page.waitForSelector('main > :not(.quiet)');
    if (width < 900) { await page.locator('#unfold').click(); await page.waitForSelector('#side a'); }
    assert.match(await page.locator('#status').innerText(), new RegExp(words)); assert.equal(await page.locator('#status .line.on').count(), state === 'waiting' ? 1 : 0); assert.equal(await page.locator('#status .plus').count(), state === 'waiting' ? 1 : 0);
    wrong.push(...(await page.evaluate(`(${CHECK})([0, 0, ${width < 900}])`) as string[]).map((f) => `ready ${state}, ${width} wide: ${f}`));
  }
  assert.equal(wrong.join('\n'), '');
  // It says so once when the last photo is ready, and film previews never hold up a step of Claude's.
  mock = { ready: { state: 'working' }, filming: { ...now, step: 'films', stage: 'put on the films', kind: 'three', album: proposal, title: 'Faces That Look Back' } };
  await page.goto(`${at}#look/${run}`); await page.reload(); await page.waitForSelector('#status [data-of=ready].back'); assert.equal(await page.getByRole('button', { name: 'Show Claude the photos' }).isEnabled(), true);
  mock = { ready: { state: 'done', done: 410 } }; await page.waitForSelector('#status .isready'); await page.getByText('every photo is ready for films').waitFor();
  // A count says what it counts. Comparisons and batches show a percentage, because they would be read as photos.
  for (const [step, stage, said] of [['prepare', 'read photos', '312 of 600 photos'], ['prepare', 'group near-identical photos', 'Spotting lookalikes: 38%'], ['look', 'choose the best of near-identical photos', 'Picking the best of the lookalikes: 38%'], ['look', 'describe every photo', 'Writing a note on every photo: 38%']]) {
    const [done, total] = stage === 'read photos' ? [312, 600] : [1300, 3359];
    mock = { ready: { state: 'working' }, job: { ...now, step, stage, done, total } };
    await page.goto(`${at}#${step === 'prepare' ? 'read' : 'look'}/${run}`); await page.reload(); await page.waitForSelector('main .onit');
    assert.equal(await page.locator('main progress').count(), 0); assert.equal(await page.locator('#status [data-of=job] .far').innerText(), said); assert.equal(await page.locator('#status [data-of=ready] .far').innerText(), '212 of 410 photos');
    if (process.env.SHOTS) for (const width of [1000, 1530]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: `${process.env.SHOTS}/${stage.split(' ')[0]}-${width}.png` }); }
  }
  // Lightroom's progress beside it must not look like something this step waits for.
  mock = { ready: { state: 'working' }, job: null }; await page.goto(`${at}#look/${run}`); await page.reload(); await page.getByText("This doesn't wait for it.").waitFor();
  if (process.env.SHOTS) for (const width of [390, 1000, 1382, 2200]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: `${process.env.SHOTS}/look-ready-${width}.png` }); }
  await page.setViewportSize({ width: 1530, height: 900 }); await page.getByText('Uses your Claude plan: about').waitFor();
  // One press starts it, with nothing to confirm. What it costs is said beside the button.
  let runs: string[] = []; await page.route(/api\/(plan|run)$/, async (r: any) => { runs.push(`${r.request().url().split('/').at(-1)} ${r.request().postDataJSON().step}`); await r.fulfill({ json: { job: null } }); });
  await page.getByRole('button', { name: 'Show Claude the photos' }).click(); for (let i = 0; i < 60 && !runs.length; i++) await page.waitForTimeout(50); await page.waitForTimeout(100); assert.deepEqual(runs, ['run look']);
  // What goes to the Bin still asks first.
  await page.goto(`${at}#reset/${run}`); await page.unroute(/api\/(plan|run)$/); await page.getByRole('button', { name: 'See what goes' }).click(); await page.getByRole('button', { name: 'Reset the trip' }).waitFor();
  // The status is always there, in at most two lines, and says so when nothing runs. All jobs has the rest, with what waits for each. It is on the start page too, and in a few words when the panel is hidden.
  const box = page.locator('#status'), sheet = page.locator('#jobs'), open = async () => { if (!await sheet.evaluate((d: any) => d.open)) await page.locator('#alljobs').click(); await sheet.locator('.sheet').waitFor(); await page.waitForTimeout(260); }, spares = { done: 12, total: 191, bad: 0, mins: 20, state: 'working' }, still = { job: null, filming: null, copy: null };
  mock = { ...still, ready: { state: 'done', done: 410, spares: { ...spares, done: 191, state: 'done' } } }; await page.goto(`${at}#look/${run}`); await page.reload(); await box.getByText('Nothing is running.').waitFor();
  mock = { ...still, ready: { state: 'done', done: 410, spares } }; await page.reload(); await box.getByText('12 of 191 spare photos').waitFor(); await open(); assert.match(await sheet.innerText(), /Films ready[^]*Nothing waits for them, unless you swap one/); assert.equal(await box.getByText('Nothing is running.').count(), 0);
  mock = { ...still, job: { ...now, step: 'gather', stage: 'find photos for Red doors' }, filming: { ...now, step: 'films', stage: 'put the films on the photos', kind: 'three', album: proposal, title: 'Faces That Look Back' }, copy: { ...now, step: 'export', stage: 'copy', album: proposal, title: 'Faces That Look Back' }, ready: { state: 'waiting' } };
  await page.reload(); await box.getByText('+2').waitFor(); assert.deepEqual(await box.locator('.line').evaluateAll((x: any[]) => x.map((e) => e.dataset.of)), ['films', 'ready']); await open(); await sheet.getByText('Red doors').waitFor(); assert.deepEqual(await sheet.locator('.job').evaluateAll((x: any[]) => x.map((e) => e.dataset.of)), ['films', 'job', 'copy', 'ready']); for (const words of ["Only this theme's photos wait for it.", "Only this album's film previews wait for it.", 'Nothing waits for this.', 'Waiting while your film previews are made.']) assert.equal(await sheet.getByText(words).count(), 1, words);
  // New numbers go into the page without taking away the button you are about to press.
  await page.evaluate("window.stop1 = document.querySelector('#jobs [data-of=films] button')"); mock = { ...mock, filming: { ...mock.filming, done: 5, photos: 3 } }; await sheet.getByText('5 of 9 films, on 3 photos').waitFor(); await box.getByText('5 of 9 films', { exact: true }).waitFor(); assert.equal(await page.evaluate("window.stop1.isConnected"), true); assert.equal(await sheet.locator('.filmstrip').getAttribute('aria-valuenow'), '55');
  // Escape closes it, and leaves the page and the focus where they were. A link in it closes it too. How long is left comes from how fast this stage has gone.
  await page.goto(`${at}#whole/${run}/${proposal}`); await page.reload(); await page.evaluate('scrollTo(0, 120)'); const held0 = await page.evaluate('scrollY'); await open(); await page.keyboard.press('Space'); assert.equal(await page.evaluate("document.body.classList.contains('filmsoff')"), false); assert.equal(await sheet.evaluate((d: any) => d.open), false); await open(); await page.keyboard.press('Escape'); assert.equal(await page.evaluate('scrollY'), held0); assert.equal(await page.evaluate('document.activeElement.id'), 'alljobs');
  mock = { ...mock, filming: { ...mock.filming, done: 6, total: 9, from: 0, since: Date.now() - 600_000 } }; await box.getByText('5 min left').waitFor(); await open(); await sheet.getByText('About 5 minutes left').waitFor(); await sheet.locator('[data-of=copy] a').click(); await page.waitForURL((u: URL) => u.hash === `#upload/${run}`); assert.equal(await sheet.evaluate((d: any) => d.open), false);
  await page.evaluate("localStorage.setItem('panel', 'off')"); await page.reload(); await page.locator('#jobsay', { hasText: 'and 2 more running' }).click(); await sheet.locator('.sheet').waitFor(); await page.keyboard.press('Escape'); assert.equal(await page.evaluate('document.activeElement.id'), 'jobsay'); mock = { ...still, ready: { state: 'off' } }; await page.reload(); await page.locator('#jobsay', { hasText: 'Nothing is running' }).waitFor(); await page.evaluate("localStorage.setItem('panel', 'on')");
  await page.goto(at); await page.reload(); await page.locator('main #status').waitFor();
  const until0 = async (ok: () => Promise<boolean>) => { for (let i = 0; i < 60; i++) { if (await ok()) return; await page.waitForTimeout(50); } assert.fail('waited too long'); };
  // The queue: each album can move, the ends can't go further, and the focus follows the one that moved.
  const line = (id: number, title: string, more = {}) => ({ id, album: 900 + id, kind: 'three', looks: [], title, trip: run, problem: '', logs: '', togo: 0, ...more }), order = () => sheet.locator('.turns > li').evaluateAll((x: any[]) => x.map((e) => Number(e.dataset.of))); let moves: any[] = [];
  mock = { ...still, filming: { ...now, step: 'films', stage: 'put the films on the photos', kind: 'three', album: proposal, title: 'Faces That Look Back' }, items: [line(1, 'Red doors'), line(2, 'One very long name for an album about the evening light', { kind: 'whole', looks: ['a', 'b'], togo: 28 }), line(3, 'Circles')] };
  await page.route(/api\/film-queue/, async (r: any) => { const b = r.request().postDataJSON(); moves.push(b); if (b.to === 'up') mock = { ...mock, items: [mock.items[0], mock.items[2], mock.items[1]] }; if (b.to === 'now') mock = { ...mock, yielding: true }; await r.fulfill({ json: { ...await (await fetch(`${at}api/state?trip=${run}`)).json() as any, ...mock, queue: { items: mock.items, held: '', ready: null, asked: { items: [], spent: false }, yielding: !!mock.yielding } } }); });
  for (const width of [390, 1000, 1530]) { await page.setViewportSize({ width, height: 900 }); await page.goto(`${at}#films/${run}/${proposal}`); await page.reload(); await page.waitForSelector('main > :not(.quiet)'); if (width < 900) await page.locator('#unfold').click(); await box.locator('.waits', { hasText: '3' }).waitFor(); wrong.push(...(await page.evaluate(`(${CHECK})([0, 0, ${width < 900}])`) as string[]).map((f) => `queue in short, ${width} wide: ${f}`)); await open(); await sheet.getByText('Paused, 28 pictures to go').waitFor(); wrong.push(...(await page.evaluate(`(${CHECK})([0, 0, false, true])`) as string[]).map((f) => `queue, ${width} wide: ${f}`)); } assert.equal(wrong.join('\n'), '');
  assert.equal(await sheet.getByRole('button', { name: 'Move Red doors up' }).isDisabled(), true); assert.equal(await sheet.getByRole('button', { name: 'Move Circles down' }).isDisabled(), true);
  await sheet.getByRole('button', { name: 'Move Circles up' }).click(); await until0(async () => (await order()).join() === '1,3,2'); assert.equal(await page.evaluate("document.activeElement.getAttribute('aria-label')"), 'Move Circles up');
  await sheet.getByRole('button', { name: 'Make Circles now' }).click(); await sheet.getByText('Pausing, so').waitFor(); assert.deepEqual(moves.map((m) => [m.move, m.to]), [[3, 'up'], [3, 'now']]); assert.equal(await sheet.locator('#toast', { hasText: 'Circles goes next' }).isVisible(), true); assert.equal(await sheet.getByRole('button', { name: /^Make / }).count(), 0); await page.unroute(/api\/film-queue/);

  // Every Claude button can be pressed while something else runs. What waits is listed in turn, and one that couldn't start says why.
  const asked = [{ id: 1, step: 'look', trip: run, name: 'A trip', problem: '', about: [] }, { id: 2, step: 'gather', trip: run, name: 'A trip', problem: '', about: ['Red doors', 'Blue doors'] }, { id: 3, step: 'prepare', trip: null, name: 'One very long name for the next trip by the sea', problem: '', about: [] }, { id: 4, step: 'suggest', trip: run, name: 'A trip', problem: 'Claude has to look at the photos first.', about: [] }];
  mock = { ...still, done: { prepare: { photos: 3, shots: 3 } }, job: { ...now, trip: 900, name: 'Another trip', step: 'look', stage: 'describe every photo' } }; await page.setViewportSize({ width: 1530, height: 900 }); await page.goto(`${at}#look/${run}`); await page.reload(); await page.getByText('It will wait until Claude has looked at the photos of Another trip.').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Show Claude the photos' }).isEnabled(), true); mock = { ...mock, asked };
  for (const width of [390, 1000, 1530]) { await page.setViewportSize({ width, height: 900 }); await page.goto(`${at}#look/${run}`); await page.reload(); await page.waitForSelector('main > :not(.quiet)'); await page.locator('main').getByText('This is in the queue.').waitFor(); if (width < 900) await page.locator('#unfold').click();
    await box.getByText('Claude is looking').waitFor(); await box.locator('.needs').waitFor(); await open(); await sheet.getByText('One very long name').waitFor(); assert.match(await sheet.innerText(), /own themes: stopped[^]*has to look at the photos first[^]*Claude is looking[^]*Another trip[^]*look at your photos[^]*once Claude has looked[^]*Red doors, and 1 more[^]*2nd in line[^]*3rd in line/); wrong.push(...(await page.evaluate(`(${CHECK})([0, 0, false, true])`) as string[]).map((f) => `asked, all jobs, ${width} wide: ${f}`)); await page.keyboard.press('Escape');
    wrong.push(...(await page.evaluate(`(${CHECK})([0, 0, ${width < 900}])`) as string[]).map((f) => `asked, ${width} wide: ${f}`)); } assert.equal(wrong.join('\n'), '');

  // Film previews made before you ask are under what you did ask for, and never look like your turn or hold you up.
  const mine = { ...now, step: 'films', stage: 'put the films on the photos', kind: 'three', album: proposal, title: 'Faces That Look Back' }, soon = { items: [{ album: 901, kind: 'three', looks: [], title: 'Red doors', trip: run }, { album: 902, title: 'One very long name for an album about the evening light', kind: 'three', looks: [], trip: run }], left: [], problem: '' };
  for (const [name, set, says] of [['running', { filming: { ...mine, early: true }, early: soon }, /In the background[^]*ahead of time[^]*3 of 9[^]*2 more albums/], ['waiting', { filming: mine, items: [line(1, 'Circles')], early: soon }, /Making film previews[^]*Circles[^]*In the background[^]*waiting[^]*Red doors[^]*while what you asked for/], ['stopped', { early: { ...soon, problem: 'Lightroom Classic was closed.' } }, /In the background[^]*stopped[^]*was closed/]] as const) for (const width of [390, 1000, 1530]) {
    mock = { ...still, ready: { state: name === 'stopped' ? 'stopped' : 'waiting' }, ...set }; await page.setViewportSize({ width, height: 900 }); await page.goto(`${at}#films/${run}/${proposal}`); await page.reload(); await page.waitForSelector('main > :not(.quiet)'); if (width < 900) await page.locator('#unfold').click();
    await box.locator('[data-of=early]').waitFor(); assert.equal(await box.locator('[data-of=films]').count(), name === 'waiting' ? 1 : 0); await open(); await sheet.locator('[data-of=early] summary').click(); assert.match(await sheet.innerText(), says, name); wrong.push(...(await page.evaluate(`(${CHECK})([0, 0, false, true])`) as string[]).map((f) => `early ${name}, all jobs, ${width} wide: ${f}`)); await page.keyboard.press('Escape');
    wrong.push(...(await page.evaluate(`(${CHECK})([0, 0, ${width < 900}])`) as string[]).map((f) => `early ${name}, ${width} wide: ${f}`));
  } assert.equal(wrong.join('\n'), '');

  // Claude looks for its own themes by itself. The page says how that is going, and has a button only once it has stopped.
  const three = (have: number, more = {}) => ({ ...still, gate: { hidden: true, revealed: false, ready: false, have, need: 3 }, search: { held: null }, costs: { look: 2, problem: '' }, places: [], marking: { ask: 0, order: [], marks: {} }, done: { prepare: { photos: 3, shots: 3 }, look: {} }, ...more }), themes = flow.getByRole('link', { name: /Themes/ }), body = page.locator('main'), own = { ...now, step: 'suggest', stage: 'check every album', early: true };
  await page.setViewportSize({ width: 1530, height: 900 }); mock = three(2, { job: own }); await page.goto(`${at}#ideas/${run}`); await page.reload(); await body.getByText('Claude is hunting for its own themes').waitFor(); await flow.getByText('After set-up').waitFor(); assert.equal(await themes.count(), 0);
  assert.equal(await body.locator('progress').count(), 0); await box.locator('[data-of=job].back progress').waitFor(); await open(); await sheet.locator('aside [data-of=job]').getByRole('button', { name: 'Stop' }).waitFor(); await page.keyboard.press('Escape');
  mock = three(3, { job: own }); await page.reload(); await body.getByText('They join yours on Themes').waitFor(); await themes.getByText('Claude is hunting for its own').waitFor(); await press(/Themes/, '#themes'); await body.getByText('They land here').waitFor(); assert.equal(await body.getByText('Want a fresh batch?').count(), 0); await page.goto(`${at}#ideas/${run}`);
  mock = three(3, { job: { ...now, step: 'gather', stage: 'find photos for Red doors' }, alone: [{ trip: run, name: 'A trip' }] }); await page.reload(); await body.getByText('Claude hunts for its own themes next').waitFor(); await box.locator('[data-of=job].on').waitFor(); await open(); await sheet.getByText("Claude's own themes: waiting").waitFor(); await page.keyboard.press('Escape');
  mock = three(3, { marking: { ask: 9, order: [], marks: {} } }); await page.reload(); await body.getByRole('link', { name: 'mark what you like' }).waitFor();
  mock = three(3, { search: { held: { state: 'stopped', error: 'It broke.', logs: '' } } }); let sent: any; await page.reload(); await body.getByText('It broke.').waitFor(); await box.locator('[data-of=held].you').waitFor(); await themes.getByText("Claude's search has stopped").waitFor();
  for (const width of [390, 1000, 1530]) { await page.setViewportSize({ width, height: 900 }); wrong.push(...(await page.evaluate(`(${CHECK})([0, 0])`) as string[]).map((f) => `own search, ${width} wide: ${f}`)); } assert.equal(wrong.join('\n'), '');
  await page.route(/api\/run/, async (r: any) => { sent = r.request().postDataJSON(); mock = three(3, { job: own }); await r.fulfill({ json: { job: own } }); }); await body.getByRole('button', { name: 'Carry on' }).click(); await until0(async () => sent?.step === 'suggest'); await page.unroute(/api\/run/);
  // Once they may be seen, the page leads to them, but never takes away what you are typing.
  mock = three(2, { job: own }); await page.setViewportSize({ width: 1530, height: 900 }); await page.reload(); await page.locator('#idea').fill('half a thou'); mock = { ...three(3), gate: { hidden: false, revealed: true, ready: true, have: 3, need: 3 } };
  await page.getByRole('link', { name: 'See all the themes' }).waitFor({ timeout: 9000 }); assert.equal(await page.locator('#idea').inputValue(), 'half a thou'); await page.locator('#idea').fill(''); await page.reload(); await page.waitForURL((u: URL) => u.hash.startsWith('#themes'));
  mock = {}; await page.unroute(/api\/(state|job)/);

  // Naming places: real ones are offered to press and as you type, and nothing half-typed is lost or saved by accident.
  db.prepare("UPDATE outing SET name = 'By the river' WHERE run_id = ?").run(run);
  db.prepare("UPDATE outing SET name = 'Alfoma, Lisbon' WHERE run_id = ? AND start_shot = ?").run(run, shots[0].id);
  const names = () => (db.prepare('SELECT name FROM outing WHERE run_id = ? ORDER BY start_shot').all(run) as { name: string }[]).map((r) => r.name);
  const until = async (ok: () => unknown) => { for (let i = 0; i < 60; i++) { if (await ok()) return; await page.waitForTimeout(50); } assert.fail(`waited too long: ${ok}`); };
  let list = 'none', gets = 0;
  await page.route(/api\/(state|place|place-list)(\?|$)/, async (r: any) => {
    if (r.request().url().endsWith('place-list')) { gets++; list = 'ready'; const s = await (await fetch(`${at}api/state?trip=${run}`)).json() as any; return r.fulfill({ json: more(s) }); }
    const got = await r.fetch(), s = await got.json(); await r.fulfill({ status: got.status(), json: s.places ? more(s) : s });
  });
  const more = (s: any) => ({ ...s, placeList: { state: list, problem: '' }, places: s.places.map((p: any, i: number) => ({ ...p, ...(list === 'ready' && !p.confirmed && { near: [{ name: 'Alfama, Lisbon', kind: 'area', away: 'here' }, { name: 'Castelo de São Jorge, Lisbon', kind: 'castle', away: '300 m away' }], meant: i ? null : 'Alfama, Lisbon' }) })) });
  await page.route(/api\/names/, (r: any) => r.fulfill({ json: [{ name: 'Belém, Lisbon', kind: 'area', away: '6 km away' }, { name: 'Belém Tower, Lisbon', kind: 'tower', away: '6 km away' }] }));
  await page.setViewportSize({ width: 1530, height: 900 }); await page.goto(`${at}#places/${run}`); await page.reload(); await page.getByText('Did you mean').waitFor(); assert.equal(gets, 1);
  const boxes = page.locator('.placename input'), before1 = names();
  await boxes.nth(1).click(); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.type('belm'); await page.locator('.offers:visible li').first().waitFor();
  for (const width of [390, 1000, 1530]) { await page.setViewportSize({ width, height: 900 }); wrong.push(...(await page.evaluate(`(${CHECK})([0, 0])`) as string[]).map((f) => `places, ${width} wide: ${f}`)); }
  const other = page.locator('.place').nth(2).getByRole('button', { name: /^Confirm/ }); await other.evaluate((e: any) => e.click()); await until(async () => !(await other.count())); assert.equal(await boxes.nth(1).evaluate((b: any) => b === (globalThis as any).document.activeElement), true); assert.equal(await boxes.nth(1).inputValue(), 'belm'); assert.deepEqual(names(), before1); // drawn again while typing
  await page.keyboard.type('x'); await page.locator('.offers:visible li').first().waitFor(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await until(() => names()[1] === 'Belém Tower, Lisbon'); assert.equal(names()[1], 'Belém Tower, Lisbon');
  await page.locator('.meant button').click(); await page.locator('.meant').waitFor({ state: 'detached' }); assert.equal(names()[0], 'Alfama, Lisbon');
  await boxes.nth(2).fill('Our own corner'); await page.locator('.offers:visible li').first().waitFor(); await page.keyboard.press('Enter'); await until(() => names()[2] === 'Our own corner'); assert.equal(names()[2], 'Our own corner');
  await boxes.nth(2).fill('Bel'); await page.locator('.offers:visible li', { hasText: 'Tower' }).click(); await until(() => names()[2] === 'Belém Tower, Lisbon'); assert.equal(names()[2], 'Belém Tower, Lisbon');
  await page.unrouteAll({ behavior: 'ignoreErrors' }); assert.equal(wrong.join('\n'), '');

  // Confirming the last place opens the next step, with one button or one at a time. Coming back to change one doesn't.
  const asBefore = (db.prepare('SELECT stages FROM run WHERE id = ?').get(run) as { stages: string }).stages, unsure = () => db.prepare('UPDATE outing SET confirmed = 0 WHERE run_id = ?').run(run), all3 = page.getByRole('button', { name: 'Confirm all the named ones' }), single = page.locator('.place').getByRole('button', { name: 'Confirm', exact: true }), marks = () => page.waitForURL((u: URL) => u.hash === `#mark/${run}`);
  finishStage(db, run, 'look'); unsure(); await page.goto(`${at}#places/${run}`); await page.reload(); await all3.click(); await marks(); await page.locator('.choices').waitFor();
  await page.goBack(); await page.getByText('All confirmed.').waitFor(); await boxes.nth(0).fill('Another name'); await page.keyboard.press('Enter'); await until(() => names()[0] === 'Another name'); await page.waitForTimeout(200); assert.match(page.url(), /#places/);
  await page.locator('.place').first().getByRole('button', { name: /Confirmed/ }).click(); await single.waitFor(); await page.waitForTimeout(200); assert.match(page.url(), /#places/); await single.click(); await marks();
  db.prepare('UPDATE run SET stages = ? WHERE id = ?').run(asBefore, run);

  // Marking: an upright photo and a wide one get the same area, so no button moves, and it all fits the window. Reloading keeps your place.
  const wide = join(home, 'wide'); mkdirSync(wide); for (let i = 0; i < 4; i++) await photo(join(wide, `W${i}.jpg`), { seed: 90 + i * 11, minute: i * 70, ...(i % 2 && { orientation: 6 }) });
  const second = await prepare(db, log, wide, 'Both ways'), spots = () => page.evaluate("JSON.stringify([...document.querySelectorAll('main button, .canvas')].map((x) => { const r = x.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }))"), shape = () => page.evaluate("(async () => { const i = document.querySelector('.canvas img'); await i.decode(); return i.naturalWidth > i.naturalHeight; })()");
  for (const [width, height] of [[390, 760], [1000, 900], [1382, 1210], [2200, 1300]]) {
    await page.setViewportSize({ width, height }); await page.goto(`${at}#mark/${second}`); await page.evaluate('sessionStorage.clear()'); await page.reload(); await page.waitForSelector('.canvas img');
    const first = await spots(), shapes = new Set([await shape()]);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowRight'); shapes.add(await shape()); assert.equal(await spots(), first, `${width} wide, photo ${i + 2}`); }
    assert.equal(shapes.size, 2); assert.equal(await page.evaluate('document.documentElement.scrollHeight <= innerHeight'), true, `${width} wide: it fits`);
  }
  await page.goto(`${at}#mark/${second}`); await page.reload(); await page.waitForSelector('.canvas img'); await page.keyboard.press('ArrowLeft'); const here = await page.locator('.canvas img').getAttribute('src'); await page.reload(); await page.waitForSelector('.canvas img'); assert.equal(await page.locator('.canvas img').getAttribute('src'), here);
  // Q, W and E are the buttons from left to right, and three pressed at once are three photos.
  await page.evaluate('sessionStorage.clear()'); await page.reload(); await page.waitForSelector('.canvas img'); assert.deepEqual(await page.locator('.choices button').allTextContents(), ['Yes (Q)', 'Maybe (W)', 'No (E)']);
  await page.evaluate("for (const key of ['q', 'w', 'e']) document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))"); await page.getByText('3 of 4 marked').or(page.getByText("That's plenty")).first().waitFor(); await page.reload(); await page.waitForSelector('main h1');
  assert.deepEqual(db.prepare('SELECT mark FROM taste WHERE shot_id IN (SELECT shot_id FROM run_shot WHERE run_id = ?) ORDER BY mark').all(second).map((x: any) => x.mark), ['maybe', 'no', 'yes']);
  // Going through them again starts at the first, keeps a mark that is pressed again, goes on where it was after a reload, and ends by itself.
  for (const { id } of runShots(db, second)) db.prepare("INSERT INTO taste (shot_id, mark) VALUES (?, 'maybe') ON CONFLICT(shot_id) DO UPDATE SET mark = 'maybe'").run(id);
  await page.reload(); await page.getByRole('button', { name: 'Change my marks' }).click(); await page.getByText('1 of 4').waitFor(); assert.equal(await page.locator('.choices [aria-pressed=true]').textContent(), 'Maybe (W)');
  for (const width of [390, 1000, 1530, 2200]) { await page.setViewportSize({ width, height: 900 }); wrong.push(...(await page.evaluate(`(${CHECK})([0, 0])`) as string[]).map((f) => `marking again, ${width} wide: ${f}`)); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/again-${width}.png` }); }
  await page.keyboard.press('w'); await page.getByText('2 of 4').waitFor(); await page.keyboard.press('q'); await page.getByText('3 of 4').waitFor(); await page.waitForLoadState('networkidle'); await page.waitForTimeout(300); await page.reload(); await page.getByText('3 of 4').waitFor(); // a reload in the middle of saving would count as a mark that failed
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await page.getByText('4 of 4').waitFor(); await page.keyboard.press('e'); await page.getByText("That's plenty").waitFor(); assert.equal(wrong.join('\n'), '');
  if (process.env.SHOTS) for (const width of [390, 1000, 1530, 2200]) { await page.setViewportSize({ width, height: 1210 }); await page.screenshot({ path: `${process.env.SHOTS}/plenty-${width}.png` }); }
  await until(() => (db.prepare("SELECT COUNT(*) n FROM taste WHERE mark = 'no' AND shot_id IN (SELECT shot_id FROM run_shot WHERE run_id = ?)").get(second) as { n: number }).n === 1);
  assert.deepEqual(db.prepare('SELECT mark FROM taste WHERE shot_id IN (SELECT shot_id FROM run_shot WHERE run_id = ?) ORDER BY mark').all(second).map((x: any) => x.mark), ['maybe', 'maybe', 'no', 'yes']);
  // The same for one photo opened large: its buttons stay put.
  await page.setViewportSize({ width: 1382, height: 900 }); await page.goto(`${at}#places/${second}`); await page.reload(); await page.locator("main .ph").first().click(); const large = () => page.evaluate("JSON.stringify([...document.querySelectorAll('#big .viewer > button')].map((x) => x.getBoundingClientRect().x))"), held = await large(); await page.keyboard.press('ArrowRight'); assert.equal(await large(), held); await page.keyboard.press('Escape');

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

  // The films of each kind are shuffled on every visit, and the kinds stay in order. Whatever the page does by itself during a visit leaves the order alone.
  { const films = `${at}#films/${run}/${proposal}`, order = async () => { await page.waitForSelector('.filmwall h2'); return page.locator('.filmwall [data-look]').evaluateAll((x: any[]) => x.map((e) => e.dataset.look)) as Promise<string[]>; }, sorted = (x: string[]) => [...x].sort().join();
    const spot = () => page.evaluate('filmAt()') as Promise<{ film: string; part: number }>, same = async (was: { film: string; part: number }, what: string) => { const now = await spot(); assert.equal(now.film, was.film, what); assert.ok(Math.abs(now.part - was.part) < .01, what); };
    const top = (k: string) => page.evaluate(`Math.abs(document.querySelector('[data-kind*=" ${k} "]').getBoundingClientRect().top - document.querySelector('.tools').getBoundingClientRect().bottom) < 3`);
    await page.route('**/app.js', async (r: any) => { const was = await r.fetch(); await r.fulfill({ response: was, body: `${await was.text()}\nObject.assign(window, { load, draw, filmAt, loadAgain });` }); }); // what the page does by itself, to set off here
    await page.keyboard.press('Escape'); await page.goto(films); await page.reload(); const first = await order(); assert.equal(sorted(first), sorted(looks.map((l) => l.id))); assert.deepEqual([...new Set(first.map((l) => l.slice(0, -1)))], kinds);
    await page.reload(); const second = await order(); assert.notDeepEqual(second, first); assert.equal(sorted(second), sorted(first));
    const mid = second.findIndex((l) => l.startsWith('Negative')) + 2, go = async (l: string) => { await page.locator(`[data-look="${l}"]`).evaluate((e: any) => e.scrollIntoView({ block: 'center' })); await page.waitForTimeout(100); }; await go(second[mid]); const was = await spot();
    // Shortlisting, opening one large, the page drawing itself again, going to the shortlist and back, and loading again for an update.
    const press = page.locator(`[data-look="${second[mid]}"] figcaption button`).first(), n = its().previews.kept.length, kept0 = its().previews.kept.includes(second[mid]); await press.click(); await settled(n + (kept0 ? -1 : 1)); await press.click(); await settled(n); await page.locator(`[data-look="${second[mid]}"] .shots`).click(); assert.match(await page.locator('#big .about').textContent() ?? '', new RegExp(`${mid + 1} of 24$`)); await page.keyboard.press('Escape');
    await page.evaluate('load().then(draw)'); assert.deepEqual(await order(), second); await same(was, 'drawn again');
    await page.locator('#short').getByRole('link', { name: 'Compare my shortlist' }).click(); await page.waitForSelector('.whole'); await page.goBack(); assert.deepEqual(await order(), second); await page.waitForTimeout(100); await same(was, 'back from the shortlist');
    await Promise.all([page.waitForEvent('load'), page.evaluate('loadAgain()')]); assert.deepEqual(await order(), second); await page.waitForTimeout(100); await same(was, 'an update');
    // Loaded again by you, or opened from another page: a new order, from the start of the kind you were in.
    await page.reload(); const third = await order(); assert.notDeepEqual(third, second); await page.waitForTimeout(100); assert.equal(await top('Negative'), true);
    await go(third[17]); await page.goto(`${at}#album/${run}/${proposal}`); await page.locator('.filmwall').waitFor({ state: 'detached' }); await page.goto(films); assert.notDeepEqual(await order(), third); await page.waitForTimeout(100); assert.equal(await top('Slide'), true);
    // Films made while you look go last in their kind, and what you are looking at stays where it is, also when they come in above it.
    const late = ['BW1', 'BW3', 'Slide2'], lately = (sql: string) => { for (const { lead } of shots) for (const l of late) db.prepare(sql).run(lead, l); }; lately('DELETE FROM film_render WHERE photo_id = ? AND look_id = ?'); await page.reload(); const some = await order(); assert.equal(some.length, 21);
    await go(some.find((l) => l.startsWith('Slide'))!); const seen = await spot(); lately("INSERT INTO film_render (photo_id, look_id, problem) VALUES (?, ?, '')"); await page.evaluate('load().then(draw)'); const all = await order(); assert.equal(all.length, 24); assert.deepEqual(all.filter((l) => !late.includes(l)), some); await same(seen, 'more films came in');
    assert.deepEqual([all.slice(2, 4).sort().join(), all.filter((l) => l.startsWith('Slide'))[3]], ['BW1,BW3', 'Slide2']); await page.evaluate('scrollTo(0, 0)');
    if (process.env.SHUFFLED) for (const width of [1000, 1530, 2200]) { await page.setViewportSize({ width, height: 1210 }); for (const y of [0, 260, .5, 1]) { await page.evaluate(`scrollTo(0, ${y} > 1 ? ${y} : ${y} * document.documentElement.scrollHeight)`); await page.waitForTimeout(150); await page.screenshot({ path: `${process.env.SHUFFLED}/${width}-${y}.png` }); } } }
  await page.unroute('**/app.js'); await page.setViewportSize({ width: 1530, height: 900 });

  // Changing the film of the whole album stays on the same photo, and so does opening it large and closing it.
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/#whole/${run}/${proposal}`); await page.reload(); await page.getByRole('button', { name: 'One film' }).click();
  const place = () => page.locator('.where').textContent(), film = () => page.evaluate("[...document.querySelectorAll('.one .slide')].map((s) => s.querySelector('.with.on').dataset.film).join()");
  assert.equal(await film(), 'BW2,BW2,BW2'); await page.locator('.turn.next').click(); await page.locator('.where', { hasText: '2/3' }).waitFor();
  await page.keyboard.press('3'); assert.equal(await film(), 'Negative3,Negative3,Negative3'); assert.equal(await place(), '2/3');
  await page.locator('.one .slide').nth(1).click(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('2'); await page.keyboard.press('Escape'); await page.locator('.where', { hasText: '3/3' }).waitFor(); assert.equal(await film(), 'Instant1,Instant1,Instant1');
  await page.getByRole('button', { name: 'Use this film' }).click(); await page.locator('#wholeuse', { hasText: 'Instant' }).or(page.locator('#wholeuse [aria-pressed=true]')).first().waitFor(); assert.equal(pickerState(db, run).proposals[0].album!.film, 'Made-up Instant 1'); await page.locator('.where', { hasText: '3/3' }).waitFor();
  assert.equal(wrong.join('\n'), '');
});

test('start page: a trip still being read is named without a link, because it has no page yet', { skip: chromium ? false : 'Playwright is not installed' }, async (t) => {
  const db = openDb(), log = new Log('test', true), folder = join(home, 'reading'); mkdirSync(folder); await photo(join(folder, 'R0.jpg'), { seed: 700, minute: 0 }); const run = await prepare(db, log, folder, 'A trip that was read');
  const jobs = new Jobs(log), reading = (trip: number | null, name: string) => { jobs.current = { step: 'prepare', trip, name, folder: null, state: 'running', stage: 'find near-identical photos', done: 8, total: 10, started: new Date().toISOString(), error: '', logs: '' } as any; };
  const server = await serve(db, log, 0, jobs), browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 1530, height: 1210 } }), at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  t.after(async () => { await browser.close(); server.closeAllConnections(); server.close(); });
  const box = page.locator('#status'), name = 'A made-up trip'; reading(null, name);
  for (const width of [390, 1000, 1530, 2200]) {
    await page.setViewportSize({ width, height: 1210 }); await page.goto(at); await page.reload(); await box.getByText(name).waitFor(); assert.equal(await box.getByRole('link').count(), 0); await page.locator('#alljobs').click(); assert.equal(await page.locator('#jobs').getByRole('button', { name: 'Stop' }).count(), 1); await page.keyboard.press('Escape');
    assert.deepEqual(await page.evaluate(`(${CHECK})([0, 0])`), []); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/reading-${width}.png` });
  }
  // From another trip it leads to the start page, and a trip that has pages keeps its link.
  await page.setViewportSize({ width: 1530, height: 1210 }); await page.goto(`${at}#read/${run}`); await box.getByRole('link', { name }).click(); await page.waitForURL((u: URL) => u.hash === '#trips'); await page.locator('main h1', { hasText: 'Your trips' }).waitFor(); await box.getByText(name).waitFor(); assert.equal(await box.getByRole('link').count(), 0);
  reading(run, 'A trip that was read'); await page.reload(); await box.getByRole('link', { name: 'A trip that was read' }).click(); await page.waitForURL((u: URL) => u.hash === `#read/${run}`);
});

test('albums in the side panel: the most left to do first, your turn before what is being made, and never moving under your pointer', { skip: chromium ? false : 'Playwright is not installed' }, async (t) => {
  const db = openDb(), log = new Log('test', true), folder = join(home, 'order'); mkdirSync(folder);
  for (let i = 0; i < 3; i++) await photo(join(folder, `O${i}.jpg`), { seed: 700 + i * 9, minute: i * 70 });
  const run = await prepare(db, log, folder, 'A third trip'), shots = runShots(db, run), looks = db.prepare('SELECT id, name FROM look ORDER BY position').all() as { id: string; name: string }[];
  const names = ['Finished one', 'Waits in the queue', 'Being made', 'Ready to compare', 'Not begun', 'On the whole album', 'Asked for by hand', 'To narrow down'], id: Record<string, number> = {};
  names.forEach((title, i) => { id[title] = Number(db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?, ?, 'colour', 1, ?, ?)").run(run, title, i, JSON.stringify({ strangerSaid: [], same: 'What links them', different: '', films: [], fixes: [], spares: [], scores: {} })).lastInsertRowid); act(db, { do: 'pick', proposal: id[title] }, rev(db)); });
  finishStage(db, run, 'suggest'); finishStage(db, run, 'reveal'); finishStage(db, run, 'themes');
  const picture = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#865' } }).jpeg().toBuffer();
  for (const { lead } of shots) for (const l of ['base', ...looks.map((x) => x.id)]) { mkdirSync(dirname(filmPath(lead, l)), { recursive: true }); writeFileSync(filmPath(lead, l), picture); if (l === 'base') db.prepare("INSERT INTO film_base (photo_id, base) VALUES (?, '{}')").run(lead); else db.prepare("INSERT INTO film_render (photo_id, look_id, problem) VALUES (?, ?, '')").run(lead, l); }
  const state = () => pickerState(db, run).proposals, albumOf = (title: string) => state().find((p) => p.id === id[title])!.album!.id;
  for (const title of names) if (title !== 'Not begun') for (const s of shots) act(db, { do: 'add', album: albumOf(title), shot: s.id }, rev(db));
  for (const title of names) act(db, { do: 'shape', album: albumOf(title), shape: 'portrait' }, rev(db));
  for (const title of names) if (title !== 'Not begun' && title !== 'To narrow down') act(db, { do: 'narrowed', album: albumOf(title) }, rev(db)); act(db, { do: 'target', album: albumOf('To narrow down'), size: 1 }, rev(db));
  act(db, { do: 'film', album: albumOf('Finished one'), film: looks[0].name }, rev(db)); act(db, { do: 'final', album: albumOf('Finished one'), on: true }, rev(db)); keepFilm(db, id['On the whole album'], looks[1].id, true);
  class Never extends Jobs { start(what: any) { return this.current = { ...what, folder: null, state: 'done', stage: '', done: 0, total: 0, started: new Date().toISOString(), error: '', logs: '' }; } }
  const server = await serve(db, log, 0, new Never(log)), browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 1530, height: 1210 }, colorScheme: 'dark' }), at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  t.after(async () => { await page.unrouteAll({ behavior: 'ignoreErrors' }); await browser.close(); server.closeAllConnections(); server.close(); });
  const wrong: string[] = []; page.on('pageerror', (e: Error) => wrong.push(e.message));
  const film = (title: string) => ({ state: 'running', trip: run, name: 'A third trip', started: `now ${title}`, logs: '', error: '', step: 'films', stage: 'put the films on the photos', kind: 'three', album: id[title], title, done: 6, total: 24, photos: 3 }), line = (n: number, title: string) => ({ id: n, album: id[title], kind: 'three', looks: [], title, trip: run, problem: '', logs: '', togo: 0 });
  let mock: any = { filming: film('Being made'), items: [line(1, 'Being made'), line(2, 'Waits in the queue')] };
  await page.route(/api\/(state|job|album|film-open)/, async (r: any) => { try { const s = r.request().url().includes('film-open') ? await (await fetch(`${at}api/state?trip=${run}`)).json() as any : await (await r.fetch()).json(); for (const p of s.picker?.proposals ?? []) if (mock.items.some((q: any) => q.album === p.id)) p.album.previews.status = 'some'; await r.fulfill({ json: { ...s, filming: mock.filming, queue: { ...s.queue, items: mock.items } } }); } catch { /* the page went on to another one meanwhile */ } });
  const rows = page.locator('#side .item'), listed = () => rows.locator('strong').allInnerTexts(), becomes = async (want: string[]) => { for (let i = 0; i < 60 && String(await listed()) !== String(want); i++) await page.waitForTimeout(50); assert.deepEqual(await listed(), want); }, row = (title: string) => rows.filter({ hasText: title });
  const first = ['Not begun', 'To narrow down', 'Being made', 'Waits in the queue', 'Ready to compare', 'Asked for by hand', 'On the whole album', 'Finished one'];
  await page.goto(`${at}#home/${run}`); await page.waitForURL((u: URL) => u.hash === `#album/${run}/${id['Not begun']}`); await becomes(first); // the trip opens on the first of them
  const steps = async (title: string) => row(title).locator('.pips').getAttribute('aria-label'), kind = async (title: string) => (await row(title).getAttribute('class'))!.replace('item ', '');
  assert.deepEqual(await Promise.all(first.map(kind)), ['you', 'you', 'work', 'queued', 'you', 'you', 'you', 'done']);
  // Making the previews is a step of its own, one before comparing them. Nothing at the top leads to it.
  assert.equal(await steps('To narrow down'), 'Step 2 of 6, narrow down'); await row('To narrow down').getByText('3 chosen, 2 to cut').waitFor(); assert.equal(await steps('Being made'), 'Step 3 of 6, film previews'); assert.equal(await steps('Ready to compare'), 'Step 4 of 6, compare films'); assert.equal(await page.locator('.albumsteps li').count(), 6); assert.equal(await page.locator('.albumsteps a').count(), 4); await page.goto(`${at}#films/${run}/${id['Being made']}`); await page.locator('.albumsteps div.work', { hasText: 'Film previews' }).waitFor();
  // Blue is your turn, yellow is being made or in the queue, and a finished one has neither.
  const ink = async (title: string) => row(title).locator('.say').evaluate((x: any) => (globalThis as any).getComputedStyle(x).color), inks = await Promise.all(['Not begun', 'Being made', 'Waits in the queue', 'Finished one'].map(ink)); assert.equal(new Set(inks).size, 3); assert.equal(inks[1], inks[2]);
  for (const scheme of ['dark', 'light'] as const) for (const name of ['album', 'narrow', 'films', 'whole', 'upload']) for (const width of [390, 820, 920, 1000, 1240, 1530, 2200]) {
    await page.emulateMedia({ colorScheme: scheme }); await page.setViewportSize({ width, height: 1210 }); await page.goto(`${at}#${name}/${run}/${id[name === 'films' ? 'Being made' : 'On the whole album']}`); await page.reload(); await page.locator('main > :visible').first().waitFor();
    if (width < 900) { await page.locator('#unfold').click(); await rows.first().waitFor(); }
    await page.waitForLoadState('networkidle'); for (const place of [0, .5, 1]) { wrong.push(...(await page.evaluate(`(${CHECK})([0, ${place}, ${width < 900}])`) as string[]).map((f) => `${name}, ${width} wide, scrolled ${place}: ${f}`)); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/order-${scheme}-${name}-${width}-${place}.png` }); }
  }
  assert.equal(wrong.join('\n'), ''); await page.emulateMedia({ colorScheme: 'dark' }); await page.setViewportSize({ width: 1530, height: 1210 });
  // While your pointer is on the list it keeps its order, whatever finishes. Once you leave it, the albums move.
  await page.goto(`${at}#album/${run}/${id['Not begun']}`); await page.reload(); await becomes(first); await row('Finished one').hover();
  mock = { filming: film('Waits in the queue'), items: [line(2, 'Waits in the queue')] }; await row('Being made').locator('.say', { hasText: 'Film previews ready' }).waitFor(); assert.equal(await kind('Being made'), 'you'); assert.equal(await kind('Waits in the queue'), 'work'); assert.deepEqual(await listed(), first);
  const then = ['Not begun', 'To narrow down', 'Waits in the queue', 'Being made', 'Ready to compare', 'Asked for by hand', 'On the whole album', 'Finished one']; await page.mouse.move(1000, 600); await becomes(then);
  // The same for the keyboard.
  await row('Not begun').locator('a').focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); mock = { filming: null, items: [] }; await row('Waits in the queue').locator('.say', { hasText: 'Film previews ready' }).waitFor(); assert.deepEqual(await listed(), then); assert.match(await page.evaluate('document.activeElement.innerText'), /Waits in the queue/);
  for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
  // Next album is the first one in the list that waits for you.
  await page.goto(`${at}#whole/${run}/${id['Finished one']}`); await page.locator('#bar').getByRole('link', { name: 'Next album' }).click(); await page.waitForURL((u: URL) => u.hash === `#album/${run}/${id['Not begun']}`);
  // Making the whole album in the shortlist is a step of its own too, before picking the film. What is complete can be looked at meanwhile.
  assert.equal(await steps('On the whole album'), 'Step 6 of 6, pick the film'); assert.equal(await kind('On the whole album'), 'you'); const whole = { ...line(7, 'On the whole album'), kind: 'whole', looks: [looks[1].id] };
  mock = { filming: null, items: [whole] }; await page.goto(`${at}#whole/${run}/${id['On the whole album']}`); await page.reload(); await row('On the whole album').getByText('1 of 1 film ready to see').waitFor(); assert.equal(await steps('On the whole album'), 'Step 5 of 6, album previews'); assert.equal(await kind('On the whole album'), 'queued'); assert.equal(await page.locator('.albumsteps a[aria-current]').innerText().then((x: string) => x.replace(/\s+/g, ' ')), '6 Pick the film');
  mock = { filming: { ...film('On the whole album'), kind: 'whole', looks: [looks[1].id] }, items: [whole] }; await page.reload(); await row('On the whole album').getByText('ready to see').waitFor(); assert.equal(await kind('On the whole album'), 'work'); mock = { filming: null, items: [] };
  await page.goto(`${at}#whole/${run}/${id['Finished one']}`); await page.reload(); await page.locator('.albumsteps li').first().waitFor(); assert.equal(await page.locator('.albumsteps .done').count(), 6); // a finalized album has every step behind it
  // A film alone finishes nothing. Finalize album does, and goes on to the next album. Uploading is no way on while any is left.
  const bar = page.locator('#bar'), upload = bar.getByRole('link', { name: 'Choose what to upload' }), on = (title: string) => page.waitForURL((u: URL) => u.hash.endsWith(`/${run}/${id[title]}`)), done = (title: string) => state().find((p) => p.id === id[title])!.album!.final, stage = page.locator('.flow > li').nth(3), ready = (title: string) => { if (!state().find((p) => p.id === id[title])!.album!.shots.length) act(db, { do: 'add', album: albumOf(title), shot: shots[0].id }, rev(db)); act(db, { do: 'narrowed', album: albumOf(title) }, rev(db)); act(db, { do: 'film', album: albumOf(title), film: looks[0].name }, rev(db)); };
  ready('Ready to compare'); await page.goto(`${at}#films/${run}/${id['Ready to compare']}`); await page.reload(); await row('Ready to compare').getByText('Film chosen. Finalize it').waitFor(); assert.equal(await kind('Ready to compare'), 'you'); assert.equal(await upload.count(), 0);
  await bar.getByRole('button', { name: 'Finalize album' }).click(); await on('Not begun'); assert.equal(done('Ready to compare'), true); await row('Ready to compare').getByText('Finalized').waitFor(); assert.equal(await stage.locator('.next').count(), 0);
  await page.locator('#toast').getByRole('button', { name: 'Undo' }).click(); await on('Ready to compare'); assert.equal(done('Ready to compare'), false); await bar.getByRole('button', { name: 'Finalize album' }).waitFor();
  // With nothing left that waits for you, it goes to the one still being made.
  for (const title of names) if (title !== 'Being made') { ready(title); if (title !== 'Ready to compare') act(db, { do: 'final', album: albumOf(title), on: true }, rev(db)); }
  mock = { filming: film('Being made'), items: [line(1, 'Being made')] }; await page.reload(); await row('Being made').locator('.say', { hasText: /film/i }).waitFor(); await bar.getByRole('button', { name: 'Finalize album' }).click(); await on('Being made'); assert.equal(done('Ready to compare'), true); assert.equal(await kind('Being made'), 'work'); assert.equal(await upload.count(), 0);
  // After the last one you stay, and only then is Claude's last look the way on. Uploading never waits for it.
  mock = { filming: null, items: [line(2, 'Ready to compare')] }; /* finalized, so its last previews hold nothing up */ ready('Being made'); await page.reload(); await bar.getByRole('button', { name: 'Finalize album' }).click(); await bar.getByText('Every album is finalized').waitFor(); await on('Being made'); await bar.getByRole('link', { name: 'One last look' }).click(); await page.getByRole('button', { name: 'Look now' }).waitFor(); await upload.click(); await page.waitForURL((u: URL) => u.hash === `#upload/${run}`); await page.locator('.picks > *').nth(names.length - 1).waitFor();
  // What Claude says: every kind of idea, on an upright and a wide album. Nothing is cut off, and each is one press, with a way back.
  { const [up, wide] = ['Finished one', 'On the whole album'], of = (t: string) => state().find((p) => p.id === id[t])!.album!, all = shots.map((s) => s.id);
    for (const [t, shape] of [[up, 'portrait'], [wide, 'landscape']] as const) { act(db, { do: 'shape', album: albumOf(t), shape }, rev(db)); for (const s of all.slice(0, 2)) if (!of(t).shots.includes(s)) act(db, { do: 'add', album: albumOf(t), shot: s }, rev(db)); for (const s of all.slice(2)) if (of(t).shots.includes(s)) act(db, { do: 'cut', album: albumOf(t), shot: s }, rev(db)); if (of(t).shots[0] !== all[0]) act(db, { do: 'order', album: albumOf(t), shots: all.slice(0, 2) }, rev(db)); if (!of(t).final) act(db, { do: 'final', album: albumOf(t), on: true }, rev(db)); }
    db.exec('DELETE FROM album_cut'); // a photo cut here would never be suggested
    const why = 'A made-up reason, long enough to take a line or two beside the photos it is about', ideas = [{ what: 'swap', shot: all[2], out: all[1], why }, { what: 'cover', shot: all[1], why }, { what: 'cut', shot: all[0], why }];
    const said = { say: 'All of it holds together.', order: names.map((t) => id[t]), albums: names.map((t) => ({ album: id[t], say: 'It reads well.', ideas: t === up || t === wide ? ideas : [] })), notes: [{ what: 'film', albums: [id[up], id[wide]], why }] };
    db.prepare("INSERT INTO review (run_id, seen, result) VALUES (?, '{}', ?)").run(run, JSON.stringify(said));
    const until = async (ok: () => unknown) => { for (let i = 0; i < 60; i++) { if (await ok()) return; await page.waitForTimeout(50); } assert.fail(`waited too long: ${ok}`); };
    const top = page.locator('.print.top'), deck = (t?: string) => `${at}#review/${run}${t ? `/${id[t]}` : ''}`, go = async (t?: string) => { await page.goto(deck(t)); await page.reload(); await page.locator('.deck h1, .print.top').first().waitFor(); }, deal1 = () => page.getByRole('button', { name: 'Show me the idea' }).click(), deal = () => page.getByRole('button', { name: /^Deal me/ }).click(), press = (name: string | RegExp) => page.locator('.deck').getByRole('button', { name }), undo = press('Undo');
    const inside = "(() => { const d = document.querySelector('.deck').getBoundingClientRect(); return [...document.querySelectorAll('.deck :is(button, a, h1, h2, p, .fan img, .prints .ph)')].filter((x) => x.checkVisibility() && !x.closest('[inert]')).flatMap((x) => { const r = x.getBoundingClientRect(); return r.right > d.right + 1 || r.left < d.left - 1 || r.bottom > d.bottom + 1 || x.matches('button:not(.ph)') && x.scrollWidth > x.clientWidth + 1 ? [(x.innerText || x.className || x.tagName) + ' sticks out'] : []; }).concat(document.documentElement.scrollWidth > innerWidth ? ['the page is too wide'] : []); })()";
    const looks_ = async (what: string, width: number) => { await page.waitForTimeout(500); for (const place of [0, .5, 1]) wrong.push(...(await page.evaluate(`(${CHECK})([0, ${place}])`) as string[]).map((f) => `the last look, ${what}, ${width} wide, scrolled ${place}: ${f}`)); wrong.push(...(await page.evaluate(inside) as string[]).map((f) => `the last look, ${what}, ${width} wide: ${f}`)); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/review-${what}-${width}.png`, fullPage: true }); };
    for (const width of [390, 820, 1000, 1240, 1530, 2200]) { await page.setViewportSize({ width, height: 1210 }); await go(); await looks_('feed', width); for (const t of [up, wide]) { await go(t); await looks_(`${of(t).shape} intro`, width); await deal(); await looks_(`${of(t).shape} print`, width); } await go('Not begun'); await looks_('nothing to change', width); }
    assert.equal(wrong.join('\n'), ''); await page.setViewportSize({ width: 1530, height: 1210 }); const left = (n: number) => page.locator('#bar').getByText(`${n} ideas left`); await go(); await left(6).waitFor(); assert.equal(await page.locator('#side .stage.next').count(), 0);
    // One idea at a time, each one press, with a way back. An idea about the photo that left goes with it. The album stays finalized.
    await go(up); await deal(); await press(/^Swap them/).click(); await left(4).waitFor(); assert.deepEqual(of(up).shots, [all[0], all[2]]); assert.equal(of(up).final, true); await undo.click(); await left(6).waitFor(); assert.deepEqual(of(up).shots, all.slice(0, 2));
    // Or you say which photo makes room. The one Claude had in mind is marked, and any other will do.
    const swap = page.locator('#swap'), other = press(/^Pick a photo to swap/); for (const width of [390, 1000, 1530]) { await page.setViewportSize({ width, height: 1210 }); await other.click(); await swap.locator('[data-out]').first().waitFor(); wrong.push(...(await page.evaluate("[...document.querySelectorAll('#swap :is(button, h2, img)')].filter((x) => { const r = x.getBoundingClientRect(), d = document.getElementById('swap').getBoundingClientRect(); return !r.width || r.left < d.left || r.right > d.right; }).map((x) => x.outerHTML.slice(0, 60) + ' sticks out')") as string[])); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/swap-${width}.png` }); await swap.getByRole('button', { name: 'Never mind' }).click(); assert.equal(await swap.isVisible(), false); }
    assert.equal(wrong.join('\n'), ''); await other.click(); assert.equal(await swap.locator('.rather').getAttribute('data-out'), String(all[1])); await swap.locator(`[data-out="${all[0]}"]`).click(); await left(4).waitFor(); assert.equal(await swap.isVisible(), false); assert.deepEqual(of(up).shots, [all[2], all[1]]); await undo.click(); await left(6).waitFor(); assert.deepEqual(of(up).shots, all.slice(0, 2));
    // Dragging the print does the same: a little puts it back, far to the left is no, and far to the right is yes. So do the arrow keys.
    const pull = async (by: number) => { await page.waitForTimeout(500); const r = (await top.boundingBox())!, x = r.x + r.width / 2, y = r.y + 150; await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + by / 2, y); await page.mouse.move(x + by, y); await page.mouse.up(); }, on = () => top.getAttribute('data-idea');
    const first1 = await on(); await pull(60); await page.waitForTimeout(400); assert.equal(await on(), first1); assert.deepEqual(of(up).shots, all.slice(0, 2)); await pull(-300); await left(5).waitFor(); assert.match((await on())!, /^cover/); assert.deepEqual(of(up).shots, all.slice(0, 2)); await undo.click(); await left(6).waitFor(); assert.equal(await on(), first1);
    await pull(300); await left(4).waitFor(); assert.deepEqual(of(up).shots, [all[0], all[2]]); await undo.click(); await left(6).waitFor(); await page.waitForTimeout(300); await page.keyboard.press('ArrowLeft'); await left(5).waitFor(); await page.waitForTimeout(700); await page.keyboard.press('ArrowRight'); await left(4).waitFor(); assert.deepEqual(of(up).shots, [all[1], all[0]]);
    // The strip is put in order by dragging, or with the arrow keys on a photo, which then say nothing about the idea. Neither opens a photo.
    const small = page.locator('.prints .ph'), order = () => page.locator('.prints li').evaluateAll((x: any[]) => x.map((e) => Number(e.dataset.shot))); await page.waitForTimeout(700);
    { const [a, b] = [(await small.nth(0).boundingBox())!, (await small.nth(1).boundingBox())!]; await page.mouse.move(a.x + 20, a.y + 20); await page.mouse.down(); await page.mouse.move(a.x + 40, a.y + 20); await page.mouse.move(b.x + b.width - 5, b.y + 20, { steps: 4 }); await page.mouse.up(); }
    await until(() => of(up).shots[0] === all[0]); assert.deepEqual(of(up).shots, all.slice(0, 2)); assert.equal(await page.locator('#big').evaluate((d: any) => d.open), false); await undo.click(); await until(() => of(up).shots[0] === all[1]); assert.deepEqual(of(up).shots, [all[1], all[0]]);
    await page.waitForTimeout(400); const now1 = await on(), n1 = await page.locator('#bar .say').innerText(); await small.nth(0).focus(); await page.keyboard.press('ArrowRight'); await until(() => of(up).shots[0] === all[0]); assert.deepEqual(await order(), all.slice(0, 2)); await until(() => page.evaluate('Number(document.activeElement.closest("li")?.dataset.shot)').then((x: number) => x === all[1])); assert.equal(await page.evaluate('Number(document.activeElement.closest("li")?.dataset.shot)'), all[1]); await page.keyboard.press('ArrowLeft'); await until(() => of(up).shots[0] === all[1]); await page.waitForTimeout(300); assert.equal(await on(), now1); assert.equal(await page.locator('#bar .say').innerText(), n1);
    // A place kept for a photo to add is in the last row of the strip, and nothing can be moved past it.
    { const said = db.prepare('SELECT result FROM review WHERE run_id = ?').get(run) as { result: string }; db.prepare('UPDATE review SET result = ? WHERE run_id = ?').run(JSON.stringify({ ...JSON.parse(said.result), albums: [{ album: id[up], say: 'It reads well.', ideas: [{ what: 'add', shot: all[2], why }] }] }), run); await page.reload(); await deal1(); const slot = page.locator('.prints .slot'), last = page.locator('.prints li[data-shot]').last(); await page.waitForTimeout(400);
      assert.equal(Math.round((await slot.boundingBox())!.y), Math.round((await last.boundingBox())!.y)); const was = of(up).shots.join(); await last.locator('.ph').focus(); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(300); assert.equal(of(up).shots.join(), was); assert.equal(await page.evaluate("document.querySelector('.prints').lastElementChild.className"), 'slot');
      db.prepare('UPDATE review SET result = ? WHERE run_id = ?').run(said.result, run); await page.reload(); await press(/^No thanks/).waitFor(); }
    // Once they are through, the next album follows. Its own pages lead back to it.
    await press(/^No thanks/).click(); await page.getByRole('heading', { name: "1 change later, it's looking good" }).waitFor(); await page.getByRole('link', { name: /^(Next: |See the feed again)/ }).waitFor();
    await page.getByRole('link', { name: /^Change the photos of/ }).click(); const back = bar.getByRole('link', { name: 'Back to the last look' }); await back.waitFor(); await page.locator('#side .stage.next strong', { hasText: 'Last look' }).waitFor(); await back.click(); await page.waitForURL((u: URL) => u.hash === `#review/${run}/${id[up]}`); await page.locator('.prints').waitFor();
    await bar.getByRole('button', { name: 'Choose what to upload' }).click(); await page.waitForURL((u: URL) => u.hash === `#upload/${run}`); await page.goto(`${at}#album/${run}/${id[up]}`); await page.locator('#side .stage.next strong', { hasText: 'Upload' }).waitFor(); }
  assert.equal(wrong.join('\n'), '');
});

test('themes page: Remove takes a theme off the list, and it can come back', { skip: chromium ? false : 'Playwright is not installed' }, async (t) => {
  const db = openDb(), log = new Log('test', true), folder = join(home, 'themes'); mkdirSync(folder);
  for (let i = 0; i < 6; i++) await photo(join(folder, `T${i}.jpg`), { seed: 400 + i * 9, minute: i * 70 });
  const run = await prepare(db, log, folder, 'Another trip'), shots = runShots(db, run);
  const add = (title: string, rank: number, passed = 1) => { const id = Number(db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?, ?, 'colour', ?, ?, ?)").run(run, title, passed, rank, JSON.stringify({ strangerSaid: [], same: `What links ${title}`, different: 'Near and far, day and night', scores: { obvious: 8, variety: 8, strength: 7, interest: 7 }, weakest: '' })).lastInsertRowid); shots.forEach((s, i) => db.prepare("INSERT INTO proposal_shot (proposal_id, shot_id, role, position) VALUES (?, ?, 'member', ?)").run(id, s.id, i)); return id; };
  const [one, two, three, four] = [add('Made-up reds', 4), add('Made-up circles', 3), add('A much longer made-up title about quiet corners and long shadows', 2), add('Made-up blur', 1, 0)];
  finishStage(db, run, 'suggest'); finishStage(db, run, 'reveal'); const own = addTheme(db, run, 'a theme in my own words');
  class Never extends Jobs { start(what: any) { return this.current = { ...what, folder: null, state: 'done', stage: '', done: 0, total: 0, started: new Date().toISOString(), error: '', logs: '' }; } } // nothing here may start Claude
  const server = await serve(db, log, 0, new Never(log)), browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 1530, height: 1210 } });
  t.after(async () => { await browser.close(); server.closeAllConnections(); server.close(); });
  const wrong: string[] = []; page.on('pageerror', (e: Error) => wrong.push(e.message));
  const said = (id: number) => db.prepare('SELECT verdict, note FROM verdict WHERE proposal_id = ?').get(id) as { verdict: string; note: string } | undefined, listed = () => page.locator('article.album').evaluateAll((x: any[]) => x.filter((e) => !e.closest('details')).map((e) => Number(e.id.slice(1))));
  const gone = (id: number) => page.locator(`.removed #a${id}`), out = (id: number) => page.locator(`[data-remove="${id}"]`), folded = page.locator('details:has(> .removed)');
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/#themes/${run}`); await out(one).waitFor(); assert.deepEqual(await listed(), [own, one, two, three]); assert.equal(await folded.count(), 0);

  // It goes to the folded list, the next one takes its place on screen, and the focus never lands on a button that picks.
  const spot = async (id: number) => Math.round((await page.locator(`#a${id}`).boundingBox())!.y); await out(one).scrollIntoViewIfNeeded(); const was = await spot(one);
  await out(one).click(); await gone(one).waitFor({ state: 'attached' }); assert.equal(await gone(one).isVisible(), false); assert.deepEqual(await listed(), [own, two, three]); assert.equal(await spot(two), was); assert.equal(await page.evaluate('document.activeElement.dataset.remove'), String(two)); assert.equal(said(one)!.verdict, 'no');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/removed.png` });
  await page.getByRole('button', { name: 'Undo' }).click(); await out(one).waitFor(); assert.deepEqual(await listed(), [own, one, two, three]); assert.equal(await folded.count(), 0); assert.equal(said(one)!.verdict, '');

  // A note typed just before goes along with it.
  await page.locator(`#a${two}`).getByRole('button', { name: 'Details' }).click(); await page.locator(`#a${two} textarea`).fill('too many circles'); await out(two).click(); await gone(two).waitFor({ state: 'attached' }); await page.waitForTimeout(300); assert.deepEqual({ ...said(two) }, { verdict: 'no', note: 'too many circles' });
  // So do your own themes and those that didn't pass. Reloading keeps them there, and each can come back.
  await out(own).click(); await gone(own).waitFor({ state: 'attached' }); await page.getByText('Long shots (1)').click(); await out(four).click(); await gone(four).waitFor({ state: 'attached' }); await out(three).click(); await gone(three).waitFor({ state: 'attached' });
  await page.reload(); await out(one).waitFor(); assert.deepEqual(await listed(), [one]); await page.getByText('Removed (4)').click(); await gone(three).waitFor();
  for (const panel of ['on', 'off']) for (const width of [390, 1000, 1530, 2200]) {
    await page.evaluate(`localStorage.setItem('panel', '${panel}')`); await page.setViewportSize({ width, height: 1210 }); await page.reload(); await page.getByText('Removed (4)').click(); await gone(three).waitFor();
    for (const place of [0, 90, .5, 1]) { wrong.push(...(await page.evaluate(`(${CHECK})([0, ${place}])`) as string[]).map((f) => `themes, ${width} wide, panel ${panel}, scrolled ${place}: ${f}`)); if (process.env.SHOTS) { await page.waitForTimeout(150); await page.screenshot({ path: `${process.env.SHOTS}/themes-${panel}-${width}-${place}.png` }); } }
  }
  await gone(two).getByRole('button', { name: /^Bring back/ }).click(); await out(two).waitFor(); assert.deepEqual(await listed(), [one, two]); assert.deepEqual({ ...said(two) }, { verdict: '', note: 'too many circles' });

  // Shortlisting keeps you on the page: the theme joins the shortlist, and the next one takes its place. The albums wait until you say you are done.
  await page.evaluate("localStorage.setItem('panel', 'on')"); await page.setViewportSize({ width: 1530, height: 1210 }); await page.reload(); await out(one).scrollIntoViewIfNeeded();
  const put = (id: number) => page.locator(`[data-list="${id}"]`), mine = page.locator('.listed li'), stages = page.locator('#side .stage'), hash = () => new URL(page.url()).hash, done = page.locator('#toalbums'), stage = () => JSON.parse((db.prepare('SELECT stages FROM run WHERE id = ?').get(run) as { stages: string }).stages);
  assert.ok(await done.isDisabled()); assert.match(await stages.nth(2).innerText(), /After your shortlist/); await put(one).evaluate((b: any) => b.scrollIntoView({ block: 'center' })); const top = await spot(one);
  await put(one).click(); await mine.nth(0).waitFor(); assert.equal(hash(), `#themes/${run}`); assert.deepEqual(await listed(), [two]); assert.ok(Math.abs(await spot(two) - top) <= 1); assert.equal(await page.evaluate('document.activeElement.dataset.remove'), String(two));
  await put(two).click(); await mine.nth(1).waitFor(); assert.match(await stages.nth(1).innerText(), /2 shortlisted/); assert.match(await stages.nth(2).innerText(), /2 to go through next/); assert.equal(await page.locator('#side .item').count(), 0); assert.match(await page.locator('#bar').innerText(), /2 themes shortlisted/);
  await page.getByRole('button', { name: 'Undo' }).click(); await put(two).waitFor(); assert.equal(await mine.count(), 1); await put(two).click(); await mine.nth(1).waitFor();
  for (const width of [390, 1000, 1530, 2200]) { await page.setViewportSize({ width, height: 1210 }); await page.reload(); await mine.nth(1).waitFor(); for (const place of [0, .5, 1]) { wrong.push(...(await page.evaluate(`(${CHECK})([0, ${place}])`) as string[]).map((f) => `shortlist, ${width} wide, scrolled ${place}: ${f}`)); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/list-${width}-${place}.png` }); } }
  await page.setViewportSize({ width: 1530, height: 1210 }); await page.goto(page.url().replace('#themes', '#home')); await done.waitFor(); // a trip opens on the shortlist until then
  await done.click(); await page.waitForURL((u: URL) => u.hash === `#album/${run}/${one}`); assert.ok(stage().themes); await page.locator('#side .item').nth(1).waitFor(); assert.equal(await page.locator('#side .item').count(), 2); assert.match(await stages.nth(1).innerText(), /^✓/);
  // Going back to add one is a press away, and taking one off leaves you there. A new idea of yours opens the shortlist again.
  await stages.nth(1).getByRole('link', { name: /Themes/ }).click(); await page.getByRole('button', { name: `Take Made-up circles off the shortlist` }).click(); await put(two).waitFor(); assert.equal(hash(), `#themes/${run}`); assert.equal(await mine.count(), 1); assert.equal(await done.innerText(), 'Go to the albums');
  await page.locator('#idea').fill('another of my own'); await page.getByRole('button', { name: 'Find photos for this' }).click();
  // Your own theme is added at once. Claude's title comes later, and you can change it without touching anything else.
  const naming = page.locator('#naming'), title = page.locator('#title'), at = page.url().split('#')[0], newest = () => pickerState(db, run).proposals.filter((p) => p.own).at(-1)!, shoot = async (name: string) => { for (const width of [390, 1000, 1530, 2200]) { await page.setViewportSize({ width, height: 1210 }); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-${width}.png` }); const b = (await naming.locator('form').boundingBox())!; assert.ok(b.x >= 0 && b.x + b.width <= width && b.y >= 0 && b.y + b.height <= 1210); assert.ok((await naming.boundingBox())!.height <= b.height + 1, `${name} at ${width} is no taller than what is in it`); } await page.setViewportSize({ width: 1530, height: 1210 }); };
  await page.locator('#toalbums', { hasText: 'Done' }).waitFor(); assert.equal(stage().themes, undefined); assert.equal(await naming.isVisible(), false); assert.equal(newest().title, 'Another of my own');
  const long = 'I think generally something about made-up lanterns would be good. The ones that glow, mostly from below, with a lot of dark around them'; await page.locator('#idea').fill(long); await page.locator('#idea').press('Enter'); await page.getByRole('heading', { name: /^I think generally/ }).waitFor(); assert.equal(await page.locator('#idea').inputValue(), ''); if (process.env.SHOTS) await page.locator(`#a${newest().id}`).screenshot({ path: `${process.env.SHOTS}/untitled.png` });
  placeTitle(db, run, newest().id, 'Lanterns 12'); await page.reload(); await page.getByRole('heading', { name: 'Lanterns 12' }).waitFor(); assert.deepEqual([newest().title, newest().detail.same], ['Lanterns 12', long]);
  const card = page.locator(`#a${newest().id}`); await card.getByText(long).waitFor(); await card.getByRole('button', { name: 'Rename Lanterns 12' }).click(); await naming.waitFor(); assert.equal(await title.inputValue(), 'Lanterns 12'); await shoot('title-again'); await title.fill('Glowing lanterns'); await naming.getByRole('button', { name: 'Save' }).click(); await card.getByRole('heading', { name: 'Glowing lanterns' }).waitFor(); assert.equal(newest().title, 'Glowing lanterns');
  await page.getByRole('button', { name: 'Undo' }).click(); await card.getByRole('heading', { name: 'Lanterns 12' }).waitFor(); await page.waitForTimeout(100);
  // The same on an album, and only on your own. An undo of something else keeps the new title.
  db.prepare("INSERT INTO gathered (proposal_id) VALUES (?)").run(newest().id); act(db, { do: 'pick', proposal: newest().id }, rev(db)); act(db, { do: 'shape', album: newest().album!.id, shape: 'portrait' }, rev(db)); finishStage(db, run, 'themes'); await page.goto(`${at}#album/${run}/${newest().id}`); await page.reload();
  await page.locator('#nav .rename').click(); await title.fill('Lanterns at night'); await title.press('Enter'); await page.locator('#nav h1', { hasText: 'Lanterns at night' }).waitFor(); await page.locator('#side .item strong', { hasText: 'Lanterns at night' }).waitFor(); assert.equal(newest().album!.shape, 'portrait');
  act(db, { do: 'undo' }, rev(db)); assert.equal((db.prepare('SELECT title FROM album WHERE proposal_id = ?').get(newest().id) as { title: string }).title, 'Lanterns at night');
  for (const to of [`#album/${run}/${newest().id}`, `#themes/${run}`]) for (const width of [390, 820, 1000, 1530, 2200]) { await page.setViewportSize({ width, height: 1210 }); await page.goto(`${at}${to}`); await page.reload(); await page.locator('.rename').first().waitFor(); for (const place of [0, .5, 1]) { wrong.push(...(await page.evaluate(`(${CHECK})([0, ${place}])`) as string[]).map((f) => `renaming on ${to}, ${width} wide, scrolled ${place}: ${f}`)); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/rename-${to.slice(1, 6)}-${width}-${place}.png` }); } }
  await page.setViewportSize({ width: 1530, height: 1210 }); await page.goto(`${at}#album/${run}/${two}`); await page.reload(); await page.locator('#nav h1').waitFor(); assert.equal(await page.locator('.rename').count(), 0);
  assert.equal(wrong.join('\n'), '');
});

test('the way on: Themes opens once your own ideas are written, and only the next step pulses', { skip: chromium ? false : 'Playwright is not installed' }, async (t) => {
  const db = openDb(), log = new Log('test', true), folder = join(home, 'onward'); mkdirSync(folder);
  for (let i = 0; i < 6; i++) await photo(join(folder, `W${i}.jpg`), { seed: 700 + i * 9, minute: i * 70 });
  const run = await prepare(db, log, folder, 'A trip on its way'), shots = runShots(db, run), stages = () => JSON.parse((db.prepare('SELECT stages FROM run WHERE id = ?').get(run) as { stages: string }).stages);
  finishStage(db, run, 'look'); db.prepare('UPDATE outing SET confirmed = 1 WHERE run_id = ?').run(run); for (const s of shots) db.prepare("INSERT INTO taste (shot_id, mark) VALUES (?, 'yes') ON CONFLICT DO UPDATE SET mark = 'yes'").run(s.id);
  const found = (id: number) => { db.prepare('INSERT INTO gathered (proposal_id) VALUES (?)').run(id); for (const s of shots) db.prepare('INSERT INTO fit (proposal_id, shot_id, score) VALUES (?, ?, 9)').run(id, s.id); };
  const one = addTheme(db, run, 'made-up red doors'), two = addTheme(db, run, 'made-up quiet corners'); found(one);
  class Never extends Jobs { start(what: any) { return this.current = { ...what, folder: null, state: 'done', stage: '', done: 0, total: 0, started: new Date().toISOString(), error: '', logs: '' }; } }
  const server = await serve(db, log, 0, new Never(log)), browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 1530, height: 1210 }, colorScheme: 'dark' }), at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  t.after(async () => { await browser.close(); server.closeAllConnections(); server.close(); });
  const wrong: string[] = []; page.setDefaultTimeout(6000); page.on('pageerror', (e: Error) => wrong.push(e.message));
  // Claude is finding photos for one theme, and its own search comes after that.
  await page.route(/api\/(state|job)/, async (r: any) => { const s = await (await r.fetch()).json(); await r.fulfill({ json: { ...s, ...(s.marking && { marking: { ...s.marking, ask: 1 }, costs: { ...s.costs, problem: '' } }), job: { step: 'gather', stage: 'find photos for Made-up quiet corners', state: 'running', trip: run, name: 'A trip on its way', started: new Date().toISOString(), logs: '', error: '', done: 1, total: 4 } } }); });
  const next = page.locator('#side .stage.next'), is = async (name: string) => { await page.locator('#side .stage.next strong', { hasText: name }).first().waitFor(); assert.equal(await next.count(), 1); await page.waitForFunction("[...document.querySelectorAll('#side .stage.next .num')].map((e) => getComputedStyle(e, '::after').animationName).join() === 'ripple'"); }, look = async (name: string) => {
    for (const width of [390, 1000, 1530, 2200]) { await page.setViewportSize({ width, height: 1210 }); await page.reload(); await page.waitForSelector('main > :not(.quiet)'); if (width < 900) { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-${width}-page.png` }); await page.locator('#unfold').click(); }
      for (const place of [0, .5, 1]) { wrong.push(...(await page.evaluate(`(${CHECK})([0, ${place}, ${width < 900}])`) as string[]).map((f) => `${name}, ${width} wide, scrolled ${place}: ${f}`)); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-${width}-${place}.png` }); } }
    await page.setViewportSize({ width: 1530, height: 1210 }); await page.reload();
  };
  // Two of three written: nothing to go on to yet, and what isn't open looks it.
  await page.goto(`${at}#ideas/${run}`); await page.getByText('1 idea to go').waitFor(); assert.equal(await next.count(), 0); assert.equal(await page.locator('#side .stage.ahead').count(), 3);
  addTheme(db, run, 'made-up long shadows'); await page.reload(); await is('Themes'); await next.getByText("1 to go through, Claude's to come").waitFor(); await page.getByRole('heading', { name: "That's your 3" }).waitFor(); await look('ideas');
  // Themes has yours, and says that Claude's come later. The step you are on never pulses.
  await page.getByRole('link', { name: 'Go through your themes' }).click(); await page.waitForURL((u: URL) => u.hash === `#themes/${run}`); await page.getByRole('heading', { name: 'Which themes make the cut?' }).waitFor(); await page.getByText('Claude hunts for its own themes next').waitFor(); assert.equal(await next.count(), 0); assert.equal(await page.getByText('Want a fresh batch?').count(), 0); await look('themes');
  // With one on the shortlist the albums are next, also while Claude is still busy.
  await page.locator(`[data-list="${one}"]`).click(); await is('Albums'); await look('shortlisted'); await next.locator('a').click(); await page.waitForURL((u: URL) => u.hash === `#album/${run}/${one}`); assert.ok(stages().themes); await page.locator('#side .item').waitFor(); assert.equal(await next.count(), 0); await look('album');
  // The wall can go in the order the photos were taken, in every part of it, and the page keeps that.
  shots.slice(0, 4).forEach((s, i) => db.prepare('UPDATE fit SET score = ? WHERE proposal_id = ? AND shot_id = ?').run([7, 9, 8, 10][i], one, s.id)); db.prepare('DELETE FROM fit WHERE proposal_id = ? AND shot_id IN (?, ?)').run(one, shots[4].id, shots[5].id);
  await page.goto(`${at}#album/${run}/${one}`); await page.reload(); const sortBy = (name: string) => page.getByRole('group', { name: 'Sort by' }).getByRole('button', { name }), wall = (n: number): Promise<number[]> => page.locator('.wall').nth(n).locator('.cell').evaluateAll((x: any[]) => x.map((c) => Number(c.dataset.shot))), taken = shots.map((s) => s.id);
  const fit = pickerState(db, run).proposals.find((p) => p.id === one)!.album!.strong; await sortBy('Best fit').waitFor(); assert.notDeepEqual(fit, taken.filter((s) => fit.includes(s))); assert.deepEqual(await wall(0), fit); await page.getByText('closest first').waitFor();
  await sortBy('Time taken').click(); await page.getByText('in the order you took them').waitFor(); assert.deepEqual(await wall(0), taken.filter((s) => fit.includes(s))); assert.equal(await sortBy('Time taken').getAttribute('aria-pressed'), 'true');
  await page.reload(); await page.getByText('in the order you took them').waitFor(); await page.getByText(/^All other photos/).click(); await page.locator('.wall').nth(1).waitFor(); assert.deepEqual(await wall(1), taken.slice(4)); await look('bytime');
  await sortBy('Best fit').click(); await page.getByText('closest first').waitFor(); assert.deepEqual(await wall(0), fit);
  await page.goto(`${at}#mark/${run}`); await is('Albums');
  // Claude's own arrive: Themes opens again, and pulses while you are on an album.
  act(db, { do: 'add', album: pickerState(db, run).proposals.find((p) => p.id === one)!.album!.id, shot: shots[0].id }, rev(db));
  db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?, 'Made-up circles', 'colour', 1, 1, ?)").run(run, JSON.stringify({ strangerSaid: [], same: 'Circles', different: 'Sizes', scores: {}, weakest: '' })); await new Promise((r) => setTimeout(r, 20)); finishStage(db, run, 'suggest', { earn: true });
  await page.goto(`${at}#album/${run}/${one}`); await page.reload(); await is('Themes'); await look('arrived');
  // The box for an idea of your own reads from top to bottom, whatever other pages look like.
  await page.goto(`${at}#themes/${run}`); await page.reload(); await page.locator('.askbox').waitFor();
  for (const width of [390, 1000, 1530, 2200]) { await page.setViewportSize({ width, height: 1210 }); const tops: number[] = await page.locator('.askbox > *').evaluateAll((x: any[]) => x.map((e) => e.getBoundingClientRect().top)); assert.equal(tops.length, 5); assert.deepEqual(tops, [...new Set(tops)].sort((a, b) => a - b), `the idea box at ${width}`); }
  await look('ideabox');
  // Less motion keeps the ring, and it stays still.
  await page.emulateMedia({ reducedMotion: 'reduce' }); assert.equal(await next.locator('.num').evaluate((e: any) => e.ownerDocument.defaultView.getComputedStyle(e, '::after').animationName), 'none');
  assert.equal(wrong.join('\n'), ''); assert.ok(two);
});

/** Runs in the page. A control is fine when the thing on top at its middle and near its corners is the control itself. */
const CHECK = `async ([size, place, over, sheet]) => {
  const s = document.getElementById('size'); if (s) { s.value = size; s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')); }
  scrollTo(0, place > 0 && place <= 1 ? (document.documentElement.scrollHeight - innerHeight) * place : place);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const out = [], box = (x) => x.getBoundingClientRect(), name = (x) => x.id || x.innerText?.split('\\n')[0] || x.className, meet = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  const seen = (x) => x.checkVisibility() && (!x.closest('details:not([open])') || x.matches('summary'));
  for (const x of document.querySelectorAll(sheet ? '#jobs :is(a, button, summary)' : over ? '#side :is(a, button)' : '#side :is(a, button), #chat :is(a, button, textarea), #top :is(a, button), .tools :is(button, a, select, input, #kept), .outline.over summary, .outline button, .kindbar button, .rows .head button, #bar :is(a, button)')) {
    if (!seen(x)) continue;
    if (sheet) x.scrollIntoView({ block: 'nearest', behavior: 'instant' }); // all jobs scrolls by itself
    const r = box(x);
    if (x.closest('#side') && r.bottom > innerHeight) continue; // the panel scrolls
    if (x.closest('.tools') && getComputedStyle(x.closest('.tools')).position === 'static' && r.top < box(document.getElementById('top')).bottom) continue; // in a narrow window the controls scroll away
    const chat = document.getElementById('chat'); if (innerWidth <= 900 && !chat.hidden && x.closest('main') && r.bottom > Math.min(box(chat).top, box(document.getElementById('bar')).top || innerHeight)) continue; // below the chat, or the bar above it, until you scroll
    const foot = document.getElementById('bar'); if (x.closest('.kindbar') && (r.top < box(document.querySelector('.tools')).bottom || r.bottom > (foot.hidden ? innerHeight : box(foot).top))) continue; // scrolled past, pushed out by the next kind, or still to come
    if (x.closest('.rows') && (r.bottom > (foot.hidden ? innerHeight : box(foot).top) || r.top < Math.max(box(document.querySelector('.tools')).bottom, box(document.getElementById('top')).bottom))) continue; // and the rows do, under the controls
    if (['#said', '#side .items', '#side .flow', '#side #status'].some((q) => { const part = x.closest(q); if (!part) return false; const b = box(part); return r.top < b.top - 1 || r.bottom > b.bottom + 1; })) continue; // and so do its parts
    if (x.scrollWidth > x.clientWidth + 1 && !x.matches('select')) out.push(name(x) + ' has text cut off');
    if (r.left < 0 || r.right > innerWidth) out.push(name(x) + ' is cut off');
    if (r.top < innerHeight) for (const [px, py] of [[.5, .5], [.1, .2], [.9, .2], [.1, .8], [.9, .8]]) {
      if (place === 0 && x.closest('.outline') && r.top + r.height * py > innerHeight) continue; // it stays in sight only once the controls are at the top
      const hit = document.elementFromPoint(r.left + r.width * px, r.top + r.height * py);
      if (!x.contains(hit)) { out.push(name(x) + ' is covered by ' + (hit ? name(hit) : 'nothing')); break; }
    }
  }
  const side = document.querySelector('.outline'), bar = document.querySelector('.tools'), tools = bar && box(bar);
  if (side) for (const x of [document.querySelector('.tools'), ...document.querySelectorAll('main > p, main > h1' + (side.classList.contains('over') ? '' : ', .filmwall figure, .kindbar h2, .kindbar span, .kindbar button'))]) if (meet(box(side), box(x))) out.push('the outline overlaps ' + name(x));
  if (side) for (const x of document.querySelectorAll('.filmwall figcaption button')) if (box(side).left < box(x).right && box(x).left < box(side).right) out.push('the film types cover ' + name(x));
  for (const x of document.querySelectorAll('main > p, main > h1, .filmwall, .whole')) if (tools && place === 0 && meet(tools, box(x))) out.push('the controls overlap ' + name(x));
  if (document.documentElement.scrollWidth > innerWidth) out.push('the page is wider than the window');
  return out;
}`;
