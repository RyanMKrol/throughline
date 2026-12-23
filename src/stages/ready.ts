import { getRun, type Db } from '../db.ts';
import type { Log } from '../log.ts';
import { readyOrder } from '../ready.ts';
import { config } from '../config.ts';
import { classic, clearUp, makeReady, original, roomFor, withLightroom, type FilmPhoto, type Lightroom } from './films.ts';

/** Gets every photo of the trip ready for films, a few at a time, and the other frames of near-identical photos after that. What you choose meanwhile moves to the front. Claude is not used. */
export async function ready(db: Db, log: Log, runId: number, lr: Lightroom = classic): Promise<void> {
  getRun(db, String(runId));
  const first = readyOrder(db, runId), all = (o: typeof first) => [...o.left, ...o.spares], total = all(first).length, gone = new Set<string>();
  log.event('ready-found', { photos: first.rows.length, left: first.left.length, spares: first.spares.length });
  if (!total) return;
  const short = await roomFor(total * config.lightroom.rawBytes);
  if (short) throw new Error(short);
  await withLightroom(log, lr, (send) => log.stage('get the photos ready', async (progress) => {
    for (;;) {
      const left = all(readyOrder(db, runId)), batch: FilmPhoto[] = [], began = Date.now();
      for (const r of left) {
        if (batch.length === config.lightroom.batch) break;
        if (gone.has(r.photo)) continue;
        const p = original(db, { photo: r.photo, base: r.base ? JSON.parse(r.base) as Record<string, number> : null, ready: false }, r.name);
        if ('missing' in p) { gone.add(r.photo); log.event('not-ready', { photo: r.name, why: `${p.missing} is missing` }); } else batch.push(p);
      }
      if (!batch.length) break;
      await makeReady(db, log, lr, send, batch, (done) => progress(total - left.length + done, total));
      // Hundreds of photos would pile up in its catalog otherwise. Trouble here isn't worth stopping for: the next one clears these too.
      await clearUp().catch((e: Error) => log.event('not-cleared', { why: e.message }));
      if (batch.length === config.lightroom.batch) db.prepare("INSERT INTO meta (key, value) VALUES ('ready-secs', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String((Date.now() - began) / 1000 / batch.length));
    }
  }));
  if (gone.size) throw new Error(`${gone.size} of the originals are missing. If you moved them, read the photos again.`);
}
