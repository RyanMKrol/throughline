import type { Db } from './db.ts';

/** Answers given somewhere else, matched to photos by file name without its extension. */
export interface Answers { marks: Record<string, 'yes' | 'maybe' | 'no'>; places: { start: string; name: string; same?: string }[] }

export function readAnswers(raw: any): Answers {
  const marks = raw?.marks ?? {}, places = raw?.places ?? [];
  for (const [k, v] of Object.entries(marks)) if (!['yes', 'maybe', 'no'].includes(v as string)) throw new Error(`The mark for ${k} should be yes, maybe or no`);
  for (const p of places) if (typeof p?.start !== 'string' || typeof p?.name !== 'string') throw new Error('Each place needs a start photo and a name');
  return { marks, places };
}

export function importAnswers(db: Db, runId: number, a: Answers): { marks: number; places: number; notFound: string[] } {
  const shots = new Map<string, number>(), notFound: string[] = [];
  for (const r of db.prepare('SELECT p.name, x.shot_id AS shot FROM photo p JOIN shot_photo x ON x.photo_id = p.id JOIN run_shot r ON r.shot_id = x.shot_id WHERE r.run_id = ?').all(runId) as { name: string; shot: number }[]) shots.set(r.name.toLowerCase(), r.shot);
  const find = (name: string) => { const s = shots.get(name.toLowerCase()); if (!s) notFound.push(name); return s; };
  // Two marked photos can land in one group. Keep the kinder mark.
  const best = new Map<number, 'yes' | 'maybe' | 'no'>(), rank = { yes: 2, maybe: 1, no: 0 };
  for (const [name, mark] of Object.entries(a.marks)) { const s = find(name); if (s && (!best.has(s) || rank[mark] > rank[best.get(s)!])) best.set(s, mark); }
  let places = 0;
  db.transaction(() => {
    for (const [s, mark] of best) db.prepare('INSERT INTO taste (shot_id, mark) VALUES (?,?) ON CONFLICT(shot_id) DO UPDATE SET mark = excluded.mark').run(s, mark);
    if (!a.places.length) return;
    db.prepare('DELETE FROM outing WHERE run_id = ?').run(runId);
    for (const p of a.places) {
      const s = find(p.start), same = p.same ? find(p.same) : undefined;
      if (s) places += db.prepare("INSERT INTO outing (run_id, start_shot, name, source, sure, confirmed, same_as) VALUES (?,?,?,'you',1,1,?) ON CONFLICT DO NOTHING").run(runId, s, p.name, same ?? null).changes;
    }
  })();
  return { marks: best.size, places, notFound };
}
