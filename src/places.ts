import type { Db } from './db.ts';

export interface OutingRow { start: number; name: string; source: string; why: string; sure: boolean; confirmed: boolean; sameAs: number | null; maybeSameAs: number | null; shots: number[] }

const order = (db: Db, runId: number) => (db.prepare('SELECT shot_id FROM run_shot WHERE run_id = ? ORDER BY position').all(runId) as { shot_id: number }[]).map((r) => r.shot_id);

export function readOutings(db: Db, runId: number): OutingRow[] {
  const ids = order(db, runId), at = new Map(ids.map((id, i) => [id, i]));
  const rows = (db.prepare('SELECT * FROM outing WHERE run_id = ?').all(runId) as any[]).filter((r) => at.has(r.start_shot)).sort((a, b) => at.get(a.start_shot)! - at.get(b.start_shot)!);
  return rows.map((r, k) => ({
    start: r.start_shot, name: r.name, source: r.source, why: r.why, sure: !!r.sure, confirmed: !!r.confirmed, sameAs: r.same_as, maybeSameAs: r.maybe_same_as,
    shots: ids.slice(k ? at.get(r.start_shot)! : 0, k + 1 < rows.length ? at.get(rows[k + 1].start_shot)! : ids.length),
  }));
}

/** Your corrections: name, confirm, link to an earlier visit, split at a photo, or join to the outing before. */
export type PlaceEdit =
  | { do: 'name'; start: number; name: string }
  | { do: 'confirm'; start: number; confirmed: boolean }
  | { do: 'same'; start: number; as: number | null }
  | { do: 'split'; at: number }
  | { do: 'join'; start: number };

export function editPlace(db: Db, runId: number, e: PlaceEdit): void {
  db.transaction(() => {
    const all = readOutings(db, runId), find = (s: number) => { const o = all.find((x) => x.start === s); if (!o) throw new Error('That outing is no longer there. Reload the page.'); return o; };
    const set = (start: number, sql: string, ...v: unknown[]) => db.prepare(`UPDATE outing SET ${sql} WHERE run_id = ? AND start_shot = ?`).run(...v, runId, start);
    if (e.do === 'name') {
      find(e.start); const name = String(e.name).trim().slice(0, 120);
      set(e.start, "name = ?, source = 'you', confirmed = ?", name, +!!name);
      db.prepare('UPDATE outing SET name = ? WHERE run_id = ? AND same_as = ?').run(name, runId, e.start);
    } else if (e.do === 'confirm') {
      find(e.start); set(e.start, 'confirmed = ?', +!!e.confirmed);
    } else if (e.do === 'same') {
      find(e.start);
      if (e.as === null) set(e.start, 'same_as = NULL');
      else {
        const to = find(e.as);
        if (all.indexOf(to) >= all.indexOf(find(e.start)) || to.sameAs !== null) throw new Error('A return visit has to point at an earlier first visit.');
        set(e.start, "same_as = ?, name = ?, confirmed = 1, source = 'you'", to.start, to.name);
        db.prepare('UPDATE outing SET same_as = ? WHERE run_id = ? AND same_as = ?').run(to.start, runId, e.start);
      }
    } else if (e.do === 'split') {
      if (!all.some((o) => o.shots.slice(1).includes(e.at))) throw new Error('Pick a photo inside an outing, not its first one.');
      db.prepare("INSERT INTO outing (run_id, start_shot, source) VALUES (?, ?, 'you')").run(runId, e.at);
    } else if (e.do === 'join') {
      const o = find(e.start);
      if (o === all[0]) throw new Error('There is nothing before the first outing.');
      db.prepare('UPDATE outing SET same_as = NULL WHERE run_id = ? AND same_as = ?').run(runId, e.start);
      db.prepare('DELETE FROM outing WHERE run_id = ? AND start_shot = ?').run(runId, e.start);
      set(all[all.indexOf(o) - 1].start, "source = 'you'");
    } else throw new Error('Unknown change');
  })();
}
