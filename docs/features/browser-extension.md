# The browser extension

Import the song you are already listening to. A button in the YouTube page, a
popup in the toolbar, and a right-click item anywhere — each of them hands a
link to your server, which does the fetching. When the server is not answering,
the link waits in your bucket until it is.

**Where:** a computer's Chromium browser: Chrome, Edge, Brave and Arc. Firefox and
Safari are not built (see [What it does not do yet](#what-it-does-not-do-yet)), and a
phone has the share sheet instead ([share-to-import.md](share-to-import.md)). The code is
`apps/extension`, laid out in [How it is put together](#how-it-is-put-together).

---

## Installing it

```bash
npm run build:extension
```

Then in Chrome: **chrome://extensions** → turn on **Developer mode** → **Load
unpacked** → choose `apps/extension/dist`.

It is not in any store, so this is the way to install it. The extension carries
a fixed key, so its address is always
`chrome-extension://ojgfoohmmkangonahnbdpelfgmkjkfpi` — which is what your
server already allows, with nothing to configure.

`npm run zip --workspace @selfmp3/extension` writes
`apps/extension/release/selfmp3-extension-<version>.zip` if you want to keep a
copy or upload one.

## Connecting it

The options page opens the first time you install it, and from the gear in the
popup after that. **Sign in with Google** — the same account as your phone and
the app — and there is nothing to type: your server's addresses and token come
with every sync, in the snapshot the server writes to your bucket, and the
extension tries them all each time it needs one. That is the shared server
([shared-server.md](shared-server.md)) once any of your devices has joined it.

**The extension never joins a server itself.** The app joins the shared server
by itself the first time it is opened, when your bucket names no server yet
("Joining" in shared-server.md). The extension does not, because the app's
**Remove** in Settings › Account › Computers is remembered in that device's own
storage, which the extension cannot read: joining from here could put back a
computer you had just removed, with nothing on the extension's side to show it
or take it back. So while your bucket names no server, or names one that no
longer takes your library's token (one you removed, which cannot write the
snapshot that would stop naming it), the link waits in your bucket as it does
while the server is asleep, and the popup and the options page
say *No computer works for your library yet* and offer **Open self.mp3**. Once
the app has joined, the shared server writes a snapshot naming itself, and the
extension finds it there at its next look, as it finds any server.

Importing still goes through the server, because the server is what runs yt-dlp.
What signing in changes is what happens when the server does not answer: the
link is written into your bucket instead, and the server fetches it the next time
it is reachable. See *Importing while your server is away*, below.

**Or point it at one server.** Under the sign-in there is still an address,
for a server this computer can reach that your bucket does not name — a
development server on `http://localhost:4600`, say. An address here is tried
before the ones from your sync.

A token is asked for only if that server turns out to want one, so the page tries
the address on its own first and the token field appears if the server refuses
without it. Pointed at `localhost` on a server holding one library it will not:
a server does not ask its own machine for a token. Anywhere else it will, and the
token is your library's on that server, kept in the server's `data/hub.json`
([INSTALL.md](../INSTALL.md#the-selfmp3-command) says how to find it), and the server's
log prints it when it starts holding a single library.

The address is checked before it is kept: it has to answer, and the token, where
there is one, has to be right. Every server needs a bucket, so a typed address
still serves a library that lives in one. Everything the extension knows — the session, the
token, your copy of the library — lives in the extension's own storage, which no
web page can read, not even the script it runs inside YouTube.

## What it does

**The pill, in the page.** On a YouTube, YouTube Music or m.youtube.com watch
page there is a **self.mp3** pill beside Like, in the accent with the app's note
mark. It says *In library* when the song is already yours; otherwise pressing it
imports the song with the tags your last import went in with, and it follows
it — *In the queue*
while the song waits its turn, then a turning ring and *Importing 40%* — to a
green *Added · Undo*. Hovering a song on its way says the page can be left: the badge
counts it and a notification says when it is in. Pressing *Added · Undo* takes the song back
out of the library, on every device, and the pill offers it again. Left in your bucket it says
*Waiting for your server*. It finds its place from the address, so it follows
you from video to video without a reload, and it is not drawn where there is no
song.

**A mark on the songs you have.** The app's note on a small accent coin sits on
every song row that is already in your library: YouTube Music's Up next, its playlists,
albums and search results, and the playlist beside a YouTube watch page. It
goes before the duration, or after the title where a row has no duration. On
YouTube's video cards (Home, a channel's videos, search results and the column
beside a watch page) it sits on the thumbnail's top-left corner. A mix or a
playlist card gets none, though its link names a song: the list is not yours.
A row is yours when its video is the one you imported, so the album track and
the music video of one song are two different rows. In Up next, a row with a
Song/Video switch counts as yours when either half is. A song you import from
the pill gets its mark at once. One imported or removed in the app shows
within five minutes.

**The popup, from the toolbar.** The same song, with everything to decide first:
the title tidied out of the video's own (see the importing section of the
[README](../../README.md)) and the artist, both fields you can change before it
is saved, and your tags, with the ones your last import went in with already
picked, so a session of songs is tagged once. **+ new** makes a tag there and then; a name you already
have picks that tag instead of making a second. There is no playlist to choose:
an import only ever tags, and playlists are made in the app from songs you have.

It has a state for each way this goes: the song, one already in your library
(*In your library since 12 Aug · played 41 times*), an import in progress, one
that landed, and the server's own words when a link cannot be read — a private
video, say. On a page with nothing to import it offers a box to paste a link
into, under the last few songs you imported.

**A playlist, an album or an artist.** The popup lists what the link holds, and
every song is coming in — *4 of 6 coming in* — unless you click the far end of
its row, which dims it and says *Left out*; click again to bring it back. Songs
you already have are dimmed and say *Yours already*. Click any name and its title
and artist become fields. There are no checkboxes, and no playlist is made of
them. Long lists show the first eight and a link to the full review on the
Import screen.

**Right-click, anywhere.** *Import link to self.mp3* takes any link — a YouTube
one, or anything else yt-dlp can read — with no tags. *Import with tags…*
opens the popup on that link instead. Both work on a link, on selected text
holding one, or on the page you are reading.

**Importing while your server is away.** Signed in, the extension asks your
server directly whenever one of its addresses answers, and when none does it
writes the link into your bucket instead — your server downloads it the next
time it is reachable, and it arrives in your library with the sync after that. The
header says which is happening: *Your server* (its address on hover), or *Via
your bucket*.

What that costs is the *looking*, not the importing. Only your server can read a
link at all, so through the bucket there is no title tidied out of the video's,
no track list to go through, and no playing a song before it is added: the popup
says *Your server is asleep*, takes the link as it is with your tags (**Keep it
for later**), and says *Waiting for your server* until it has been taken — or
*Kept for later* when no computer works for the library yet, since then there is
no server to wait for until one is connected in self.mp3.
*Don't bother* calls one off. A playlist goes in whole — your server skips what
you already have.

**The toolbar counts.** While imports you started here are going, the button
carries their number; when they finish, one notification says what landed —
*2 songs added · City pop night drive · 1 couldn't be downloaded*. Imports from
anywhere else — your phone's share sheet, a folder scan — are not counted, so
the badge is only ever about what you did here.

## What it does not do yet

- **Anything but Chromium.** Firefox needs a little of its own, and Safari would
  ride along inside the Mac app.
- **Read what is on the page.** It knows the address of the tab you are on and
  nothing else — no watch history, no page contents.

## What it asks Chrome for

| Permission | What for |
|---|---|
| `activeTab` | the address of the tab when you open the popup |
| `identity` | the Google sign-in window, and the address it comes back to |
| youtube.com, m.youtube.com, music.youtube.com | the pill and the checks in the page |
| `contextMenus` | the two right-click items |
| `notifications` | one notice when a batch of imports finishes |
| `alarms` | keeping the badge right when Chrome has stopped the worker |
| youtubei.googleapis.com, *.googlevideo.com, www.google.com/js/th/ | carrying the web app's requests to YouTube, so a song can be downloaded in the browser ([client-download.md](client-download.md)) |
| `declarativeNetRequestWithHostAccess` | saying `Origin: https://www.youtube.com` on those requests, which YouTube refuses from any other origin; one static rule, for the extension's own requests only |
| `cookies` (optional) | reading the `SAPISID` cookie, to sign the web app's player requests ([client-download.md](client-download.md), "Signed in"). Not held at install: taken on the click that turns *Use my YouTube sign-in* on in the options (Chrome shows no prompt for it, as it carries no warning), and given back when the option is turned off |
| `externally_connectable` (the app's pages) | the port those requests arrive on |
| `storage` is **not** asked for | what it keeps lives in the extension's IndexedDB, which content scripts cannot read |

## How it is put together

| What | Where |
|---|---|
| The one part that talks to a server: the connection, the library index, the handlers | `apps/extension/src/background/` |
| Which way in wins — the server, or the bucket | `apps/extension/src/background/connection.ts` |
| Your copy of the library, and the session behind it | `apps/extension/src/background/cloud.ts`, `cloudPlatform.ts` |
| The typed door between the pages and that worker | `apps/extension/src/bridge.ts` |
| The popup: what it shows, and what draws it | `apps/extension/src/popup/popup.model.ts`, `views.tsx`, `forms.tsx` |
| The pill: where it goes, what it is, when to look again | `apps/extension/src/content/` |
| The checks on song rows: which rows, where the check goes, and the script that reads Up next's videos | `apps/extension/src/content/rows.ts`, `checks.ts`, `videoIds.ts` |
| The badge and the notification | `apps/extension/src/background/jobs.model.ts`, `watcher.ts` |
| What Undo may take back out: the imports this extension started in the last hour | `apps/extension/src/background/recent.ts` |
| Options | `apps/extension/src/options/` |
| The look: the app's tokens, written into CSS by every build, and the parts both pages share | `apps/extension/scripts/theme.mjs`, `apps/extension/src/ui/` |
| The end-to-end specs, and the fake server they run against | `apps/extension/verify/` |
| Carrying the app's requests to YouTube, and the rule that dresses them as YouTube's | `apps/extension/src/background/ytProxy.ts`, `apps/extension/rules/youtube-origin.json` |

Two rules the code keeps, and the reasons:

- **Only the worker talks to a server.** It holds the address, the token and the
  Google session, and a script running inside youtube.com can reach none of
  them. Chrome would block that script from reaching a local address anyway,
  which is a second reason for the same arrangement. It is also the only place
  your copy of the library lives: two copies would hand out the same log
  sequence number twice, which is the one thing the bucket cannot survive.
- **A content script is treated as the page it runs in.** It has a channel of its
  own that can do two things: hand over a link and be told what the pill should
  say, or name some videos and be told which of them are yours. It is never
  told your tags, your playlists, your server's address or its token.

What is not built yet is in [`docs/FEATURE_TODO.md`](../FEATURE_TODO.md).

## The look

The popup, the options page and the pill are drawn as the app is (docs/ui-mock
`S2`, `E1`–`E5`): tone on tone with no hairlines, pills, a dot chip per tag that
turns white when chosen, the accent only on the button that commits something,
Bricolage Grotesque for the name and a list's title, and Instrument Serif for the
options page's headline. Dark first, and Paper when the system is light. The
popup stays 360 wide.

**The options page** is one centred column (A1 on the Oct 31 canvas): the
name and **Open self.mp3**, the headline, then one card for the connection
(B1). Signed in, the card names the account and draws where an import goes —
*This browser → Your server → Your library* in green while the server answers,
*This browser → Your bucket* then a dashed line to the server while it sleeps,
or the amber *No computer works for your library yet* with **Open self.mp3**.
Signed out, the card is one step, **Sign in with Google**, and an address that
stopped answering is named under it with **Forget it**. Then *Three ways to
save* (C1), each with a small drawing — the pill beside Like, the right-click
item, the toolbar popup — faded until you sign in. The address is a row at the
foot (D1), *Connect by address instead*, that opens in place; a token field
appears only once the server has asked for one, and a connected address
becomes a row of its own with **Forget**. Nothing about buckets, servers or
sync shows on the page as it first opens.

**The tokens are not copied.** `apps/extension/scripts/theme.mjs` reads the
compiled tokens from `packages/client` (`darkPalette`, `lightPalette`, `radius`,
`type`, `fonts`…) and writes every one as a custom property into
`src/ui/theme.css`, and the two faces' `@font-face` rules into `src/ui/fonts.css`.
`npm run build:extension` runs it before bundling, so the extension is always in
step with the app it was built beside; both files are git-ignored, as a checked-in
copy is one that drifts. `node apps/extension/scripts/theme.mjs` writes them
without a build. `scripts/theme.test.mjs` holds the output against the tokens and
fails if any stylesheet in the extension names a token the theme does not have,
or writes a colour of its own.

- **The hue is fixed** at the default, 268. The accent is a setting of each
  device in the app; the extension has no settings of its own and gets none.
- **The faces are bundled**, from the same `@expo-google-fonts` files the app
  embeds, into `dist/fonts/`. Not Google Fonts at run time: the extension talks
  only to your server and your bucket, and a popup should not wait on a network
  to draw its title.
- **The pill** carries the same `theme.css`, as text, into its shadow root — the
  content script's build loads `.css` as text for that. Its custom properties sit
  on `:host`, which YouTube's CSS never names. It keeps the system face: a font
  cannot be declared from inside a shadow root.
- **A tag's dot** comes from `tagColors()` in `packages/client`, for both schemes,
  handed to the chip as two custom properties.

## Shape

Three places code runs, and one rule: **only the background talks to a server
or the doorman.**

```
 youtube.com tab                 extension origin (chrome-extension://<id>)
┌───────────────────────┐       ┌──────────────────────────────────────────────┐
│ content/youtube.ts    │ msg   │ background/index.ts (service worker)         │
│  page kind, the pill  ├──────►│  connection: server direct, else bucket (I3) │
│  no network, no token │◄──────┤  api (createApi) · replica (bucket)          │
└───────────────────────┘       │  job watcher → badge, notifications (F1)     │
                                │  context menus (B2) · library link index     │
 popup.html (?url= for a link)  │                                              │
┌───────────────────────┐ msg   │  secrets in IndexedDB, never storage.local   │
│ React DOM: A and C    ├──────►│                                              │
└───────────────────────┘       └──────────────────────────────────────────────┘
 options.html: connect (Google, or address + token)
```

Why the background owns the network:

- **One writer.** The replica's outbox must never reuse a sequence number; one
  context holding it is the simplest way to keep that true.
- **Secrets stay out of pages.** `chrome.storage.local` is readable by content
  scripts, and content scripts run inside youtube.com. The doorman session and
  the server token live in the extension origin's IndexedDB, which no content
  script can open.
- **One poll loop.** The badge and the notifications need something that
  outlives the popup.

**The bridge** (`src/bridge.ts`) is the only door between contexts, following
`packages/desktop-bridge`: every message type has a zod schema for its request
and its reply, checked on both sides. The popup wraps bridge calls in React
Query; the content script calls them directly.

### Connecting (I3)

The options page offers two ways in:

1. **Sign in with Google** — the same account as every other device. The
   background opens the replica with an extension `CloudPlatform`:

   | Member | Extension |
   |---|---|
   | `store` | IndexedDB, a copy of `apps/app/src/ports/idbStore.web.ts` |
   | `fetch`, `randomBytes`, `decodeText` | `fetch`, `crypto.getRandomValues`, `DecompressionStream('gzip')` as in `cloudPlatform.web.ts` |
   | `returnUrl` | `https://<id>.chromiumapp.org/` |
   | `openSignIn` | `chrome.identity.launchWebAuthFlow`, then read `#signin-code` and call `claimSignIn` |
   | `deviceKind` | `'extension'` |
   | `onWake` | the worker's `online` event |

   The server's addresses and token come from the snapshot in this copy of
   the library (`Cloud.server`, which is `peekCloudLibrary(...).server`), as
   they do for the app, and each address is asked as the app asks it
   (`askAddress`: the server's id first, then the token). Unlike the app's
   `GET /api/cloud/server`, a snapshot naming none, or naming a server that
   refuses the token, is not followed by a join (`automatic` in
   `packages/replica/src/sharedServer.ts`): the route is the bucket with
   `noServer` set, and the status carries it to the pages (*Connecting it*,
   above).

   Sign-in starts from the **options page**, not the worker: `beginSignIn`
   saves the attempt before opening the window, but the code comes back only in
   the redirect, and a worker suspended during a slow Google sign-in would lose
   it. The page lives as long as its tab. Connecting also opens the library
   once, so the first download (1.3 MB gzipped at 5,000 songs) happens there
   and not on the first popup.

   After recording a change the background calls `flushCloudChanges()` straight
   away, and opens the library whenever the worker starts with a non-empty
   outbox: the 1.5 s timer does fire, but a worker stopped before it leaves the
   change waiting for the next open. A write the doorman refuses is retried
   under the same seq and never reported, so the popup shows an outbox that has
   not emptied for a minute as not sent yet.
2. **A server address and token** typed in, for a server the bucket does not
   name.

Before a preview or an import, and each time the popup opens, the background
probes every candidate address with `reachServer` (`packages/client`) and keeps the answer for 60 seconds. The header pill shows what won:
"Your server" or "Via your bucket".

The two paths do not offer the same things, and the popup must not pretend
they do:

| | Server direct | Via the bucket |
|---|---|---|
| Details before importing | Preview; title and artist editable | No preview. The tab's own title (or the link's host) shown read-only, with "Your server will read the details when it fetches this." |
| Tags | The server's ids; "+ new" is `POST /api/tags` | The replica's ids, mapped to uids by `requestImport`; "+ new" is the replica's own tag route |
| C: a playlist's tracks | Listed, every one coming in unless left out, names editable | Not listed; the whole list is kept for later (the server skips what you have) |
| A playlist | Never: an import only tags | Never: `requestImport` sends no playlist |
| Progress | Job step and percent | Request state from the next snapshot |
| Cancel | `cancelImport` | `cancelCloudImport` |
| Already have | Link index + preview `alreadyHave` | Link index from the replica's songs |

Tag ids from one path are never used with the other: a connection object
carries its own api, and everything the popup shows is read through it.

## The popup, state by state

`popup.model.ts` turns five inputs into one state: the page kind (from the tab
URL through shared's `youtubeVideoId`, `youtubePlaylistId`, `youtubeMusicAlbum`,
`youtubeChannel`), the connection, a hit in the link index, the preview, and a
job for this link. It is pure and has the most tests. The same file holds what
the forms decide without drawing: which chip is on, what "+ new" makes of a name,
a list's rows coming in, left out or yours already, and the request each form
sends — tags, and never a playlist.

| State | Shown when | Drawn as |
|---|---|---|
| Sign in to find your server | Not signed in, and the address typed into the options does not answer | Sign in with Google first, Try again, and the address that did not answer under them; the header says *Not signed in*. Signing in finds the server, so a dead address is not put forward as the server being down |
| Not a music page | No YouTube link, or no page kind | Paste box (one link or twenty) and the last five imports |
| Looking up | Preview running (yt-dlp, ~2–3 s) | The song card as a skeleton, with the page title |
| Song (`E1`) | Single, not in the library | Card with the title and artist as fields, "Tidied from …" when `tidyVideoTitle` changed it, tag chips with the last import's tags on, "+ new", Import to your library |
| Already in your library | Link index hit, or `alreadyHave` | "In your library since … · played N times", Open in self.mp3, Import anyway |
| Playlist, album, artist (C, `E2`) | `kind: 'playlist'` | "4 of 6 coming in"; rows whose name opens title and artist fields and whose far end says "Left out" when clicked; "Yours already" rows dimmed; tags; "Import N songs"; "Open the full review" past eight |
| Importing | A job for this link is not finished | Step label, a bar while downloading, Cancel while it can still be cancelled |
| Added | Job done | The tags it got, that the phone has it after its next sync, and **Undo** when this extension put it in within the hour |
| Your server is asleep | Bucket mode, a link not left yet | The link, tags, Keep it for later |
| No computer works for your library yet | The same, with a bucket that names no server, or one that refuses the library's token | The link, tags, Keep it for later, and Open self.mp3 to connect one |
| Waiting for your server | Bucket request `waiting` | The sentence from the mock |
| Can't import | Job `error`, or the preview refused | The server's own message, which already names the fix |

Two small corrections to the mock, found in the code:

- The added state shows the tags but not BPM and key: analysis runs after an
  import finishes, so they are rarely known in time.
- The cleaned title for the example is アイドル, not "Idol". The tidy rule
  takes what is inside 「」; it does not translate.

**Open in self.mp3** opens the app, which is `DEFAULT_APP_URL` in
`packages/shared/src/cloud.ts` (`https://xiao215.github.io/selfmp3`) whichever
way the extension is connected: the server's own address serves only its admin
page, not the app. After an import, and from the queue's footer, it opens
`<app>/import`, where the queue is; from a song already in the library it opens
the app's front page. **Open the full review** opens `<app>/import?url=<link>`,
which the Import page understands from the share target.

---

## The pill (B1) and the menu (B2)

- The content script runs on `www.youtube.com`, `m.youtube.com` and
  `music.youtube.com`. The page kind comes from the URL alone (`pageKind`):
  only `/watch?v=` gets a pill, whatever `list=` says. YouTube Music's album
  links turn into `/playlist?list=OLAK5uy_…`, and its artists are `/@handle`.
- **Not on a live stream** (`live.ts`), nor one still to start: until it ends
  there is nothing to import. The address cannot say, and the player's classes
  and badge follow playback, so the player's own answer is read
  (`#movie_player.getPlayerResponse().videoDetails.isLive` / `isUpcoming`),
  which only the page's world can call. The content script fires
  `selfmp3-live-ask` on the document; the page-world script answers inside that
  `dispatchEvent` by writing the live video on `<html data-selfmp3-live>`. The
  answer names its video, so the last video's answer, for a moment after an
  in-page navigation, is not taken for this one; going from a song to a live
  stream, the pill leaves once the player has the stream. Tried on all three
  sites on 2026-11-22. The server's yt-dlp download (`--break-match-filters`,
  exit 101) and a device's download refuse one too, in one sentence
  (`LIVE_STREAM_REFUSAL`), for the popup and the menu, which go by the address.
- **When to look again.** One `ensure()` runs at start; on the Navigation API's
  `currententrychange` (available in the content script's world, fires within
  10 ms of every URL change on all three sites, Back included); on
  `yt-navigate-finish` on www as a backup; and from a `MutationObserver`
  debounced to 200 ms. The observer matters: YouTube redraws the button row
  1.1–1.7 s after each navigation and deletes whatever was put in it.
- **Where it goes** lives in `anchors.ts` alone. The first *visible* match wins,
  because the last watch page stays in the DOM, hidden:

  | Site | In order |
  |---|---|
  | www | `ytd-watch-metadata #top-level-buttons-computed` (prepend, left of Like; repaired after each navigation) · `ytd-watch-metadata #owner` (append) · `ytd-watch-metadata #top-row` (append) |
  | m. | `ytm-slim-video-action-bar-renderer .slim-video-action-bar-actions` (prepend) · `ytm-slim-video-action-bar-renderer` |
  | music | `ytmusic-player-bar .right-controls-buttons` (prepend; visible during ads and at 800 px) · `ytmusic-player-bar .middle-controls-buttons` (hidden during ads and when narrow) |

  Never a sibling of `#actions-inner` or `#menu`, where YouTube's CSS stretches
  it. No visible anchor within 5 seconds means no pill, and there are at most
  five repairs per URL: below ~600 px YouTube Music hides its bar, and an
  uncapped observer loops. It never throws into the page.
- The pill is `document.createElement('selfmp3-pill')` with a closed shadow
  root and an inline layout style on the outer element: content scripts have no
  `customElements`, and `:host` rules lose to YouTube's CSS. The video id is
  read from `location` at click time, since the row lags the URL by a second.
  Its states: **self.mp3** → **In the queue** → **Importing 40%** → **Added ·
  Undo** → **In library**, or **Waiting for your server** when the link went to
  the bucket. Cancelling a song still on its way is in the popup.
- Unit tests use small hand-written fixtures of those structures in jsdom, with
  `isVisible` and the navigation source passed in, since jsdom has neither
  layout nor the Navigation API.
- A click sends `quickImport {url}`. The background resolves the connection.
  Direct: preview, stop at "In library" if `alreadyHave`, otherwise enqueue
  with the tidied title, the last import's tags, no playlist.
  Bucket: `requestCloudImport({url})`. The pill follows the job through the
  same watcher as the badge.
- v1 shows the pill on watch pages only. Playlist pages use the popup (C).
- **Menus:** "Import link to self.mp3" (the same quick import) and "Import with
  tags…", on links on any page and on the page itself on YouTube. `E4` draws the
  second as "With tags and a playlist…"; the popup it opens has no playlist, so
  the words say only what it does.
  The second opens `popup.html?url=` in a small window (`openPopupWindow` in
  `background/menus.ts`), the popup with a link given instead of a tab, because a context-menu click cannot open the
  action popup reliably.

## Undo

The pill and the popup offer **Undo** on a song this extension imported in the last hour,
once it has landed. It removes the song from the library, on every device, as the app's
Remove does. A content script is treated as the YouTube page it runs in, and naming any
video must not delete a song. So the worker keeps the imports it started
(`background/recent.ts`): the link, when, the side it went through (a server's address or
the bucket) and its job or request. Undo removes only those songs, through the same side, since a
song's id is that side's. A song from the phone, the app, or an import older than the
hour is removed in self.mp3. An undone link is kept as undone, because its finished job
stays in the server's queue and would otherwise read as *Added* again. Both pages ask the
worker (`undoState`, `undo`; the pill's `pillUndo`) rather than deciding themselves.

## The checks on song rows (D1)

- **Which rows** live in `rows.ts`, per site: `ytmusic-player-queue-item` (Up
  next), `ytmusic-responsive-list-item-renderer` (playlists, albums, search;
  an artist's or an album's row links elsewhere and is skipped) and
  `ytd-playlist-panel-video-renderer` (the playlist beside a www watch page).
  On www, the video cards too: `yt-lockup-view-model` (Home, a channel's
  videos, the column beside a watch page) and the older `ytd-video-renderer`,
  `ytd-rich-grid-media` and `ytd-compact-video-renderer` (search). A card's
  mark sits over its thumbnail (`yt-thumbnail-view-model`, or `a#thumbnail`),
  top-left, the corner YouTube leaves empty. Every card's link carries
  `list=RD…&start_radio=1` now, a single video's too, so a mix is known by its
  stacked thumbnail (`yt-collection-thumbnail-view-model`) and skipped; an ad's
  picture links to an ad server and is skipped by its link. Shapes from the
  live pages of 2026-11-13. m.youtube.com has no rows here.
- **Up next has no links.** A queue row's video is only in the data Polymer
  hands it, a property the page's own JavaScript sets, which a content script
  cannot see from its own world. So a second, tiny script runs in the page's
  world (`"world": "MAIN"` in the manifest; on all three sites for `live.ts`,
  the stamping on YouTube Music only): `videoIds.ts` reads `data.videoId`, plus both halves under a Song/Video
  wrapper, and writes them on the row as `data-selfmp3-videos`. It asks
  nothing of the extension. Polymer reuses rows as the queue moves, so it
  writes again after every change, and the content script watches that
  attribute and `href`s as well as added nodes.
- **Asking.** `checks.ts` sends the videos it has not seen as one `owned`
  request on the page channel: at most 500 at a time, valid video ids only.
  The worker answers from the same link index as `songFor`, reading the library
  version once per question. Answers are kept for five minutes, and the old
  answer keeps drawing while the new one is asked, so checks do not blink. A
  question the worker could not answer counts as "not yours" for the same time.
- The mark is a `selfmp3-check` element with a closed shadow root, like the
  pill: the pill's note mark in `--on-accent` on a 20 px `--accent` coin. A
  plain green check came first and read as one of YouTube's own marks.

## The watcher (F1)

- Every import the extension starts on the server is a **batch**: the job ids
  one click created, kept in the worker's IndexedDB with everything else. A
  link left in the bucket is not one: there is no job to follow until the
  server takes it, and the popup's footer counts what is still waiting.
- While a batch is open the background polls `importQueue()` every 2 seconds
  while it is awake. A `chrome.alarms` alarm
  every 30 seconds, Chrome's floor, wakes it if it was suspended. The alarm's
  reads slow down while nothing changes — every alarm at first, then a minute,
  two, five, ten, twenty between them — and start over when something does.
  Every read finds the route first, and finding the route lists the bucket,
  which counts listings against a daily allowance (docs/SYNC.md, "Caps"): a
  batch that could not finish kept the badge reading all day, and that was
  the allowance.
- **Badge:** the number of unfinished jobs across open batches. A red "!" once
  a batch finished with a failure, cleared when the popup opens. Nothing while
  idle.
- **One notification per batch**, with copy from `jobs.model.ts`: "Idol added",
  or "18 songs added · City pop night drive · 1 couldn't be downloaded". A click
  opens the app's Import page.
- The **link index** (`linkIdentity → song`, so every form of a video's link
  is one song) is rebuilt when `GET /api/library/version`
  (direct) or the cloud library (bucket) changes, and stored in IndexedDB so the
  popup's "already have" answer is instant.

---

## What the spike settled

Four questions that could have changed the design were answered with a scrap MV3
extension before anything was built (2026-09-15, Playwright's Chromium 153,
headless). Code comments cite them by number.

| Question | Answer | What it changed |
|---|---|---|
| 1. Local network: can the worker `POST` to a loopback, LAN, `100.x` or `https://….ts.net` server? | The worker and extension pages reached loopback and a local-marked address with no Local Network Access block, preflight header or prompt. Chrome sends `Origin: chrome-extension://<id>` on every POST, with or without host permissions. A content script on a public page is blocked before the request leaves. | The server lets the extension's fixed origin through (`EXTENSION_ORIGIN` in `packages/shared/src/origins.ts`); no host permission for the server; only the background talks to it |
| 2. Sign-in: does `launchWebAuthFlow` come back with the doorman's code? | `launchWebAuthFlow` (`interactive: true`) returned `https://<id>.chromiumapp.org/#signin-code=…` with the fragment intact, once the doorman listed the extension's addresses in `APP_ORIGINS`. The replica needed no change. | Sign-in from the options page |
| 3. Replica in a worker | Runs unchanged. At 5,000 songs: cold open 150 ms (620 ms with 150 ms added per request), 45 ms after a worker restart, 3.9 MB of IndexedDB, a 36 KB gzipped bundle. No seq reused across worker and browser restarts; 600 concurrent `store.update`s from the worker and a page ended at 600. | The full replica, no log-only fallback; explicit flush; first open while connecting |
| 4. The pill's anchors on YouTube and YouTube Music, across in-app navigation | Exactly one pill on every watch page on all three sites, through sidebar clicks, Back and every page type; none elsewhere. | The pill section above |

Not testable headless: Tailscale addresses, real Chrome (it ignores
`--load-extension`), and a real Google sign-in. They are on the by-hand list in
[`docs/FEATURE_TODO.md`](../FEATURE_TODO.md).
