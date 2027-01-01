import { existsSync } from 'node:fs';
import { extname } from 'node:path';
import sharp from 'sharp';
import { runShots, stagesDone, type Db, type Run, type Shot } from './db.ts';
import { parseCr3, parseExif } from './exif.ts';
import { fingerprint, isCloudOnly } from './images.ts';
import { pickerState } from './picker.ts';
import { readOutings } from './places.ts';
import { looksFound, named } from './previews.ts';
import { Refused } from './refused.ts';

// ---- the facts about an album ----
/** The lines below your own words. Each is there only when it is known. */
export type Stats = Partial<Record<'film' | 'lens' | 'where' | 'when', string>>;
const and = (x: string[]) => (x.length < 2 ? x.join('') : `${x.slice(0, -1).join(', ')} and ${x.at(-1)}`);
/** Most used first. */
const byUse = (x: string[]) => { const n = new Map<string, number>(); for (const v of x) n.set(v, (n.get(v) ?? 0) + 1); return [...n].sort((a, b) => b[1] - a[1]).map(([v]) => v); };

const FEEL = /\s+((?:terribly |soft |cool |warm )?(?:faded?|muted|warm|aged|expired|vibrant|red cast|hc)\b.*)$/i;
/** A film's name in title case, without the pack's version numbers, and with what was done to it after a comma. */
export function filmWords(name: string): string {
  const plain = name.replace(/\s+(v\d+|generic|normalised|plus|\++)(?=\s|$)/gi, '').replace(/(\d\w*)\s+(II|III|IV|V)(?=\s|$)/g, '$1').replace(/\bXP(?=\d)/, 'XP ').replace(/^Aerochrome \d+$/i, 'Kodak Aerochrome').trim();
  const feel = plain.match(FEEL)?.[1]; if (!feel) return plain;
  const words = feel.toLowerCase().replace(/terribly /, '').replace(/\bhc\b/, 'high contrast').replace(/\b(cool|warm|muted) faded?\b/, '$1 and faded').replace(/\bfade\b/, 'faded');
  return `${plain.slice(0, -feel.length).trim()}, ${words.replace(/\b(?!and\b)[a-z]/g, (x) => x.toUpperCase())}`;
}
/** A lens by its length and aperture. A phone's says only which phone it is, so it is left out. */
export function lensWords(lens: string): string {
  if (/camera/i.test(lens)) return '';
  const mm = lens.match(/(\d+(?:\.\d+)?(?:\s*-\s*\d+(?:\.\d+)?)?)\s*mm/i)?.[1].replace(/\s/g, ''), f = lens.match(/(?:mm|\s)\s*f\/?\s*(\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)/i)?.[1];
  return mm ? `${mm}mm${f ? ` f/${f}` : ''}` : lens.trim();
}
/** Months, with the year once for each. */
export function monthWords(taken: (number | null)[]): string {
  const years = new Map<number, string[]>();
  for (const t of taken.filter((x) => x !== null).sort((a, b) => a - b)) { const d = new Date(t * 1000), y = d.getUTCFullYear(), m = d.toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' }), all = years.get(y) ?? []; if (!all.includes(m)) all.push(m); years.set(y, all); }
  return and([...years].map(([y, m]) => `${and(m)} ${y}`));
}

/** Reads which lens a photo was taken with from its original. Null when there is no original to read, so it is tried again another time. */
async function lensIn(path: string, fingerprinted: string): Promise<string | null> {
  if (!existsSync(path) || await isCloudOnly(path)) return null;
  const { id, head } = await fingerprint(path); if (id !== fingerprinted) return null;
  return lensOf(path, head);
}
/** The same from a file that was just read. */
export async function lensOf(path: string, head: Buffer): Promise<string> {
  try {
    if (extname(path).toLowerCase() === '.cr3') return parseCr3(head).exif.lens ?? '';
    return parseExif(/^(II|MM)/.test(head.subarray(0, 2).toString('latin1')) ? head : (await sharp(path).metadata()).exif).lens ?? '';
  } catch { return ''; }
}
/** Fills in the lenses of photos read before the tool kept them. */
async function readLenses(db: Db, photos: string[]): Promise<void> {
  for (const photo of photos) {
    if ((db.prepare('SELECT lens FROM photo WHERE id = ?').get(photo) as { lens: string | null } | undefined)?.lens !== null) continue;
    let found: string | null = null;
    for (const f of db.prepare('SELECT path, fingerprint FROM photo_file WHERE photo_id = ?').all(photo) as { path: string; fingerprint: string }[]) found = await lensIn(f.path, f.fingerprint).catch(() => null) || found;
    if (found !== null) db.prepare('UPDATE photo SET lens = ? WHERE id = ?').run(found, photo);
  }
}

function statsOf(db: Db, trip: number, film: string, shots: Shot[]): Stats {
  film = looksFound(db).find((l) => named(l, film))?.name ?? film; // without the kind that tells two of the same name apart
  const lenses = byUse(shots.flatMap((s) => lensWords((db.prepare('SELECT lens FROM photo WHERE id = ?').get(s.lead) as { lens: string | null }).lens ?? '') || []));
  const at = new Map(readOutings(db, trip).flatMap((o) => o.shots.map((s) => [s, o.name.split(',').at(-1)!.trim()] as const))), towns = byUse(shots.flatMap((s) => at.get(s.id) || [])), months = monthWords(shots.map((s) => s.taken));
  return {
    ...(film && { film: `Film look: ${filmWords(film)}` }), ...(lenses.length && { lens: `${lenses.length > 1 ? 'Lenses' : 'Lens'}: ${lenses.join(', ')}` }),
    ...(towns.length && { where: `Where: ${towns.join(', ')}` }), ...(months && { when: `When: ${months}` }),
  };
}
const block = (s: Stats) => [s.film, s.lens, s.where, s.when].filter(Boolean).join('\n');
/** Brings the facts in a draft up to date. A line you changed yourself is left as it is. */
export function freshen(text: string, was: Stats, now: Stats): string {
  const lines = text.split('\n');
  for (const k of ['film', 'lens', 'where', 'when'] as const) { const i = was[k] && was[k] !== now[k] ? lines.indexOf(was[k]) : -1; if (i >= 0) lines.splice(i, 1, ...(now[k] ? [now[k]] : [])); }
  return lines.join('\n');
}

// ---- the drafts ----
/** Where your own words go. One word in capitals, because a double click selects it. */
export const PLACEHOLDER = 'PLACEHOLDER';
const longest = 2_200; // Instagram's limit for a caption
interface Row { text: string; stats: string; openings: string }

/** The first lines Claude wrote, in texts from when it still did, make way for the placeholder. Ones you changed or wrote yourself stay. */
export function cleared(text: string, openings: string[]): string {
  const old = openings.find((o) => o && (text === o || text.startsWith(`${o}\n`) && !text.slice(o.length).split('\n')[1].trim()));
  return old === undefined ? text : PLACEHOLDER + text.slice(old.length);
}

/** The texts that go with albums, drafted from what the tool knows. Claude has no part in them, and nothing is ever posted. */
export class Posts {
  constructor(private db: Db) {}

  private row = (proposal: number) => this.db.prepare('SELECT text, stats, openings FROM post WHERE proposal_id = ?').get(proposal) as Row | undefined;

  /** The text of every finalized album, by its number. One that has none yet is drafted, unless the trip is done. */
  async all(run: Run) {
    const all = pickerState(this.db, run.id).proposals, out: Record<number, Awaited<ReturnType<Posts['state']>>> = {};
    for (const p of all) if (p.album?.final) out[p.id] = await this.state(run, p.id, all);
    return out;
  }

  /** A text as it is now. The film, lenses, places and dates in it follow the album. */
  async state(run: Run, proposal: number, all = pickerState(this.db, run.id).proposals) {
    if (!this.row(proposal) && stagesDone(run).finish) return { text: null, unread: 0 };
    const p = all.find((x) => x.id === proposal); if (!p?.album) throw new Refused('That album is no longer picked.');
    const by = new Map(runShots(this.db, run.id).map((s) => [s.id, s])), shots = p.album.shots.flatMap((s) => by.get(s) ?? []);
    await readLenses(this.db, shots.map((s) => s.lead)); // a photo may have come in since
    const now = statsOf(this.db, run.id, p.album.film, shots), stats = JSON.stringify(now), r = this.row(proposal); let text: string;
    if (!r) {
      text = `${PLACEHOLDER}\n\n${block(now)}`.trim();
      this.db.prepare("INSERT INTO post (proposal_id, text, stats, openings, shots) VALUES (?, ?, ?, '[]', '[]')").run(proposal, text, stats);
    } else {
      text = freshen(cleared(r.text, JSON.parse(r.openings)), JSON.parse(r.stats), now);
      if (stats !== r.stats || r.openings !== '[]') this.db.prepare("UPDATE post SET text = ?, stats = ?, openings = '[]', at = 0, shots = '[]' WHERE proposal_id = ?").run(text, stats, proposal);
    }
    return { text, unread: shots.filter((s) => (this.db.prepare('SELECT lens FROM photo WHERE id = ?').get(s.lead) as { lens: string | null }).lens === null).length };
  }

  save(proposal: number, typed: unknown): void {
    const text = String(typed ?? '').replace(/\r/g, ''); if (text.length > longest) throw new Refused(`Instagram takes ${longest.toLocaleString('en-GB')} characters at most.`);
    this.db.prepare('UPDATE post SET text = ? WHERE proposal_id = ?').run(text, proposal);
  }
}
