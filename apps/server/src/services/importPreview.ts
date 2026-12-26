import {
  messageOf,
  extractUrls,
  isBilibiliUrl,
  isNeteaseUrl,
  isYouTubeUrl,
  linklessLines,
  lookUpFailure,
  spotifyLink,
  youtubeChannel,
  youtubeMusicAlbum,
  youtubeMusicSearch,
  youtubePlaylistId,
  youtubeVideoId,
  youtubeNames,
  type ImportFrom,
  type ImportPreview,
  type ImportPreviewItem,
  type Playlist,
  type Song,
  type UnreadLink,
  linkIdentity,
} from '@selfmp3/shared'
import { HttpError } from '../http/errors.js'
import { alreadyHave, libraryIndex } from './alreadyHave.js'
import type { SongRepository } from '../repositories/songs.js'
import type { PlaylistRepository } from '../repositories/playlists.js'
import type { CloudRepository } from '../repositories/cloud.js'
import type { ImportRepository } from '../repositories/imports.js'
import type { CloudSyncService } from './cloudSync.js'
import type { ProbedTrack, YtDlpService } from './ytdlp.js'
import type { YouTubeMusicArtists } from './youtubeMusicArtist.js'
import type { SongList, YouTubeMusicLists } from './youtubeMusicLists.js'
import type { NeteaseMusic, NeteaseTrack } from './netease.js'
import type { SpotifyLists } from './spotify.js'
import type { BilibiliService } from './bilibili.js'
import { parseTrackList, swapped, type ListedTrack } from './trackLists.js'
import type { YouTubeMatcher } from './youtubeMatch.js'

type PreviewDeps = {
  ytdlp: Pick<YtDlpService, 'status' | 'probe'>
  songs: Pick<SongRepository, 'all'>
  cloudRepo: Pick<CloudRepository, 'states'>
  cloudSync: Pick<CloudSyncService, 'connected'>
  imports: Pick<ImportRepository, 'pendingUrls'>
  youtubeMusicArtists: Pick<YouTubeMusicArtists, 'topSongs'>
  youtubeMusicLists: Pick<YouTubeMusicLists, 'songs' | 'album' | 'playlist'>
  netease: Pick<NeteaseMusic, 'link' | 'list'>
  spotify: Pick<SpotifyLists, 'list'>
  bilibili: Pick<BilibiliService, 'probe'>
}

/** A song as a link lists it: where it downloads from, and what else it could come from. */
type Row = ProbedTrack & Pick<ImportPreviewItem, 'source' | 'netease' | 'youtube'>

type Probed = {
  kind: 'single' | 'playlist'
  playlistTitle: string | null
  tracks: Row[]
  from: ImportFrom
}

/** Nothing but a link: a YouTube song, downloaded from where it was pasted. */
export const fromYouTube = (track: ProbedTrack): Row => ({
  ...track,
  source: 'youtube',
  netease: null,
  youtube: null,
})

/** A bilibili video or audio track, downloaded directly from bilibili. */
const fromBilibili = (track: ProbedTrack): Row => ({
  ...track,
  source: 'bilibili',
  netease: null,
  youtube: null,
})

/**
 * A song known only by its name, to be found on YouTube: the review shows it
 * at once and asks for it a few at a time (`/import/find`).
 */
const byName = (track: ListedTrack, netease: Row['netease'] = null): Row => ({
  url: '',
  title: track.title,
  artist: track.artist,
  album: track.album,
  duration: track.duration,
  thumbnail: null,
  source: 'youtube',
  netease,
  youtube: { url: null, match: 'looking' },
})

/** A 网易云 song: from 网易云 when it gives the whole song, from YouTube when it would give a preview. */
export const fromNetease = (track: NeteaseTrack): Row =>
  track.free
    ? {
        url: track.url,
        title: track.title,
        artist: track.artist,
        album: track.album,
        duration: track.duration,
        thumbnail: track.thumbnail,
        source: 'netease',
        netease: { url: track.url, free: true },
        youtube: null,
      }
    : { ...byName(track, { url: track.url, free: false }), thumbnail: track.thumbnail }

/**
 * The "read metadata before downloading" half of importing, pulled out of the
 * route so the interactive preview and the one-shot share endpoint resolve
 * links in exactly the same way.
 */
export async function buildImportPreview(deps: PreviewDeps, text: string): Promise<ImportPreview> {
  const tools = await deps.ytdlp.status()
  if (!tools.ytdlp) {
    throw HttpError.failedDependency(
      'yt-dlp is not installed. Install it with: brew install yt-dlp ffmpeg',
    )
  }

  const urls = extractUrls(text)
  if (urls.length === 0) return previewList(deps, text)

  // Every link at once, each on its own: one that cannot be read is said
  // under the others' songs rather than in place of them.
  const probes = await Promise.allSettled(urls.map(url => probeLink(deps, url)))
  const unread: UnreadLink[] = []
  probes.forEach((probe, at) => {
    if (probe.status === 'rejected') unread.push({ url: urls[at]!, why: unreadWhy(probe.reason) })
  })
  // Song names pasted with the links are looked for by name, as a list of them is.
  const names = linklessLines(text)
  const listed = names.length > 0 ? parseTrackList(names.join('\n')).tracks : []
  // Nothing else to offer: the one reason is the answer.
  const first = probes[0]
  if (unread.length === urls.length && listed.length === 0 && first?.status === 'rejected') {
    throw first.reason
  }

  /*
   * What is already here, so the UI can grey out duplicates: by the link, the
   * fuzzy name and the length (`alreadyHave`), not an exact `artist::title`,
   * since YouTube spells a channel differently from one week to the next.
   */
  const library = libraryIndex(deps.songs.all())
  const waiting = waitingToUpload(deps)
  const queued = inQueue(deps)

  const items: ImportPreviewItem[] = []
  let kind: 'single' | 'playlist' = 'single'
  let playlistTitle: string | null = null
  let from: ImportFrom | null = null

  for (const probe of probes) {
    if (probe.status === 'rejected') continue
    const probed = probe.value
    from ??= probed.from
    if (probed.kind === 'playlist') {
      kind = 'playlist'
      playlistTitle ??= probed.playlistTitle
    }
    for (const track of probed.tracks) {
      items.push({
        ...track,
        ...have(alreadyHave(track, library), waiting),
        inQueue: queued(track.url),
      })
    }
  }
  for (const track of listed) items.push(listedItem(track, library, waiting))

  if (urls.length + listed.length > 1) kind = 'playlist'
  // Links and names together are a list of songs from more than one place.
  if (listed.length > 0) from = 'list'
  return { kind, playlistTitle, items, from: from ?? 'youtube', unread }
}

/** Why a link could not be read, as the server worded it; anything else is only that it could not. */
function unreadWhy(caught: unknown): string {
  return caught instanceof HttpError ? caught.message : lookUpFailure(messageOf(caught))
}

/**
 * A song known by its name, as a review row. "Title - Artist" and "Artist -
 * Title" read the same to a list of one or two (`parseTrackList`), so a song
 * the library has the other way round is that song.
 */
function listedItem(
  track: ListedTrack,
  library: ReturnType<typeof libraryIndex<Song>>,
  waiting: (song: { id: number }) => boolean,
): ImportPreviewItem {
  const reversed = track.artist ? swapped(track) : null
  const own = alreadyHave(track, library)
  const ownReversed = own || !reversed ? null : alreadyHave(reversed, library)
  const read = ownReversed && reversed ? reversed : track
  return { ...byName(read), ...have(own ?? ownReversed, waiting), inQueue: false }
}

/**
 * Words with no link in them: a list of songs, one per line or as a CSV
 * export, each to be found on YouTube by its name.
 */
function previewList(deps: PreviewDeps, text: string): ImportPreview {
  const list = parseTrackList(text)
  if (list.tracks.length === 0) {
    throw HttpError.badRequest(
      'that does not look like a link or a list of songs. Paste a link, or one song per line.',
    )
  }
  const library = libraryIndex(deps.songs.all())
  const waiting = waitingToUpload(deps)
  return {
    kind: list.tracks.length === 1 ? 'single' : 'playlist',
    playlistTitle: list.playlistName,
    from: 'list',
    items: list.tracks.map(track => listedItem(track, library, waiting)),
    unread: [],
  }
}

/**
 * A preview with every song found that can be, for the paths with nobody to
 * review it — the share sheet, a link another device sent. A song nothing was
 * found for is left out: there is nothing to download.
 */
export async function previewFound(
  deps: PreviewDeps & { youtubeMatcher: Pick<YouTubeMatcher, 'find'> },
  text: string,
): Promise<ImportPreview> {
  const preview = await buildImportPreview(deps, text)
  const items = await findLooking(deps.youtubeMatcher, preview.items)
  return { ...preview, items: items.filter(item => item.url !== '') }
}

/**
 * Find on YouTube every song still waiting to be: what the share sheet does
 * in one request, where there is no review to fill them in as they come.
 * A song nothing was found for keeps no link.
 */
export async function findLooking<T extends ImportPreviewItem>(
  matcher: Pick<YouTubeMatcher, 'find'>,
  items: readonly T[],
): Promise<T[]> {
  const looking = items.flatMap((item, index) => (item.youtube?.match === 'looking' ? [index] : []))
  if (looking.length === 0) return [...items]
  const found = await matcher.find(looking.map(index => items[index] as T))
  const answers = new Map(looking.map((index, at) => [index, found[at] ?? null]))
  return items.map((item, index) => {
    if (!answers.has(index)) return item
    const match = answers.get(index)
    return match
      ? {
          ...item,
          ...(match.reversed ? { title: item.artist, artist: item.title } : {}),
          url: match.url,
          source: 'youtube',
          thumbnail: item.thumbnail ?? match.thumbnail,
          album: item.album || match.album,
          youtube: {
            url: match.url,
            match: match.sure ? 'sure' : 'unsure',
            found: youtubeNames(match),
          },
        }
      : { ...item, youtube: { url: null, match: 'none' } }
  })
}

/**
 * Which songs are yours but not yet where every device reads — on this server,
 * waiting to upload. A song whose upload the bucket refused is in this
 * server's library but not the phone's, so "In library" alone would be wrong
 * about it. Without a bucket this server's library is the library, and
 * nothing waits.
 */
export function waitingToUpload(
  deps: Pick<PreviewDeps, 'cloudRepo' | 'cloudSync'>,
): (song: { id: number }) => boolean {
  if (!deps.cloudSync.connected) return () => false
  const inBucket = new Set(deps.cloudRepo.states().keys())
  return song => !inBucket.has(song.id)
}

/**
 * Which links a job is already queued or downloading for, by the video
 * behind them: a song in the queue was offered again by a playlist pasted
 * twice, ticked, and then quietly skipped as a duplicate when imported.
 */
export function inQueue(deps: Pick<PreviewDeps, 'imports'>): (url: string) => boolean {
  const pending = new Set(
    deps.imports
      .pendingUrls()
      .map(url => linkIdentity(url))
      .filter((url): url is string => url !== null),
  )
  return url => {
    const key = linkIdentity(url)
    return key !== null && pending.has(key)
  }
}

/** A preview row's two answers about the library, from the song it has or none. */
export function have(
  song: { id: number } | null,
  waiting: (song: { id: number }) => boolean,
): Pick<ImportPreviewItem, 'alreadyHave' | 'waitingToUpload'> {
  return { alreadyHave: song !== null, waitingToUpload: song !== null && waiting(song) }
}

/**
 * One link's tracks. An artist's channel means their songs, not the channel's
 * tabs: the "Top songs" list from YouTube Music, named after the artist.
 *
 * A search page, an album, a playlist and that list are asked of YouTube Music
 * itself (youtubeMusicLists.ts): its answer has the artist, album, length and
 * square cover of every song, where yt-dlp's listing has a title, an uploader
 * and a video still. A search has no other reading, so no answer is an error;
 * a list YouTube Music will not answer, or answers only part of, is read whole
 * by yt-dlp, with YouTube Music's word kept for every song it did name
 * (`withMusicDetails`).
 */
async function probeLink(deps: PreviewDeps, url: string): Promise<Probed> {
  if (isNeteaseUrl(url)) return probeNetease(deps, url)
  if (isBilibiliUrl(url)) return probeBilibili(deps, url)
  const spotify = spotifyLink(url)
  if (spotify) {
    const list = await deps.spotify.list(spotify).catch((error: unknown) => {
      throw HttpError.unprocessable(messageOf(error))
    })
    return {
      kind: spotify.kind === 'track' ? 'single' : 'playlist',
      playlistTitle: list.title,
      tracks: list.tracks.map(track => byName(track)),
      from: 'spotify',
    }
  }
  if (!isYouTubeUrl(url)) {
    throw HttpError.unprocessable(
      'Paste a link from YouTube, YouTube Music, 网易云音乐, bilibili or Spotify, or a list of songs.',
    )
  }
  return { ...(await probeYouTube(deps, url)), from: 'youtube' }
}

/** A bilibili video, multi-part anthology, favorites list, audio track or playlist. */
async function probeBilibili(deps: PreviewDeps, url: string): Promise<Probed> {
  const { resolvedUrl, probed } = await deps.bilibili.probe(url).catch((error: unknown) => {
    throw HttpError.unprocessable(messageOf(error))
  })
  const result = probed ?? (await probeWithYtDlp(deps, resolvedUrl))
  return {
    ...result,
    tracks: result.tracks.map(fromBilibili),
    from: 'bilibili',
  }
}

/** A 网易云 song, album, playlist or artist: each song from 网易云 if it gives the whole of it, else from YouTube. */
async function probeNetease(deps: PreviewDeps, url: string): Promise<Probed> {
  const link = await deps.netease.link(url)
  if (!link) {
    throw HttpError.unprocessable(
      'That 网易云音乐 link does not open a song, an album, a playlist or an artist. Copy the link from its Share button.',
    )
  }
  const list = await deps.netease.list(link).catch((error: unknown) => {
    throw HttpError.unprocessable(messageOf(error))
  })
  return {
    kind: link.kind === 'song' ? 'single' : 'playlist',
    playlistTitle: list.title,
    tracks: list.tracks.map(fromNetease),
    from: 'netease',
  }
}

type YouTubeProbed = Omit<Probed, 'from'>

async function probeYouTube(deps: PreviewDeps, url: string): Promise<YouTubeProbed> {
  const query = youtubeMusicSearch(url)
  if (query) {
    const tracks = await deps.youtubeMusicLists.songs(query)
    if (!tracks) {
      throw HttpError.unprocessable(
        'YouTube Music did not answer that search. Try again in a moment.',
      )
    }
    return { kind: 'playlist', playlistTitle: query, tracks: tracks.map(fromYouTube) }
  }

  const albumId = youtubeMusicAlbum(url)
  if (albumId) return fromList(deps, url, await deps.youtubeMusicLists.album(albumId), null)

  const playlistId = youtubePlaylistId(url)
  if (playlistId) {
    return fromList(deps, url, await deps.youtubeMusicLists.playlist(playlistId), null)
  }

  const channel = youtubeChannel(url)
  if (!channel) {
    const probed = await probeWithYtDlp(deps, url)
    return { ...probed, tracks: probed.tracks.map(fromYouTube) }
  }

  const artist = await deps.youtubeMusicArtists.topSongs(channel)
  if (!artist) {
    throw HttpError.unprocessable(
      'That channel has no songs on YouTube Music. Paste its Videos tab (…/videos), a playlist or a video instead.',
    )
  }
  const playlistTitle = artist.artist || null
  const songsList = artist.playlistUrl ? youtubePlaylistId(artist.playlistUrl) : null
  if (!artist.playlistUrl || !songsList)
    return { kind: 'playlist', playlistTitle, tracks: artist.tracks.map(fromYouTube) }
  // The list is the artist's, so a song the page left out is credited to them,
  // not to the channel yt-dlp read it from ("ヨルシカ / n-buna Official").
  const list = await deps.youtubeMusicLists.playlist(songsList)
  const probed = await fromList(deps, artist.playlistUrl, list, artist.artist || null)
  return { ...probed, playlistTitle }
}

/**
 * A list as YouTube Music answered it: whole, and it is the answer; in part,
 * or not at all, and yt-dlp reads the whole of it, with YouTube Music's word
 * kept for each song it did name.
 */
async function fromList(
  deps: PreviewDeps,
  url: string,
  list: SongList | null,
  artist: string | null,
): Promise<YouTubeProbed> {
  if (list?.complete) {
    return { kind: 'playlist', playlistTitle: list.title, tracks: list.tracks.map(fromYouTube) }
  }
  const probed = await probeWithYtDlp(deps, url)
  return {
    kind: 'playlist',
    playlistTitle: list?.title ?? probed.playlistTitle,
    tracks: withMusicDetails(probed.tracks, list?.tracks ?? [], artist).map(fromYouTube),
  }
}

/**
 * yt-dlp's listing of a page, with what YouTube Music said of each song it
 * named in place of yt-dlp's reading: the artist as credited, the album, the
 * square cover, the length. The listing's order and its songs stand; a song
 * YouTube Music left out (its page hides what it cannot play from here) keeps
 * yt-dlp's title and video still, credited to `artist` when the list is one
 * artist's rather than to the channel it was uploaded by.
 */
export function withMusicDetails(
  listing: readonly ProbedTrack[],
  named: readonly ProbedTrack[],
  artist: string | null,
): ProbedTrack[] {
  const byVideo = new Map<string, ProbedTrack>()
  for (const track of named) {
    const id = youtubeVideoId(track.url)
    if (id && !byVideo.has(id)) byVideo.set(id, track)
  }
  return listing.map(track => {
    const id = youtubeVideoId(track.url)
    const detail = id ? byVideo.get(id) : undefined
    if (detail) return { ...detail, duration: detail.duration || track.duration }
    return artist ? { ...track, artist } : track
  })
}

async function probeWithYtDlp(
  deps: PreviewDeps,
  url: string,
): Promise<{ kind: 'single' | 'playlist'; playlistTitle: string | null; tracks: ProbedTrack[] }> {
  // A link yt-dlp cannot read is the caller's problem to fix (wrong link,
  // private, not signed in), not a server fault — so 422 with the reason in
  // words, rather than a 500 that hides it behind "internal error".
  return deps.ytdlp.probe(url).catch((error: unknown) => {
    throw HttpError.unprocessable(lookUpFailure(messageOf(error)))
  })
}

/**
 * Work out which playlist imported tracks should land in: an explicit id, a
 * named one to create (reusing a manual playlist of the same name so a second
 * import of "Liked Music" does not spawn "Liked Music (2)"), or none.
 */
export function resolveImportPlaylist(
  playlists: PlaylistRepository,
  input: { playlistId: number | null; createPlaylistName: string | null },
): Playlist | null {
  if (input.playlistId !== null) {
    const playlist = playlists.byId(input.playlistId)
    if (!playlist) throw HttpError.notFound('no such playlist')
    if (playlist.kind === 'live') {
      throw HttpError.badRequest('imports cannot be added to a live playlist')
    }
    return playlist
  }

  if (input.createPlaylistName) {
    const wanted = input.createPlaylistName.toLowerCase()
    const found = playlists
      .all()
      .find(list => list.kind === 'manual' && list.name.toLowerCase() === wanted)
    return (
      found ??
      playlists.create({
        name: input.createPlaylistName,
        description: '',
        kind: 'manual',
        rules: null,
      })
    )
  }

  return null
}
