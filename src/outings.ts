import { config } from './config.ts';

export interface Point { id: number; taken: number | null; lat: number | null; lon: number | null }
export interface Outing { ids: number[]; source: 'time' | 'gps'; why: string; centre: [number, number] | null; maybeSameAs: number | null }

export function km(a: [number, number], b: [number, number]): number {
  const r = Math.PI / 180, h = Math.sin(((b[0] - a[0]) * r) / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(((b[1] - a[1]) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

const pos = (p: Point): [number, number] | null => (p.lat === null || p.lon === null ? null : [p.lat, p.lon]);
const middle = (ps: Point[]): [number, number] | null => {
  const xs = ps.map(pos).filter((x) => x !== null);
  return xs.length ? [xs.reduce((s, x) => s + x[0], 0) / xs.length, xs.reduce((s, x) => s + x[1], 0) / xs.length] : null;
};

/**
 * Splits a trip into outings. Time does most of the work: a long gap starts a new one.
 * GPS, where a photo has it, splits an outing that covers two places, and suggests return visits.
 * Expects photos in capture order. Photos with no time stay with the one before them.
 */
export function findOutings(points: Point[]): Outing[] {
  const o = config.outings, runs: Point[][] = [];
  let last: number | null = null;
  for (const p of points) {
    if (!runs.length || (p.taken !== null && last !== null && p.taken - last > o.gapMinutes * 60)) runs.push([]);
    runs.at(-1)!.push(p);
    last = p.taken ?? last;
  }
  const split = (ps: Point[]): { ps: Point[]; gps: boolean }[] => {
    const at = ps.flatMap((p, i) => (pos(p) ? [i] : []));
    let widest = 0;
    for (let a = 0; a < at.length; a++) for (let b = a + 1; b < at.length; b++) widest = Math.max(widest, km(pos(ps[at[a]])!, pos(ps[at[b]])!));
    if (widest <= o.splitKm) return [{ ps, gps: false }];
    let jump = 0, cut = 0;
    for (let k = 1; k < at.length; k++) { const d = km(pos(ps[at[k - 1]])!, pos(ps[at[k]])!); if (d > jump) { jump = d; cut = at[k]; } }
    if (jump < o.minJumpKm) return [{ ps, gps: false }]; // one long walk, not two places
    return [...split(ps.slice(0, cut)), ...split(ps.slice(cut)).map((x, i) => (i ? x : { ...x, gps: true }))];
  };
  const out: Outing[] = [];
  for (const { ps, gps } of runs.flatMap(split)) {
    const centre = middle(ps);
    const near = centre && out.find((q) => q.centre && km(q.centre, centre) <= o.samePlaceKm);
    out.push({ ids: ps.map((p) => p.id), source: gps ? 'gps' : 'time', why: gps ? 'There was no long gap here, but the GPS position jumped to somewhere new.' : '', centre, maybeSameAs: near ? near.ids[0] : null });
  }
  return out;
}
