import { describe, expect, it } from 'vitest'
import { recentImports } from './recent.js'
import type { KeyValueStore } from './store.js'

function memoryStore(): KeyValueStore {
  const data = new Map<string, unknown>()
  return {
    read: key => Promise.resolve(data.get(key)),
    write: (key, value) => {
      data.set(key, value)
      return Promise.resolve()
    },
    update: (key, change) => {
      const next = change(data.get(key))
      data.set(key, next)
      return Promise.resolve(next)
    },
  }
}

describe('recentImports', () => {
  it('remembers imports by canonical link identity, marks them undone, and expires after one hour', async () => {
    let clock = 1_000_000
    const store = memoryStore()
    const recent = recentImports(store, () => clock)

    const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42'
    await recent.remember(url, { where: 'http://localhost:4600', jobId: 'job-1', uid: null })

    // Lookup succeeds via a different URL form of the same video.
    expect(await recent.find('https://youtu.be/dQw4w9WgXcQ')).toEqual({
      at: 1_000_000,
      where: 'http://localhost:4600',
      jobId: 'job-1',
      uid: null,
      undone: false,
    })

    // Marking undone keeps the entry with undone: true.
    await recent.undone('https://youtu.be/dQw4w9WgXcQ')
    expect((await recent.find(url))?.undone).toBe(true)

    // After 1 hour the entry expires.
    clock += 60 * 60_000
    expect(await recent.find(url)).toBeNull()
  })

  it('batches rememberMany and ignores unrecognized URLs or corrupt store values', async () => {
    const store = memoryStore()
    await store.write('recent-imports', 'corrupt')
    const recent = recentImports(store, () => 5_000)

    await recent.rememberMany([
      {
        url: 'https://www.youtube.com/watch?v=abc12345678',
        started: { where: 'bucket', jobId: null, uid: 'u1' },
      },
      {
        url: '',
        started: { where: 'bucket', jobId: null, uid: 'u2' },
      },
    ])
    expect(await recent.find('https://youtu.be/abc12345678')).toMatchObject({ uid: 'u1' })
    expect(await recent.find('')).toBeNull()
  })
})
