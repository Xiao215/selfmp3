# Now playing

A page for the song that is playing: its artwork, what the app knows about it, and its
lyrics — or, for a song with no words, something to look at instead.

**Where:** the phone, the computer, the web and the desktop app, at `/now-playing`. A wide screen
has Stage and Focus; a phone has its own page (below), with no visual for a song without
words (Xiao, 2026-10-09). The code is in `apps/app/src/features/nowPlaying/` (files at the
end).

## Opening it

| From | Does |
|---|---|
| The artwork, title and artist in the player bar | Opens **Stage**; again closes it |
| ⤢ on the lyrics' top-right corner, ⤡ in Focus | Switches between the two |
| The ⌄ in the corner, or Escape | Steps back one level: Focus → Stage → closed |
| The title (Song details in ⋯ on a phone) | Opens the song's own page, `/song/<id>` |

The page covers the library, not the player bar, so play and pause never move under your
hand. The view underneath stays mounted — its scroll position, search and filters are
where you left them when you close the page.

## Stage and Focus

One page, two modes. **Stage** has the artwork, the title, the artist and the tags on the
left — tempo, key and energy are the song page's, in its Sound section, where they are
explained — and on the right two tabs: **Lyrics** (or **Visual**) and **Details**. Details is
you and the song (`SongTogether`, picked as H from the 2026-10-27 proposals): "Yours since
20 August." over its plays, minutes and the part of the day you usually play it in ("mostly
late at night", once half of at least four plays fall in one); its weeks as bars with each
week's plays over them; four cards — where it came from (a friend's link or room, or the
site), the first play, the best week and the last; and the file's facts in one quiet line
with **Fix song info…**. The plays and minutes are the server's; without one it says the
song record's play count and leaves out what only the server knows. Up next is not a tab: it is the rail beside the page on a
computer and a sheet on a phone (`features/queue`, docs/ui-mock `C11`, `P25`), opened from the
player bar, the mini player or the page's foot. After a song played on its own ends, Up next
says so and offers what could come next (docs/features/lists.md). **Focus** is the same page when only
the words matter: the cover glides into the header, the title follows it, and the lyrics
widen and grow around the line being sung. In Focus:

- the line being sung fills in from left to right as it is sung. `.lrc` files are timed
  per line, not per word, so the fill is spread evenly between one line's timestamp and
  the next;
- lines further from it blur slightly;
- after three seconds without the mouse or a key, the header and the player bar fade out
  and the words take the whole window. Any movement brings them back.

Switching moves every piece between its Stage position and its Focus position
(`StageMove`, `stageMove.model.ts`), so nothing remounts and the line you are reading never
leaves the screen. The page fits a wide window, a narrow one, and a page sharing the window
with Up next's rail. With Reduce Motion on, the switch is instant.

The page takes its glow from the cover's own colours: a 24-pixel thumbnail of the art is
sampled in the browser (`paletteFromPixels` in `packages/client/src/art/palette.ts`, read by
`ports/coverPalette.web.ts`). A song with no art uses
the same hue as its placeholder cover.

## Lyrics on the page

- The line being sung stays at the same height; the list moves under it. Scroll by hand to
  read ahead and the auto-centring holds off for two and a half seconds of stillness before
  gliding back.
- Click a line to jump there. Right-click a timed line, or hold it on a phone, for **Share
  from here**, **Play from here** and **Copy line**
  ([share-links.md](share-links.md#sharing-from-a-line-n6a)).
- **Romaji** / **Pinyin** shows the romanization under each line (Chinese and Japanese
  only; see [lyrics-plus.md](lyrics-plus.md)).
- In the last fifteen seconds of a song, a card says what is next; clicking it skips there.

## Songs with no words

A song never opens onto an empty page. When there are no lyrics, the words area shows a
visual drawn from the song itself. "No lyrics" is one state — a saved answer that the song
has no words and a lookup that found nothing look the same (see
[lyrics-plus.md](lyrics-plus.md#songs-with-no-words) for the flag the server keeps).
There is no button to look again (Xiao, 2026-10-26): it sat beside the tabs on Visual only,
so switching to Details moved them.

The visual is **Ripples** (docs/ui-mock `P24`, `C10`): the cover as a disc that kicks on
each hit and sends out a ring, its size and fade set by the hit's strength, over a ground
washed in the cover's colours. It is drawn on a canvas each frame in a browser
(`SongVisual.web.tsx`) and with views on a phone (`SongVisual.tsx`), from the same rules in
`visuals.model.ts` and `visualMotion.model.ts`. Every song gets it; there is nothing to
choose (Horizon, the second look, was dropped in October 2026).

The page is laid out the same way whether a song has words or not: the visual takes the
column the lyrics would have run in, rounded like a card, and the cover, the title and the
tabs keep the places they have on a song with words. Expanding gives the visual the whole
window, as it gives the words the whole page; it fades into its new place rather than
gliding, because a canvas cannot be stretched between the two. A phone's page has no visual
(Xiao, 2026-10-09): its words view says "No lyrics for this song."

**What moves them** (`motionSource.model.ts`), in this order. Where the browser can listen
(`ports/liveAudio`: Chrome, Edge, Firefox, the desktop app) the engine's Web Audio analyser
(`analyser()` in `ports/engine.web.ts`) is the sound itself. Everywhere else — a phone,
Safari, a touch browser, a cloud library, offline — the song's motion curve, worked out by
the server when it analysed the song, is played back against the playhead. A song with
neither falls back to a stand-in drawn from its tempo and energy.

## On the phone

No tabs at the top (docs/ui-mock `P21`): the ⌄ on the left; in the middle, where the music
is playing from ("From Library", "From night"), which opens that list; and Together and ⋯ on
the right. While a sleep timer runs, the middle is a pill saying "Stops in 12 min" (or "Stops
after this song"), and tapping it changes the timer; in a room, it is the room's pill and
Together steps aside (when the timer or tagging has the middle, the room's faces stand in for
Together instead). The cover breathes — a little smaller while paused, and slowly in and out while it rests
there (`PAUSED_BREATH`; still under Reduce Motion), full size while playing — with the title and the artists (each a link) under it, and the heart and
**Up next** beside them; then the tags, the scrubber and the round Play, low on the page where
a thumb is. There is no foot (picked 2026-10-12, canvas `P4fvs9Sc86E42KpePUVufn`: A4, B1, C1,
D1, E1; ⋯ moved to the top right on 2026-11-10).

⋯ is the song menu every song has, less what the page shows itself or already is: no heart
or Tags (the page has them) and no Add to Up next (the song is playing). It keeps Song
details, which opens the song's own page, since the phone's page has no other way there. It ends
with a short "This player" group — **Sleep timer**, saying how long is left, which opens the
sleep sheet, and Devices — then Delete from library…. There are no page dots: the gestures are
up and down, not sideways. Swiping up or a tap on the cover opens the lyrics on their own
(`/now-playing?view=lyrics`, `P22`); swiping down comes back.

The page is a native modal over the whole app, so the shell's Up next sheet and toast row
would sit under it, out of sight. While it is up the page draws its own: Up next over the
page, and the toasts after it so a removal's Undo shows (`OverTheModal`). Links out of that
Up next — a tag, the source line — take the page down before the page they open is pushed.

## Files

| What | Where |
|---|---|
| Page | `apps/app/src/features/nowPlaying/NowPlayingScreen.tsx` (route `apps/app/app/now-playing.tsx`), `NowPlayingStage.tsx`; the phone's breathing cover in `BreathingCover.tsx` |
| Lyrics, visual, status line | `nowPlaying/StageLyrics.tsx`, `SongVisual.tsx` (+ `.web.tsx`) |
| Lyrics state, cover colours, Stage ↔ Focus | `nowPlaying/useSongWords.ts`, `useCoverPalette.ts`, `stageMove.model.ts` |
| Up next | `apps/app/src/features/queue/` (`QueueSheet.tsx`, `QueueRail.tsx`, `queue.model.ts`) |
| Visual motion, palettes | `apps/app/src/features/nowPlaying/visuals.model.ts`, `visualMotion.model.ts`, `motionSource.model.ts` (+ tests) |
| Playhead and analyser | `apps/app/src/ports/engine.web.ts`, exposed by `apps/app/src/player/PlayerProvider.tsx` |
| Shell, keys, the bar | `apps/app/src/shell/Shell.tsx`, `useHotkeys.web.ts`, `PlayerBar.tsx` |
