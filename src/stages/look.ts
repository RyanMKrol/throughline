import { bool, Claude, int, list, obj, str, type Picture } from '../claude.ts';
import { config } from '../config.ts';
import { finishStage, runShots, type Db, type Note, type Shot } from '../db.ts';
import { codedCopy, codeFor, lettered } from '../images.ts';
import { pool, type Log } from '../log.ts';
import { readOutings } from '../places.ts';

export const NO_NAMES = 'Each photo has a three-letter code in the black strip below it, which is not part of the photo. Never identify a person.';
export const chunks = <T>(xs: T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const picture = async (s: Shot, px: number, q: number): Promise<Picture> => ({ code: codeFor(s.id), file: await codedCopy(s.lead, codeFor(s.id), px, q) });

/** Claude gets to know the photos: picks the best of each near-identical set, writes a note on every shot, names scenes and places. */
export async function look(db: Db, log: Log, claude: Claude, runId: number): Promise<void> {
  const { strong, parallel } = config.claude;

  await log.stage('choose the best of near-identical photos', async (progress) => {
    const sets = (db.prepare("SELECT s.id FROM shot s JOIN run_shot r ON r.shot_id = s.id WHERE r.run_id = ? AND s.lead_by = 'measured' AND (SELECT COUNT(*) FROM shot_photo x WHERE x.shot_id = s.id) > 1").all(runId) as { id: number }[])
      .map(({ id }) => ({ id, code: codeFor(id), photos: (db.prepare('SELECT p.id FROM shot_photo x JOIN photo p ON p.id = x.photo_id WHERE x.shot_id = ? ORDER BY p.taken, p.name').all(id) as { id: string }[]).map((p) => p.id) }));
    const jobs = chunks(sets, 8);
    await pool(jobs, parallel, async (job, n) => {
      const answer = await claude.ask<{ picks: { code: string; best: string; reason: string }[] }>({
        name: `keeper-${n + 1}`, model: strong, effort: 'low',
        system: `You pick the keeper from near-identical frames. ${NO_NAMES}`,
        text: 'Each image is one set of near-identical frames, lettered A, B, C and so on, with the set\'s code in the black strip below. For each set give the letter of the frame to keep for a photo album: composition first, then a clean foreground and people well placed, then usable light (these can be edited, so a dark frame with a detailed sky can beat a blown one), then focus. Reason in under 15 words.',
        pictures: await Promise.all(job.map(async (s) => ({ code: s.code, file: await lettered(s.photos, s.code) }))),
        schema: obj({ picks: list(obj({ code: str, best: str, reason: str })) }),
      });
      for (const s of job) {
        const pick = answer.picks.find((p) => p.code === s.code), photo = s.photos[(pick?.best.trim().toUpperCase().charCodeAt(0) ?? 0) - 65];
        if (!photo) { log.event('note', { set: s.code, why: 'no usable pick, keeping the sharpest' }); continue; }
        db.prepare("UPDATE shot SET lead_id = ?, lead_by = 'claude' WHERE id = ? AND lead_by = 'measured'").run(photo, s.id);
      }
    }, (d) => progress(d, jobs.length));
  });

  await log.stage('describe every photo', async (progress) => {
    const jobs = chunks(runShots(db, runId).filter((s) => !s.note), 18);
    await pool(jobs, parallel, async (job, n) => {
      const want = new Set(job.map((s) => codeFor(s.id)));
      const answer = await claude.ask<{ photos: (Note & { code: string })[] }>({
        name: `notes-${n + 1}`, model: strong, effort: 'low',
        system: `You are a photo editor cataloguing a trip, frame by frame, with an honest eye. ${NO_NAMES}`,
        text: `Catalogue every photo.
place_guess: where this is, as precisely as signs and landmarks allow ("Sagrada Familia, Eixample, Barcelona"), or the kind of place if you can't tell.
scene_label: short label for the real-world subject, so other photos of the same subject on any day would get the same label ("spiral staircase", "Eiffel Tower", "harbour boats").
composition: how it is framed, in a few words.
what_is_interesting: the one thing that would stop someone scrolling, or "nothing much".
clear_failure: true only for missed focus, heavy blur, an accidental frame or exposure beyond rescue.
interest: would a stranger stop on it, 1 to 10. craft: how well it is made, 1 to 10. Use the whole range; most holiday photos are 3 to 6.`,
        pictures: await Promise.all(job.map((s) => picture(s, 896, 82))),
        schema: obj({ photos: list(obj({ code: str, subject: str, description: str, place_guess: str, scene_label: str, composition: str, light: str, what_is_interesting: str, problems: str, clear_failure: bool, interest: int(1, 10), craft: int(1, 10) })) }),
        check: (a) => { const got = new Set(a.photos.map((p) => p.code)), gone = [...want].filter((c) => !got.has(c)); return gone.length ? `no note for ${gone.join(', ')}` : undefined; },
      });
      for (const s of job) { const { code, ...note } = answer.photos.find((p) => p.code === codeFor(s.id))!; db.prepare('UPDATE shot SET note = ? WHERE id = ?').run(JSON.stringify(note), s.id); }
    }, (d) => progress(d, jobs.length));
  });

  await log.stage('group photos of the same subject', async () => {
    const shots = runShots(db, runId), by = new Map<string, Shot[]>();
    for (const s of shots) { const k = s.note!.scene_label.toLowerCase().trim(); by.set(k, [...(by.get(k) ?? []), s]); }
    const labels = [...by.keys()].sort();
    const answer = await claude.ask<{ scenes: { name: string; labels: number[] }[] }>({
      name: 'scenes', model: strong, effort: 'medium', system: 'You organise a photo catalogue.',
      text: `Merge these scene labels into canonical scenes. Two labels belong together when their photos would look like the same subject to someone scrolling an Instagram album, even if taken on different days or in different places (all spiral staircases are one scene; two different castles stay apart; general autumn leaves are one scene, unless a building dominates). Use every label number exactly once.\n${labels.map((l, i) => `${i}: ${l} (${by.get(l)!.length}) e.g. ${by.get(l)!.slice(0, 3).map((s) => s.note!.subject).join('; ')}`).join('\n')}`,
      schema: obj({ scenes: list(obj({ name: str, labels: list({ type: 'integer' }) })) }),
    });
    db.transaction(() => {
      const left = new Set(labels.keys());
      for (const s of answer.scenes) for (const l of s.labels) if (left.delete(l)) for (const shot of by.get(labels[l])!) db.prepare('UPDATE shot SET scene = ? WHERE id = ?').run(s.name, shot.id);
      for (const l of left) for (const shot of by.get(labels[l])!) db.prepare('UPDATE shot SET scene = ? WHERE id = ?').run(labels[l], shot.id);
    })();
  });

  await log.stage('guess the places', () => guessPlaces(db, claude, runId));
  finishStage(db, runId, 'look');
}

async function guessPlaces(db: Db, claude: Claude, runId: number): Promise<void> {
  const outings = readOutings(db, runId), shots = new Map(runShots(db, runId).map((s) => [s.id, s]));
  if (outings.some((o) => o.confirmed || o.source === 'you')) return;
  // Words only: no photos and no coordinates are sent for this.
  const text = outings.map((o, n) => `Outing ${n} (${when(shots.get(o.shots[0])!.taken)}, ${o.shots.length} photos)\n${o.shots.map((id) => `  ${codeFor(id)}: ${shots.get(id)!.note!.place_guess} | ${shots.get(id)!.note!.subject}`).join('\n')}`).join('\n');
  const answer = await claude.ask<{ outings: { number: number; name: string; sure: boolean; why_unsure: string; new_place_starts_at: { code: string; name: string }[] }[] }>({
    name: 'places', model: config.claude.strong, effort: 'medium', system: 'You work out where groups of holiday photos were taken, from notes on each photo.',
    text: `Photos were split into outings by gaps in time. Name each one.
name: the place and its city, short, as a local would say it ("Montmartre, Paris"). If an outing walks through several sights in one area, name the area. Leave it empty if you can't tell.
sure: false when the notes disagree, are vague, or only describe a kind of place. why_unsure: one plain sentence to the photographer, or empty.
new_place_starts_at: only when an outing clearly moves to a different place with its own name, not another sight on the same walk: the code of the first photo there, and its name. Usually empty.\n\n${text}`,
    schema: obj({ outings: list(obj({ number: { type: 'integer' }, name: str, sure: bool, why_unsure: str, new_place_starts_at: list(obj({ code: str, name: str })) })) }),
  });
  db.transaction(() => {
    for (const a of answer.outings) {
      const o = outings[a.number]; if (!o) continue;
      db.prepare("UPDATE outing SET name = ?, sure = ?, why = CASE WHEN ? <> '' THEN ? ELSE why END WHERE run_id = ? AND start_shot = ?").run(a.name, +(a.sure && !!a.name), a.why_unsure, a.why_unsure, runId, o.start);
      for (const cut of a.new_place_starts_at) {
        const id = o.shots.slice(1).find((s) => codeFor(s) === cut.code);
        if (id) db.prepare("INSERT INTO outing (run_id, start_shot, name, source, why, sure) VALUES (?,?,?,'claude','There was no long gap here. The pictures changed to a different place, so I split it.',0) ON CONFLICT DO NOTHING").run(runId, id, cut.name);
      }
    }
  })();
}

export function when(taken: number | null): string {
  if (taken === null) return 'time unknown';
  const d = new Date(taken * 1000);
  return `${d.getUTCDate()} ${d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })} ${d.toISOString().slice(11, 16)}`;
}
