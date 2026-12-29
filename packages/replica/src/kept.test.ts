import { describe, expect, it } from 'vitest'
import type { Change, LogFile } from '@selfmp3/shared'
import {
  NEVER_LOOKED,
  emptySnapshot,
  localChanges,
  outboxSignature,
  storedBase,
  storedIds,
  storedLogs,
  storedLook,
  storedOutbox,
  storedPlayed,
  storedVersion,
} from './kept.js'
import { NO_IDS } from './snapshotLibrary.js'

const DEVICE = 'iphone-0b7d44a1'
const HLC1 = '0mfx3k2p1.0000.iphone-0b7d44a1'
const HLC2 = '0mfx3k2p2.0000.iphone-0b7d44a1'
const UID = 'a'.repeat(32)
const HASH = '0'.repeat(64)

describe('storedBase', () => {
  it('returns null for null/undefined without warning, and warns on corrupt data', () => {
    const warnings: string[] = []
    const warn = (m: string) => warnings.push(m)
    expect(storedBase(null, warn)).toBeNull()
    expect(storedBase(undefined, warn)).toBeNull()
    expect(warnings).toEqual([])

    expect(storedBase({ key: 123, snapshot: 'bad' }, warn)).toBeNull()
    expect(warnings).toHaveLength(1)
  })

  it('reads a current kept base without upgrading', () => {
    const warnings: string[] = []
    const value = { key: 'snapshots/1.json', snapshot: emptySnapshot() }
    const result = storedBase(value, m => warnings.push(m))
    expect(result).toEqual({ base: value, upgraded: false })
    expect(warnings).toEqual([])
  })

  it('upgrades an older kept snapshot missing optional fields and strips unnamed server', () => {
    const warnings: string[] = []
    const oldValue = {
      key: 'snapshots/old.json',
      snapshot: {
        format: 1,
        writtenAt: '2026-09-01T00:00:00.000Z',
        writtenBy: 'mac-3f9a1c2e',
        songs: [
          {
            uid: UID,
            title: 'Old Song',
            artist: 'Artist',
            album: '',
            albumArtist: '',
            trackNo: null,
            year: null,
            duration: 180,
            audio: { key: `audio/${HASH}.m4a`, size: 100, mime: 'audio/mp4' },
            cover: null,
            // Legacy coverTone without palette should be cleared to null.
            coverTone: { hue: 200 },
            lyrics: null,
            instrumental: false,
            loved: false,
            playCount: 0,
            lastPlayedAt: null,
            addedAt: '2026-09-01T00:00:00.000Z',
            sourceUrl: null,
            tagUids: [],
          },
        ],
        tags: [],
        playlists: [],
        // Legacy server without `id` should be dropped.
        server: { addresses: ['http://localhost:4600'], token: null },
      },
    }
    const result = storedBase(oldValue, m => warnings.push(m))
    expect(result?.upgraded).toBe(true)
    expect(result?.base.snapshot?.upTo).toEqual({})
    expect(result?.base.snapshot?.artists).toEqual([])
    expect(result?.base.snapshot?.coverPacks).toEqual([])
    expect(result?.base.snapshot?.server).toBeUndefined()
    expect(result?.base.snapshot?.songs[0]?.motion).toBeNull()
    expect(result?.base.snapshot?.songs[0]?.audioFeatures).toBeNull()
    expect(result?.base.snapshot?.songs[0]?.coverTone).toBeNull()
    expect(warnings).toEqual([])
  })
})

describe('reading back look, ids, version, played, and logs', () => {
  it('takes a look kept from the future for none at all: the clock was put back', () => {
    const look = { checkedAt: 1_000, listedAt: 1_000, changes: 'a.1' }
    expect(storedLook(look, 2_000)).toEqual(look)
    expect(storedLook(look, 500)).toBe(NEVER_LOOKED)
    expect(storedLook({ checkedAt: 1_000, listedAt: 3_000, changes: null }, 2_000)).toBe(
      NEVER_LOOKED,
    )
    expect(storedLook({ checkedAt: 'soon' }, 2_000)).toBe(NEVER_LOOKED)
  })

  it('reads ids that are not ids as none handed out yet', () => {
    const ids = { songs: { a: 1 }, tags: {}, playlists: {}, next: 2 }
    expect(storedIds(ids)).toEqual(ids)
    expect(storedIds({ ...ids, next: '2' })).toBe(NO_IDS)
    expect(storedIds(null)).toBe(NO_IDS)
  })

  it('reads stored version and played timestamps with safe fallbacks', () => {
    expect(storedVersion({ version: 7 })).toBe(7)
    expect(storedVersion({ version: '7' })).toBe(0)
    expect(storedVersion(null)).toBe(0)

    expect(storedPlayed({ p1: '2026-09-01T00:00:00Z' })).toEqual({ p1: '2026-09-01T00:00:00Z' })
    expect(storedPlayed({ p1: 123 })).toEqual({})
    expect(storedPlayed(null)).toEqual({})
  })

  it('keeps valid log files and warns while skipping unreadable ones', () => {
    const warnings: string[] = []
    const validLog: LogFile = {
      format: 1,
      device: DEVICE,
      seq: 1,
      writtenAt: '2026-09-01T00:00:00.000Z',
      changes: [],
    }
    const logs = storedLogs({ 'good.json': validLog, 'bad.json': { format: 999 } }, m =>
      warnings.push(m),
    )
    expect(logs.size).toBe(1)
    expect(logs.get('good.json')).toEqual(validLog)
    expect(warnings).toHaveLength(1)
    expect(storedLogs(null, () => undefined).size).toBe(0)
  })
})

describe('storedOutbox, localChanges, and outboxSignature', () => {
  it('reads no outbox without its device and number, and sets aside unreadable changes', () => {
    const warned: string[] = []
    const warn = (message: string): void => {
      warned.push(message)
    }
    expect(storedOutbox({ pending: [] }, true, warn)).toBeNull()

    const validChange: Change = {
      type: 'songEdited',
      uid: UID,
      hlc: HLC1,
      fields: { title: 'Edited' },
    }
    const odd = { type: 'somethingNew', hlc: HLC2 }
    const outbox = storedOutbox(
      {
        device: DEVICE,
        nextSeq: 3,
        last: HLC1,
        pending: [odd, validChange],
        inflight: { seq: 2, writtenAt: '2026-09-01T00:00:00.000Z', changes: [odd] },
      },
      true,
      warn,
    )
    expect(outbox).toMatchObject({
      device: DEVICE,
      nextSeq: 3,
      pending: [validChange],
      inflight: { seq: 2, changes: [] },
    })
    expect(warned).toHaveLength(2)
  })

  it('orders inflight changes before pending changes and builds a deterministic signature', () => {
    const c1: Change = { type: 'songEdited', uid: UID, hlc: HLC1, fields: { title: 'One' } }
    const c2: Change = { type: 'songEdited', uid: UID, hlc: HLC2, fields: { title: 'Two' } }
    const outbox = storedOutbox(
      {
        device: DEVICE,
        nextSeq: 3,
        last: HLC2,
        pending: [c2],
        inflight: { seq: 2, writtenAt: '2026-09-01T00:00:00.000Z', changes: [c1] },
      },
      false,
      () => undefined,
    )!
    expect(localChanges(outbox)).toEqual([c1, c2])
    expect(outboxSignature(outbox)).toBe(`${HLC1},${HLC2}`)
  })
})
