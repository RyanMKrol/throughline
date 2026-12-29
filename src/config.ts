import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Everything the tool keeps where you can see it. Each trip has a folder here, with its `Originals` and its `Albums`. */
const folder = process.env.ALBUMS_FOLDER ?? join(homedir(), 'Pictures', 'Throughline');
/** Before that folder, the albums and the previews catalog were each in Pictures by themselves. */
const before = { albums: process.env.ALBUMS_OLD_ALBUMS ?? join(homedir(), 'Pictures', 'Photo albums'), lightroom: join(homedir(), 'Pictures', 'Album film previews') };
const CATALOG = 'Album film previews.lrcat';

/**
 * Every tunable number lives here. The ones marked "trial" were measured on the
 * first real holiday (600 photos); the rest are starting points.
 */
export const config = {
  /** App data: database, small copies, Claude's replies and logs. Outside the repo and any synced folder. */
  home: process.env.ALBUMS_HOME ?? join(homedir(), 'Library', 'Application Support', 'photo-album-picker'),
  folder,
  oldAlbums: before.albums, // copied albums that are still here stay in use
  port: Number(process.env.ALBUMS_PORT ?? 4850),
  /** One more address the pages answer at, such as a private one from Tailscale. It has to pass requests on to the port above. */
  address: process.env.ALBUMS_ADDRESS ?? '',
  updateGapMs: 600_000, // while Lightroom works, an update restarts the pages this long after the last start at the earliest
  claudeBin: process.env.ALBUMS_CLAUDE_BIN ?? 'claude',

  prepare: {
    previewPx: 1620,
    maxUnreadable: 0.1, // more than this share unreadable stops the run
    workers: 4,
  },
  group: {
    windowSecs: 300, // trial: only compare photos taken within 5 minutes
    lookAhead: 12,
    minInliers: 20,
    minOverlap: 0.6,
    minHalf: 0.5, // a photo joins a group when it matches at least half of it
  },
  outings: {
    gapMinutes: 45, // trial: 16 outings, 1 mixed. 2 to 3 hours gave 14 outings, 2 mixed
    splitKm: 1, // an outing spread wider than this is split at its biggest jump
    minJumpKm: 0.5,
    samePlaceKm: 0.6, // outings this close are suggested as the same place
  },
  gazetteer: {
    from: process.env.ALBUMS_PLACES_FROM ?? 'https://download.geonames.org/export/dump',
    nearKm: 1.5, // names further from an outing than this aren't offered before you type
    meantKm: 5, // a name you typed is only questioned when one spelled almost the same is this close
    offer: 5,
  },
  claude: {
    // Aliases, so the tool follows the newest model of each kind.
    strong: process.env.ALBUMS_MODEL ?? 'opus',
    parallel: 6,
    timeoutMs: 15 * 60_000,
    // Above about 24 MB Claude silently drops the first photos. Stay well under.
    maxImageBytes: 15_000_000,
    retries: 3,
    retryWaitMs: 5_000,
  },
  chat: {
    looks: 2, // times Claude may ask to see more before it has to answer
    films: 12, // films it can see at once, each on the photos the album compares films on
    photos: 40, // photos it can see at once
    remember: 24, // messages it is given back, so a long chat doesn't get slower and slower
    longest: 2_000, // characters in one question
    timeoutMs: 180_000, // nobody waits longer than this for a reply
  },
  post: {
    photos: 30, // photos of an album Claude sees when it writes about it
    timeoutMs: 180_000,
  },
  taste: {
    markTarget: 126,
    likelyYes: 70, // trial: 80 and up was right 19 times in 20
    possible: 52,
    minMarks: 30,
  },
  albums: {
    min: 5,
    max: 20, // Instagram's limit. The most you can aim for; an album may still hold more, after a warning
    target: 10, // photos to narrow an album down to, until you set a size yourself
    gate: 7, // both "obvious without a title" and "variety" must reach this
    poolMax: 250, // most photos shown to Claude at once
    blindRuns: 3,
    fitStrong: 7, // photos this close to a theme are shown first
    fitLoose: 5, // from here up they are behind "Show more"; below, only in "All other photos"
    gatherBatch: 120,
    ownFirst: 3, // ideas of your own before a new trip shows Claude's themes
    sharedIdea: 0.5, // your idea and one of Claude's are close when this much of its examples fit yours
    examples: 6, // photos shown with a theme you wrote yourself
    standoutFit: 9, // from here up a photo that Claude expects you to like can be marked as a standout
    standouts: 12, // at most this many in an album, so the mark keeps meaning something
    mergeOverlap: 0.6, // two suggestions sharing this much are one idea. 0.7 let two albums with the same title through
  },
  tips: {
    // The films Claude would have you look at, which you see on the way to your whole album.
    minFilms: 30, // with fewer you have seen them all
    films: 60, // most films Claude is shown. Each stands for the ones that look like it
    perSheet: 12, // films in one picture
    twin: 0.02, // films closer than this in OKLab look the same
    ask: 12, // how many Claude may name, so that some are left once those you have are taken out
    gate: 8, // how much a film has to be worth, out of 10
    show: 3,
  },
  review: {
    // The last look, once your albums are finalized.
    album: 30, // photos of an album Claude is shown
    beside: 36, // photos left out of it that are shown too, those from places it doesn't have first
    perPlace: 3, // and how many of those come from one place
    ask: 24, // more of the left out ones that Claude may ask to see, once it has read about all of them
    ideas: 5, // for one album
    more: 8, // others Claude may ask for in the film, when nothing it saw holds up in it
    words: 150, // and how many it can pick those from, in words
    alike: { least: 0.18, most: 24 }, // photos shown under "More like this", and how alike they have to be
    same: 0.6, // from here on two photos are of the same thing
    frames: 4, // other frames of one photo that are held against it
    others: 3, // and other photos of the same thing, by how alike their notes are
    akin: 0.45,
    near: 0.25, // the same for what a photo to cut is held against, when Claude didn't say
    next: 2, // and how many of those are shown beside it
    versions: 40, // all of those for one album
    better: 4, // how many better versions it may suggest
    unused: 90, // liked photos in no album, shown with all the albums together
    gate: 7, // how much an idea has to be worth, out of 10
  },
  lightroom: {
    app: 'Adobe Lightroom Classic',
    /** The plug-in works only in a catalog of this name, so it can never touch your own. */
    catalog: CATALOG,
    standFrom: 8, // an empty album's previews go on three of this many photos that fit its theme best
    settleMs: 60_000, // how long after you last chose a photo its previews are made in the background
    keepMs: 8_000, // how long after you last shortlisted a film your shortlist goes on the whole album, so that a run of them is made in one go
    /** Where that catalog is. One set up before there was a Throughline folder is used where it is, until you move it. */
    get folder(): string {
      const now = join(folder, 'Album film previews');
      return process.env.ALBUMS_LIGHTROOM ?? (!existsSync(join(now, CATALOG)) && existsSync(join(before.lightroom, CATALOG)) ? before.lightroom : now);
    },
    pack: /\bRNI\b/i, // which installed profiles are the films
    packFolders: process.env.ALBUMS_PACK_FOLDERS?.split(':') ?? [
      ...['CameraRaw', 'Lightroom', 'Lightroom CC'].map((x) => join(homedir(), 'Library', 'Application Support', 'Adobe', x)),
      '/Library/Application Support/Adobe/CameraRaw',
    ],
    photos: 3,
    px: 1620, // long edge of a preview
    openMs: 180_000, // how long Lightroom may take to open and answer
    batch: 16, // photos sent to Lightroom at a time. More is hardly quicker, and a stop loses the group under way. At 32, a busy Mac could take longer than stallMs over one
    photoSecs: 6, // getting one photo ready, until this Mac has done enough to know better
    rawBytes: 1.2e6, // about what a photo's small raw copy takes
    stallMs: 180_000, // no new picture for this long means something is wrong
    pollMs: 1_000,
    clearMs: 60_000, // how long clearing up may take
    spareBytes: 3e9, // disk space to leave free, over what a run needs. Lightroom keeps caches of its own
    aliveMs: 20_000, // the plug-in says it is there every few seconds
  },
} as const;

export const paths = {
  db: () => join(config.home, 'albums.sqlite'),
  previews: () => join(config.home, 'previews'),
  copies: () => join(config.home, 'copies'),
  calls: () => join(config.home, 'claude-calls'),
  chats: () => join(config.home, 'chats'), // Claude's raw replies in the chat, a folder for each trip, so a reset can take them
  logs: () => join(config.home, 'logs'),
  films: () => join(config.home, 'films'),
  placeList: () => join(config.home, 'places.sqlite'), // names from GeoNames, shared by every trip
  raw: () => join(config.home, 'raw'), // small raw copies, ready for films
};
