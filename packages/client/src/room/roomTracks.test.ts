import { describe, expect, it } from 'vitest'
import type { RoomSong, Song } from '@selfmp3/shared'
import { isRoomTrackId, libraryIndex, roomTrackId, roomTrackSong, yoursOf } from './roomTracks.js'

function makeRoomSong(overrides: Partial<RoomSong> = {}): RoomSong {
  return {
    title: 'Night Drive',
    artist: 'Synth',
    album: 'Neon',
    duration: 200,
    audio: { key: 'audio/abc123.m4a', size: 3_000_000, mime: 'audio/mp4' },
    cover: { key: 'covers/abc123.jpg', size: 40_000 },
    artwork: null,
    coverTone: null,
    lyrics: { key: 'lyrics/abc123.json', size: 800, kind: 'synced' },
    sourceUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    link: null,
    ...overrides,
  }
}

describe('roomTracks', () => {
  it('assigns deterministic negative IDs to room entries and distinguishes them from library IDs', () => {
    const id1 = roomTrackId('000000000001abcdef')
    const id2 = roomTrackId('000000000002abcdef')
    expect(id1).toBe(-2)
    expect(id2).toBe(-3)
    expect(roomTrackId('000000000001abcdef')).toBe(id1)
    expect(isRoomTrackId(id1)).toBe(true)
    expect(isRoomTrackId(0)).toBe(false)
    expect(isRoomTrackId(1)).toBe(false)
  })

  it('projects a room entry into a player Song with art, lyrics, and ISO addedAt', () => {
    const entry = {
      id: '00000000000a',
      song: makeRoomSong(),
      addedAt: Date.UTC(2026, 8, 1, 12, 0, 0),
    }
    const song = roomTrackSong(entry)
    expect(song.id).toBe(-11)
    expect(song.path).toBe('audio/abc123.m4a')
    expect(song.hasArt).toBe(true)
    expect(song.lyricsKind).toBe('synced')
    expect(song.addedAt).toBe('2026-09-01T12:00:00.000Z')

    const noArt = roomTrackSong({
      id: '00000000000b',
      song: makeRoomSong({
        audio: null,
        cover: null,
        artwork: null,
        lyrics: null,
        link: 'https://youtu.be/abc',
      }),
      addedAt: 0,
    })
    expect(noArt.path).toBe('https://youtu.be/abc')
    expect(noArt.hasArt).toBe(false)
    expect(noArt.lyricsKind).toBe('none')
  })

  it('matches a room song to your own library by audio key first, then canonical source link', () => {
    const mySongs: Song[] = [
      {
        ...roomTrackSong({ id: '000000000001', song: makeRoomSong(), addedAt: 0 }),
        id: 10,
        path: 'audio/abc123.m4a',
        sourceUrl: null,
      },
      {
        ...roomTrackSong({ id: '000000000002', song: makeRoomSong(), addedAt: 0 }),
        id: 20,
        path: 'local/file.m4a',
        sourceUrl: 'https://youtu.be/dQw4w9WgXcQ?si=xyz',
      },
    ]
    const index = libraryIndex(mySongs)

    // Matches by audio hash key first.
    expect(yoursOf(makeRoomSong(), index)).toBe(10)
    // Falls back to normalized sourceUrl/link identity when audio key differs.
    expect(
      yoursOf(
        makeRoomSong({
          audio: { key: 'audio/other.m4a', size: 1, mime: 'audio/mp4' },
          sourceUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30',
        }),
        index,
      ),
    ).toBe(20)
    // Unmatched song returns null.
    expect(
      yoursOf(
        makeRoomSong({
          audio: null,
          sourceUrl: null,
          link: 'https://www.youtube.com/watch?v=other123456',
        }),
        index,
      ),
    ).toBeNull()
  })
})
