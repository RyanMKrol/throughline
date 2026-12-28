import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import sharp, { type OverlayOptions, type Sharp } from 'sharp';
import { brief } from '../chat.ts';
import { int, list, obj, oneOf, str, strs, type Claude, type Picture } from '../claude.ts';
import { config, paths } from '../config.ts';
import { getRun, runShots, type Db, type Shot } from '../db.ts';
import { codeFor, previewPath, strip, STRIP, writeAtomic } from '../images.ts';
import { pool as each, type Log } from '../log.ts';
import { pickerState, pool } from '../picker.ts';
import { filmPath, isSetUp, lookNamed, untried, untriedFrames } from '../previews.ts';
import { beside, leftOut, placesOf, saveAlbum, saveReview, setTrying, standingNow, trying, turnedDown, versions, type FilmWant, type Idea, type Review } from '../review.ts';
import { crop, SHAPES } from '../shape.ts';
import { NO_NAMES } from './look.ts';
import { fit, nameCodes } from './suggest.ts';

type Theme = ReturnType<typeof pickerState>['proposals'][number];
type Album = Theme & { album: NonNullable<Theme['album']> };
const quoted = (s: string) => JSON.stringify(s), n = (x: number, one: string) => `${x} ${one}${x === 1 ? '' : 's'}`, tidy = (s: string) => s.replace(/\s+/g, ' ').trim();

/** A photo as it will be posted: in the album's film when that picture is there, cut to the album's shape. */
async function posted(s: Shot, a: Album, look: string | undefined, size: { width?: number; height?: number }): Promise<{ data: Buffer; w: number; h: number }> {
  const film = look ? filmPath(s.lead, look) : '', file = film && existsSync(film) ? film : previewPath(s.lead), m = await sharp(file).metadata(), w = m.width!, h = m.height!, c = crop(w / h, a.album.shape, a.album.crops[s.id]);
  const cut = c ? sharp(file).extract({ left: Math.round(c.x * w), top: Math.round(c.y * h), width: Math.min(w - Math.round(c.x * w), Math.round(c.w * w)), height: Math.min(h - Math.round(c.y * h), Math.round(c.h * h)) }) : sharp(file);
  const { data, info } = await cut.resize({ ...size, fit: 'inside' }).toBuffer({ resolveWithObject: true }); return { data, w: info.width, h: info.height };
}
// A reset clears these by their name, should a stop leave one behind.
const save = async (key: string, code: string, image: Sharp): Promise<Picture> => { const file = join(paths.copies(), `strip-last-${key}-${code}.jpg`); await writeAtomic(file, await image.jpeg({ quality: 80 }).toBuffer()); return { code, file }; };
async function single(s: Shot, a: Album, look: string | undefined, key: string): Promise<Picture> {
  const { data, w, h } = await posted(s, a, look, a.album.shape === 'landscape' ? { width: 560 } : { height: 560 }), code = codeFor(s.id);
  return save(key, code, sharp(data).extend({ bottom: STRIP, background: '#000' }).composite([{ input: strip(w, STRIP, code), top: h, left: 0 }]));
}
const inIts = (s: Shot, look: string | undefined) => !!look && existsSync(filmPath(s.lead, look));
/** Photos that aren't in the album, in its film all the same, and whole: where a crop would sit is up to them. */
async function loose(shots: Shot[], a: Album, look: string | undefined, key: string, room: number, codes = shots.map((s) => codeFor(s.id))): Promise<Picture[]> {
  const whole = { ...a, album: { ...a.album, shape: '' as const } }, make = (px: number) => Promise.all(shots.map(async (s, i) => { const { data, w, h } = await posted(s, whole, look, { width: px, height: px }), code = codes[i]; return save(key, code, sharp(data).extend({ bottom: STRIP, background: '#000' }).composite([{ input: strip(w, STRIP, code), top: h, left: 0 }])); }));
  const pics = await make(512); return bytes(pics) <= room ? pics : make(360);
}
const bytes = (ps: Picture[]) => ps.reduce((n, p) => n + statSync(p.file).size, 0);
/** A whole album on one sheet, in its order, with a number on each photo. */
async function sheet(shots: Shot[], a: Album, look: string | undefined, code: string, key: string): Promise<Picture> {
  const cells = await Promise.all(shots.map((s) => posted(s, a, look, { height: 300 }))), parts: OverlayOptions[] = [], W = 1500; let x = 0, y = 0;
  cells.forEach((c, i) => { if (x && x + c.w > W) { x = 0; y += 306; } parts.push({ input: c.data, left: x, top: y }, { input: strip(40, 34, String(i + 1)), left: x, top: y }); x += c.w + 6; });
  parts.push({ input: strip(W, STRIP, code), left: 0, top: y + 300 });
  return save(key, code, sharp({ create: { width: W, height: y + 300 + STRIP, channels: 3, background: '#808080' } }).composite(parts));
}

const SYSTEM = `You are the last pair of eyes on a photographer's Instagram albums. They picked every photo and every film themselves and are about to edit and post them. You suggest, they decide.
Judge what you see in the pictures. The notes on photos you can't see come from an earlier look and can be off.
Their marks say what they like: yes, maybe or no to "would you post it?". They are your best guide to their taste, better than your own idea of a good photo. No mark means they weren't asked, not that they dislike it, and they chose every photo in an album by hand.
Write to them: short, warm and specific, in plain words. Name what is in a photo. Never write a photo's code or an album's number, and don't use dashes as punctuation.
A photo may be in several of their albums. They like it that way, so never mention it. Never rewrite, correct or score their idea for an album. ${NO_NAMES}`;
const good = <T extends { worth: number }>(xs: T[]) => xs.filter((x) => x.worth >= config.review.gate).sort((x, y) => y.worth - x.worth);
const WORTH = 'worth: from 0 to 10. 9 or 10: they would be sorry to post without it. 7 or 8: clearly better for it. Below 7: leave it out. They have been over these albums many times and chose each photo with care, so a small gain is not worth their while.';

/**
 * Claude's last look at a trip, once albums are finalized. For each album it reads about every photo of the trip and asks to see the ones that might belong,
 * and it sees all albums together, as they would sit on a profile, for the gaps that only show there. Then it judges each album beside those photos and the best fits
 * from places it doesn't have, every one of them in the album's film, because a photo can shine without it and fall flat in it. When nothing it saw holds up, it may ask for a few others.
 * It also holds each photo they picked against its near-identical frames and others of the same thing, for a better version.
 * only is the theme of one album, to go over that one again: what it said about the others stays.
 * Only Lightroom can put a film on, so while pictures are missing this writes down which (`setTrying`) and ends. It is run again once they are there, and its finished calls are kept.
 */
export async function review(db: Db, log: Log, claude: Claude, runId: number, only = 0): Promise<void> {
  const seen = standingNow(db, runId), all = runShots(db, runId), by = new Map(all.map((s) => [s.id, s])), at = new Map(all.map((s) => [codeFor(s.id), s])), place = placesOf(db, runId);
  const albums = pickerState(db, runId).proposals.filter((p): p is Album => !!p.album?.final && (!only || p.id === only)).sort((a, b) => a.album.id - b.album.id), off = turnedDown(db, runId);
  if (!albums.length) return;
  const key = (a: Album | null) => createHash('sha256').update(JSON.stringify([runId, a?.id ?? 'all', seen])).digest('hex').slice(0, 12), made: string[] = [], keep = (ps: Picture[]) => { made.push(...ps.map((p) => p.file)); return ps; };
  const named = new Map(all.map((s) => [codeFor(s.id), { name: s.note?.subject ?? 'a photo' }])), words = (s: string) => tidy(nameCodes(s, named));
  const about = (s: Shot) => `${codeFor(s.id)}: ${s.note ? `${s.note.subject}. ${s.note.description} Light: ${s.note.light}.` : 'no note'}${place.get(s.id) ? ` At ${place.get(s.id)}.` : ''} ${s.width > s.height ? 'Wide' : 'Upright'}.${s.mark ? ` They marked it ${s.mark}.` : ''}`;
  const cuts = (a: Album) => { const xs = a.album.cut.flatMap((id) => by.get(id) ?? []); return xs.length ? `\nThey had these in this album and cut them, so don't bring in one that is much like them:\n${xs.map(about).join('\n')}` : ''; };
  const idea = (a: Album) => (a.own ? `Their idea for it, in their own words: ${quoted(a.detail.same)}` : `What holds it together: ${a.detail.same}`);
  const before = trying(getRun(db, String(runId))), had = before?.go && (before.only ?? 0) === only ? before.wants : [], wants: FilmWant[] = [], results: Review['albums'] = [];
  /** Whether these are all in the film, or as good as it gets. If not, they are asked for. */
  const filmed = (a: Album, look: string | undefined, shots: Shot[], frames: string[] = []) => {
    const tried = new Set(had.flatMap((w) => (w.album === a.id && w.look === look ? w.shots : []))), left = look && isSetUp() ? shots.map((s) => s.id).filter((s) => !tried.has(s) && untried(db, [s], [look])) : [];
    const gone = new Set(had.flatMap((w) => (w.album === a.id && w.look === look ? w.frames ?? [] : []))), more = look && isSetUp() ? untriedFrames(db, frames.filter((f) => !gone.has(f)), look) : [];
    if (left.length || more.length) wants.push({ album: a.id, look: look!, shots: left, frames: more }); return !left.length && !more.length;
  };
  const seenOf = new Map<number, { intro: string; chosen: Shot[]; shown: Shot[]; look: string | undefined; k: string; pictures: Picture[]; free: Shot[]; can: Set<number>; scores: Map<number, number>; wanted: Shot[] }>();
  try {
    await log.stage('go through the photos left out', async (progress) => {
      await each(albums, config.claude.parallel, async (a) => {
        const chosen = a.album.shots.flatMap((id) => by.get(id) ?? []), shown = chosen.slice(0, config.review.album), look = lookNamed(db, a.album.film)?.id, k = key(a);
        const free = leftOut(all, a.album), can = new Set(free.map((s) => s.id)), scores = new Map((db.prepare('SELECT shot_id id, score FROM fit WHERE proposal_id = ?').all(a.id) as { id: number; score: number }[]).map((r) => [r.id, r.score]));
        const pictures = keep(await Promise.all(shown.map((s) => single(s, a, look, k)))), counts = new Map<string, number>();
        for (const s of all) { const p = place.get(s.id); if (p) counts.set(p, (counts.get(p) ?? 0) + (a.album.shots.includes(s.id) ? 1 : 0)); }
        const intro = `The album: ${quoted(a.title)}. ${idea(a)}
${n(chosen.length, 'photo')}, ${a.album.shape ? `cropped to ${SHAPES[a.album.shape].name}` : 'in their own shapes'}${a.album.film ? `, in the film ${a.album.film}` : ''}.${a.note ? ` Their note: ${quoted(a.note)}` : ''}
In order, the first being the cover:
${chosen.map(about).join('\n')}
Places on this trip, with how many of the album's photos come from each: ${[...counts].map(([p, x]) => `${p} (${x})`).join('; ') || 'not known'}.${cuts(a)}`;
        const { see } = await claude.ask<{ see: string[] }>({
          name: `last-look-${a.id}`, model: config.claude.strong, effort: 'medium', system: SYSTEM, pictures, schema: obj({ see: strs }),
          text: `${intro}

You see the album's photos. Every other photo of the trip that could still go in, in words:
${free.map((s) => `${about(s)}${scores.has(s.id) ? ` Fits the idea ${scores.get(s.id)} of 10.` : ''}`).join('\n') || 'none'}

Before you say anything about this album, which of those do you want to see next to it?
Think about what they may have missed: a place on the trip that has the same thing but isn't in the album, a side of the idea nobody shows yet, a stronger version of a weaker photo.${look ? "\nYou will see them in the album's film, and some won't hold up in it. So for each thing that is missing, ask for two or three that could do the job, not only the best one." : ''}
Go through every place on the trip. Don't rely on the scores: an earlier look gave them, one photo at a time, without the album.
see: their codes, up to ${config.review.ask}, most useful first. An empty list is fine.`,
          check: (x) => (x.see.some((c) => !at.has(c)) ? 'it asked for a photo that is not there' : undefined),
        });
        seenOf.set(a.id, { intro, chosen, shown, look, k, pictures, free, can, scores, wanted: see.flatMap((c) => at.get(c) ?? []).filter((s) => can.has(s.id)).slice(0, config.review.ask) });
      }, (d) => progress(d, albums.length));
    });
    const spotted = new Map<number, { shot: Shot; why: string }[]>(), together = only ? null : await log.stage('look at them together', async () => {
      const k = key(null), taken = new Set(at.keys()); let next = 9_260; const code = () => { while (taken.has(codeFor(next))) next--; return codeFor(next--); };
      const sheets: Picture[] = [], lines: string[] = [], first = new Map<number, Shot[]>();
      for (const a of albums) {
        const shots = a.album.shots.flatMap((id) => by.get(id) ?? []).slice(0, config.review.album), c = code(); first.set(a.id, shots);
        sheets.push(...keep([await sheet(shots, a, lookNamed(db, a.album.film)?.id, c, k)])); lines.push(`${c}: album ${a.id}, ${quoted(a.title)}, numbered in order. Number 1 is the cover.${a.album.cut.length ? ` They cut these from it, so they stay out: ${a.album.cut.filter((id) => by.has(id)).map(codeFor).join(', ')}.` : ''}`);
      }
      const inAny = new Set(albums.flatMap((a) => a.album.shots)), likes = { YES: 0, 'LIKELY YES': 1 } as Record<string, number>;
      const unused = all.filter((s) => !inAny.has(s.id) && s.tier in likes && !s.note?.clear_failure).sort((x, y) => likes[x.tier] - likes[y.tier] || (y.predicted ?? 50) - (x.predicted ?? 50)).slice(0, config.review.unused);
      const ids = new Set(albums.map((a) => a.id)), told = off.flatMap((x) => { const [what, id, s] = x.split(':'); return what !== 'cut' && what !== 'cover' && what !== 'frame' && by.has(Number(s)) ? [`${codeFor(Number(s))} for album ${id}`] : []; }).sort(), one = albums.length === 1;
      const got = await claude.ask<{ say: string; order: number[]; covers: { album: number; number: number; worth: number; why: string }[]; notes: { what: 'film' | 'photos' | 'mix'; albums: number[]; worth: number; why: string }[]; adds: { album: number; photo: string; worth: number; why: string }[] }>({
        name: 'last-look-together', model: config.claude.strong, effort: 'medium', system: SYSTEM, pictures: [...sheets, ...await fit(unused, 384)],
        schema: obj({ say: str, order: list(int(0, 1e9)), covers: list(obj({ album: int(0, 1e9), number: int(1, 100), worth: int(0, 10), why: str })), notes: list(obj({ what: oneOf('film', 'photos', 'mix'), albums: list(int(0, 1e9)), worth: int(0, 10), why: str })), adds: list(obj({ album: int(0, 1e9), photo: str, worth: int(0, 10), why: str })) }),
        text: `${brief(db, getRun(db, String(runId)))}

Every photo of the trip, in words:
${all.map(about).join('\n')}

The finalized albums, one sheet each, in their films and crops:
${lines.join('\n')}
${unused.length ? `The other ${n(unused.length, 'picture')} ${unused.length === 1 ? 'is a photo' : 'are photos'} they like that ${unused.length === 1 ? 'is' : 'are'} in none of these albums, without a film.` : ''}
Picture ${one ? 'this one' : 'them all'} on their Instagram profile: a grid of covers three wide, the newest at the top left. Someone scrolls past, and then opens one after another. How does the trip come across?
say: that, in at most 45 words.${one ? '' : " What makes the set strong, and the one thing you'd still think about, if there is one. Leave out the posting order, which shows beside it."}
order: the album numbers in the order to post them, first one first. Think of which opens the trip, and of covers side by side in the grid. List every finalized album once.
covers: a photo that would make a better cover than number 1, by album and by its number on the sheet. At most one an album, and only when it is clearly better in a small grid or next to the other covers.
notes: up to 4 about how albums sit together. what is film (the looks clash, or one feels out of place), photos (two albums read as the same post) or mix (the set leans too much one way). albums holds the ones it is about. Films that are alike are fine, and often good for a set, so only bring up a film when it costs the set something you can see. Only name a film from their pack that suits, and say it is worth trying, because you haven't seen it on these photos.
adds: photos they like that are in none of these albums, and that one of the albums is really missing. album is its number, photo the code. You have the whole set in view now, so look for gaps that don't show album by album. You will see each of them in that album's film before it is suggested. At most ${config.review.ideas}, each once. Don't suggest new albums: they have the ones they want.${told.length ? ` They turned these down already, so leave them out: ${told.join('; ')}.` : ''}
${WORTH}
why: 8 to 25 words, saying what you see. Empty lists are fine answers.`,
        check: (x) => ([...x.order, ...x.covers.map((c) => c.album), ...x.adds.map((c) => c.album), ...x.notes.flatMap((c) => c.albums)].some((id) => !ids.has(id)) ? 'it named an album that is not there' : x.covers.some((c) => !first.get(c.album)![c.number - 1]) || x.adds.some((c) => !at.has(c.photo)) ? 'it named a photo that is not there' : undefined),
      });
      for (const c of good(got.adds).slice(0, config.review.ideas)) {
        const a = albums.find((x) => x.id === c.album)!, shot = at.get(c.photo)!, list = spotted.get(a.id) ?? [];
        if (!list.some((x) => x.shot === shot) && !off.includes(`add:${a.id}:${shot.id}`) && seenOf.get(a.id)!.can.has(shot.id)) spotted.set(a.id, [...list, { shot, why: words(c.why) }]);
      }
      return { ...got, first };
    });
    await log.stage('look at each album', async (progress) => {
      await each(albums, config.claude.parallel, async (a) => {
        const { intro, chosen, shown, look, k, pictures, free, can, scores, wanted } = seenOf.get(a.id)!, fits = pool(db, a.id, by), extra = spotted.get(a.id) ?? [], auto = beside(chosen, [...fits.strong, ...fits.loose].flatMap((id) => (can.has(id) ? by.get(id)! : [])), place);
        const others = [...new Set([...extra.map((x) => x.shot), ...wanted, ...auto])], nos = off.filter((x) => x.split(':')[1] === String(a.id) && !x.startsWith('frame:')).flatMap((x) => { const [what, , s, o] = x.split(':'), one = by.get(Number(s)), two = o && by.get(Number(o)); return one ? [`${what} ${codeFor(one.id)}${two ? ` for ${codeFor(two.id)}` : ''}`] : []; });
        const mine = new Set(shown.map((s) => codeFor(s.id)));
        type Said = { say: string; ideas: { what: 'add' | 'swap' | 'cut'; photo: string; instead_of: string; next_to?: string[]; worth: number; why: string }[]; more?: string[] };
        /** more is what else it could ask for in the film. first is what it said before it had seen those. */
        const judge = async (more: Shot[], first?: Said) => { const theirs = new Set(others.map((s) => codeFor(s.id))), bare = others.filter((s) => !inIts(s, look)); return claude.ask<Said>({
          name: `last-look-${a.id}-${first ? 'again' : 'ideas'}`, model: config.claude.strong, effort: 'medium', system: SYSTEM, pictures: [...pictures, ...keep(await loose(others, a, look, k, config.claude.maxImageBytes - bytes(pictures)))],
          schema: obj({ say: str, ideas: list(obj({ what: oneOf('add', 'swap', 'cut'), photo: str, instead_of: str, next_to: strs, worth: int(0, 10), why: str })), ...(more.length && { more: strs }) }),
          text: `${intro}

The first ${n(shown.length, 'picture')} ${shown.length === 1 ? 'is' : 'are'} the album${a.album.film ? ', as it will look in that film' : ''}.${others.length ? ` The other ${others.length} were left out. They are uncropped.${bare.length < others.length ? ` They are in the album's film too, so what you see is what they would add. Judge each the way it looks here, beside the others. A photo can be strong by itself and fall flat in this film: its colours go muddy, its light turns harsh, or it no longer belongs with the rest. When the one you would pick doesn't hold up, look among these for another that does the same job and looks better in the film. When none does, leave the idea out.` : ''}${bare.length ? ` ${bare.length < others.length ? `These have no picture in the film: ${bare.map((s) => codeFor(s.id)).join(', ')}. Don't` : "They are shown without the film, so don't"} hold their colours against them.` : ''}
${others.map(about).join('\n')}` : ''}
${extra.length ? `\nWith all their albums side by side, you thought these could be missing from this one: ${extra.map((x) => `${codeFor(x.shot.id)} (${x.why})`).join('; ')}. See if you still think so here.\n` : ''}${first ? `\nBefore, you said: ${JSON.stringify({ say: first.say, ideas: first.ideas })}. You then asked to see ${first.more!.join(', ')} as well, and they are here now. Give your answer afresh, with everything in view.\n` : ''}
${nos.length ? `\nThey already said no to: ${nos.join('; ')}. Don't suggest those again.\n` : ''}
Swipe through the album in your head, then hold it against what was left out. Is anything missing that the idea is asking for? An album about one kind of thing across a trip is often better with one from every place that has it. Is a photo that was left out clearly stronger than one that is in, above all when they marked it yes and the other one maybe or no? Do two photos say the same? Does one not belong, or fall behind the rest?
Adding is fine: a post takes up to ${config.albums.max} photos and they aimed for about ${a.album.target}. But a photo has to earn it, and one more of what is there already doesn't.
say: how the album reads as it is, in at most 30 words. What works, or what you noticed, not both unless both matter. When it is good to go, say so.
ideas: up to ${config.review.ideas}, best first. An empty list is a fine answer, and the right one for an album that is good to go.
what: add brings in a left out photo. swap brings one in for a photo of the album, named in instead_of. cut takes one out. photo is the one to bring in, or to cut. instead_of is for a swap, and for an add too: there it is the photo of the album you would take out if they don't want the album to grow. Leave it empty for an add when every photo should stay, and for a cut.
next_to: only for a cut, the photos of the album that make it one too many: the ones that say the same or do it better, at most ${config.review.next}, closest first. They are shown next to it, so they can compare. Leave it empty for an add and a swap, and for a cut that isn't about other photos.
${WORTH}
why: in 8 to 22 words. For a photo to bring in, say what it gives the album that isn't there yet, with its place when that is the point. For a swap, say what it does better than the one it replaces. For a cut, say what the ones next to it do better.${more.length ? `
more: usually empty. Only when the album is missing something and none of the photos you saw does that job well in the film: up to ${config.review.more} codes from the list below, and you will see those in the film before you answer again.
${more.map((s) => `${about(s)}${scores.has(s.id) ? ` Fits the idea ${scores.get(s.id)} of 10.` : ''}`).join('\n')}` : ''}`,
          check: (x) => { const bad = x.ideas.find((i) => (i.what === 'cut' ? !mine.has(i.photo) : !theirs.has(i.photo)) || ((i.what === 'swap' || (i.what === 'add' && i.instead_of)) && !mine.has(i.instead_of)) || (i.what === 'cut' && i.next_to?.some((c) => !mine.has(c)))); return bad ? `it suggested to ${bad.what} a photo that isn't there to ${bad.what}` : x.more?.some((c) => !at.has(c)) ? 'it asked for a photo that is not there' : undefined; },
        }); };
        // Another version of a photo they picked: the frames taken with it, and other photos of the same thing.
        const sets = versions(db, all, a.id, shown, free, off), taken = new Set(at.keys()); let next_ = 9_200; const code = () => { while (taken.has(codeFor(next_))) next_--; return codeFor(next_--); };
        const rows = sets.map((x) => ({ of: x.shot, frames: x.frames.map((f) => ({ frame: f, code: code(), s: { ...x.shot, lead: f } })), others: x.others.map((id) => by.get(id)!) }));
        const ready = [filmed(a, look, others), filmed(a, look, sets.flatMap((x) => [x.shot, ...x.others.map((id) => by.get(id)!)]), sets.flatMap((x) => x.frames))]; if (ready.includes(false)) return;
        const better = rows.length ? await (async () => {
          const every = rows.flatMap((r) => [{ code: codeFor(r.of.id), s: r.of }, ...r.frames, ...r.others.map((s) => ({ code: codeFor(s.id), s }))]).filter((x, i, xs) => xs.findIndex((y) => y.code === x.code) === i), bare = every.filter((x) => !inIts(x.s, look));
          const { better } = await claude.ask<{ better: { photo: string; by: string; worth: number; why: string }[] }>({
            name: `last-look-${a.id}-versions`, model: config.claude.strong, effort: 'medium', system: SYSTEM, pictures: keep(await loose(every.map((x) => x.s), a, look, createHash('sha256').update(`${k} versions`).digest('hex').slice(0, 12), config.claude.maxImageBytes, every.map((x) => x.code))),
            schema: obj({ better: list(obj({ photo: str, by: str, worth: int(0, 10), why: str })) }),
            text: `The album: ${quoted(a.title)}. ${idea(a)}
They picked every photo in it by hand. Here are some of those, each with other versions they took: frames from the same moment, which are nearly the same picture, and other photos of the same thing.
${rows.map((r) => `${codeFor(r.of.id)}, which they picked. ${about(r.of)}${r.frames.length ? `\n  Frames from the same moment: ${r.frames.map((f) => f.code).join(', ')}.` : ''}${r.others.length ? `\n  Others of the same thing:\n${r.others.map((s) => `  ${about(s)}`).join('\n')}` : ''}`).join('\n')}

All of them are uncropped${a.album.shape ? `, and the album is cropped to ${SHAPES[a.album.shape].name}, which has to work too` : ''}.${bare.length === every.length ? ' They are shown without the film, so go by the picture and not by its colours.' : ` They are in the album's film.${bare.length ? ` Only these have no picture in it, so don't hold their colours against them: ${bare.map((x) => x.code).join(', ')}.` : ''}`}

Go through them photo by photo. Is one of the others clearly a better version of the one they picked? Look at what decides it: the composition and the edges, people in the way, faces, the moment, sharpness where it matters, and the light as it comes out here.
Between frames of the same moment a small thing can decide it, such as a cleaner corner or a better placed person, but it has to be one you can point at. Another photo of the same thing has to do the same job in this album.
Mostly the one they picked is the best one, or it is a matter of taste. Then leave it out. An empty list is a fine answer.
better: at most one for each photo they picked. photo is the one they picked, by the better one from its own list.
${WORTH}
why: in 8 to 22 words, what you see in the better one that the picked one lacks.`,
            check: (x) => (x.better.some((b) => !rows.some((r) => codeFor(r.of.id) === b.photo && [...r.frames.map((f) => f.code), ...r.others.map((s) => codeFor(s.id))].includes(b.by))) ? 'it named a photo that is not a version of the one it is for' : undefined),
          });
          return good(better).slice(0, config.review.better).map((b) => { const r = rows.find((x) => codeFor(x.of.id) === b.photo)!, f = r.frames.find((x) => x.code === b.by); return { worth: b.worth, idea: { ...(f ? { what: 'frame' as const, shot: r.of.id, frame: f.frame } : { what: 'swap' as const, shot: at.get(b.by)!.id, out: r.of.id }), why: words(b.why) } as Idea }; });
        })() : [];
        const rest = others.some((s) => inIts(s, look)) ? free.filter((s) => !others.includes(s)).sort((x, y) => (scores.get(y.id) ?? 0) - (scores.get(x.id) ?? 0) || (y.predicted ?? 50) - (x.predicted ?? 50)).slice(0, config.review.words) : [];
        let got = await judge(rest);
        const next = [...new Set(got.more?.flatMap((c) => at.get(c) ?? []) ?? [])].filter((s) => rest.includes(s)).slice(0, config.review.more);
        if (next.length) { if (!filmed(a, look, next)) return; others.push(...next); got = await judge([], { ...got, more: next.map((s) => codeFor(s.id)) }); }
        const ideas: Idea[] = [], used = new Set<number>(), worths = new Map<Idea, number>();
        for (const { idea, worth } of better) { if (used.has(idea.shot) || (idea.out && used.has(idea.out))) continue; used.add(idea.shot); if (idea.out) used.add(idea.out); ideas.push(idea); worths.set(idea, worth); }
        const most = ideas.length + config.review.ideas;
        for (const i of [...got.ideas].sort((x, y) => y.worth - x.worth)) {
          const shot = at.get(i.photo)!.id, out = i.what === 'swap' ? at.get(i.instead_of)!.id : undefined;
          if (i.worth < config.review.gate || used.has(shot) || (out && used.has(out)) || ideas.length >= most) continue;
          used.add(shot); if (out) used.add(out); ideas.push({ what: i.what, shot, ...(out && { out }), ...(i.what === 'add' && i.instead_of && { rather: at.get(i.instead_of)!.id }), ...(i.what === 'cut' && i.next_to && { beside: [...new Set(i.next_to)].map((c) => at.get(c)!.id).filter((s) => s !== shot).slice(0, config.review.next) }), why: words(i.why) }); worths.set(ideas.at(-1)!, i.worth);
        }
        results.push({ album: a.id, say: words(got.say), ideas: ideas.sort((x, y) => worths.get(y)! - worths.get(x)!), better: true });
        log.event('last-look', { album: a.title, left: free.length, wanted: wanted.length, seen: others.length, inFilm: others.filter((s) => inIts(s, look)).length, more: next.length, ideas: ideas.length, versions: rows.reduce((n, r) => n + r.frames.length + r.others.length, 0), better: better.length });
      }, (d) => progress(d, albums.length));
    });
    if (wants.length) { // Lightroom's turn. What was asked for before stays in, so nothing is asked for twice
      setTrying(db, runId, { ...(only && { only }), early: before?.early ?? true, go: false, wants: [...had, ...wants] });
      return void log.event('last-look-waits', { albums: wants.length, photos: wants.reduce((x, w) => x + w.shots.length + (w.frames?.length ?? 0), 0) }, 'The last look carries on once Lightroom has put the photos in your films.');
    }
    if (!together) return saveAlbum(db, runId, seen, results[0]);
    for (const c of good(together.covers)) { const r = results.find((x) => x.album === c.album)!, shot = together.first.get(c.album)![c.number - 1].id; if (c.number > 1 && !r.ideas.some((i) => i.what === 'cover' || (i.shot === shot && i.what === 'cut') || i.out === shot)) r.ideas.push({ what: 'cover', shot, why: words(c.why) }); }
    const order = [...new Set([...together.order, ...albums.map((a) => a.id)])];
    saveReview(db, runId, seen, {
      say: words(together.say), order, albums: order.flatMap((id) => results.find((r) => r.album === id) ?? []),
      notes: good(together.notes).slice(0, 4).map((x) => ({ what: x.what, albums: [...new Set(x.albums)], why: words(x.why) })),
    });
  } finally { for (const f of made) await rm(f, { force: true }); }
}
