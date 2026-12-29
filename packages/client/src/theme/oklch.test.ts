import { describe, expect, it } from 'vitest'
import { oklchToHex, oklchToHexAlpha } from './oklch.js'

describe('oklchToHex and oklchToHexAlpha', () => {
  it('converts black, white, and representative OKLCH colours to expected sRGB hex', () => {
    expect(oklchToHex(0, 0, 0)).toBe('#000000')
    expect(oklchToHex(1, 0, 0)).toBe('#ffffff')
    expect(oklchToHex(0.72, 0.16, 268)).toMatch(/^#[0-9a-f]{6}$/)
    // Hue wraps modulo 360.
    expect(oklchToHex(0.72, 0.16, 268 + 360)).toBe(oklchToHex(0.72, 0.16, 268))
  })

  it('clips out-of-gamut chroma cleanly and encodes clamped alpha as 8-digit hex', () => {
    expect(oklchToHex(0.7, 0.9, 140)).toMatch(/^#[0-9a-f]{6}$/)
    expect(oklchToHexAlpha(1, 0, 0, 0)).toBe('#ffffff00')
    expect(oklchToHexAlpha(1, 0, 0, 0.5)).toBe('#ffffff80')
    expect(oklchToHexAlpha(1, 0, 0, 1)).toBe('#ffffffff')
    expect(oklchToHexAlpha(1, 0, 0, 2)).toBe('#ffffffff')
    expect(oklchToHexAlpha(1, 0, 0, -1)).toBe('#ffffff00')
  })
})
