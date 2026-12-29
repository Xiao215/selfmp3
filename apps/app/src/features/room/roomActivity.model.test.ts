import { describe, expect, it } from 'vitest'
import type { RoomState } from '@selfmp3/shared'
import { activityChanged, roomActivity } from './roomActivity.model'

function makeState(overrides: Partial<RoomState> = {}): RoomState {
  return {
    code: 'KQ7482',
    you: 'm-host',
    createdAt: 1_000_000,
    activeAt: 1_000_500,
    serverTime: 2_000_000,
    mode: 'everyone',
    rights: { add: true, pause: true, skip: true, links: true },
    keepGoing: false,
    shelves: [],
    want: null,
    linkRelay: false,
    order: ['e1'],
    endedAt: null,
    members: [
      {
        id: 'm-host',
        name: 'Xiao',
        kind: 'host',
        colour: 0,
        picture: null,
        joinedAt: 1_000_000,
        online: true,
        left: false,
      },
      {
        id: 'm-2',
        name: 'Mia',
        kind: 'friend',
        colour: 1,
        picture: null,
        joinedAt: 1_000_100,
        online: true,
        left: false,
      },
      {
        id: 'm-3',
        name: 'Leo',
        kind: 'friend',
        colour: 2,
        picture: null,
        joinedAt: 1_000_200,
        online: true,
        left: false,
      },
      {
        id: 'm-4',
        name: 'Sam',
        kind: 'guest',
        colour: 3,
        picture: null,
        joinedAt: 1_000_300,
        online: true,
        left: false,
      },
    ],
    entries: [
      {
        id: 'e1',
        addedBy: 'm-2',
        addedAt: 1_000_500,
        owner: null,
        at: null,
        from: null,
        fromPicture: null,
        playedAt: null,
        song: {
          uid: null,
          title: 'Starlight',
          artist: 'Muse',
          album: 'Black Holes',
          duration: 240,
          audio: { key: 'audio/a.m4a', size: 1000, mime: 'audio/mp4' },
          cover: null,
          artwork: null,
          coverTone: {
            hue: 260,
            chroma: 0.2,
            palette: [{ l: 0.5, c: 0.15, h: 260, share: 1 }],
          },
          lyrics: null,
          sourceUrl: null,
          link: null,
        },
      },
    ],
    playing: { entryId: 'e1', startedAt: 2_000_000, pausedAt: null },
    ...overrides,
  }
}

describe('roomActivity.model', () => {
  it('returns null when not in a room or when the room has ended', () => {
    expect(roomActivity({ state: null, offset: 0, link: 'live', coverOf: () => null })).toBeNull()
    expect(
      roomActivity({
        state: makeState({ endedAt: 3_000_000 }),
        offset: 0,
        link: 'live',
        coverOf: () => null,
      }),
    ).toBeNull()
  })

  it('builds Live Activity state with others-before-you faces capped at 3, clock offset applied, and cover tone', () => {
    const act = roomActivity({
      state: makeState(),
      offset: 5_000,
      link: 'live',
      coverOf: () => '/tmp/cover.jpg',
    })!
    expect(act.head).toEqual({
      code: 'KQ7482',
      title: "Xiao's room",
      codeLine: 'KQ7 482',
    })
    expect(act.state.title).toBe('Starlight')
    expect(act.state.by).toBe('Mia added it')
    expect(act.state.playing).toBe(true)
    expect(act.state.startedAt).toBe(1995) // (2_000_000 - 5_000) / 1000
    expect(act.state.here).toBe(4)
    expect(act.state.faces.map(f => f.letter)).toEqual(['M', 'L', 'S'])
    expect(act.state.tone).toMatch(/^#[0-9a-f]{6}$/)
    expect(act.state.status).toBe('')
    expect(act.cover).toBe('/tmp/cover.jpg')
  })

  it('shows Reconnecting when not live, and host vs guest empty status when nothing is playing', () => {
    const reconnecting = roomActivity({
      state: makeState(),
      offset: 0,
      link: 'connecting',
      coverOf: () => null,
    })!
    expect(reconnecting.state.status).toBe('Reconnecting…')

    const hostIdle = roomActivity({
      state: makeState({ playing: null, entries: [] }),
      offset: 0,
      link: 'live',
      coverOf: () => null,
    })!
    expect(hostIdle.state.status).toBe('Nothing playing. Add songs to start.')

    const guestIdle = roomActivity({
      state: makeState({ you: 'm-2', playing: null, entries: [] }),
      offset: 0,
      link: 'live',
      coverOf: () => null,
    })!
    expect(guestIdle.state.status).toBe('Nothing playing yet')
  })

  it('ignores clock jitter within 1.5s in activityChanged and flags seeks, cover, or state changes', () => {
    const base = roomActivity({ state: makeState(), offset: 0, link: 'live', coverOf: () => null })!
    const jittered = { ...base, state: { ...base.state, startedAt: base.state.startedAt + 1.4 } }
    const seeked = { ...base, state: { ...base.state, startedAt: base.state.startedAt + 2.0 } }
    const covered = { ...base, cover: '/tmp/c.jpg' }

    expect(activityChanged(null, null)).toBe(false)
    expect(activityChanged(null, base)).toBe(true)
    expect(activityChanged(base, jittered)).toBe(false)
    expect(activityChanged(base, seeked)).toBe(true)
    expect(activityChanged(base, covered)).toBe(true)
  })
})
