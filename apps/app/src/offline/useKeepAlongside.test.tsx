import { act, renderHook } from '@testing-library/react-native'
import type { Library, LyricsResponse, Motion, Playlist, Song } from '@selfmp3/shared'
import { ApiError } from '@selfmp3/client'

import { useKeepAlongside } from './useKeepAlongside'

/*
 * What a cloud library keeps beside its songs: every cover and every artist's
 * picture, asked for again a while later when the bucket would not give one
 * (its daily cap), and — only once every one is here — the pictures the
 * library no longer names swept away.
 */

const COVER = `covers/${'a'.repeat(64)}.jpg`
const BANNER = `covers/${'b'.repeat(64)}.jpg`
const PORTRAIT = `covers/${'c'.repeat(64)}.jpg`
const LYRICS_KEY = `lyrics/${'d'.repeat(64)}.words`
const MOTION_KEY = `lyrics/${'e'.repeat(64)}.json`

const library: Library = {
  songs: [{ id: 1, rev: 'r1', hasArt: true, lyricsKind: 'none' } as Song],
  tags: [],
  playlists: [],
  artistNames: {},
  artistNamesFound: [],
  spellings: {},
  version: 1,
  generatedAt: '2026-10-07T00:00:00Z',
}

let mockLibrary = library
let mockLoaded = true
let mockDownloaded = new Set<number>()
let mockRecent = new Set<number>()
let mockNetwork: 'wifi' | 'cellular' | 'none' | 'unknown' = 'wifi'
let mockLyricsKey: string | null = null
let mockMotionKey: string | null = null
let mockHasCloudText = new Set<string>()
let mockHasLyricsCache = new Set<number>()
let mockHasMotionCache = new Set<number>()

const mockEnsureCover = jest.fn<Promise<string | null>, [number]>()
const mockAllPlaylistSongs = jest.fn<
  Promise<{ playlists: { playlistId: number; songIds: number[] }[] }>,
  []
>()
const mockLyrics = jest.fn<Promise<LyricsResponse>, [number]>()
const mockMotion = jest.fn<Promise<Motion>, [number]>()
const mockLyricsWrite = jest.fn<void, [number, LyricsResponse]>()
const mockMotionWrite = jest.fn<void, [number, Motion]>()
const mockEnsurePicture = jest.fn<Promise<string | null>, [string]>()
const mockSweep = jest.fn<Promise<number>, [ReadonlySet<string>]>()
const mockFill = jest.fn<Promise<ReadonlySet<string>>, [() => boolean]>()

jest.mock('@selfmp3/client', () => ({
  ...jest.requireActual('@selfmp3/client'),
  useLibrary: () => ({ data: mockLibrary, isError: false, dataUpdatedAt: 1 }),
  isDownloaded: (_index: unknown, id: number) => mockDownloaded.has(id),
}))
jest.mock('../api/client', () => ({
  api: {
    allPlaylistSongs: () => mockAllPlaylistSongs(),
    lyrics: (id: number) => mockLyrics(id),
    motion: (id: number) => mockMotion(id),
  },
  mediaUrlFor: () => ({}),
}))
jest.mock('../connection/ConnectionProvider', () => ({
  useConnection: () => ({ connection: null, fromCloud: true }),
}))
jest.mock('../ports/recentCopies', () => ({
  recentIds: () => mockRecent,
}))
jest.mock('./DownloadsProvider', () => ({
  useDownloads: () => ({
    state: { index: {}, loaded: mockLoaded },
    installed: true,
    situation: { network: mockNetwork },
  }),
}))
jest.mock('./caches', () => ({
  playlistCache: { write: () => undefined },
  lyricsCache: {
    has: (id: number) => Promise.resolve(mockHasLyricsCache.has(id)),
    write: (id: number, value: LyricsResponse) => {
      mockHasLyricsCache.add(id)
      mockLyricsWrite(id, value)
    },
  },
  motionCache: {
    has: (id: number) => Promise.resolve(mockHasMotionCache.has(id)),
    write: (id: number, value: Motion) => {
      mockHasMotionCache.add(id)
      mockMotionWrite(id, value)
    },
  },
}))
jest.mock('../replica', () => ({
  library: {
    cloudCoverKeyNow: () => `covers/${'a'.repeat(64)}.jpg`,
    cloudLyricsKeyNow: () => mockLyricsKey,
    cloudMotionKeyNow: () => mockMotionKey,
    hasCloudText: (key: string) => Promise.resolve(mockHasCloudText.has(key)),
    cloudPicturesNow: () => ({
      covers: new Set([`covers/${'a'.repeat(64)}.jpg`]),
      artists: [
        { banner: `covers/${'b'.repeat(64)}.jpg`, portrait: `covers/${'c'.repeat(64)}.jpg` },
      ],
    }),
  },
}))
jest.mock('./covers', () => ({
  KEPT_COVER_SIZE: 640,
  keepsCovers: true,
  ensureCover: (songId: number) => mockEnsureCover(songId),
  ensurePicture: (key: string) => mockEnsurePicture(key),
  ensureServerCover: () => Promise.resolve(),
  sweepPictures: (named: ReadonlySet<string>) => mockSweep(named),
  fillFromPacks: (isCancelled: () => boolean) => mockFill(isCancelled),
}))

/** Lets the pass's chain of awaits run out. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await act(async () => Promise.resolve())
}

describe('useKeepAlongside, for a cloud library', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    mockLibrary = library
    mockLoaded = true
    mockDownloaded = new Set()
    mockRecent = new Set()
    mockNetwork = 'wifi'
    mockLyricsKey = null
    mockMotionKey = null
    mockHasCloudText = new Set()
    mockHasLyricsCache = new Set()
    mockHasMotionCache = new Set()
    mockAllPlaylistSongs.mockReset().mockImplementation(async () => ({
      playlists: mockLibrary.playlists.map(playlist => ({ playlistId: playlist.id, songIds: [1] })),
    }))
    mockLyrics.mockReset().mockResolvedValue({
      source: 'cloud',
      kind: 'synced',
      text: '[00:01.00]hello',
      romanized: null,
    })
    mockMotion.mockReset().mockResolvedValue({
      version: 1,
      rate: 20,
      duration: 1,
      loudness: 'AA==',
      onset: 'AA==',
    })
    mockLyricsWrite.mockReset()
    mockMotionWrite.mockReset()
    mockEnsureCover.mockReset().mockResolvedValue('file:///cover.jpg')
    mockEnsurePicture.mockReset().mockResolvedValue('file:///picture.jpg')
    mockSweep.mockReset().mockResolvedValue(0)
    mockFill.mockReset().mockResolvedValue(new Set())
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it('keeps every artist’s picture, then sweeps what the library no longer names', async () => {
    await renderHook(() => useKeepAlongside())
    await settle()

    expect(mockEnsureCover).toHaveBeenCalledWith(1)
    expect(mockEnsurePicture.mock.calls.map(([key]) => key).sort()).toEqual([BANNER, PORTRAIT])
    expect(mockSweep).toHaveBeenCalledTimes(1)
    expect([...(mockSweep.mock.calls[0]?.[0] ?? [])].sort()).toEqual([COVER, BANNER, PORTRAIT])
  })

  it('fills from the packs first, and leaves what a pack could not bring for later', async () => {
    // The pack with the cover and the banner did not come: not fetched one by
    // one instead, but asked for again with the next pass.
    mockFill.mockResolvedValueOnce(new Set([COVER, BANNER]))
    await renderHook(() => useKeepAlongside())
    await settle()

    expect(mockFill).toHaveBeenCalledTimes(1)
    expect(mockEnsureCover).not.toHaveBeenCalled()
    expect(mockEnsurePicture.mock.calls.map(([key]) => key)).toEqual([PORTRAIT])
    expect(mockSweep).not.toHaveBeenCalled()

    await act(async () => {
      jest.advanceTimersByTime(10 * 60_000)
    })
    await settle()

    expect(mockFill).toHaveBeenCalledTimes(2)
    expect(mockEnsureCover).toHaveBeenCalledWith(1)
    expect(mockSweep).toHaveBeenCalledTimes(1)
  })

  it('sweeps nothing while a picture is missing, and asks again ten minutes later', async () => {
    mockEnsurePicture.mockResolvedValueOnce(null)
    await renderHook(() => useKeepAlongside())
    await settle()

    expect(mockSweep).not.toHaveBeenCalled()
    expect(mockEnsurePicture).toHaveBeenCalledTimes(2)

    await act(async () => {
      jest.advanceTimersByTime(10 * 60_000)
    })
    await settle()

    expect(mockEnsurePicture).toHaveBeenCalledTimes(4)
    expect(mockSweep).toHaveBeenCalledTimes(1)
  })

  it('keeps a playlist that changed without going over every song again', async () => {
    const live = { id: 5, songCount: 1, updatedAt: '2026-10-07 00:00:00' } as Playlist
    mockLibrary = { ...library, playlists: [live] }
    const { rerender } = await renderHook(() => useKeepAlongside())
    await settle()
    expect(mockEnsureCover).toHaveBeenCalledTimes(1)
    expect(mockAllPlaylistSongs).toHaveBeenCalledTimes(1)

    // A tag ticked that the live playlist follows: its count moves, no song's files do.
    mockLibrary = { ...library, playlists: [{ ...live, songCount: 2 }] }
    await rerender({})
    await settle()

    expect(mockAllPlaylistSongs).toHaveBeenCalledTimes(2)
    expect(mockEnsureCover).toHaveBeenCalledTimes(1)
  })

  it('asks for every playlist’s songs in one request, however many there are', async () => {
    mockLibrary = {
      ...library,
      playlists: Array.from(
        { length: 600 },
        (_, i) => ({ id: i + 1, songCount: 1, updatedAt: '2026-10-07 00:00:00' }) as Playlist,
      ),
    }
    await renderHook(() => useKeepAlongside())
    await settle()
    expect(mockAllPlaylistSongs).toHaveBeenCalledTimes(1)
  })

  it('lets the phone draw between songs rather than holding it for the whole pass', async () => {
    mockLibrary = {
      ...library,
      songs: [1, 2, 3, 4, 5, 6, 7, 8].map(id => ({ id, rev: 'r1', hasArt: true }) as Song),
    }
    // Each cover is already here, answered at once — and takes a while to look for.
    mockEnsureCover.mockImplementation(async () => {
      jest.setSystemTime(Date.now() + 10)
      return 'file:///cover.jpg'
    })
    await renderHook(() => useKeepAlongside())
    await settle()
    // The four songs begun at once, and then a wait for the next turn.
    expect(mockEnsureCover).toHaveBeenCalledTimes(4)

    for (let turn = 0; turn < 4; turn++) {
      await act(async () => {
        jest.runOnlyPendingTimers()
      })
      await settle()
    }
    expect(mockEnsureCover).toHaveBeenCalledTimes(8)
  })

  it('waits until the download index has loaded so downloaded songs do not miss lyrics', async () => {
    mockLoaded = false
    mockLyricsKey = LYRICS_KEY
    mockLibrary = {
      ...library,
      songs: [{ id: 1, rev: 'r1', hasArt: true, lyricsKind: 'synced' } as Song],
    }

    const { rerender } = await renderHook(() => useKeepAlongside())
    await settle()
    expect(mockLyrics).not.toHaveBeenCalled()

    // Download index finishes loading with song 1 present.
    mockDownloaded = new Set([1])
    mockLoaded = true
    await rerender({})
    await settle()

    expect(mockLyrics).toHaveBeenCalledWith(1)
    expect(mockLyricsWrite).toHaveBeenCalledTimes(1)
  })

  it('refetches lyrics when the bucket key changes even if lyricsCache already holds an older copy', async () => {
    mockDownloaded = new Set([1])
    mockHasLyricsCache = new Set([1])
    mockLyricsKey = LYRICS_KEY
    mockMotionKey = MOTION_KEY
    mockLibrary = {
      ...library,
      songs: [{ id: 1, rev: 'r1', hasArt: true, lyricsKind: 'synced' } as Song],
    }

    await renderHook(() => useKeepAlongside())
    await settle()

    expect(mockLyrics).toHaveBeenCalledWith(1)
    expect(mockMotion).toHaveBeenCalledWith(1)
  })

  it('keeps lyrics for recently-played copies as well as explicit downloads', async () => {
    mockRecent = new Set([1])
    mockLyricsKey = LYRICS_KEY
    mockLibrary = {
      ...library,
      songs: [{ id: 1, rev: 'r1', hasArt: true, lyricsKind: 'synced' } as Song],
    }

    await renderHook(() => useKeepAlongside())
    await settle()

    expect(mockLyrics).toHaveBeenCalledWith(1)
  })

  it('waits while offline and retries when an unanswered lyrics fetch fails', async () => {
    mockDownloaded = new Set([1])
    mockLyricsKey = LYRICS_KEY
    mockNetwork = 'none'
    mockLibrary = {
      ...library,
      songs: [{ id: 1, rev: 'r1', hasArt: true, lyricsKind: 'synced' } as Song],
    }

    const { rerender } = await renderHook(() => useKeepAlongside())
    await settle()
    expect(mockLyrics).not.toHaveBeenCalled()

    // Back on Wi-Fi, first attempt fails with an unanswered error, second succeeds.
    mockNetwork = 'wifi'
    mockLyrics.mockRejectedValueOnce(new ApiError(0, 'offline', 'offline'))
    await rerender({})
    await settle()
    expect(mockLyrics).toHaveBeenCalledTimes(1)
    expect(mockLyricsWrite).not.toHaveBeenCalled()

    await act(async () => {
      jest.advanceTimersByTime(10 * 60_000)
    })
    await settle()
    expect(mockLyrics).toHaveBeenCalledTimes(2)
    expect(mockLyricsWrite).toHaveBeenCalledTimes(1)
  })
})
