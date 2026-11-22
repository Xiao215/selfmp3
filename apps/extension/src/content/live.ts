/**
 * Whether a watch page is a live stream, which gets no pill: until it ends
 * there is nothing to import, and a download of it fails or records forever.
 *
 * The address does not say, and neither does anything the content script can
 * read reliably — the player's own classes and badge change with playback. The
 * player's answer does (`videoDetails.isLive`, `isUpcoming` for one still to
 * start), but it is a method on the player element, which only the page's own
 * world can call. So the content script asks by firing LIVE_ASK on the
 * document, and the page-world script answers by writing the live video on
 * LIVE_ATTRIBUTE: an event's listeners run inside `dispatchEvent`, in both
 * worlds, so the answer is there when the content script reads it.
 *
 * The answer names its video, so a player still holding the last video's
 * answer, for a moment after an in-page navigation, is not taken for this one.
 */

const LIVE_ASK = 'selfmp3-live-ask'
const LIVE_ATTRIBUTE = 'data-selfmp3-live'

interface PlayerElement extends Element {
  getPlayerResponse?: () => unknown
}

interface VideoDetails {
  videoId?: unknown
  isLive?: unknown
  isUpcoming?: unknown
}

/** The player's video, when it is live now or yet to start. In the page's world only. */
function liveVideoInPlayer(document: Document): string | null {
  const player = document.querySelector<PlayerElement>('#movie_player')
  const response = player?.getPlayerResponse?.() as { videoDetails?: VideoDetails } | undefined
  const details = response?.videoDetails
  if (typeof details?.videoId !== 'string') return null
  return details.isLive === true || details.isUpcoming === true ? details.videoId : null
}

/** Answer the content script's question whenever it asks. In the page's world only. */
export function answerLive(document: Document): void {
  document.addEventListener(LIVE_ASK, () => {
    try {
      const live = liveVideoInPlayer(document)
      if (live) document.documentElement.setAttribute(LIVE_ATTRIBUTE, live)
      else document.documentElement.removeAttribute(LIVE_ATTRIBUTE)
    } catch {
      // Nothing here is worth an error in YouTube's console.
    }
  })
}

/** Whether the page's player says this video is live. From the content script. */
export function isLive(document: Document, videoId: string): boolean {
  document.dispatchEvent(new Event(LIVE_ASK))
  return document.documentElement.getAttribute(LIVE_ATTRIBUTE) === videoId
}
