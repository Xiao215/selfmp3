import { describe, expect, it, vi } from 'vitest'
import type { Api } from '../api/api.js'
import { ApiError } from '../api/error.js'
import { configureClient } from '../runtime.js'
import { createListenOutbox } from './outbox.js'

function memoryStore(initial: unknown = []) {
  let held: unknown = initial
  return {
    read: () => Promise.resolve(held),
    update: (change: (current: unknown) => unknown) => {
      held = change(held)
      return Promise.resolve(held)
    },
    peek: () => held,
  }
}

describe('the listen outbox', () => {
  it('sends a play recorded while a flush was already under way', async () => {
    const sent: number[] = []
    let firstAnswer = (): void => undefined
    let calls = 0
    const recordPlay = vi.fn((songId: number) => {
      calls += 1
      sent.push(songId)
      return calls === 1
        ? new Promise<void>(resolve => {
            firstAnswer = resolve
          })
        : Promise.resolve()
    })
    configureClient({ api: { recordPlay } as unknown as Api })
    const outbox = createListenOutbox(memoryStore())

    outbox.recordListen(1, 60_000, true)
    await vi.waitFor(() => expect(recordPlay).toHaveBeenCalledTimes(1))
    outbox.recordListen(2, 60_000, true)
    await Promise.resolve()
    firstAnswer()

    await vi.waitFor(() => expect(sent).toEqual([1, 2]))
  })

  it('keeps plays on transient errors (offline / 5xx) and flushes them once the server returns', async () => {
    const store = memoryStore()
    const recordPlay = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(0, 'offline', 'offline'))
      .mockResolvedValueOnce(undefined)
    configureClient({ api: { recordPlay } as unknown as Api })
    const outbox = createListenOutbox(store)

    outbox.recordListen(42, 61_000, true)
    await vi.waitFor(() => expect(recordPlay).toHaveBeenCalledTimes(1))
    // Still waiting in storage after offline failure.
    await vi.waitFor(() => expect(store.peek()).toHaveLength(1))

    const sent = await outbox.flushListens()
    expect(sent).toBe(1)
    expect(store.peek()).toEqual([])
  })

  it('drops permanently rejected plays (404/400) so they do not block later plays', async () => {
    const store = memoryStore()
    const recordPlay = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(404, 'not_found', 'gone'))
      .mockResolvedValueOnce(undefined)
    configureClient({ api: { recordPlay } as unknown as Api })
    const outbox = createListenOutbox(store)

    await store.update(() => [
      {
        kind: 'play',
        id: 'id-deleted-1',
        songId: 99,
        msPlayed: 60_000,
        completed: true,
        playedAt: '2026-09-01T00:00:00.000Z',
      },
      {
        kind: 'play',
        id: 'id-valid-2',
        songId: 100,
        msPlayed: 60_000,
        completed: true,
        playedAt: '2026-09-01T00:01:00.000Z',
      },
    ])

    const sent = await outbox.flushListens()
    expect(sent).toBe(1)
    expect(store.peek()).toEqual([])
  })

  it('falls back to in-memory storage if the persistent store throws', async () => {
    const brokenStore = {
      read: () => Promise.reject(new Error('disk full')),
      update: () => Promise.reject(new Error('disk full')),
    }
    const recordPlay = vi
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(undefined)
    configureClient({ api: { recordPlay } as unknown as Api })
    const outbox = createListenOutbox(brokenStore)

    outbox.recordListen(7, 65_000, false)
    await vi.waitFor(() => expect(recordPlay).toHaveBeenCalledTimes(1))

    expect(await outbox.flushListens()).toBe(1)
    expect(await outbox.flushListens()).toBe(0)
  })
})
