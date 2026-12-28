# Throughline

Finds the Instagram albums hiding in a folder of holiday photos.

You come home with 600 photos. Somewhere in there are eight that belong together because they're all lit by the same evening sun, or all circles, or all one long wet walk. Throughline finds those sets, then hands the choosing back to you.

It's free, and it runs on your own Mac with your own Claude plan. There's no website to visit and no Throughline account to make.

## How it works

1. **Point it at a folder.** It reads the trip, and you mark 126 photos yes, maybe or no so Claude learns your taste.
2. **Pick your themes.** You write a few ideas, Claude suggests more, and you keep the ones you like.
3. **Choose the photos.** Each theme opens as a wall of every photo that could fit. Pick your favourites, then narrow them down.
4. **Try it on film.** See the album in real film looks, side by side, and pick one. This part is optional and needs Lightroom.
5. **Take it to Instagram.** Claude has one last look for gaps, then you get a folder per album and a draft of the post.

Claude suggests, and you decide. It never fills an album, picks a film, edits a photo or posts anything.

## What you need

- **A Mac.** Windows isn't supported. Reading photos, moving them to the Bin and working with Lightroom all rely on macOS.
- **A paid Claude plan**, with [Claude Code](https://code.claude.com/docs/en/overview) installed and signed in. Throughline uses that sign-in, so the work counts towards your plan's allowance.
- **[Node](https://nodejs.org) 22 or newer.**
- **A little Terminal.** You type a few commands to install and start it. After that you work in your browser.

Two extras are optional:

- **To see your photos in film looks:** Lightroom Classic 14.3 or newer, and [RNI All Films 5 Pro](https://reallyniceimages.com/products/rni-all-films-5-pro-for-adobe-lightroom.html), a film pack that RNI sells separately. There's a [one-time setup](docs/guide.md#film-previews-in-lightroom) of three steps. Without them, Claude suggests films in words instead.
- **To finish your albums on an iPad:** Lightroom, the version that syncs between devices, not Lightroom Classic. The last page shows how to bring your albums in.

## Get started

```sh
git clone https://github.com/RyanMKrol/throughline
cd throughline
npm install
npm run albums -- serve
```

Open http://localhost:4850, choose your folder, and follow the steps.

To update it later, run `git pull` and then `npm install`.

## Your photos

- **Your originals are only read.** The one exception is the very last step, which moves them to the Bin, and only if you press it.
- **Claude sees small copies**, with the metadata removed. Place names are sent too, but GPS positions never leave your Mac.
- **Your trip is kept on your Mac.** Apart from what Claude is sent, nothing about your photos goes anywhere.

There's [more on what is sent and when](docs/guide.md#what-happens-to-your-photos).

## Good to know

- A trip of 600 photos used about 2 million tokens, a noticeable part of a Claude plan's allowance. There's no separate bill. Some of Claude's work starts by itself in the background, and you can stop it.
- It has only been used on one real trip, by one person. Expect a few rough edges, and your results may differ.
- It's tested with Canon CR3 and JPEG. PNG, HEIC and other RAW files should work, but haven't been tried. Photos that are only in iCloud are skipped.

## More

- [The full guide](docs/guide.md): every step in detail, Terminal commands, automatic updates and logs.
- [CLAUDE.md](CLAUDE.md): how the code is laid out and the rules it keeps. To check a change, run `npm run typecheck` and `npm test`. Some tests need `lua5.1`.

## Licence and credits

[MIT](LICENSE), for this code only. Place names come from [GeoNames](https://www.geonames.org) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). The headline typeface is [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) ([SIL Open Font License](src/web/headline-licence.txt)).

Built with Claude Code. Not connected with Instagram, Adobe, Really Nice Images, Anthropic or any film maker named here.
