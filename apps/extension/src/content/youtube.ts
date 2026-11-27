import { youtubeWatchUrl } from '@selfmp3/shared'
import { pageKind } from '../pageKind.js'
// The generated tokens (scripts/theme.mjs), as text for the pill's shadow root.
import THEME from '../ui/theme.css'
import { findAnchor, siteOf } from './anchors.js'
import type { PillState } from '../bridge.js'
import { askPage } from './ask.js'
import { createChecks } from './checks.js'
import { isLive } from './live.js'
import { createPill, PILL_TAG, type PillHandles } from './pill.js'
import { VIDEOS_ATTRIBUTE } from './videoIds.js'

/**
 * The pill on YouTube, YouTube Music and m.youtube.com (B1).
 *
 * The page's kind comes from the address — only a watch page gets a pill, and
 * not while its video is live (live.ts) — and the video id is read from the
 * address at click time, because for about a second after an in-page
 * navigation the row still belongs to the last video.
 *
 * Three things learned from trying this on the live pages (docs/features/browser-extension.md,
 * "What the spike settled", question 4):
 *   - the Navigation API fires within 10 ms of every URL change, on all three
 *     sites and on Back, where `yt-navigate-finish` exists only on www;
 *   - YouTube redraws its button row a second or so after each navigation and
 *     throws away whatever was in it, so the pill is put back by an observer;
 *   - below about 600 px YouTube Music has no player bar at all, so "no visible
 *     anchor" has to mean "no pill" rather than "look again forever".
 */

const LOOK_FOR_MS = 5_000
const LOOK_EVERY_MS = 100
const SETTLE_MS = 200
/** Per address: enough to survive YouTube's redraws, few enough to stop a loop. */
const REPAIRS = 5
/** Following an import of ours: the first look, then closely while it downloads, for the percentage. */
const FOLLOW_FIRST_MS = 1_000
const FOLLOW_IMPORTING_MS = 1_500
/** A song waiting its turn in a long queue is asked after only every so often. */
const FOLLOW_QUEUED_MS = 10_000

let pill: PillHandles | null = null
let repairs = 0
let seenUrl = ''
/** The video whose import is being followed, if any (`follow`). */
let following: string | null = null

const site = siteOf(location.hostname)

/** The note mark on each song row that is yours, on any page of the site (checks.ts). */
const checks = site
  ? createChecks({
      document,
      site,
      ask: async videoIds => {
        const reply = await askPage({ type: 'owned', videoIds })
        return reply.ok ? reply.value.videoIds : null
      },
      theme: THEME,
    })
  : null

/** The address last read, and its video: the observer below asks on every mutation YouTube makes. */
let readHref: string | null = null
let readVideoId: string | null = null

function videoIdNow(): string | null {
  if (location.href !== readHref) {
    readHref = location.href
    const kind = pageKind(readHref)
    readVideoId = kind.kind === 'song' ? kind.videoId : null
  }
  return readVideoId
}

/** Take every pill away this instant: another one is going into the same row. */
function removePills(): void {
  for (const old of document.querySelectorAll(PILL_TAG)) old.remove()
  pill = null
}

/**
 * The page is not a song's any more, so the pill leaves rather than vanishing.
 *
 * Only the one pill we are holding gets the exit: a leftover from one of
 * YouTube's redraws is not something anyone is watching. A pill already on its
 * way out is left to finish, because `ensure` runs again on the very mutation
 * its own removal causes.
 */
function dismissPills(): void {
  const going = pill
  pill = null
  for (const old of document.querySelectorAll(`${PILL_TAG}:not([data-leaving])`)) {
    if (old !== going?.element) old.remove()
  }
  going?.leave()
}

/** Ask what the pill should say, and draw it; what it was told, or null when the worker did not answer. */
async function refresh(videoId: string): Promise<PillState | null> {
  const reply = await askPage({
    type: 'pillState',
    url: youtubeWatchUrl(videoId),
  })
  if (!reply.ok) return null
  if (pill && pill.videoId === videoId) pill.draw(reply.value)
  ownedIfIn(videoId, reply.value)
  return reply.value
}

/** The song is in the library now, so its rows in the queue say so too. */
function ownedIfIn(videoId: string, state: PillState): void {
  if (state.state === 'have' || state.state === 'added') checks?.markOwned(videoId)
}

/**
 * While an import of ours is going, keep the pill's percentage moving.
 *
 * One video at a time: an import started on the next song takes over, rather
 * than waiting out the last song's ten-second queue poll to notice it left.
 */
function follow(videoId: string): void {
  if (following === videoId) return
  following = videoId
  const again = (): void => {
    void (async () => {
      if (following !== videoId) return
      if (!pill || videoIdNow() !== videoId) {
        following = null
        return
      }
      const state = (await refresh(videoId))?.state
      if (following !== videoId) return
      if (state === 'importing') setTimeout(again, FOLLOW_IMPORTING_MS)
      else if (state === 'queued') setTimeout(again, FOLLOW_QUEUED_MS)
      else following = null
    })()
  }
  setTimeout(again, FOLLOW_FIRST_MS)
}

/** How long a failed Undo says why before the pill goes back to offering it. */
const UNDO_FAILED_MS = 4_000

/** Take the song this pill just put in back out of the library. */
function undo(clickedPill: PillHandles, videoId: string): void {
  clickedPill.draw({ state: 'removing', progress: null, jobId: null, message: null })
  void (async () => {
    const reply = await askPage({ type: 'pillUndo', url: youtubeWatchUrl(videoId) })
    if (reply.ok) checks?.markNotOwned(videoId)
    if (!pill || pill.videoId !== videoId) return
    if (reply.ok) {
      pill.draw(reply.value)
      return
    }
    pill.draw({ state: 'failed', progress: null, jobId: null, message: reply.message })
    setTimeout(() => void refresh(videoId), UNDO_FAILED_MS)
  })()
}

function clicked(clickedPill: PillHandles): void {
  const videoId = videoIdNow()
  if (!videoId) return
  if (clickedPill.state.state === 'added' && clickedPill.state.undoable) {
    undo(clickedPill, videoId)
    return
  }
  clickedPill.draw({ state: 'queued', progress: null, jobId: null, message: null })
  void (async () => {
    const reply = await askPage({
      type: 'pillImport',
      url: youtubeWatchUrl(videoId),
    })
    if (reply.ok) ownedIfIn(videoId, reply.value)
    if (!pill || pill.videoId !== videoId) return
    if (reply.ok) {
      pill.draw(reply.value)
      if (reply.value.state === 'importing' || reply.value.state === 'queued') follow(videoId)
    } else {
      pill.draw({ state: 'failed', progress: null, jobId: null, message: reply.message })
    }
  })()
}

/** Put the pill where it belongs, or take it away. Never throws into the page. */
function ensure(): void {
  try {
    if (!site) return
    const videoId = videoIdNow()
    // A live stream has nothing to import until it ends (live.ts).
    if (!videoId || isLive(document, videoId)) {
      dismissPills()
      return
    }
    if (location.href !== seenUrl) {
      seenUrl = location.href
      repairs = 0
    }

    const found = findAnchor(document, site)
    if (!found) return

    const placed = pill?.element
    if (placed?.isConnected && placed.parentElement === found.element) {
      if (pill && pill.videoId !== videoId) {
        pill.videoId = videoId
        void refresh(videoId)
      }
      return
    }
    if (placed?.isConnected && repairs >= REPAIRS) return

    removePills()
    if (repairs >= REPAIRS) return
    repairs++
    const next = createPill(document, videoId, clicked, THEME)
    if (found.anchor.where === 'prepend') found.element.prepend(next.element)
    else found.element.append(next.element)
    pill = next
    void refresh(videoId)
  } catch {
    // A pill that cannot be drawn is not worth breaking a page over.
  }
}

/** Look for the anchor for a few seconds: the row is drawn well after the page. */
function ensureSoon(): void {
  const until = Date.now() + LOOK_FOR_MS
  const again = (): void => {
    ensure()
    if (!pill?.element.isConnected && Date.now() < until) setTimeout(again, LOOK_EVERY_MS)
  }
  again()
}

function start(): void {
  if (!site) return
  ensureSoon()

  // The one signal all three sites have, Back included.
  const navigation = (globalThis as { navigation?: EventTarget }).navigation
  navigation?.addEventListener('currententrychange', ensureSoon)
  // www only, and cheap: a second chance once the new page's data has landed.
  document.addEventListener('yt-navigate-finish', ensureSoon)

  let settling: ReturnType<typeof setTimeout> | null = null
  let scanning: ReturnType<typeof setTimeout> | null = null
  new MutationObserver(() => {
    // The rows are on every page, the pill only on a watch page.
    if (scanning) clearTimeout(scanning)
    scanning = setTimeout(() => checks?.scan(), SETTLE_MS)
    if (!videoIdNow()) return
    if (settling) clearTimeout(settling)
    settling = setTimeout(ensure, SETTLE_MS)
  }).observe(document.body, {
    childList: true,
    subtree: true,
    // A reused row changes its link, or the video the page-world script wrote on it.
    attributes: true,
    attributeFilter: ['href', VIDEOS_ATTRIBUTE],
  })
  checks?.scan()
}

start()
