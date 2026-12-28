import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type Claude, Halted, PlanLimit, int, list, obj, oneOf, str, strs, type Picture } from './claude.ts';
import { config, paths } from './config.ts';
import { getRun, runShots, stagesDone, type Db, type Run, type Shot } from './db.ts';
import { filmPack } from './films.ts';
import { gate } from './ideas.ts';
import { codeFor, filmSheet } from './images.ts';
import { pickerState } from './picker.ts';
import { readOutings } from './places.ts';
import { filmPath, looksFound, type LookRow } from './previews.ts';
import { Refused } from './refused.ts';
import { reviewState } from './review.ts';
import { NO_NAMES } from './stages/look.ts';
import { fit } from './stages/suggest.ts';

/** What you are looking at while you ask: the page, and the album and film on it. */
export interface Spot { page: string; album?: number; film?: string }
/** What goes with an answer: films on an album, photos and albums, to press on the page. */
export interface Show { films?: { album: number; look: string }[]; photos?: number[]; albums?: number[] }
export interface Line { id: number; who: 'you' | 'claude'; text: string; spot: Spot; show: Show; problem: string }
interface Look { what: 'films' | 'album' | 'could-fit' | 'trip'; album: number; films: string[] }
interface Answer { look: Look[]; say: string; show: { films: { album: number; film: string }[]; photos: string[]; albums: number[] } }

const PAGES: Record<string, string> = {
  read: 'Set-up: reading the photos', look: "Set-up: Claude's first look", places: 'Set-up: naming the places', mark: 'Set-up: marking photos', ideas: 'Set-up: writing their own ideas', themes: 'Themes',
  album: 'Choose photos', narrow: 'Narrow down', films: 'Compare films', missed: 'Compare films: films Claude would give a second look', whole: 'Pick the film', review: "One last look: Claude's ideas for the finalized albums", upload: 'Ready to post: every finalized album with its text and its folder, and at the end clearing up the originals', reset: 'Reset the trip',
};
const SYSTEM = `You are the chat in Throughline, a tool that helps one photographer turn holiday photos into Instagram albums. You give advice. They choose.

How it works: they shortlist themes, and each becomes an album. For each album they choose photos, narrow them down, compare films (looks from their Lightroom pack, on three of its photos), shortlist films, see the whole album in those, and pick one. Then they finalize it. In the end every finalized album is copied to a folder and gets a text to post with it.
- Themes: Shortlist, Remove, and a box for their own ideas.
- Choose photos: press a photo to choose it. Narrow down: press one to cut it, and drag to put them in order.
- One last look: once albums are finalized you go over them and suggest changes, each with a button there. It can be skipped.
- Compare films: "Shortlist" and "Use this film" under each film. Pick the film: a row for each shortlisted film, with "Take off" and "Use this film". Films taken off are under "Set aside" there, with "Bring back" and "Use this film".

What you get: the state of the trip as it is right now, what they are looking at, and the conversation. It is fresh with every message, so trust it over what was said before.
You can ask to see more with "look". The tool then shows it to you and asks you again. Leave "say" empty when you do.
- films: the previews of the films you name, on that album's photos. Look before you say how a film looks on their photos, or how alike two films are. Names alone don't tell. Ask for all you need at once, for more than one album if it helps.
- album: the photos chosen for an album, with notes. could-fit: photos that fit its theme but aren't chosen. trip: a line about every photo of the trip, without pictures.
Only look when the answer needs it. They are waiting.

How to answer, in "say":
- Short and warm, a little playful, in plain words. Usually 2 to 5 sentences. Get to the point first, with no praise for the question. No headings, no lists longer than three, no markdown, no dashes as punctuation.
- Be specific to their photos and albums. Call albums and films by name, and photos by what is in them. Never write a code or an album number.
- Offer at most three options, say what each would do for the album, and leave the choice to them. You can say which way you lean and why.
- When a film should change, start with films they shortlisted or set aside for that album before. Those are already to their taste. Leave out ones another album uses, unless you say so. Only then go wider.
- When albums share a film or have films that look alike, say which ones.
- You can't change anything here, and never say you did. Say where they can do it.
- If you don't know, or a preview isn't made yet, say so. Never make up a film, a photo or a place.
In "show" you put what you talk about, so they can see it and press it: films on an album, photos by code, albums by number. Show every film you suggest, on the album you suggest it for. Leave the lists empty when there is nothing to show.
${NO_NAMES}`;

const SCHEMA = obj({
  look: list(obj({ what: oneOf('films', 'album', 'could-fit', 'trip'), album: int(0, 1e9), films: strs })), say: str,
  show: obj({ films: list(obj({ album: int(0, 1e9), film: str })), photos: strs, albums: list(int(0, 1e9)) }),
});

type Theme = ReturnType<typeof pickerState>['proposals'][number];
type Album = Theme & { album: NonNullable<Theme['album']> };
const n = (x: number, one: string) => `${x} ${one}${x === 1 ? '' : 's'}`;
const quoted = (s: string) => JSON.stringify(s);

/** Everything about a trip that a question can be about, read afresh for each message. */
function read(db: Db, run: Run) {
  const shots = runShots(db, run.id), by = new Map(shots.map((s) => [s.id, s])), looks = looksFound(db), g = gate(db, run.id), all = pickerState(db, run.id).proposals;
  // Until they have written their own ideas nobody hears of Claude's, and Claude in the chat doesn't either.
  const themes = all.filter((p) => !g.hidden || p.own || p.album), albums = themes.filter((p): p is Album => !!p.album);
  const twice = new Set(looks.map((l) => l.name).filter((name, i, names) => names.indexOf(name) !== i)), name = (l: LookRow) => (twice.has(l.name) ? `${l.name} (${l.grp})` : l.name); // as the pages name them
  const named = new Map(looks.map((l) => [name(l).toLowerCase(), l])), byLook = new Map(looks.map((l) => [l.id, l]));
  const place = new Map(readOutings(db, run.id).flatMap((o) => o.shots.map((s) => [s, o.name] as const)));
  return { run, shots, by, looks, gate: g, themes, albums, name, find: (film: string) => named.get(film.trim().toLowerCase()), byLook, place };
}
type Trip = ReturnType<typeof read>;

/** What came of the last look over the finalized albums, so a question about it can be answered. */
function lastLook(db: Db, t: Trip): string {
  const { result: r } = reviewState(db, t.run, t.albums), title = (id: number) => quoted(t.albums.find((p) => p.id === id)?.title ?? ''), what = (s: number) => t.by.get(s)?.note?.subject ?? 'a photo'; if (!r) return '';
  const ideas = r.albums.flatMap((a) => a.ideas.filter((i) => i.state === 'open').map((i) => `${title(a.album)}: ${i.what === 'frame' ? 'use another frame of' : i.what} ${what(i.shot)}${i.out ? ` for ${what(i.out)}` : ''} (${i.why})`));
  return `Your last look over their finalized albums said: ${r.say} Ideas still open: ${[...ideas, ...r.notes.map((x) => `${x.albums.map(title).join(' and ')}: ${x.why}`)].join('; ') || 'none'}. Posting order: ${r.order.map(title).join(', ')}.`;
}
/** The trip in words: what Claude is told with every message. No dates, file names or positions. */
export function brief(db: Db, run: Run, t: Trip = read(db, run)): string {
  const { shots, themes, albums, looks, name, byLook } = t, names = (ids: string[]) => ids.flatMap((id) => byLook.get(id) ?? []).map(name).join(', ') || 'none';
  const places = new Map<string, number>(); for (const s of shots) { const p = t.place.get(s.id); if (p) places.set(p, (places.get(p) ?? 0) + 1); }
  const marks = (m: string) => shots.filter((s) => s.mark === m).length, done = stagesDone(run);
  const about = (p: Theme) => (p.own ? `their own idea, in their words: ${quoted(p.detail.same)}` : `what holds it together: ${p.detail.same}`);
  const album = (p: Album) => {
    const a = p.album, v = a.previews;
    return [`Album ${p.id}, ${quoted(p.title)}. ${about(p)}`,
      `  ${n(a.shots.length, 'photo')} chosen, aiming for ${a.target}, ${a.narrowed ? 'narrowed down' : 'not narrowed down yet'}. ${a.shape || 'Portrait or landscape not decided yet'}. ${n(a.strong.length, 'photo')} would fit it well.`,
      `  Film: ${a.film || 'not chosen yet'}. Shortlist: ${names(v.kept)}. Set aside (shortlisted before, then taken off): ${names(a.aside)}.`,
      `  Previews: ${looks.length ? `${looks.filter((l) => v.photos.some((x) => x.done.includes(l.id))).length} of ${looks.length} films are made` : 'none'}.${!p.own && p.detail.films.length ? ` Suggested in words when the theme was found: ${p.detail.films.map((f) => f.film).join(', ')}.` : ''}`,
      `  ${a.final ? 'Finalized' : 'Not finalized'}.${p.note ? ` Their note: ${quoted(p.note)}` : ''}`].join('\n');
  };
  const uses = new Map<string, string[]>(); for (const p of albums) if (p.album.film) uses.set(p.album.film, [...(uses.get(p.album.film) ?? []), quoted(p.title)]);
  const shared = [...uses].filter(([, who]) => who.length > 1), free = themes.filter((p) => !p.album && !p.cleared && (p.passed || p.own || p.axis === 'asked')), gone = themes.filter((p) => p.cleared);
  const groups = [...new Set(looks.map((l) => l.grp))];
  return [
    `The trip: ${quoted(run.name)}, ${n(shots.length, 'photo')} (near-identical ones count as one). Marked by them: ${marks('yes')} yes, ${marks('maybe')} maybe, ${marks('no')} no.${done.finish ? ' The trip is finished.' : ''}`,
    places.size ? `Places: ${[...places].map(([p, c]) => `${p} (${c})`).join('; ')}.` : '',
    `Albums:\n${albums.map(album).join('\n') || 'none yet'}`,
    shared.length ? `The same film is on more than one album: ${shared.map(([film, who]) => `${film} on ${who.join(' and ')}`).join('; ')}.` : '',
    `Themes not shortlisted: ${free.map((p) => `${p.id} ${quoted(p.title)} (${about(p)})`).join('; ') || 'none'}.`,
    gone.length ? `Themes they removed: ${gone.map((p) => quoted(p.title)).join(', ')}.` : '',
    t.gate.hidden ? `They have written ${t.gate.have} of ${t.gate.need} ideas of their own. Until those are written, don't suggest themes. Help them find their own instead, with a question or two about the trip.` : '',
    looks.length ? `Every film in their pack:\n${groups.map((g) => `${g}: ${looks.filter((l) => l.grp === g).map(name).join(', ')}`).join('\n')}` : `No films from Lightroom were found, so there are no previews. By name, ${filmPack().pack} has: ${filmPack().films.map((f) => f.name).join(', ')}.`,
  ].filter(Boolean).join('\n\n');
}

function spotWords(t: Trip, s: Spot): string {
  const p = t.themes.find((x) => x.id === s.album), l = s.film ? t.byLook.get(s.film) : undefined;
  return `${PAGES[s.page] ?? 'the trip'}${p ? `, album ${p.id} ${quoted(p.title)}` : ''}${l ? `, with ${t.name(l)} in view` : ''}`;
}

/** Shows Claude what it asked for: words, and pictures with codes. What isn't there is said, so it can't be guessed at. */
async function reveal(t: Trip, looks: Look[]): Promise<{ text: string; pictures: Picture[] }> {
  const out: string[] = [], pictures: Picture[] = [], used = new Set(t.shots.map((s) => codeFor(s.id))), sent = new Set<string>(); let next = 9_260, films = 0;
  const code = () => { while (used.has(codeFor(next))) next--; return codeFor(next--); };
  const line = (s: Shot, full: boolean) => `${codeFor(s.id)}: ${s.note ? `${s.note.subject}. ${full ? `${s.note.description} ` : ''}Light: ${s.note.light}` : 'no note yet'}${t.place.get(s.id) ? ` At ${t.place.get(s.id)}.` : ''} ${s.mark ? `They marked it ${s.mark}.` : ''}`.trim();
  const see = async (shots: Shot[]) => { const fresh = shots.filter((s) => !sent.has(codeFor(s.id))); for (const s of fresh) sent.add(codeFor(s.id)); pictures.push(...await fit(fresh)); };
  for (const l of looks) {
    if (l.what === 'trip') { out.push(`Every photo of the trip:\n${t.shots.map((s) => line(s, false)).join('\n')}`); continue; }
    const p = t.albums.find((x) => x.id === l.album); if (!p) { out.push(`There is no album ${l.album}.`); continue; }
    if (l.what === 'films') {
      out.push(`Films on ${quoted(p.title)}. Each picture is one film on the same photos, side by side, with its code below:`);
      const some = async (id: string, words: string) => {
        const files = p.album.previews.photos.filter((x) => (id === 'base' ? x.base : x.done.includes(id))).map((x) => filmPath(x.photo, id)).filter((f) => existsSync(f));
        if (!files.length) { out.push(`${words}: no preview of it here yet.`); return; }
        const c = code(); pictures.push({ code: c, file: await filmSheet(files, c) }); out.push(`${c}: ${words}`);
      };
      await some('base', 'without a film');
      for (const film of new Set(l.films)) {
        const look = t.find(film);
        if (!look) out.push(`${film}: not in their pack.`); else if (films++ >= config.chat.films) out.push(`${film}: not shown, that was too many at once.`); else await some(look.id, t.name(look));
      }
      continue;
    }
    const ids = l.what === 'album' ? p.album.shots : p.album.strong.filter((s) => !p.album.shots.includes(s)), some = ids.slice(0, config.chat.photos).flatMap((s) => t.by.get(s) ?? []);
    out.push(`${l.what === 'album' ? `The photos chosen for ${quoted(p.title)}, in order` : `Photos that fit ${quoted(p.title)} but aren't chosen, closest first`}${ids.length > some.length ? ` (${some.length} of ${ids.length})` : ''}:\n${some.map((s) => line(s, true)).join('\n') || 'none'}`);
    await see(some);
  }
  let bytes = 0; const fits = pictures.filter((x) => (bytes += statSync(x.file).size) <= config.claude.maxImageBytes);
  if (fits.length < pictures.length) out.push('Not every picture fits in one go. Those without a picture you have not seen.');
  return { text: out.join('\n'), pictures: fits };
}

/** What the page says while Claude looks something up. */
function lookWords(t: Trip, looks: Look[]): string {
  const [l] = looks, p = t.albums.find((x) => x.id === l.album), films = new Set(looks.flatMap((x) => (x.what === 'films' ? x.films : []))).size, albums = new Set(looks.map((x) => x.album)).size;
  return l.what === 'trip' ? 'Going through all your photos' : l.what === 'films' ? `Looking at ${n(films, 'film')} on ${albums > 1 ? `${albums} albums` : p?.title ?? 'your album'}` : `Looking through ${p?.title ?? 'your album'}`;
}

/**
 * The chat about a trip. It answers beside whatever else runs, so a question never waits for a job, and it only reads:
 * nothing here changes an album. The conversation is kept with the trip, and goes with it.
 */
export class Chat {
  private now = new Map<number, { stop: AbortController; doing: string; over: Promise<void> }>();
  constructor(private db: Db, private claude: Pick<Claude, 'ask'>) {}

  get busy(): boolean { return this.now.size > 0; }

  state(trip: number) {
    const lines = (this.db.prepare('SELECT id, who, text, spot, show, problem FROM chat WHERE run_id = ? AND gone = 0 ORDER BY id').all(trip) as (Omit<Line, 'spot' | 'show'> & { spot: string; show: string })[]).map((r) => ({ ...r, spot: JSON.parse(r.spot) as Spot, show: JSON.parse(r.show) as Show }));
    const now = this.now.get(trip), last = lines.at(-1);
    // The tool was restarted before the answer came.
    if (!now && last?.who === 'you' && !last.problem) last.problem = 'That got cut off before I could answer.';
    return { lines, doing: now?.doing ?? null };
  }

  /** Asks something. The answer comes later, in `state`. */
  ask(run: Run, typed: unknown, at: unknown): void {
    const text = String(typed ?? '').replace(/\r/g, '').trim();
    if (!text) throw new Refused('Type a question first.');
    if (text.length > config.chat.longest) throw new Refused(`That is a bit long. Keep it under ${config.chat.longest} characters.`);
    if (this.now.has(run.id)) throw new Refused('Claude is still answering. Wait a moment, or stop it.');
    const s = (at ?? {}) as Partial<Spot>, spot: Spot = { page: Object.hasOwn(PAGES, String(s.page)) ? String(s.page) : '', ...(Number.isInteger(s.album) && { album: s.album }), ...(typeof s.film === 'string' && { film: s.film.slice(0, 40) }) };
    this.answer(run.id, Number(this.db.prepare("INSERT INTO chat (run_id, who, text, spot) VALUES (?, 'you', ?, ?)").run(run.id, text, JSON.stringify(spot)).lastInsertRowid));
  }

  /** Tries the last question again, after it went wrong. */
  again(run: Run): void {
    const last = this.state(run.id).lines.at(-1);
    if (this.now.has(run.id) || last?.who !== 'you') throw new Refused('There is nothing to ask again.');
    this.db.prepare("UPDATE chat SET problem = '' WHERE id = ?").run(last.id); this.answer(run.id, last.id);
  }

  /** Stops the answer under way. Resolves once nothing more will be written for this trip. */
  async stop(trip: number): Promise<void> { const now = this.now.get(trip); now?.stop.abort(); await now?.over; }

  /** Empties the chat. It can be put back until it is emptied again. */
  async clear(trip: number): Promise<void> {
    await this.stop(trip);
    this.db.transaction(() => { this.db.prepare('DELETE FROM chat WHERE run_id = ? AND gone = 1').run(trip); this.db.prepare('UPDATE chat SET gone = 1 WHERE run_id = ?').run(trip); })();
  }
  restore(trip: number): void { this.db.prepare('UPDATE chat SET gone = 0 WHERE run_id = ?').run(trip); }

  private answer(trip: number, question: number): void {
    const stop = new AbortController(), now = { stop, doing: 'Thinking', over: Promise.resolve() }; this.now.set(trip, now);
    const fail = (why: string) => this.db.prepare('UPDATE chat SET problem = ? WHERE id = ?').run(why, question);
    now.over = this.think(trip, question, AbortSignal.any([stop.signal, AbortSignal.timeout(config.chat.timeoutMs)]), (words) => { now.doing = words; })
      .then(({ say, show }) => { this.db.prepare("INSERT INTO chat (run_id, who, text, show) VALUES (?, 'claude', ?, ?)").run(trip, say, JSON.stringify(show)); })
      .catch((e: Error) => { fail(stop.signal.aborted ? 'Stopped.' : e instanceof Halted ? 'That took too long, so I gave up.' : e instanceof PlanLimit ? "Your Claude plan's allowance is used up for now. Ask again once it resets." : `That didn't work: ${e.message.replace(/^chat: /, '')}`); })
      .finally(() => { this.now.delete(trip); });
  }

  private async think(trip: number, question: number, signal: AbortSignal, doing: (words: string) => void): Promise<{ say: string; show: Show }> {
    const run = getRun(this.db, String(trip)), t = read(this.db, run), lines = this.state(trip).lines.filter((l) => l.id <= question), asked = lines.at(-1)!, codes = new Map(t.shots.map((s) => [codeFor(s.id), s.id]));
    const film = (x: { album: number; look: string }) => { const l = t.byLook.get(x.look), p = t.albums.find((a) => a.id === x.album); return l && p ? [`${t.name(l)} on ${quoted(p.title)}`] : []; };
    const before = lines.slice(-1 - config.chat.remember, -1).map((l) => (l.who === 'you' ? `They, on ${spotWords(t, l.spot)}: ${l.text}` : `You: ${l.text}${l.show.films?.length ? `\n(You showed: ${l.show.films.flatMap(film).join('; ')})` : ''}`));
    const said = `${[brief(this.db, run, t), lastLook(this.db, t)].filter(Boolean).join("\n\n")}\n\n${before.length ? `The conversation so far:\n${before.join('\n')}\n\n` : ''}They are now on ${spotWords(t, asked.spot)}, and say:\n${asked.text}`;
    let seen = '', pictures: Picture[] = [];
    for (let round = 0; ; round++) {
      const last = round === config.chat.looks;
      const a = await this.claude.ask<Answer>({
        name: 'chat', model: config.claude.strong, effort: 'low', system: SYSTEM, schema: SCHEMA, signal, folder: join(paths.chats(), String(trip)), pictures,
        text: `${said}${seen && `\n\nWhat you asked to see:\n${seen}`}${last ? '\n\nYou have seen enough. Answer now, with "look" empty.' : ''}`,
        check: (x) => {
          if (x.look.length && !last) return undefined;
          if (!x.say.trim()) return 'the answer was empty';
          const odd = x.show.films.find((f) => !t.find(f.film)); return odd && t.looks.length ? `there is no film called ${odd.film}` : undefined;
        },
      });
      if (a.look.length && !last) {
        doing(lookWords(t, a.look));
        const more = await reveal(t, a.look.slice(0, 6)); seen += `${seen && '\n\n'}${more.text}`; pictures = [...new Map([...pictures, ...more.pictures].map((p) => [p.code, p])).values()];
        continue;
      }
      const has = (id: number) => t.themes.some((p) => p.id === id);
      return { say: a.say.trim(), show: {
        films: a.show.films.flatMap((f) => { const l = t.find(f.film); return l && t.albums.some((p) => p.id === f.album) ? [{ album: f.album, look: l.id }] : []; }).slice(0, 6),
        photos: [...new Set(a.show.photos.flatMap((c) => codes.get(c) ?? []))].slice(0, 12), albums: [...new Set(a.show.albums.filter(has))].slice(0, 6),
      } };
    }
  }
}
