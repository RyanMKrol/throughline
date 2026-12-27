import { config } from './config.ts';
import { finishStage, getRun, stagesDone, type Db } from './db.ts';
import { Refused } from './refused.ts';
import type { Detail } from './stages/suggest.ts';

/** Themes and directions you wrote yourself. Claude never rewrites them, scores them or offers them as its own. */
const MAX = 500;
const same = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function read(text: unknown): string {
  const t = String(text ?? '').replace(/\r/g, '').trim();
  if (!same(t)) throw new Refused('Write a few words first.');
  if (t.length > MAX) throw new Refused(`That is a bit long. Keep it under ${MAX} characters.`);
  return t;
}

/** A short name for it: your first line or sentence, cut at a word if it is long. */
export function titleOf(text: string): string {
  const first = text.split(/\n|(?<=[.!?:;])\s/)[0].replace(/[.:;,\s]+$/, '') || text;
  const name = first[0].toUpperCase() + first.slice(1);
  return name.length <= 60 ? name : `${name.slice(0, 58).replace(/\s+\S*$/, '')}…`;
}

export const ownThemes = (db: Db, runId: number) => db.prepare("SELECT id, title, detail FROM proposal WHERE run_id = ? AND axis = 'own' ORDER BY id").all(runId) as { id: number; title: string; detail: string }[];

/** Your own theme becomes a theme like any other. It has no examples: those come from the photos Claude finds. */
export function addTheme(db: Db, runId: number, typed: unknown): number {
  const text = read(typed);
  if (ownThemes(db, runId).some((p) => same((JSON.parse(p.detail) as Detail).same) === same(text))) throw new Refused('You already have that theme.');
  const detail: Detail = { same: text, different: '', weakest: '', lookInWords: '', place: false, scores: { obvious: 0, variety: 0, cohesion: 0, strength: 0, interest: 0 }, strangerSaid: [], pack: '', films: [], fixes: [], failedWhy: '' };
  return Number(db.prepare("INSERT INTO proposal (run_id, title, axis, passed, rank, detail) VALUES (?,?,'own',1,0,?)").run(runId, titleOf(text), JSON.stringify(detail)).lastInsertRowid);
}

/**
 * On a new trip Claude's themes stay hidden until you have written some of your own, because it is hard to think of
 * other ideas once you have seen them. earn is set by the first suggestions, so trips from before this never hide.
 */
export function gate(db: Db, runId: number) {
  const done = stagesDone(getRun(db, String(runId))) as { suggest?: { earn?: boolean }; reveal?: object };
  return { hidden: !done.reveal && (!done.suggest || !!done.suggest.earn), revealed: !!done.reveal, ready: !!done.suggest, have: ownThemes(db, runId).length, need: config.albums.ownFirst };
}

export function reveal(db: Db, runId: number): void {
  const g = gate(db, runId);
  if (!g.hidden) return;
  if (g.have < g.need) throw new Refused(`Write ${g.need - g.have} more of your own first.`);
  if (!g.ready) throw new Refused("Claude hasn't made its themes yet.");
  finishStage(db, runId, 'reveal', { ideas: g.have });
}

/** Whether you said your shortlist of themes is done. New themes from Claude open it again. A finished trip is past it. */
export function shortlisted(db: Db, runId: number): boolean {
  const done = stagesDone(getRun(db, String(runId)));
  return !!done.finish || !!done.themes && !(done.suggest && done.suggest.at > done.themes.at);
}
/** You picked the themes you like, so the albums come next. You can come back and pick more at any time. */
export function settle(db: Db, runId: number): void {
  if (gate(db, runId).hidden) throw new Refused("See Claude's themes first.");
  if (!db.prepare('SELECT 1 FROM album a JOIN proposal p ON p.id = a.proposal_id WHERE p.run_id = ?').get(runId)) throw new Refused('Shortlist a theme first.');
  finishStage(db, runId, 'themes');
}
/** A new idea of yours, or a new direction for Claude, is more to look through. */
export const reopen = (db: Db, runId: number) => { db.prepare("UPDATE run SET stages = json_remove(stages, '$.themes') WHERE id = ?").run(runId); };

/** Where your ideas met Claude's: how many of a theme's examples also fit yours. Counted from what Claude found for each, with no new question. */
export function compare(db: Db, runId: number): { own: number; looked: boolean; close: { id: number; shared: number; of: number }[] }[] {
  const theirs = (db.prepare("SELECT id FROM proposal WHERE run_id = ? AND axis NOT IN ('own', 'asked') ORDER BY passed DESC, rank DESC").all(runId) as { id: number }[]).map(({ id }) => ({ id, shots: (db.prepare("SELECT shot_id FROM proposal_shot WHERE proposal_id = ? AND role = 'member'").all(id) as { shot_id: number }[]).map((r) => r.shot_id) }));
  return ownThemes(db, runId).map(({ id }) => {
    const fits = new Set((db.prepare('SELECT shot_id FROM fit WHERE proposal_id = ? AND score >= ?').all(id, config.albums.fitStrong) as { shot_id: number }[]).map((r) => r.shot_id));
    return { own: id, looked: !!db.prepare('SELECT 1 FROM gathered WHERE proposal_id = ?').get(id),
      close: theirs.map((t) => ({ id: t.id, shared: t.shots.filter((s) => fits.has(s)).length, of: t.shots.length })).filter((c) => c.of && c.shared / c.of >= config.albums.sharedIdea).sort((a, b) => b.shared / b.of - a.shared / a.of) };
  });
}

export interface Direction { id: number; text: string; found: number | null }
/** Ways you asked Claude to look. found is how many new themes came of it, or null while it is still to do. */
export const directions = (db: Db, runId: number) => db.prepare('SELECT id, text, found FROM direction WHERE run_id = ? ORDER BY id').all(runId) as Direction[];
export const unasked = (db: Db, runId: number) => directions(db, runId).filter((d) => d.found === null);

export function addDirection(db: Db, runId: number, typed: unknown): void {
  const text = read(typed);
  if (unasked(db, runId).some((d) => same(d.text) === same(text))) throw new Refused('Claude is already going to look at that.');
  db.prepare('INSERT INTO direction (run_id, text) VALUES (?,?)').run(runId, text);
}
