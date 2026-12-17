import { REQUEST_TIMEOUT_MS, TIMED_OUT } from '@selfmp3/client'
import type { CloudPlatform } from '@selfmp3/replica'

/**
 * `fetch` with a deadline, for `@selfmp3/replica`'s requests to the doorman.
 *
 * On bad signal (stalled cellular, dead Wi-Fi) a bare `fetch` sits open until
 * the OS gives up, leaving a screen waiting for a reply when a kept copy is
 * already on disk. Clearing the timer once response headers arrive lets large
 * snapshots and sound packs finish reading without cutting them off.
 */
export function cloudFetchWithin(timeoutMs: number): CloudPlatform['fetch'] {
  return async (url, init) => {
    const controller = new AbortController()
    let late = false
    const timer = setTimeout(() => {
      late = true
      controller.abort()
    }, timeoutMs)
    try {
      return await fetch(url, { ...(init as RequestInit | undefined), signal: controller.signal })
    } catch (error) {
      if (late) throw new Error(TIMED_OUT)
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
}

export const cloudFetch = cloudFetchWithin(REQUEST_TIMEOUT_MS)
