import { describe, expect, it } from 'vitest'
import {
  audibleLevel,
  loudnessGain,
  MATCH_VOLUME_TARGET_LUFS,
  UNANALYSED_LOUDNESS_LUFS,
} from './engineCore.js'

describe('loudnessGain', () => {
  it('returns unity when Match volume is off', () => {
    expect(loudnessGain(-6, false)).toBe(1)
    expect(loudnessGain(null, false)).toBe(1)
  })

  it('attenuates loud tracks toward the −16 LUFS target without boosting quiet ones', () => {
    // 6 dB above target → linear gain of 10^(-6/20) ≈ 0.5012.
    expect(loudnessGain(-10, true)).toBeCloseTo(10 ** (-6 / 20), 5)
    // At or quieter than target: attenuate-only, stays at unity.
    expect(loudnessGain(MATCH_VOLUME_TARGET_LUFS, true)).toBe(1)
    expect(loudnessGain(-22, true)).toBe(1)
  })

  it('applies the gentle −4 dB fallback when loudness is missing or non-finite', () => {
    const expected = 10 ** ((MATCH_VOLUME_TARGET_LUFS - UNANALYSED_LOUDNESS_LUFS) / 20)
    expect(loudnessGain(null, true)).toBeCloseTo(expected, 5)
    expect(loudnessGain(undefined, true)).toBeCloseTo(expected, 5)
    expect(loudnessGain(Number.NaN, true)).toBeCloseTo(expected, 5)
  })

  it('floors extreme outlier measurements at −18 dB', () => {
    expect(loudnessGain(10, true)).toBeCloseTo(10 ** (-18 / 20), 5)
  })
})

describe('audibleLevel', () => {
  it('scales user volume by loudness gain while keeping mute at zero', () => {
    expect(audibleLevel({ volume: 0.8, muted: false }, 0.5)).toBeCloseTo(0.4, 5)
    expect(audibleLevel({ volume: 0.8, muted: true }, 0.5)).toBe(0)
    expect(audibleLevel({ volume: 1, muted: false })).toBe(1)
  })
})
