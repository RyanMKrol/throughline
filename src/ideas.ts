import type { Db } from './db.ts';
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

export interface Direction { id: number; text: string; found: number | null }
/** Ways you asked Claude to look. found is how many new themes came of it, or null while it is still to do. */
export const directions = (db: Db, runId: number) => db.prepare('SELECT id, text, found FROM direction WHERE run_id = ? ORDER BY id').all(runId) as Direction[];
export const unasked = (db: Db, runId: number) => directions(db, runId).filter((d) => d.found === null);

export function addDirection(db: Db, runId: number, typed: unknown): void {
  const text = read(typed);
  if (unasked(db, runId).some((d) => same(d.text) === same(text))) throw new Refused('Claude is already going to look at that.');
  db.prepare('INSERT INTO direction (run_id, text) VALUES (?,?)').run(runId, text);
}
