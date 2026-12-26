import {
  bilibiliAudioUrl,
  bilibiliLink,
  bilibiliVideoUrl,
  isBilibiliUrl,
  messageOf,
  toProbedTrack,
  type ProbedTrack,
} from '@selfmp3/shared'
import type { Logger } from '../logger.js'
import { BROWSER_USER_AGENT, type FetchLike } from './fetching.js'

/**
 * bilibili: single videos, multi-part videos (分P), favorites lists, audio
 * tracks (`au…`) and audio albums (`am…`), plus short `b23.tv` links.
 *
 * Audio downloads and previews still go through yt-dlp (ytdlp.ts), which
 * handles DASH streams and signatures. This service resolves short/mobile
 * links safely and reads the public web APIs for previews so multi-part
 * videos, favorites lists and audio albums show real titles, artists,
 * durations and covers — yt-dlp's `--flat-playlist` emits only bare URLs for
 * bilibili lists. Anything the API does not cover (collections, series, space
 * pages, festival links) falls back to `ytdlp.probe` on the resolved URL.
 */

export const BILIBILI_REFERER = 'https://www.bilibili.com/'

const API = 'https://api.bilibili.com/'
const AUDIO_API = 'https://www.bilibili.com/audio/music-service-c/web/'
const REQUEST_TIMEOUT_MS = 10_000
const MAX_REDIRECTS = 3
const FAVLIST_PAGE_SIZE = 20
/** Cap favorites pagination at 500 entries (matches `IMPORT_ENQUEUE_MAX`). */
const FAVLIST_MAX_PAGES = 25

export interface BilibiliProbed {
  readonly kind: 'single' | 'playlist'
  readonly playlistTitle: string | null
  readonly tracks: ProbedTrack[]
}

interface BilibiliProbeResult {
  readonly resolvedUrl: string
  /** Null when the public API does not cover this link and yt-dlp should probe it. */
  readonly probed: BilibiliProbed | null
}

interface ViewPageJson {
  page?: number
  part?: string
  duration?: number
}

interface ViewDataJson {
  bvid?: string
  title?: string
  pic?: string
  duration?: number
  owner?: { name?: string }
  pages?: ViewPageJson[]
}

interface FavMediaJson {
  bvid?: string
  title?: string
  cover?: string
  duration?: number
  attr?: number
  upper?: { name?: string }
}

interface FavListDataJson {
  info?: { title?: string; media_count?: number }
  medias?: FavMediaJson[] | null
  has_more?: boolean
}

interface AudioSongJson {
  id?: number
  title?: string
  author?: string
  uname?: string
  duration?: number
  cover?: string
}

export class BilibiliService {
  readonly #logger: Logger
  readonly #fetch: FetchLike

  constructor(logger: Logger, fetchImpl: FetchLike = fetch) {
    this.#logger = logger.child('bilibili')
    this.#fetch = fetchImpl
  }

  /**
   * Resolve a `b23.tv` short link (following redirects manually and checking
   * every hop stays on bilibili) and normalise `m.bilibili.com` to
   * `www.bilibili.com`. Throws if a short link cannot be followed or leaves
   * bilibili.
   */
  async resolveUrl(url: string): Promise<string> {
    let current = url.trim()
    const direct = bilibiliLink(current)
    if (direct?.kind === 'video' && isShortHost(current)) {
      return bilibiliVideoUrl(direct.id, direct.page)
    }

    for (let hops = 0; isShortHost(current); hops++) {
      if (hops >= MAX_REDIRECTS) {
        throw new Error('That bilibili link redirected too many times.')
      }
      let response: Response
      try {
        response = await this.#fetch(current, {
          redirect: 'manual',
          headers: { 'User-Agent': BROWSER_USER_AGENT },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
      } catch (error) {
        this.#logger.debug('short link lookup failed', { url: current, message: messageOf(error) })
        throw new Error('Could not follow that bilibili link. Try again in a moment.')
      }
      await response.body?.cancel()
      const location = response.headers.get('location')
      if (!location || response.status < 300 || response.status >= 400) {
        throw new Error('That bilibili link does not point to a video or playlist.')
      }
      let next: string
      try {
        next = new URL(location, current).href
      } catch {
        throw new Error('That bilibili link does not point to a video or playlist.')
      }
      if (!isBilibiliUrl(next)) {
        throw new Error('That bilibili link does not point to a video or playlist.')
      }
      current = next
    }

    return normalizeMobileUrl(current)
  }

  /**
   * Read metadata for a bilibili link from its public APIs where available,
   * returning `probed: null` alongside the resolved URL when yt-dlp should
   * probe it instead.
   */
  async probe(url: string): Promise<BilibiliProbeResult> {
    const resolvedUrl = await this.resolveUrl(url)
    const link = bilibiliLink(resolvedUrl)
    if (!link) return { resolvedUrl, probed: null }

    switch (link.kind) {
      case 'video':
        return { resolvedUrl, probed: await this.#probeVideo(link.id, link.page) }
      case 'favlist':
        return { resolvedUrl, probed: await this.#probeFavlist(link.id) }
      case 'audio':
        return { resolvedUrl, probed: await this.#probeAudio(link.id) }
      case 'audio-album':
        return { resolvedUrl, probed: await this.#probeAudioAlbum(link.id) }
      default:
        return { resolvedUrl, probed: null }
    }
  }

  async #probeVideo(id: string, requestedPage?: number): Promise<BilibiliProbed | null> {
    const query = id.startsWith('BV')
      ? `bvid=${encodeURIComponent(id)}`
      : `aid=${encodeURIComponent(id.slice(2))}`
    const json = (await this.#getJson(`${API}x/web-interface/view?${query}`)) as {
      code?: number
      data?: ViewDataJson
    } | null
    if (!json) return null
    if (json.code === -404 || json.code === 62002 || json.code === 62004) {
      throw new Error('This bilibili video is unavailable or has been removed.')
    }
    if (json.code !== 0 || !json.data) return null

    const data = json.data
    const bvid = data.bvid || id
    const videoTitle = (data.title ?? '').trim()
    const uploader = (data.owner?.name ?? '').trim()
    const thumbnail = httpsPic(data.pic)
    const pages = Array.isArray(data.pages) ? data.pages : []

    if (pages.length > 1 && requestedPage === undefined) {
      const tracks = pages.map((page, index) => {
        const number = typeof page.page === 'number' && page.page >= 1 ? page.page : index + 1
        const partTitle = (page.part ?? '').trim() || `${videoTitle} P${number}`
        const trackUrl = bilibiliVideoUrl(bvid, number)
        return toProbedTrack(
          {
            webpage_url: trackUrl,
            title: partTitle,
            uploader,
            album: videoTitle,
            duration: typeof page.duration === 'number' ? page.duration : 0,
            ...(thumbnail ? { thumbnail } : {}),
          },
          trackUrl,
        )
      })
      return { kind: 'playlist', playlistTitle: videoTitle || null, tracks }
    }

    const multiPart = pages.length > 1
    const selected = multiPart
      ? (pages.find(page => page.page === (requestedPage ?? 1)) ?? pages[0])
      : pages[0]
    const pageNumber = multiPart ? (selected?.page ?? requestedPage ?? 1) : undefined
    const canonicalUrl = bilibiliVideoUrl(bvid, pageNumber)
    const rawTitle = (multiPart ? (selected?.part ?? '').trim() : '') || videoTitle
    const duration =
      typeof selected?.duration === 'number' && selected.duration > 0
        ? selected.duration
        : typeof data.duration === 'number'
          ? data.duration
          : 0

    const track = toProbedTrack(
      {
        webpage_url: canonicalUrl,
        title: rawTitle,
        uploader,
        ...(multiPart ? { album: videoTitle } : {}),
        duration,
        ...(thumbnail ? { thumbnail } : {}),
      },
      canonicalUrl,
    )
    return { kind: 'single', playlistTitle: null, tracks: [track] }
  }

  async #probeFavlist(id: string): Promise<BilibiliProbed | null> {
    const tracks: ProbedTrack[] = []
    let playlistTitle: string | null = null
    let sawInfo = false

    for (let pn = 1; pn <= FAVLIST_MAX_PAGES; pn++) {
      const json = (await this.#getJson(
        `${API}x/v3/fav/resource/list?media_id=${encodeURIComponent(id)}&pn=${pn}&ps=${FAVLIST_PAGE_SIZE}`,
      )) as { code?: number; data?: FavListDataJson } | null
      if (!json) return tracks.length > 0 ? { kind: 'playlist', playlistTitle, tracks } : null
      if (json.code === -403) {
        throw new Error('This bilibili favorites list is private.')
      }
      if (json.code !== 0 || !json.data) {
        return tracks.length > 0 ? { kind: 'playlist', playlistTitle, tracks } : null
      }
      if (json.data.info) {
        sawInfo = true
        playlistTitle ??= json.data.info.title?.trim() || null
      }
      const medias = json.data.medias ?? []
      for (const media of medias) {
        // attr === 9 marks a deleted/unavailable video in bilibili favorites.
        if (!media.bvid || media.attr === 9 || media.title === '已失效视频') continue
        const trackUrl = bilibiliVideoUrl(media.bvid)
        const thumbnail = httpsPic(media.cover)
        tracks.push(
          toProbedTrack(
            {
              webpage_url: trackUrl,
              title: media.title ?? '',
              uploader: media.upper?.name ?? '',
              duration: typeof media.duration === 'number' ? media.duration : 0,
              ...(thumbnail ? { thumbnail } : {}),
            },
            trackUrl,
          ),
        )
      }
      if (!json.data.has_more || medias.length === 0) break
    }

    if (tracks.length === 0) {
      if (sawInfo) throw new Error('That bilibili favorites list has no available videos.')
      return null
    }
    return { kind: 'playlist', playlistTitle, tracks }
  }

  async #probeAudio(id: string): Promise<BilibiliProbed | null> {
    const json = (await this.#getJson(`${AUDIO_API}song/info?sid=${encodeURIComponent(id)}`)) as {
      code?: number
      data?: AudioSongJson | null
    } | null
    if (!json || json.code !== 0 || !json.data?.title) return null

    const song = json.data
    const title = song.title?.trim()
    if (!title) return null
    const trackUrl = bilibiliAudioUrl(id)
    const thumbnail = httpsPic(song.cover)
    const artist = (song.author || song.uname || '').trim()
    const track = toProbedTrack(
      {
        webpage_url: trackUrl,
        track: title,
        ...(artist ? { artist } : {}),
        duration: typeof song.duration === 'number' ? song.duration : 0,
        ...(thumbnail ? { thumbnail } : {}),
      },
      trackUrl,
    )
    return { kind: 'single', playlistTitle: null, tracks: [track] }
  }

  async #probeAudioAlbum(id: string): Promise<BilibiliProbed | null> {
    const [infoJson, songsJson] = (await Promise.all([
      this.#getJson(`${AUDIO_API}menu/info?sid=${encodeURIComponent(id)}`),
      this.#getJson(`${AUDIO_API}song/of-menu?sid=${encodeURIComponent(id)}&pn=1&ps=100`),
    ])) as [
      { code?: number; data?: { title?: string } | null } | null,
      { code?: number; data?: { data?: AudioSongJson[] } | null } | null,
    ]
    const songs = songsJson?.code === 0 ? (songsJson.data?.data ?? []) : []
    if (songs.length === 0) return null

    const albumTitle = (infoJson?.code === 0 ? infoJson.data?.title : '')?.trim() ?? ''
    const tracks = songs.flatMap(song => {
      if (typeof song.id !== 'number' || !song.title?.trim()) return []
      const trackUrl = bilibiliAudioUrl(String(song.id))
      const thumbnail = httpsPic(song.cover)
      const artist = (song.author || song.uname || '').trim()
      return [
        toProbedTrack(
          {
            webpage_url: trackUrl,
            track: song.title.trim(),
            ...(artist ? { artist } : {}),
            ...(albumTitle ? { album: albumTitle } : {}),
            duration: typeof song.duration === 'number' ? song.duration : 0,
            ...(thumbnail ? { thumbnail } : {}),
          },
          trackUrl,
        ),
      ]
    })
    if (tracks.length === 0) return null
    return { kind: 'playlist', playlistTitle: albumTitle || null, tracks }
  }

  async #getJson(url: string): Promise<unknown> {
    try {
      const response = await this.#fetch(url, {
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          Referer: BILIBILI_REFERER,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      if (!response.ok) {
        await response.body?.cancel()
        return null
      }
      return await response.json()
    } catch (error) {
      this.#logger.debug('lookup failed', { url, message: messageOf(error) })
      return null
    }
  }
}

function isShortHost(url: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '') === 'b23.tv'
  } catch {
    return false
  }
}

/** Rewrite `m.bilibili.com` to `www.bilibili.com` so yt-dlp matches it directly. */
function normalizeMobileUrl(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.hostname.toLowerCase() === 'm.bilibili.com') {
      parsed.hostname = 'www.bilibili.com'
      return parsed.href
    }
    return url
  } catch {
    return url
  }
}

function httpsPic(pic: string | undefined): string | null {
  if (!pic?.trim()) return null
  return pic.trim().replace(/^http:/i, 'https:')
}
