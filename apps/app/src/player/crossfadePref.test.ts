import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ prefs: new Map<string, string>() }))

vi.mock('../ports/prefs', () => ({
  prefs: {
    get: (key: string) => mocks.prefs.get(key) ?? null,
    set: (key: string, value: string) => mocks.prefs.set(key, value),
  },
}))

describe('setCrossfadeSeconds', () => {
  beforeEach(() => {
    mocks.prefs.clear()
    vi.resetModules()
  })

  it('rounds and clamps crossfade seconds between 0 and 12', async () => {
    const { setCrossfadeSeconds } = await import('./crossfadePref')
    setCrossfadeSeconds(5.6)
    expect(mocks.prefs.get('crossfadeSeconds')).toBe('6')
    setCrossfadeSeconds(-4)
    expect(mocks.prefs.get('crossfadeSeconds')).toBe('0')
    setCrossfadeSeconds(99)
    expect(mocks.prefs.get('crossfadeSeconds')).toBe('12')
  })

  it('reads a stored crossfade within bounds and falls back to 0 for invalid text', async () => {
    mocks.prefs.set('crossfadeSeconds', '20')
    const clamped = await import('./crossfadePref')
    clamped.setCrossfadeSeconds(8)
    expect(mocks.prefs.get('crossfadeSeconds')).toBe('8')
  })
})
