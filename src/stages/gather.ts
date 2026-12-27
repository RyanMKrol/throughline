import { type Claude, int, list, obj, str } from '../claude.ts';
import { config } from '../config.ts';
import { runShots, type Db, type Shot } from '../db.ts';
import { codeFor } from '../images.ts';
import { pool, type Log } from '../log.ts';
import { placeTitle, untitled, wordy } from '../ideas.ts';
import { ungathered } from '../picker.ts';
import { readOutings } from '../places.ts';
import { chunks, NO_NAMES } from './look.ts';
import { fit, type Detail } from './suggest.ts';

/** The photos worth asking about: the whole trip, or for a one-place theme, the outings its examples come from. */
export function candidates(db: Db, runId: number, proposal: number, place: boolean): { examples: Shot[]; rest: Shot[] } {
  const ids = (db.prepare("SELECT shot_id FROM proposal_shot WHERE proposal_id = ? AND role = 'member' ORDER BY position").all(proposal) as { shot_id: number }[]).map((r) => r.shot_id), mine = new Set(ids);
  const all = runShots(db, runId), by = new Map(all.map((s) => [s.id, s]));
  let near: Set<number> | null = null;
  if (place) {
    const outings = readOutings(db, runId), home = (o: (typeof outings)[number]) => o.sameAs ?? o.start, places = new Set(outings.filter((o) => o.shots.some((s) => mine.has(s))).map(home));
    near = new Set(outings.filter((o) => places.has(home(o))).flatMap((o) => o.shots));
  }
  return { examples: ids.map((i) => by.get(i)).filter((s): s is Shot => !!s), rest: all.filter((s) => !mine.has(s.id) && !s.note?.clear_failure && (!near || near.has(s.id))) };
}

const TITLE = 'title: a working title for this idea, for them to change if they like. Two to four words, like a name on an album cover. Keep to what they mean and use their own words where you can. No quotation marks, no full stop.';

/** Titles for themes whose photos were found before Claude gave titles. It needs no photos, so it is one small question for each. */
async function nameThemes(db: Db, log: Log, claude: Claude, runId: number): Promise<void> {
  const left = untitled(db, runId).filter((p) => db.prepare('SELECT 1 FROM gathered WHERE proposal_id = ?').get(p.id));
  if (left.length) await log.stage('name your themes', () => pool(left, config.claude.parallel, async (p) => {
    const { title } = await claude.ask<{ title: string }>({ name: `title-${p.id}`, model: config.claude.strong, effort: 'low', system: 'You help a photographer label their own ideas for albums. You never change the idea.', text: `Their idea, in their words: ${JSON.stringify(p.same)}\n${TITLE}`, schema: obj({ title: str }) });
    placeTitle(db, runId, p.id, title);
  }));
}

/** Finds every photo that could fit each picked theme, and each one you wrote. Themes added while it runs are taken up too. */
export async function gather(db: Db, log: Log, claude: Claude, runId: number): Promise<void> {
  await nameThemes(db, log, claude, runId);
  for (let next = ungathered(db, runId)[0]; next; next = ungathered(db, runId)[0]) {
    const { id, title } = next;
    await log.stage(`find photos for ${title}`, async (progress) => {
      const p = db.prepare('SELECT title, axis, detail FROM proposal WHERE id = ?').get(id) as { title: string; axis: string; detail: string }, d = JSON.parse(p.detail) as Detail, place = p.axis === 'place', own = p.axis === 'own';
      const { examples, rest } = candidates(db, runId, id, place), jobs = chunks(rest, config.albums.gatherBatch), found: { id: number; score: number }[] = [];
      // Your own words can name a place, which a picture may not show, so Claude gets the names you confirmed.
      const places = new Map(own ? readOutings(db, runId).flatMap((o) => o.shots.map((s) => [s, o.name] as const)) : []);
      // The first question about a theme you wrote also asks for its title, unless your words are short enough to be one. That goes by the words alone, so a question that was answered stays the same.
      const long = own && wordy(d.same); let title = '';
      await pool(jobs, config.claude.parallel, async (job, n) => {
        const answer = await claude.ask<{ fits: { code: string; score: number }[]; title?: string }>({
          name: `fits-${id}-${n + 1}`, model: config.claude.strong, effort: 'low',
          system: `You help a photographer build an album around a theme. You find every photo that could belong. They choose. ${NO_NAMES}`,
          text: own ? `The photographer has their own idea for an album. In their words: ${JSON.stringify(d.same)}
Look at each of the ${job.length} photos and score how well it fits that idea, from 0 to 10:
9 or 10: exactly what they mean. 7 or 8: clearly belongs. 5 or 6: a stretch, but someone could make it work. Below 5: doesn't fit.
Understand what they are after rather than matching the words. If it is a mood, judge the mood. Don't correct the idea or make it safer.
Where each photo was taken, for ideas about a place: ${job.map((s) => `${codeFor(s.id)} ${places.get(s.id) || 'unknown'}`).join('; ')}
Score the fit only, not how good the photo is. Several photos of the same thing can all fit: the photographer wants to compare them. Don't be stingy, and don't pad.
fits: every photo that scores 5 or more, with its code. Leave the rest out.${long && !n ? `\n${TITLE}` : ''}` : `Theme: "${p.title}". What holds it together: ${d.same} What varies: ${d.different}
The first ${examples.length} photos are examples of the theme: ${examples.map((s) => codeFor(s.id)).join(', ')}.
Look at each of the other ${job.length} photos and score how well it fits the theme, from 0 to 10:
9 or 10: as clear a case as the best examples. 7 or 8: clearly belongs. 5 or 6: a stretch, but someone could make it work. Below 5: doesn't fit.
${place ? 'They are all from the same place as the examples, so score how well each would sit beside them in one walk through it.' : 'Judge what you can see, not what the photo is about in theory.'}
Score the fit only, not how good the photo is. Several photos of the same thing can all fit: the photographer wants to compare them. Don't be stingy, and don't pad.
fits: every photo that scores 5 or more, with its code. Leave the rest and the examples out.`,
          pictures: await fit([...examples, ...job]),
          schema: obj({ ...(long && !n && { title: str }), fits: list(obj({ code: str, score: int(5, 10) })) }),
        });
        title ||= answer.title ?? '';
        const by = new Map(job.map((s) => [codeFor(s.id), s.id]));
        for (const f of answer.fits) { const shot = by.get(f.code); if (shot) found.push({ id: shot, score: f.score }); }
      }, (n) => progress(n, jobs.length));
      db.transaction(() => {
        db.prepare('DELETE FROM fit WHERE proposal_id = ?').run(id);
        for (const f of found) db.prepare('INSERT INTO fit (proposal_id, shot_id, score) VALUES (?,?,?) ON CONFLICT DO NOTHING').run(id, f.id, f.score);
        db.prepare("INSERT INTO gathered (proposal_id) VALUES (?) ON CONFLICT(proposal_id) DO UPDATE SET at = datetime('now')").run(id);
      })();
      if (title) placeTitle(db, runId, id, title);
      log.event('gathered', { theme: p.title, looked: rest.length, strong: found.filter((f) => f.score >= config.albums.fitStrong).length, loose: found.filter((f) => f.score < config.albums.fitStrong).length });
    });
  }
}
