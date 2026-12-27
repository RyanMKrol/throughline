# Throughline

A local tool that turns a folder of holiday photos into Instagram album ideas. TypeScript run by `tsx`, SQLite, plain HTML pages, and Claude through `claude -p` on the owner's plan. README.md says how to use it. Update both files in the same change as the code they describe.

This repo is public. Never commit photos, run data, or anything from a real trip: places, dates, file names, marks or verdicts. That goes for tests, examples, screenshots and pull requests too. Nothing about the owner's Mac or accounts belongs here either. Leave links to Claude sessions and projects out of commits and pull requests.

The tool was first called photo-album-picker. The data folder, the login file, the plug-in's identifier and the marker in exported albums keep that name on purpose: changing them would lose people's trips or their setup.

## Layout

| Path | Job |
| --- | --- |
| `src/cli.ts` | Commands. Each shows a plan unless given `--go` |
| `src/config.ts` | Every tunable number, and where data lives |
| `src/stages/prepare.ts` | Read, copy, group, split into outings. No Claude |
| `src/stages/look.ts` | Keepers, a note per photo, scenes, place names |
| `src/stages/suggest.ts` | Predict taste, suggest, check, save. The prompts are here |
| `src/stages/gather.ts` | Finds every photo that could fit a picked theme, or one the owner wrote |
| `src/ideas.ts` | The owner's own themes, what keeps Claude's hidden until there are three (then they show with nothing to press), where the two overlap, and the directions they give Claude. `steer` in `suggest.ts` answers those |
| `src/group.ts`, `src/outings.ts` | Near-identical photos; time and GPS splits |
| `src/claude.ts` | One call to Claude: cache, receipt check, retries, plan limit |
| `src/picker.ts` | Every album action, and what the page shows |
| `src/places.ts`, `src/marking.ts` | Corrections to outings; which photos to ask about |
| `src/gazetteer.ts` | Real place names, from GeoNames, for the places page: the closest ones, matches as you type, and "Did you mean". Kept in `places.sqlite` in the data folder, which can be deleted and is fetched again |
| `src/films.ts` | Film names, for Claude's written ideas |
| `src/looks.ts` | Reads the film profiles installed on the Mac |
| `src/previews.ts` | Which three photos show the films, what is made for those and for the whole album, what is shortlisted |
| `src/ready.ts`, `src/stages/ready.ts` | Getting every photo of a trip ready for films in the background: the order, what the pages show, when to try again. Groups of near-identical photos come last until Claude has picked their keeper. Once each group's own photo is done it says "Films ready", and goes on with the other frames (`spares`). The second does one run of it, in batches of `batch` |
| `src/queue.ts` | The albums waiting for film previews (`three`) or to be made whole in some films (`whole`), one after another, by `place`. The owner can move them, and `now` goes ahead of the one being made: that one is stopped, stays in the queue, and carries on after it. It stops a running `ready` to go first, and carries that on afterwards |
| `src/asked.ts` | What the owner asked for in Claude's lane while it was busy: `look`, `suggest`, `gather`, `steer`, and reading photos. In the order asked, but photos and themes in the owner's own words go before that trip's `suggest`. No button there refuses because something else runs, except `finish` and `reset`: they put things in the Bin, so they never start by themselves later. One that can't start when its turn comes keeps its `problem` and waits for the owner. After the plan limit only reading goes on, until the owner starts a step. With nothing asked for, it starts a trip's first `suggest` by itself (`due`: places confirmed, enough marked, once per trip), because the owner always wants it. That is background work (`early`): anything asked stops it, and it carries on after, losing only the few calls under way. After a stop, a failure or the plan limit, `held` in the run's stages keeps it from starting until the owner presses Carry on |
| `src/early.ts` | Film previews for every picked theme before the owner asks, latest pick first. Shortlisted films go on every photo of the album the same way (`kind` is `whole`), before any theme's three photos: shortlisting is all it takes, and opening Whole album asks for the rest. A film or photo added meanwhile is made straight after, and one taken off stops the run. A failure there goes in the film queue with its problem, and waits for the owner. It is worked out each time from the albums (`list`), never queued. `film_early` keeps the stand-ins for an album with fewer than three photos, and which albums to leave alone (`off` after a stop, 1 for the three photos and 2 for the whole album, `problem` after a failure) until the owner asks. Opening the film step asks (`opened`, `film-open`): what the album's own photos lack then joins the queue. A run the owner asked for goes on those only (`askedShots`), and photos standing in stay background work until nothing else is missing |
| `src/stages/films.ts` | Has Lightroom Classic make the previews: writes a job, takes in the pictures. No Claude |
| `lightroom/AlbumFilms.lrplugin` | The other half, which runs inside Lightroom Classic and does the job |
| `src/shape.ts` | Portrait (3:4) and landscape (3:2) albums: which part of a photo a crop keeps, and the same in words. `sits()` in `app.js` does the same sum for the pages |
| `src/export.ts`, `src/import.ts` | Album folders out; marks and places in |
| `src/finish.ts` | Ends a trip: moves its originals to the Bin. The archive is the data folder itself: decisions, small pictures, film previews |
| `src/reset.ts` | Forgets a trip, so it can be read again from nothing. A copy of the database and the trip's pictures (hard links) goes to the Bin first, and only then are the rows deleted, so a stop before that leaves the trip whole. What another trip uses too stays. Claude's saved answers stay: they can't be told apart by trip, and are reused. `reset()` in `server.ts` first stops and takes out what runs or waits for the trip, and refuses everything else for it meanwhile. A new table that refers to a trip, theme, photo or shot has to be cleared here too: the tests check that every table is empty |
| `src/server.ts`, `src/web/` | The pages. The address holds the page, the trip and the album, such as `#films/3/12`. `standing()` in `app.js` works out each album's step and whose turn it is, and `passed()` which steps have something in them. Set-up pages (`read`, `look`, `places`, `mark`, `ideas`) are once per trip. The side panel is the same on every page (`tripFlow`): set-up, themes, albums, upload and finish, with the owner's place in it, and the status docked below, so the way around never moves when the status grows. A stage there can be pressed as soon as its work is ready: Every step is a shortlist, because the owner asked for that: themes, then photos, then films, then the one film. Shortlisting a theme picks it and stays on the page (`decided`), so it must never open the album. Themes is done once the owner says so (`settle` in `src/ideas.ts`, `themes` in the run's stages), and new themes open it again (`shortlisted`). Until then the albums wait behind it, unless one has photos already (`begun`). `wayOn` leads from album to album, and to uploading after the last. `#home/3` opens whatever waits for the owner. `statusBox()` is the one place that says what the tool is doing: every running step has an entry there with how far it is and what waits for it (`waitsFor`), also when that is nothing. Give a new kind of work an entry too. A page never shows a bar, a count or Stop of its own: two of them looked odd, so it only says that something is being worked on (`onIt`). Colours mean the same everywhere: red is the owner's turn, gold is work they asked for, blue is background work, grey needs nothing. What a step is for links to its page, and is plain text on that page (`aboutLink`): a trip still being read has only the start page |
| `src/jobs.ts` | Runs a step for the pages, as the same Terminal command in its own process. The server has three, which never wait for each other: one for Claude's steps, one for Lightroom (`films` and `ready`), and one for copying albums out. Lightroom's has work the owner asked for and background work: the film queue goes first, then `early`, then `ready`. Background work stops for the queue and carries on after it. Asking for what is being made in the background promotes that same job (`early` becomes false), unless it also has photos standing in: then it stops and starts again on the owner's own. Claude's has one piece of background work, a trip's first search for themes. Everything else there comes from a press, and waits in `asked` when it can't start |
| `src/update.ts` | Keeps the running copy on the newest `main`, and restarts it. Off unless `git config albums.autoupdate true` was run in that copy. The owner's copy has it on, so merging to `main` puts code on their Mac within minutes |
| `src/login.ts` | Starts the pages at login, through a LaunchAgent. It only writes or removes that file, and never touches the running copy |
| `src/plans.ts` | What a step would do, in words, for Terminal and the pages; what to do next |

A **photo** is one picture, perhaps with two files (RAW+JPEG). A **shot** is one or more near-identical photos, and is what Claude sees and albums hold. A **run** is a trip. A **proposal** is a theme, and never changes. Claude suggested it, with example photos, or the owner wrote it (`axis` is `own`): then it has no examples of its own, and the closest fits stand in. The pages call it a theme. A **direction** is a way the owner asked Claude to look, and what comes of it has the axis `asked`. An **album** is a proposal that was picked. It starts empty and holds only what the owner chose. With photos and a film it is finished, and the owner may choose it to upload (`upload`): only those are copied to folders, and only those hold up finishing. Its `shape` is empty until the owner says portrait or landscape, and is never guessed. A **crop** is a place from 0 to 1 along the side that is cut, kept for a photo in one album (`album_crop`), also before the photo is chosen. The tool doesn't follow editing or posting, because the owner asked for those steps to go. A **fit** is how well a shot suits a theme. A photo is **ready** when its small raw copy (`raw/<photo>.dng` in the data folder) and its brightness are both there: then a film picture takes under a second.

## Rules that must hold

1. Originals are read-only. Nothing may write, rename or delete outside the data folder, the export folder and `Album film previews` in Pictures, except the one login file in `src/login.ts`. The one exception is `src/finish.ts`: when the owner presses it, and has said the albums are in Lightroom, a trip's originals go to the Bin. It never deletes them, and leaves anything the tool didn't read, or that changed since.
2. A shot can be in any number of albums, once in each (`album_shot`'s key is both). The owner chose this over the old rule of one album each: nothing greys out, labels, warns about or leaves out a photo because another album has it.
3. Album changes go through `act()`: one transaction, refused when the page is out of date, with a snapshot for undo.
4. No metadata or coordinates leave the Mac, in pictures or in text. Places are looked up in a list kept there: `src/gazetteer.ts` only ever downloads whole country files, and nothing in a request may come from a photo but its country.
5. Every photo sent has a code burned into a strip below it, and Claude must list the codes. Above roughly 24 MB of images in one request, photos were silently dropped, so this check and the 15 MB limit both matter. Claude sometimes misreads a code (HKK for HNQ), which `lostPictures` tells apart from a lost photo by counting.
6. Raw replies are saved before they are read. A finished call is never repeated. The plan limit pauses the run and is never retried.
7. `ANTHROPIC_API_KEY` is removed before calling Claude, so nothing is billed by accident. `--bare` can't be used, because it ignores the plan sign-in.
8. Each run logs its start, every stage and how it ended.
9. Films are never copied or imitated. Their licence forbids it. Previews are made by the owner's own Lightroom from the pack installed there. The settings are read on the Mac and stay there: nothing from the pack goes in this repo, in tests or to Claude.
10. A verdict or note goes into the next `suggest` through `verdictText`. With none, the prompt is unchanged, so earlier answers are reused. "Cleared" is worked out from a "no" verdict and never stored. The pages have one way to say no: Remove, on every theme, because the owner narrows themes down by taking away what they don't like. Removed themes stay in a folded list at the bottom and can come back.
11. The owner chooses the photos. Claude suggests and sorts, and never fills an album. It never rewrites, scores or corrects a theme the owner wrote.
12. A crop is only ever shown, by the page's CSS (`shaped()` in `app.js`) or drawn on the contact sheet. No picture, film preview or original is cut, so moving one never makes Lightroom work again. A moved crop does make a copied folder out of date, because its guide shows it.
13. No film is marked as a favourite or chosen in advance. The owner picks from the previews.
14. The plug-in works only in the catalog named `Album film previews.lrcat`, so it can't touch the owner's own.
15. Getting photos ready only ever holds up film previews. Nothing else may wait for it, film previews always go before it, and it never reopens Lightroom after the owner quit it. The same goes for previews made early: the owner never waits for them, and a stand-in is never put in the album.
16. Numbers of trips and albums are never used again after a reset (`usedId`). An old page or a copied folder would take the new one for the old.
17. Use model aliases (`opus`), not versions.
18. On a new trip Claude's themes stay hidden until the owner has written `ownFirst` of their own (`gate` in `src/ideas.ts`). Then they show by themselves. The server leaves them out of what it sends, so no page, count or message may hint at them. Until then `readVerdicts` leaves out the owner's own themes for that trip, so neither side leads the other.

## What the trials taught

Measured on one trip of 600 photos.

- A good album has a link you can see at a glance, a new picture on every swipe, and photos the owner likes. Scoring only how well photos match gives the same picture six times.
- The model that knows the title overrates abstract ideas. That is why a separate call judges the photos with no title. With both gates at 7, the owner would post 7 of 8 albums, against 2 of 8 before.
- Showing Claude the owner's marked photos ranks a real yes above the rest 80% of the time. A general quality score manages 70%.
- A 45 minute gap splits outings best. Longer gaps joined different places.

Not yet known: how well marks from one trip carry over to another.

## Lightroom Classic, as found by trying it

- A film is put on with `applyDevelopSettings` and the whole `Look` table from its profile. The name or UUID alone does nothing.
- The colour table's name in a pack file is made up. Lightroom knows the table by the MD5 of its bytes, and ignores any other name without an error, leaving only the film's sliders. `tableName` works it out.
- Auto works with the Library showing: `applyDevelopSettings({ AutoTone = true }, name, true)`. The last `true` is essential, or the values stay at 0. It takes 0.2 seconds, against 3.7 in Develop, and average lightness differs by at most 2.4 of 255. Only its brightness changes are kept.
- Smart Previews take about 1 second each with the Library showing, and about 5 in Develop. More than one at a time doesn't help.
- When a full file is moved away, Lightroom draws from its Smart Preview: 0.4 seconds a picture against 2, and the same pixels as from a small copy. The files go back before `clear()`, because removing photos whose files are missing hasn't been tried.
- Films go on a copy of Lightroom's Smart Preview, not the full file: about 7 minutes for 207 films on three photos, against about 37. It is still raw data (16-bit, lightly compressed), only 2560 pixels wide, so the film is applied before anything becomes a JPEG. Compared on 40 films and four photos at 1620 pixels: no colour or brightness change could be seen, the average shift was at most 0.3 in lightness, and each small picture was closer to its own film on the full file than to any other, 160 times out of 160. A few near-twin films differ by about as much as the small copy does, so a preview can't settle a choice between those.
- Getting a photo ready takes about 3 seconds on a quiet Mac, and 7 on a busy one. It goes in jobs of `batch` photos, so a stop loses little, the app never thinks Lightroom has stalled, and the Mac gets a rest between them: Lightroom uses most of the processor meanwhile.
- 37 timed runs on copies of 32 photos, seconds a photo inside Lightroom: about 3.0 in groups of 8, 2.8 to 2.9 in groups of 16 or 32. The app adds 2 to 3 seconds a group. Adding a photo (1.3) and its Smart Preview (1.0) are most of it, and Lightroom does those one photo after another, however it is asked. Doing each step for the whole group before the next, or asking for all Smart Previews at once, was no quicker. Keeping new photos off screen saved about 0.1 on the Smart Preview, too little to tell from chance overall, so the plug-in doesn't.
- It stays behind other windows while it opens, imports, exports and clears. Quitting it brings it to the front with a question, so the app never quits it.
- `setfenv` doesn't exist in its Lua. The job file is only data because `lua()` escapes everything in it.
- Lightroom loads the plug-in only when it draws a menu that names it. The File entry makes it start in every view, even with Lightroom in the background.
- After each run `clear()` takes the photos out of the previews catalog, and `clearUp()` deletes the app's copies. `removeFromCatalog` removes only what is selected, so it needs the Library grid on All Photographs. For a moment afterwards Lightroom still lists the removed photos, with no path.
- Free disk space comes from macOS's "important usage" figure (`disk.free`). `statfs` and `df` leave out space macOS can free, so they can be far too low.
- Lightroom's file calls can pause, so use `LrTasks.pcall`. Lua's own `pcall` fails there.

- After a stop, Lightroom finishes the film it was on before it looks for a job. `films()` waits for that, because a new job written sooner looks to it like the old one going on.

## Changing things

- **Write the pages short and playful.** The owner asked for that: a headline that says it, at most a line or two, and a button that says what it does. No essays. Near-identical photos are "lookalikes" there. Clear comes before clever, and errors, costs and anything that goes to the Bin stay plain.
- **One press starts a step** (`runner`). The owner doesn't want to confirm twice. What it takes from the Claude plan (`cost`), or how long Lightroom needs, is said beside the button. Only `finish` and `reset` show what goes first and then ask, because they put things in the Bin.
- Set-up pages open with `hero`: the headline, what to press, and a pile of the trip's own photos, which Claude goes through while it looks. Headlines use `headline.woff2` (Bricolage Grotesque). Files in `src/web/` lie side by side, because `pageVersion` reads each as a file.
- **Look at every visual change before signing it off.** Take screenshots of the running page and open each one: at the top, just after scrolling starts, part-way and at the bottom; at about 1,530 pixels wide (the owner's window), narrower and wider; at the smallest, middle and largest photo sizes. Look for overlaps, cut-off text and hidden controls. Measuring positions in a script is not looking. An outline once went live running behind the pinned controls: the script passed, and nobody had opened the screenshot of the top of the page.
- `test/pages.test.ts` checks the films pages for overlaps in a real browser. It is skipped without Playwright. It also goes through every album step with the side panel open and hidden. Add new pinned or floating parts to it. The page is a CSS container, so sizes inside it follow the room beside the panel (`@container page`), not the window.
- Where photos are shown one at a time, the photo is fitted into an area of fixed size (`.canvas`, the viewer), and each control has a place of its own. Going from an upright photo to a wide one must move nothing.
- A photo is dragged to move its crop and pressed to choose it (`drag()`), with no slider, because the owner asked for that. A drag must never choose a photo, and a press must never move a crop.
- The whole album is compared as a row for each film (`albumRows`), because the owner wants the feel of the album in one film at a glance. At the smallest size all of it fits the width (`fitRows`).
- Run `npm run typecheck` and `npm test`. The numbered cases in `test/picker.test.ts` and `test/pipeline.test.ts` are the agreed behaviour of the picker.
- After any change to the plug-in, raise `VERSION` in both `Start.lua` and `src/stages/films.ts`. The app copies the new files over, but Lightroom has to be reopened to load them, and the version is how the app knows.
- Editing a prompt, picture size or answer shape changes the cache key, so those calls run again on the next use.
- A running step shows a count only when it counts something the owner knows, such as photos, and names it (`COUNTS` in `app.js`). Batches and comparisons show a percentage: "1300 of 3359" was read as a number of photos. So was "470 of 578 pictures" for three photos, so comparing films counts films, with what was made before as done (`howMany` in `src/stages/films.ts`).
- A change under `src/` outside `src/web/` restarts the running copy, which cuts into getting photos ready in the background. A change to the pages alone doesn't.
- Pages build elements with `h()`, which adds text as text. Never use `innerHTML`: titles and notes come from a model.
- Drawing a page again takes the focus out of a box, and Chrome then sends `blur` as if the owner left it. A box that saves on `blur` must ignore it while `drawing` is true, or half-typed text is saved.
