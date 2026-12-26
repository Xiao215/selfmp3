# Import sources

Import's one box takes words to search for, a link from YouTube, YouTube Music, 网易云音乐,
bilibili or Spotify, or a list of song names. A search opens its own page of what it found; anything
else shows every song on the same review before anything downloads. Under
the box it says what it read ("网易云 playlist", "bilibili video", "Spotify album", "A list of song names").
The box has one button, an arrow inside it at its end, which lights in the accent once
there is something to send. On a keyboard, Enter does what the arrow does (Search or Look
it up) and Shift+Enter starts a new line; a phone's Return still starts a line. Under the
box one quiet line says what it works with; with nothing importing, the songs added last
stand under it as "Recently imported". Tags are chosen at review, where the songs can be
seen, not on the box.

Each song comes from one of three places: YouTube, 网易云 or bilibili. Spotify's audio cannot
be downloaded, so a Spotify song is found on YouTube by its name, as is a song from a
list of names.

**Where:** Import on the phone, the computer, the web and the desktop app
(`apps/app/src/features/import/`); every look-up, search and download is the server's
(`apps/server/src/services/`, listed under [Code](#code)). The share sheet and the browser
extension take fewer kinds of link ([below](#where-it-does-not-work)).

## 网易云音乐

A song, an album, a playlist (a chart is one) or an artist link (the fifty songs their
page lists first, as with a YouTube artist link), in any of the spellings the
site and the app use: `music.163.com/#/playlist?id=…`, the app's share text
(`分享…的歌单《…》: https://y.music.163.com/m/playlist?id=… (来自@网易云音乐)`), and the short
`163cn.tv/…` link, which the server follows.

The server reads the list from the web API 网易云's own site uses, without signing in
(`services/netease.ts`). What matters is which songs 网易云 gives out whole: asked for a VIP
song, or one it may not play in this country, it hands over a 30–45 second preview, and
yt-dlp downloads that without complaint. Each song's `privileges` say what this server may
play (`pl`, the bitrate, 0 for none). Many songs are free on the mainland and locked
everywhere else; yt-dlp downloads those whole by retrying from a Chinese address, so the
server asks 网易云 as if from the mainland too (`X-Real-IP`). So:

- a song this server may play comes from 网易云: yt-dlp downloads it, at up to 320 kbps;
- any other comes from YouTube, found by its name, keeping 网易云's cover.

The queue checks the file's length too: a 网易云 download much shorter than the song is
a preview, and fails with a sentence that says so rather than going into the library
(`importQueue.ts`). A 网易云 download does not wait for YouTube's pacing
(`ytThrottle.ts`): it asks YouTube nothing.

Lyrics follow the source. A song from 网易云 gets 网易云's timed lyrics, with the credit
lines it writes as lyrics ("作词 : …", "制作人：…") taken off the start and end, and its
"pure music" answer kept as instrumental. A song from YouTube gets YouTube Music's.
lrclib.net is the fallback for both (`services/lyrics.ts`).

## bilibili

A single video (`BV…` or `av…`), a multi-part video (分P, expanded into one track per part,
or one specific part via `?p=N`), a favorites list (`space.bilibili.com/…/favlist?fid=…` or
`medialist/detail/ml…`), an audio track (`audio/au…`) or audio album (`audio/am…`), a
collection, series or medialist playlist, or a mobile/short share link (`m.bilibili.com`,
`b23.tv/…`). Live rooms (`live.bilibili.com`) are excluded.

The server resolves `b23.tv` redirects safely on bilibili hosts (`services/bilibili.ts`) and
reads bilibili's public web APIs for single/multi-part videos, favorites lists and audio
tracks/albums so every row shows its title, uploader, length and HTTPS cover before anything
downloads (yt-dlp's `--flat-playlist` emits only bare URLs for bilibili lists). Collections,
series and other list pages fall back to `ytdlp.probe`.

Downloads and review previews run through yt-dlp on the server (`services/ytdlp.ts`), outside
YouTube's rate-limit budget (`asksYouTube`). Bilibili's audio CDN requires a bilibili
`Referer` and browser `User-Agent`, which `FoundAudio.headers` carries for both review
previews (`/api/import/listen`) and listen-then-import fetches (`#fetchFound`), and
`ListenService` honours bilibili's `deadline` query parameter when caching stream links.
Covers from `*.hdslb.com` and `*.biliimg.com` are upgraded to HTTPS and allowed by
`PreviewCoverTones`. Lyrics look up YouTube Music by title/artist/duration and fall back to
lrclib.net.

## Spotify

A public playlist, album or track link. The server reads the names and lengths from
Spotify's embed page (`services/spotify.ts`), which needs no sign-in; a private playlist
says so, with the way round it: paste its songs as a list, or a CSV from
[Exportify](https://exportify.net).

## Searching

One line of words with no link in it is a search (`searchQuery`): the box's button reads
**Search**, and opens `/import/search` with the words, which leave the box as a looked-up
link does. A blank line after the words does not count; a second line of words makes it a
list of names, below.

The server asks YouTube Music's song search and 网易云's at once (`services/importSearch.ts`,
ten answers each) and makes them one list. A song both places have is one row, from where a
网易云 list's review would take it: 网易云 when it gives the whole song out, YouTube when it
would give a preview. Pairing two answers as one song is careful, since a wrong pair
downloads someone else's recording: a hit's covers share its name and nearly its length,
and YouTube often spells the original artist in another script (陈奕迅 is Eason Chan):

- a 网易云 song it gives out whole pairs only with a YouTube answer by the same artist, of
  the same name and length; unpaired, it is its own row, from 网易云;
- a 网易云 song it only previews pairs with the YouTube answer the matcher (below) is sure
  of, which means a good match by the song's own artist; short of that it is a row looking
  for itself on YouTube, as on a 网易云 list.

The two lists take turns, YouTube Music's first: for a song 网易云 has no rights to, its
first answers are other people's covers. 网易云's search says on each song what this server
may play of it, so free or VIP needs no second request.

The search page (`ImportSearch.tsx`) is laid out as the review is: Back, then a search
field that searches again as it is edited, then the review's rows (`ReviewRows.tsx`): tap
a cover to hear it, open a row to fix its name or switch between 网易云 and YouTube, "In
library" for a song you have. Nothing starts ticked, and an unticked row looks like any
other; only its box says. Ticked songs stay ticked above the next search's songs under
**Picked**, so a few songs can be gathered over several searches. The foot holds the tags
they arrive with and **Import N songs**, which queues them and goes back to Import.

The search is asked once typing settles (350 ms), only for the latest words, and kept in
the import draft with its ticks, so Back keeps it — Import offers it again ("Search · …,
2 songs picked") while anything is picked — and a reload finds it as it was.

## Several links, or names beside them

Several links are read at once, each on its own. One that cannot be read (a removed video,
a page that is not there) does not take the others with it: their songs are reviewed, and
the review says over them which links it could not read and why, in words
(`lookUpFailure`), never yt-dlp's. Lines with no link in them, pasted with the links, are
song names, looked up as a list of them is; the box says so before the wait ("YouTube song
and 1 song name"). A look-up may take the server two minutes (a YouTube mix, a long list)
before the app gives up on it and says, in the screen's words, "Your library took too long to
answer. Try again in a moment." — a search, Look again and the model's better names wait as
long (`lookUp` in `importSource.ts`). What went wrong stays on the card until the box is
edited: an edit is the next try, and the card goes.

## A list of song names

Words with no link in them are a list (`services/trackLists.ts`):

- **Plain text**, one song per line: `Artist - Title`, `Title - Artist`, `Title by Artist`,
  `Artist — Title`, or just `Title`. Numbering (`1.`, `2)`) and trailing durations (`3:45`)
  are ignored; `(Official Video)`, `[Remastered 2011]`, `feat. …` and similar noise is
  stripped. Whether lines are `Artist - Title` or `Title - Artist` is guessed from the whole
  list (the side that repeats is the artist), defaulting to artist first. A list too short
  to tell is checked both ways: a song the library has the other way round is that song,
  and YouTube Music's answers are scored against both readings, the better one taken
  (`bestReading`).
- **A CSV/TSV export**: Exportify, TuneMyMusic, or Apple Music's *File → Library → Export
  Playlist*. Recognised columns: Track Name / Name / Title, Artist Name(s) / Artist, Album,
  Duration (ms) / Time, Playlist name.

## Finding a song on YouTube

A song known only by its name is looked for with YouTube Music's song search
(`services/youtubeMatch.ts`): one plain web request per song, not a paced yt-dlp run, and
its answers are songs with their artist, album, length and square art. Each answer is
scored 0–1 on title and artist similarity (multiplied, so the right artist cannot rescue a
wrong title), length, and penalties for live, cover, remix and the like unless the name
asks for that version. The version words are read in Chinese and Japanese too (翻自, 伴奏,
现场, DJ版, 女声版, 粤语版, 钢琴版, カバー), and in the answer's album as well as its title:
a concert's album is a live take whatever the song is called. YouTube Music's first answer
gets a little more trust: it is the one it thinks was meant. Chinese names are compared
as pinyin, so 周杰伦 and 周杰倫 are the same; a run of characters is one word
("zhoujielun"), so 忘我 is not found inside 我不曾忘记 just because it shares its characters.

A good score is not enough to take a match unheard. A song YouTube Music does not have is
answered with other people's covers of it, and a cover has the song's name and nearly its
length. So a match is **sure** only when it also is by the artist asked for (`ByArtist`),
which any of these says:

- the two artists are named the same, one of them where several are credited. A name
  written twice counts by either side ("五月天 (Mayday)", "G.E.M.邓紫棋"); a name that only
  holds the artist's ("Daft Punk Tribute Band", 五月天 阿信) is somebody else;
- the answer's artist is a name the library knows the artist also goes by
  (`services/artistNames.ts`);
- both are from the same album, unless the album is named after the song (a single, which
  a cover is too);
- the answer is credited to the artist's own channel. YouTube Music credits 陈奕迅's songs
  to "Eason Chan", which no comparison of names can see. Its artist search is asked for
  the name in the language it is written in (`languagesOf`; Chinese, then Japanese, for a
  name in characters alone), where 陈奕迅 is listed as 陳奕迅
  with the channel those songs carry. Only an artist listed under the very name asked for
  counts (`listedAs`): asked for a name it does not know, the search lists whoever is
  popular. This is one more plain request, asked once per artist and only when the names
  left a good match unsettled.

An answer by the artist is taken before a better-scoring one that is not, so the artist's
own recording wins over a cover that came first. A song that names no artist has nothing
to check, and a good score is enough.

- 0.7 and up, by the artist asked for, is a match taken as it is;
- 0.4 and up otherwise is **not sure**, said on the row, worth a listen, and left unticked
  until it has had one;
- below 0.4 is **not found**: the row has no box and nothing to import.

The review shows at once and fills in as songs are found, eight at a time
(`useFindSongs.ts`), so a long list never waits on one request; Import waits until the
ticked songs are found ("Finding 3 on YouTube…").

## The review

The same review as a YouTube link (`ImportReview.tsx`):

- Each row of a 网易云 list says where it comes from: "网易云", or "YouTube" in amber. A
  weak match says "not sure"; a song being looked for says "Looking…". A computer has a
  From column for it.
- Open a 网易云 row and choose: **网易云** (the whole song, or "Only a preview there" for a
  VIP song, which cannot be chosen) or **YouTube** (found on first choosing it, and kept
  for switching back).
- Open a song found by its name and **Look again**: by its name as it stands now, after
  fixing a title or an artist.
- A row keeps the names it was listed by (网易云's, a pasted list's), and what downloads is
  YouTube's song. So the open row says what YouTube calls it whenever that is not what the
  row calls it, or its length is more than three seconds off (`foundAs`): "YouTube has 晴天
  · 刘瑞琦 · 4:28", in amber when the match is not sure, with YouTube's cover beside it when
  the row wears another. The match's names travel with the row (`youtube.found`).
- A song from 网易云 or YouTube can be heard before importing; a song still being looked
  for cannot yet. Nothing is looked up until a song is played, and the first second or
  several (seven on a Pi) is the server asking yt-dlp where its audio is. Listening is not
  paced against YouTube (`ytThrottle.ts`) and takes nothing from the downloads' budget.
  A song heard and then imported within a few hours is fetched from the same link,
  with no second lookup and no turn at YouTube (`ListenService.known`).

Songs already in the library are "In library" by the usual rule (`alreadyHave.ts`): the
source link, a 网易云 song in any spelling, or the name and length.

## Where it does not work

- The share sheet and a link sent from another device have nobody to review them: every
  song is found on YouTube before enqueuing, and one not found is left out.
- The browser extension still reads YouTube pages and links only.

## API

| Method | Path | Notes |
|---|---|---|
| `POST` | `/api/import/preview` | `{ url }`: links or song names → `{ kind, playlistTitle, from, items }`. Each item says its `source`, its `netease` song, and its `youtube` match (`looking` until found, then with what YouTube calls it as `found`). |
| `POST` | `/api/import/search` | `{ query }`: words → `{ items }`, review rows from YouTube Music and 网易云, a song both have once. |
| `POST` | `/api/import/find` | `{ tracks }` (up to 25) → `{ found }`, one YouTube match or null per track. |
| `GET` | `/api/import/listen?url=` | A YouTube, 网易云 or bilibili song's audio, for hearing it on the review. |

## Code

- `packages/shared/src/links.ts` — `neteaseLink`, `bilibiliLink`, `spotifyLink`, `isNeteaseUrl`, `isBilibiliUrl`.
- `packages/shared/src/schemas/import.ts` — the review's `source`, `netease`, `youtube` and `from`.
- `apps/server/src/services/netease.ts` — 网易云 lists, privileges and lyrics.
- `apps/server/src/services/bilibili.ts` — bilibili short-link resolution, videos/分P, favorites lists and audio.
- `apps/server/src/services/spotify.ts` — Spotify's embed page.
- `apps/server/src/services/trackLists.ts` — text and CSV.
- `apps/server/src/services/youtubeMatch.ts` — scoring, who an answer is by, and the YouTube Music search.
- `apps/server/src/services/youtubeMusicLists.ts` — `songsBy` (a search's songs with their artists' channels), `artists`.
- `apps/server/src/services/importPreview.ts` — every kind of paste into one review.
- `apps/server/src/services/importSearch.ts` — a search's two lists as one.
- `packages/client/src/import/model.ts` — `describePaste`, `searchQuery`, `withFound`, `chooseSource`, `lookAgain`.
- `apps/app/src/features/import/useFindSongs.ts`, `ImportReview.tsx` — the review.
- `apps/app/src/features/import/ReviewRows.tsx` — the review's rows, which a search's songs share.
- `apps/app/src/features/import/SourceChoice.tsx`, `review.model.ts` (`foundAs`) — where an open row's song comes from, and what YouTube calls it.
- `apps/app/src/features/import/ImportSearch.tsx`, `useSongSearch.ts`, `importDraft.model.ts` (`withSearchResults`) — searching.
