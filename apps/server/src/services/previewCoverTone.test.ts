import { describe, expect, it, vi } from 'vitest'
import type { CoverTone } from '@selfmp3/shared'
import { createLogger } from '../logger.js'
import { isCoverUrl, PreviewCoverTones } from './previewCoverTone.js'

const TONE: CoverTone = { hue: 200, chroma: 0.1 }
const COVER = 'https://yt3.googleusercontent.com/abc=w544-h544-l90-rj'

function tones(
  options: {
    status?: number
    tone?: CoverTone | null
    redirects?: Record<string, string>
    body?: Uint8Array
  } = {},
) {
  const fetched: string[] = []
  const read = vi.fn(() => Promise.resolve(options.tone === undefined ? TONE : options.tone))
  const service = new PreviewCoverTones({
    logger: createLogger('silent'),
    fetch: ((url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual')
      fetched.push(url)
      const location = options.redirects?.[url]
      if (location !== undefined) {
        return Promise.resolve(new Response(null, { status: 302, headers: { location } }))
      }
      const response = new Response(options.body ?? new Uint8Array([1, 2, 3]), {
        status: options.status ?? 200,
      })
      Object.defineProperty(response, 'url', { value: url })
      return Promise.resolve(response)
    }) as typeof fetch,
    read,
  })
  return { service, fetched, read }
}

describe('isCoverUrl', () => {
  it('takes a cover from where YouTube keeps them, over https, and nothing else', () => {
    expect(isCoverUrl(COVER)).toBe(true)
    expect(isCoverUrl('https://i.ytimg.com/vi/x/hqdefault.jpg')).toBe(true)
    expect(isCoverUrl('https://i2.hdslb.com/bfs/archive/abc.jpg')).toBe(true)
    expect(isCoverUrl('https://archive.biliimg.com/bfs/archive/abc.jpg')).toBe(true)
    expect(isCoverUrl('http://i2.hdslb.com/bfs/archive/abc.jpg')).toBe(false)
    expect(isCoverUrl('http://i.ytimg.com/vi/x/hqdefault.jpg')).toBe(false)
    expect(isCoverUrl('https://ytimg.com.evil.test/x.jpg')).toBe(false)
    expect(isCoverUrl('https://localhost:4600/api/health')).toBe(false)
    expect(isCoverUrl('not a link')).toBe(false)
  })
})

describe('PreviewCoverTones', () => {
  it('fetches the picture, reads it once, and remembers the answer', async () => {
    const { service, fetched, read } = tones()
    expect(await service.tone(COVER)).toEqual(TONE)
    expect(await service.tone(COVER)).toEqual(TONE)
    expect(fetched).toEqual([COVER])
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('shares one read between asks in the same moment', async () => {
    const { service, read } = tones()
    const [a, b] = await Promise.all([service.tone(COVER), service.tone(COVER)])
    expect(a).toEqual(TONE)
    expect(b).toEqual(TONE)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('follows a redirect only to where covers are kept, checking before fetching', async () => {
    const loopback = tones({
      redirects: { [COVER]: 'http://127.0.0.1:4600/api/health' },
    })
    expect(await loopback.service.tone(COVER)).toBeNull()
    expect(loopback.fetched).toEqual([COVER])
    expect(loopback.read).not.toHaveBeenCalled()

    const elsewhere = tones({
      redirects: { [COVER]: 'https://evil.example.test/cover.jpg' },
    })
    expect(await elsewhere.service.tone(COVER)).toBeNull()
    expect(elsewhere.fetched).toEqual([COVER])
    expect(elsewhere.read).not.toHaveBeenCalled()

    const target = 'https://i.ytimg.com/vi/x/hqdefault.jpg'
    const moved = tones({
      redirects: { [COVER]: target },
    })
    expect(await moved.service.tone(COVER)).toEqual(TONE)
    expect(moved.fetched).toEqual([COVER, target])
  })

  it('will not hold a picture too large to be a cover', async () => {
    const { service, read } = tones({ body: new Uint8Array((4 << 20) + 1) })
    expect(await service.tone(COVER)).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it('answers null for a picture it could not fetch, and asks again next time', async () => {
    const { service, fetched } = tones({ status: 404 })
    expect(await service.tone(COVER)).toBeNull()
    expect(await service.tone(COVER)).toBeNull()
    expect(fetched).toHaveLength(2)
  })
})
