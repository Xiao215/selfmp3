import { describe, expect, it } from 'vitest'
import { LISTENING_GAP_SECONDS, PLAY_COUNT_SECONDS, countsAsPlay, secondsToCount } from './plays.js'

describe('secondsToCount', () => {
  it('caps at PLAY_COUNT_SECONDS for normal songs and uses full duration for short songs', () => {
    expect(secondsToCount(240)).toBe(PLAY_COUNT_SECONDS)
    expect(secondsToCount(PLAY_COUNT_SECONDS)).toBe(PLAY_COUNT_SECONDS)
    expect(secondsToCount(35)).toBe(35)
    expect(secondsToCount(0)).toBe(0)
    expect(secondsToCount(-10)).toBe(0)
  })
})

describe('countsAsPlay', () => {
  it('requires a full minute for long songs, or full duration for short songs, when not completed', () => {
    expect(countsAsPlay(59.9, 200, false)).toBe(false)
    expect(countsAsPlay(60, 200, false)).toBe(true)
    expect(countsAsPlay(29.9, 30, false)).toBe(false)
    expect(countsAsPlay(30, 30, false)).toBe(true)
  })

  it('allows one listening-gap grace on natural completion, but rejects seeking straight to the end', () => {
    expect(countsAsPlay(PLAY_COUNT_SECONDS - LISTENING_GAP_SECONDS, 200, true)).toBe(true)
    expect(countsAsPlay(PLAY_COUNT_SECONDS - LISTENING_GAP_SECONDS - 0.5, 200, true)).toBe(false)
    // Seeking to the end after 3 seconds of a long song does not count.
    expect(countsAsPlay(3, 720, true)).toBe(false)
    // Short song completing near the end counts.
    expect(countsAsPlay(18, 20, true)).toBe(true)
  })

  it('never counts zero, negative, or NaN heard time even if completed', () => {
    expect(countsAsPlay(0, 0, true)).toBe(false)
    expect(countsAsPlay(0, 1, true)).toBe(false)
    expect(countsAsPlay(-5, 10, true)).toBe(false)
    expect(countsAsPlay(Number.NaN, 10, true)).toBe(false)
  })
})
