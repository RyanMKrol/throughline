import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { config, paths } from './config.ts';

export type Db = Database.Database;

export function openDb(file = paths.db()): Db {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  const before = !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'film_kept'").get() && !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'film_aside'").get();
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  if (!db.prepare("SELECT 1 FROM pragma_table_info('film_queue') WHERE name = 'looks'").get()) db.exec("ALTER TABLE film_queue ADD COLUMN looks TEXT NOT NULL DEFAULT '[]'"); // from before it held whole albums
  if (!db.prepare("SELECT 1 FROM pragma_table_info('film_queue') WHERE name = 'place'").get()) db.exec('ALTER TABLE film_queue ADD COLUMN place INTEGER NOT NULL DEFAULT 0; ALTER TABLE film_queue ADD COLUMN togo INTEGER NOT NULL DEFAULT 0; UPDATE film_queue SET place = id'); // from before its order could be changed
  if ((db.prepare("SELECT COUNT(*) n FROM pragma_table_info('album_shot') WHERE pk > 0").get() as { n: number }).n === 1) // from when a photo could be in one album only
    db.transaction(() => db.exec('ALTER TABLE album_shot RENAME TO album_shot_old; CREATE TABLE album_shot (shot_id INTEGER NOT NULL REFERENCES shot(id), album_id INTEGER NOT NULL REFERENCES album(id), position INTEGER NOT NULL, PRIMARY KEY (album_id, shot_id)); INSERT INTO album_shot (shot_id, album_id, position) SELECT shot_id, album_id, position FROM album_shot_old; DROP TABLE album_shot_old')).immediate();
  if (!db.prepare("SELECT 1 FROM pragma_table_info('album') WHERE name = 'upload'").get()) db.exec("ALTER TABLE album ADD COLUMN upload INTEGER NOT NULL DEFAULT 0"); // from before you chose which albums to upload
  if (!db.prepare("SELECT 1 FROM pragma_table_info('album') WHERE name = 'shape'").get()) db.exec("ALTER TABLE album ADD COLUMN shape TEXT NOT NULL DEFAULT ''"); // from before albums were portrait or landscape
  if (!db.prepare("SELECT 1 FROM pragma_table_info('album') WHERE name = 'narrowed'").get()) carryOver(db);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('album') WHERE name = 'final'").get()) db.exec('ALTER TABLE album ADD COLUMN final INTEGER NOT NULL DEFAULT 0; UPDATE album SET final = upload'); // from before you finalized albums. One with a film waits for that, unless you chose it to upload
  if (!db.prepare("SELECT 1 FROM pragma_table_info('asked') WHERE name = 'album'").get()) db.exec('ALTER TABLE asked ADD COLUMN album INTEGER NOT NULL DEFAULT 0'); // from before Claude could look at one album again
  if (!db.prepare("SELECT 1 FROM pragma_table_info('asked') WHERE name = 'file'").get()) db.exec("ALTER TABLE asked ADD COLUMN file TEXT NOT NULL DEFAULT ''; ALTER TABLE asked ADD COLUMN less INTEGER NOT NULL DEFAULT 0"); // from before a trip could be brought back
  if (!db.prepare("SELECT 1 FROM pragma_table_info('review') WHERE name = 'picks'").get()) db.exec("ALTER TABLE review ADD COLUMN picks TEXT NOT NULL DEFAULT '{}'"); // from before an idea could be answered with another photo
  if (!db.prepare("SELECT 1 FROM pragma_table_info('photo') WHERE name = 'lens'").get()) db.exec('ALTER TABLE photo ADD COLUMN lens TEXT'); // from before posts listed the lenses. Read from the originals when a post is drafted
  db.exec('DROP TABLE IF EXISTS album_removed'); // from before albums started empty; it would block putting an album back
  if (before) recall(db);
  return db;
}

/**
 * From before films you took off a shortlist were remembered. Their pictures are still there: a film that is on most of an album's photos,
 * leaving out the photos every film was tried on, was made for the whole album, so you had shortlisted it.
 */
function recall(db: Db): void {
  db.transaction(() => db.exec(`WITH few AS (SELECT s.id shot, s.lead_id photo FROM shot s WHERE s.id NOT IN (SELECT shot_id FROM film_photo)
      AND (SELECT COUNT(*) FROM film_render r WHERE r.photo_id = s.lead_id) BETWEEN 1 AND (SELECT COUNT(*) FROM look) / 4),
    mine AS (SELECT a.proposal_id, f.photo FROM album a JOIN album_shot x ON x.album_id = a.id JOIN few f ON f.shot = x.shot_id)
    INSERT OR IGNORE INTO film_aside (proposal_id, look_id, at) SELECT m.proposal_id, l.id, 0 FROM mine m JOIN film_render r ON r.photo_id = m.photo AND r.problem = '' JOIN look l ON l.id = r.look_id
      WHERE NOT EXISTS (SELECT 1 FROM film_kept k WHERE k.proposal_id = m.proposal_id AND k.look_id = l.id)
      GROUP BY m.proposal_id, l.id HAVING COUNT(*) * 2 > (SELECT COUNT(*) FROM mine n WHERE n.proposal_id = m.proposal_id)`)).immediate();
}

/**
 * From before albums were narrowed down. One you had already taken on to its films is done with that, at the size it has.
 * film_photo has rows once films go on three photos of its own.
 */
function carryOver(db: Db): void {
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM pragma_table_info('album') WHERE name = 'narrowed'").get()) return; // another process was first
    db.exec(`ALTER TABLE album ADD COLUMN target INTEGER NOT NULL DEFAULT 0; ALTER TABLE album ADD COLUMN narrowed INTEGER NOT NULL DEFAULT 0;
      UPDATE album SET narrowed = 1, target = (SELECT COUNT(*) FROM album_shot x WHERE x.album_id = album.id) WHERE id IN (SELECT album_id FROM album_shot)
        AND (film <> '' OR proposal_id IN (SELECT proposal_id FROM film_kept UNION SELECT proposal_id FROM film_queue UNION SELECT proposal_id FROM film_photo))`);
  }).immediate();
}

export interface Run { id: number; name: string; folder: string; created: string; stages: string }
export interface Facts { sharp: number; blown: number; black: number; light: number; contrast: number; colour: number; warmth: number }
export interface Note {
  subject: string; description: string; place_guess: string; scene_label: string; composition: string;
  light: string; what_is_interesting: string; problems: string; clear_failure: boolean; interest: number; craft: number;
}
export type Tier = 'YES' | 'LIKELY YES' | 'MAYBE' | 'POSSIBLE' | 'NO' | 'UNLIKELY' | 'UNKNOWN';
export interface Shot {
  id: number; lead: string; name: string; taken: number | null; lat: number | null; lon: number | null;
  width: number; height: number; facts: Facts; note: Note | null; scene: string | null;
  mark: 'yes' | 'maybe' | 'no' | null; predicted: number | null; tier: Tier;
}

export function tierOf(mark: string | null, predicted: number | null): Tier {
  if (mark) return ({ yes: 'YES', maybe: 'MAYBE', no: 'NO' } as const)[mark as 'yes' | 'maybe' | 'no'];
  if (predicted === null) return 'UNKNOWN';
  return predicted >= config.taste.likelyYes ? 'LIKELY YES' : predicted >= config.taste.possible ? 'POSSIBLE' : 'UNLIKELY';
}

const SHOT_SQL = `SELECT s.id, s.lead_id AS lead, p.name, p.taken, p.lat, p.lon, p.width, p.height, p.facts, s.note, s.scene, t.mark, t.predicted
  FROM shot s JOIN photo p ON p.id = s.lead_id LEFT JOIN taste t ON t.shot_id = s.id`;
const toShot = (r: any): Shot => ({ ...r, facts: JSON.parse(r.facts), note: r.note ? JSON.parse(r.note) : null, tier: tierOf(r.mark, r.predicted) });

export const runShots = (db: Db, runId: number): Shot[] =>
  db.prepare(`${SHOT_SQL} JOIN run_shot rs ON rs.shot_id = s.id WHERE rs.run_id = ? ORDER BY rs.position`).all(runId).map(toShot);

/** Marks from other trips, newest first: extra examples of your taste. */
export const otherMarks = (db: Db, runId: number, limit: number): Shot[] =>
  db.prepare(`${SHOT_SQL} WHERE t.mark IS NOT NULL AND s.id NOT IN (SELECT shot_id FROM run_shot WHERE run_id = ?) ORDER BY s.id DESC LIMIT ?`).all(runId, limit).map(toShot);

export function getRun(db: Db, which?: string): Run {
  const row = (which
    ? db.prepare('SELECT * FROM run WHERE name = ? OR CAST(id AS TEXT) = ? ORDER BY CAST(id AS TEXT) = ? DESC, id DESC').get(which, which, which)
    : db.prepare('SELECT * FROM run ORDER BY id DESC').get()) as Run | undefined;
  if (!row) throw new Error(which ? `No trip called "${which}". Run "status" to see them.` : 'No trips yet. Start with: npm run albums -- prepare <folder> --go');
  return row;
}

/** The highest number a trip or album has had. Resetting a trip frees its numbers, and a new one with an old number would be taken for it, by an open page or a copied folder. */
export function usedId(db: Db, table: 'run' | 'album'): number {
  const key = `used-${table}`, { n } = db.prepare(`SELECT MAX(COALESCE((SELECT MAX(id) FROM ${table}), 0), COALESCE((SELECT CAST(value AS INTEGER) FROM meta WHERE key = ?), 0)) n`).get(key) as { n: number };
  db.prepare('INSERT INTO meta (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(n));
  return n;
}

export function finishStage(db: Db, runId: number, stage: string, info: Record<string, unknown> = {}): void {
  const s = JSON.parse((db.prepare('SELECT stages FROM run WHERE id = ?').get(runId) as Run).stages);
  s[stage] = { at: new Date().toISOString(), ...info };
  db.prepare('UPDATE run SET stages = ? WHERE id = ?').run(JSON.stringify(s), runId);
}
export const stagesDone = (run: Run): Record<string, { at: string }> => JSON.parse(run.stages);
