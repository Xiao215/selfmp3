import { NOTE_PATH } from '../ui/mark.js'
import type { Site } from './anchors.js'
import { findRows, isOverlay, placeOf, type FoundRow } from './rows.js'
import { VIDEO_ID } from './videoIds.js'

/**
 * The mark on each song row that is already yours (D1): the app's note on an
 * accent coin, the extension's own icon made small. A plain check was tried
 * first and read as one of YouTube's own marks; this one cannot be.
 *
 * Asked of the worker a page's worth of videos at a time, and remembered for a
 * few minutes, so a queue scrolling past is one question rather than one per
 * row. A video asked about again after that is asked again: a song imported
 * from the app, or removed there, shows here within that time. One imported
 * from this page's own pill shows at once (`markOwned`).
 *
 * Like the pill, each check is its own element with a closed shadow root, so
 * nothing of the page's styling reaches it. Its state is the element being
 * there at all, which is what an end-to-end spec reads.
 */

export const CHECK_TAG = 'selfmp3-check'

/** How long an answer is trusted before the row asks again. */
const REMEMBER_MS = 5 * 60_000
/** The most the worker takes in one question (bridge.ts). */
const BATCH = 500

const OUTER_STYLE = 'display:inline-flex;align-items:center;flex:0 0 auto;margin:0 8px'
/** On a thumbnail's top-left corner, above the picture and YouTube's own badges. */
const OVERLAY_STYLE =
  'display:flex;position:absolute;top:8px;left:8px;z-index:2;margin:0;pointer-events:none'
const LABEL = 'In your self.mp3 library'

const SHADOW_CSS = `
  :host { all: initial }
  span {
    display: flex; align-items: center; justify-content: center;
    width: 20px; height: 20px; border-radius: 50%;
    background: var(--accent); color: var(--on-accent);
  }
  svg { display: block }
  /* Over a picture the coin needs an edge of its own: an accent coin on a
     thumbnail of the same colour would vanish. */
  span.overlay {
    width: 22px; height: 22px;
    box-shadow: 0 0 0 1.5px rgb(0 0 0 / 0.35), 0 1px 4px rgb(0 0 0 / 0.4);
  }
`

const SVG = 'http://www.w3.org/2000/svg'

/** The coin, built as elements: the page's Trusted Types policy may refuse `innerHTML`. */
function createCheck(document: Document, theme: string, overlay: boolean): HTMLElement {
  const element = document.createElement(CHECK_TAG)
  element.setAttribute('style', overlay ? OVERLAY_STYLE : OUTER_STYLE)
  element.setAttribute('role', 'img')
  element.setAttribute('aria-label', LABEL)
  element.title = LABEL
  const shadow = element.attachShadow({ mode: 'closed' })
  const style = document.createElement('style')
  style.textContent = theme + SHADOW_CSS
  const coin = document.createElement('span')
  if (overlay) coin.className = 'overlay'
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '12')
  svg.setAttribute('height', '12')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(SVG, 'path')
  // The pill's note, so the pill and a row's mark are the same mark.
  path.setAttribute('d', NOTE_PATH)
  path.setAttribute('fill', 'currentColor')
  svg.append(path)
  coin.append(svg)
  shadow.append(style, coin)
  return element
}

/** Put the check on a row that is yours, and take it off one that is not (any more). */
function draw(document: Document, found: FoundRow, owned: boolean, theme: string): void {
  const existing = found.row.querySelector(CHECK_TAG)
  if (!owned) {
    existing?.remove()
    return
  }
  const place = placeOf(found)
  if (!place) return
  if (existing?.parentElement === place.parent) return
  existing?.remove()
  place.parent.insertBefore(createCheck(document, theme, isOverlay(found)), place.before)
}

interface Checks {
  /** Look at every row on the page, asking about the videos not known yet. */
  scan(): void
  /** A video this page just imported: its rows are yours now, without asking. */
  markOwned(videoId: string): void
  /** A video this page just undid: its rows are not yours any more. */
  markNotOwned(videoId: string): void
}

export function createChecks(options: {
  readonly document: Document
  readonly site: Site
  /** The worker's answer: which of these are yours, or null when it could not say. */
  readonly ask: (videoIds: string[]) => Promise<readonly string[] | null>
  /** The generated tokens (`src/ui/theme.css`), as text. */
  readonly theme: string
  readonly now?: () => number
}): Checks {
  const { document, site, ask, theme } = options
  const now = options.now ?? Date.now
  const known = new Map<string, { owned: boolean; at: number }>()
  const asking = new Set<string>()

  function askAbout(videoIds: string[]): void {
    for (const id of videoIds) asking.add(id)
    void ask(videoIds)
      .then(owned => {
        const yours = new Set(owned ?? [])
        const at = now()
        // A question that could not be answered is remembered as "not yours"
        // for as long as an answer would be: no server is no reason to ask
        // again on every change the page makes.
        for (const id of videoIds) {
          if (asking.delete(id)) known.set(id, { owned: yours.has(id), at })
        }
        scan()
      })
      .catch(() => {
        for (const id of videoIds) asking.delete(id)
      })
  }

  function scan(): void {
    const unknown = new Set<string>()
    for (const found of findRows(document, site)) {
      const videos = found.videos.filter(id => VIDEO_ID.test(id))
      for (const id of videos) {
        const answer = known.get(id)
        if ((!answer || now() - answer.at >= REMEMBER_MS) && !asking.has(id)) unknown.add(id)
      }
      // What was last known while it is asked again, so a check does not
      // blink off and on every few minutes.
      draw(
        document,
        found,
        videos.some(id => known.get(id)?.owned === true),
        theme,
      )
    }
    const ids = [...unknown]
    for (let start = 0; start < ids.length; start += BATCH) {
      askAbout(ids.slice(start, start + BATCH))
    }
  }

  return {
    scan,
    markOwned(videoId) {
      asking.delete(videoId)
      known.set(videoId, { owned: true, at: now() })
      scan()
    },
    markNotOwned(videoId) {
      asking.delete(videoId)
      known.set(videoId, { owned: false, at: now() })
      scan()
    },
  }
}
