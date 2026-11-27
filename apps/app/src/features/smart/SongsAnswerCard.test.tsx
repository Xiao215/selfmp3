import { fireEvent, render, screen } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { AskCard, DescribeResult, Song } from '@selfmp3/shared'

import { AnswerBody } from './AnswerBody'

/**
 * Ask's song list card: arriving with `lead: 'play'` shows the list and its
 * Play button without starting playback on its own; pressing Play starts it.
 */

const mockPlayFrom = jest.fn()
const mockPlayNext = jest.fn()
jest.mock('../../player/PlayerProvider', () => ({
  usePlayerCommands: () => ({
    playFrom: mockPlayFrom,
    playNext: mockPlayNext,
  }),
}))

jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn(), navigate: jest.fn() }) }))
jest.mock('../../offline/useArt', () => ({ useArt: () => () => null }))
jest.mock('../playlists/PlaylistCover', () => ({ PlaylistCover: () => null }))
jest.mock('../queue/useFlyToUpNext', () => ({ useFlyToUpNext: () => () => undefined }))
jest.mock('./useSmartServer', () => ({
  useSmartServer: () => ({
    api: null,
    onDevice: (id: number) => id,
    onServer: (id: number) => id,
  }),
}))

const mockSongs = new Map<number, Song>([
  [1, { id: 1, title: 'Nocturne', artist: 'Chopin', duration: 180 } as unknown as Song],
  [2, { id: 2, title: 'Clair de Lune', artist: 'Debussy', duration: 240 } as unknown as Song],
])
jest.mock('../../ui/songsById', () => ({ useSongsById: () => mockSongs }))

const DESCRIBE: DescribeResult = {
  understanding: {
    name: 'Calm Piano',
    brief: 'for reading',
    sound: null,
    anyTags: [],
    noTags: [],
    artists: [],
    albums: [],
    energy: { min: null, max: null },
    bpm: { min: null, max: null },
    year: { min: null, max: null },
    words: null,
    loved: null,
    playedWithinDays: null,
    notPlayedWithinDays: null,
    addedWithinDays: null,
    size: 2,
    minutes: null,
  },
  fit: 2,
  loosened: [],
  unknown: [],
  notes: [],
  picks: [
    { songId: 1, why: 'gentle' },
    { songId: 2, why: 'quiet' },
  ],
}

const CARD: Extract<AskCard, { kind: 'songs' }> = {
  kind: 'songs',
  lead: 'play',
  describe: DESCRIBE,
  like: null,
}

beforeEach(() => {
  mockPlayFrom.mockClear()
  mockPlayNext.mockClear()
})

it('waits for Play to be pressed rather than auto-playing when the list arrives', async () => {
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <AnswerBody
        reply={{ say: null, cards: [CARD], from: [] }}
        text="calm piano for reading"
        outcomes={{}}
        onSettle={() => undefined}
        listHeight={400}
      />
    </QueryClientProvider>,
  )

  expect(screen.getByText('Calm Piano')).toBeTruthy()
  expect(mockPlayFrom).not.toHaveBeenCalled()

  await fireEvent.press(screen.getByTestId('songs-answer-play'))
  expect(mockPlayFrom).toHaveBeenCalledWith(
    [1, 2],
    0,
    expect.objectContaining({
      whole: true,
      source: expect.objectContaining({
        kind: 'answer',
        text: 'calm piano for reading',
        name: 'Calm Piano',
      }),
    }),
  )
})
