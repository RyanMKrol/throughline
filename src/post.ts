import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import sharp from 'sharp';
import { type Claude, Halted, PlanLimit, list, obj, str, type Picture } from './claude.ts';
import { config, paths } from './config.ts';
import { runShots, stagesDone, type Db, type Run, type Shot } from './db.ts';
import { parseCr3, parseExif } from './exif.ts';
import { codeFor, codedCopy, filmSheet, fingerprint, isCloudOnly } from './images.ts';
import { pickerState } from './picker.ts';
import { readOutings } from './places.ts';
import { filmPath, looksFound, named } from './previews.ts';
import { Refused } from './refused.ts';
import { NO_NAMES } from './stages/look.ts';

// ---- the facts under the opening: worked out here, never by Claude ----
/** The lines below the opening. Each is there only when it is known. */
export type Stats = Partial<Record<'film' | 'lens' | 'where' | 'when', string>>;
const and = (x: string[]) => (x.length < 2 ? x.join('') : `${x.slice(0, -1).join(', ')} and ${x.at(-1)}`);
/** Most used first. */
const byUse = (x: string[]) => { const n = new Map<string, number>(); for (const v of x) n.set(v, (n.get(v) ?? 0) + 1); return [...n].sort((a, b) => b[1] - a[1]).map(([v]) => v); };

const FEEL = /\s+((?:terribly |soft |cool |warm )?(?:faded?|muted|warm|aged|expired|vibrant|red cast|hc)\b.*)$/i;
/** A film's name the way you would say it: without the pack's version numbers, and what was done to it after a comma. */
export function filmWords(name: string): string {
  const plain = name.replace(/\s+(v\d+|generic|normalised|plus|\++)(?=\s|$)/gi, '').replace(/(\d\w*)\s+(II|III|IV|V)(?=\s|$)/g, '$1').replace(/\bXP(?=\d)/, 'XP ').replace(/^Aerochrome \d+$/i, 'Kodak Aerochrome').trim();
  const feel = plain.match(FEEL)?.[1]; if (!feel) return plain;
  const words = feel.toLowerCase().replace(/terribly /, '').replace(/\bhc\b/, 'high contrast').replace(/\b(cool|warm|muted) faded?\b/, '$1 and faded').replace(/\bfade\b/, 'faded');
  return `${plain.slice(0, -feel.length).trim()}, ${words}`;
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

// ---- the opening ----
const SYSTEM = `You write the opening of an Instagram caption for a photographer's album. Below it the tool lists the film look, the lenses, the place and the date, so leave all of those out.

You get the photos in the order they will be posted. ${NO_NAMES}

What they asked for: one or two lines, "sort of prose and poetic and nice and sort of human".
- One or two short sentences, 30 words at most together. Said the way a person would say it to a friend, with a small turn or a quiet picture in it.
- About what runs through this album and can be seen in it: the light, the colours, the weather, shapes, what people are doing. Be concrete. Someone swiping through must be able to nod.
- Only say what holds for the photos you see. If something is in one photo, don't claim it for all.
- Invent nothing: no feelings of the photographer, no reasons, no story of the day, no facts the photos don't show. No "I" and no "we".
- Plain words and full sentences. No hashtags, emoji, exclamation marks, questions to followers or dashes. Not the tone of an advert or a travel brochure, and none of its words: timeless, whispers, symphony, dance, tapestry, testament, embrace, hidden gem.

The right voice, on other people's albums. Don't reuse these:
"Every door on this street is a different blue. Somebody must have started it."
"Nobody here is in a hurry. Not even the dog."
"The fog kept the hills and gave back the fence posts, one at a time."

Give four openings, the best first. Each notices something else about the album.`;
const SCHEMA = obj({ openings: list(str) });

const longest = 2_200; // Instagram's limit for a caption
interface Row { text: string; stats: string; openings: string; at: number; shots: string }

/**
 * Drafts of the posts that go with albums. Claude writes a few openings from the album's own photos, and everything below them is worked out here.
 * It runs in the server beside whatever else goes on, like the chat, and changes nothing about an album. Nothing is ever posted.
 */
export class Posts {
  private now = new Map<number, { stop: AbortController; trip: number; title: string; over: Promise<void> }>();
  private failed = new Map<number, string>();
  constructor(private db: Db, private claude: Pick<Claude, 'ask'>) {}

  get busy(): boolean { return this.now.size > 0; }
  /** The albums being written about, for the status. */
  get writing(): { trip: number; album: number; title: string }[] { return [...this.now].map(([album, x]) => ({ trip: x.trip, album, title: x.title })); }

  private row = (proposal: number) => this.db.prepare('SELECT text, stats, openings, at, shots FROM post WHERE proposal_id = ?').get(proposal) as Row | undefined;
  private album(run: Run, proposal: number, all = pickerState(this.db, run.id).proposals) {
    const p = all.find((x) => x.id === proposal);
    if (!p?.album) throw new Refused('That album is no longer picked.');
    const by = new Map(runShots(this.db, run.id).map((s) => [s.id, s])), shots = p.album.shots.flatMap((s) => by.get(s) ?? []);
    if (!shots.length) throw new Refused('Choose some photos for this album first.');
    return { title: p.title, film: p.album.film, shots, ids: JSON.stringify(p.album.shots), stats: statsOf(this.db, run.id, p.album.film, shots) };
  }

  /** The drafts of every finalized album, by its number. */
  async all(run: Run) {
    const all = pickerState(this.db, run.id).proposals, out: Record<number, Awaited<ReturnType<Posts['state']>>> = {};
    for (const p of all) if (p.album?.final) out[p.id] = await this.state(run, p.id, all);
    return out;
  }
  /** Drafts one for every finalized album that has none. One that didn't work waits for you to try again. */
  missing(run: Run): void {
    if (stagesDone(run).finish) return;
    for (const p of pickerState(this.db, run.id).proposals) if (p.album?.final && !this.row(p.id) && !this.failed.has(p.id)) this.write(run, p.id);
  }

  /** A draft as it is now. The film, lenses, places and dates in it follow the album. */
  async state(run: Run, proposal: number, all?: ReturnType<typeof pickerState>['proposals']) {
    if (this.row(proposal)) await readLenses(this.db, this.album(run, proposal, all).shots.map((s) => s.lead)); // a photo may have come in since
    const doing = this.now.has(proposal), problem = this.failed.get(proposal) ?? '', r = this.row(proposal);
    if (!r) return { text: null, doing, problem, asks: true, unread: 0 };
    const a = this.album(run, proposal, all), text = freshen(r.text, JSON.parse(r.stats), a.stats), stats = JSON.stringify(a.stats);
    if (stats !== r.stats) this.db.prepare('UPDATE post SET text = ?, stats = ? WHERE proposal_id = ?').run(text, stats, proposal);
    const unread = a.shots.filter((s) => (this.db.prepare('SELECT lens FROM photo WHERE id = ?').get(s.lead) as { lens: string | null }).lens === null).length;
    return { text, doing, problem, asks: this.asks(r, a.ids), unread };
  }
  /** Whether another opening has to come from Claude: you have seen them all, or they are about other photos. */
  private asks = (r: Row, ids: string) => r.shots !== ids || r.at + 1 >= JSON.parse(r.openings).length;

  save(proposal: number, typed: unknown): void {
    const text = String(typed ?? '').replace(/\r/g, ''); if (text.length > longest) throw new Refused(`Instagram takes ${longest.toLocaleString('en-GB')} characters at most.`);
    this.db.prepare('UPDATE post SET text = ? WHERE proposal_id = ?').run(text, proposal);
  }

  /** The first draft, or another opening on top of the draft there is. The next one Claude wrote already comes at once. */
  write(run: Run, proposal: number): void {
    if (this.now.has(proposal)) return;
    const a = this.album(run, proposal), r = this.row(proposal); this.failed.delete(proposal);
    if (r && !this.asks(r, a.ids)) return this.put(proposal, JSON.parse(r.openings), r.at + 1, r.shots);
    const stop = new AbortController(), now = { stop, trip: run.id, title: a.title, over: Promise.resolve() }; this.now.set(proposal, now);
    now.over = this.think(run, a, r ? JSON.parse(r.openings) : [], proposal, AbortSignal.any([stop.signal, AbortSignal.timeout(config.post.timeoutMs)]))
      .catch((e: Error) => { if (!stop.signal.aborted) this.failed.set(proposal, e instanceof Halted || e.name === 'TimeoutError' ? 'That took too long, so I gave up.' : e instanceof PlanLimit ? "Your Claude plan's allowance is used up for now. Try again once it resets." : `That didn't work: ${e.message.replace(/^caption: /, '')}`); })
      .finally(() => { this.now.delete(proposal); });
  }
  /** Stops what is being written for a trip. Resolves once nothing more will be. */
  async stop(trip: number): Promise<void> { await Promise.all([...this.now.values()].filter((x) => x.trip === trip).map((x) => { x.stop.abort(); return x.over; })); }

  private async think(run: Run, a: ReturnType<Posts['album']>, before: string[], proposal: number, signal: AbortSignal): Promise<void> {
    await readLenses(this.db, a.shots.map((s) => s.lead));
    const look = a.film ? looksFound(this.db).find((l) => named(l, a.film)) : undefined, some = a.shots.slice(0, config.post.photos), bare: string[] = [];
    const place = new Map(readOutings(this.db, run.id).flatMap((o) => o.shots.map((s) => [s, o.name] as const)));
    // In the album's own film, because that decides the colours people will see.
    const pictures: Picture[] = await Promise.all(some.map(async (s) => { const code = codeFor(s.id), film = look && filmPath(s.lead, look.id); if (film && existsSync(film)) return { code, file: await filmSheet([film], code) }; bare.push(code); return { code, file: await codedCopy(s.lead, code, 512, 78) }; }));
    signal.throwIfAborted();
    const { openings } = await this.claude.ask<{ openings: string[] }>({
      name: 'caption', model: config.claude.strong, effort: 'medium', system: SYSTEM, schema: SCHEMA, signal, folder: join(paths.chats(), String(run.id)), pictures,
      text: [`The album is called ${JSON.stringify(a.title)}. Its photos, in order:`, some.map((s) => `${codeFor(s.id)}${place.get(s.id) ? `: ${place.get(s.id)}` : ''}`).join('\n'),
        look && bare.length ? `These are shown without the film the album is in, so their colours will differ: ${bare.sort().join(', ')}.` : '', before.length ? `They have seen these openings and want others, about something else:\n${before.map((x) => `- ${x}`).join('\n')}` : ''].filter(Boolean).join('\n\n'),
      check: (x) => (x.openings.length < 2 ? 'there were too few openings' : x.openings.some((o) => !o.trim() || o.length > 260) ? 'an opening was empty or too long' : x.openings.some((o) => /[—–#!]/.test(o)) ? 'an opening had a dash, a hashtag or an exclamation mark' : undefined),
    });
    signal.throwIfAborted();
    const all = [...before, ...openings.map((o) => o.trim().replace(/\s*\n\s*/g, '\n'))]; this.put(proposal, all, before.length, a.ids, run);
  }
  private put(proposal: number, openings: string[], at: number, shots: string, run?: Run): void {
    const r = this.row(proposal), all = JSON.stringify(openings);
    if (r) { const cut = r.text.search(/\n\s*\n/); this.db.prepare('UPDATE post SET text = ?, openings = ?, at = ?, shots = ? WHERE proposal_id = ?').run(cut < 0 ? `${openings[at]}\n\n${block(JSON.parse(r.stats))}`.trim() : openings[at] + r.text.slice(cut), all, at, shots, proposal); return; }
    const { stats } = this.album(run!, proposal); // the lenses have been read by now
    this.db.prepare('INSERT INTO post (proposal_id, text, stats, openings, at, shots) VALUES (?,?,?,?,?,?)').run(proposal, `${openings[at]}\n\n${block(stats)}`.trim(), JSON.stringify(stats), all, at, shots);
  }
}
