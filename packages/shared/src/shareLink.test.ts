import { describe, expect, it } from 'vitest'
import { DAY_MS } from './math.js'
import type { RoomSong } from './schemas/room.js'
import {
  SHARE_MAX_ASKS,
  SHARE_MAX_LINES,
  SHARE_MAX_OPENED,
  SHARE_START_MOST,
} from './schemas/share.js'
import {
  SHARE_IDLE_MS,
  SHARE_KEPT_MS,
  SHARE_LIMIT_MS,
  applyShareAction,
  formatShareStart,
  newShareDoc,
  parseShareStart,
  shareAsked,
  shareEnded,
  shareEndsAt,
  shareGone,
  shareKeptUntil,
  shareLends,
  shareLineAdded,
  shareLineAt,
  shareOpened,
  sharePlayed,
  shareSongKey,
  shareSongsAgain,
  shareSummary,
  shareView,
} from './shareLink.js'

const T0 = Date.UTC(2026, 8, 1, 12, 0, 0)

function makeSong(overrides: Partial<RoomSong> = {}): RoomSong {
  return {
    uid: 'song-1',
    title: 'Midnight',
    artist: 'The Band',
    album: 'After Hours',
    duration: 210,
    audio: { key: 'audio/abc.m4a', type: 'audio/mp4', bytes: 4_000_000 },
    cover: { key: 'covers/abc.jpg', type: 'image/jpeg', bytes: 50_000 },
    lyrics: { key: 'lyrics/abc.lrc', type: 'text/plain', bytes: 1_200 },
    link: null,
    ...overrides,
  }
}

function makeDoc(songs = [{ id: 'e1', song: makeSong() }], line?: { at: number; text: string }) {
  return newShareDoc({
    id: 'share-1',
    name: 'Midnight',
    kind: songs.length > 1 ? 'playlist' : 'song',
    from: { name: 'Xiao', picture: null },
    songs,
    ...(line ? { line } : {}),
    now: T0,
  })
}

describe('share start timestamps', () => {
  it('formats and parses whole-second timestamps including hours', () => {
    expect(formatShareStart(0)).toBe('0:00')
    expect(formatShareStart(42.9)).toBe('0:42')
    expect(formatShareStart(3723)).toBe('1:02:03')

    expect(parseShareStart('42')).toBe(42)
    expect(parseShareStart(' 0:42 ')).toBe(42)
    expect(parseShareStart('1:02:03')).toBe(3723)
    expect(parseShareStart(String(SHARE_START_MOST))).toBe(SHARE_START_MOST)
  })

  it('rejects mangled, out-of-range, or non-clock timestamps as null', () => {
    expect(parseShareStart(null)).toBeNull()
    expect(parseShareStart(undefined)).toBeNull()
    expect(parseShareStart('')).toBeNull()
    expect(parseShareStart('0:60')).toBeNull()
    expect(parseShareStart('0:5')).toBeNull()
    expect(parseShareStart('1:2:03')).toBeNull()
    expect(parseShareStart('1:02:03:04')).toBeNull()
    expect(parseShareStart('-5')).toBeNull()
    expect(parseShareStart(String(SHARE_START_MOST + 1))).toBeNull()
  })
})

describe('share lines', () => {
  it('replaces a line at the same timestamp, caps at SHARE_MAX_LINES, and looks up by timestamp', () => {
    let doc = makeDoc(undefined, { at: 42, text: 'first wording' })
    expect(shareLineAdded(doc, undefined)).toBe(doc)

    doc = shareLineAdded(doc, { at: 42, text: 'updated wording' })
    expect(doc.lines).toEqual([{ at: 42, text: 'updated wording' }])

    for (let i = 0; i < SHARE_MAX_LINES + 5; i++) {
      doc = shareLineAdded(doc, { at: 100 + i, text: `line ${i}` })
    }
    expect(doc.lines).toHaveLength(SHARE_MAX_LINES)
    expect(shareLineAt(doc, 42)).toBeNull()
    expect(shareLineAt(doc, 100 + SHARE_MAX_LINES + 4)).toEqual({
      at: 100 + SHARE_MAX_LINES + 4,
      text: `line ${SHARE_MAX_LINES + 4}`,
    })
    expect(shareLineAt(doc, null)).toBeNull()
  })
})

describe('shareSongKey and shareSongsAgain', () => {
  it('keys songs by audio key, falling back to uid, link, then title', () => {
    expect(shareSongKey(makeSong())).toBe('audio/abc.m4a')
    expect(shareSongKey(makeSong({ audio: null, uid: 'u1' }))).toBe('u1')
    expect(shareSongKey(makeSong({ audio: null, uid: null, link: 'https://yt/1' }))).toBe(
      'https://yt/1',
    )
    expect(shareSongKey(makeSong({ audio: null, uid: null, link: null, title: 'Solo' }))).toBe(
      'Solo',
    )
  })

  it('refreshes live entries with updated metadata while leaving gone entries untouched', () => {
    const s1 = makeSong({ uid: 's1', audio: { key: 'audio/1.m4a', type: 'audio/mp4', bytes: 10 } })
    const s2 = makeSong({ uid: 's2', audio: { key: 'audio/2.m4a', type: 'audio/mp4', bytes: 10 } })
    let doc = makeDoc([
      { id: 'e1', song: s1 },
      { id: 'e2', song: s2 },
    ])
    doc = shareGone(doc, 'e2', T0 + 1000)

    const updated1 = { ...s1, title: 'Midnight (Remastered)' }
    const updated2 = { ...s2, title: 'Should Not Overwrite' }
    const refreshed = shareSongsAgain(doc, [updated1, updated2])

    expect(refreshed.entries[0]?.song.title).toBe('Midnight (Remastered)')
    expect(refreshed.entries[1]?.gone).toBe(true)
    expect(refreshed.entries[1]?.song.title).toBe('Midnight')
  })
})

describe('share lifetime, plays, opens, and lending', () => {
  it('ends after a week idle, extends on play, and caps at 30 days', () => {
    let doc = makeDoc()
    expect(shareEndsAt(doc)).toBe(T0 + SHARE_IDLE_MS)
    expect(shareEnded(doc, T0 + SHARE_IDLE_MS - 1)).toBeNull()
    expect(shareEnded(doc, T0 + SHARE_IDLE_MS)).toEqual({ at: T0 + SHARE_IDLE_MS, why: 'idle' })

    // A play from start extends idle window and increments plays; a mid-track range does not count as a play.
    const day5 = T0 + 5 * DAY_MS
    doc = sharePlayed(doc, day5, true)
    expect(doc.plays).toBe(1)
    expect(shareEndsAt(doc)).toBe(day5 + SHARE_IDLE_MS)

    doc = sharePlayed(doc, day5 + 1000, false)
    expect(doc.plays).toBe(1)

    // Keep it alive across weeks, then playing on day 28 cannot push past the 30-day hard limit.
    for (const day of [11, 17, 23, 28]) {
      doc = sharePlayed(doc, T0 + day * DAY_MS, true)
    }
    expect(shareEndsAt(doc)).toBe(T0 + SHARE_LIMIT_MS)
    expect(shareEnded(doc, T0 + SHARE_LIMIT_MS)).toEqual({ at: T0 + SHARE_LIMIT_MS, why: 'limit' })

    // Playing after expiry is a no-op.
    const afterExpiry = sharePlayed(doc, T0 + SHARE_LIMIT_MS + 1000, true)
    expect(afterExpiry).toBe(doc)
  })

  it('tracks signed-in openers uniquely (capped) and counts anonymous guests', () => {
    let doc = makeDoc()
    doc = shareOpened(doc, null)
    doc = shareOpened(doc, null)
    doc = shareOpened(doc, 'Alice')
    doc = shareOpened(doc, 'Alice')
    expect(doc.guests).toBe(2)
    expect(doc.opened).toEqual(['Alice'])

    for (let i = 0; i < SHARE_MAX_OPENED + 10; i++) {
      doc = shareOpened(doc, `User ${i}`)
    }
    expect(doc.opened).toHaveLength(SHARE_MAX_OPENED)
  })

  it('lends audio/lyrics only while live, covers until keptUntil, and nothing for gone entries', () => {
    const doc = makeDoc()
    expect(shareLends(doc, 'e1', 'audio', T0)).toBe(true)
    expect(shareLends(doc, 'e1', 'lyrics', T0)).toBe(true)
    expect(shareLends(doc, 'e1', 'cover', T0)).toBe(true)
    expect(shareLends(doc, 'missing', 'audio', T0)).toBe(false)

    // After idle expiry: audio & lyrics stop, cover stays available during the 90-day kept window.
    const expired = T0 + SHARE_IDLE_MS + 1
    expect(shareLends(doc, 'e1', 'audio', expired)).toBe(false)
    expect(shareLends(doc, 'e1', 'lyrics', expired)).toBe(false)
    expect(shareLends(doc, 'e1', 'cover', expired)).toBe(true)
    expect(shareLends(doc, 'e1', 'cover', shareKeptUntil(doc))).toBe(false)
    expect(shareKeptUntil(doc)).toBe(T0 + SHARE_IDLE_MS + SHARE_KEPT_MS)

    // Once an entry is gone, even its cover is not lent.
    const removed = shareGone(doc, 'e1', T0 + 1000)
    expect(removed.stopped).toEqual({ at: T0 + 1000, why: 'removed' })
    expect(shareLends(removed, 'e1', 'cover', T0 + 1000)).toBe(false)
  })
})

describe('asks, sender actions, and views', () => {
  it('accepts asks only when ended (not removed), deduplicates by case-insensitive name, and caps at SHARE_MAX_ASKS', () => {
    const doc = makeDoc()
    // Live link refuses asks.
    expect(shareAsked(doc, { id: 'a1', name: 'Bob' }, T0 + 1000)).toEqual({
      refused: 'invalid',
      message: 'this link still plays',
    })

    // Removed link refuses asks.
    const removed = shareGone(doc, 'e1', T0 + 1000)
    expect(shareAsked(removed, { id: 'a1', name: 'Bob' }, T0 + 2000)).toEqual({
      refused: 'ended',
      message: 'these songs are no longer in their library',
    })

    // Stopped link accepts asks, deduplicates by name keeping original ask id, and caps count.
    const ended = applyShareAction(doc, { type: 'end' }, T0 + 1000)
    expect('refused' in ended).toBe(false)
    if ('refused' in ended) return

    const asked1 = shareAsked(ended, { id: 'a1', name: 'Bob' }, T0 + 2000)
    expect('refused' in asked1).toBe(false)
    if ('refused' in asked1) return
    const asked2 = shareAsked(asked1, { id: 'a2', name: 'bob' }, T0 + 3000)
    expect('refused' in asked2).toBe(false)
    if ('refused' in asked2) return
    expect(asked2.asks).toEqual([{ id: 'a1', name: 'bob', at: T0 + 3000 }])

    let many = asked2
    for (let i = 0; i < SHARE_MAX_ASKS + 5; i++) {
      const next = shareAsked(many, { id: `x-${i}`, name: `Friend ${i}` }, T0 + 4000 + i)
      if (!('refused' in next)) many = next
    }
    expect(many.asks).toHaveLength(SHARE_MAX_ASKS)
  })

  it('handles end, dismiss, and renew actions (refusing renew if all songs are gone)', () => {
    const doc = makeDoc()
    const ended = applyShareAction(doc, { type: 'end' }, T0 + 1000)
    if ('refused' in ended) throw new Error('expected doc')
    // Ending an already-ended link is idempotent.
    expect(applyShareAction(ended, { type: 'end' }, T0 + 2000)).toBe(ended)

    const withAsk = shareAsked(ended, { id: 'a1', name: 'Bob' }, T0 + 2000)
    if ('refused' in withAsk) throw new Error('expected doc')

    const dismissed = applyShareAction(withAsk, { type: 'dismiss', askId: 'a1' }, T0 + 2500)
    if ('refused' in dismissed) throw new Error('expected doc')
    expect(dismissed.asks).toEqual([])

    const renewed = applyShareAction(withAsk, { type: 'renew' }, T0 + 5000)
    if ('refused' in renewed) throw new Error('expected doc')
    expect(renewed.startedAt).toBe(T0 + 5000)
    expect(renewed.playedAt).toBeNull()
    expect(renewed.stopped).toBeNull()
    expect(renewed.asks).toEqual([])

    const removed = shareGone(doc, 'e1', T0 + 1000)
    expect(applyShareAction(removed, { type: 'renew' }, T0 + 2000)).toEqual({
      refused: 'ended',
      message: 'these songs are no longer in your library',
    })
  })

  it('hides sender-only stats from recipients in shareView and picks the first live cover in shareSummary', () => {
    const noCover = makeSong({ uid: 's1', cover: null })
    const withCover = makeSong({
      uid: 's2',
      audio: { key: 'audio/2.m4a', type: 'audio/mp4', bytes: 10 },
    })
    let doc = makeDoc([
      { id: 'e1', song: noCover },
      { id: 'e2', song: withCover },
    ])
    doc = sharePlayed(doc, T0 + 1000, true)
    doc = shareOpened(doc, 'Alice')
    doc = shareOpened(doc, null)

    const asRecipient = shareView(doc, { key: 'k', yours: false, asked: false, now: T0 + 2000 })
    expect(asRecipient.plays).toBe(0)
    expect(asRecipient.opened).toEqual([])
    expect(asRecipient.guests).toBe(0)
    expect(asRecipient.asks).toEqual([])

    const asSender = shareView(doc, { key: 'k', yours: true, asked: false, now: T0 + 2000 })
    expect(asSender.plays).toBe(1)
    expect(asSender.opened).toEqual(['Alice'])
    expect(asSender.guests).toBe(1)

    const summary = shareSummary(doc, { key: 'k', yours: true, asked: false, now: T0 + 2000 })
    expect(summary.songs).toBe(2)
    expect(summary.cover).toBe('e2')
    expect(summary.coverSong?.uid).toBe('s2')
  })
})
