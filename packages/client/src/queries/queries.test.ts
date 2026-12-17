// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import type {
  Library,
  LyricsResponse,
  Motion,
  Playlist,
  PlaylistSongs,
  Settings,
  Song,
} from '@selfmp3/shared'
import type { Api } from '../api/api.js'
import { ApiError } from '../api/error.js'
import { configureClient } from '../runtime.js'
import { queryKeys } from './keys.js'
import {
  useBulkDeleteSongs,
  useCreateTag,
  useChangeSongTags,
  useUpdateSettings,
} from './mutations.js'
import { useLibrary, useLyrics, useMotion } from './queries.js'

/*
 * What an edit asks for again, checked at the cache: a playlist's member list
 * is either marked stale by the edit or it is not, and a screen holding it
 * refetches on exactly that mark. The server is a stub that answers as it
 * would; nothing here is rendered beyond the hook itself.
 */

// React's `act` only settles its work without a warning when told this is a test.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const song = (id: number, overrides: Partial<Song> = {}): Song =>
  ({
    id,
    title: `Song ${id}`,
    artist: 'Aurora Lane',
    loved: false,
    tagIds: [],
    ...overrides,
  }) as Song

const playlist = (id: number, overrides: Partial<Playlist> = {}): Playlist =>
  ({
    id,
    name: `list ${id}`,
    kind: 'manual',
    rules: null,
    songCount: 1,
    pinned: false,
    ...overrides,
  }) as Playlist

const library = (playlists: Playlist[]): Library =>
  ({
    songs: [song(1, { tagIds: [10] }), song(2)],
    tags: [
      { id: 10, name: 'tag 10', hue: 100, songCount: 1 },
      { id: 11, name: 'tag 11', hue: 200, songCount: 0 },
    ],
    playlists,
    artistNames: {},
    artistNamesFound: [],
    spellings: {},
    version: 3,
    generatedAt: '2026-09-14T10:00:00.000Z',
  }) as Library

/** A live playlist of the songs with this tag. */
const following = (id: number, tagId: number): Playlist =>
  playlist(id, {
    kind: 'live',
    rules: {
      match: 'all',
      rules: [{ field: 'tag', op: 'has', tagId }],
      orderBy: 'addedAt',
      order: 'desc',
      limit: null,
    },
  })
const live = following(20, 11)
const manual = playlist(21)

/** What the stub server answers `GET /api/library` with, and every offline copy saved. */
let serverLibrary: Library
/** Set to hold the server's answer back, as a slow one does. */
let slowAnswer: Promise<Library> | null = null
const savedCopies: Library[] = []
let lyricsHandler: (songId: number) => Promise<LyricsResponse> = () =>
  Promise.reject(new ApiError(404, 'no lyrics', 'not_found'))
let motionHandler: (songId: number) => Promise<Motion> = () =>
  Promise.reject(new ApiError(404, 'no motion', 'not-analysed'))
const keptLyrics = new Map<number, LyricsResponse>()
const keptMotion = new Map<number, Motion>()

configureClient({
  api: {
    library: () => slowAnswer ?? Promise.resolve(serverLibrary),
    lyrics: (songId: number) => lyricsHandler(songId),
    motion: (songId: number) => motionHandler(songId),
    // The song had tag 10; what the change leaves it with.
    changeSongTags: (id: number, change: { add: number[]; remove: number[] }) =>
      Promise.resolve(song(id, { tagIds: change.add })),
    bulkDeleteSongs: () => Promise.resolve({ removed: 1, failed: [] }),
    createTag: ({ name }: { name: string }) =>
      Promise.resolve({ id: 12, name, hue: 0, songCount: 0 }),
    onCloudLibraryChanged: () => () => undefined,
    answersFromCloud: () => false,
  } as unknown as Api,
  librarySnapshot: {
    read: () => Promise.resolve(null),
    write: library => {
      savedCopies.push(library)
      return Promise.resolve()
    },
  },
  lyricsSnapshot: {
    read: songId => Promise.resolve(keptLyrics.get(songId) ?? null),
    write: (songId, lyrics) => {
      keptLyrics.set(songId, lyrics)
      return Promise.resolve()
    },
  },
  motionSnapshot: {
    read: songId => Promise.resolve(keptMotion.get(songId) ?? null),
    write: (songId, motion) => {
      keptMotion.set(songId, motion)
      return Promise.resolve()
    },
  },
})

const roots: Root[] = []
afterEach(() => {
  onlineManager.setOnline(true)
  keptLyrics.clear()
  keptMotion.clear()
  for (const root of roots.splice(0)) act(() => root.unmount())
})

/** A query client holding a library and one playlist's members, as an open page would. */
function seeded(playlists: Playlist[]): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  client.setQueryData(queryKeys.library, library(playlists))
  for (const each of playlists) {
    client.setQueryData<PlaylistSongs>(queryKeys.playlistSongs(each.id), {
      playlistId: each.id,
      songIds: [1],
    } as PlaylistSongs)
  }
  return client
}

/** Render a hook inside the client, and hand back whatever it last returned. */
function mount<T>(client: QueryClient, hook: () => T): () => T {
  let latest: T | undefined
  function Probe(): null {
    latest = hook()
    return null
  }
  const root = createRoot(document.createElement('div'))
  roots.push(root)
  act(() => {
    root.render(createElement(QueryClientProvider, { client }, createElement(Probe)))
  })
  return () => latest as T
}

const invalidated = (client: QueryClient, key: readonly unknown[]): boolean =>
  client.getQueryState(key)?.isInvalidated === true

describe('useChangeSongTags', () => {
  it('asks for the members again when a live playlist follows a tag that moved', async () => {
    const client = seeded([live, manual])
    const mutation = mount(client, useChangeSongTags)

    await act(() => mutation().mutateAsync({ songId: 1, add: [11], remove: [10] }))

    expect(invalidated(client, queryKeys.playlistSongs(live.id))).toBe(true)
    expect(invalidated(client, queryKeys.playlistSongs(manual.id))).toBe(true)
    // The library itself is still patched in place first, and asked for after.
    expect(client.getQueryData<Library>(queryKeys.library)?.songs[0]?.tagIds).toEqual([11])
    expect(invalidated(client, queryKeys.library)).toBe(true)
  })

  it('leaves the members alone when no live playlist follows a tag that moved', async () => {
    const other = following(22, 12)
    const client = seeded([other, manual])
    const mutation = mount(client, useChangeSongTags)

    await act(() => mutation().mutateAsync({ songId: 1, add: [11], remove: [10] }))

    expect(invalidated(client, queryKeys.playlistSongs(other.id))).toBe(false)
    expect(client.getQueryData<Library>(queryKeys.library)?.songs[0]?.tagIds).toEqual([11])
    expect(invalidated(client, queryKeys.library)).toBe(false)
  })

  it('leaves the members alone when no playlist is live', async () => {
    const client = seeded([manual])
    const mutation = mount(client, useChangeSongTags)

    await act(() => mutation().mutateAsync({ songId: 1, add: [11], remove: [10] }))

    expect(invalidated(client, queryKeys.playlistSongs(manual.id))).toBe(false)
    // The cheap path, untouched: the answer went in, and nothing was asked for.
    expect(client.getQueryData<Library>(queryKeys.library)?.songs[0]?.tagIds).toEqual([11])
    expect(invalidated(client, queryKeys.library)).toBe(false)
  })
})

describe('useBulkDeleteSongs', () => {
  it('asks for the members again whether or not a playlist is live', async () => {
    const client = seeded([manual])
    const mutation = mount(client, useBulkDeleteSongs)

    await act(() => mutation().mutateAsync({ songIds: [1] }))

    expect(invalidated(client, queryKeys.playlistSongs(manual.id))).toBe(true)
    expect(invalidated(client, queryKeys.library)).toBe(true)
  })
})

describe('useCreateTag', () => {
  it('reaches no list, so asks for none again', async () => {
    const client = seeded([live])
    const mutation = mount(client, useCreateTag)

    await act(() => mutation().mutateAsync({ name: 'new' }))

    expect(invalidated(client, queryKeys.playlistSongs(live.id))).toBe(false)
    expect(invalidated(client, queryKeys.library)).toBe(true)
  })
})

describe('useLibrary', () => {
  it('saves the offline copy when the version moves, not on every answer', async () => {
    savedCopies.length = 0
    serverLibrary = library([manual])
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    mount(client, useLibrary)
    await vi.waitFor(() => expect(savedCopies).toHaveLength(1))

    // Asked again with nothing edited: a play may have changed the counts, but
    // that waits for the interval rather than rewriting the whole copy now.
    serverLibrary = { ...library([manual]), generatedAt: '2026-09-14T10:00:30.000Z' }
    await act(() => client.refetchQueries({ queryKey: queryKeys.library }))
    expect(savedCopies).toHaveLength(1)

    serverLibrary = { ...library([manual]), version: 4 }
    await act(() => client.refetchQueries({ queryKey: queryKeys.library }))
    expect(savedCopies.map(copy => copy.version)).toEqual([3, 4])
  })

  it('saves the first answer after the library held is let go, whatever its version', async () => {
    savedCopies.length = 0
    serverLibrary = library([manual])
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    mount(client, useLibrary)
    await vi.waitFor(() => expect(savedCopies).toHaveLength(1))

    // Another server, say, whose library happens to be at the same version.
    act(() => client.clear())
    serverLibrary = { ...library([live]), version: 3 }
    mount(client, useLibrary)
    await vi.waitFor(() => expect(savedCopies).toHaveLength(2))
    expect(savedCopies.map(copy => copy.playlists[0]?.id)).toEqual([manual.id, live.id])
  })

  it('does not save an answer that arrives after the library was let go', async () => {
    savedCopies.length = 0
    let answer = (_library: Library): void => undefined
    slowAnswer = new Promise(resolve => {
      answer = resolve
    })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    mount(client, useLibrary)
    await vi.waitFor(() => expect(client.isFetching({ queryKey: queryKeys.library })).toBe(1))

    // Another server now: the first one's library, landing late, is not its.
    act(() => client.clear())
    answer(library([manual]))
    slowAnswer = null
    await act(() => Promise.resolve())
    expect(savedCopies).toEqual([])

    serverLibrary = library([live])
    mount(client, useLibrary)
    await vi.waitFor(() => expect(savedCopies).toHaveLength(1))
    expect(savedCopies[0]?.playlists[0]?.id).toBe(live.id)
  })
})

describe('useUpdateSettings', () => {
  /** A server that holds each answer until the test lets it go, and records what it was sent. */
  function heldSettings(start: Partial<Settings>) {
    let server = start as Settings
    const sent: unknown[] = []
    const answers: (() => void)[] = []
    const fail: (() => void)[] = []
    const api = {
      updateSettings: (patch: Partial<Settings>) =>
        new Promise<Settings>((resolve, reject) => {
          sent.push(patch)
          answers.push(() => {
            server = { ...server, ...patch }
            resolve(server)
          })
          fail.push(() => reject(new Error('timed out')))
        }),
      settings: () => Promise.resolve(server),
    } as unknown as Api
    return { api, sent, answers, fail, server: () => server }
  }
  const BASE = 'http://pi:4600'

  it('moves the switch at once, and two quick taps leave it where it started', async () => {
    const server = heldSettings({ smartFeatures: true })
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    client.setQueryData(queryKeys.settings(BASE), server.server())
    const held = () => client.getQueryData<Settings>(queryKeys.settings(BASE))
    const mutation = mount(client, () => useUpdateSettings(server.api, BASE))

    await act(async () => mutation().mutate({ smartFeatures: !held()?.smartFeatures }))
    expect(held()?.smartFeatures).toBe(false)
    await act(async () => mutation().mutate({ smartFeatures: !held()?.smartFeatures }))
    expect(held()?.smartFeatures).toBe(true)

    // One at a time, and the first answer does not put the switch back.
    await vi.waitFor(() => expect(server.answers).toHaveLength(1))
    await act(async () => server.answers[0]?.())
    expect(held()?.smartFeatures).toBe(true)
    await vi.waitFor(() => expect(server.answers).toHaveLength(2))
    await act(async () => server.answers[1]?.())
    expect(server.sent).toEqual([{ smartFeatures: false }, { smartFeatures: true }])
    expect(held()?.smartFeatures).toBe(true)
    expect(server.server().smartFeatures).toBe(true)
  })

  it('removes two notes pressed quickly, the second from what the first left', async () => {
    const server = heldSettings({ smartNotes: ['one', 'two', 'three'] })
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    client.setQueryData(queryKeys.settings(BASE), server.server())
    const held = () => client.getQueryData<Settings>(queryKeys.settings(BASE))
    const mutation = mount(client, () => useUpdateSettings(server.api, BASE))
    const without = (note: string) => ({
      smartNotes: (held()?.smartNotes ?? []).filter(each => each !== note),
    })

    await act(async () => mutation().mutate(without('one')))
    await act(async () => mutation().mutate(without('two')))
    expect(held()?.smartNotes).toEqual(['three'])
    await vi.waitFor(() => expect(server.answers).toHaveLength(1))
    await act(async () => server.answers[0]?.())
    await vi.waitFor(() => expect(server.answers).toHaveLength(2))
    await act(async () => server.answers[1]?.())
    expect(server.server().smartNotes).toEqual(['three'])
  })

  it('puts back what was held when a change fails', async () => {
    const server = heldSettings({ smartFeatures: true })
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    client.setQueryData(queryKeys.settings(BASE), server.server())
    const held = () => client.getQueryData<Settings>(queryKeys.settings(BASE))
    const mutation = mount(client, () => useUpdateSettings(server.api, BASE))

    await act(async () => mutation().mutate({ smartFeatures: false }))
    expect(held()?.smartFeatures).toBe(false)
    await vi.waitFor(() => expect(server.fail).toHaveLength(1))
    await act(async () => server.fail[0]?.())
    expect(held()?.smartFeatures).toBe(true)
  })
})

describe('useLyrics', () => {
  const CACHED: LyricsResponse = {
    source: 'cloud',
    kind: 'synced',
    text: '[00:01.00]cached line',
    romanized: null,
  }
  const FRESH: LyricsResponse = {
    source: 'cloud',
    kind: 'synced',
    text: '[00:01.00]fresh line',
    romanized: null,
  }

  it('shows kept lyrics immediately while a slow network request is still in flight', async () => {
    keptLyrics.set(7, CACHED)
    let resolveFetch!: (value: LyricsResponse) => void
    lyricsHandler = () =>
      new Promise<LyricsResponse>(resolve => {
        resolveFetch = resolve
      })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const result = mount(client, () => useLyrics(7))

    await vi.waitFor(() => expect(result().data).toEqual(CACHED))
    expect(result().isLoading).toBe(false)

    await act(async () => resolveFetch(FRESH))
    await vi.waitFor(() => expect(result().data).toEqual(FRESH))
    expect(keptLyrics.get(7)).toEqual(FRESH)
  })

  it('reads kept lyrics offline even when the client default networkMode is online', async () => {
    keptLyrics.set(8, CACHED)
    lyricsHandler = () => Promise.reject(new ApiError(0, 'offline', 'offline'))
    onlineManager.setOnline(false)
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, networkMode: 'online' } },
    })
    const result = mount(client, () => useLyrics(8))

    await vi.waitFor(() => expect(result().data).toEqual(CACHED))
    expect(result().isLoading).toBe(false)
  })

  it('drops the optimistically shown copy when the live answer is a 404', async () => {
    keptLyrics.set(9, CACHED)
    let rejectFetch!: (error: Error) => void
    lyricsHandler = () =>
      new Promise<LyricsResponse>((_resolve, reject) => {
        rejectFetch = reject
      })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const result = mount(client, () => useLyrics(9))

    await vi.waitFor(() => expect(result().data).toEqual(CACHED))
    await act(async () => rejectFetch(new ApiError(404, 'no lyrics', 'not_found')))
    await vi.waitFor(() => expect(result().data).toBeUndefined())
    expect(result().error).toBeInstanceOf(ApiError)
  })
})

describe('useMotion', () => {
  const CURVE: Motion = {
    version: 1,
    rate: 20,
    duration: 0.15,
    loudness: 'AED/',
    onset: '/wAA',
  }

  it('shows a kept motion curve immediately while a slow request is in flight', async () => {
    keptMotion.set(5, CURVE)
    motionHandler = () => new Promise<Motion>(() => undefined)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const result = mount(client, () => useMotion(5))

    await vi.waitFor(() => expect(result()).not.toBeNull())
    expect(result()?.rate).toBe(20)
  })
})
