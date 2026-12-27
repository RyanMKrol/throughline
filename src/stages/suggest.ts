import { statSync } from 'node:fs';
import { Claude, PlanLimit, int, list, obj, oneOf, str, strs, type Picture } from '../claude.ts';
import { config } from '../config.ts';
import { finishStage, otherMarks, runShots, type Db, type Shot } from '../db.ts';
import { filmPack } from '../films.ts';
import { gate, titleOf, unasked } from '../ideas.ts';
import { codedCopy, codeFor } from '../images.ts';
import { pool, type Log } from '../log.ts';
import { shuffled } from '../marking.ts';
import { readOutings, type OutingRow } from '../places.ts';
import { chunks, NO_NAMES } from './look.ts';

export type Lens = 'colour' | 'light' | 'shape' | 'subject' | 'place' | 'asked';
export interface Idea { title: string; constant: string; what_varies: string; codes: string[]; spares: string[]; lens: Lens }
export interface PhotoFix { code: string; exposure: number; warmth: number; tint: number; note: string }
interface Judged {
  final_order: string[]; cover: string; removed: { code: string; reason: string }[];
  cohesion: number; variety: number; photo_strength: number; interest: number; weakest_point: string;
  films: { film: string; variant: string; reason: string }[]; look_in_words: string; per_photo: PhotoFix[];
}
interface Blind { link: string; kind: string; obvious: number; misfits: string[] }
export interface Detail { named?: number;
  same: string; different: string; weakest: string; lookInWords: string; place: boolean;
  scores: { obvious: number; variety: number; cohesion: number; strength: number; interest: number };
  strangerSaid: string[]; pack: string; films: { film: string; variant: string; reason: string }[];
  fixes: { shot: number; exposure: number; warmth: number; tint: number; note: string }[]; failedWhy: string;
  asked?: string; // the direction you gave, when you asked for it
}

/** Small copies that fit in one request: drops quality first, then size, and never goes over the limit. */
export async function fit(shots: Shot[], px = 512): Promise<Picture[]> {
  for (const [size, q] of [[px, 78], [px, 60], [384, 60], [320, 50]]) {
    const pics = await Promise.all(shots.map(async (s) => ({ code: codeFor(s.id), file: await codedCopy(s.lead, codeFor(s.id), size, q) })));
    if (pics.reduce((n, p) => n + statSync(p.file).size, 0) <= config.claude.maxImageBytes) return pics;
  }
  throw new Error(`${shots.length} photos will not fit in one request`);
}

export async function suggest(db: Db, log: Log, claude: Claude, runId: number): Promise<void> {
  const all = runShots(db, runId);
  if (all.some((s) => !s.note)) throw new Error('Claude has not looked at these photos yet. Run "look" first.');
  const marked = all.filter((s) => s.mark);
  if (marked.length + otherMarks(db, runId, config.taste.minMarks).length < config.taste.minMarks) throw new Error(`Mark at least ${config.taste.minMarks} photos first, so Claude can learn what you like. You have marked ${marked.length}.`);

  await log.stage('learn your taste', (progress) => predict(db, log, claude, runId, progress));
  const shots = runShots(db, runId);
  const ideas = await log.stage('suggest albums', (progress) => propose(log, claude, shots, readOutings(db, runId), readVerdicts(db, runId), progress));
  if (!ideas.length) throw new Error('Claude found no album ideas in the photos you like. Try marking more photos.');

  await checkAndSave(db, log, claude, runId, shots, ideas);
  finishStage(db, runId, 'suggest', { earn: gate(db, runId).hidden || undefined });
}

/** Looks for themes in each direction you gave. They are checked like any others, and join the ones you have. */
export async function steer(db: Db, log: Log, claude: Claude, runId: number): Promise<void> {
  for (let d = unasked(db, runId)[0]; d; d = unasked(db, runId)[0]) {
    const shots = runShots(db, runId).filter((s) => s.note), { id, text } = d;
    const ideas = await log.stage('look in the direction you gave', (progress) => propose(log, claude, shots, [], readVerdicts(db, runId), progress, { text, have: themesNow(db, runId) }));
    const found = ideas.length ? await checkAndSave(db, log, claude, runId, shots, ideas, text) : 0;
    db.prepare('UPDATE direction SET found = ? WHERE id = ?').run(found, id);
    log.event('steered', { ideas: ideas.length, kept: found });
  }
}

/** The themes they can already see, so a direction brings something new. */
const themesNow = (db: Db, runId: number) => (db.prepare("SELECT id, title FROM proposal WHERE run_id = ? AND axis <> 'own' ORDER BY id").all(runId) as { id: number; title: string }[])
  .map((p) => `- ${JSON.stringify(p.title)}: ${(db.prepare("SELECT shot_id FROM proposal_shot WHERE proposal_id = ? AND role = 'member' ORDER BY position").all(p.id) as { shot_id: number }[]).map((r) => codeFor(r.shot_id)).join(', ')}`);

/** Has every idea checked, and saves them. New suggestions replace the old ones; ones you asked for are added. Returns how many were saved. */
async function checkAndSave(db: Db, log: Log, claude: Claude, runId: number, shots: Shot[], ideas: Idea[], asked?: string): Promise<number> {
  const byCode = new Map(shots.map((s) => [codeFor(s.id), s]));
  const failed: Error[] = [];
  const checked = (await log.stage('check each album', async (progress) => {
    const out = await pool(ideas, config.claude.parallel, async (idea, n) => {
      try {
        const j = await judge(claude, idea, byCode, n);
        // Instagram shows the first photo as the cover, so the cover leads.
        const order = [...j.final_order].sort((a, b) => +(b === j.cover) - +(a === j.cover)).map((c) => byCode.get(c)!);
        const blind = order.length >= config.albums.min ? await Promise.all(Array.from({ length: config.albums.blindRuns }, (_, r) => blindTest(claude, idea.lens === 'place', order, n, r))) : [];
        return { idea, j, order, blind, obvious: blind.length ? blind.reduce((s, b) => s + b.obvious, 0) / blind.length : 0 };
      } catch (e) {
        // One album that can't be checked shouldn't cost you the others. Several failing means something is wrong.
        if (e instanceof PlanLimit || failed.push(e as Error) > Math.max(1, ideas.length * 0.2)) throw e instanceof PlanLimit ? e : failed[0];
        log.event('left-out', { album: idea.title, why: `could not be checked: ${(e as Error).message}. ${asked ? '' : ' Run suggest again to retry it.'}` });
        return null;
      }
    }, (d) => progress(d, ideas.length));
    return out;
  })).filter((c) => c !== null);

  return log.stage('save the suggestions', async () => {
    const ranked = checked.map((c) => {
      const why = c.order.length < config.albums.min ? `Only ${c.order.length} photos were left after checking.` : c.obvious < config.albums.gate ? `The link isn't obvious without a title (${c.obvious.toFixed(1)} out of 10).` : c.j.variety < config.albums.gate ? `The photos are too alike (variety ${c.j.variety} out of 10).` : '';
      return { ...c, why, rank: c.obvious + c.j.variety + c.j.photo_strength + c.j.interest };
    }).sort((a, b) => +!!a.why - +!!b.why || b.rank - a.rank);
    // Suggestions you picked or gave a verdict on stay, and so does all you wrote or asked for. The rest make way for the new ones.
    const stays = (db.prepare("SELECT id, title, (SELECT verdict FROM verdict WHERE proposal_id = proposal.id) AS verdict, id IN (SELECT proposal_id FROM album) AS picked FROM proposal WHERE run_id = ? AND (? OR axis IN ('own', 'asked') OR id IN (SELECT proposal_id FROM album) OR id IN (SELECT proposal_id FROM verdict WHERE verdict <> '' OR note <> ''))").all(runId, +!!asked) as { id: number; title: string; verdict: string | null; picked: number }[])
      .map((p) => ({ ...p, shots: (db.prepare("SELECT shot_id FROM proposal_shot WHERE proposal_id = ? AND role = 'member'").all(p.id) as { shot_id: number }[]).map((r) => r.shot_id) }));
    const kept: typeof ranked = [];
    for (const c of ranked) {
      const ids = new Set(c.order.map((s) => s.id));
      // An album that was nearly right, or that you left a note on, may come back improved, next to the first try. Anything else you already have, or said no to, isn't offered twice.
      const inTheWay = stays.filter((k) => k.picked || k.verdict === 'post' || k.verdict === 'no' || (k.shots.length === ids.size && k.shots.every((s) => ids.has(s))));
      const twin = [...inTheWay, ...kept.map((k) => ({ title: k.idea.title, shots: k.order.map((s) => s.id) }))].find((k) => k.shots.filter((s) => ids.has(s)).length / Math.max(1, Math.min(ids.size, k.shots.length)) >= config.albums.mergeOverlap);
      if (twin) { log.event('dropped', { album: c.idea.title, why: `nearly the same photos as "${twin.title}"` }); continue; }
      if (!c.order.length) { log.event('dropped', { album: c.idea.title, why: c.why }); continue; }
      kept.push(c);
      if (c.why) log.event('did-not-pass', { album: c.idea.title, why: c.why });
      for (const r of c.j.removed) if (c.idea.codes.includes(r.code)) log.event('photo-removed', { album: c.idea.title, photo: byCode.get(r.code)?.name ?? r.code, why: nameCodes(r.reason, byCode) });
    }
    db.transaction(() => {
      const old = (db.prepare('SELECT id FROM proposal WHERE run_id = ?').all(runId) as { id: number }[]).map((r) => r.id).filter((id) => !stays.some((k) => k.id === id));
      for (const id of old) for (const t of ['proposal_shot WHERE proposal_id', 'fit WHERE proposal_id', 'gathered WHERE proposal_id', 'verdict WHERE proposal_id', 'film_photo WHERE proposal_id', 'film_kept WHERE proposal_id', 'film_aside WHERE proposal_id', 'proposal WHERE id']) db.prepare(`DELETE FROM ${t} = ?`).run(id);
      for (const c of kept) {
        const fixes = c.j.per_photo.flatMap(({ code, ...f }) => { const s = byCode.get(code); return s && c.order.includes(s) ? [{ shot: s.id, ...f }] : []; });
        const detail: Detail = {
          same: c.idea.constant, different: c.idea.what_varies, weakest: c.j.weakest_point, lookInWords: c.j.look_in_words, place: c.idea.lens === 'place',
          strangerSaid: c.blind.map((b) => b.link),
          scores: { obvious: Math.round(c.obvious * 10) / 10, variety: c.j.variety, cohesion: c.j.cohesion, strength: c.j.photo_strength, interest: c.j.interest },
          pack: filmPack().pack, films: c.j.films.map((f) => ({ ...f, reason: nameCodes(f.reason, byCode) })), fixes, failedWhy: c.why, asked,
        };
        for (const k of ['same', 'different', 'weakest', 'lookInWords'] as const) detail[k] = nameCodes(detail[k], byCode);
        for (const f of [...detail.fixes]) f.note = nameCodes(f.note, byCode);
        const id = Number(db.prepare('INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?,?,?,?,?,?)').run(runId, c.idea.title, c.idea.lens, +!c.why, c.rank, JSON.stringify(detail)).lastInsertRowid);
        // Only photos taken out of the album are left out for good. A spare Claude chose not to use is still a spare.
        const removed = new Set(c.j.removed.map((r) => r.code).filter((x) => c.idea.codes.includes(x))), add = db.prepare('INSERT INTO proposal_shot (proposal_id, shot_id, role, position) VALUES (?,?,?,?)');
        c.order.forEach((s, i) => add.run(id, s.id, 'member', i));
        [...new Set([...c.idea.codes, ...c.idea.spares])].map((x) => byCode.get(x)).filter((s): s is Shot => !!s && !c.order.includes(s) && !removed.has(codeFor(s.id))).forEach((s, i) => add.run(id, s.id, 'spare', i));
      }
    })();
    log.event('suggested', { passed: kept.filter((c) => !c.why).length, didNotPass: kept.filter((c) => c.why).length, couldNotCheck: failed.length || undefined });
    return kept.length;
  });
}

const turned = (s: Shot) => (s.width > s.height ? 'wide' : 'upright');
/** Claude writes about photos by code. You know them by file name. */
export const nameCodes = (text: string, byCode: Map<string, { name: string }>) => text.replace(/\b[A-Z]{3}\b/g, (m) => byCode.get(m)?.name ?? m);

async function predict(db: Db, log: Log, claude: Claude, runId: number, progress: (d: number, t: number) => void): Promise<void> {
  // Choosing a photo for an album says yes to it more clearly than any mark.
  const chosen = new Set((db.prepare('SELECT shot_id FROM album_shot').all() as { shot_id: number }[]).map((r) => r.shot_id));
  const all = runShots(db, runId).map((s): Shot => (chosen.has(s.id) ? { ...s, mark: 'yes' } : s)), mine = all.filter((s) => s.mark);
  const examples = [...mine.slice(0, 180), ...otherMarks(db, runId, Math.max(0, config.taste.markTarget - mine.length))];
  const jobs = chunks(shuffled(all.filter((s) => !s.mark), 9), 28);
  const share = (m: string) => Math.round((100 * examples.filter((s) => s.mark === m).length) / examples.length);
  await pool(jobs, config.claude.parallel, async (job, n) => {
    const answer = await claude.ask<{ photos: { code: string; p_yes: number; reason: string }[] }>({
      name: `taste-${n + 1}`, model: config.claude.strong, effort: 'medium',
      system: `You predict which holiday photos one particular photographer would be happy to post. You learn their taste from photos they already marked, not from general photo-contest rules. ${NO_NAMES}`,
      text: `The first ${examples.length} photos were marked by the photographer in answer to "would you be happy to post this one?":\n${examples.map((s) => `${codeFor(s.id)}: ${s.mark!.toUpperCase()}`).join('\n')}\n\nThe last ${job.length} photos are unmarked: ${job.map((s) => codeFor(s.id)).join(', ')}.\nwhat_they_like: two sentences on what separates their yes from their maybe and no. Then for each unmarked photo give p_yes, the chance they mark it YES (not maybe). Overall ${share('yes')}% were yes, ${share('maybe')}% maybe and ${share('no')}% no. Rank carefully: use the full range, compare photos of the same subject with each other, and give a reason of under 10 words.`,
      pictures: await fit([...examples, ...job]),
      schema: obj({ what_they_like: str, photos: list(obj({ code: str, p_yes: int(0, 100), reason: str })) }),
      check: (a) => { const got = new Set(a.photos.map((p) => p.code)), gone = job.filter((s) => !got.has(codeFor(s.id))); return gone.length ? `no prediction for ${gone.length} photos` : undefined; },
    });
    const by = new Map(answer.photos.map((p) => [p.code, p]));
    for (const s of job) { const p = by.get(codeFor(s.id))!; db.prepare('INSERT INTO taste (shot_id, predicted, reason) VALUES (?,?,?) ON CONFLICT(shot_id) DO UPDATE SET predicted = excluded.predicted, reason = excluded.reason').run(s.id, p.p_yes, p.reason); }
  }, (d) => progress(d, jobs.length));
  const n = (t: string) => runShots(db, runId).filter((s) => s.tier === t).length;
  log.event('taste', { yes: n('YES'), likelyYes: n('LIKELY YES'), maybe: n('MAYBE'), possible: n('POSSIBLE') });
}

const RULES = `An album must pass BOTH tests:
1. VISIBLE AT A GLANCE. With no title, a stranger feels the link within two swipes, because it is in the whole look of the picture: a dominant colour, a bold pattern or shape, a kind of light, one unmistakable kind of subject. Not a detail, not a story, not a camera position that needs explaining.
2. EVERY SWIPE IS NEW. Different subject, scale and place each time. Four photos of the same thing is the same picture four times. At most one photo per scene (the scene is given for each photo), two only if they look clearly different.
And every photo must be strong alone. Build from YES (the photographer said so) and LIKELY YES (predicted). At most one MAYBE or POSSIBLE per album, and only a good one. Better five great photos than eight with fillers. A very narrow set, such as one kind of small statue, is too thin for an album.
5 to 8 photos in posting order, plus 3 to 5 spares that would fit. Drop any idea the photos cannot carry. "constant" is what the eye sees held. "what_varies" is what changes.`;
const PLACE_RULES = `This album is about ONE PLACE: a single outing or day on foot.
Every photo must be strong alone. Every swipe must show something new: a different subject and scale, at most one photo per scene. And the set must hold together with no title: it should feel like the same place on the same day, through shared light, weather and palette, and like a journey (arrive, move through, look closer, look up, leave). Mix scales: one wide or landmark shot, a path or passage, details, something alive, a quiet end.
Build from YES (the photographer said so) and LIKELY YES (predicted), with at most two MAYBE or POSSIBLE. 5 to 8 photos in posting order, plus 3 to 5 spares. "constant" is what the eye sees held: light, palette, the texture of the place. "what_varies" is what changes. Propose one album, or none if the photos cannot carry it.`;
/** An album is posted in one shape, so its examples have to work in one. The photographer still decides which. */
const ONE_SHAPE = `ONE SHAPE. Instagram shows every photo of an album in the same shape, and each photo here is marked upright or wide. So choose photos that all work as one: either every photo is wide, for a landscape album, or it is a portrait album (3:4) of upright photos. A portrait album can also hold a wide photo, but only if it survives losing half its width: the subject fits in an upright crop, and no important part sits at either end. Don't put an upright photo in a landscape album. The spares follow the same rule. This never excuses a weaker photo or a weaker link.`;
interface Asked { text: string; have: string[] }
/** Your words come first here, but the photos still have to be good. */
const askedFor = ({ text, have }: Asked) => `The photographer asked for this, in their own words: ${JSON.stringify(text)}
Propose 1 to 3 albums that follow it. Understand what they are after rather than matching the words, and show them different ways to read it. Where it goes against a rule above, their wish comes first, but every photo must still be strong. Use only what is really in the photos. If they can't carry it, propose none.${have.length ? `\nThey already have these themes, so bring something new: no more than half the photos of any one of them.\n${have.join('\n')}` : ''}`;
const ANGLES: Record<Exclude<Lens, 'place' | 'asked'>, string> = {
  colour: 'Your angle: colour and tone. One dominant colour that fills or commands every frame, or a bold pairing of two, carried by very different things. Propose 4 to 6 albums.',
  light: 'Your angle: light and weather. Night and artificial light, low sun, mist, rain, reflections, deep shade: whatever this set has enough strong frames of. Do not mix day into a night set. Propose 2 to 5 albums.',
  shape: 'Your angle: bold graphic form that dominates each frame: symmetry, towers, stacked roofs, circles, tunnels, silhouettes, one object repeated until it fills the frame. Propose 4 to 6 albums.',
  subject: 'Your angle: one unmistakable kind of subject whose members look completely different from each other (faces and characters, buildings, water, trees, creatures, streets), chosen so no two frames feel alike. Propose 4 to 6 albums.',
};

/** Places worth an album: enough different scenes with a photo you like. Outings at one place, or on one day in one city, count together. */
export function placeGroups(outings: OutingRow[], shots: Map<number, Shot>): { name: string; ids: number[] }[] {
  const good = (ids: number[]) => new Set(ids.map((i) => shots.get(i)).filter((s) => s && (s.tier === 'YES' || s.tier === 'LIKELY YES')).map((s) => s!.scene)).size;
  const enough = (ids: number[]) => good(ids) >= config.albums.min;
  const places = new Map<number, { name: string; ids: number[]; day: string; city: string }>();
  for (const o of outings) {
    const first = shots.get(o.shots[0]) ?? [...o.shots].map((i) => shots.get(i)).find(Boolean), key = o.sameAs ?? o.start, had = places.get(key);
    if (had) { had.ids.push(...o.shots); continue; }
    places.set(key, { name: o.name || 'an unnamed place', ids: [...o.shots], day: first?.taken ? new Date(first.taken * 1000).toISOString().slice(0, 10) : '', city: o.name.split(',').at(-1)!.trim().toLowerCase() });
  }
  const out = [...places.values()].filter((p) => enough(p.ids)), rest = [...places.values()].filter((p) => !enough(p.ids) && p.day && p.city), days = new Map<string, typeof rest>();
  for (const p of rest) { const k = `${p.day} ${p.city}`; days.set(k, [...(days.get(k) ?? []), p]); }
  for (const ps of days.values()) { const ids = ps.flatMap((p) => p.ids); if (ps.length > 1 && enough(ids)) out.push({ ...ps[0], name: ps.map((p) => p.name).join(' and '), ids }); }
  return out.map(({ name, ids }) => ({ name, ids }));
}

export interface Verdict { title: string; idea: string; verdict: string; note: string; shots: number[]; here: boolean; chose?: string[]; passedOver?: string[] }
/** What you said about earlier albums, this trip's first. With the photos you chose, it tells Claude what you want from an album. */
export function readVerdicts(db: Db, runId: number, limit = 40): Verdict[] {
  // Until you have seen Claude's themes, it isn't told about yours, so neither leads the other.
  const apart = gate(db, runId).hidden;
  const rows = (db.prepare("SELECT p.id, p.run_id, p.axis, p.title, p.detail, v.verdict, v.note FROM proposal p LEFT JOIN verdict v ON v.proposal_id = p.id WHERE v.verdict <> '' OR trim(v.note) <> '' OR p.id IN (SELECT a.proposal_id FROM album a JOIN album_shot x ON x.album_id = a.id WHERE a.narrowed = 1) ORDER BY p.run_id = ? DESC, p.id DESC LIMIT ?").all(runId, limit) as { id: number; run_id: number; axis: string; title: string; detail: string; verdict: string | null; note: string | null }[]).filter((r) => !(apart && r.axis === 'own' && r.run_id === runId));
  const subject = (id: number) => { const x = db.prepare('SELECT note FROM shot WHERE id = ?').get(id) as { note: string | null } | undefined; return x?.note ? [(JSON.parse(x.note) as { subject: string }).subject] : []; };
  // Your own theme goes by your words, so giving it another title changes no question, and earlier answers are used again.
  return rows.map((r) => ({ ...choices(r.id), title: r.axis === 'own' ? titleOf((JSON.parse(r.detail) as Detail).same) : r.title, idea: (JSON.parse(r.detail) as Detail).same, verdict: r.verdict ?? '', note: (r.note ?? '').trim(), here: r.run_id === runId,
    shots: (db.prepare("SELECT shot_id FROM proposal_shot WHERE proposal_id = ? AND role = 'member' ORDER BY position").all(r.id) as { shot_id: number }[]).map((x) => x.shot_id) }));

  /** What you built from the theme, and the strong fits you left out. Only once you have narrowed it down, with enough of an album to learn from: candidates say little. */
  function choices(proposal: number): Pick<Verdict, 'chose' | 'passedOver'> {
    const mine = (db.prepare('SELECT x.shot_id FROM album_shot x JOIN album a ON a.id = x.album_id WHERE a.proposal_id = ? AND a.narrowed = 1 ORDER BY x.position').all(proposal) as { shot_id: number }[]).map((x) => x.shot_id);
    if (mine.length < 3) return {};
    const left = (db.prepare('SELECT shot_id FROM fit WHERE proposal_id = ? AND score >= ? AND shot_id NOT IN (SELECT shot_id FROM album_shot) ORDER BY score DESC, shot_id LIMIT 12').all(proposal, config.albums.fitStrong) as { shot_id: number }[]).map((x) => x.shot_id);
    return { chose: mine.flatMap(subject), passedOver: left.flatMap(subject) };
  }
}

/** The verdicts as Claude reads them. Empty when there are none, so earlier answers can still be reused. */
export function verdictText(verdicts: Verdict[], shots: Shot[]): string {
  if (!verdicts.length) return '';
  // You write file names, because that is what the page shows. Claude knows the photos by code.
  const byName = (t: string) => shots.reduce((x, s) => x.replaceAll(s.name, codeFor(s.id)), t);
  const here = new Set(shots.map((s) => s.id)), said: Record<string, string> = { post: 'WOULD POST', nearly: 'NEARLY', no: 'NO' };
  const lines = verdicts.map((v) => { const codes = v.shots.filter((s) => here.has(s)).map(codeFor); return `- ${said[v.verdict] ?? (v.chose ? 'BUILT' : 'NOTE')}: ${JSON.stringify(v.title)}${v.here ? '' : ' (another trip)'}. ${v.idea}${codes.length ? ` Photos: ${codes.join(', ')}.` : ''}${v.note ? ` They wrote: ${JSON.stringify(byName(v.note))}` : ''}${v.chose?.length ? ` They built it from: ${v.chose.join('; ')}.` : ''}${v.passedOver?.length ? ` They passed over: ${v.passedOver.join('; ')}.` : ''}`; });
  return `\n\nThe photographer's verdicts on albums you suggested before:\n${lines.join('\n')}\nLearn what they want from these. WOULD POST and BUILT: aim for this kind of album, with other photos. NEARLY and NOTE: if you can fix what they wrote, or its clearest weakness, propose the better version. NO: don't propose that idea or that set again. Their notes are wishes about albums, and the rules above still hold.`;
}

async function propose(log: Log, claude: Claude, shots: Shot[], outings: OutingRow[], verdicts: Verdict[], progress: (d: number, t: number) => void, asked?: Asked): Promise<Idea[]> {
  const order = { YES: 0, 'LIKELY YES': 1, MAYBE: 2, POSSIBLE: 3 } as Record<string, number>;
  const liked = shots.filter((s) => s.tier in order), like = (xs: Shot[]) => {
    if (xs.length <= config.albums.poolMax) return xs;
    const keep = new Set([...xs].sort((a, b) => order[a.tier] - order[b.tier] || (b.predicted ?? 60) - (a.predicted ?? 60)).slice(0, config.albums.poolMax));
    return xs.filter((s) => keep.has(s));
  };
  const row = (s: Shot) => `${codeFor(s.id)}: ${s.tier} | scene: ${s.scene} | ${s.note!.subject} | ${turned(s)}`;
  const byId = new Map(shots.map((s) => [s.id, s])), main = like(liked);
  const jobs: { lens: Lens; name: string; text: string; shots: Shot[] }[] = asked ? [{ lens: 'asked', name: 'asked', text: `${RULES}\n${ONE_SHAPE}\n\n${askedFor(asked)}`, shots: main }] : (Object.keys(ANGLES) as Exclude<Lens, 'place' | 'asked'>[]).map((lens) => ({ lens, name: lens, text: `${RULES}\n${ONE_SHAPE}\n\n${ANGLES[lens]}`, shots: main }));
  for (const [i, p] of placeGroups(outings, byId).entries()) { const s = like(p.ids.map((x) => byId.get(x)).filter((x): x is Shot => !!x && x.tier in order)); jobs.push({ lens: 'place', name: `place-${i + 1}`, text: `${PLACE_RULES}\n${ONE_SHAPE}\n\nThe place: ${p.name}.`, shots: s }); }
  const found = await pool(jobs, config.claude.parallel, async (job) => {
    const known = new Set(job.shots.map((s) => codeFor(s.id)));
    const a = await claude.ask<{ albums: Omit<Idea, 'lens'>[] }>({
      name: `ideas-${job.name}`, model: config.claude.strong, effort: 'high',
      system: `You are a photo editor with a strong eye, building Instagram carousels for one photographer. ${NO_NAMES}`,
      text: `${job.text}${verdictText(verdicts, job.shots)}\n\nPhotos:\n${job.shots.map(row).join('\n')}`, pictures: await fit(job.shots),
      schema: obj({ albums: list(obj({ title: str, constant: str, what_varies: str, codes: strs, spares: strs })) }),
    });
    return a.albums.map((x): Idea => {
      const unknown = [...x.codes, ...x.spares].filter((c) => !known.has(c));
      if (unknown.length) log.event('note', { album: x.title, why: `made-up codes ignored: ${unknown.join(', ')}` });
      const codes = [...new Set(x.codes)].filter((c) => known.has(c));
      return { ...x, codes, spares: [...new Set(x.spares)].filter((c) => known.has(c) && !codes.includes(c)), lens: job.lens };
    }).filter((x) => { const okay = x.codes.length + x.spares.length >= config.albums.min; if (!okay) log.event('dropped', { album: x.title, why: 'fewer than 5 real photos' }); return okay; });
  }, (d) => progress(d, jobs.length));
  return found.flat();
}

async function judge(claude: Claude, idea: Idea, byCode: Map<string, Shot>, n: number): Promise<Judged> {
  const films = filmPack(), known = [...idea.codes, ...idea.spares], line = (c: string) => { const s = byCode.get(c)!; return `${c}: scene ${s.scene}, ${s.tier}, measured light ${s.facts.light}, warmth ${s.facts.warmth}, ${turned(s)}`; };
  const a = await claude.ask<Judged>({
    name: `check-${n + 1}`, model: config.claude.strong, effort: 'medium',
    system: `You are a demanding photo editor who knows film. You decide whether a carousel is worth posting. Same-looking frames bore you as much as mismatched ones. ${NO_NAMES}`,
    text: `Album: "${idea.title}". Idea: ${idea.constant} What varies: ${idea.what_varies} ${idea.lens === 'place' ? 'This is one place on one outing: it must feel like one walk, and every swipe must be new.' : 'It must be visible at a glance without the title, and every swipe must be new.'}
In the album, in order:\n${idea.codes.map(line).join('\n')}\nSpares you may swap in:\n${idea.spares.map(line).join('\n') || 'none'}
YES means the photographer said they like it; LIKELY YES is predicted. Light runs from 0 (black) to 1 (white); warmth is below 0 for cool and above for warm. The album is posted in one shape: landscape if every photo is wide, otherwise portrait (3:4), where a wide photo is cropped to half its width. Take out a wide photo that can't bear that when the others are upright.

First fix the album: remove photos that jar, are weak, or repeat another frame, and add spares only where they make it better. Keep at least ${config.albums.min} if they deserve it. Then score the fixed album, using the whole range:
cohesion: one idea and one feel. variety: does each swipe show something new (the same scene again scores low). photo_strength: how good the individual photos are. interest: would a stranger swipe to the end and remember it.
Give final_order, cover, what you removed and why, and the weakest_point.

Then the edit. The photographer edits in Lightroom and puts ONE film preset on the whole album, so it looks like one roll. They own ${films.pack}. The presets are colour profiles: they leave the exposure and white balance sliders free.
films: the 2 or 3 films that suit this set best, best first, each with a reason of under 25 words about these photos. Use exact names. variant: one of the film's listed variants if it suits better than the plain one, otherwise empty. Make them real alternatives with different moods. Suggest black and white only when colour isn't the point.
${films.films.map((f) => `- ${f.name} (${f.kind}): ${f.feel}.${f.variants ? ` Variants: ${f.variants}.` : ''}`).join('\n')}
look_in_words: the finished look in one sentence.
per_photo: one entry for every photo in final_order, so the set matches before the film goes on. exposure in stops (-2 to 2), warmth as a white balance shift in kelvin (-1500 to 1500, plus is warmer), tint (-30 green to 30 magenta), 0 where nothing is needed. Judge from what you see, aiming all of them at the same middle. note: one short fix that needs a mask, crop or highlight or shadow slider, or empty.`,
    pictures: await fit(known.map((c) => byCode.get(c)!), 800),
    schema: obj({
      removed: list(obj({ code: str, reason: str })), final_order: strs, cover: str, cohesion: int(1, 10), variety: int(1, 10), photo_strength: int(1, 10), interest: int(1, 10), weakest_point: str,
      films: list(obj({ film: oneOf(...films.films.map((f) => f.name)), variant: str, reason: str })), look_in_words: str,
      per_photo: list(obj({ code: str, exposure: { type: 'number', minimum: -2, maximum: 2 }, warmth: int(-1500, 1500), tint: int(-30, 30), note: str })),
    }),
    check: (x) => { const bad = x.final_order.filter((c) => !known.includes(c)); return bad.length ? `unknown photos in the order: ${bad.join(', ')}` : undefined; },
  });
  return { ...a, final_order: [...new Set(a.final_order)].slice(0, config.albums.max), films: a.films.slice(0, 3) };
}

/** A fresh Claude sees the photos shuffled, with no title. If it can't feel the link, a stranger won't either. */
function blindTest(claude: Claude, place: boolean, order: Shot[], n: number, round: number): Promise<Blind> {
  const key = `${order.map((s) => s.id).join()}-${round}`, mixed = shuffled(order, key);
  return fit(mixed).then((pictures) => claude.ask<Blind>({
    name: `no-title-${n + 1}-${round + 1}`, model: config.claude.strong, effort: 'low',
    system: `You scroll Instagram quickly. You see a carousel with no caption. ${NO_NAMES}`,
    text: place
      ? 'These may be from one walk in one place, or from several places and days; you are not told which. link: what they have in common, in under 12 words, as a stranger would say it. kind: what sort of link it is. obvious: how strongly a stranger would feel, within two swipes, that this is one place on one outing (10 = certainly one place and day, 1 = clearly thrown together from different trips). misfits: codes of photos that feel like another place or day.'
      : 'What do these photos have in common? link: the one thing, in under 12 words, as a stranger would say it. "All in one country" or "travel photos" is true of every album from this account, so it does not count. kind: what sort of link it is. obvious: how instantly a stranger would feel the link within two swipes, with no caption (10 = at a glance, 1 = never). misfits: codes of photos that do not fit.',
    pictures, schema: obj({ link: str, kind: oneOf('colour', 'pattern or repetition', 'shape', 'light or weather', 'one kind of subject', 'one place', 'a detail you have to look for', 'an idea that needs a caption', 'nothing clear'), obvious: int(1, 10), misfits: strs }),
  }));
}
