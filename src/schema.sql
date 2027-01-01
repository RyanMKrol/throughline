-- One picture. Usually one file; a RAW+JPEG pair is one photo with two files.
CREATE TABLE IF NOT EXISTS photo (
  id TEXT PRIMARY KEY,            -- fingerprint of the file that was analysed
  name TEXT NOT NULL,             -- file name without its extension
  taken REAL,                     -- seconds on the camera's own clock; null when unknown
  lat REAL, lon REAL,             -- never leaves this Mac
  width INTEGER NOT NULL, height INTEGER NOT NULL,
  facts TEXT NOT NULL,            -- measured light, colour and sharpness (JSON)
  lens TEXT                       -- as the camera names it. '' when it doesn't say, null when it hasn't been looked up
);
CREATE TABLE IF NOT EXISTS photo_file (
  fingerprint TEXT PRIMARY KEY,
  photo_id TEXT NOT NULL REFERENCES photo(id),
  path TEXT NOT NULL,             -- last known place; follows renames and moves
  bytes INTEGER NOT NULL
);
-- One or more near-identical photos. The unit Claude sees and albums hold.
CREATE TABLE IF NOT EXISTS shot (
  id INTEGER PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES photo(id),
  lead_by TEXT NOT NULL DEFAULT 'measured' CHECK (lead_by IN ('measured','claude','you')),
  note TEXT,                      -- Claude's catalogue note (JSON)
  scene TEXT                      -- shots of the same real-world subject share this
);
CREATE TABLE IF NOT EXISTS shot_photo (
  photo_id TEXT PRIMARY KEY REFERENCES photo(id),   -- a photo is in one shot only
  shot_id INTEGER NOT NULL REFERENCES shot(id)
);
CREATE TABLE IF NOT EXISTS run (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL, folder TEXT NOT NULL,
  created TEXT NOT NULL DEFAULT (datetime('now')),
  stages TEXT NOT NULL DEFAULT '{}'                  -- finished stages and when (JSON)
);
CREATE TABLE IF NOT EXISTS run_shot (
  run_id INTEGER NOT NULL REFERENCES run(id),
  shot_id INTEGER NOT NULL REFERENCES shot(id),
  position INTEGER NOT NULL,      -- by capture time
  PRIMARY KEY (run_id, shot_id)
);
-- A stretch of photos with no long gap, tied to one place. It runs from start_shot to the next outing's start.
CREATE TABLE IF NOT EXISTS outing (
  run_id INTEGER NOT NULL REFERENCES run(id),
  start_shot INTEGER NOT NULL REFERENCES shot(id),
  name TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'time' CHECK (source IN ('time','gps','claude','you')),
  why TEXT NOT NULL DEFAULT '',
  sure INTEGER NOT NULL DEFAULT 0,
  confirmed INTEGER NOT NULL DEFAULT 0,
  same_as INTEGER,                -- start_shot of an earlier outing at the same place
  maybe_same_as INTEGER,          -- a suggestion from GPS, for you to accept
  PRIMARY KEY (run_id, start_shot)
);
CREATE TABLE IF NOT EXISTS taste (
  shot_id INTEGER PRIMARY KEY REFERENCES shot(id),
  mark TEXT CHECK (mark IN ('yes','maybe','no')),
  predicted INTEGER,              -- chance of a yes, 0 to 100
  reason TEXT
);
-- A theme Claude suggested, with example photos. Never changes after it is saved.
CREATE TABLE IF NOT EXISTS proposal (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES run(id),
  title TEXT NOT NULL, axis TEXT NOT NULL,
  passed INTEGER NOT NULL,        -- 1 when it passed both gates
  rank REAL NOT NULL,
  detail TEXT NOT NULL            -- what stays the same, what changes, scores, films, fixes (JSON)
);
CREATE TABLE IF NOT EXISTS proposal_shot (
  proposal_id INTEGER NOT NULL REFERENCES proposal(id),
  shot_id INTEGER NOT NULL REFERENCES shot(id),
  role TEXT NOT NULL CHECK (role IN ('member','spare')),
  position INTEGER NOT NULL,
  PRIMARY KEY (proposal_id, shot_id)
);
-- A way you asked Claude to look for more themes. found is how many came of it, or null while it is still to do.
CREATE TABLE IF NOT EXISTS direction (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES run(id),
  text TEXT NOT NULL, found INTEGER
);
-- A theme you picked. It starts empty, and holds only the photos you choose.
CREATE TABLE IF NOT EXISTS album (
  id INTEGER PRIMARY KEY,
  proposal_id INTEGER NOT NULL UNIQUE REFERENCES proposal(id),
  title TEXT NOT NULL,
  film TEXT NOT NULL DEFAULT '',
  shape TEXT NOT NULL DEFAULT '',     -- portrait or landscape, once you say which
  upload INTEGER NOT NULL DEFAULT 0,  -- no longer used: from when you chose which albums to upload. Steps to undo from then still hold it
  final INTEGER NOT NULL DEFAULT 0,   -- 1 once you finalize it, which needs photos and a film
  target INTEGER NOT NULL DEFAULT 0,  -- how many photos you want it to end up with. 0 is the size you last set for any album
  narrowed INTEGER NOT NULL DEFAULT 0 -- 1 once you say these are the photos. Until then they are candidates, and there can be more than fit a post
);
CREATE TABLE IF NOT EXISTS album_shot (
  shot_id INTEGER NOT NULL REFERENCES shot(id),   -- a photo can be in any number of albums
  album_id INTEGER NOT NULL REFERENCES album(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (album_id, shot_id)
);
-- Candidates you cut while narrowing an album down, in the order you cut them, so they are easy to find again. A photo is in the album or here, never both.
CREATE TABLE IF NOT EXISTS album_cut (
  shot_id INTEGER NOT NULL REFERENCES shot(id),
  album_id INTEGER NOT NULL REFERENCES album(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (album_id, shot_id)
);
-- Where a photo's crop sits in an album, once you move it: 0 is the left or the top, 1 the right or the bottom. The photo need not be chosen yet.
CREATE TABLE IF NOT EXISTS album_crop (
  shot_id INTEGER NOT NULL REFERENCES shot(id),
  album_id INTEGER NOT NULL REFERENCES album(id),
  at REAL NOT NULL,
  PRIMARY KEY (album_id, shot_id)
);
-- Every photo Claude found that could fit a picked theme.
CREATE TABLE IF NOT EXISTS gathered (
  proposal_id INTEGER PRIMARY KEY REFERENCES proposal(id),
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS fit (
  proposal_id INTEGER NOT NULL REFERENCES proposal(id),
  shot_id INTEGER NOT NULL REFERENCES shot(id),
  score INTEGER NOT NULL,         -- how well it fits, 0 to 10
  PRIMARY KEY (proposal_id, shot_id)
);
-- What you thought of a suggestion. The measure of whether suggestions are any good.
CREATE TABLE IF NOT EXISTS verdict (
  proposal_id INTEGER PRIMARY KEY REFERENCES proposal(id),
  verdict TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT ''
);
-- Every picker action, with the albums as they stood before it, so the latest can be undone.
CREATE TABLE IF NOT EXISTS event (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  action TEXT NOT NULL, detail TEXT NOT NULL,
  before TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0
);
-- The films found in the Lightroom pack on this Mac. Names only: their settings are read from the pack each time.
CREATE TABLE IF NOT EXISTS look (id TEXT PRIMARY KEY, name TEXT NOT NULL, grp TEXT NOT NULL, position INTEGER NOT NULL);
-- The brightness every film of a photo starts from, so that films differ only by the film.
CREATE TABLE IF NOT EXISTS film_base (photo_id TEXT PRIMARY KEY REFERENCES photo(id), base TEXT NOT NULL);
-- Trips whose photos are all being made ready for films in the background. "on" is 0 once you pause it. problem says why it stopped.
CREATE TABLE IF NOT EXISTS film_ready (run_id INTEGER PRIMARY KEY REFERENCES run(id) ON DELETE CASCADE, "on" INTEGER NOT NULL DEFAULT 1, problem TEXT NOT NULL DEFAULT '');
-- Photos Lightroom couldn't make ready. The background leaves them; asking for film previews tries again.
CREATE TABLE IF NOT EXISTS film_unready (photo_id TEXT PRIMARY KEY REFERENCES photo(id), problem TEXT NOT NULL);
-- A photo with a film on it, made by Lightroom. The picture is films/<photo>/<look>.jpg. problem is set when it didn't work.
CREATE TABLE IF NOT EXISTS film_render (
  photo_id TEXT NOT NULL REFERENCES photo(id), look_id TEXT NOT NULL,
  problem TEXT NOT NULL DEFAULT '', PRIMARY KEY (photo_id, look_id)
);
-- The photos you chose to preview films on, and the films you are considering. Kept by theme, so undo can't lose them.
CREATE TABLE IF NOT EXISTS film_photo (
  proposal_id INTEGER NOT NULL REFERENCES proposal(id), shot_id INTEGER NOT NULL REFERENCES shot(id), position INTEGER NOT NULL,
  PRIMARY KEY (proposal_id, shot_id)
);
CREATE TABLE IF NOT EXISTS film_kept (proposal_id INTEGER NOT NULL REFERENCES proposal(id), look_id TEXT NOT NULL, PRIMARY KEY (proposal_id, look_id));
-- Films you took off that shortlist, or had as the album's film before another. They stay at hand, and nothing new is made for them. The latest has the highest "at".
CREATE TABLE IF NOT EXISTS film_aside (proposal_id INTEGER NOT NULL REFERENCES proposal(id), look_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (proposal_id, look_id));
-- Albums waiting for their film previews, first come first served. The one being made stays here until it ends, so a restart picks it up again.
-- problem says why an album stopped. It then waits for you, and the ones behind it carry on.
CREATE TABLE IF NOT EXISTS film_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proposal_id INTEGER NOT NULL REFERENCES proposal(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'three' CHECK (kind IN ('three','whole')), -- every film on three photos, or a few films on the whole album
  looks TEXT NOT NULL DEFAULT '[]',     -- those few films
  problem TEXT NOT NULL DEFAULT '', logs TEXT NOT NULL DEFAULT '',
  place INTEGER NOT NULL DEFAULT 0,     -- its turn, lowest first. The one being made keeps its place until it ends
  togo INTEGER NOT NULL DEFAULT 0,      -- pictures still to make when another album was put ahead of it
  UNIQUE (proposal_id, kind)
);
-- Picked themes and their film previews made before you ask. stand is the photos that stand in while the album has fewer than three.
-- off is 1 once you stopped it. problem says why it stopped by itself. Either way it is left until you ask.
CREATE TABLE IF NOT EXISTS film_early (
  proposal_id INTEGER PRIMARY KEY REFERENCES proposal(id) ON DELETE CASCADE,
  stand TEXT NOT NULL DEFAULT '[]', off INTEGER NOT NULL DEFAULT 0, problem TEXT NOT NULL DEFAULT '', logs TEXT NOT NULL DEFAULT ''
);
-- The films Claude would have you look at for an album (JSON), judged on these photos. shown is what you were shown, once you were.
CREATE TABLE IF NOT EXISTS film_tip (
  proposal_id INTEGER PRIMARY KEY REFERENCES proposal(id) ON DELETE CASCADE,
  photos TEXT NOT NULL, picks TEXT NOT NULL DEFAULT '[]', shown TEXT NOT NULL DEFAULT ''
);
-- The post drafted for an album. text is yours to change. openings, at and shots are left from when Claude wrote the first lines: openings tells those apart from your own words, once.
-- stats are the lines about film, lens, place and date as they were put in (JSON), so that those you didn't touch can follow the album.
CREATE TABLE IF NOT EXISTS post (
  proposal_id INTEGER PRIMARY KEY REFERENCES proposal(id) ON DELETE CASCADE,
  text TEXT NOT NULL, stats TEXT NOT NULL, openings TEXT NOT NULL, at INTEGER NOT NULL DEFAULT 0, shots TEXT NOT NULL
);
-- Steps you asked for while something else was running in Claude's lane, in the order you asked. A new trip has no run_id yet.
-- problem says why one could not start when its turn came. It then waits for you. album is the theme's number when it is for one album, and 0 otherwise.
CREATE TABLE IF NOT EXISTS asked (
  id INTEGER PRIMARY KEY AUTOINCREMENT, step TEXT NOT NULL, run_id INTEGER REFERENCES run(id) ON DELETE CASCADE,
  name TEXT NOT NULL, folder TEXT NOT NULL DEFAULT '', problem TEXT NOT NULL DEFAULT '', album INTEGER NOT NULL DEFAULT 0,
  file TEXT NOT NULL DEFAULT '', less INTEGER NOT NULL DEFAULT 0  -- the backup to bring a trip back from, and 1 when that may go without photos that aren't there
);
-- What you and Claude said in the chat about a trip. spot is what you were looking at (JSON), show the films, photos and albums that go with an answer (JSON).
-- problem says why a question got no answer. gone is 1 after "Start over", until the next time, so that can be undone.
CREATE TABLE IF NOT EXISTS chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL REFERENCES run(id) ON DELETE CASCADE,
  who TEXT NOT NULL CHECK (who IN ('you','claude')), text TEXT NOT NULL,
  spot TEXT NOT NULL DEFAULT '{}', show TEXT NOT NULL DEFAULT '{}', problem TEXT NOT NULL DEFAULT '', gone INTEGER NOT NULL DEFAULT 0
);
-- Claude's last look at a trip's finalized albums. seen is how each of them stood (JSON), result what Claude had to say (JSON).
-- off is the ideas you turned down (JSON), kept when Claude looks again. done is 1 once you went on to your posts.
-- picks is the photo you took in place of the one an idea had, by the idea's key (JSON).
CREATE TABLE IF NOT EXISTS review (
  run_id INTEGER PRIMARY KEY REFERENCES run(id) ON DELETE CASCADE,
  seen TEXT NOT NULL, result TEXT NOT NULL, off TEXT NOT NULL DEFAULT '[]', done INTEGER NOT NULL DEFAULT 0, picks TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
