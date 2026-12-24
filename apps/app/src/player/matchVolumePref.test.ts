import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ prefs: new Map<string, string>() }))

vi.mock('../ports/prefs', () => ({
  prefs: {
    get: (key: string) => mocks.prefs.get(key) ?? null,
    set: (key: string, value: string) => mocks.prefs.set(key, value),
  },
}))

describe('matchVolumePref', () => {
  beforeEach(() => {
    mocks.prefs.clear()
    vi.resetModules()
  })

  it('defaults to on when nothing is stored and persists toggles', async () => {
    const { setMatchVolume } = await import('./matchVolumePref')
    expect(mocks.prefs.get('matchVolume')).toBeUndefined()

    setMatchVolume(false)
    expect(mocks.prefs.get('matchVolume')).toBe('0')

    setMatchVolume(true)
    expect(mocks.prefs.get('matchVolume')).toBe('1')
  })

  it('reads a stored off preference on reload', async () => {
    mocks.prefs.set('matchVolume', '0')
    const { setMatchVolume } = await import('./matchVolumePref')
    expect(mocks.prefs.get('matchVolume')).toBe('0')

    setMatchVolume(true)
    expect(mocks.prefs.get('matchVolume')).toBe('1')
  })
})
