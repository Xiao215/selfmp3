import { describe, expect, it } from 'vitest'
import { createLogger } from '../logger.js'
import { BilibiliService } from './bilibili.js'

/** Fake fetch answering from a map of URL substrings or exact URLs. */
function fakeFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) =>
    Promise.resolve(
      handler(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        init,
      ),
    )) as typeof fetch
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('BilibiliService.resolveUrl', () => {
  it('rewrites b23.tv/BV… directly without fetching', async () => {
    let fetched = 0
    const service = new BilibiliService(
      createLogger('silent'),
      fakeFetch(() => {
        fetched++
        return jsonResponse({})
      }),
    )
    expect(await service.resolveUrl('https://b23.tv/BV13x41117TL?p=2')).toBe(
      'https://www.bilibili.com/video/BV13x41117TL?p=2',
    )
    expect(fetched).toBe(0)
  })

  it('follows a b23.tv short link manually and normalises m.bilibili.com', async () => {
    const service = new BilibiliService(
      createLogger('silent'),
      fakeFetch((url, init) => {
        expect(init?.redirect).toBe('manual')
        if (url === 'https://b23.tv/abc123') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://m.bilibili.com/video/BV13x41117TL?spm_id_from=333' },
          })
        }
        return new Response(null, { status: 404 })
      }),
    )
    expect(await service.resolveUrl('https://b23.tv/abc123')).toBe(
      'https://www.bilibili.com/video/BV13x41117TL?spm_id_from=333',
    )
  })

  it('refuses a b23.tv link that redirects off bilibili', async () => {
    const service = new BilibiliService(
      createLogger('silent'),
      fakeFetch(
        () =>
          new Response(null, {
            status: 302,
            headers: { location: 'http://127.0.0.1:4600/api/health' },
          }),
      ),
    )
    await expect(service.resolveUrl('https://b23.tv/evil')).rejects.toThrow(
      /does not point to a video or playlist/,
    )
  })
})

describe('BilibiliService.probe', () => {
  it('reads a single video from the view API and upgrades its cover to https', async () => {
    const service = new BilibiliService(
      createLogger('silent'),
      fakeFetch(url => {
        expect(url).toBe('https://api.bilibili.com/x/web-interface/view?bvid=BV13x41117TL')
        return jsonResponse({
          code: 0,
          data: {
            bvid: 'BV13x41117TL',
            title: 'YOASOBI「アイドル」Official Music Video',
            pic: 'http://i2.hdslb.com/bfs/archive/abc.jpg',
            duration: 214,
            owner: { name: 'YOASOBI' },
            pages: [{ page: 1, part: 'P1', duration: 214 }],
          },
        })
      }),
    )

    const result = await service.probe('https://m.bilibili.com/video/BV13x41117TL?spm=1')
    expect(result.probed).toEqual({
      kind: 'single',
      playlistTitle: null,
      tracks: [
        {
          url: 'https://www.bilibili.com/video/BV13x41117TL',
          title: 'アイドル',
          artist: 'YOASOBI',
          album: '',
          duration: 214,
          thumbnail: 'https://i2.hdslb.com/bfs/archive/abc.jpg',
        },
      ],
    })
  })

  it('expands a multi-part video (分P) into a playlist with each part’s title and duration', async () => {
    const service = new BilibiliService(
      createLogger('silent'),
      fakeFetch(() =>
        jsonResponse({
          code: 0,
          data: {
            bvid: 'BV1bK411W797',
            title: 'THE BOOK',
            pic: 'http://i0.hdslb.com/bfs/archive/cover.png',
            duration: 450,
            owner: { name: 'YOASOBI' },
            pages: [
              { page: 1, part: '夜に駆ける', duration: 260 },
              { page: 2, part: '群青', duration: 248 },
            ],
          },
        }),
      ),
    )

    const result = await service.probe('https://www.bilibili.com/video/BV1bK411W797')
    expect(result.probed).toEqual({
      kind: 'playlist',
      playlistTitle: 'THE BOOK',
      tracks: [
        {
          url: 'https://www.bilibili.com/video/BV1bK411W797?p=1',
          title: '夜に駆ける',
          artist: 'YOASOBI',
          album: 'THE BOOK',
          duration: 260,
          thumbnail: 'https://i0.hdslb.com/bfs/archive/cover.png',
        },
        {
          url: 'https://www.bilibili.com/video/BV1bK411W797?p=2',
          title: '群青',
          artist: 'YOASOBI',
          album: 'THE BOOK',
          duration: 248,
          thumbnail: 'https://i0.hdslb.com/bfs/archive/cover.png',
        },
      ],
    })
  })

  it('picks the requested part when ?p=N is specified on a multi-part video', async () => {
    const service = new BilibiliService(
      createLogger('silent'),
      fakeFetch(() =>
        jsonResponse({
          code: 0,
          data: {
            bvid: 'BV1bK411W797',
            title: 'THE BOOK',
            pic: 'http://i0.hdslb.com/bfs/archive/cover.png',
            duration: 450,
            owner: { name: 'YOASOBI' },
            pages: [
              { page: 1, part: '夜に駆ける', duration: 260 },
              { page: 2, part: '群青', duration: 248 },
            ],
          },
        }),
      ),
    )

    const result = await service.probe('https://www.bilibili.com/video/BV1bK411W797?p=2')
    expect(result.probed).toMatchObject({
      kind: 'single',
      tracks: [
        { url: 'https://www.bilibili.com/video/BV1bK411W797?p=2', title: '群青', duration: 248 },
      ],
    })
  })

  it('reports removed videos clearly', async () => {
    const service = new BilibiliService(
      createLogger('silent'),
      fakeFetch(() => jsonResponse({ code: -404, message: '啥都木有' })),
    )
    await expect(service.probe('https://www.bilibili.com/video/BV13x41117TL')).rejects.toThrow(
      /unavailable or has been removed/,
    )
  })

  it('reads a favorites list, skipping deleted videos, and refuses private ones', async () => {
    const service = new BilibiliService(
      createLogger('silent'),
      fakeFetch(url => {
        if (url.includes('media_id=12345')) {
          return jsonResponse({
            code: 0,
            data: {
              info: { title: 'My Music', media_count: 2 },
              has_more: false,
              medias: [
                {
                  bvid: 'BV13x41117TL',
                  title: 'Closer',
                  cover: 'http://i1.hdslb.com/a.jpg',
                  duration: 240,
                  attr: 0,
                  upper: { name: 'Artist' },
                },
                {
                  bvid: 'BV1000000000',
                  title: '已失效视频',
                  cover: '',
                  duration: 0,
                  attr: 9,
                  upper: { name: '' },
                },
              ],
            },
          })
        }
        return jsonResponse({ code: -403 })
      }),
    )

    const result = await service.probe('https://space.bilibili.com/1/favlist?fid=12345')
    expect(result.probed).toMatchObject({
      kind: 'playlist',
      playlistTitle: 'My Music',
      tracks: [
        {
          url: 'https://www.bilibili.com/video/BV13x41117TL',
          title: 'Closer',
          artist: 'Artist',
          duration: 240,
          thumbnail: 'https://i1.hdslb.com/a.jpg',
        },
      ],
    })

    await expect(service.probe('https://space.bilibili.com/1/favlist?fid=99999')).rejects.toThrow(
      /favorites list is private/,
    )
  })

  it('reads bilibili audio tracks and audio albums', async () => {
    const service = new BilibiliService(
      createLogger('silent'),
      fakeFetch(url => {
        if (url.includes('song/info?sid=1003142')) {
          return jsonResponse({
            code: 0,
            data: {
              id: 1003142,
              title: 'YELLOW',
              author: '神山羊',
              duration: 183,
              cover: 'http://i0.hdslb.com/au.jpg',
            },
          })
        }
        if (url.includes('menu/info?sid=10624')) {
          return jsonResponse({ code: 0, data: { title: '新曲推荐' } })
        }
        if (url.includes('song/of-menu?sid=10624')) {
          return jsonResponse({
            code: 0,
            data: {
              data: [
                {
                  id: 1003142,
                  title: 'YELLOW',
                  author: '神山羊',
                  duration: 183,
                  cover: 'http://i0.hdslb.com/au.jpg',
                },
              ],
            },
          })
        }
        return jsonResponse({ code: -1 })
      }),
    )

    const single = await service.probe('https://www.bilibili.com/audio/au1003142')
    expect(single.probed).toMatchObject({
      kind: 'single',
      tracks: [
        {
          url: 'https://www.bilibili.com/audio/au1003142',
          title: 'YELLOW',
          artist: '神山羊',
          duration: 183,
          thumbnail: 'https://i0.hdslb.com/au.jpg',
        },
      ],
    })

    const album = await service.probe('https://www.bilibili.com/audio/am10624')
    expect(album.probed).toMatchObject({
      kind: 'playlist',
      playlistTitle: '新曲推荐',
      tracks: [
        {
          url: 'https://www.bilibili.com/audio/au1003142',
          title: 'YELLOW',
          album: '新曲推荐',
        },
      ],
    })
  })

  it('returns probed: null for collections so yt-dlp can probe them', async () => {
    const service = new BilibiliService(
      createLogger('silent'),
      fakeFetch(() => jsonResponse({ code: 0 })),
    )
    const url = 'https://space.bilibili.com/12345/lists/67890?type=season'
    expect(await service.probe(url)).toEqual({ resolvedUrl: url, probed: null })
  })
})
