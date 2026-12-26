import { describe, expect, it } from 'vitest'
import {
  bilibiliAudioUrl,
  bilibiliLink,
  bilibiliVideoUrl,
  extractUrls,
  isBilibiliUrl,
  isNeteaseUrl,
  isYouTubeUrl,
  linkIdentity,
  neteaseLink,
  neteaseSongUrl,
  sameLink,
  spotifyLink,
  youtubeChannel,
  youtubeMusicAlbum,
  youtubeMusicSearch,
  youtubePlaylistId,
  youtubeVideoId,
} from './links.js'

describe('extractUrls', () => {
  it('finds one link per line', () => {
    expect(extractUrls('https://a.example/one\n  https://b.example/two  \n')).toEqual([
      'https://a.example/one',
      'https://b.example/two',
    ])
  })

  it('pulls links out of shared free text and strips trailing punctuation', () => {
    const text =
      'Check this out: https://youtu.be/dQw4w9WgXcQ. Also https://music.youtube.com/watch?v=abc&list=x)'
    expect(extractUrls(text)).toEqual([
      'https://youtu.be/dQw4w9WgXcQ',
      'https://music.youtube.com/watch?v=abc&list=x',
    ])
  })

  it('ignores non-http schemes and junk', () => {
    expect(extractUrls('ftp://x.example/y not a link www.example.com')).toEqual([])
  })

  it('de-duplicates and caps', () => {
    expect(extractUrls('https://x.example/a https://x.example/a')).toEqual(['https://x.example/a'])
    const many = Array.from({ length: 30 }, (_, i) => `https://x.example/${i}`).join(' ')
    expect(extractUrls(many)).toHaveLength(20)
    expect(extractUrls(many, 3)).toHaveLength(3)
  })
})

describe('isYouTubeUrl', () => {
  it('recognises the YouTube hosts', () => {
    expect(isYouTubeUrl('https://music.youtube.com/playlist?list=LM')).toBe(true)
    expect(isYouTubeUrl('https://www.youtube.com/watch?v=x')).toBe(true)
    expect(isYouTubeUrl('https://youtu.be/x')).toBe(true)
    expect(isYouTubeUrl('https://soundcloud.com/x')).toBe(false)
    expect(isYouTubeUrl('nope')).toBe(false)
  })
})

describe('youtubeVideoId', () => {
  it('reads the id from every form of a video link', () => {
    expect(youtubeVideoId('https://www.youtube.com/watch?v=fCh0qfxElm8')).toBe('fCh0qfxElm8')
    expect(youtubeVideoId('https://music.youtube.com/watch?v=fCh0qfxElm8&list=RD')).toBe(
      'fCh0qfxElm8',
    )
    expect(youtubeVideoId('https://youtu.be/fCh0qfxElm8?si=abc')).toBe('fCh0qfxElm8')
    expect(youtubeVideoId('https://www.youtube.com/shorts/fCh0qfxElm8')).toBe('fCh0qfxElm8')
  })

  it('has nothing for links that are not one video', () => {
    expect(youtubeVideoId('https://music.youtube.com/playlist?list=LM')).toBeNull()
    expect(youtubeVideoId('https://soundcloud.com/x?v=fCh0qfxElm8')).toBeNull()
    expect(youtubeVideoId('https://www.youtube.com/watch?v=short')).toBeNull()
    expect(youtubeVideoId(null)).toBeNull()
  })
})

describe('youtubeMusicSearch', () => {
  it('reads the words searched for on YouTube Music, and nothing from any other link', () => {
    expect(youtubeMusicSearch('https://music.youtube.com/search?q=yoasobi')).toBe('yoasobi')
    expect(
      youtubeMusicSearch(
        'https://music.youtube.com/search?q=%E5%A4%9C%E3%81%AB+%E9%A7%86%E3%81%91%E3%82%8B',
      ),
    ).toBe('夜に 駆ける')
    expect(youtubeMusicSearch('https://music.youtube.com/search?q=')).toBeNull()
    expect(youtubeMusicSearch('https://www.youtube.com/results?search_query=yoasobi')).toBeNull()
    expect(youtubeMusicSearch('https://music.youtube.com/watch?v=by4SYYWlhEs')).toBeNull()
    expect(youtubeMusicSearch('not a link')).toBeNull()
  })
})

describe('youtubeMusicAlbum', () => {
  it("reads an album's id from its YouTube Music page, and nothing else", () => {
    expect(youtubeMusicAlbum('https://music.youtube.com/browse/MPREb_hqiB0KumHYT')).toBe(
      'MPREb_hqiB0KumHYT',
    )
    expect(
      youtubeMusicAlbum('https://music.youtube.com/browse/UCISF03gz20_8vWnkSVYlOEw'),
    ).toBeNull()
    expect(youtubeMusicAlbum('https://music.youtube.com/browse/VLPLcKNQQ5neMz2J5RP49n')).toBeNull()
    expect(youtubeMusicAlbum('https://www.youtube.com/browse/MPREb_hqiB0KumHYT')).toBeNull()
  })
})

describe('youtubePlaylistId', () => {
  it('reads a made playlist or an album’s from any of its spellings', () => {
    expect(youtubePlaylistId('https://music.youtube.com/playlist?list=PLcKNQQ5neMz2J5RP49n')).toBe(
      'PLcKNQQ5neMz2J5RP49n',
    )
    expect(youtubePlaylistId('https://www.youtube.com/playlist?list=OLAK5uy_m9tuwAgM8iEzi')).toBe(
      'OLAK5uy_m9tuwAgM8iEzi',
    )
    expect(youtubePlaylistId('https://music.youtube.com/browse/VLPLcKNQQ5neMz2J5RP49n')).toBe(
      'PLcKNQQ5neMz2J5RP49n',
    )
    expect(
      youtubePlaylistId('https://www.youtube.com/watch?v=m9SMT5ipbxk&list=PLcKNQQ5neMz2J5RP49n'),
    ).toBe('PLcKNQQ5neMz2J5RP49n')
  })

  it('leaves Liked Music, mixes and radios, and everything else, to yt-dlp', () => {
    expect(youtubePlaylistId('https://music.youtube.com/playlist?list=LM')).toBeNull()
    expect(
      youtubePlaylistId('https://music.youtube.com/playlist?list=RDCLAK5uy_mHAEb33pq'),
    ).toBeNull()
    expect(youtubePlaylistId('https://music.youtube.com/watch?v=m9SMT5ipbxk')).toBeNull()
    expect(youtubePlaylistId('https://example.com/playlist?list=PL123')).toBeNull()
  })
})

describe('youtubeChannel', () => {
  it('reads a handle or a channel id from the front page, on either host', () => {
    expect(youtubeChannel('https://music.youtube.com/@YOASOBI_Official')).toEqual({
      handle: '@YOASOBI_Official',
    })
    expect(youtubeChannel('https://www.youtube.com/@YOASOBI_Official/featured')).toEqual({
      handle: '@YOASOBI_Official',
    })
    expect(youtubeChannel('https://m.youtube.com/@YOASOBI_Official?si=x')).toEqual({
      handle: '@YOASOBI_Official',
    })
    expect(youtubeChannel('https://music.youtube.com/channel/UCvpredjG93ifbCP1Y77JyFA')).toEqual({
      channelId: 'UCvpredjG93ifbCP1Y77JyFA',
    })
  })

  it('decodes a handle written in another script', () => {
    expect(youtubeChannel('https://www.youtube.com/@%E3%83%A8%E3%82%A2%E3%82%BD%E3%83%93')).toEqual(
      {
        handle: '@ヨアソビ',
      },
    )
  })

  it('leaves tabs, videos, playlists and other sites alone', () => {
    expect(youtubeChannel('https://www.youtube.com/@YOASOBI_Official/videos')).toBeNull()
    expect(youtubeChannel('https://music.youtube.com/watch?v=x8VYWazR5mE')).toBeNull()
    expect(youtubeChannel('https://music.youtube.com/playlist?list=OLAK5uy_x')).toBeNull()
    expect(youtubeChannel('https://www.youtube.com/channel/not-a-channel-id')).toBeNull()
    expect(youtubeChannel('https://youtu.be/@x')).toBeNull()
    expect(youtubeChannel('https://soundcloud.com/@someone')).toBeNull()
  })
})

describe('neteaseLink', () => {
  it('reads every spelling of a song, album, playlist or artist page', () => {
    expect(neteaseLink('https://music.163.com/#/playlist?id=3778678')).toEqual({
      kind: 'playlist',
      id: '3778678',
    })
    expect(
      neteaseLink('https://y.music.163.com/m/playlist?id=7713825406&userid=12&creatorId=12'),
    ).toEqual({ kind: 'playlist', id: '7713825406' })
    expect(neteaseLink('https://music.163.com/song?id=186016&userid=1')).toEqual({
      kind: 'song',
      id: '186016',
    })
    expect(neteaseLink('https://music.163.com/song/186016/')).toEqual({
      kind: 'song',
      id: '186016',
    })
    expect(neteaseLink('https://music.163.com/#/album?id=18905')).toEqual({
      kind: 'album',
      id: '18905',
    })
    expect(neteaseLink('https://music.163.com/#/artist?id=8325')).toEqual({
      kind: 'artist',
      id: '8325',
    })
    expect(neteaseLink('https://y.music.163.com/m/artist?id=8325&userid=12')).toEqual({
      kind: 'artist',
      id: '8325',
    })
  })

  it('reads nothing else', () => {
    expect(neteaseLink('https://music.163.com/#/artist/album?id=6452')).toBeNull()
    expect(neteaseLink('https://music.163.com/#/user/home?id=6452')).toBeNull()
    expect(neteaseLink('https://music.163.com/#/song?id=abc')).toBeNull()
    expect(neteaseLink('https://163cn.tv/zZ3PjY')).toBeNull()
    expect(neteaseLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull()
    expect(neteaseLink('not a link')).toBeNull()
    expect(neteaseLink('https://music.163.com/#//evil.example/song?id=1')).toBeNull()
    expect(neteaseLink('https://music.163.com/#//')).toBeNull()
  })

  it('knows a short link for 网易云’s without reading it', () => {
    expect(isNeteaseUrl('https://163cn.tv/zZ3PjY')).toBe(true)
    expect(isNeteaseUrl('https://music.163.com/#/song?id=1')).toBe(true)
    expect(isNeteaseUrl('https://www.163.com/news')).toBe(false)
  })

  it('spells a song one way', () => {
    expect(neteaseSongUrl('186016')).toBe('https://music.163.com/song?id=186016')
    expect(neteaseLink(neteaseSongUrl('186016'))).toEqual({ kind: 'song', id: '186016' })
  })
})

describe('bilibiliLink', () => {
  it('reads videos, parts, audio tracks, audio albums and lists across bilibili hosts', () => {
    expect(bilibiliLink('https://www.bilibili.com/video/BV13x41117TL/?spm_id_from=333')).toEqual({
      kind: 'video',
      id: 'BV13x41117TL',
    })
    expect(bilibiliLink('https://m.bilibili.com/video/bv13x41117TL?p=3')).toEqual({
      kind: 'video',
      id: 'BV13x41117TL',
      page: 3,
    })
    expect(bilibiliLink('https://www.bilibili.com/video/AV1074402')).toEqual({
      kind: 'video',
      id: 'av1074402',
    })
    expect(bilibiliLink('https://b23.tv/BV13x41117TL?p=2')).toEqual({
      kind: 'video',
      id: 'BV13x41117TL',
      page: 2,
    })
    expect(bilibiliLink('https://www.bilibili.com/audio/au1003142')).toEqual({
      kind: 'audio',
      id: '1003142',
    })
    expect(bilibiliLink('https://www.bilibili.com/audio/am10624')).toEqual({
      kind: 'audio-album',
      id: '10624',
    })
    expect(bilibiliLink('https://space.bilibili.com/84912/favlist?fid=1103407912')).toEqual({
      kind: 'favlist',
      id: '1103407912',
    })
    expect(bilibiliLink('https://www.bilibili.com/medialist/detail/ml1103407912')).toEqual({
      kind: 'favlist',
      id: '1103407912',
    })
    expect(bilibiliLink('https://space.bilibili.com/12345/lists/67890?type=season')).toEqual({
      kind: 'collection',
      mid: '12345',
      id: '67890',
    })
    expect(bilibiliLink('https://space.bilibili.com/12345/lists/67890?type=series')).toEqual({
      kind: 'series',
      mid: '12345',
      id: '67890',
    })
    expect(bilibiliLink('https://www.bilibili.com/list/watchlater')).toEqual({
      kind: 'playlist',
      id: 'watchlater',
    })
  })

  it('recognises bilibili hosts including short links, and rejects live and spoofed hosts', () => {
    expect(isBilibiliUrl('https://b23.tv/abc123')).toBe(true)
    expect(isBilibiliUrl('https://m.bilibili.com/video/BV13x41117TL')).toBe(true)
    expect(isBilibiliUrl('https://space.bilibili.com/12345/video')).toBe(true)
    expect(isBilibiliUrl('https://live.bilibili.com/12345')).toBe(false)
    expect(isBilibiliUrl('https://bilibili.com.evil.example/video/BV13x41117TL')).toBe(false)
    expect(bilibiliLink('https://b23.tv/abc123')).toBeNull()
  })

  it('formats canonical video and audio links', () => {
    expect(bilibiliVideoUrl('BV13x41117TL')).toBe('https://www.bilibili.com/video/BV13x41117TL')
    expect(bilibiliVideoUrl('BV13x41117TL', 2)).toBe(
      'https://www.bilibili.com/video/BV13x41117TL?p=2',
    )
    expect(bilibiliAudioUrl('1003142')).toBe('https://www.bilibili.com/audio/au1003142')
  })
})

describe('spotifyLink', () => {
  it('finds a playlist, album or track in the common link shapes', () => {
    expect(spotifyLink('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc')).toEqual({
      kind: 'playlist',
      id: '37i9dQZF1DXcBWIGoYBM5M',
    })
    expect(spotifyLink('  https://open.spotify.com/intl-de/album/4m2880jivSbbyEGAKfITCa ')).toEqual(
      { kind: 'album', id: '4m2880jivSbbyEGAKfITCa' },
    )
    expect(spotifyLink('https://open.spotify.com/embed/track/2Foc5Q5nqNiosCNqttzHof')).toEqual({
      kind: 'track',
      id: '2Foc5Q5nqNiosCNqttzHof',
    })
  })

  it('reads nothing else', () => {
    expect(spotifyLink('https://open.spotify.com/artist/4tZwfgrHOc3mvqYlEYSvVi')).toBeNull()
    expect(
      spotifyLink('https://evil.example/?u=https://open.spotify.com/track/2Foc5Q5nqNiosCNqttzHof'),
    ).toBeNull()
    expect(
      spotifyLink('https://open.spotify.com.evil.example/track/2Foc5Q5nqNiosCNqttzHof'),
    ).toBeNull()
    expect(spotifyLink('Daft Punk - Get Lucky')).toBeNull()
  })
})

describe('linkIdentity', () => {
  it('sees one video behind every way YouTube spells it', () => {
    const forms = [
      'https://www.youtube.com/watch?v=by4SYYWlhEs',
      'https://music.youtube.com/watch?v=by4SYYWlhEs',
      'https://youtu.be/by4SYYWlhEs?si=Xy12',
      'https://www.youtube.com/watch?v=by4SYYWlhEs&list=RDAMVM&index=1',
      'https://www.youtube.com/shorts/by4SYYWlhEs',
      'https://www.youtube.com/embed/by4SYYWlhEs',
    ]
    expect(new Set(forms.map(linkIdentity))).toEqual(new Set(['yt:by4SYYWlhEs']))
  })

  it('sees one 网易云 song behind every way 网易云 spells it', () => {
    const forms = [
      'https://music.163.com/song?id=186016',
      'https://music.163.com/#/song?id=186016',
      'https://y.music.163.com/m/song?id=186016&userid=7',
    ]
    expect(new Set(forms.map(linkIdentity))).toEqual(new Set(['ne:186016']))
  })

  it('sees one bilibili video behind its spellings and keeps multi-part pages distinct', () => {
    const forms = [
      'https://www.bilibili.com/video/BV13x41117TL',
      'https://m.bilibili.com/video/BV13x41117TL/?spm_id_from=333',
      'https://b23.tv/BV13x41117TL',
      'https://www.bilibili.com/video/BV13x41117TL?p=1',
    ]
    expect(new Set(forms.map(linkIdentity))).toEqual(new Set(['bili:BV13x41117TL']))
    expect(linkIdentity('https://www.bilibili.com/video/BV13x41117TL?p=2')).toBe(
      'bili:BV13x41117TL:p2',
    )
    expect(linkIdentity('https://www.bilibili.com/audio/au1003142')).toBe('bili:au1003142')
  })

  it('strips the noise a share button adds to anything else, wherever it sits', () => {
    expect(linkIdentity('https://example.com/a.mp3?si=abc')).toBe('https://example.com/a.mp3')
    expect(linkIdentity('https://example.com/a.mp3?si=abc&x=1')).toBe(
      linkIdentity('https://example.com/a.mp3?x=1&utm_source=share'),
    )
  })

  it('has nothing to say about nothing', () => {
    expect(linkIdentity(null)).toBeNull()
    expect(linkIdentity('  ')).toBeNull()
  })
})

describe('sameLink', () => {
  it('matches one video whatever form each link takes', () => {
    expect(
      sameLink(
        'https://youtu.be/ZRtdQ81jPUQ',
        'https://music.youtube.com/watch?v=ZRtdQ81jPUQ&list=RDAMVM',
      ),
    ).toBe(true)
    expect(
      sameLink('https://youtu.be/ZRtdQ81jPUQ', 'https://www.youtube.com/watch?v=jNQXAC9IVRw'),
    ).toBe(false)
  })

  it('matches a 网易云 song and a shared link as the queue knows them', () => {
    expect(
      sameLink(
        'https://y.music.163.com/m/song?id=186016&userid=7',
        'https://music.163.com/#/song?id=186016',
      ),
    ).toBe(true)
    expect(sameLink('https://example.com/a?si=1', 'https://example.com/a')).toBe(true)
  })

  it('compares any other link as it is, and nothing as nothing', () => {
    expect(sameLink('https://example.com/a', 'https://example.com/a')).toBe(true)
    expect(sameLink('https://example.com/a', 'https://example.com/b')).toBe(false)
    expect(sameLink('', '')).toBe(false)
  })
})
