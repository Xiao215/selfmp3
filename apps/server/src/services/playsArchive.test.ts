import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Container } from '../container.js'
import { startLibrary, type TestLibrary } from '../fixtures/library.js'
import { newSong } from '../fixtures/songs.js'
import { SyncRepository } from '../repositories/sync.js'
import { PlaysArchive } from './playsArchive.js'

describe('PlaysArchive', () => {
  let library: TestLibrary
  let container: Container
  let archive: PlaysArchive

  beforeAll(async () => {
    library = await startLibrary()
    container = library.container
    archive = new PlaysArchive({
      stats: container.stats,
      sync: new SyncRepository(container.db),
      deviceId: () => 'server-test-1',
    })
  })

  afterAll(() => library.close())

  it('serializes a month deterministically, restores idempotently, and skips corrupt or removed-song data', async () => {
    const song1 = container.songs.insert(newSong({ title: 'A', path: 'arch-a.m4a', duration: 200 }))
    const song2 = container.songs.insert(newSong({ title: 'B', path: 'arch-b.m4a', duration: 200 }))

    container.stats.record(song1, 65_000, true, '2026-08-15 10:00:00', 'client-play-1')
    container.stats.record(song2, 70_000, false, '2026-08-16 11:00:00', null)

    const months = archive.months()
    expect(months).toHaveLength(1)
    expect(months[0]).toMatchObject({ month: '2026-08', count: 2 })

    const first = archive.file('2026-08')
    const second = archive.file('2026-08')
    expect(first.count).toBe(2)
    expect(first.body.equals(second.body)).toBe(true)

    // Corrupt buffers return null instead of throwing.
    expect(archive.restore(Buffer.from('not-valid-json'))).toBeNull()
    expect(archive.restore(Buffer.from(JSON.stringify({ format: 99 })))).toBeNull()

    // Restoring into a second library that has only song1 restores song1's play once and skips song2.
    const song1Uid = container.songs.mergeRow(song1)!.uid
    const secondLib = await startLibrary()
    try {
      secondLib.container.songs.insertAdopted({
        uid: song1Uid,
        path: 'arch-a.m4a',
        title: 'A',
        artist: '',
        album: '',
        albumArtist: '',
        trackNo: null,
        year: null,
        duration: 200,
        sizeBytes: 1,
        mime: 'audio/mp4',
        lyricsKind: 'none',
        instrumental: false,
        loved: false,
        restUntil: null,
        playCount: 0,
        lastPlayedAt: null,
        addedAt: '2026-08-01 00:00:00',
        sourceUrl: null,
        cameWith: null,
      })
      const secondArchive = new PlaysArchive({
        stats: secondLib.container.stats,
        sync: new SyncRepository(secondLib.container.db),
        deviceId: () => 'server-test-2',
      })
      expect(secondArchive.restore(first.body)).toEqual({ month: '2026-08', restored: 1 })
      expect(secondArchive.restore(first.body)).toEqual({ month: '2026-08', restored: 0 })
      expect(secondArchive.months()).toEqual([
        expect.objectContaining({ month: '2026-08', count: 1 }),
      ])
    } finally {
      await secondLib.close()
    }
  })
})
