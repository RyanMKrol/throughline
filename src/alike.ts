import type { Shot } from './db.ts';

/** The words of a text that say something: no accents, no short ones, and a plural counts as its singular. */
const wordsOf = (s: string) => (s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? []).map((w) => (w.length > 3 ? w.replace(/(?<=[^s])s$/, '') : w));

/**
 * How much photos show the same thing, from the notes Claude wrote on every photo of the trip, so it takes no call and nothing leaves the Mac.
 * Words that few photos have count most: "tower" says more than "street". What the photo is of counts more than how it looks. 1 is the same words, 0 none in common.
 */
export function likeness(shots: Shot[]): (a: number, b: number) => number {
  const had = new Map<string, number>(), raw = new Map(shots.map((s) => {
    const w = new Map<string, number>(), put = (text: string | undefined, much: number) => { for (const x of new Set(wordsOf(text ?? ''))) w.set(x, Math.max(w.get(x) ?? 0, much)); };
    if (s.note) { put(s.note.subject, 3); put(s.note.scene_label, 3); put(s.note.place_guess, 2); put(s.note.description, 1); }
    for (const x of w.keys()) had.set(x, (had.get(x) ?? 0) + 1); return [s.id, w] as const;
  }));
  const vectors = new Map([...raw].map(([id, w]) => { const v = new Map([...w].map(([x, much]) => [x, much * Math.log(shots.length / had.get(x)!)])), size = Math.hypot(...v.values()) || 1; return [id, new Map([...v].map(([x, n]) => [x, n / size]))]; }));
  return (a, b) => { const x = vectors.get(a), y = vectors.get(b); let sum = 0; if (x && y) for (const [w, n] of x) sum += n * (y.get(w) ?? 0); return sum; };
}

/** The photos among these that show the same thing as this one, the closest first. Being of the same scene counts too. */
export function alike(all: Shot[], shot: number, among: Shot[], { least, most }: { least: number; most: number }): number[] {
  const like = likeness(all), scene = all.find((s) => s.id === shot)?.scene, worth = { YES: .06, 'LIKELY YES': .03 } as Record<string, number>;
  return among.filter((s) => s.id !== shot).map((s) => ({ id: s.id, n: like(shot, s.id) + (scene && s.scene === scene ? .2 : 0), tier: worth[s.tier] ?? 0 })).filter((x) => x.n >= least)
    .sort((a, b) => b.n + b.tier - a.n - a.tier || a.id - b.id).slice(0, most).map((x) => x.id);
}
