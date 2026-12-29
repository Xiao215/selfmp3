import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Container } from '../container.js'
import { startLibrary, type TestLibrary } from '../fixtures/library.js'
import { newSong } from '../fixtures/songs.js'

/** The tag routes through the real app and a real database. */
describe('tag routes', () => {
  let library: TestLibrary
  let container: Container

  beforeAll(async () => {
    library = await startLibrary()
    container = library.container
  })

  afterAll(() => library.close())

  let files = 0
  const insert = (title: string) =>
    container.songs.insert(newSong({ title, path: `${title}-${++files}.m4a`, duration: 200 }))

  it('creates tags idempotently, updates name/hue, and refuses duplicate renames or missing ids', async () => {
    const first = await library.send('POST', '/api/tags', { name: 'Chill', hue: 180 })
    expect(first.status).toBe(200)
    const created = (await first.json()) as { id: number; name: string; hue: number }
    expect(created).toMatchObject({ name: 'Chill', hue: 180 })

    // Creating the same tag again converges on the existing row.
    const dup = await library.send('POST', '/api/tags', { name: 'Chill', hue: 200 })
    expect(dup.status).toBe(200)
    expect(((await dup.json()) as { id: number }).id).toBe(created.id)

    // Invalid body is rejected with 400.
    expect((await library.send('POST', '/api/tags', { name: '' })).status).toBe(400)

    // Rename + hue update succeeds.
    const patched = await library.send('PATCH', `/api/tags/${created.id}`, {
      name: 'Ambient',
      hue: 220,
    })
    expect(patched.status).toBe(200)
    expect(await patched.json()).toMatchObject({ id: created.id, name: 'Ambient', hue: 220 })

    // Renaming onto another existing tag's name is refused with 409.
    const other = (await (
      await library.send('POST', '/api/tags', { name: 'Focus', hue: 90 })
    ).json()) as { id: number }
    const clash = await library.send('PATCH', `/api/tags/${other.id}`, { name: 'Ambient' })
    expect(clash.status).toBe(409)

    // Nonexistent tag id returns 404 on patch, delete, and bulk.
    expect((await library.send('PATCH', '/api/tags/999999', { name: 'Nope' })).status).toBe(404)
    expect((await library.send('DELETE', '/api/tags/999999')).status).toBe(404)
    expect(
      (
        await library.send('POST', '/api/tags/bulk', {
          tagId: 999999,
          songIds: [1],
          action: 'add',
        })
      ).status,
    ).toBe(404)
  })

  it('tags and untags the songs still there when one in the selection was removed meanwhile', async () => {
    const one = insert('One')
    const two = insert('Two')
    const gone = insert('Gone')
    container.songs.delete(gone)
    const tag = container.tags.create('bulk').id

    const addRes = await library.send('POST', '/api/tags/bulk', {
      tagId: tag,
      songIds: [gone, one, two],
      action: 'add',
    })
    expect(addRes.status).toBe(200)
    expect(await addRes.json()).toEqual({ affected: 2 })
    expect(container.songs.byId(one)?.tagIds).toEqual([tag])
    expect(container.songs.byId(two)?.tagIds).toEqual([tag])

    const removeRes = await library.send('POST', '/api/tags/bulk', {
      tagId: tag,
      songIds: [one],
      action: 'remove',
    })
    expect(removeRes.status).toBe(200)
    expect(await removeRes.json()).toEqual({ affected: 1 })
    expect(container.songs.byId(one)?.tagIds).toEqual([])
    expect(container.songs.byId(two)?.tagIds).toEqual([tag])
  })

  it('leaves a playlist that filled from a deleted tag with its songs', async () => {
    const song = insert('Followed')
    const tag = container.tags.create('followed').id
    container.tags.addToSong(song, tag)
    const playlist = container.playlists.create({
      name: 'Follows',
      description: '',
      kind: 'live',
      rules: {
        match: 'all',
        rules: [{ field: 'tag', op: 'has', tagId: tag }],
        orderBy: 'title',
        order: 'asc',
        limit: null,
      },
    }).id

    expect((await library.send('DELETE', `/api/tags/${tag}`)).status).toBe(200)

    const after = container.playlists.byId(playlist)!
    expect(after).toMatchObject({ kind: 'manual', songCount: 1 })
    expect(container.playlists.songIds(after)).toEqual([song])
  })
})
