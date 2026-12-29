import { readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { config } from '../config.ts';
import { readManifest } from '../export.ts';
import { finishStage, stagesDone, usedId, type Db, type Facts, type Run } from '../db.ts';
import { bestBySharpness, groupPhotos } from '../group.ts';
import { fingerprint, HEIC, isCloudOnly, isPhoto, PLAIN, preparePhoto, previewPath, RAW } from '../images.ts';
import { pool, type Log } from '../log.ts';
import { findOutings } from '../outings.ts';
import { Refused } from '../refused.ts';

export interface Found { photos: { name: string; main: string; files: string[] }[]; cloudOnly: string[]; formats: Record<string, number>; bytes: number }

/** Lists the folder. A RAW+JPEG pair with the same name in the same folder is one photo. */
export async function scan(folder: string): Promise<Found> {
  const root = resolve(folder.replace(/^~(?=\/|$)/, process.env.HOME ?? '~'));
  const s = await stat(root).catch(() => null);
  if (!s?.isDirectory()) throw new Refused(`${root} is not a folder I can read`);
  const byName = new Map<string, string[]>(), cloudOnly: string[] = [], formats: Record<string, number> = {};
  let bytes = 0;
  // Albums copied beside a trip's originals are copies, never photos of the trip.
  const copied = new Map<string, boolean>(), isCopied = (dir: string): boolean => { if (!copied.has(dir)) copied.set(dir, dir !== root && dir.startsWith(root) && (!!readManifest(dir) || isCopied(dirname(dir)))); return copied.get(dir)!; };
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || e.name.startsWith('.') || !isPhoto(e.name) || isCopied(e.parentPath)) continue;
    const path = join(e.parentPath, e.name), ext = extname(e.name).toLowerCase();
    if (await isCloudOnly(path)) { cloudOnly.push(path); continue; }
    bytes += (await stat(path)).size; formats[ext] = (formats[ext] ?? 0) + 1;
    const key = join(dirname(path), basename(path, extname(path))).toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), path]);
  }
  const rank = (p: string) => { const x = extname(p).toLowerCase(); return PLAIN.has(x) ? 0 : HEIC.has(x) ? 1 : RAW.has(x) ? 2 : 3; };
  const photos = [...byName.values()].map((files) => {
    files.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    return { name: basename(files[0], extname(files[0])), main: files[0], files };
  }).sort((a, b) => a.main.localeCompare(b.main));
  return { photos, cloudOnly, formats, bytes };
}

export async function prepare(db: Db, log: Log, folder: string, name: string): Promise<number> {
  const found = await log.stage('find photos', () => scan(folder));
  for (const p of found.cloudOnly) log.event('skipped', { file: p, why: 'only in iCloud, not downloaded' });
  if (!found.photos.length) throw new Error(`No photos found in ${folder}`);

  // Reading what is left of a finished trip's folder would drop every photo that went to the Bin.
  const before = db.prepare('SELECT * FROM run WHERE name = ?').get(name) as Run | undefined, had = before && stagesDone(before) as { finish?: object; prepare?: { photos: number } };
  if (had?.finish && found.photos.length < (had.prepare?.photos ?? 0)) throw new Refused("This trip is finished, and its originals went to the Bin. Put them back in the folder first, or it would lose those photos.");
  const failed: { file: string; error: string }[] = [];
  const ids = await log.stage('read photos', (progress) => pool(found.photos, config.prepare.workers * 2, async (p): Promise<string | null> => {
    try {
      const f = await fingerprint(p.main);
      const known = db.prepare('SELECT photo_id FROM photo_file WHERE fingerprint = ?').get(f.id) as { photo_id: string } | undefined;
      const photoId = known?.photo_id ?? f.id;
      if (!known || !existsSync(previewPath(photoId))) {
        const d = await preparePhoto(p.main, photoId, f.head);
        db.prepare(`INSERT INTO photo (id, name, taken, lat, lon, width, height, facts, lens) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
          .run(photoId, p.name, d.taken, d.lat ?? null, d.lon ?? null, d.width, d.height, JSON.stringify(d.facts), d.lens);
      }
      for (const file of p.files) {
        const x = file === p.main ? f : await fingerprint(file);
        db.prepare(`INSERT INTO photo_file (fingerprint, photo_id, path, bytes) VALUES (?,?,?,?) ON CONFLICT(fingerprint) DO UPDATE SET path = excluded.path`).run(x.id, photoId, file, x.bytes);
      }
      return photoId;
    } catch (e) {
      failed.push({ file: p.main, error: (e as Error).message });
      log.event('skipped', { file: p.main, why: (e as Error).message });
      return null;
    }
  }, (n) => progress(n, found.photos.length)));
  if (failed.length > found.photos.length * config.prepare.maxUnreadable) throw new Error(`${failed.length} of ${found.photos.length} photos could not be read. The first: ${failed[0].file}: ${failed[0].error}`);

  // The same number of files can still be other ones. Only photos that were in no other trip count, because those would be lost.
  if (had?.finish) {
    const there = new Set(ids), gone = (db.prepare('SELECT s.photo_id id FROM run_shot x JOIN shot_photo s ON s.shot_id = x.shot_id WHERE x.run_id = ? AND x.shot_id NOT IN (SELECT shot_id FROM run_shot WHERE run_id <> ?)').all(before!.id, before!.id) as { id: string }[]).filter((p) => !there.has(p.id)).length;
    if (gone) throw new Refused(`${gone} of this trip's photos ${gone === 1 ? "isn't" : "aren't"} in that folder, or ${gone === 1 ? 'was' : 'were'} exported again. Nothing was changed. Put the originals back from the Bin, or clear the trip and use its backup with a new one.`);
  }

  const photos = [...new Set(ids.filter((x) => x !== null))].map((id) => db.prepare('SELECT id, name, taken, lat, lon, facts FROM photo WHERE id = ?').get(id) as { id: string; name: string; taken: number | null; lat: number | null; lon: number | null; facts: string });
  photos.sort((a, b) => (a.taken ?? Infinity) - (b.taken ?? Infinity) || a.name.localeCompare(b.name));
  const groups = await log.stage('group near-identical photos', (progress) => groupPhotos(photos.map((p) => ({ id: p.id, taken: p.taken, path: previewPath(p.id) })), undefined, progress));

  const runId = db.transaction(() => {
    const old = db.prepare('SELECT id FROM run WHERE name = ?').get(name) as { id: number } | undefined;
    const id = old?.id ?? Number(db.prepare('INSERT INTO run (id, name, folder) VALUES (?, ?, ?)').run(usedId(db, 'run') + 1, name, resolve(folder)).lastInsertRowid);
    db.prepare('UPDATE run SET folder = ? WHERE id = ?').run(resolve(folder), id); // you may have moved it since
    db.prepare('DELETE FROM run_shot WHERE run_id = ?').run(id);
    let position = 0; const seen = new Set<number>();
    for (const g of groups) {
      const members = g.map((i) => photos[i]);
      // A photo already in a shot keeps it, and the new ones join. That is how "already posted" carries over.
      const known = members.flatMap((m) => { const r = db.prepare('SELECT shot_id FROM shot_photo WHERE photo_id = ?').get(m.id) as { shot_id: number } | undefined; return r ? [r.shot_id] : []; });
      const shotId = known[0] ?? Number(db.prepare('INSERT INTO shot (lead_id) VALUES (?)').run(members[bestBySharpness(members.map((m) => JSON.parse(m.facts) as Facts))].id).lastInsertRowid);
      for (const m of members) db.prepare('INSERT INTO shot_photo (photo_id, shot_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(m.id, shotId);
      for (const s of new Set([shotId, ...known])) if (!seen.has(s)) { seen.add(s); db.prepare('INSERT INTO run_shot (run_id, shot_id, position) VALUES (?,?,?)').run(id, s, position++); }
    }
    return id;
  })();
  saveOutings(db, runId);
  if (had?.finish) db.prepare("UPDATE run SET stages = json_remove(stages, '$.finish') WHERE id = ?").run(runId);
  finishStage(db, runId, 'prepare', { photos: photos.length, shots: groups.length, skipped: failed.length + found.cloudOnly.length });
  const gps = photos.filter((p) => p.lat !== null).length;
  log.event('prepared', { photos: photos.length, afterGrouping: groups.length, withGps: gps, outings: (db.prepare('SELECT COUNT(*) n FROM outing WHERE run_id = ?').get(runId) as { n: number }).n, skipped: failed.length + found.cloudOnly.length });
  return runId;
}

/** Works out outings from time and GPS. Leaves them alone once you have touched them. */
export function saveOutings(db: Db, runId: number): void {
  if (db.prepare("SELECT 1 FROM outing WHERE run_id = ? AND (confirmed = 1 OR source = 'you')").get(runId)) return;
  const points = db.prepare('SELECT s.id, p.taken, p.lat, p.lon FROM run_shot r JOIN shot s ON s.id = r.shot_id JOIN photo p ON p.id = s.lead_id WHERE r.run_id = ? ORDER BY r.position').all(runId) as { id: number; taken: number | null; lat: number | null; lon: number | null }[];
  db.transaction(() => {
    db.prepare('DELETE FROM outing WHERE run_id = ?').run(runId);
    for (const o of findOutings(points)) db.prepare('INSERT INTO outing (run_id, start_shot, source, why, maybe_same_as) VALUES (?,?,?,?,?)').run(runId, o.ids[0], o.source, o.why, o.maybeSameAs);
  })();
}
