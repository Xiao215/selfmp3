import { describe, expect, it } from 'vitest'
import type { ImportPreviewItem } from '@selfmp3/shared'
import { ApiError, TIMED_OUT, reviewFrom } from '@selfmp3/client'
import {
  chooseAll,
  importErrorText,
  chosenState,
  comingIn,
  countLabel,
  importLabel,
  importRequest,
  mosaicCovers,
  renameSong,
  reviewKicker,
  reviewName,
  rowState,
  foundAs,
  sourceWords,
  stillFinding,
  toggleChosen,
  youtubeFoundWords,
  youtubeOptionWords,
} from './review.model'

const item = (n: number, extra: Partial<ImportPreviewItem> = {}): ImportPreviewItem => ({
  url: `https://www.youtube.com/watch?v=${n}`,
  title: `Song ${n}`,
  artist: 'YOASOBI',
  album: '',
  duration: 200,
  thumbnail: `https://i.test/${n}.jpg`,
  alreadyHave: false,
  waitingToUpload: false,
  inQueue: false,
  source: 'youtube',
  netease: null,
  youtube: null,
  ...extra,
})

/** `P30`'s seven: the first is yours already, and everything else is coming in. */
const theBook = () =>
  reviewFrom({
    unread: [],
    from: 'youtube',
    kind: 'playlist',
    playlistTitle: 'THE BOOK',
    items: [item(1, { alreadyHave: true }), item(2), item(3), item(4), item(5), item(6), item(7)],
  })

describe('reviewing a link', () => {
  it('has every song coming in except those that are yours already', () => {
    const review = theBook()
    expect(rowState(review, 0)).toBe('yours')
    expect(rowState(review, 1)).toBe('in')
    expect(comingIn(review)).toBe(6)
    expect(countLabel(review, true)).toBe('6 of 7 coming in')
    expect(countLabel(review, false)).toBe('6 of 7 in')
  })

  it('unticks a song, keeps it listed, and ticks it back', () => {
    const out = toggleChosen(theBook(), 4)
    expect(out.items).toHaveLength(7)
    expect(rowState(out, 4)).toBe('out')
    expect(countLabel(out, true)).toBe('5 of 7 coming in')
    expect(importLabel(comingIn(out))).toBe('Import 5 songs')
    expect(rowState(toggleChosen(out, 4), 4)).toBe('in')
  })

  it('ticks and unticks every song from the head, never the one that is yours', () => {
    const review = theBook()
    expect(chosenState(review)).toBe('all')
    expect(chosenState(toggleChosen(review, 4))).toBe('some')
    const none = chooseAll(review, false)
    expect(chosenState(none)).toBe('none')
    expect(comingIn(none)).toBe(0)
    const all = chooseAll(none, true)
    expect(chosenState(all)).toBe('all')
    expect(comingIn(all)).toBe(6)
    expect(rowState(all, 0)).toBe('yours')
  })

  it('never brings in a song that is yours already', () => {
    const review = theBook()
    expect(toggleChosen(review, 0)).toBe(review)
    // Nor one the server said was yours after the review was chosen by hand.
    const forced = { ...review, chosen: new Set([0, 1]) }
    expect(comingIn(forced)).toBe(1)
    expect(importRequest(forced, new Set()).items.map(song => song.url)).toEqual([
      'https://www.youtube.com/watch?v=2',
    ])
  })

  it('renames a title, an artist or an album, and nothing else', () => {
    const review = renameSong(theBook(), 2, { title: '群青' })
    expect(review.items[2]).toMatchObject({ title: '群青', artist: 'YOASOBI' })
    const both = renameSong(review, 2, { artist: 'YOASOBI feat. 合唱' })
    expect(both.items[2]).toMatchObject({ title: '群青', artist: 'YOASOBI feat. 合唱' })
    const named = renameSong(both, 2, { album: 'THE BOOK' })
    expect(named.items[2]!.album).toBe('THE BOOK')
    // A patch carrying more than a rename is only a rename.
    const sneaky = renameSong(named, 2, { title: 'x', url: 'y' } as never)
    expect(sneaky.items[2]!.url).toBe('https://www.youtube.com/watch?v=3')
  })

  it('says one song, and several', () => {
    expect(importLabel(1)).toBe('Import 1 song')
    expect(importLabel(0)).toBe('Import 0 songs')
  })

  it('is named after the playlist, the song, or how many links there were', () => {
    expect(reviewName(theBook())).toBe('THE BOOK')
    expect(reviewKicker(theBook())).toBe('From this link · playlist')
    const bili = reviewFrom({
      unread: [],
      from: 'bilibili',
      kind: 'single',
      playlistTitle: null,
      items: [item(1, { url: 'https://www.bilibili.com/video/BV13x41117TL', source: 'bilibili' })],
    })
    expect(reviewKicker(bili)).toBe('From bilibili · song')
    expect(sourceWords(bili, bili.items[0]!)).toBeNull()
    const one = reviewFrom({
      unread: [],
      from: 'youtube',
      kind: 'single',
      playlistTitle: null,
      items: [item(9)],
    })
    expect(reviewName(one)).toBe('Song 9')
    expect(reviewKicker(one)).toBe('From this link · song')
    const pasted = reviewFrom({
      unread: [],
      from: 'youtube',
      kind: 'single',
      playlistTitle: null,
      items: [item(1), item(2)],
    })
    expect(reviewName(pasted)).toBe('2 songs')
    expect(reviewKicker(pasted)).toBe('From these links')
  })

  it('draws four different covers at most for the mosaic', () => {
    const review = reviewFrom({
      unread: [],
      from: 'youtube',
      kind: 'playlist',
      playlistTitle: 'x',
      items: [item(1), item(1), item(2, { thumbnail: null }), item(3), item(4), item(5)],
    })
    expect(mosaicCovers(review)).toEqual([
      'https://i.test/1.jpg',
      'https://i.test/3.jpg',
      'https://i.test/4.jpg',
      'https://i.test/5.jpg',
    ])
  })

  it('asks for tags and never for a playlist', () => {
    const request = importRequest(toggleChosen(theBook(), 6), new Set([3]))
    expect(request.items).toHaveLength(5)
    expect(request.tagIds).toEqual([3])
    expect(request.playlistId).toBeNull()
    expect(request.createPlaylistName).toBeNull()
  })
})

describe('a list from 网易云', () => {
  const free = item(1, {
    url: 'https://music.163.com/song?id=1',
    source: 'netease',
    netease: { url: 'https://music.163.com/song?id=1', free: true },
  })
  const vip = (match: 'looking' | 'sure' | 'unsure' | 'none') =>
    item(2, {
      url: match === 'sure' || match === 'unsure' ? 'https://www.youtube.com/watch?v=2' : '',
      netease: { url: 'https://music.163.com/song?id=2', free: false },
      youtube: {
        url: match === 'sure' || match === 'unsure' ? 'https://www.youtube.com/watch?v=2' : null,
        match,
      },
    })
  const chart = (...items: ImportPreviewItem[]) =>
    reviewFrom({ unread: [], from: 'netease', kind: 'playlist', playlistTitle: '热歌榜', items })

  it('says where each song comes from, and which match is worth a listen', () => {
    const review = chart(free, vip('sure'))
    expect(sourceWords(review, free)).toEqual({ words: '网易云', tone: 'quiet' })
    expect(sourceWords(review, vip('sure'))).toEqual({ words: 'YouTube', tone: 'warn' })
    expect(sourceWords(review, vip('unsure'))).toEqual({
      words: 'YouTube · not sure',
      tone: 'warn',
    })
    expect(sourceWords(review, vip('looking'))).toEqual({ words: 'Looking…', tone: 'quiet' })
    expect(sourceWords(review, vip('none'))).toEqual({ words: 'Not found', tone: 'quiet' })
    expect(reviewKicker(review)).toBe('From 网易云 · playlist')
  })

  it('says where each of a search’s songs comes from, in amber where 网易云 only previews it', () => {
    const search = reviewFrom({
      unread: [],
      from: 'search',
      kind: 'playlist',
      playlistTitle: '孤勇者',
      items: [],
    })
    expect(sourceWords(search, item(2))).toEqual({ words: 'YouTube', tone: 'quiet' })
    expect(sourceWords(search, free)).toEqual({ words: '网易云', tone: 'quiet' })
    expect(sourceWords(search, vip('sure'))).toEqual({ words: 'YouTube', tone: 'warn' })
  })

  it('says nothing of the source where every song comes from where it was linked', () => {
    expect(sourceWords(theBook(), item(2))).toBeNull()
  })

  it('waits to import until the songs being looked for are found', () => {
    const review = chart(free, vip('looking'))
    expect(comingIn(review)).toBe(2)
    expect(stillFinding(review)).toBe(1)
    expect(importLabel(2, 1)).toBe('Finding 1 on YouTube…')
  })

  it('gives a song not found no box, and leaves it out of every count', () => {
    const review = chart(free, vip('none'))
    expect(rowState(review, 1)).toBe('missing')
    expect(toggleChosen(review, 1)).toBe(review)
    expect(chosenState(review)).toBe('all')
    expect(comingIn(chooseAll(review, true))).toBe(1)
    expect(importRequest(review, new Set()).items.map(each => each.url)).toEqual([
      'https://music.163.com/song?id=1',
    ])
  })
})

describe('importErrorText', () => {
  it('keeps what the server said, and says a timeout or an unreachable server plainly', () => {
    expect(
      importErrorText(new ApiError(422, 'This video isn’t on YouTube any more.', 'unprocessable')),
    ).toBe('This video isn’t on YouTube any more.')
    expect(importErrorText(new ApiError(0, TIMED_OUT, 'offline'))).toBe(
      'Your library took too long to answer. Try again in a moment.',
    )
    expect(importErrorText(new ApiError(0, 'signal is aborted without reason', 'offline'))).toBe(
      'Your library isn’t reachable right now.',
    )
    expect(importErrorText(new ApiError(500, 'POST /api/import/preview failed (500)'))).toBe(
      'Couldn’t do that. Try again.',
    )
    expect(importErrorText(new ApiError(404, 'POST /api/import/preview failed (404)'))).toBe(
      'Couldn’t do that. Try again.',
    )
  })
})

describe('what an open row says of YouTube’s match', () => {
  it('names the option by how the match went', () => {
    expect(youtubeOptionWords('looking')).toBe('Looking…')
    expect(youtubeOptionWords('unsure')).toBe('Not sure it’s the song')
    expect(youtubeOptionWords('sure')).toBe('Found')
    expect(youtubeOptionWords(null)).toBe('Find it there')
  })

  it('says what to do about a match that is missing or weak', () => {
    expect(youtubeFoundWords('none')).toBe('Not found on YouTube. Fix its name, then look again.')
    expect(youtubeFoundWords('sure')).toBe('Found on YouTube.')
  })

  const asked = (found: { title: string; artist: string; duration: number }) =>
    item(2, {
      title: '晴天',
      artist: '周杰伦',
      duration: 269,
      youtube: {
        url: 'https://www.youtube.com/watch?v=2',
        match: 'unsure',
        found: { ...found, thumbnail: null },
      },
    })

  it('says what YouTube calls the song when that is not what the row calls it', () => {
    const cover = asked({ title: '晴天', artist: '刘瑞琦', duration: 268 })
    expect(foundAs(cover)).toBe('晴天 · 刘瑞琦 · 4:28')
    expect(youtubeFoundWords('unsure', foundAs(cover))).toBe(
      'YouTube has 晴天 · 刘瑞琦 · 4:28. Not sure it’s the song: have a listen.',
    )
    expect(youtubeFoundWords('sure', '孤勇者 · Eason Chan · 4:16')).toBe(
      'Found on YouTube as 孤勇者 · Eason Chan · 4:16.',
    )
    // The right names at another length is another recording: a concert's, a shortened one.
    expect(foundAs(asked({ title: '晴天', artist: '周杰伦', duration: 300 }))).toBe(
      '晴天 · 周杰伦 · 5:00',
    )
  })

  it('says nothing more when YouTube’s song is named and timed as the row is', () => {
    expect(foundAs(asked({ title: '晴天', artist: '周杰伦', duration: 270 }))).toBeNull()
    // A guest YouTube credits, in the title and beside the artist, is not another song.
    const withGuest = asked({
      title: '晴天 (feat. 费玉清)',
      artist: '周杰伦, 费玉清',
      duration: 269,
    })
    expect(foundAs(withGuest)).toBeNull()
    expect(foundAs(asked({ title: ' 晴天', artist: '周杰伦', duration: 0 }))).toBeNull()
    expect(foundAs(item(2))).toBeNull()
  })

  it('says whose song was found for a row that names no artist', () => {
    const titleOnly = { ...asked({ title: '晴天', artist: '周杰倫', duration: 269 }), artist: '' }
    expect(foundAs(titleOnly)).toBe('晴天 · 周杰倫 · 4:29')
  })
})
