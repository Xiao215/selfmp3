import { useEffect } from 'react'
import { useServerApi } from '../../connection/useServerApi'
import { pendingReports, sentReport } from './usage'

/** How often a device looks for a finished day to send, while it is open. */
const LOOK_EVERY_MS = 60 * 60 * 1000

/**
 * The looks, one after another, app-wide: a look that starts while another
 * is still sending (the server reached anew) reads what is left once that one
 * is done, rather than sending the same day again — the server adds a day to
 * its totals each time it is sent.
 */
let looks: Promise<void> = Promise.resolve()

/**
 * Sends the days this device counted (usage.ts) to its library's server, once
 * each, the day after: today's counts go tomorrow. Nothing is sent while no
 * server answers; the days wait, a week at most.
 */
export function useUsageReport(): void {
  const { api } = useServerApi()

  useEffect(() => {
    if (!api) return
    let stopped = false
    const send = async (): Promise<void> => {
      for (const report of pendingReports()) {
        if (stopped) return
        try {
          await api.reportUsage(report)
          sentReport(report.day)
        } catch {
          // The server away, or refusing for now: the day waits for the next look.
          return
        }
      }
    }
    const look = (): void => {
      looks = looks.then(send, send).catch(() => undefined)
    }
    look()
    const timer = setInterval(look, LOOK_EVERY_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [api])
}
