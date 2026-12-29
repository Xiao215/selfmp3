import { describe, expect, it } from 'vitest'
import {
  PAUSE_MS,
  PERSON_MAY_BORROW,
  ThrottleStateSchema,
  budgetPerHour,
  burstCapacity,
  freshState,
  isRateLimited,
  penalize,
  refill,
  resetRatchet,
  spend,
  turnsWaitMs,
  waitMs,
  youtubeAddressOf,
} from './ytBudget.js'

const HOUR_MS = 3_600_000
const T0 = 1_700_000_000_000

describe('ytBudget token bucket', () => {
  it('starts empty with full ratchet and distinct signed-out vs signed-in rates', () => {
    const state = freshState(T0)
    expect(state).toEqual({
      tokens: 0,
      ratchet: 1,
      updatedAt: T0,
      pausedUntil: 0,
      limitedAt: 0,
    })
    expect(budgetPerHour(state, false)).toBe(150)
    expect(budgetPerHour(state, true)).toBe(1000)
    expect(burstCapacity(false)).toBe(30)
    expect(burstCapacity(true)).toBe(50)
  })

  it('refills proportionally to elapsed time and caps at burst capacity', () => {
    const empty = freshState(T0)
    // Signed out: 150/hr = 1 token every 24s. After 120s -> 5 tokens.
    const afterTwoMin = refill(empty, false, T0 + 120_000)
    expect(afterTwoMin.tokens).toBeCloseTo(5, 6)
    expect(afterTwoMin.updatedAt).toBe(T0 + 120_000)

    // Clock moving backwards or zero elapsed returns the same state unchanged.
    expect(refill(afterTwoMin, false, T0 + 120_000)).toBe(afterTwoMin)
    expect(refill(afterTwoMin, false, T0)).toBe(afterTwoMin)

    // Long idle caps at burst capacity rather than accumulating unboundedly.
    expect(refill(empty, false, T0 + 10 * HOUR_MS).tokens).toBe(burstCapacity(false))
    expect(refill(empty, true, T0 + 10 * HOUR_MS).tokens).toBe(burstCapacity(true))
  })

  it('spends tokens, refuses when empty, and lets a person borrow below zero', () => {
    const empty = freshState(T0)
    expect(spend(empty, false, T0)).toBeNull()
    expect(waitMs(empty, false, T0)).toBe(24_000)

    // A person may borrow up to PERSON_MAY_BORROW below empty, then has to wait.
    let current = empty
    for (let i = 0; i < PERSON_MAY_BORROW; i++) {
      expect(waitMs(current, false, T0, PERSON_MAY_BORROW)).toBe(0)
      const next = spend(current, false, T0, PERSON_MAY_BORROW)
      expect(next).not.toBeNull()
      current = next!
    }
    // Now at -PERSON_MAY_BORROW tokens: even borrowing is exhausted.
    expect(current.tokens).toBe(-PERSON_MAY_BORROW)
    expect(spend(current, false, T0, PERSON_MAY_BORROW)).toBeNull()
    expect(waitMs(current, false, T0, PERSON_MAY_BORROW)).toBe(24_000)

    // The queue (borrow = 0) waits until tokens refill back to 1.
    expect(waitMs(current, false, T0)).toBe((PERSON_MAY_BORROW + 1) * 24_000)
  })

  it('computes turnsWaitMs for multi-item queues and respects pauses', () => {
    const empty = freshState(T0)
    // 10 items signed out at 24s each = 240s.
    expect(turnsWaitMs(empty, false, T0, 10)).toBe(240_000)

    // Pause outranks available tokens.
    const fullButPaused = {
      ...refill(empty, false, T0 + HOUR_MS),
      pausedUntil: T0 + HOUR_MS + 60_000,
    }
    expect(spend(fullButPaused, false, T0 + HOUR_MS)).toBeNull()
    expect(waitMs(fullButPaused, false, T0 + HOUR_MS)).toBe(60_000)
    // Once the pause expires, tokens are immediately spendable.
    expect(waitMs(fullButPaused, false, T0 + HOUR_MS + 60_000)).toBe(0)
    expect(spend(fullButPaused, false, T0 + HOUR_MS + 60_000)).not.toBeNull()
  })

  it('penalizes by emptying, pausing, halving the ratchet once per incident, and flooring at 1/16', () => {
    const full = refill(freshState(T0), false, T0 + HOUR_MS)
    const first = penalize(full, T0 + HOUR_MS)
    expect(first.tokens).toBe(0)
    expect(first.ratchet).toBe(0.5)
    expect(first.pausedUntil).toBe(T0 + HOUR_MS + PAUSE_MS)
    expect(budgetPerHour(first, false)).toBe(75)

    // Second refusal within 30-minute cooldown extends pause but does not halve again.
    const withinCooldown = penalize(first, T0 + HOUR_MS + 10 * 60_000)
    expect(withinCooldown.ratchet).toBe(0.5)
    expect(withinCooldown.pausedUntil).toBe(T0 + HOUR_MS + 10 * 60_000 + PAUSE_MS)

    // Separate incidents past cooldown keep halving down to 1/16 and no lower.
    let s = first
    let t = T0 + HOUR_MS
    for (let i = 0; i < 6; i++) {
      t += 31 * 60_000
      s = penalize(s, t)
    }
    expect(s.ratchet).toBe(1 / 16)

    // Manual reset restores ratchet and clears pause/limitedAt without changing tokens.
    const restored = resetRatchet(s, t + 1000)
    expect(restored.ratchet).toBe(1)
    expect(restored.pausedUntil).toBe(0)
    expect(restored.limitedAt).toBe(0)
    expect(restored.updatedAt).toBe(t + 1000)
  })

  it('validates stored ThrottleState with ThrottleStateSchema', () => {
    expect(ThrottleStateSchema.safeParse(freshState(T0)).success).toBe(true)
    expect(ThrottleStateSchema.safeParse({ ...freshState(T0), ratchet: 0 }).success).toBe(false)
    expect(ThrottleStateSchema.safeParse({ ...freshState(T0), ratchet: 1.5 }).success).toBe(false)
  })
})

describe('isRateLimited', () => {
  it('matches known YouTube rate-limit and bot-wall messages regardless of case', () => {
    for (const msg of [
      "ERROR: [youtube] Sign in to confirm you're not a bot",
      'HTTP Error 429: Too Many Requests',
      'The page needs to be reloaded',
      'Redirected to https://www.google.com/sorry/index',
      'Our systems have detected unusual traffic from your computer',
      'InnertubeError: Request failed with status code 429',
    ]) {
      expect(isRateLimited(msg)).toBe(true)
    }
  })

  it('does not treat age-gating or ordinary video errors as rate limits', () => {
    for (const msg of [
      'Sign in to confirm your age',
      'Video unavailable',
      'Private video',
      'This video is not available in your country',
    ]) {
      expect(isRateLimited(msg)).toBe(false)
    }
  })
})

describe('youtubeAddressOf', () => {
  it('reads the address YouTube gave a media link to', () => {
    expect(
      youtubeAddressOf(
        'https://rr4---sn-a5meknzr.googlevideo.com/videoplayback?expire=1&ip=104.133.198.141&id=o',
      ),
    ).toBe('104.133.198.141')
    expect(
      youtubeAddressOf(
        'https://rr1---sn-x.googlevideo.com/videoplayback?ip=2601%3A647%3A6800%3A%3A1',
      ),
    ).toBe('2601:647:6800::1')
  })

  it('says nothing of a link that is not YouTube’s media, or names no address', () => {
    expect(youtubeAddressOf('https://www.youtube.com/watch?v=dQw4w9WgXcQ&ip=1.2.3.4')).toBeNull()
    expect(youtubeAddressOf('https://evil.test/googlevideo.com?ip=1.2.3.4')).toBeNull()
    expect(youtubeAddressOf('https://rr1---sn-x.googlevideo.com/videoplayback')).toBeNull()
    expect(
      youtubeAddressOf('https://rr1---sn-x.googlevideo.com/videoplayback?ip=<script>'),
    ).toBeNull()
    expect(youtubeAddressOf('not a link')).toBeNull()
  })
})
