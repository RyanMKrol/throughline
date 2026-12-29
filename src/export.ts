import { createHash } from 'node:crypto';
import { constants, existsSync, readFileSync, statSync } from 'node:fs';
import { appendFile, copyFile, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import sharp, { type OverlayOptions } from 'sharp';
import { config } from './config.ts';
import { stagesDone, type Db, type Run } from './db.ts';
import { filmPack } from './films.ts';
import { codedCopy, fingerprint, RAW, STRIP, writeAtomic } from './images.ts';
import type { Log } from './log.ts';
import { findLooks, type Look } from './looks.ts';
import { named } from './previews.ts';
import { crop, cropWords, SHAPES, type Shape } from './shape.ts';
import { lies, onSensor, sidecar, type Light } from './sidecar.ts';
import type { Detail } from './stages/suggest.ts';

/** A trip's own folder: the one its originals are in when that is in the Throughline folder, whatever you called the trip. */
export const tripFolder = (run: Run) => join(config.folder, run.folder.startsWith(config.folder + sep) ? run.folder.slice(config.folder.length + 1).split(sep)[0] : safe(run.name));
/** Where a trip's albums go by default. Copies made before there was a Throughline folder are carried on with where they are, until you move them. */
export function exportHome(run: Run): string {
  const now = join(tripFolder(run), 'Albums'), old = join(config.oldAlbums, safe(run.name));
  return !existsSync(now) && existsSync(old) ? old : now;
}
/** Where this trip's albums were copied to, or will be. A folder that has gone, because you moved it, no longer counts. */
export const homeOf = (run: Run) => { const last = (stagesDone(run).export as { home?: string } | undefined)?.home; return last && existsSync(last) ? last : exportHome(run); };
export const safe = (s: string) => s.normalize('NFC').replace(/[/\\:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80) || 'album';

interface Item { shot: number; photo: string; name: string; ratio: number; at: number; light: Light | null; files: { path: string; fingerprint: string; bytes: number; to: string }[] }
export interface AlbumPlan { id: number; title: string; film: string; shape: Shape; crops: string; lights: string; final: boolean; dir: string; items: Item[]; detail: Detail; problems: string[]; bytes: number; moveTo?: string } // moveTo is where its folder goes with the next copy, once you gave the album another title
/** What a copy holds. Raise it when a new kind of file joins, so that albums copied before are offered again. 2 brought the film and crop beside each raw photo, 3 the brightness of the previews, 4 a mark in each CR3, 5 the lens fixes. */
const MADE = 5;
/**
 * Lightroom knows a photo by its bytes. It skips one it already has, also when that is in another album or has other settings beside it,
 * so a photo in two albums had the film of the first in both. A CR3 is a row of boxes, and an empty one at the end is allowed and ignored,
 * so each copy gets one with its album's number. Not tried with other kinds of raw file, so those stay exact copies.
 */
const MARK = 16, marked = (f: { path: string }) => extname(f.path).toLowerCase() === '.cr3';
function mark(album: number): Buffer { const b = Buffer.alloc(MARK); b.writeUInt32BE(MARK); b.write('free', 4, 'latin1'); b.writeBigUInt64BE(BigInt(album), 8); return b; }
interface Manifest { tool: string; made?: number; album: number; trip: string; title: string; film: string; crops?: string; lights?: string; complete: boolean; edits?: { file: string; hash: string }[]; files: { file: string; from: string; bytes: number }[] }

export function readManifest(dir: string): Manifest | null {
  try { const m = JSON.parse(readFileSync(join(dir, 'album.json'), 'utf8')); return m.tool === 'photo-album-picker' ? m : null; } catch { return null; }
}

/** Is this album in its folder, whole, exactly as it stands now? */
export function copiedOut(p: AlbumPlan, run: Run): boolean {
  const m = readManifest(p.dir), want = p.items.flatMap((i) => i.files);
  return !!m?.complete && m.album === p.id && m.trip === run.name && m.files.length === want.length && want.every((w) => m.files.some((f) => f.file === w.to && f.from === w.fingerprint) && statSync(join(p.dir, w.to), { throwIfNoEntry: false })?.size === w.bytes);
}

/** Whether what is in its folder also says the same: its title, film, brightness and crops, for Lightroom and in the recipe. */
export const upToDate = (p: AlbumPlan, run: Run) => { const m = readManifest(p.dir); return copiedOut(p, run) && m!.made === MADE && (m!.edits ?? []).every((e) => existsSync(join(p.dir, e.file))) && m!.title === p.title && m!.film === p.film && (m!.crops ?? '') === p.crops && (m!.lights ?? '') === p.lights; };

/** Whether each album is in its folder: not yet, as it stands now, or as it stood before you changed it. Worked out from the folder, never stored. */
export async function copies(db: Db, run: Run, home: string): Promise<Map<number, { dir: string; state: 'none' | 'old' | 'done' }>> {
  return new Map((await planExport(db, run, home)).map((p) => [p.id, { dir: p.dir, state: !readManifest(p.dir) ? 'none' : upToDate(p, run) ? 'done' : 'old' }]));
}

export async function planExport(db: Db, run: Run, home: string): Promise<AlbumPlan[]> {
  const albums = db.prepare("SELECT a.id, a.title, a.film, a.shape, a.final, p.detail FROM album a JOIN proposal p ON p.id = a.proposal_id WHERE p.run_id = ? ORDER BY a.id").all(run.id) as { id: number; title: string; film: string; shape: Shape; final: number; detail: string }[];
  const plans: AlbumPlan[] = [], used = new Set<string>(), earlier = new Map<number, string>();
  // An album copied under an earlier title is still in the folder with that name.
  for (const d of await readdir(home, { withFileTypes: true }).catch(() => [])) if (d.isDirectory()) { const m = readManifest(join(home, d.name)); if (m?.trip === run.name && m.title !== albums.find((a) => a.id === m.album)?.title) earlier.set(m.album, join(home, d.name)); }
  for (const a of albums) {
    let dir = join(home, safe(a.title));
    // Someone else's folder with the same name is left alone.
    for (let n = 2; used.has(dir.toLowerCase()) || (existsSync(dir) && (readManifest(dir)?.album !== a.id || readManifest(dir)?.trip !== run.name)); n++) dir = join(home, `${safe(a.title)} ${n}`);
    used.add(dir.toLowerCase());
    const before = existsSync(dir) ? undefined : earlier.get(a.id), moveTo = before && dir; if (before) dir = before;
    const problems: string[] = [], items: Item[] = [];
    const rows = db.prepare('SELECT s.id AS shot, s.lead_id AS photo, p.name, 1.0 * p.width / p.height AS ratio, COALESCE(c.at, 0.5) AS at, b.base FROM album_shot x JOIN shot s ON s.id = x.shot_id JOIN photo p ON p.id = s.lead_id LEFT JOIN film_base b ON b.photo_id = p.id LEFT JOIN album_crop c ON c.album_id = x.album_id AND c.shot_id = x.shot_id WHERE x.album_id = ? ORDER BY x.position').all(a.id) as (Omit<Item, 'files' | 'light'> & { base: string | null })[];
    for (const [i, { base, ...r }] of rows.entries()) {
      const files: Item['files'] = [];
      for (const f of db.prepare('SELECT path, fingerprint, bytes FROM photo_file WHERE photo_id = ? ORDER BY path').all(r.photo) as { path: string; fingerprint: string; bytes: number }[]) {
        const s = await stat(f.path).catch(() => null);
        if (!s) problems.push(`${f.path} is missing. If you moved it, run prepare again on its new folder.`);
        else if (s.size !== f.bytes) problems.push(`${f.path} has changed since it was read.`);
        files.push({ ...f, bytes: f.bytes + (marked(f) ? MARK : 0), to: `${String(i + 1).padStart(2, '0')} ${safe(r.name)}${extname(f.path)}` });
      }
      items.push({ ...r, light: base ? JSON.parse(base) : null, files });
    }
    if (!items.length) continue; // a theme you haven't chosen photos for yet
    // The guide in the folder shows these, so a copy made before you moved one is out of date.
    const crops = a.shape && `${a.shape} ${items.map((i) => (crop(i.ratio, a.shape) ? i.at : '-')).join(' ')}`;
    // A photo gets its brightness when it is made ready for films, which can be after the first copy.
    const lights = items.map((i) => (i.light && i.files.some(takes) ? hashOf(JSON.stringify(i.light)).slice(0, 8) : '-')).join(' ');
    plans.push({ id: a.id, title: a.title, film: a.film, shape: a.shape, crops, lights, final: !!a.final, dir, items, detail: JSON.parse(a.detail), problems, bytes: items.flatMap((i) => i.files).reduce((s, f) => s + f.bytes, 0), moveTo });
  }
  return plans;
}

const hashOf = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
/** Which photos open in Lightroom with their film, brightness and crop already on, by shot. */
type Ready = Map<number, { film: boolean; light: boolean; crop: boolean }>;

/** Whether a file can have an .xmp beside it. A DNG would need the edits inside it and a JPEG has no such file, so those stay as they are. */
const takes = (f: { path: string }) => { const ext = extname(f.path).toLowerCase(); return RAW.has(ext) && ext !== '.dng'; };
/** The film, brightness and crop for Lightroom, one file for each raw photo. */
async function edits(p: AlbumPlan, looks: Look[]): Promise<{ files: { file: string; hash: string; xmp: string }[]; set: Ready }> {
  const film = p.film ? looks.find((l) => named(l, p.film)) : undefined, profile = film?.path ? await readFile(film.path, 'utf8') : null;
  const files: { file: string; hash: string; xmp: string }[] = [], set: Ready = new Map();
  for (const i of p.items) for (const f of i.files) {
    if (!takes(f)) continue; const ext = extname(f.path).toLowerCase();
    const c = crop(i.ratio, p.shape, i.at), box = c && onSensor(c, lies((await fingerprint(f.path)).head, ext)), xmp = sidecar(profile, box, i.light);
    set.set(i.shot, { film: !!profile, light: !!i.light, crop: !c || !!box });
    files.push({ file: `${f.to.slice(0, -ext.length)}.xmp`, hash: hashOf(xmp), xmp });
  }
  return { files, set };
}

/** Looks are the films in the pack, for whoever copies more than one album and has them already. */
export async function exportAlbum(log: Log, run: Run, p: AlbumPlan, looks?: Look[]): Promise<void> {
  if (p.problems.length) throw new Error(p.problems[0]);
  const { files: xmps, set } = await edits(p, looks ?? (p.film ? await findLooks() : []));
  if (p.moveTo) { await rename(p.dir, p.moveTo); p = { ...p, dir: p.moveTo, moveTo: undefined }; }
  await mkdir(p.dir, { recursive: true });
  const old = readManifest(p.dir), ours = new Map((old?.files ?? []).map((f) => [f.file, f]));
  const wanted = p.items.flatMap((i) => i.files.map((f) => ({ file: f.to, from: f.fingerprint, bytes: f.bytes, path: f.path })));
  // Lightroom takes in every picture in the folder, so the contact sheet isn't one.
  const extras = old?.made ? [] : ['contact-sheet.html', ...(old ? [] : ['recipe.md', 'album.json'])];
  for (const w of [...wanted.map((x) => x.file), ...extras]) if (existsSync(join(p.dir, w)) && !ours.has(w)) throw new Error(`${join(p.dir, w)} already exists and this tool didn't make it, so nothing was changed`);
  // Lightroom may have saved your own edits in one of these, so one that isn't as we left it is never replaced or taken away.
  const before = new Map((old?.edits ?? []).map((e) => [e.file, e.hash])), stale: string[] = [];
  for (const file of new Set([...before.keys(), ...xmps.map((x) => x.file)])) {
    const at = join(p.dir, file), there = await readFile(at).catch(() => null); if (!there) continue;
    if (!before.has(file)) throw new Error(`${at} already exists and this tool didn't make it, so nothing was changed`);
    const now = hashOf(there); if (now !== before.get(file)) throw new Error(`${at} was changed after it was copied. Move it somewhere else, then copy the album again.`);
    if (!xmps.some((x) => x.file === file && x.hash === now)) stale.push(at);
  }
  const save = (complete: boolean, files: Manifest['files']) => writeAtomic(join(p.dir, 'album.json'), JSON.stringify({ tool: 'photo-album-picker', made: MADE, album: p.id, trip: run.name, title: p.title, film: p.film, crops: p.crops, lights: p.lights, complete, edits: xmps.map(({ file, hash }) => ({ file, hash })), files } satisfies Manifest, null, 2));

  // Take away our own copies that no longer belong, but only if they are still as we left them.
  const same = (f: { file: string; from: string }) => wanted.some((w) => w.file === f.file && w.from === f.from), kept = [...ours.values()];
  for (const f of [...kept]) if (!same(f)) {
    // One that was given its mark just before a stop is still written down without it.
    const at = join(p.dir, f.file), s = await stat(at).catch(() => null);
    if (s && s.size !== f.bytes && s.size !== f.bytes + MARK) throw new Error(`${at} was changed after it was exported. Move it somewhere else, then export again.`);
    await rm(at, { force: true }); kept.splice(kept.indexOf(f), 1);
  }
  for (const at of stale) await rm(at, { force: true });
  if (old && !old.made) await rm(join(p.dir, 'contact-sheet.jpg'), { force: true });
  // Name the files before writing them, so a stopped export is still recognised as ours.
  await save(false, [...kept, ...wanted.filter((w) => !kept.some((k) => k.file === w.file)).map(({ path: _, ...w }) => w)]);
  for (const w of wanted) {
    const to = join(p.dir, w.file);
    if ((await stat(to).catch(() => null))?.size === w.bytes) continue;
    if ((await fingerprint(w.path)).id !== w.from) throw new Error(`${w.path} has changed since it was read`);
    // On a Mac this is an instant clone that takes no extra space until one of the two changes.
    await copyFile(w.path, `${to}.part`, constants.COPYFILE_FICLONE);
    if (marked(w)) await appendFile(`${to}.part`, mark(p.id));
    await rename(`${to}.part`, to);
  }
  for (const x of xmps) await writeAtomic(join(p.dir, x.file), x.xmp);
  await writeAtomic(join(p.dir, 'contact-sheet.html'), sheetPage(p.title, await contactSheet(p)));
  await writeAtomic(join(p.dir, 'recipe.md'), recipe(p, set));
  await save(true, wanted.map(({ path: _, ...w }) => w));
  log.event('exported', { album: p.title, files: wanted.length, edits: xmps.length, to: p.dir });
}

/** A picture for the contact sheet, with what the crop leaves out dimmed. The black strip below it stays as it is. */
async function framed(file: string, i: Item, shape: Shape): Promise<Buffer> {
  const c = crop(i.ratio, shape, i.at), im = sharp(file);
  if (!c) return im.toBuffer();
  const { width: W, height } = await im.metadata(), H = height! - STRIP, [x, y, w, h] = [c.x * W!, c.y * H, c.w * W!, c.h * H].map(Math.round);
  return im.composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}"><path fill-rule="evenodd" fill="#0d0c0b" fill-opacity=".66" d="M0 0H${W}V${H}H0ZM${x} ${y}V${y + h}H${x + w}V${y}Z"/><rect x="${x + 2}" y="${y + 2}" width="${w - 4}" height="${h - 4}" fill="none" stroke="#fff" stroke-width="4"/></svg>`) }]).toBuffer();
}

async function contactSheet(p: AlbumPlan): Promise<Buffer> {
  const W = 420, across = Math.min(4, p.items.length), parts: OverlayOptions[] = [];
  const cells = await Promise.all(p.items.map(async (i, n) => sharp(await framed(await codedCopy(i.photo, String(n + 1).padStart(2, '0'), 640, 85), i, p.shape)).resize(W, W, { fit: 'contain', background: '#161616' }).toBuffer()));
  cells.forEach((input, n) => parts.push({ input, left: (n % across) * (W + 12) + 12, top: Math.floor(n / across) * (W + 12) + 12 }));
  return sharp({ create: { width: across * (W + 12) + 12, height: Math.ceil(cells.length / across) * (W + 12) + 12, channels: 3, background: '#161616' } }).composite(parts).jpeg({ quality: 86 }).toBuffer();
}

const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const sheetPage = (title: string, jpg: Buffer) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>${html(title)}</title><body style="margin:0;background:#161616"><img alt="Contact sheet of ${html(title)}" style="display:block;max-width:100%;margin:auto" src="data:image/jpeg;base64,${jpg.toString('base64')}"></html>\n`;

export const signed = (n: number, unit = '') => (n ? `${n > 0 ? '+' : '−'}${Math.abs(n)}${unit}` : '0');

export function recipe(p: AlbumPlan, set: Ready = new Map()): string {
  const d = p.detail, film = d.films.find((f) => f.film === p.film), others = d.films.filter((f) => f.film !== p.film), pack = d.pack || filmPack().pack;
  const rows = p.items.map((i, n) => { const f = d.fixes.find((x) => x.shot === i.shot); return `| ${String(n + 1).padStart(2, '0')} ${i.name} | ${set.get(i.shot)?.light ? 'set' : f ? signed(f.exposure) : 'by eye'} | ${f ? signed(f.warmth, ' K') : 'by eye'} | ${f ? signed(f.tint) : 'by eye'} | ${f?.note || ''} |${p.shape ? ` ${cropWords(i.ratio, p.shape, i.at)} |` : ''}`; });
  // What Lightroom can't be told has to be done by hand. Say which photos that goes for when it isn't all of them.
  const left = (what: 'film' | 'crop' | 'light') => p.items.flatMap((i, n) => ((what === 'film' ? p.film : what === 'light' || crop(i.ratio, p.shape)) && !set.get(i.shot)?.[what] ? [String(n + 1).padStart(2, '0')] : []));
  const films = left('film'), crops = left('crop'), dark = left('light'), all = (l: string[]) => l.length === p.items.length, aspect = p.shape && SHAPES[p.shape].name.replace(':', ' x ');
  const steps = [
    `In Lightroom on your computer, make an album and click it. Choose File > Add Photos, pick this folder, and press Review for Import and then Add Photos. It then syncs to your iPad.${set.size ? ' The .xmp files are the film, brightness, crop and lens fixes, so keep them beside the photos.' : ''}`,
    ...(!p.film || all(films) ? ['Apply the film to the first photo. Copy its settings to all the others, so they look like one roll.'] : films.length ? [`The film is already on, except on ${films.join(', ')}. Put it on those by hand.`] : ['The film is already on.']),
    ...(dark.length < p.items.length ? [`The brightness is what Lightroom's own Auto made of each photo, as in the previews you chose the film from.${dark.length ? ` It isn't on ${dark.join(', ')}: press Auto there.` : ''}`] : []),
    ...(set.size ? ['Both lens fixes under Optics are already on: Remove Chromatic Aberration and Enable Lens Corrections.'] : []),
    'Make the small fixes below, so the photos match. The film doesn\'t move these sliders.',
    'If the film looks too strong, lower its Amount. Use the same Amount on every photo.',
    'Look at all of them together in the grid. If one stands out, fix that one, not the film.',
  ];
  return `# ${p.title}

${d.lookInWords}

## Film: ${p.film || 'your choice'}

${film ? `${film.reason}${film.variant ? ` Try the "${film.variant}" variant.` : ''}\n` : ''}
${others.length ? `Other films from ${pack} that would suit it:\n${others.map((f) => `- **${f.film}**${f.variant ? ` (${f.variant})` : ''}: ${f.reason}`).join('\n')}\n` : ''}
${p.shape ? `## Shape: ${p.shape}, ${SHAPES[p.shape].name}

Instagram gives every photo in a post one shape. These copies are whole. The bright frames in contact-sheet.html show the crops you chose, and the table below says the same in words. ${crops.length ? `${set.size && crops.length < p.items.length ? `Lightroom opens the others with that crop on. For ${crops.join(', ')}, ` : 'In Lightroom, '}open Crop, choose ${aspect} and move the photo to match.` : `Lightroom opens every photo with that crop on. To change one, open Crop and move the photo, with Aspect at ${aspect}.`}

` : ''}## In Lightroom

${steps.map((x, i) => `${i + 1}. ${x}`).join('\n')}

| Photo | Exposure | White balance | Tint | Also |${p.shape ? ' Crop |' : ''}
| --- | --- | --- | --- | --- |${p.shape ? ' --- |' : ''}
${rows.join('\n')}

These numbers are Claude's estimates from small copies, so treat them as a starting point. White balance is a shift from the photo's own setting: plus is warmer. Tint: plus is pinker, minus is greener.
`;
}
