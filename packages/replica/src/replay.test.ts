import { describe, expect, it } from 'vitest'
import type { Change, CloudSnapshot, CloudSong, LogFile } from '@selfmp3/shared'
import { latestStamp, replay, replayedSnapshot } from './replay.js'

const UID_A = 'a'.repeat(32)
const UID_B = 'b'.repeat(32)
const UID_P = 'c'.repeat(32)
const HASH = '0'.repeat(64)
const HLC1 = '0mfx3k2p1.0000.mac-3f9a1c2e'
const HLC2 = '0mfx3k2p2.0000.mac-3f9a1c2e'
const HLC3 = '0mfx3k2p3.0000.iphone-0b7d44a1'

function makeSong(uid: string, overrides: Partial<CloudSong> = {}): CloudSong {
  return {
    uid,
    title: `Song ${uid.slice(0, 4)}`,
    artist: 'Artist',
    album: '',
    albumArtist: '',
    trackNo: null,
    year: null,
    duration: 180,
    audio: { key: `audio/${HASH}.m4a`, size: 1000, mime: 'audio/mp4' },
    cover: null,
    coverTone: null,
    lyrics: null,
    motion: null,
    instrumental: false,
    loved: false,
    restUntil: null,
    playCount: 0,
    lastPlayedAt: null,
    addedAt: '2026-09-01T00:00:00.000Z',
    sourceUrl: null,
    tagUids: [],
    audioFeatures: null,
    ...overrides,
  }
}

const base: CloudSnapshot = {
  format: 1,
  writtenAt: '2026-09-14T20:58:54.000Z',
  writtenBy: 'mac-3f9a1c2e',
  upTo: {},
  songs: [],
  tags: [],
  playlists: [],
  artists: [],
  artistNames: [],
  spellings: {},
  sound: null,
  server: {
    id: 'the-server',
    addresses: ['http://localhost:4600', 'http://192.0.0.2:4600'],
    token: null,
  },
}

describe('replay and replayedSnapshot', () => {
  it('keeps where the server listens, which no change ever carries', () => {
    expect(replayedSnapshot(replay(base, [], []), base).server).toEqual(base.server)
  })

  it('has no addresses from a snapshot that named none, or from none at all', () => {
    const { server: _server, ...silent } = base
    expect(replayedSnapshot(replay(silent, [], []), silent).server).toBeUndefined()
    expect(replayedSnapshot(replay(null, [], []), null).server).toBeUndefined()
  })

  it('replays remote log files and local pending changes on top of the base snapshot', () => {
    const snapshot: CloudSnapshot = {
      ...base,
      songs: [makeSong(UID_A, { title: 'Original' })],
    }
    const remoteLog: LogFile = {
      format: 1,
      device: 'mac-3f9a1c2e',
      seq: 1,
      writtenAt: '2026-09-14T21:00:00.000Z',
      changes: [{ type: 'songEdited', uid: UID_A, hlc: HLC1, fields: { title: 'Remote' } }],
    }
    const local: Change[] = [{ type: 'songEdited', uid: UID_A, hlc: HLC2, fields: { loved: true } }]

    const result = replayedSnapshot(replay(snapshot, [remoteLog], local), snapshot)
    expect(result.songs[0]?.title).toBe('Remote')
    expect(result.songs[0]?.loved).toBe(true)
  })

  it('recomputes live playlist songs immediately after local edits and preserves kept order', () => {
    const snapshot: CloudSnapshot = {
      ...base,
      songs: [makeSong(UID_A, { loved: false }), makeSong(UID_B, { loved: true })],
      playlists: [
        {
          uid: UID_P,
          name: 'Loved',
          description: '',
          kind: 'live',
          rules: {
            match: 'all',
            rules: [{ field: 'loved', op: 'is', value: true }],
            orderBy: 'title',
            order: 'asc',
            limit: null,
          },
          songUids: [UID_B],
          createdAt: '2026-09-01T00:00:00.000Z',
        },
      ],
    }
    const local: Change[] = [{ type: 'songEdited', uid: UID_A, hlc: HLC2, fields: { loved: true } }]
    const result = replayedSnapshot(replay(snapshot, [], local), snapshot)
    // UID_B was kept first, UID_A is newly matched and appended.
    expect(result.playlists[0]?.songUids).toEqual([UID_B, UID_A])
  })

  it('produces a deterministic shuffle order for a live playlist with random sort', () => {
    const songs = Array.from({ length: 12 }, (_, i) =>
      makeSong(i.toString(16).padStart(32, '0'), { loved: true }),
    )
    const snapshot: CloudSnapshot = {
      ...base,
      songs,
      playlists: [
        {
          uid: UID_P,
          name: 'Shuffled',
          description: '',
          kind: 'live',
          rules: {
            match: 'all',
            rules: [{ field: 'loved', op: 'is', value: true }],
            orderBy: 'random',
            order: 'asc',
            limit: null,
          },
          songUids: [],
          createdAt: '2026-09-01T00:00:00.000Z',
        },
      ],
    }
    const first = replayedSnapshot(replay(snapshot, [], []), snapshot).playlists[0]?.songUids
    const second = replayedSnapshot(replay(snapshot, [], []), snapshot).playlists[0]?.songUids
    expect(first).toEqual(second)
    expect(first).toHaveLength(12)
  })
})

describe('latestStamp', () => {
  it('returns null for a null or unstamped snapshot', () => {
    expect(latestStamp(null)).toBeNull()
    expect(latestStamp(base)).toBeNull()
  })

  it('finds the maximum HLC across song stamps, tagStamps, tags, playlists, and emptiedPlaylists', () => {
    const snapshot: CloudSnapshot = {
      ...base,
      songs: [makeSong(UID_A, { stamps: { title: HLC1 }, tagStamps: { [UID_B]: HLC2 } })],
      tags: [{ uid: UID_B, name: 'Chill', hue: 120, stamps: { name: HLC1 } }],
      playlists: [
        {
          uid: UID_P,
          name: 'Mix',
          description: '',
          kind: 'manual',
          rules: null,
          songUids: [],
          createdAt: '2026-09-01T00:00:00.000Z',
          stamps: { name: HLC1 },
        },
      ],
      emptiedPlaylists: [
        {
          uid: 'd'.repeat(32),
          name: 'Old',
          description: '',
          kind: 'manual',
          rules: null,
          songUids: [],
          createdAt: '2026-09-01T00:00:00.000Z',
          songStamps: { [UID_A]: HLC3 },
        },
      ],
    }
    expect(latestStamp(snapshot)).toBe(HLC3)
  })
})
