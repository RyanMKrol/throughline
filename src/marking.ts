import { config } from './config.ts';
import type { Shot } from './db.ts';

const worth = (s: Shot) => (s.note ? s.note.interest + 0.6 * s.note.craft : 5);

/**
 * Which photos to ask about first. Every scene gets at least one, with strong and weak examples
 * from the big ones, because Claude learns as much from a no as from a yes.
 */
export function markingOrder(shots: Shot[], target: number = config.taste.markTarget): { ask: number; enough: number; order: number[] } {
  const scenes = new Map<string, Shot[]>();
  for (const s of shots) if (!s.note?.clear_failure) { const k = s.scene ?? `shot ${s.id}`; scenes.set(k, [...(scenes.get(k) ?? []), s]); }
  for (const v of scenes.values()) v.sort((a, b) => worth(b) - worth(a));
  // Hand out slots one round at a time, biggest scenes first, until the target is reached.
  const slots = new Map([...scenes.keys()].map((k) => [k, 1])), bySize = [...scenes].sort((a, b) => b[1].length - a[1].length);
  for (let total = scenes.size, more = true; total < target && more;) {
    more = false;
    for (const [k, v] of bySize) if (total < target && slots.get(k)! < Math.ceil(v.length / 2) && slots.get(k)! < 6) { slots.set(k, slots.get(k)! + 1); total++; more = true; }
  }
  const chosen = new Set<number>();
  for (const [k, v] of scenes) { const m = slots.get(k)!; for (let i = 0; i < m; i++) chosen.add(v[m === 1 ? 0 : Math.round((i * (v.length - 1)) / (m - 1))].id); }
  const first = shots.filter((s) => chosen.has(s.id)), rest = shots.filter((s) => !chosen.has(s.id));
  const order = [...spread(first), ...spread(rest)].map((s) => s.id);
  return { ask: first.length, enough: Math.max(Math.ceil(first.length * config.taste.enough), Math.min(config.taste.minMarks, order.length)), order };
}

/** Shuffles, always the same way, so the same scene does not come up twice in a row. */
function spread(shots: Shot[]): Shot[] {
  const left = shuffled(shots, 5), out: Shot[] = [];
  while (left.length) {
    const recent = new Set(out.slice(-4).map((s) => s.scene)), i = left.findIndex((s) => !recent.has(s.scene));
    out.push(...left.splice(Math.max(0, i), 1));
  }
  return out;
}

export function shuffled<T>(xs: T[], seed: number | string): T[] {
  let s = typeof seed === 'number' ? seed : [...seed].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 2147483647, 7);
  s = (s % 2147483646) + 1;
  const rand = () => (s = (s * 48271) % 2147483647) / 2147483647, out = [...xs];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}
