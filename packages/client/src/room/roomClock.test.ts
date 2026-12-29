import { describe, expect, it } from 'vitest'
import { CLOCK_SAMPLES, clockOffset, shouldResync, withClockSample } from './roomClock.js'

describe('roomClock', () => {
  it('keeps at most CLOCK_SAMPLES newest samples and drops impossible negative round trips', () => {
    let samples = withClockSample([], { sentAt: 200, receivedAt: 100, serverTime: 150 })
    expect(samples).toEqual([])

    for (let i = 0; i < CLOCK_SAMPLES + 3; i++) {
      samples = withClockSample(samples, {
        sentAt: i * 1000,
        receivedAt: i * 1000 + 50,
        serverTime: i * 1000 + 25,
      })
    }
    expect(samples).toHaveLength(CLOCK_SAMPLES)
    expect(samples[0]?.sentAt).toBe(3000)
  })

  it('computes clock offset from the shortest round-trip sample and returns 0 when empty', () => {
    expect(clockOffset([])).toBe(0)
    const offset = clockOffset([
      { sentAt: 1000, receivedAt: 1400, serverTime: 2500 }, // 400ms RTT -> +1300
      { sentAt: 2000, receivedAt: 2020, serverTime: 3010 }, // 20ms RTT -> +1000 (best)
      { sentAt: 3000, receivedAt: 3200, serverTime: 4500 }, // 200ms RTT -> +1400
    ])
    expect(offset).toBe(1000)
  })

  it('only requests resync when drift exceeds the 0.35s tolerance', () => {
    expect(shouldResync(10.0, 10.35)).toBe(false)
    expect(shouldResync(10.0, 9.65)).toBe(false)
    expect(shouldResync(10.0, 10.36)).toBe(true)
    expect(shouldResync(10.0, 9.64)).toBe(true)
  })
})
