import { describe, expect, it } from 'vitest'
import { toProbedTrack } from './probedTrack.js'

describe('toProbedTrack', () => {
  it('prefers explicit music track/artist metadata and cleans duplicate credits and translations', () => {
    const track = toProbedTrack(
      {
        webpage_url: 'https://www.youtube.com/watch?v=abc12345678',
        track: 'オリオン - Orion (Audio)',
        artist: '薛之谦, 薛之谦',
        album: '  Single  ',
        duration: 245,
        thumbnail: 'https://i.ytimg.com/vi/abc12345678/maxresdefault.jpg',
      },
      'https://fallback.example/x',
    )
    expect(track).toEqual({
      url: 'https://www.youtube.com/watch?v=abc12345678',
      title: 'オリオン',
      artist: '薛之谦',
      album: 'Single',
      duration: 245,
      thumbnail: 'https://i.ytimg.com/vi/abc12345678/maxresdefault.jpg',
    })
  })

  it('tidies video title and extracts artist when track/artist fields are absent', () => {
    const track = toProbedTrack(
      {
        id: 'dQw4w9WgXcQ',
        title: 'YOASOBI「アイドル」Official Music Video',
        uploader: 'Ayase / YOASOBI - Topic',
        duration: 213,
      },
      'https://fallback.example/x',
    )
    expect(track.url).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ')
    expect(track.title).toBe('アイドル')
    expect(track.artist).toBe('YOASOBI')
  })

  it('keeps non-YouTube URLs and falls back when a non-YouTube flat entry has only an id', () => {
    expect(
      toProbedTrack(
        { ie_key: 'BiliBili', id: 'BV1xx', url: 'https://www.bilibili.com/video/BV1xx' },
        'https://fallback.example',
      ).url,
    ).toBe('https://www.bilibili.com/video/BV1xx')

    expect(toProbedTrack({ ie_key: 'BiliBili', id: 'BV1xx' }, 'https://fallback.example').url).toBe(
      'https://fallback.example',
    )
  })

  it('upgrades plain-HTTP bilibili cover URLs to HTTPS and picks the widest thumbnail', () => {
    const fromDirect = toProbedTrack(
      { thumbnail: 'http://i0.hdslb.com/bfs/archive/cover.jpg' },
      'https://example.com',
    )
    expect(fromDirect.thumbnail).toBe('https://i0.hdslb.com/bfs/archive/cover.jpg')

    const fromList = toProbedTrack(
      {
        thumbnails: [
          { url: 'http://i1.biliimg.com/small.jpg', width: 120 },
          { url: 'http://i1.biliimg.com/large.jpg', width: 1280 },
          { url: 'http://i1.biliimg.com/medium.jpg', width: 480 },
        ],
      },
      'https://example.com',
    )
    expect(fromList.thumbnail).toBe('https://i1.biliimg.com/large.jpg')

    // Non-bilibili HTTP URLs are left as-is; missing thumbnails return null.
    expect(
      toProbedTrack({ thumbnail: 'http://other.example/a.jpg' }, 'https://example.com').thumbnail,
    ).toBe('http://other.example/a.jpg')
    expect(toProbedTrack({}, 'https://example.com').thumbnail).toBeNull()
  })
})
