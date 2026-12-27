import { config } from './config.ts';
import { getRun, runShots, type Db } from './db.ts';
import type { Job, Jobs } from './jobs.ts';
import { askedShots, filmShots, setFilmPhotos } from './previews.ts';
import { Refused } from './refused.ts';

export type Kind = 'three' | 'whole';
export interface Queued { id: number; album: number; kind: Kind; looks: string[]; title: string; trip: number; problem: string; logs: string; togo: number; photos: number } // album is the theme's number; photos is how many it goes on; togo is how many films, or pictures of a whole album, were left when another went ahead of it

/**
 * The film previews you asked for, one album after another. Lightroom can only do one thing at a time, so these go before
 * its background work: previews made early (`early.ts`), then getting photos ready (`ready.ts`).
 */
export class FilmQueue {
  /** Why Lightroom could not be opened. That would stop every album, so the queue waits instead of failing them all. */
  held = '';
  private stopping = false;
  /** The one being made stops so that another can go first, and stays in the queue. */
  private yielding = false;
  constructor(private db: Db, private jobs: Jobs) {}

  /** What is in the queue. An album you have since removed is left out. */
  list(): Queued[] {
    return (this.db.prepare('SELECT q.id, q.kind, q.looks, q.proposal_id album, p.title, p.run_id trip, q.problem, q.logs, q.togo, (SELECT COUNT(*) FROM album_shot x WHERE x.album_id = a.id) photos FROM film_queue q JOIN proposal p ON p.id = q.proposal_id JOIN album a ON a.proposal_id = p.id ORDER BY q.place, q.id').all() as (Queued & { looks: string })[]).map((q) => ({ ...q, looks: JSON.parse(q.looks) as string[], photos: q.kind === 'three' ? config.lightroom.photos : q.photos }));
  }
  get state() { return { items: this.list(), held: this.held, yielding: this.yielding }; }

  /**
   * Puts an album at the end, for every film on its three photos.
   * The three are the ones it has now: adding to the album later doesn't change them. Asking again after a problem tries again.
   */
  add(trip: number, album: number, chosen: number[]): void {
    const kind: Kind = 'three';
    this.db.transaction(() => {
      const three = filmShots(this.db, album, chosen, new Map(runShots(this.db, trip).map((s) => [s.id, s])));
      if (three.every((s) => chosen.includes(s))) setFilmPhotos(this.db, album, chosen, three); // one you cut a moment ago keeps its place until you are done narrowing down
      this.db.prepare("DELETE FROM film_queue WHERE proposal_id = ? AND kind = ? AND problem <> ''").run(album, kind);
      this.db.prepare('INSERT INTO film_queue (proposal_id, kind, looks, place) VALUES (?,?,?, (SELECT COALESCE(MAX(place), 0) + 1 FROM film_queue)) ON CONFLICT DO UPDATE SET looks = excluded.looks').run(album, kind, '[]');
    })();
    // It is being made on other photos: that run stops, keeps its pictures, and starts again on these.
    const now = this.jobs.current;
    if (this.making(album, kind) && !now!.early && this.shots(trip, album).some((s) => chosen.includes(s) && !now!.shots?.includes(s))) { this.yielding = true; return this.jobs.stop(); }
    this.go();
  }
  /**
   * Puts these films on the whole album, ahead of any album still waiting for its three photos: that is a minute or two of work against
   * several, and it is what you look at next. An album being made on its three photos makes way, and carries on straight after, unless
   * they are this album's own: you are looking at those. `first` is for when you are waiting for the whole album right now: then those make way too.
   * Whole albums are made in the order you asked for them. A later one never goes ahead of an earlier one: only you change that, with `move`.
   */
  whole(album: number, looks: string[], first = false): void {
    const list = this.list(), live = list.find((x) => this.making(x.album, x.kind)), old = list.find((x) => x.album === album && x.kind === 'whole');
    if (old && old === live) return void this.db.prepare('UPDATE film_queue SET looks = ? WHERE id = ?').run(JSON.stringify(looks), old.id); // what this run lacks is made straight after it (`ended`)
    const waits = !!old && !old.problem, yields = live?.kind === 'three' && (first || (!waits && live.album !== album));
    this.db.transaction(() => {
      this.db.prepare("INSERT INTO film_queue (proposal_id, kind, looks) VALUES (?,'whole',?) ON CONFLICT DO UPDATE SET looks = excluded.looks, problem = '', logs = ''").run(album, JSON.stringify(looks));
      if (waits && !yields) return; // it keeps its turn
      const now = this.list(), mine = now.find((x) => x.album === album && x.kind === 'whole')!, turns = now.filter((x) => !x.problem && (waits || x !== mine) && x.id !== live?.id);
      if (!waits) turns.splice(turns.findLastIndex((x) => x.kind === 'whole') + 1, 0, mine);
      if (live) turns.splice(yields ? turns.indexOf(mine) + 1 : 0, 0, now.find((x) => x.id === live.id)!);
      this.order([...turns, ...now.filter((x) => x.problem)]);
    })();
    if (yields) { this.yielding = true; this.jobs.stop(); } else if (first) this.go(); else this.next();
  }
  /** Stops the one being made without taking it off, so that it can start again on something else. */
  again(): void { this.yielding = true; this.jobs.stop(); }
  private order(list: Queued[]): void { const put = this.db.prepare('UPDATE film_queue SET place = ? WHERE id = ?'); list.forEach((x, i) => put.run(i + 1, x.id)); }
  /** Takes out a whole album nobody wants any more. */
  drop(album: number): void { if (!this.making(album, 'whole')) this.db.prepare("DELETE FROM film_queue WHERE proposal_id = ? AND kind = 'whole'").run(album); }
  /** A whole album that ended without all its pictures. It is shown here with why, and waits for you. */
  failed(album: number, looks: string[], problem: string, logs: string): void {
    this.db.prepare("INSERT INTO film_queue (proposal_id, kind, looks, place, problem, logs) VALUES (?,'whole',?, (SELECT COALESCE(MAX(place), 0) + 1 FROM film_queue), ?, ?) ON CONFLICT DO UPDATE SET problem = excluded.problem, logs = excluded.logs").run(album, JSON.stringify(looks), problem, logs);
  }
  remove(id: number): void {
    const q = this.list().find((x) => x.id === id);
    if (q && this.making(q.album, q.kind)) throw new Refused('Its previews are being made. Stop them instead.');
    this.db.prepare('DELETE FROM film_queue WHERE id = ?').run(id);
  }
  /** Changes whose turn is next. `now` also goes ahead of the one being made: that one stops, keeps its finished pictures, and carries on straight after. */
  move(id: number, to: 'up' | 'down' | 'now'): void {
    const list = this.list(), q = list.find((x) => x.id === id), live = list.find((x) => this.making(x.album, x.kind));
    if (!q || q.problem) throw new Refused('That is no longer waiting.');
    if (q === live) throw new Refused('It is already being made.');
    const turns = list.filter((x) => !x.problem && x !== live), at = turns.indexOf(q);
    turns.splice(at, 1); turns.splice(to === 'now' ? 0 : Math.max(0, at + (to === 'up' ? -1 : 1)), 0, q);
    const order = [...(to === 'now' || !live ? [] : [live]), ...turns]; if (to === 'now' && live) order.splice(1, 0, live);
    this.db.transaction(() => this.order([...order, ...list.filter((x) => x.problem)]))();
    if (to !== 'now') return;
    if (live) { this.yielding = true; this.jobs.stop(); } else this.go();
  }
  making(album: number, kind: Kind): boolean { const j = this.jobs.current; return this.jobs.busy && j?.step === 'films' && j.album === album && j.kind === kind; }

  /** Tries again after Lightroom could not be opened. */
  go(): void { this.held = ''; this.next(); }

  /** Starts the first album that is waiting, unless a step is running. It is called whenever one ends. */
  next(): void {
    if (this.held) return;
    const q = this.list().find((x) => !x.problem);
    const now = this.jobs.busy ? this.jobs.current : null;
    // Asked for while it is being made in the background: the same job goes on, and is yours now. One that also has photos standing in stops, so that your own go first.
    if (q && now?.early && q.album === now.album && q.kind === now.kind && this.onSame(q, now)) { now.early = false; now.before = true; return; }
    // Background work makes way. This runs again once it has.
    if (q && now && (now.step === 'ready' || now.early)) return this.jobs.stop();
    if (q && !this.jobs.busy) this.jobs.start({ step: 'films', trip: q.trip, name: getRun(this.db, String(q.trip)).name, album: q.album, title: q.title, kind: q.kind, looks: q.kind === 'whole' ? q.looks : undefined, shots: q.kind === 'three' ? this.shots(q.trip, q.album) : this.chosen(q.album) });
  }

  private onSame(q: Queued, job: Job): boolean { const want = this.shots(q.trip, q.album); return want.length === job.shots?.length && want.every((s) => job.shots!.includes(s)); }
  /** The photos an album you asked for is made on. */
  private shots(trip: number, album: number): number[] {
    return askedShots(this.db, album, this.chosen(album), new Map(runShots(this.db, trip).map((s) => [s.id, s])));
  }

  private chosen(album: number): number[] { return (this.db.prepare('SELECT shot_id FROM album_shot x JOIN album a ON a.id = x.album_id WHERE a.proposal_id = ? ORDER BY x.position').all(album) as { shot_id: number }[]).map((r) => r.shot_id); }

  /** Stops the previews being made. The queue then carries on, unless all of it is to stop. */
  stop(all: boolean): void {
    if (this.jobs.current?.step !== 'films') throw new Refused('No film previews are being made.');
    this.stopping = this.jobs.busy;
    if (all && this.jobs.busy) this.db.prepare("DELETE FROM film_queue WHERE problem = '' AND NOT (proposal_id = ? AND kind = ?)").run(this.jobs.current?.album ?? 0, this.jobs.current?.kind ?? '');
    this.jobs.stop();
  }

  /** Takes an album off once its previews end, or says why they stopped. */
  ended(job: Job): void {
    if (job.step !== 'films' || job.early) return;
    const stopped = this.stopping, yields = this.yielding && !stopped && job.state === 'interrupted'; this.stopping = this.yielding = false;
    if (yields) return void this.db.prepare('UPDATE film_queue SET togo = ? WHERE proposal_id = ? AND kind = ?').run(job.stage === 'put the films on the photos' ? Math.max(0, job.total - job.done) : 0, job.album, job.kind);
    // You put more films or photos on this album meanwhile. It keeps its turn for those, ahead of what you asked for later.
    const q = job.state === 'done' && !stopped && job.kind === 'whole' && this.list().find((x) => x.album === job.album && x.kind === 'whole');
    if (q && (q.looks.some((l) => !job.looks?.includes(l)) || this.chosen(q.album).some((s) => !job.shots?.includes(s)))) return void this.db.prepare('UPDATE film_queue SET togo = 0 WHERE id = ?').run(q.id);
    if (job.state === 'done' || stopped) this.db.prepare('DELETE FROM film_queue WHERE proposal_id = ? AND kind = ?').run(job.album, job.kind);
    else if (job.stage === 'open Lightroom') this.held = job.error || 'Lightroom could not be opened.';
    else this.db.prepare('UPDATE film_queue SET problem = ?, logs = ? WHERE proposal_id = ? AND kind = ?').run(job.error || 'It stopped before it finished.', job.logs, job.album, job.kind);
  }
}
