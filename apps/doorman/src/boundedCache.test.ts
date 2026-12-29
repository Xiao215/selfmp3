import { describe, expect, it } from 'vitest'
import { keep, recall, remember, type BoundedCache } from './boundedCache.js'

describe('boundedCache', () => {
  it('remembers values for 60 seconds and expires them at the boundary', () => {
    const cache: BoundedCache<string> = new Map()
    remember(cache, 'sess-1', 'alice', 1_000)

    expect(recall(cache, 'sess-1', 1_000)).toBe('alice')
    expect(recall(cache, 'sess-1', 60_999)).toBe('alice')
    expect(recall(cache, 'sess-1', 61_000)).toBeUndefined()
    expect(recall(cache, 'missing', 1_000)).toBeUndefined()
  })

  it('clears the cache once it reaches the 500-entry bound', () => {
    const cache = new Map<string, number>()
    for (let i = 0; i < 500; i++) keep(cache, `k${i}`, i)
    expect(cache.size).toBe(500)

    keep(cache, 'k500', 500)
    expect(cache.size).toBe(1)
    expect(cache.get('k500')).toBe(500)
    expect(cache.get('k0')).toBeUndefined()
  })
})
