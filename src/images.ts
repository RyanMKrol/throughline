import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';
import sharp, { type OverlayOptions } from 'sharp';
import { config, paths } from './config.ts';
import type { Facts } from './db.ts';
import { clockSeconds, parseCr3, parseExif, type Exif } from './exif.ts';

const run = promisify(execFile);
const HEAD = 4_000_000; // CR3 keeps its details and preview in the first 3 MB

export const RAW = new Set(['.cr3', '.cr2', '.nef', '.arw', '.raf', '.dng', '.rw2', '.orf']);
export const PLAIN = new Set(['.jpg', '.jpeg', '.png']);
export const HEIC = new Set(['.heic', '.heif']);
export const isPhoto = (f: string) => [RAW, PLAIN, HEIC].some((s) => s.has(extname(f).toLowerCase()));

/** iCloud leaves a file with a size but no disk blocks. Reading it would start a download. */
export async function isCloudOnly(path: string): Promise<boolean> {
  const s = await stat(path);
  return process.platform === 'darwin' && s.size > 0 && s.blocks === 0;
}

/**
 * Identifies a file by its contents, so a rename or move changes nothing.
 * Hashing 45 MB RAW files whole would mean reading 27 GB for one trip, so this
 * uses the size, the first 4 MB (details and preview) and the last 256 KB.
 */
export async function fingerprint(path: string): Promise<{ id: string; bytes: number; head: Buffer }> {
  const f = await open(path, 'r');
  try {
    const { size } = await f.stat();
    const head = Buffer.alloc(Math.min(size, HEAD));
    await f.read(head, 0, head.length, 0);
    const tail = Buffer.alloc(Math.min(size, 262_144));
    await f.read(tail, 0, tail.length, size - tail.length);
    return { id: createHash('sha256').update(`${size}:`).update(head).update(tail).digest('hex').slice(0, 32), bytes: size, head };
  } finally {
    await f.close();
  }
}

/** macOS's own converter handles iPhone photos and RAW files from most cameras. */
async function viaSips(path: string): Promise<Buffer> {
  const out = join(tmpdir(), `albums-${randomUUID()}.jpg`);
  try {
    await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '90', '-Z', String(config.prepare.previewPx), path, '--out', out]);
    return await readFile(out);
  } catch (e) {
    throw new Error((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'this format needs macOS (sips) to read it' : `sips could not read it: ${(e as Error).message.split('\n')[0]}`);
  } finally {
    await rm(out, { force: true });
  }
}

export const previewPath = (id: string) => join(paths.previews(), `${id}.jpg`);

export interface Prepared { taken: number | null; lat?: number; lon?: number; lens: string; width: number; height: number; facts: Facts }

/** Makes the upright sRGB working copy with all metadata removed. Only ever reads the original. */
export async function preparePhoto(path: string, id: string, head: Buffer): Promise<Prepared> {
  const ext = extname(path).toLowerCase();
  let source: Buffer, exif: Exif;
  if (ext === '.cr3') {
    ({ exif, preview: source } = parseCr3(head));
  } else {
    source = PLAIN.has(ext) ? await readFile(path) : await viaSips(path);
    exif = parseExif((await sharp(source).metadata()).exif);
  }
  let im = sharp(source, { failOn: 'error' });
  // A CR3 preview carries no rotation of its own, so apply the RAW's. Everything else rotates itself, once.
  im = ext === '.cr3' ? im.rotate(({ 3: 180, 6: 90, 8: 270 } as Record<number, number>)[exif.orientation ?? 1] ?? 0) : im.autoOrient();
  const { data, info } = await im
    .resize(config.prepare.previewPx, config.prepare.previewPx, { fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb').jpeg({ quality: 88 }).toBuffer({ resolveWithObject: true });
  mkdirSync(paths.previews(), { recursive: true });
  await writeAtomic(previewPath(id), data);
  return { taken: clockSeconds(exif), lat: exif.lat, lon: exif.lon, lens: exif.lens ?? '', width: info.width, height: info.height, facts: await measure(data) };
}

export async function writeAtomic(path: string, data: Buffer | string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, path);
}

const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
/** sRGB (0 to 255) to OKLab, where equal steps look equal. */
export function oklab(r: number, g: number, b: number): [number, number, number] {
  const R = lin(r / 255), G = lin(g / 255), B = lin(b / 255);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

async function measure(jpeg: Buffer): Promise<Facts> {
  const small = await sharp(jpeg).resize(150, 150, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const L: number[] = [];
  let chroma = 0, warm = 0;
  for (let i = 0; i < small.data.length; i += small.info.channels) {
    const [l, a, b] = oklab(small.data[i], small.data[i + 1], small.data[i + 2]);
    L.push(l); chroma += Math.hypot(a, b); warm += b;
  }
  const n = L.length, light = L.reduce((a, b) => a + b, 0) / n;
  L.sort((a, b) => a - b);

  const grey = await sharp(jpeg).greyscale().blur(0.8).raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = grey.info, g = grey.data, T = 90;
  // The sharpest tiles only, so a soft background is not marked down.
  const tiles: number[] = [];
  let blown = 0, black = 0;
  for (const v of g) { if (v > 250) blown++; if (v < 5) black++; }
  for (let y = 1; y + T < h; y += T) for (let x = 1; x + T < w; x += T) {
    let sum = 0, sq = 0;
    for (let j = y; j < y + T; j++) for (let i = x; i < x + T; i++) {
      const k = j * w + i, d = g[k - 1] + g[k + 1] + g[k - w] + g[k + w] - 4 * g[k];
      sum += d; sq += d * d;
    }
    tiles.push(sq / (T * T) - (sum / (T * T)) ** 2);
  }
  tiles.sort((a, b) => b - a);
  const top = tiles.slice(0, 12);
  return {
    sharp: round(top.reduce((a, b) => a + b, 0) / Math.max(1, top.length), 1), blown: round(blown / g.length, 4), black: round(black / g.length, 4),
    light: round(light), contrast: round(L[Math.floor(n * 0.9)] - L[Math.floor(n * 0.1)]), colour: round(chroma / n), warmth: round(warm / n, 4),
  };
}

const LETTERS = 'ACDEFGHJKLMNPQRTUVWXY';
/** A fixed random-looking code for each shot. Claude has to read it off the picture, which proves the picture arrived. */
export function codeFor(shotId: number): string {
  const n = LETTERS.length, total = n ** 3;
  let x = (shotId * 5647 + 1213) % total; // 5647 shares no factor with 21, so codes never clash within 9,261 shots
  let s = '';
  for (let i = 0; i < 3; i++) { s += LETTERS[x % n]; x = Math.floor(x / n); }
  return s;
}

export const strip = (w: number, h: number, text: string) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#000"/><text x="8" y="${h - 8}" font-family="Helvetica, Arial, DejaVu Sans, sans-serif" font-weight="700" font-size="${h - 8}" fill="#fff">${text}</text></svg>`);

/** How tall the strip with the code is, in pixels. */
export const STRIP = 32;
/** The small copy Claude sees, with its code in a black strip along the bottom. */
export async function codedCopy(photoId: string, code: string, px: number, quality: number): Promise<string> {
  const out = join(paths.copies(), `${photoId}-${code}-${px}-${quality}.jpg`);
  if (existsSync(out)) return out;
  mkdirSync(paths.copies(), { recursive: true });
  const { data, info } = await sharp(previewPath(photoId)).resize(px, px, { fit: 'inside' }).toBuffer({ resolveWithObject: true });
  await writeAtomic(out, await sharp(data).extend({ bottom: STRIP, background: '#000' }).composite([{ input: strip(info.width, STRIP, code), top: info.height, left: 0 }]).jpeg({ quality }).toBuffer());
  return out;
}

/** Near-identical frames side by side, lettered, so Claude can choose the keeper. */
export async function lettered(photoIds: string[], code: string): Promise<string> {
  const key = createHash('sha256').update(photoIds.join()).digest('hex').slice(0, 16);
  const out = join(paths.copies(), `strip-${key}-${code}.jpg`);
  if (existsSync(out)) return out;
  mkdirSync(paths.copies(), { recursive: true });
  const cells = await Promise.all(photoIds.map(async (id, i) => {
    const { data, info } = await sharp(previewPath(id)).resize(520, 520, { fit: 'inside' }).toBuffer({ resolveWithObject: true });
    return { input: await sharp(data).composite([{ input: strip(44, 40, String.fromCharCode(65 + i)), top: 0, left: 0 }]).toBuffer(), w: info.width, h: info.height };
  }));
  const parts: OverlayOptions[] = [];
  let x = 0, y = 0, rowH = 0, W = 0;
  cells.forEach((c, i) => {
    if (i && i % 4 === 0) { x = 0; y += rowH + 6; rowH = 0; }
    parts.push({ input: c.input, left: x, top: y });
    x += c.w + 6; rowH = Math.max(rowH, c.h); W = Math.max(W, x);
  });
  const H = y + rowH;
  parts.push({ input: strip(W, 32, code), left: 0, top: H });
  await writeAtomic(out, await sharp({ create: { width: W, height: H + 32, channels: 3, background: '#282828' } }).composite(parts).jpeg({ quality: 80 }).toBuffer());
  return out;
}

/** A film on a few photos, side by side, with its code. The name marks it as a sheet, so clearCopies takes it. */
export async function filmSheet(files: string[], code: string): Promise<string> {
  const out = join(paths.copies(), `strip-${createHash('sha256').update(files.join()).digest('hex').slice(0, 16)}-${code}.jpg`);
  if (existsSync(out)) return out;
  const cells = await Promise.all(files.map((f) => sharp(f).resize({ height: 420 }).toBuffer({ resolveWithObject: true })));
  let x = 0; const parts: OverlayOptions[] = cells.map(({ data, info }) => { const left = x; x += info.width + 6; return { input: data, left, top: 0 }; });
  const W = x - 6; parts.push({ input: strip(W, STRIP, code), left: 0, top: 420 });
  await writeAtomic(out, await sharp({ create: { width: W, height: 420 + STRIP, channels: 3, background: '#282828' } }).composite(parts).jpeg({ quality: 84 }).toBuffer());
  return out;
}

/** Deletes the page-sized copies of these photos, with and without a film, and those Claude was sent. They are made again when they are needed. `all` is for when no trip is left to need any. */
export async function clearCopies(photos: Set<string>, all = false): Promise<void> {
  // A sheet of near-identical frames doesn't say whose it is, so all of those go.
  for (const f of await readdir(paths.copies()).catch(() => [])) if (all || f.startsWith('strip-') || photos.has(f.replace(/^film-/, '').split('-')[0])) await rm(join(paths.copies(), f), { force: true });
}
