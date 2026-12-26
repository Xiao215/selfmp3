/**
 * Pulling links out of loose text.
 *
 * Used on both sides: the server accepts "one link per line" in the import
 * box, and the share sheet on a phone hands over free text like
 * "Rick Astley – Never Gonna Give You Up https://youtu.be/dQw4w9WgXcQ".
 * Both cases reduce to "find every http(s) URL in this string".
 */

const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/gi

/** Characters a sentence tends to glue onto the end of a pasted link. */
const TRAILING_PUNCTUATION = /[.,;:!?)\]}]+$/

/** A web address without its `http://` or `https://` scheme, for display. */
export function stripScheme(url: string): string {
  return url.replace(/^https?:\/\//i, '')
}

/**
 * Every http(s) URL in `text`, in order, de-duplicated, capped at `limit`.
 * Trailing punctuation is stripped so "see https://x.y/z." still works.
 */
export function extractUrls(text: string, limit = 20): string[] {
  const seen = new Set<string>()
  const urls: string[] = []
  for (const match of text.matchAll(URL_PATTERN)) {
    const url = match[0].replace(TRAILING_PUNCTUATION, '')
    if (url.length < 10 || seen.has(url)) continue
    seen.add(url)
    urls.push(url)
    if (urls.length >= limit) break
  }
  return urls
}

/**
 * The lines of `text` with no link in them: song names pasted alongside
 * links, looked up by their names as a list of them is.
 */
export function linklessLines(text: string): string[] {
  return text
    .split(/\r?\n|\r/)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !/https?:\/\//i.test(line))
}

/** True for any YouTube / YouTube Music link, in either of the two hosts and the short form. */
export function isYouTubeUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '')
    return (
      host === 'youtube.com' ||
      host === 'music.youtube.com' ||
      host === 'youtu.be' ||
      host === 'm.youtube.com'
    )
  } catch {
    return false
  }
}

/**
 * The words searched for, from a link to a YouTube Music search page —
 * `music.youtube.com/search?q=yoasobi` — or null for any other link. A search
 * is not a list of songs yt-dlp can read; YouTube Music itself is asked.
 */
export function youtubeMusicSearch(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (parsed.hostname.toLowerCase() !== 'music.youtube.com') return null
    if (parsed.pathname.replace(/\/+$/, '') !== '/search') return null
    const query = parsed.searchParams.get('q')?.trim() ?? ''
    return query.length > 0 ? query : null
  } catch {
    return null
  }
}

/**
 * An album's id from a link to its page on YouTube Music —
 * `music.youtube.com/browse/MPREb_…` — or null for any other link.
 */
export function youtubeMusicAlbum(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (parsed.hostname.toLowerCase() !== 'music.youtube.com') return null
    const [first = '', second = ''] = parsed.pathname.split('/').filter(Boolean)
    return first === 'browse' && /^MPREb_[A-Za-z0-9_-]+$/.test(second) ? second : null
  } catch {
    return null
  }
}

/**
 * A playlist's id from a link to it on either host — `playlist?list=PL…`,
 * `watch?v=…&list=PL…`, or YouTube Music's `browse/VLPL…` — or null.
 *
 * Only a made playlist (`PL…`) or an album's (`OLAK5uy_…`): Liked Music
 * (`LM`) needs a signed-in session, and a mix or radio (`RD…`) is made anew
 * each time it is opened, so both are left to yt-dlp, as is everything else.
 */
export function youtubePlaylistId(url: string): string | null {
  if (!isYouTubeUrl(url)) return null
  try {
    const parsed = new URL(url)
    const segments = parsed.pathname.split('/').filter(Boolean)
    const fromBrowse =
      segments[0] === 'browse' && segments[1]?.startsWith('VL') ? segments[1].slice(2) : null
    const id = fromBrowse ?? parsed.searchParams.get('list')
    return id && /^(PL|OLAK5uy_)[A-Za-z0-9_-]+$/.test(id) ? id : null
  } catch {
    return null
  }
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/

/**
 * The video id in a link to one YouTube video, or null: `watch?v=`, the
 * `youtu.be/` short form, `/shorts/` and `/embed/`, on either host.
 */
export function youtubeVideoId(url: string | null | undefined): string | null {
  if (!url || !isYouTubeUrl(url)) return null
  const parsed = new URL(url)
  const host = parsed.hostname.toLowerCase()
  const segments = parsed.pathname.split('/').filter(Boolean)
  const candidate =
    host === 'youtu.be'
      ? segments[0]
      : segments[0] === 'shorts' || segments[0] === 'embed'
        ? segments[1]
        : parsed.searchParams.get('v')
  return candidate && VIDEO_ID.test(candidate) ? candidate : null
}

/**
 * The one link that stands for a video, whichever form it arrived in.
 *
 * The same video reaches us as `youtube.com/watch?v=…`,
 * `music.youtube.com/watch?v=…&list=…` and `youtu.be/…`; anything that asks
 * about a video by URL — the pill, the import queue — has to agree on which of
 * those to use, so it is spelled once here rather than at each of them.
 */
export function youtubeWatchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`
}

/**
 * Why a live stream, or one not started yet, is not imported: until it ends
 * there is no file, only a broadcast that a download would record for as long
 * as it is allowed to run. Said the same by the server and a device.
 */
export const LIVE_STREAM_REFUSAL = "that's a live stream — it can be imported once it has ended"

/** A YouTube channel, by its `@handle` or its `UC…` id. */
export type YouTubeChannel = { readonly handle: string } | { readonly channelId: string }

const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/

/**
 * The channel a link opens at its front page — `/@handle` or `/channel/UC…`,
 * on either host — or null. A link to one of its tabs (`/videos`, `/playlists`)
 * is a list of its own and is left to yt-dlp, as is everything else.
 */
export function youtubeChannel(url: string): YouTubeChannel | null {
  if (!isYouTubeUrl(url)) return null
  let segments: string[]
  try {
    const parsed = new URL(url)
    // The short host only ever carries a video.
    if (parsed.hostname.toLowerCase() === 'youtu.be') return null
    segments = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  } catch {
    return null
  }

  const [first = '', second = ''] = segments
  let channel: YouTubeChannel | null = null
  let rest: string[] = []
  if (first.length > 1 && first.startsWith('@')) {
    channel = { handle: first }
    rest = segments.slice(1)
  } else if (first === 'channel' && CHANNEL_ID.test(second)) {
    channel = { channelId: second }
    rest = segments.slice(2)
  }

  const frontPage = rest.length === 0 || (rest.length === 1 && rest[0] === 'featured')
  return frontPage ? channel : null
}

// --- 网易云音乐 ---------------------------------------------------------------

/**
 * What a 网易云音乐 link opens: one song, an album, a playlist (a chart is
 * one), or an artist, which means their fifty most played songs.
 */
export interface NeteaseLink {
  readonly kind: 'song' | 'album' | 'playlist' | 'artist'
  readonly id: string
}

const NETEASE_HOSTS = new Set(['music.163.com', 'y.music.163.com', 'm.music.163.com'])

/** True for a link to 网易云音乐 itself, on any of its hosts, or its short form (`163cn.tv`). */
export function isNeteaseUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '')
    return NETEASE_HOSTS.has(host) || host === '163cn.tv'
  } catch {
    return false
  }
}

/**
 * The song, album, playlist or artist a 网易云音乐 link opens, or null.
 *
 * The same page reaches us in several spellings: the site's own
 * `music.163.com/#/playlist?id=…` (the part after `#` is the address), the
 * app's share link `y.music.163.com/m/playlist?id=…&userid=…`, and
 * `music.163.com/song/123/`. A short `163cn.tv` link names nothing until it is
 * followed, which only the server can do.
 */
export function neteaseLink(url: string): NeteaseLink | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (!NETEASE_HOSTS.has(parsed.hostname.toLowerCase().replace(/^www\./, ''))) return null
  // `#/playlist?id=1` is the page itself; read it as if it were the path.
  // `#//…` is a scheme-relative address, never a path on this host.
  let page = parsed
  if (parsed.hash.startsWith('#/') && !parsed.hash.startsWith('#//')) {
    try {
      const candidate = new URL(parsed.hash.slice(1), parsed.origin)
      if (candidate.origin !== parsed.origin) return null
      page = candidate
    } catch {
      return null
    }
  }
  const segments = page.pathname.split('/').filter(Boolean)
  if (segments[0] === 'm') segments.shift()
  const kind = segments[0]
  if (kind !== 'song' && kind !== 'album' && kind !== 'playlist' && kind !== 'artist') return null
  // An artist's other tabs (`#/artist/album?id=…`, its albums) are not its songs.
  if (segments[1] !== undefined && !/^\d+$/.test(segments[1])) return null
  const id = page.searchParams.get('id') ?? segments[1] ?? ''
  return /^\d{1,20}$/.test(id) ? { kind, id } : null
}

/** The one link that stands for a 网易云 song, whichever form it arrived in (`youtubeWatchUrl`'s twin). */
export function neteaseSongUrl(id: string): string {
  return `https://music.163.com/song?id=${id}`
}

/** The link that stands for a 网易云 album, as Import reads it. */
export function neteaseAlbumUrl(id: string): string {
  return `https://music.163.com/album?id=${id}`
}

// --- bilibili ----------------------------------------------------------------

/**
 * What a bilibili link opens: one video (or a part `?p=N` of a multi-part
 * video), an audio track (`au…`), an audio album (`am…`), a favorites list,
 * a collection, a series, or a medialist playlist.
 */
export type BilibiliLink =
  | { readonly kind: 'video'; readonly id: string; readonly page?: number }
  | { readonly kind: 'audio'; readonly id: string }
  | { readonly kind: 'audio-album'; readonly id: string }
  | { readonly kind: 'favlist'; readonly id: string }
  | { readonly kind: 'collection'; readonly mid: string; readonly id: string }
  | { readonly kind: 'series'; readonly mid: string; readonly id: string }
  | { readonly kind: 'playlist'; readonly id: string }

const BILIBILI_HOSTS = new Set(['bilibili.com', 'm.bilibili.com', 'space.bilibili.com'])

/**
 * True for a link to bilibili itself — desktop, mobile, space, or its short
 * form (`b23.tv`). Live rooms (`live.bilibili.com`) are excluded.
 */
export function isBilibiliUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '')
    return BILIBILI_HOSTS.has(host) || host === 'b23.tv'
  } catch {
    return false
  }
}

const BILI_VIDEO_ID = /^(BV[A-Za-z0-9]{10}|av\d{1,15})$/i

/** Normalise a bilibili video id's prefix: `BV` uppercase (body is case-sensitive), `av` lowercase. */
function normalizeBiliVideoId(raw: string): string | null {
  if (!BILI_VIDEO_ID.test(raw)) return null
  return raw.slice(0, 2).toLowerCase() === 'bv' ? `BV${raw.slice(2)}` : raw.toLowerCase()
}

function positivePage(raw: string | null): number | undefined {
  if (!raw || !/^\d+$/.test(raw)) return undefined
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= 1 ? value : undefined
}

/**
 * What a bilibili link opens, in any of its desktop, mobile or space spellings,
 * or null. A short `b23.tv/<code >` link that does not carry a BV/av id names
 * nothing until the server follows its redirect.
 */
export function bilibiliLink(url: string): BilibiliLink | null {
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    return null
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
  const segments = parsed.pathname.split('/').filter(Boolean)

  if (host === 'b23.tv') {
    const id = segments[0] ? normalizeBiliVideoId(segments[0]) : null
    if (!id) return null
    const page = positivePage(parsed.searchParams.get('p'))
    return page !== undefined ? { kind: 'video', id, page } : { kind: 'video', id }
  }

  if (!BILIBILI_HOSTS.has(host)) return null

  if (host === 'space.bilibili.com') {
    const [mid = '', second = '', third = ''] = segments
    if (!/^\d{1,20}$/.test(mid)) return null
    if (second === 'favlist') {
      const fid = parsed.searchParams.get('fid') ?? ''
      return /^\d{1,20}$/.test(fid) ? { kind: 'favlist', id: fid } : null
    }
    if (second === 'lists' && /^\d{1,20}$/.test(third)) {
      const type = parsed.searchParams.get('type')
      if (type === 'series') return { kind: 'series', mid, id: third }
      if (type === 'season') return { kind: 'collection', mid, id: third }
    }
    if (second === 'channel' && third === 'collectiondetail') {
      const sid = parsed.searchParams.get('sid') ?? ''
      return /^\d{1,20}$/.test(sid) ? { kind: 'collection', mid, id: sid } : null
    }
    if (second === 'channel' && third === 'seriesdetail') {
      const sid = parsed.searchParams.get('sid') ?? ''
      return /^\d{1,20}$/.test(sid) ? { kind: 'series', mid, id: sid } : null
    }
    return null
  }

  const [first = '', second = '', third = ''] = segments
  if (first === 'video' && second) {
    const id = normalizeBiliVideoId(second)
    if (!id) return null
    const page = positivePage(parsed.searchParams.get('p'))
    return page !== undefined ? { kind: 'video', id, page } : { kind: 'video', id }
  }
  if (first === 'festival' && second) {
    const bvid = parsed.searchParams.get('bvid')
    const id = bvid ? normalizeBiliVideoId(bvid) : null
    if (!id) return null
    const page = positivePage(parsed.searchParams.get('p'))
    return page !== undefined ? { kind: 'video', id, page } : { kind: 'video', id }
  }
  if (first === 'audio' && second) {
    const audio = /^au(\d{1,20})$/i.exec(second)
    if (audio?.[1]) return { kind: 'audio', id: audio[1] }
    const album = /^am(\d{1,20})$/i.exec(second)
    if (album?.[1]) return { kind: 'audio-album', id: album[1] }
    return null
  }
  if (first === 'medialist' && second === 'detail') {
    const ml = /^ml(\d{1,20})$/i.exec(third)
    return ml?.[1] ? { kind: 'favlist', id: ml[1] } : null
  }
  if (first === 'list' && second) {
    const ml = /^ml(\d{1,20})$/i.exec(second)
    if (ml?.[1]) return { kind: 'favlist', id: ml[1] }
    return /^[A-Za-z0-9_]+$/.test(second) ? { kind: 'playlist', id: second } : null
  }
  if (first === 'medialist' && second === 'play' && third) {
    return /^[A-Za-z0-9_]+$/.test(third) ? { kind: 'playlist', id: third } : null
  }
  return null
}

/** The canonical link for a bilibili video (or a specific part of a multi-part video). */
export function bilibiliVideoUrl(id: string, page?: number): string {
  const base = `https://www.bilibili.com/video/${id}`
  return page !== undefined && page >= 1 ? `${base}?p=${page}` : base
}

/** The canonical link for a bilibili audio track (`au…`). */
export function bilibiliAudioUrl(id: string): string {
  return `https://www.bilibili.com/audio/au${id}`
}

// --- The same link -----------------------------------------------------------

/** What a share button adds to a link without changing what it opens. */
const SHARE_NOISE = /^(si|feature|utm_[\w-]+)$/

/**
 * What a link stands for, so two spellings of one song compare equal: a
 * YouTube video by its id (`yt:…`) on any host or form, a 网易云 song by its
 * id (`ne:…`), a bilibili video (`bili:…`, with `:pN` for parts after the
 * first) or audio track (`bili:au…`), and anything else whole, minus the noise
 * a share button adds (`?si=`, `feature=`, `utm_*`). Null for nothing.
 *
 * Every "is this the same link?" — the library's already-have, the import
 * queue, the extension's pill, a room song you own — asks this one rule, so a
 * 网易云, bilibili or `?si=` link is the same song everywhere or nowhere.
 */
export function linkIdentity(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim()
  if (!trimmed) return null
  const netease = neteaseLink(trimmed)
  if (netease?.kind === 'song') return `ne:${netease.id}`
  const bilibili = bilibiliLink(trimmed)
  if (bilibili?.kind === 'video') {
    return bilibili.page && bilibili.page > 1
      ? `bili:${bilibili.id}:p${bilibili.page}`
      : `bili:${bilibili.id}`
  }
  if (bilibili?.kind === 'audio') return `bili:au${bilibili.id}`
  const video = youtubeVideoId(trimmed)
  if (video) return `yt:${video}`
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return trimmed
  }
  for (const key of [...parsed.searchParams.keys()]) {
    if (SHARE_NOISE.test(key)) parsed.searchParams.delete(key)
  }
  return parsed.toString()
}

/** Whether two links are the same thing to import, by `linkIdentity`. */
export function sameLink(a: string | null | undefined, b: string | null | undefined): boolean {
  const identity = linkIdentity(a)
  return identity !== null && identity === linkIdentity(b)
}

// --- Spotify ---------------------------------------------------------------

/**
 * What a Spotify link opens: a playlist, an album or one track. Spotify's
 * audio cannot be downloaded, so each song is found on YouTube by its name.
 */
export interface SpotifyLink {
  readonly kind: 'playlist' | 'album' | 'track'
  readonly id: string
}

/** The playlist, album or track an `open.spotify.com` link opens, in any of its forms, or null. */
export function spotifyLink(url: string): SpotifyLink | null {
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    return null
  }
  if (parsed.hostname.toLowerCase() !== 'open.spotify.com') return null
  const match =
    /^\/(?:embed\/)?(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(playlist|album|track)\/([A-Za-z0-9]{10,})\/?$/i.exec(
      parsed.pathname,
    )
  if (!match?.[1] || !match[2]) return null
  return { kind: match[1].toLowerCase() as SpotifyLink['kind'], id: match[2] }
}
