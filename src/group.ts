import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import sharp from 'sharp';
import { config } from './config.ts';

/** What the grouping needs to know about a photo, in capture order. */
export interface GroupItem { id: string; taken: number | null; path: string }
export interface Match { i: number; j: number; same: boolean }

interface Features { points: Float32Array; desc: Uint32Array; count: number; hash: Uint8Array; hist: Float32Array; w: number; h: number }

/**
 * Finds near-identical photos without using Claude.
 * Two frames are the same shot when enough small details line up under one move, zoom and turn
 * (ORB features checked with RANSAC), or when taken seconds apart and almost the same pixel for pixel.
 */
export async function groupPhotos(items: GroupItem[], workers: number = config.prepare.workers, onProgress?: (done: number, total: number) => void): Promise<number[][]> {
  const g = config.group;
  const pairs: [number, number][] = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j <= Math.min(i + g.lookAhead, items.length - 1); j++) {
      const a = items[i].taken, b = items[j].taken;
      if (a !== null && b !== null && b - a <= g.windowSecs) pairs.push([i, j]);
    }
  }
  if (!pairs.length) return items.map((_, i) => [i]);
  // Contiguous slices, so each worker only loads its own stretch of photos.
  const n = Math.max(1, Math.min(workers, Math.ceil(pairs.length / 50))), size = Math.ceil(pairs.length / n);
  const done = new Array(n).fill(0);
  const results = await Promise.all(Array.from({ length: n }, (_, k) => new Promise<Match[]>((resolve, reject) => {
    const slice = pairs.slice(k * size, (k + 1) * size);
    const w = new Worker(new URL('./group.ts', import.meta.url), { workerData: { items, pairs: slice }, execArgv: ['--import', 'tsx'] });
    w.on('message', (m: { done?: number; matches?: Match[] }) => {
      if (m.matches) { resolve(m.matches); return; }
      done[k] = m.done; onProgress?.(done.reduce((a, b) => a + b, 0), pairs.length);
    });
    w.on('error', reject);
    w.on('exit', (code) => { if (code) reject(new Error(`the grouping worker stopped with code ${code}`)); });
  })));
  return formGroups(items.length, results.flat());
}

/** A photo joins the group it matches best, if it matches at least half of it. Otherwise it starts a new one. */
export function formGroups(count: number, matches: Match[]): number[][] {
  const same = new Set(matches.filter((m) => m.same).map((m) => `${m.i},${m.j}`));
  const groups: number[][] = [];
  for (let i = 0; i < count; i++) {
    let best: number[] | null = null, share = 0;
    for (const g of groups.slice(-14)) {
      const recent = g.slice(-8), s = recent.filter((k) => same.has(`${k},${i}`)).length / recent.length;
      if (s >= config.group.minHalf && s > share) { best = g; share = s; }
    }
    if (best) best.push(i); else groups.push([i]);
  }
  return groups;
}

export function bestBySharpness(facts: { sharp: number; blown: number; black: number }[]): number {
  const top = Math.max(...facts.map((f) => f.sharp), 1);
  const score = facts.map((f) => f.sharp / top - 1.5 * f.blown - 0.5 * Math.max(0, f.black - 0.3));
  return score.indexOf(Math.max(...score));
}

// ---- inside the worker ----

const COS = Array.from({ length: 8 }, (_, u) => Array.from({ length: 32 }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / 64)));

async function features(cv: any, path: string): Promise<Features> {
  const { data, info } = await sharp(path).resize(640, 640, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const rgb = new cv.Mat(info.height, info.width, cv.CV_8UC3); rgb.data.set(data);
  const grey = new cv.Mat(), eq = new cv.Mat(), desc = new cv.Mat(), none = new cv.Mat(), kp = new cv.KeyPointVector();
  cv.cvtColor(rgb, grey, cv.COLOR_RGB2GRAY);
  const clahe = new cv.CLAHE(2, new cv.Size(8, 8)); clahe.apply(grey, eq);
  const orb = new cv.ORB(1200, 1.2, 8, 31, 0, 2, cv.ORB_HARRIS_SCORE, 31, 8);
  orb.detectAndCompute(eq, none, kp, desc);
  const n = kp.size(), points = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { const p = kp.get(i).pt; points[i * 2] = p.x; points[i * 2 + 1] = p.y; }
  const bytes = new Uint8Array(n * 32); if (n) bytes.set(desc.data.subarray(0, n * 32));

  const lab = new cv.Mat(); cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
  const hist = new Float32Array(8 * 12 * 12), d = lab.data as Uint8Array, px = d.length / 3;
  for (let i = 0; i < d.length; i += 3) hist[(d[i] >> 5) * 144 + Math.floor(d[i + 1] * 12 / 256) * 12 + Math.floor(d[i + 2] * 12 / 256)] += 1 / px;

  // Perceptual hash: the 64 lowest frequencies of a 32 by 32 copy, each above or below the middle value.
  const tiny = new cv.Mat(), low: number[] = [];
  cv.resize(grey, tiny, new cv.Size(32, 32), 0, 0, cv.INTER_AREA);
  for (let v = 0; v < 8; v++) for (let u = 0; u < 8; u++) {
    let sum = 0;
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) sum += tiny.data[y * 32 + x] * COS[u][x] * COS[v][y];
    low.push(sum * (u ? 1 : Math.SQRT1_2) * (v ? 1 : Math.SQRT1_2));
  }
  const mid = low.slice(1).sort((a, b) => a - b)[31];
  for (const m of [rgb, grey, eq, desc, none, kp, clahe, orb, lab, tiny]) m.delete();
  return { points, desc: new Uint32Array(bytes.buffer), count: n, hash: Uint8Array.from(low, (v) => +(v > mid)), hist, w: info.width, h: info.height };
}

const popcount = (v: number) => { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };

/** Details in A whose best partner in B is clearly better than the second best. */
function matchDetails(a: Features, b: Features): [number, number][] {
  const out: [number, number][] = [], A = a.desc, B = b.desc;
  for (let i = 0; i < a.count; i++) {
    let d1 = 999, d2 = 999, at = -1;
    const o = i * 8, a0 = A[o], a1 = A[o + 1], a2 = A[o + 2], a3 = A[o + 3], a4 = A[o + 4], a5 = A[o + 5], a6 = A[o + 6], a7 = A[o + 7];
    for (let j = 0, q = 0; j < b.count; j++, q += 8) {
      let d = popcount(a0 ^ B[q]) + popcount(a1 ^ B[q + 1]) + popcount(a2 ^ B[q + 2]) + popcount(a3 ^ B[q + 3]);
      if (d >= d2) continue;
      d += popcount(a4 ^ B[q + 4]) + popcount(a5 ^ B[q + 5]) + popcount(a6 ^ B[q + 6]) + popcount(a7 ^ B[q + 7]);
      if (d < d1) { d2 = d1; d1 = d; at = j; } else if (d < d2) d2 = d;
    }
    if (at >= 0 && d1 < 0.78 * d2) out.push([i, at]);
  }
  return out;
}

/** Best move + turn + zoom that lines the details up. Seeded, so the same photos always give the same groups. */
export function lineUp(from: number[][], to: number[][], tries = 400, within = 6): { inliers: number; a: number; b: number; tx: number; ty: number } {
  let seed = 1; const rand = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const n = from.length;
  const solve = (idx: number[]) => { // least squares similarity over idx
    let mx = 0, my = 0, ux = 0, uy = 0;
    for (const k of idx) { mx += from[k][0]; my += from[k][1]; ux += to[k][0]; uy += to[k][1]; }
    mx /= idx.length; my /= idx.length; ux /= idx.length; uy /= idx.length;
    let sa = 0, sb = 0, ss = 0;
    for (const k of idx) { const x = from[k][0] - mx, y = from[k][1] - my, u = to[k][0] - ux, v = to[k][1] - uy; sa += x * u + y * v; sb += x * v - y * u; ss += x * x + y * y; }
    if (ss < 1e-6) return null;
    const a = sa / ss, b = sb / ss;
    return { a, b, tx: ux - a * mx + b * my, ty: uy - b * mx - a * my };
  };
  const fits = (m: { a: number; b: number; tx: number; ty: number }) => from.flatMap((p, k) => (Math.hypot(m.a * p[0] - m.b * p[1] + m.tx - to[k][0], m.b * p[0] + m.a * p[1] + m.ty - to[k][1]) <= within ? [k] : []));
  let best: number[] = [], model = { a: 0, b: 0, tx: 0, ty: 0 };
  for (let t = 0; t < tries && n >= 2; t++) {
    const i = Math.floor(rand() * n), j = Math.floor(rand() * n);
    if (i === j) continue;
    const m = solve([i, j]); if (!m) continue;
    const f = fits(m); if (f.length > best.length) { best = f; model = m; }
  }
  if (best.length > 2) { const m = solve(best); if (m) { const f = fits(m); if (f.length >= best.length) { best = f; model = m; } } }
  return { inliers: best.length, ...model };
}

/** Share of the smaller frame that the two frames have in common, once lined up. */
function overlap(a: Features, b: Features, m: { a: number; b: number; tx: number; ty: number }): number {
  let hit = 0, all = 0;
  const s2 = m.a ** 2 + m.b ** 2;
  for (let y = 0.5; y < 24; y++) for (let x = 0.5; x < 24; x++) {
    const px = (x / 24) * a.w, py = (y / 24) * a.h, u = m.a * px - m.b * py + m.tx, v = m.b * px + m.a * py + m.ty;
    all++; if (u >= 0 && v >= 0 && u <= b.w && v <= b.h) hit++;
  }
  const areaA = a.w * a.h * s2;
  return Math.min(1, ((hit / all) * areaA) / Math.max(1, Math.min(areaA, b.w * b.h)));
}

function samePhoto(a: Features, b: Features, secs: number): boolean {
  let bc = 0; for (let i = 0; i < a.hist.length; i++) bc += Math.sqrt(a.hist[i] * b.hist[i]);
  const colour = Math.sqrt(Math.max(0, 1 - bc));
  if (colour >= 0.55) return false;
  let differ = 0; for (let i = 0; i < 64; i++) differ += a.hash[i] ^ b.hash[i];
  if (differ <= 10 && colour < 0.25 && secs <= 20) return true;
  if (a.count <= 10 || b.count <= 10) return false;
  const m = matchDetails(a, b);
  if (m.length < config.group.minInliers) return false;
  const pt = (f: Features, i: number) => [f.points[i * 2], f.points[i * 2 + 1]];
  const fit = lineUp(m.map(([i]) => pt(a, i)), m.map(([, j]) => pt(b, j))), zoom = Math.hypot(fit.a, fit.b);
  return fit.inliers >= config.group.minInliers && zoom >= 0.65 && zoom <= 1.55 && overlap(a, b, fit) >= config.group.minOverlap;
}

if (!isMainThread && workerData?.pairs) {
  const { items, pairs } = workerData as { items: GroupItem[]; pairs: [number, number][] };
  const loaded = (await import('@techstark/opencv-js')).default as any;
  const cv = typeof loaded.then === 'function' ? await loaded : loaded;
  if (!cv.Mat) await new Promise<void>((r) => { cv.onRuntimeInitialized = () => r(); });
  const cache = new Map<number, Features>();
  const get = async (i: number) => { let f = cache.get(i); if (!f) cache.set(i, (f = await features(cv, items[i].path))); return f; };
  const matches: Match[] = [];
  for (const [k, [i, j]] of pairs.entries()) {
    matches.push({ i, j, same: samePhoto(await get(i), await get(j), items[j].taken! - items[i].taken!) });
    for (const old of cache.keys()) if (old < i) cache.delete(old);
    if (k % 100 === 99) parentPort!.postMessage({ done: k + 1 });
  }
  parentPort!.postMessage({ matches });
}
