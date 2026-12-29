# How Throughline works, in detail

What every step does, and what happens in the background. The [README](../README.md) is the short version. The code's layout and rules are in [CLAUDE.md](../CLAUDE.md).

- [The pages](#the-pages)
- [Where everything is](#where-everything-is)
- [The steps of a trip](#the-steps-of-a-trip)
- [Ask Claude](#ask-claude)
- [Backups](#backups)
- [Resetting a trip](#resetting-a-trip)
- [Film previews in Lightroom](#film-previews-in-lightroom)
- [Updating itself](#updating-itself)
- [What happens to your photos](#what-happens-to-your-photos)
- [Limits](#limits)
- [Terminal commands](#terminal-commands)
- [Logs](#logs)

## The pages

Setting up happens once per trip: read the photos, let Claude look, check the places, mark what you like, and write three ideas of your own. Confirming the last place takes you on to marking.

Claude starts looking for its own themes by itself, in the background, as soon as the places are confirmed and enough photos are marked. That uses your plan's allowance without asking first. You can stop it and carry on later, and anything you ask for goes ahead of it.

The panel on the left shows the whole trip on every page: set-up, themes, albums, the last look and your posts, so you can go back to pick more themes or change marks at any time. Your albums are listed there until every one is finalized. Then the list folds away, and the last look opens into the same kind of list. Press Albums to see them again. The number of the next step you can go on to pulses in blue.

Every album is listed there, with the step it is on. Each goes through its steps at its own pace: choose photos, narrow them down, compare films, and pick one with the whole album in front of you. Making the film previews, and then the whole album in the films you shortlisted, are steps in between that happen by themselves. You can look at the films that are ready while the rest are made.

The album with the most left to do is at the top, finished ones are at the bottom, and on the same step one that waits for you comes before one being made.

Blue means it waits for you, yellow that it is being made or waits its turn, and grey that there is nothing to do.

Once it has a film, a strip along the bottom leads to the next album that waits for you and, after the last one, to the last look and your posts.

The bottom of the panel says in two lines what is being made: one for what you asked for, one for the background, with how long is left and how many wait. "All jobs" there opens everything over the page: what runs, when each album in the queue should be ready, and buttons to move, stop or take out jobs. So you can work on one album while others are made.

Lightroom, Claude and copying work side by side. Any step you ask Claude for while it is busy joins a queue and starts by itself, and so does reading another trip's photos. Within Lightroom, anything you press goes first: background work pauses, keeps what it made and carries on afterwards. "Make now" moves something from the background to the front.

Hide the panel to give the photos the full width.

One press starts a step. The button says what it does, and beside it is what it uses of your Claude plan or how long Lightroom needs. Each step shows how far it is, and can be stopped and carried on. Only resetting and finishing show you a list first and ask, because they move things to the Bin.

To have it running whenever you're logged in, tick "Start this tool when I log in to my Mac" at the bottom of the first page. From your next login macOS starts it, and starts it again if it ever stops. If your Mac restarts, it is back once you have logged in. To stop a copy macOS started, run `launchctl bootout gui/$(id -u)/com.photo-album-picker`.

### From your phone or another computer

The pages only answer on your own Mac. If you use [Tailscale](https://tailscale.com), you can open them from your other devices too, wherever you are:

1. Run `tailscale serve --bg --https=4850 http://127.0.0.1:4850` on the Mac. It prints the address, which only devices on your Tailscale network can open.
2. Start the tool with that address in `ALBUMS_ADDRESS`, such as `ALBUMS_ADDRESS=https://your-mac.your-network.ts.net:4850`. Then untick and tick the login box, so it is remembered.

There is no password, and anyone who can open that address can do everything you can, including moving a trip's photos to the Bin. Use `serve` and never `funnel`, which would put your photos on the open internet. The Mac has to be awake. Buttons that open a folder or ask you to choose one do that on the Mac's screen.

On a phone the same pages rearrange themselves to fit, upright or sideways. The button with three lines at the top left opens the side panel, and a tap beside the panel closes it. The numbers at the top are the album's steps. To move a crop or change the order of photos, hold a photo for a moment and then drag it, so that you can still scroll with your finger on a photo. In a large view, swipe to the next photo or film.

## Where everything is

The tool works out of one folder, `Throughline` in Pictures. Each trip has a folder in it:

```
Pictures/Throughline
  Lisbon
    Originals             your photos
    Albums                a folder for each album you copy
    Backups               everything you decided, as text
  Album film previews     Lightroom's catalog for the previews
```

For a new trip, type its name on the first page and press "Make a folder". It opens in Finder, and you drop your photos in. The tool makes that folder and never moves, changes or adds anything among your photos.

Your photos can also stay wherever they are: choose any folder, and only the albums go in `Throughline`. When you choose the folder of a trip in there, the tool reads its `Originals`, and it never takes copied albums for photos of the trip.

Your marks, themes and the small pictures are in the data folder, `~/Library/Application Support/photo-album-picker`.

**From before this folder.** The albums used to go in `Photo albums` and the catalog was in `Album film previews`, both straight in Pictures. If you have those, they stay in use where they are. To move them, first make sure nothing is running and Lightroom Classic is closed. Then:

- Move `Photo albums/<trip>` to `Throughline/<trip>` and call it `Albums`. If you added the albums to Lightroom Classic from the old folder, it will ask where they went.
- Move `Album film previews` into `Throughline`. Then open the catalog in it, and in File > Plug-in Manager remove the plug-in and add the one in the new folder.
- To move a trip's photos, put them in `Throughline/<trip>/Originals`, then run `npm run albums -- prepare <that folder> --name=<trip> --go`. That tells the tool where they are now. Your marks and albums stay.

## The steps of a trip

### 1. Reads the trip

Groups near-identical frames, so a burst counts as one photo, and splits the trip into outings by time and GPS.

Claude then names each outing, and you check the names one outing at a time: its photos lie on the table with the name below them. Press "That's right", or type another name. Every outing is in the tray along the bottom, so you can go back to one. "All at once" shows them as a list. You can also split an outing, join two, or say that one is a return visit.

### 2. Learns your taste

You mark 126 photos yes, maybe or no. Use the buttons or the keys Q, W and E, or drag the photo: right for yes, left for no, up for maybe.

"Change my marks" on that page takes you through them again. Albums you have keep their photos and films. New marks count the next time you ask for themes.

### 3. Suggests themes

Claude looks for links in colour, light, shape, subject and place.

You can also write a theme of your own, which it never rewrites or scores. Claude gives it a short title while it looks for the photos, and you can rename it at any time without losing anything. Or you can give it a direction to look in.

On a new trip your ideas come first: Claude's themes stay hidden until you have written three rough ones of your own. The third one shows them all, and opens Themes even if Claude is still looking. You can shortlist your own and start on their albums, and Claude's join them when they are ready. Each theme says whose it is and where the two of you met, and "Great minds?" under "All at once" shows it side by side.

Leave the themes you don't like, and they move to a folded list at the bottom of "All at once". Claude won't suggest those again, and you can bring any of them back.

### 4. Tests the themes it suggests

A second Claude sees the photos shuffled, with no title, and says what connects them. If it can't tell, a stranger scrolling past won't either, so the theme doesn't pass.

### 5. Lets you shortlist themes

Themes come one at a time, with their photos thrown on the table. Shortlist the ones you want as albums and leave the rest: press a button, drag the photos to the right or the left, or use the arrow keys. What you shortlist lies in the tray along the bottom, and Claude already looks for its photos in the background. Undo beside the buttons brings back the last one.

"All at once" shows every theme as a small pile, with your shortlist on top. "Got an idea?" opens a card for a theme of your own, or a direction for Claude. A pile in the tray opens its album once you have chosen photos for it. Before that, pressing it puts the theme back with the others.

When you press "Done, go to the albums", you go through the albums one by one. You can come back and shortlist more at any time.

### 6. Shows everything that could fit

Each album starts with one question: portrait or landscape? Instagram gives every photo in a post one shape. You can change it later, or press "Show me the photos first", and then the tool asks again before it shows you films.

After that comes a wall of large photos, closest fits first, with nothing chosen.

Looking for something you know you took? Press "Time taken" and the photos go in the order you took them. The looser fits and the rest of the trip, folded away below, follow the same order. "Best fit" puts the closest fits first again. The page remembers which one you used last.

A small star marks up to 12 standouts: the examples Claude built the theme from, and very close fits it expects you to like, each of a different scene. It's only a hint, and you can turn it off.

Press a photo to circle it. Choose every one you might want, and they gather in the tray along the bottom: you narrow them down next. A photo can be in as many albums as you like.

Photos show whole until you choose them. Then what the crop cuts off is dimmed, and you drag the bright part to where you want it. A portrait album (3:4) can use wide photos too. A landscape album (3:2) shows only wide photos, with upright ones folded away. Everything after this shows the photos with your crops.

### 7. Helps you narrow each album down

You see only the photos you chose, with how many there are and how many you aim for. The aim starts at 10, and your last one is used for the next album.

Press a photo to cut it. Cut photos stay on the cutting room floor at the bottom of the page, so you can bring any of them back.

The aim is a guide: you can stop below it, or keep more after a quick "Are you sure?". That also tells you when there are more than the 20 photos an Instagram post holds.

You also put the album in order here. The tray along the bottom holds the album's photos, small and in order: drag one to where you want it, or use the arrow keys on it. The first is the cover. The tray scrolls along near its ends, Esc puts the photo back, and Undo takes back a whole drag. Press a small photo to see it large and go through the album from there.

When you say you're done, the album moves on to its films. Film previews are made in the background meanwhile, and none are lost: a photo you cut keeps its previews, and stays among the three you compare until you're done.

### 8. Gets the photos ready for films

As soon as the photos are read, Lightroom Classic starts preparing every one of them in the background: a small raw copy, evened out in brightness. You can check places, mark photos and look at themes meanwhile, and pause it at any time.

The status in the side panel shows how far it is and how long is left, and says "Films ready" once film previews can start right away.

After that it does the other frames of near-identical photos, so you can swap one in later. This is optional.

### 9. Compares film looks

Lightroom Classic puts every film from your RNI pack on three of the album's photos, side by side, so one album can look like one roll.

This starts by itself in the background when you shortlist a theme. Until you have chosen three photos, ones that fit the theme stand in, without joining your album. Previews are kept for each photo, so once you have chosen your own only the new ones are made. Opening the films of an album puts the photos you chose first: they are made before any that stand in, and before the background work.

It suggests three that differ in light and colour, and you can choose others.

Albums can queue, so you can leave several to be made one after another. Open "All jobs" to move them up or down, or press "Make now" there to put one ahead of whatever is being made: that pauses, keeps its pictures, and carries on afterwards.

Films of one kind are in a new order each time you open the page, so none of them gains from always being first. Shortlist the ones you like: they get a red circle, and a place in the tray along the bottom. Press the space bar to see the photos without their films. This step is optional.

### 10. Shows the whole album in film

A few seconds after you shortlist films, Lightroom starts putting them on every photo of the album. If you are still narrowing it down, that waits until you're done.

That goes ahead of film previews for other albums, which pause and carry on afterwards. Whole albums are made in the order you started them: a later one waits, also when you add films to the first one while it is being made.

Then "Compare my shortlist" takes you there. Once per album it may stop on the way at "What about these?": up to three films you didn't shortlist that Claude thinks are worth a second look, each with a few words on why.

Claude judges the pictures Lightroom made of your own photos, not the names of the films, and doesn't know what you picked. It leaves out films you shortlisted or took off, and ones that look almost the same. With nothing to add, you go straight on. Add any you like, or just carry on. Claude looks at them in the background once an album is narrowed down and its previews are made, so you don't wait for it.

The whole album has a row for each film, from left to right, and pictures appear there as they are made.

Take off the ones you rule out. They are set aside at the bottom of the page with the pictures they have, so you can bring one back at any time, also after the album is finalized. Compare the rest and pick the winner. You can also swipe through the album as a post and change the film with a key.

These are previews to choose by, not finished photos.

Press "Finalize album" once it has its film. The finished album gets a page to itself, with the way on to the next one, or to the last look when every album is done.

### 11. Takes one last look

With every album finalized, Claude goes over each of them next to the photos you left out, and then over all of them together, as they would sit on your Instagram profile. It looks for gaps, such as a place on the trip that isn't in an album it belongs in, and for photos you left out that are clearly better than one that is in.

What you marked is its guide to your taste.

It also looks for better versions of the photos you picked: the near-identical frames taken in the same moment, which you may never have seen, and other photos of the same thing. A frame you chose yourself is left alone. When one is clearly better, you see the two side by side. Using another frame changes that photo in every album that has it.

It judges every photo in the film of the album it would join, because one that looks strong by itself can fall flat in a film. Lightroom puts the film on in the background, and Claude carries on once that is done. When a photo doesn't hold up, it looks for another that does the same job. You see the ideas in that film too. If you change an album's film later, they are made again in the new one. Without Lightroom, or after you quit it, Claude goes on with the photos as they are.

The page starts with your feed: your covers the way a profile shows them, and what Claude makes of them together. Under Last look in the side panel are the feed and each album, with how many ideas are left there. Press one to go to it.

An album deals you its ideas as prints on a pile, one at a time. Drag a print to the right to take the idea, or to the left to say no. The buttons and the left and right arrow keys do the same, and **Undo** takes back the last thing you did. A swap shows both photos side by side: the one that goes out and the one that comes in. A new cover is shown next to the one you have. A photo that may be one too many is shown next to the ones it repeats, which stay. You can cut one of those instead. If you don't want an album to grow, press **Swap** on any photo it suggests and pick which one makes room. You then see those two side by side, and nothing changes until you press **Swap them**.

**More like this** finds other photos of the same thing from the whole trip, for when the idea is right and the photo isn't. It goes by the notes Claude wrote on every photo, so it costs nothing. Lightroom puts them in the album's film while you look. Press one to see it on the print, then add it or swap it in as usual. Photos you cut from the album or marked no are left out. When an album already has a photo much like the one an idea would add, the print says so.

Under the pile is the album in order, with the number of photos in it now. Drag a photo there to move it, or press the arrow keys while it has the focus. The first one is the cover. The cross on a photo takes it out, and **Undo** puts it back in its place. **See it big** opens the whole album over the window, as large as you like, where you can take photos out and move them in the same way. It opens at the photo Claude's idea is about, which keeps its blue ring. Press a photo to see it by itself, in the album's shape, with your crop and its film. **Change photos** and **Change film** open that album's own pages and lead back here. Nothing in an album changes until you do something.

It also says in which order it would post them, and which covers or films don't sit well together. An album that is good as it is gets no ideas.

The look starts in the background once the last album is finalized and in its film, and you can skip it. After that it only runs when you ask. When you change an album, its page says so and offers **Look again**, which goes over that album alone and leaves the ideas for the others as they are. That album moves to the end of the list, so you can go on with the others and come back to it last. The list says when Claude is looking at it, and then how many new ideas there are, or that there is nothing new. **Look again** on the feed goes over all the albums you changed, and the feed itself. It never suggests new albums.

### 12. Gets your posts ready

The last page has everything you need to post. Every finalized album is there, one below the other, in the order Claude suggested in its last look. Each has its photos in their film, to swipe through as they would look on Instagram, with the text that goes with them and the folder it is in on your Mac.

There is nothing to choose. An album you finalized is one you want to keep, so they all count. If you go off one, "Remove this album" takes it away, and **Undo** brings it back.

**The text.** Claude writes a line or two from the photos in their film. Below that the tool lists the film look, the lenses, the towns and the months. The first time you open the page it does this for every album by itself, which uses a little of your Claude plan. Change what you like in place, ask for another opening, and press "Copy text" to paste it into Instagram. It's kept with the album, and if you change the film or the photos later, those lines follow. The tool never posts anything itself.

**The folders.** One button in the tray copies every album that isn't in its folder yet: numbered copies of the originals, with a contact sheet and a short recipe of the film and fixes. Beside each raw photo lies a small `.xmp` file with the film and crop you chose, the brightness of the previews and both lens fixes, which Lightroom reads when you add the photo. The copies themselves are whole. The page then says where each album is, and "Open folder" shows it in Finder. The step gets its tick once every finalized album is in its folder.

**Into Lightroom.** Lightroom can't make its folders and albums from the ones on your Mac, so you make those by hand. "Into Lightroom" in the tray takes you to the steps, below your posts. They are for Lightroom, the one that syncs to your iPad, and not for Lightroom Classic.

Once for a trip, make a folder called Throughline (one is enough for all your trips) and one inside it with the trip's name. Then, for each album, make an album in the trip's folder, click it, choose File > Add Photos, go to the album's folder and press "Review for Import" and "Add Photos". The page has a button to copy each name, and one for each folder's location, which you paste after pressing Cmd+Shift+G. You can also click your way there: Pictures, Throughline, the trip, Albums. An album that changed since it was copied has to be copied again first.

The raw photos come in with their film, brightness, crop and lens fixes already on, and the album syncs to your iPad. The brightness is what the film previews start from: Lightroom's own Auto for each photo, without its changes to colour. You see it in Light as Exposure, Highlights, Shadows, Whites and Blacks. Both lens fixes under Optics are on too: Remove Chromatic Aberration, against coloured edges, and Enable Lens Corrections, against bent lines and dark corners. The previews have the lens corrections as well, so the photos look the same in both. You can change all of it there: the rest of each photo is still around the crop, and the film has its Amount. The crops are 3:4 or 3:2, so leave Aspect at that when you move one. Lightroom's own Instagram choices are other shapes and would cut more off.

JPEG, HEIC and DNG photos come in plain: the recipe says which ones, and what to do by hand. The film needs the RNI pack on your Mac. A folder copied before the app did this says "Needs copying again".

Lightroom skips a photo it already has, even with new settings beside it. So if you copy an album again after adding it, delete its photos in Lightroom before you add them again. They can be restored there for 30 days, but tweaks you made to them don't come along. Because of the same rule, a photo that is in two albums would keep the film of the first. For Canon's CR3 files the app gets round it: each album's copy has 16 empty bytes at the end with the album's number, so Lightroom takes it as a photo of its own, and editing it in one album doesn't change it in the other. The picture is the same. With other raw files, a photo in two albums still gets one film in Lightroom.

If you save edits in one of those `.xmp` files yourself, a new copy never replaces it. It stops and tells you to move the file first.

**Changes.** If two albums look too alike, "Change film" shows that album in the other films you considered, and brings you back when you have picked one. Its photos, crops and order stay as they are. "Change photos" does the same for the photos: you see them in the album's film, cut some, bring others in or put them in a new order, and go back. A photo you add gets the film by itself, and shows without it until then. The page says which albums changed since they were copied, and the button copies those again.

**Clean up?** This is at the bottom of the page, and there's no rush. Once your albums are in Lightroom, it moves the trip's originals to the Bin, where you can still put them back. It needs you to have them somewhere else, such as Photos. "See what goes" shows the list first, and nothing moves until you tick that they are safe and press the button below it. It checks that every finalized album was copied, saves a [backup](#backups), and leaves any file it didn't read.

**After that the trip is closed.** It has one page left, "All boxed up", and every old link to it leads there. It shows each album as its post: photos to swipe through, with the text under them to read and copy. But the steps, the chat and everything else that could change it are gone. The tool refuses changes from an old tab or Terminal as well. New trips go on learning from what you liked.

"Need it back?" at the bottom of that page has the ways back. Put all the originals back in their folder and "Open it again" appears there: the trip then carries on where you left it. It never opens by itself. You can also save another backup, or clear the trip. Clear it first if you exported the photos again, because those are other files: a new trip with them then offers the backup.

Your marks, themes, notes and film previews stay, with a 1620 pixel picture of every photo, so new trips go on learning from this one.

## Ask Claude

There's a chat for when you're stuck. Press **Ask Claude** in the side panel and it opens beside the page, so what you're asking about stays in sight. Ask things like "These two albums look the same. Was there another film I liked earlier?" or "What's missing from this one?"

Every question goes with a fresh summary of the trip: your themes and albums, how many photos each has, its film, the films you shortlisted and the ones you set aside, and the page you're on. If that isn't enough, Claude can look at film previews and photos before it answers. The films it suggests come with their previews, and pressing one takes you there. It only gives advice. It can't change an album.

It answers while other work goes on, usually in 5 to 20 seconds, and uses your Claude plan. The conversation is kept with the trip, and resetting the trip clears it.

## Backups

"Want a backup?" at the bottom of the last page saves everything decided about a trip in one text file. With that file and the photos, the trip comes back as it was, also when the rest of the tool's data is gone. Clean up and Reset save one first.

The files are in `Throughline/<trip>/Backups`, with the date and time in the name. Each save is a new file, unless nothing changed. Keep a copy somewhere other than this Mac if you want it to survive the Mac.

A backup is a JSON file you can read. Under each photo's name are its mark, its notes and its place among the lookalikes. After that come the places, the themes with their albums (photos in order, crops, shape, films, the text for the post), the chat, Claude's last look and the steps you can undo. Films are there by name only, never with their settings, so to see them again you need the same film pack in Lightroom. There are no pictures in it and no coordinates, but it does hold the names of places and your chat.

**Is it complete?** Each time, before the tool saves the file, it makes the trip again from that text alone and compares every stored value. One difference and it saves nothing and says what is wrong. The same happens when a later version of the tool stores something the backup doesn't know about.

**Bringing a trip back.** Put the photos in a folder, start a new trip and choose that folder. When a backup fits, the page offers it: "Bring it back". If the backup is somewhere else, choose the file yourself. Photos are found by file name. The time they were taken is checked too, so another photo with the same name isn't mistaken for the right one. If some are missing the page says so, and goes on without them only when you agree. The new trip is compared with the backup before anything is kept: if they differ, nothing is.

These are not in the file, because the tool can make them again:

- Small copies of the photos, and their coordinates, are read from the photos.
- Film previews are made again by Lightroom: the shortlisted films of an album by themselves, and the rest when you open Compare films.
- Work that was running or waiting isn't started again.
- Claude's raw replies aren't kept. What came of them is, so nothing is asked twice, except when you search again with something changed.
- How the pages were set in your browser, such as photo size and sorting, stays with the browser.

If there are other trips already, the trip may get other numbers, and its undo steps don't come along. A photo that is in another trip can't be in this one too, so then the tool refuses.

## Resetting a trip

To start a trip again, press "Reset this trip" under its name in the panel. It shows what goes before anything happens. Then it stops whatever runs or waits for that trip, and clears its marks, themes, albums, notes, pictures and chat.

Your originals and your other trips are left alone, and folders of copied albums stay unless you tick a box. The first page then has the folder and name filled in, so reading the photos again is one press.

A copy of what was cleared goes to the Bin. There is no Undo button, but a [backup](#backups) is saved first, and the first page offers to bring the trip back from it.

## Film previews in Lightroom

These need setting up once:

1. In Lightroom Classic, choose File > New Catalog. Name it `Album film previews` and save it in `Throughline` in Pictures. Make that folder first if it isn't there.
2. Copy `lightroom/AlbumFilms.lrplugin` into `~/Pictures/Throughline/Album film previews`. The tool keeps that copy up to date from then on.
3. In Lightroom Classic, choose File > Plug-in Manager > Add, and choose that copy.

The plug-in works on copies of your photos and only in that catalog, never in your own. If Lightroom Classic is open with another catalog, it asks you to quit first.

After each small batch it takes the photos out of that catalog and deletes its full-size copies. If you stop a job, its copies go as soon as Lightroom has nothing else to do. It keeps one small raw copy of each photo, about a megabyte, until you finish or reset the trip.

Finishing or resetting a trip can open Lightroom Classic in the background, to clear what is left of it there. Afterwards, File > Open Recent goes back to your own catalog.

About 200 films on three photos takes roughly 6 minutes. Getting a photo ready takes 3 to 7 seconds, depending on what else the Mac is doing, and uses most of the processor while it runs.

You can add other albums meanwhile: they wait their turn, and the queue is still there if the tool or your Mac restarts. If one album fails, the rest carry on.

Without the pack, Claude suggests films in words instead. To use another pack for those, put a `films.json` in the data folder with the same shape as the list in [`src/films.ts`](../src/films.ts).

## Updating itself

Run `git pull`, then `npm install`. To have it update itself from this repo every two minutes, run this in its folder:

```sh
git config albums.autoupdate true
```

That runs whatever is newest here without asking you, so it's off unless you turn it on. It waits for Claude and for albums being copied. Film previews stop for a moment and then carry on, at most once every ten minutes.

## What happens to your photos

- Your originals are only ever read. Export makes copies. The one exception is "Clean up?" at the bottom of the last page, and only when you press it.
- **Small copies of your photos are sent to Claude**, with all metadata removed. So are small copies of film previews: without the films' names when it looks for ones you missed, and in the chat or for a post when it needs to see them. In the last look it gets your finalized albums in their films, with the films' names. GPS positions stay on your Mac, but the names of places are sent.
- **A list of real places is downloaded once per country**, the first time you open the places page. It comes from [GeoNames](https://www.geonames.org) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)) and is kept on your Mac, where all the looking up happens. GeoNames sees which country's list was asked for, and nothing about your photos. The page offers the nearest places and suggests names as you type, also when they are misspelled. Your own words always work.
- Everything else stays in `~/Library/Application Support/photo-album-picker`. The pages answer only to your own Mac.

## Limits

- It only works on a Mac. Reading HEIC and most RAW files, moving things to the Bin, choosing a folder in a window and everything with Lightroom use macOS. Windows has never been tried.
- It was tuned on one trip of 600 photos by one person. How well it does on another trip, or for someone else's taste, isn't known yet.
- A trip that size used about 160 Claude calls and 2 million tokens, which is a noticeable part of a plan's allowance. It goes through your Claude plan, with no API key and no separate bill.
- Canon CR3 and JPEG are tested on real photos. PNG, HEIC and other RAW files should work, but haven't been. Photos that are only in iCloud are listed and skipped.
- The exposure and white balance fixes are Claude's estimates from small copies. Treat them as a starting point.

## Terminal commands

Each command shows its plan and changes nothing until you add `--go`. If one stops partway, run it again, and it carries on without repeating finished work.

| Command | What happens |
| --- | --- |
| `npm run albums -- check <folder>` | Looks at the folder and tests the Claude sign-in. |
| `npm run albums -- prepare <folder> --go` | Reads the photos, makes small copies, finds the near-identical ones, splits the trip into outings. No Claude. |
| `npm run albums -- look --go` | Claude describes every photo, picks the best photo from each near-identical group, and names the places. |
| `npm run albums -- serve` | Opens the pages, where you confirm places, mark photos, shortlist themes and choose photos. |
| `npm run albums -- suggest --go` | Claude learns your taste from the marks, suggests themes and checks each one. |
| `npm run albums -- gather --go` | Finds every photo that could fit the themes you shortlisted. The page does this by itself when you shortlist one. |
| `npm run albums -- ready --go` | Lightroom gets every photo of the trip ready for films. Runs again from where it stopped. |
| `npm run albums -- films --album <name> --go` | Lightroom makes the film previews. No Claude. |
| `npm run albums -- films --album <name> --whole --go` | The same for the whole album, in the films on your shortlist and the one you chose. |
| `npm run albums -- advise --go` | Claude looks at the film previews of albums that are narrowed down, for films you might have missed. One call an album. |
| `npm run albums -- review --go` | Claude's last look at your finalized albums. Two or three calls an album and one for all of them, and one more for an album where nothing holds up in its film. Add `--album <name>` to go over one album again. Lightroom makes the pictures in between. The page does this by itself, once a trip. |
| `npm run albums -- export --go` | Makes a folder per album in `~/Pictures/Throughline/<trip>/Albums`. Add `--album <name>` for only one. |
| `npm run albums -- finish --go --sure` | Moves the trip's originals to the Bin. |
| `npm run albums -- reset --trip <name> --go` | Forgets a trip, so you can start it again. The originals stay. Stop anything running for it first: only the page does that for you. |
| `npm run albums -- backup --trip <name> --go` | Saves everything decided about a trip in one text file. |
| `npm run albums -- restore <file> <folder> --go` | Makes a trip again from its backup and a folder with its photos. Add `--without` to go on when photos are missing. |
| `npm run albums -- tidy --go` | Clears what a stopped job left in the previews catalog. The pages do this by themselves. |
| `npm run albums -- status` | Says where each trip is and what to do next. |

## Logs

Every run keeps its logs in the data folder, under `logs`: `run.log` is what the screen showed, and `journal.jsonl` has one line per event. Claude's raw replies, which describe your photos, are in `claude-calls` next to it, and those from the chat and for posts in `chats`.
