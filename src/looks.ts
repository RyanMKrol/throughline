import { createHash } from 'node:crypto';
import { open, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { config } from './config.ts';
import type { Db } from './db.ts';
import { pool } from './log.ts';

type Value = string | number | boolean | number[];
/** One film from the owner's pack, as the settings Lightroom needs to put it on a photo. */
export interface Look { id: string; name: string; grp: string; path?: string; settings: { Name: string; UUID: string; Group: string; Cluster: string; Amount: number; Parameters: Record<string, Value> } }

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const text = (s: string) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : ENTITY[name] ?? all));
/** About the profile itself, not the look of the photo. */
export const PROFILE_ONLY = /^(PresetType|Cluster|UUID|Name|ShortName|SortName|Group|Description|Copyright|ContactInfo|CameraModelRestriction|HasSettings|RequiresRGBTables|Supports\w+|ShowIn\w+|Table_\w+)$/;
/** Lightroom keeps these as text, though they look like numbers. */
const WORDS = /^(Version|ProcessVersion|CameraProfile|CameraProfileDigest|LookTable|RGBTable|ToneCurveName\w*)$/;
const value = (k: string, v: string): Value => (WORDS.test(k) ? v : /^true$/i.test(v) ? true : /^false$/i.test(v) ? false : v.trim() && !Number.isNaN(Number(v)) ? Number(v) : v);

const DIGITS = new Map([..."0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?`'|()[]{}@%$#"].map((c, i) => [c, i]));
/**
 * The name Lightroom gives a film's colour table once it has loaded it: the MD5 of the table's own bytes.
 * The pack's files use a made-up name, which Lightroom ignores without saying so. The file holds the table as
 * base-85 text: its size in 4 bytes, then the zlib-packed table.
 */
export function tableName(packed: string): string {
  const out = Buffer.alloc(Math.ceil(packed.length / 5) * 4);
  let size = 0;
  for (let i = 0; i < packed.length; i += 5) {
    const part = packed.slice(i, i + 5);
    let word = 0;
    for (let j = part.length - 1; j >= 0; j--) { const d = DIGITS.get(part[j]); if (d === undefined) throw new Error('Not a colour table'); word = word * 85 + d; }
    out.writeUInt32LE(word % 2 ** 32, size); size += part.length === 5 ? 4 : part.length - 1;
  }
  const table = inflateSync(out.subarray(4, size));
  if (table.length !== out.readUInt32LE(0)) throw new Error('The colour table is cut short');
  return createHash('md5').update(table).digest('hex').toUpperCase();
}

/** Reads one installed profile. Null when the file is something else, such as a slider preset. */
export function parseLook(xmp: string): Look | null {
  const attr = new Map([...xmp.matchAll(/\scrs:(\w+)="([^"]*)"/g)].map((m) => [m[1], text(m[2])]));
  if (attr.get('PresetType') !== 'Look') return null;
  const alt = (k: string) => text(xmp.match(new RegExp(`<crs:${k}>\\s*<rdf:Alt>\\s*<rdf:li[^>]*>([^<]*)</rdf:li>`))?.[1] ?? attr.get(k) ?? '').trim();
  const name = alt('Name'), UUID = attr.get('UUID') ?? '', Group = alt('Group');
  if (!name || !UUID) return null;
  const Parameters: Record<string, Value> = {};
  for (const [k, v] of attr) if (!PROFILE_ONLY.test(k)) Parameters[k] = value(k, v);
  const table = attr.get(`Table_${attr.get('RGBTable')}`);
  // One unreadable film must not stop the rest. It keeps the file's name for its table, and shows up as a film that changed little.
  if (table) try { Parameters.RGBTable = tableName(table); } catch { /* as above */ }
  // Curves are lists of "in, out" points. Lightroom's own scripting wants them as one flat list.
  for (const m of xmp.matchAll(/<crs:(\w+)>\s*<rdf:Seq>([\s\S]*?)<\/rdf:Seq>/g)) if (!PROFILE_ONLY.test(m[1])) {
    const flat = [...m[2].matchAll(/<rdf:li>([^<]*)<\/rdf:li>/g)].flatMap((x) => x[1].split(',').map(Number));
    if (flat.length && flat.every(Number.isFinite)) Parameters[m[1]] = flat;
  }
  return { id: createHash('sha256').update(UUID).digest('hex').slice(0, 16), name, grp: Group, settings: { Name: name, UUID, Group, Cluster: attr.get('Cluster') ?? '', Amount: 1, Parameters } };
}

/** The pack's own files, wherever Lightroom put them. They are only read, and what is read stays in the data folder. */
export async function findLooks(folders: readonly string[] = config.lightroom.packFolders): Promise<Look[]> {
  const files: string[] = [];
  for (const dir of folders) for (const e of await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])) if (e.isFile() && /\.xmp$/i.test(e.name)) files.push(join(e.parentPath, e.name));
  const found = new Map<string, Look>();
  await pool(files.sort(), 16, async (path) => {
    // The film's data can run to megabytes, so look at the start before reading all of it.
    const f = await open(path, 'r').catch(() => null); if (!f) return;
    let start = '';
    try { const b = Buffer.alloc(4096); start = b.toString('utf8', 0, (await f.read(b, 0, b.length, 0)).bytesRead); } finally { await f.close(); }
    if (!/PresetType="Look"/.test(start)) return;
    const look = parseLook(await readFile(path, 'utf8'));
    if (look && config.lightroom.pack.test(`${look.grp} ${look.settings.Cluster}`)) found.set(look.id, { ...look, path });
  });
  const order = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
  return [...found.values()].sort((a, b) => order(a.grp, b.grp) || order(a.name, b.name) || order(a.id, b.id));
}

/** Remembers the films found, so the pages can list them. A film that has gone from the pack goes from here too. */
export function saveLooks(db: Db, looks: Look[]): void {
  db.transaction(() => {
    db.prepare('DELETE FROM look').run();
    looks.forEach((l, i) => db.prepare('INSERT INTO look (id, name, grp, position) VALUES (?,?,?,?)').run(l.id, l.name, l.grp, i));
  })();
}
