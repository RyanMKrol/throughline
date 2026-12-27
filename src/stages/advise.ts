import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import sharp, { type OverlayOptions } from 'sharp';
import { int, list, obj, str, type Claude, type Picture } from '../claude.ts';
import { config, paths } from '../config.ts';
import { runShots, type Db } from '../db.ts';
import { codeFor, oklab, previewPath, strip, STRIP, writeAtomic } from '../images.ts';
import { pool, type Log } from '../log.ts';
import { filmPath, looksFound } from '../previews.ts';
import { judged, saveTips, type Tip } from '../tips.ts';
import type { Detail } from './suggest.ts';

const GRID = 12;
/** A film as numbers: the colour of a coarse grid over each photo. Two films that are close in these look the same. */
async function measure(files: string[]): Promise<number[]> {
  const parts = await Promise.all(files.map(async (f) => {
    const { data, info } = await sharp(f).resize(GRID, GRID, { fit: 'fill' }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    const out: number[] = []; for (let i = 0; i < data.length; i += info.channels) out.push(...oklab(data[i], data[i + 1], data[i + 2])); return out;
  }));
  return parts.flat();
}
/** How far apart two films are: the average difference in OKLab. */
const apart = (a: number[], b: number[]) => { let sum = 0; for (let i = 0; i < a.length; i += 3) sum += Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]); return sum / (a.length / 3); };

/**
 * Films that stand for all the others, at most `most`. The pack has many versions of one film that hardly differ, and showing Claude each of
 * them would cost more and tell it nothing. Starts from the middle, adds whichever is least like those already in, and lets the most typical of each group stand for it.
 */
export function standFor(films: { id: string; at: number[] }[], most: number, twin: number): string[] {
  if (!films.length) return [];
  const middle = films[0].at.map((_, i) => films.reduce((s, f) => s + f.at[i], 0) / films.length), near = (to: number[]) => films.reduce((a, b) => (apart(b.at, to) < apart(a.at, to) ? b : a));
  const picks = [near(middle)], far = films.map((f) => apart(f.at, picks[0].at)), of = films.map(() => 0);
  while (picks.length < most) {
    const i = far.reduce((best, d, k) => (d > far[best] ? k : best), 0); if (far[i] < twin) break;
    picks.push(films[i]); films.forEach((f, k) => { const d = apart(f.at, films[i].at); if (d < far[k]) { far[k] = d; of[k] = picks.length - 1; } });
  }
  return picks.map((_, n) => {
    const mine = films.filter((_, k) => of[k] === n);
    return mine.map((f) => ({ id: f.id, d: mine.reduce((s, x) => s + apart(f.at, x.at), 0) })).reduce((a, b) => (b.d < a.d ? b : a)).id;
  });
}

/** A sheet of rows of photos, each row with its number in front, and the sheet's code in a strip below. */
async function sheet(rows: { label: string; files: string[] }[], code: string, across: number, high: number, key: string): Promise<Picture> {
  const W = 1560, gap = 6, tag = rows[0].label ? 58 : 0, room = (W - gap * (across - 1)) / across - tag;
  const cells = await Promise.all(rows.map(async ({ label, files }) => {
    const ratios = await Promise.all(files.map(async (f) => { const m = await sharp(f).metadata(); return m.width! / m.height!; }));
    const h = Math.floor(Math.min(high, (room - gap * (files.length - 1)) / ratios.reduce((a, b) => a + b, 0)));
    return { label, h, pics: await Promise.all(files.map(async (f, i) => ({ w: Math.floor(h * ratios[i]), input: await sharp(f).resize(Math.floor(h * ratios[i]), h, { fit: 'fill' }).toBuffer() }))) };
  }));
  const parts: OverlayOptions[] = []; let y = 0;
  for (let i = 0; i < cells.length; i += across) {
    const line = cells.slice(i, i + across);
    line.forEach((c, k) => {
      let x = Math.round(k * (room + tag + gap));
      if (tag) parts.push({ input: strip(tag, 40, c.label), left: x, top: y }); x += tag;
      for (const p of c.pics) { parts.push({ input: p.input, left: x, top: y }); x += p.w + gap; }
    });
    y += Math.max(...line.map((c) => c.h)) + 14;
  }
  parts.push({ input: strip(W, STRIP, code), left: 0, top: y });
  const file = join(paths.copies(), `strip-films-${key}-${code}.jpg`); // a reset clears these, should a stop leave one behind
  await writeAtomic(file, await sharp({ create: { width: W, height: y + STRIP, channels: 3, background: '#808080' } }).composite(parts).jpeg({ quality: 84 }).toBuffer());
  return { code, file };
}

/**
 * Which films Claude would have you look at for an album. It judges the pictures Lightroom made, by number: it is never told a film's name, or
 * what is on your shortlist. What you have already is left out later, on this Mac, so this can be ready before you are.
 */
export async function advise(db: Db, log: Log, claude: Claude, runId: number, proposal: number): Promise<void> {
  const photos = judged(db, runId, proposal), p = db.prepare('SELECT title, axis, detail FROM proposal WHERE id = ?').get(proposal) as { title: string; axis: string; detail: string };
  if (!photos) return;
  const looks = looksFound(db).map((l) => l.id).filter((id) => photos.every((x) => x.done.includes(id)));
  const films = await log.stage('compare the films', async (progress) => {
    const out: { id: string; at: number[] }[] = [];
    await pool(looks, 4, async (id) => { out.push({ id, at: await measure(photos.map((x) => filmPath(x.photo, id))) }); }, (n) => progress(n, looks.length));
    return out.sort((a, b) => looks.indexOf(a.id) - looks.indexOf(b.id));
  });
  const shown = standFor(films, config.tips.films, config.tips.twin), at = new Map(films.map((f) => [f.id, f.at])); if (!shown.length) return saveTips(db, proposal, photos, []);
  shown.sort((a, b) => looks.indexOf(a) - looks.indexOf(b));
  await log.stage('look at the films', async () => {
    const key = createHash('sha256').update(JSON.stringify([proposal, photos.map((x) => x.photo)])).digest('hex').slice(0, 12), n = config.tips.perSheet;
    const lead = new Map(runShots(db, runId).map((s) => [s.id, s.lead])), album = (db.prepare('SELECT x.shot_id id FROM album_shot x JOIN album a ON a.id = x.album_id WHERE a.proposal_id = ? ORDER BY x.position').all(proposal) as { id: number }[]).flatMap((r) => lead.get(r.id) ?? []).slice(0, config.albums.max);
    const fours = Array.from({ length: Math.ceil(album.length / 4) }, (_, i) => ({ label: '', files: album.slice(i * 4, i * 4 + 4).map(previewPath) }));
    const sheets = [await sheet(fours, codeFor(1), 1, 260, key), await sheet([{ label: '', files: photos.map((x) => filmPath(x.photo, 'base')) }], codeFor(2), 1, 560, key)];
    for (let i = 0; i < shown.length; i += n) sheets.push(await sheet(shown.slice(i, i + n).map((id, k) => ({ label: String(i + k + 1), files: photos.map((x) => filmPath(x.photo, id)) })), codeFor(3 + i / n), 2, 250, key));
    const d = JSON.parse(p.detail) as Detail, about = p.axis === 'own' ? `Their idea for the album, in their words: ${JSON.stringify(d.same)}` : `The album: ${JSON.stringify(p.title)}. ${d.same}`;
    const answer = await claude.ask<{ picks: { number: number; worth: number; why: string }[] }>({
      name: `films-${proposal}`, model: config.claude.strong, effort: 'medium',
      system: 'You help a photographer choose one film look for a whole Instagram album. You judge only what you see in the pictures. They choose. Each picture has a three-letter code in the black strip along its bottom, which is not part of the photos. Never identify a person.',
      text: `${about}
Picture 1 is the whole album without a film. Picture 2 is ${photos.length === 1 ? 'one of its photos' : `${photos.length} of its photos`}, larger, still without a film. The other pictures show the same ${photos.length === 1 ? 'photo' : 'photos'} in ${shown.length} film looks. Each look has its number in front.
They have been through all of these and made a shortlist, which you don't get to see. Which looks would you make sure they had considered?
A look earns its place when it suits these photos and this idea, works on every photo here and not only on one, and would hold the album together as one roll. Skin, whites and the colours that matter should still look right, unless the change is clearly worth it. Black and white counts too, where colour isn't what the album is about.
Make the picks differ from each other: each should offer something the others don't, and at least one can be a look people easily scroll past.
picks: up to ${config.tips.ask}, best first. An empty list is a fine answer.
number: the number in front of the look. Check that it is the right one.
worth: from 0 to 10. 9 or 10: they would be sorry to have missed it. 7 or 8: well worth a second look. Below 7: leave it out.
why: what it does for these photos, in 6 to 14 plain words, said to the photographer. Name something you can see, such as a colour, the shadows or a thing in the photo. Don't guess the film's name, don't mention numbers or other looks, and don't praise in general terms.`,
      pictures: sheets, schema: obj({ picks: list(obj({ number: int(1, shown.length), worth: int(0, 10), why: str })) }),
      check: (a) => (a.picks.some((x) => !shown[x.number - 1]) ? 'it named a film that is not there' : undefined),
    });
    const picks: Tip[] = [];
    for (const x of [...answer.picks].sort((a, b) => b.worth - a.worth)) {
      const look = shown[x.number - 1], like = films.filter((f) => apart(f.at, at.get(look)!) < config.tips.twin).map((f) => f.id);
      if (x.worth >= config.tips.gate && !picks.some((y) => y.look === look)) picks.push({ look, why: x.why.replace(/\s+/g, ' ').trim(), like });
    }
    saveTips(db, proposal, photos, picks);
    log.event('advised', { album: p.title, films: looks.length, looked: shown.length, picks: picks.length });
    for (const s of sheets) await rm(s.file, { force: true });
  });
}
