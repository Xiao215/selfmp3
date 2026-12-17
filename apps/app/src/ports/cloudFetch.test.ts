import { afterEach, describe, expect, it, vi } from 'vitest'
import { TIMED_OUT } from '@selfmp3/client'

import { cloudFetchWithin } from './cloudFetch'

describe('cloudFetchWithin', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('passes through a response that arrives before the deadline', async () => {
    const response = new Response('ok', { status: 200 })
    const stub = vi.fn().mockResolvedValue(response)
    vi.stubGlobal('fetch', stub)

    const result = await cloudFetchWithin(500)('https://doorman.example/v1/health')
    expect(result).toBe(response)
    expect(stub).toHaveBeenCalledTimes(1)
  })

  it('aborts a stalled request and throws TIMED_OUT when the deadline elapses', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('signal is aborted without reason'))
            })
          }),
      ),
    )

    const pending = cloudFetchWithin(500)('https://doorman.example/v1/files/lyrics/x.words')
    const settled = expect(pending).rejects.toThrow(TIMED_OUT)
    await vi.advanceTimersByTimeAsync(500)
    await settled
  })
})
