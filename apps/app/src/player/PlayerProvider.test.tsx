import { useEffect } from 'react'
import { act, render } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Library, Song } from '@selfmp3/shared'
import type { EngineState, EngineWiring, PlaybackEngine } from '@selfmp3/client'

import { PlayerProvider, usePlayer, type PlayerApi } from './PlayerProvider'
import { setMatchVolume } from './matchVolumePref'
import { setRoomTracks } from './roomTracks'
import { currentToasts } from '../ui/toast'
import { STORAGE_BUSY } from '../ports/streamFailure.model'

/**
 * The queue the commands read is the queue the last command left.
 *
 * Every command reads `queueRef` and the engine asks it for the lookahead, so
 * the ref has to be right the moment a command returns, or two commands in one
 * tick — a headset's double-tap, a drop into Up next that skips and then adds —
 * both see the queue from before the first. These render the real provider over a fake engine, so
 * they prove the commit itself rather than the model behind it.
 */

// The engine is the outermost boundary here: what it is handed, and what it
// asks back through the wiring, is the whole of what the provider does to it.
const IDLE: EngineState = {
  playing: false,
  currentTime: 0,
  duration: 0,
  volume: 1,
  muted: false,
  stalled: false,
  error: null,
}

const mockWiring: Partial<EngineWiring> = {}
let mockEngineListener: ((state: EngineState) => void) | null = null
const mockKeepPlayed = jest.fn()
const mockKeepAhead = jest.fn((_songId: number) => Promise.resolve(false))
const mockDropAhead = jest.fn()
const mockForgetRecent = jest.fn()
const mockEngine = {
  capabilities: {
    crossfade: false,
    analyser: false,
  },
  state: IDLE as EngineState,
  currentSongId: null as number | null,
  playhead: 0,
  subscribe: (listener: (state: EngineState) => void) => {
    mockEngineListener = listener
    return () => undefined
  },
  configure: jest.fn(),
  load: jest.fn((songId: number) => {
    mockEngine.currentSongId = songId
    // As both engines do: a load clears the last one's error before anything else.
    mockEngineListener?.(IDLE)
    return Promise.resolve()
  }),
  play: jest.fn(() => Promise.resolve()),
  pause: jest.fn(),
  seek: jest.fn(),
  setVolume: jest.fn(),
  setMuted: jest.fn(),
  refreshLookahead: jest.fn(),
  analyser: () => null,
  destroy: jest.fn(),
  connect: (wiring: Partial<EngineWiring>) => {
    Object.assign(mockWiring, wiring)
    return () => undefined
  },
} satisfies PlaybackEngine

jest.mock('../ports/engine', () => ({ createEngine: () => mockEngine }))
jest.mock('../connection/ConnectionProvider', () => ({
  useConnection: () => ({ connection: null, fromCloud: false }),
}))
jest.mock('@selfmp3/client', () => ({
  ...jest.requireActual('@selfmp3/client'),
  useLibrary: () => ({ data: mockLibrary }),
}))
// Every song may play, at once: the checks under test are the queue's, not the disk's.
jest.mock('../offline/DownloadsProvider', () => ({
  useDownloads: () => ({
    queue: { localUri: () => null },
    checkPlay: () => true,
    mayPlay: () => true,
    keepPlayed: mockKeepPlayed,
    keepAhead: mockKeepAhead,
    dropAhead: mockDropAhead,
  }),
}))
jest.mock('../ports/recentCopies', () => ({
  ...jest.requireActual('../ports/recentCopies'),
  forgetRecent: (songIds: readonly number[]) => mockForgetRecent(songIds),
}))
// The cloud session and the kept covers are disk and network; nothing here reaches either.
jest.mock('../replica', () => ({
  session: { loadSession: () => Promise.resolve(null) },
  cloudPlatform: { doormanUrl: '' },
  doormanFileUrl: (key: string) => `https://doorman.example/v1/files/${key}`,
  doormanAuth: (token: string) => ({ Authorization: `Bearer ${token}` }),
}))
jest.mock('../offline/covers', () => ({
  coverFor: () => undefined,
  coversVersion: () => 0,
  subscribeCovers: () => () => undefined,
  KEPT_COVER_SIZE: 640,
}))
jest.mock('../api/client', () => ({ mediaUrlFor: jest.fn() }))
// The room this device is in, as far as the player asks: whether it can still hear it.
const mockRoom = {
  view: { pass: null as object | null, link: 'live' as 'connecting' | 'live' | 'offline' },
  alive: true,
  listeners: new Set<() => void>(),
}
jest.mock('../features/room/room.store', () => ({
  currentRoom: () => mockRoom.view,
  checkRoomLink: () => Promise.resolve(mockRoom.alive),
  subscribeRoom: (listener: () => void) => {
    mockRoom.listeners.add(listener)
    return () => mockRoom.listeners.delete(listener)
  },
}))

const song = (id: number): Song =>
  ({
    id,
    title: `Song ${id}`,
    artist: 'Artist',
    album: '',
    path: `audio/${id}.m4a`,
    duration: 200,
    sizeBytes: 1000,
    loved: false,
    hasArt: false,
    tagIds: [],
    playCount: 0,
  }) as unknown as Song

const SONGS = [1, 2, 3, 4]
const mockLibrary = { songs: SONGS.map(song), playlists: [], tags: [] } as unknown as {
  songs: Song[]
} & Library

let api: PlayerApi
function Probe(): null {
  const player = usePlayer()
  useEffect(() => {
    api = player
  })
  return null
}

const draw = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PlayerProvider>
        <Probe />
      </PlayerProvider>
    </QueryClientProvider>,
  )

/** The engine's ticks for this many seconds of the song, from its top. */
const listen = (seconds: number): void => {
  for (let at = 1; at <= seconds; at++) mockWiring.onProgress?.(at, 200)
}

beforeEach(() => {
  jest.clearAllMocks()
  mockEngine.currentSongId = null
  mockEngine.state = IDLE
  mockLibrary.songs = SONGS.map(song)
  mockRoom.view = { pass: null, link: 'live' }
  mockRoom.alive = true
  setRoomTracks(new Map())
})

describe('the queue as the commands see it', () => {
  it('advances two songs for two presses of Next in one tick', async () => {
    await draw()
    await act(() => api.playFrom(SONGS, 0))
    expect(api.current?.id).toBe(1)

    // A headset's double-tap: both presses land before React renders either.
    await act(() => {
      api.next()
      api.next()
    })

    expect(api.current?.id).toBe(3)
    expect(api.queue.index).toBe(2)
    expect(mockEngine.load).toHaveBeenLastCalledWith(3, { autoplay: false })
  })

  it('tells the lookahead the song after the new one, straight after Next', async () => {
    await draw()
    await act(() => api.playFrom(SONGS, 0))

    // The phone's engine asks for its lookahead as soon as it is told to skip.
    let lookahead: number | null | undefined
    await act(() => {
      api.next()
      lookahead = mockWiring.nextTrackId?.()
    })

    expect(api.current?.id).toBe(2)
    expect(lookahead).toBe(3)
  })

  it('sees a song added right after a skip land behind the song skipped to', async () => {
    await draw()
    await act(() => api.playFrom([1, 2], 0))

    // A drop into Up next: skip, then add, in one gesture's handler.
    await act(() => {
      api.next()
      api.addToQueue([3])
    })

    expect(api.current?.id).toBe(2)
    expect([...api.queue.items]).toEqual([1, 2, 3])
  })

  it('makes one song, or the library, a list of your own once songs are added to it', async () => {
    await draw()
    await act(() => api.playFrom([1], 0))
    expect(api.source).toBeNull()
    await act(() => api.addToQueue([2, 3]))
    expect(api.source).toMatchObject({ kind: 'songs', origin: 'upnext' })

    // A tag stays a tag: edits to it change nothing lasting.
    const tag = { kind: 'tag', tagId: 4, name: 'calm' } as const
    await act(() => api.playFrom([1, 2], 0, { source: tag }))
    await act(() => api.playNext([3]))
    expect(api.source).toEqual(tag)
  })

  it('starts the song again on repeat-one when it ends, rather than moving on', async () => {
    await draw()
    await act(() => api.playFrom([1, 2], 0))
    await act(() => {
      api.cycleRepeatMode()
      api.cycleRepeatMode()
    })
    expect(api.queue.repeat).toBe('one')
    mockEngine.load.mockClear()

    await act(() => mockWiring.onTrackEnd?.())

    // Restarted in place: seeked to the top, not loaded as a new song.
    expect(api.current?.id).toBe(1)
    expect(mockEngine.seek).toHaveBeenCalledWith(0)
    expect(mockEngine.play).toHaveBeenCalled()
    expect(mockEngine.load).not.toHaveBeenCalled()
  })

  it('moves on when a song ends with repeat off', async () => {
    await draw()
    await act(() => api.playFrom([1, 2], 0))
    mockEngine.load.mockClear()

    await act(() => mockWiring.onTrackEnd?.())

    expect(api.current?.id).toBe(2)
    expect(mockEngine.load).toHaveBeenLastCalledWith(2, { autoplay: true })
  })
})

describe('keeping songs where they stream from the bucket', () => {
  it('keeps the song that counted and the one after it, and lends that one again once kept', async () => {
    mockKeepAhead.mockImplementation(() => Promise.resolve(true))
    await draw()
    await act(() => api.playFrom([1, 2, 3], 0))

    // A song that ran out counts a second short of its minute: the last tick
    // before the end may not have been counted.
    await act(() => listen(59))
    expect(mockKeepPlayed).not.toHaveBeenCalled()
    await act(() => mockWiring.onTrackEnd?.())

    expect(mockKeepPlayed).toHaveBeenCalledWith(1)
    expect(mockKeepAhead).toHaveBeenCalledWith(2)
    // Kept on the disk: the player is told to take it from there.
    await act(() => Promise.resolve())
    expect(mockEngine.refreshLookahead).toHaveBeenCalled()
  })

  // Seeking to the end of a long song a few seconds in "completed" it, and it counted.
  it('does not count a song run out with only seconds of it heard', async () => {
    await draw()
    await act(() => api.playFrom([1, 2], 0))

    await act(() => listen(5))
    await act(() => mockWiring.onTrackEnd?.())

    expect(mockKeepPlayed).not.toHaveBeenCalled()
  })

  // Bug bash R3-m1 (R2-m5): the scrubber dragged to the end, or End on Seek, a few seconds in.
  it('does not count a song seeked to its end a few seconds in', async () => {
    await draw()
    await act(() => api.playFrom([1, 2], 0))

    await act(() => listen(4))
    await act(() => api.seekTo(199.5))
    await act(() => mockWiring.onProgress?.(199.5, 200))
    await act(() => mockWiring.onProgress?.(200, 200))
    await act(() => mockWiring.onTrackEnd?.())

    expect(mockKeepPlayed).not.toHaveBeenCalled()
  })

  // Bug bash R2-m24: the old queue's next song went on downloading after another was picked.
  it('lets go of the song kept ahead once another song is chosen', async () => {
    await draw()
    await act(() => api.playFrom(SONGS, 0))
    await act(() => listen(60))
    expect(mockKeepAhead).toHaveBeenCalledWith(2)

    await act(() => api.jumpTo(3))

    expect(mockDropAhead).toHaveBeenCalledWith(2)
  })

  it('keeps the song kept ahead arriving when it is the one that plays next', async () => {
    await draw()
    await act(() => api.playFrom(SONGS, 0))
    await act(() => listen(60))
    await act(() => mockWiring.onTrackEnd?.())
    expect(api.current?.id).toBe(2)

    // Its stream now, kept as any song played is, whatever comes after it.
    await act(() => api.next())

    expect(mockDropAhead).not.toHaveBeenCalled()
  })

  it('lends nothing again when the next song could not be kept', async () => {
    mockKeepAhead.mockImplementation(() => Promise.resolve(false))
    await draw()
    await act(() => api.playFrom([1, 2], 0))
    mockEngine.refreshLookahead.mockClear()

    await act(() => listen(59))
    await act(() => mockWiring.onTrackEnd?.())
    await act(() => Promise.resolve())

    expect(mockKeepAhead).toHaveBeenCalledWith(2)
    // Asked again by the move to song 2, as it always was, and not for a copy.
    const calls = mockEngine.refreshLookahead.mock.calls.length
    await act(() => Promise.resolve())
    expect(mockEngine.refreshLookahead.mock.calls.length).toBe(calls)
  })
})

describe('songs leaving the library', () => {
  it('plays the next song when the playing song is removed while playing', async () => {
    await draw()
    await act(() => api.playFrom(SONGS, 1))
    mockEngine.state = { ...IDLE, playing: true }
    mockEngine.load.mockClear()

    await act(() => api.forgetSongs([2]))

    expect(mockEngine.pause).not.toHaveBeenCalled()
    expect([...api.queue.items]).toEqual([1, 3, 4])
    expect(api.current?.id).toBe(3)
    expect(mockEngine.load).toHaveBeenLastCalledWith(3, { autoplay: true })
  })

  it('waits on the next song, paused, when the current song is removed while paused', async () => {
    await draw()
    await act(() => api.playFrom(SONGS, 1, { autoplay: false }))
    mockEngine.load.mockClear()

    await act(() => api.forgetSongs([2]))

    expect(mockEngine.pause).toHaveBeenCalled()
    expect([...api.queue.items]).toEqual([1, 3, 4])
    expect(api.current?.id).toBe(3)
    expect(mockEngine.load).toHaveBeenLastCalledWith(3, { autoplay: false })
  })

  it('leaves nothing to play when the removed song was the last, even while playing', async () => {
    await draw()
    await act(() => api.playFrom([1, 2], 1))
    mockEngine.state = { ...IDLE, playing: true }

    await act(() => api.forgetSongs([2]))

    expect(mockEngine.pause).toHaveBeenCalled()
    expect(api.current).toBeNull()
    // Play/pause has nothing to start again: not the removed song the engine still holds.
    mockEngine.state = IDLE
    mockEngine.play.mockClear()
    await act(() => api.toggle())
    expect(mockEngine.play).not.toHaveBeenCalled()
  })

  it('keeps playing when only a later song is removed', async () => {
    await draw()
    await act(() => api.playFrom(SONGS, 0))
    mockEngine.load.mockClear()

    await act(() => api.forgetSongs([3]))

    expect(mockEngine.pause).not.toHaveBeenCalled()
    expect(mockEngine.load).not.toHaveBeenCalled()
    expect([...api.queue.items]).toEqual([1, 2, 4])
    expect(api.current?.id).toBe(1)
  })
})

describe('a room’s song that stops', () => {
  const roomSongs = (): void =>
    setRoomTracks(
      new Map(
        [-1, -2].map(id => [
          id,
          {
            song: song(id),
            stream: { url: `https://doorman.example/rooms/files/${id}`, headers: null },
            cover: null,
            yours: null,
          },
        ]),
      ),
    )
  const fails = (): void => mockEngineListener?.({ ...IDLE, error: 'network' })

  it('waits out a connection the room lost, and goes on once it is back', async () => {
    roomSongs()
    mockRoom.view = { pass: {}, link: 'live' }
    mockRoom.alive = false
    await draw()
    await act(() => api.playFrom([-1, -2], 0))
    mockEngine.load.mockClear()

    await act(async () => fails())

    // Not skipped down the room's list, and not tried again into a dead line.
    expect(api.current?.id).toBe(-1)
    expect(mockEngine.load).not.toHaveBeenCalled()

    mockRoom.view = { pass: {}, link: 'live' }
    await act(async () => {
      for (const listener of mockRoom.listeners) listener()
    })
    expect(mockEngine.load).toHaveBeenCalledWith(-1, { autoplay: true })
  })

  it('is tried again as any song is when the room still hears this device', async () => {
    roomSongs()
    mockRoom.view = { pass: {}, link: 'live' }
    await draw()
    await act(() => api.playFrom([-1, -2], 0))
    mockEngine.load.mockClear()

    await act(async () => fails())

    expect(mockEngine.load).toHaveBeenCalledWith(-1, { autoplay: true })
  })
})

describe('a run of songs that will not play', () => {
  /** The engine saying the song it holds failed, as it does once per load. */
  const fails = (error = 'This song isn’t on this computer'): void => {
    mockEngine.currentSongId = null
    mockEngineListener?.({ ...IDLE, error })
  }
  /** The ids loaded, in order. */
  const loaded = (): number[] => mockEngine.load.mock.calls.map(([id]) => id)

  it('tries a song again, then skips, and stops after three skips', async () => {
    await draw()
    await act(() =>
      api.playFrom(
        [1, 2, 3, 4, 1, 2, 3, 4].map((id, at) => id + at * 10),
        0,
      ),
    )
    mockEngine.load.mockClear()

    // Each song fails, and each failure is told twice, in other words, the
    // second time late: that is one failure, not two.
    for (let failure = 0; failure < 12; failure++) {
      await act(async () => {
        fails()
        fails('Failed to load because no supported source was found.')
      })
    }

    // A retry and a skip for each of three songs, then the fourth's retry: stopped there.
    expect(loaded()).toEqual([1, 12, 12, 23, 23, 34, 34])
    expect(api.queue.items[api.queue.index]).toBe(34)
    expect(mockEngine.pause).toHaveBeenCalled()
  })

  it('stops with Repeat all on too, rather than going round forever', async () => {
    await draw()
    await act(() => api.playFrom([1, 2], 0))
    await act(() => api.cycleRepeatMode())
    expect(api.queue.repeat).toBe('all')
    mockEngine.load.mockClear()

    for (let failure = 0; failure < 20; failure++) await act(async () => fails())

    expect(mockEngine.load.mock.calls.length).toBe(7)
  })

  it('stops after the retry when nothing answers, leaving Up next as it was', async () => {
    await draw()
    await act(() => api.playFrom(SONGS, 0))
    mockEngine.load.mockClear()

    for (let failure = 0; failure < 5; failure++) {
      await act(async () => fails('Lost connection to the library'))
    }

    expect(loaded()).toEqual([1])
    expect(api.current?.id).toBe(1)
  })

  it('leaves a song put back paused alone when it fails: no retry, no skip', async () => {
    await draw()
    await act(() => api.playFrom(SONGS, 1, { autoplay: false, position: 42 }))
    mockEngine.load.mockClear()

    await act(async () => fails())

    expect(mockEngine.load).not.toHaveBeenCalled()
    expect(api.current?.id).toBe(2)
  })

  it('keeps a Pause pressed while songs fail', async () => {
    await draw()
    await act(() => api.playFrom(SONGS, 0))
    // Playing for the moment between one failure and the next.
    mockEngine.state = { ...IDLE, playing: true }
    await act(() => api.toggle())
    mockEngine.state = IDLE
    mockEngine.load.mockClear()

    await act(async () => fails())

    expect(mockEngine.load).not.toHaveBeenCalled()
    expect(api.current?.id).toBe(1)
  })

  it('asks for a failed song again when Play is pressed, from where it was', async () => {
    await draw()
    await act(() => api.playFrom(SONGS, 0, { autoplay: false }))
    await act(() => listen(3))
    await act(async () => fails())
    mockEngine.load.mockClear()
    mockEngine.play.mockClear()

    await act(() => api.toggle())

    expect(mockEngine.load).toHaveBeenCalledWith(1, { autoplay: true, startAt: 3 })
    expect(mockEngine.play).not.toHaveBeenCalled()
  })

  /*
   * Bug bash R3-M2: Backblaze asking for fewer requests failed songs the way a
   * broken file does, so one Next walked three good songs in a second, stopped
   * on "Couldn't play", and never asked again once the bucket had recovered.
   */
  describe('while the storage is busy', () => {
    beforeEach(() => jest.useFakeTimers())
    afterEach(() => jest.useRealTimers())

    const busy = (): void => fails(STORAGE_BUSY)
    const wait = (ms: number) => act(() => jest.advanceTimersByTime(ms))

    it('waits it out on the same song, longer each time, and says so', async () => {
      await draw()
      await act(() => api.playFrom(SONGS, 0))
      await act(() => listen(3))
      mockEngine.load.mockClear()

      await act(async () => busy())
      // Not at once: a bucket asking for fewer requests is asked again after a while.
      expect(mockEngine.load).not.toHaveBeenCalled()
      expect(currentToasts().map(toast => toast.over)).toContain('Storage is busy, trying again')
      await wait(2_000)
      expect(loaded()).toEqual([1])
      expect(mockEngine.load).toHaveBeenLastCalledWith(1, { autoplay: true, startAt: 3 })

      await act(async () => busy())
      await wait(2_000)
      expect(loaded()).toEqual([1])
      await wait(2_000)
      expect(loaded()).toEqual([1, 1])

      // The bucket answers again: the song plays, nothing else is asked for.
      await act(async () => mockEngineListener?.({ ...IDLE, playing: true, currentTime: 3 }))
      expect(currentToasts().map(toast => toast.over)).not.toContain(
        'Storage is busy, trying again',
      )
      await wait(60_000)
      expect(loaded()).toEqual([1, 1])
      expect(api.current?.id).toBe(1)
      expect(mockEngine.pause).not.toHaveBeenCalled()
    })

    it('never skips down the queue, and stops once it has waited a few minutes', async () => {
      await draw()
      await act(() => api.playFrom(SONGS, 0))
      mockEngine.load.mockClear()

      for (let tries = 0; tries < 30; tries++) {
        await act(async () => busy())
        await wait(30_000)
      }

      expect(new Set(loaded())).toEqual(new Set([1]))
      expect(api.current?.id).toBe(1)
      expect(mockEngine.pause).toHaveBeenCalled()
      expect(currentToasts().map(toast => toast.say)).toContain(
        'Your storage is still busy. Press Play to try “Song 1” again',
      )
    })

    it('calls the wait off for a Pause, and for a song chosen meanwhile', async () => {
      await draw()
      await act(() => api.playFrom(SONGS, 0))
      await act(async () => busy())
      mockEngine.load.mockClear()

      // Next to a song this device has: it plays, and song 1 is not asked for after all.
      await act(() => api.next())
      expect(mockEngine.load).toHaveBeenLastCalledWith(2, { autoplay: true })
      await wait(60_000)
      expect(loaded()).toEqual([2])

      await act(async () => busy())
      await act(() => api.toggle())
      await wait(60_000)
      expect(loaded()).toEqual([2])
    })
  })

  // Bug bash R2-m15: each failure was said twice, the retry's too.
  it('says each song that will not play once, its retry included', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    await draw()
    await act(() => api.playFrom([1, 2], 0))

    // Song 1, its retry, then song 2.
    for (let failure = 0; failure < 3; failure++) await act(async () => fails())

    const said = warn.mock.calls.map(([words]) => String(words))
    expect(said.filter(words => words.startsWith('Playback failed'))).toEqual([
      'Playback failed for song 1:',
      'Playback failed for song 2:',
    ])
    warn.mockRestore()
  })

  it('keeps no copy of a song given up on, but keeps one that failed for the connection', async () => {
    await draw()
    await act(() => api.playFrom([1, 2], 0))

    await act(async () => fails())
    expect(mockForgetRecent).not.toHaveBeenCalled()
    await act(async () => fails())
    expect(mockForgetRecent).toHaveBeenCalledWith([1])

    mockForgetRecent.mockClear()
    await act(() => api.playFrom([3, 4], 0))
    for (let failure = 0; failure < 3; failure++) {
      await act(async () => fails('Lost connection to the library'))
    }
    expect(mockForgetRecent).not.toHaveBeenCalled()
  })

  // From the phone lane in round 4: "Couldn’t play" stayed up naming the song before.
  it('takes down what it said of a song once Next moves past it', async () => {
    mockLibrary.songs = [1, 2, 3, 4, 5].map(song)
    await draw()
    await act(() => api.playFrom([1, 2, 3, 4, 5], 0))
    for (let failure = 0; failure < 8; failure++) await act(async () => fails())
    const about = (id: number): boolean =>
      currentToasts().some(toast => toast.say.includes(song(id).title))
    expect(api.current?.id).toBe(4)
    expect(about(4)).toBe(true)

    await act(() => api.next())
    // Song 5 fails as well, put on paused: nothing tries it, so nothing is said yet.
    await act(async () => fails())

    expect(api.current?.id).toBe(5)
    expect(about(4)).toBe(false)
  })

  // From the phone lane in round 4: eight quick Nexts on Now Playing after the
  // run stopped seemed to do nothing but read the same song again. They had
  // gone round its eight-song list, Next going back to the top at the end.
  it('moves one song for each quick Next after the run stops, round the list at its end', async () => {
    const list = [1, 2, 3, 4, 5, 6, 7, 8]
    mockLibrary.songs = list.map(song)
    await draw()
    await act(() => api.playFrom(list, 0))
    for (let failure = 0; failure < 8; failure++) await act(async () => fails())
    expect(api.current?.id).toBe(4)
    mockEngine.load.mockClear()

    // Each press its own tap, and each song put on paused fails as well.
    const press = async (): Promise<void> => {
      await act(() => api.next())
      await act(async () => fails())
    }
    for (let tap = 0; tap < 3; tap++) await press()
    expect(api.current?.id).toBe(7)

    for (let tap = 0; tap < 5; tap++) await press()
    expect(loaded()).toEqual([5, 6, 7, 8, 1, 2, 3, 4])
    expect(api.current?.id).toBe(4)
  })

  it('counts no play for a song that failed and was moved past', async () => {
    await draw()
    await act(() => api.playFrom(SONGS, 0))

    // The phone's player moving on from a failed song reads as it ending.
    await act(() => mockWiring.onTrackEnd?.())

    expect(mockKeepPlayed).not.toHaveBeenCalled()
  })
})

describe('songs deleted on another device', () => {
  it('moves on playing when the library loses the playing song, and stays paused when paused', async () => {
    const view = await draw()
    await act(() => api.playFrom(SONGS, 0))
    mockEngine.state = { ...IDLE, playing: true }
    mockEngine.load.mockClear()

    // The library comes back without songs 1 and 4 while song 1 was playing.
    mockLibrary.songs = [2, 3].map(song)
    await view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <PlayerProvider>
          <Probe />
        </PlayerProvider>
      </QueryClientProvider>,
    )

    expect(mockEngine.pause).not.toHaveBeenCalled()
    expect([...api.queue.items]).toEqual([2, 3])
    expect(mockEngine.load).toHaveBeenLastCalledWith(2, { autoplay: true })
    // Moving on by itself is said, or it reads as a fault.
    expect(currentToasts().map(toast => toast.say)).toContain(
      `“${song(1).title}” is no longer in your library`,
    )

    // Paused when song 2 also leaves: song 3 waits paused.
    mockEngine.state = IDLE
    mockEngine.load.mockClear()
    mockLibrary.songs = [3].map(song)
    await view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <PlayerProvider>
          <Probe />
        </PlayerProvider>
      </QueryClientProvider>,
    )

    expect(mockEngine.pause).toHaveBeenCalled()
    expect([...api.queue.items]).toEqual([3])
    expect(mockEngine.load).toHaveBeenLastCalledWith(3, { autoplay: false })
  })
})

describe('Match volume wiring', () => {
  it('configures the engine with Match volume on by default, flips live, and reads song loudness', async () => {
    setMatchVolume(true)
    const loud = {
      ...song(1),
      audioFeatures: {
        bpm: 120,
        energy: 0.8,
        loudnessLufs: -9.5,
        key: 'A minor',
        camelot: '8A',
        danceability: 0.7,
        analyzedAt: '2026-01-01T00:00:00.000Z',
        version: 1,
      },
    }
    mockLibrary.songs = [loud, song(2)]
    await draw()

    expect(mockEngine.configure).toHaveBeenLastCalledWith({
      crossfadeSeconds: 0,
      matchVolume: true,
    })
    expect(mockWiring.trackLoudness?.(1)).toBe(-9.5)
    expect(mockWiring.trackLoudness?.(2)).toBeNull()

    await act(() => setMatchVolume(false))
    expect(mockEngine.configure).toHaveBeenLastCalledWith({
      crossfadeSeconds: 0,
      matchVolume: false,
    })
    await act(() => setMatchVolume(true))
  })
})
