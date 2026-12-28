import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import sharp from 'sharp';
import type { Send } from '../src/claude.ts';

/** Every test file gets its own data folder, set before the app's settings are read. */
export const home = mkdtempSync(join(tmpdir(), 'albums-test-'));
process.env.ALBUMS_HOME = join(home, 'data'); process.env.ALBUMS_FOLDER = join(home, 'Throughline'); process.env.ALBUMS_OLD_ALBUMS = join(home, 'Photo albums'); // never the real ones
after(() => rmSync(home, { recursive: true, force: true }));

const two = (n: number) => String(n).padStart(2, '0');
/** A made-up photo: random shapes, so each seed looks different, with real camera details inside. */
export async function photo(path: string, o: { seed: number; minute?: number; lat?: number; lon?: number; shift?: number; orientation?: number; lens?: string }): Promise<string> {
  let s = o.seed * 7919 + 1; const r = (n: number) => ((s = (s * 48271) % 2147483647) % n);
  const shapes = Array.from({ length: 90 }, () => `<rect x="${r(900)}" y="${r(600)}" width="${10 + r(120)}" height="${10 + r(90)}" fill="rgb(${r(256)},${r(256)},${r(256)})" transform="rotate(${r(90)} ${r(900)} ${r(600)})"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><rect width="900" height="600" fill="rgb(${r(256)},${r(256)},${r(256)})"/><g transform="translate(${o.shift ?? 0} 0)">${shapes}</g></svg>`;
  const t = o.minute === undefined ? null : new Date(Date.UTC(2020, 5, 1, 8) + o.minute * 60_000);
  const dms = (v: number) => { const d = Math.floor(v), m = Math.floor((v - d) * 60); return `${d}/1 ${m}/1 ${Math.round(((v - d) * 60 - m) * 60_000)}/1000`; };
  const exif: Record<string, Record<string, string>> = { IFD0: { Make: 'Test', ...(o.orientation ? { Orientation: String(o.orientation) } : {}) } };
  if (t) exif.IFD2 = { DateTimeOriginal: `${t.getUTCFullYear()}:${two(t.getUTCMonth() + 1)}:${two(t.getUTCDate())} ${two(t.getUTCHours())}:${two(t.getUTCMinutes())}:${two(t.getUTCSeconds())}` };
  if (o.lens) (exif.IFD2 ??= {}).LensModel = o.lens;
  if (o.lat !== undefined && o.lon !== undefined) exif.IFD3 = { GPSLatitudeRef: 'N', GPSLatitude: dms(o.lat), GPSLongitudeRef: 'E', GPSLongitude: dms(o.lon) };
  let im = sharp(Buffer.from(svg)).jpeg({ quality: 90 }).withExif(exif);
  if (o.orientation) im = im.withMetadata({ orientation: o.orientation, exif } as any);
  await im.toFile(path);
  return path;
}

/** Stands in for Claude. It knows a photo's code from the small copy on disk, as the real one reads it off the picture. */
export function fakeClaude(over: (name: string, n: number) => { stdout?: string; stderr?: string } | undefined = () => undefined): { send: Send; asked: string[] } {
  const asked: string[] = [], copies = join(process.env.ALBUMS_HOME!, 'copies');
  const send: Send = async (args, message) => {
    const text: string = JSON.parse(message).message.content[0].text, images: string[] = JSON.parse(message).message.content.slice(1).map((c: any) => c.source.data);
    mkdirSync(copies, { recursive: true });
    const codeOf = new Map(readdirSync(copies).map((f) => [readFileSync(join(copies, f)).toString('base64'), f.match(/-([A-Z]{3})(-|\.)/)?.[1] ?? '?']));
    const codes = images.map((i) => codeOf.get(i)!), schema = JSON.parse(args[args.indexOf('--json-schema') + 1]).properties;
    const kind = schema.picks ? 'keeper' : schema.photos?.items.properties.subject ? 'notes' : schema.scenes ? 'scenes' : schema.outings ? 'places' : schema.what_they_like ? 'taste' : schema.albums ? 'ideas' : schema.films ? 'check' : schema.obvious ? 'no-title' : schema.fits ? 'fits' : schema.title ? 'title' : 'other';
    asked.push(kind);
    const special = over(kind, asked.filter((k) => k === kind).length);
    if (special) return { stdout: special.stdout ?? '', stderr: special.stderr ?? '', code: special.stdout ? 0 : 1 };
    const a: any = {
      keeper: () => ({ picks: codes.map((code) => ({ code, best: 'B', reason: 'clearer' })) }),
      notes: () => ({ photos: codes.map((code) => ({ code, subject: `thing ${code}`, description: 'd', place_guess: 'Somewhere', scene_label: `scene ${code}`, composition: 'c', light: 'l', what_is_interesting: 'w', problems: '', clear_failure: false, interest: 7, craft: 7 })) }),
      scenes: () => ({ scenes: text.split('\n').flatMap((l) => { const m = l.match(/^(\d+): (.+?) \(/); return m ? [{ name: m[2], labels: [Number(m[1])] }] : []; }) }),
      places: () => ({ outings: [...text.matchAll(/^Outing (\d+)/gm)].map((m) => ({ number: Number(m[1]), name: `Place ${m[1]}, Town`, sure: true, why_unsure: '', new_place_starts_at: [] })) }),
      taste: () => ({ what_they_like: 'x', photos: text.match(/unmarked: ([A-Z, ]+)\./)![1].split(', ').map((code) => ({ code, p_yes: 85, reason: 'nice' })) }),
      ideas: () => ({ albums: text.includes('asked for this') ? (text.includes('nothing') ? [] : [{ title: 'Asked', constant: 'one', what_varies: 'two', codes: codes.slice(-14, -8), spares: [] }]) : text.includes('colour and tone') ? [{ title: 'Bright', constant: 'one', what_varies: 'two', codes: [...codes.slice(0, 6), 'QQQ'], spares: codes.slice(6, 9) }, { title: 'Dull', constant: 'one', what_varies: 'two', codes: codes.slice(-5), spares: [] }] : [] }),
      check: () => ({ removed: codes.length > 6 ? [{ code: codes[6], reason: 'spare, not added' }] : [], final_order: [...text.split('Spares you may')[0].matchAll(/^([A-Z]{3}): scene/gm)].map((m) => m[1]), cover: codes[2], cohesion: 8, variety: text.includes('"Dull"') ? 4 : 8, photo_strength: 8, interest: 8, weakest_point: `${codes[0]} is soft`, films: [{ film: 'Kodak Portra 400', variant: '', reason: `warm like ${codes[1]}` }, { film: 'Kodak Ektar 100', variant: '', reason: 'bold' }], look_in_words: 'Warm.', per_photo: codes.map((code) => ({ code, exposure: 0.3, warmth: -200, tint: 0, note: '' })) }),
      'no-title': () => ({ link: 'all bright', kind: 'colour', obvious: 9, misfits: [] }), other: () => ({ ok: true }),
      title: () => ({ title: 'A working title' }),
      fits: () => ({ ...(schema.title && { title: ' "Lonely  corners." ' }), fits: codes.slice(Number(text.match(/The first (\d+) photos/)?.[1] ?? 0)).filter((_, i) => i % 3 < 2).map((code, i) => ({ code, score: i % 2 ? 6 : 9 })) }),
    }[kind]!();
    return { stdout: reply({ ...(codes.length ? { codes_seen: codes } : {}), ...a }), stderr: '', code: 0 };
  };
  return { send, asked };
}
export const reply = (structured_output: unknown) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output, usage: { input_tokens: 10, output_tokens: 5 } }) + '\n';
export const failure = (result: string) => JSON.stringify({ type: 'result', is_error: true, result }) + '\n';

/** The parts of a CR3 the tool reads, round a preview as it lies on the sensor. */
export function cr3(preview: Buffer, orientation: number, time: string): Buffer {
  const entry = (tag: number, type: number, count: number, value: number) => { const b = Buffer.alloc(12); b.writeUInt16LE(tag, 0); b.writeUInt16LE(type, 2); b.writeUInt32LE(count, 4); b.writeUInt32LE(value, 8); return b; };
  const tiff = (entries: Buffer[], data = Buffer.alloc(0)) => { const n = Buffer.alloc(2); n.writeUInt16LE(entries.length); return Buffer.concat([Buffer.from('II*\0\x08\0\0\0', 'latin1'), n, ...entries, Buffer.alloc(4), data]); };
  const box = (name: string, body: Buffer) => { const s = Buffer.alloc(4); s.writeUInt32BE(body.length + 8); return Buffer.concat([s, Buffer.from(name), body]); }, size = Buffer.alloc(16); size.writeUInt32BE(preview.length, 12);
  return Buffer.concat([box('CMT1', tiff([entry(0x112, 3, 1, orientation)])), box('CMT2', tiff([entry(0x9003, 2, 20, 26)], Buffer.from(`${time}\0`))), box('CMT4', tiff([])), box('PRVW', Buffer.concat([size, preview]))]);
}
