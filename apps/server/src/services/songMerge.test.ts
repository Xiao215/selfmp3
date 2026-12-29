import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Container } from '../container.js'
import { startLibrary, type TestLibrary } from '../fixtures/library.js'
import { newSong } from '../fixtures/songs.js'
import { SyncRepository } from '../repositories/sync.js'

const HLC_OLD = '0mfx3k2p1.0000.mac-3f9a1c2e'
const HLC_MID = '0mfx3k2p2.0000.mac-3f9a1c2e'
const HLC_NEW = '0mfx3k2p3.0000.mac-3f9a1c2e'

describe('SongMerge', () => {
  let library: TestLibrary
  let container: Container
  let sync: SyncRepository

  beforeAll(async () => {
    library = await startLibrary()
    container = library.container
    sync = new SyncRepository(container.db)
  })

  afterAll(() => library.close())

  let n = 0
  const insert = (overrides: Parameters<typeof newSong>[0]) =>
    container.songs.insert(newSong({ path: `merge-${++n}.m4a`, duration: 200, ...overrides }))

  it('returns false without mutating when merging a song with itself or a missing id', () => {
    const id = insert({ title: 'Solo' })
    expect(container.songMerge.merge(id, id, HLC_MID)).toBe(false)
    expect(container.songMerge.merge(id, 999999, HLC_MID)).toBe(false)
    expect(container.songMerge.merge(999999, id, HLC_MID)).toBe(false)
  })

  it('folds tags, love, blank metadata gaps, plays, and playlist places into the kept song without overwriting existing values', () => {
    const keptId = insert({
      title: 'Kept',
      artist: 'Original Artist',
      album: '',
      year: null,
      sourceUrl: null,
    })
    const extraId = insert({
      title: 'Duplicate',
      artist: 'Other Artist',
      album: 'Filled Album',
      year: 2024,
      sourceUrl: 'https://youtu.be/dQw4w9WgXcQ',
    })

    // Mark extra as loved and record plays on both.
    container.songs.patch(extraId, { loved: true })
    container.songs.recordPlay(keptId, '2026-09-01 10:00:00')
    container.stats.record(keptId, 60_000, true, '2026-09-01 10:00:00', 'play-kept-1')
    container.songs.recordPlay(extraId, '2026-09-02 12:00:00')
    container.stats.record(extraId, 60_000, true, '2026-09-02 12:00:00', 'play-extra-1')

    // Tags: t1 is on both, t2 only on extra, t3 on extra but explicitly removed later on kept.
    const t1 = container.tags.create('shared').id
    const t2 = container.tags.create('from-extra').id
    const t3 = container.tags.create('removed-later').id
    container.tags.addToSong(keptId, t1)
    container.tags.addToSong(extraId, t1)
    container.tags.addToSong(extraId, t2)
    container.tags.addToSong(extraId, t3)

    const keptUid = container.songs.mergeRow(keptId)!.uid
    const t3Uid = container.tags.ofSong(extraId).find(t => t.id === t3)!.uid
    sync.setStamp('songTag', keptUid, t3Uid, HLC_NEW)

    // Playlist: extra is in p1; both are in p2 (kept must not be duplicated).
    const p1 = container.playlists.create({
      name: 'Only Extra',
      description: '',
      kind: 'manual',
    }).id
    const p2 = container.playlists.create({ name: 'Both', description: '', kind: 'manual' }).id
    container.playlists.add(p1, [extraId])
    container.playlists.add(p2, [keptId, extraId])

    expect(container.songMerge.merge(extraId, keptId, HLC_MID)).toBe(true)

    const after = container.songs.byId(keptId)!
    // Existing artist is preserved; blank album, year, sourceUrl, and loved are filled.
    expect(after.artist).toBe('Original Artist')
    expect(after.album).toBe('Filled Album')
    expect(after.year).toBe(2024)
    expect(after.sourceUrl).toBe('https://youtu.be/dQw4w9WgXcQ')
    expect(after.loved).toBe(true)
    // Play counts summed and latest playedAt carried over.
    expect(after.playCount).toBe(2)
    expect(after.lastPlayedAt).toBe('2026-09-02 12:00:00')
    // Tags: t1 + t2 present, t3 skipped because kept's stamp HLC_NEW beat HLC_MID.
    expect(after.tagIds.sort((a, b) => a - b)).toEqual([t1, t2].sort((a, b) => a - b))
    // Playlist places moved without duplicating kept in p2.
    expect(container.playlists.songIds(container.playlists.byId(p1)!)).toEqual([keptId])
    expect(container.playlists.songIds(container.playlists.byId(p2)!)).toEqual([keptId])

    // Once the caller removes the duplicate copy, merge history still resolves its UID to keptId.
    const extraUid = container.songs.mergeRow(extraId)!.uid
    container.songs.delete(extraId)
    expect(sync.playedSongId(extraUid)).toBe(keptId)
  })

  it('respects a newer HLC stamp on loved so an older merge does not re-love an unloved song', () => {
    const keptId = insert({ title: 'Unloved Recently' })
    const extraId = insert({ title: 'Old Loved Copy' })
    container.songs.patch(extraId, { loved: true })
    const keptUid = container.songs.mergeRow(keptId)!.uid
    sync.setStamp('song', keptUid, 'loved', HLC_NEW)

    expect(container.songMerge.merge(extraId, keptId, HLC_OLD)).toBe(true)
    expect(container.songs.byId(keptId)?.loved).toBe(false)
  })
})
