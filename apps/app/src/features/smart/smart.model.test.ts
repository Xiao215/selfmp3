import { describe, expect, it } from 'vitest'
import {
  answerRecap,
  objectsOf,
  type AskCard,
  type AskReply,
  type DescribeResult,
  type Playlist,
  type Song,
  type Tag,
  type TagChange,
  type TidyChange,
  type Understanding,
} from '@selfmp3/shared'
import {
  answerSongs,
  askSuggestions,
  askable,
  asksOnEnter,
  soundsLikeRequest,
  describeNotes,
  onlyTags,
  parts,
  picksHere,
  deleteSongsHere,
  playlistEditHere,
  playlistsAfterDelete,
  sortWords,
  tickedAtFirst,
  tidyEdits,
  tidyCovers,
  copiesHere,
  gapWords,
  tidyHere,
  reviewBands,
  tidyParts,
  leftOutKey,
  swapTagInRules,
  tagChangesHere,
  tagSteps,
  tagIdsFor,
  yearLabel,
  tagCounter,
  tagsApply,
  tagsTitle,
  shortTidyApply,
  shortTidyTitle,
  isTicked,
  isFullyTicked,
  withTicked,
  withSongTicked,
  type Reviewed,
  type Ticks,
} from './smart.model'

const TAGS: Tag[] = [
  { id: 7, name: '古典', hue: 92, songCount: 20 },
  { id: 9, name: 'jpop', hue: 231, songCount: 87 },
]

const base: Understanding = {
  name: 'Calm',
  anyTags: [],
  artists: [],
  albums: [],
  noTags: [],
  energy: { min: null, max: null },
  bpm: { min: null, max: null },
  year: { min: null, max: null },
  words: null,
  loved: null,
  playedWithinDays: null,
  notPlayedWithinDays: null,
  addedWithinDays: null,
  size: null,
  minutes: null,
  sound: null,
  brief: null,
}

describe('parts', () => {
  it('draws each part as a chip, a tag with its hue', () => {
    const understanding = {
      ...base,
      anyTags: ['古典'],
      artists: ['YOASOBI'],
      albums: ['THE BOOK'],
      energy: { min: null, max: 0.44 },
      words: 'without' as const,
      notPlayedWithinDays: 7,
    }
    expect(parts(understanding, TAGS).map(part => [part.label, part.hue])).toEqual([
      ['古典', 92],
      ['YOASOBI', undefined],
      ['THE BOOK', undefined],
      ['Calm · energy under 0.44', undefined],
      ['No words', undefined],
      ['Not played this week', undefined],
    ])
  })

  it('says a range of years the way it was likely asked for', () => {
    expect(yearLabel({ min: 2000, max: 2009 })).toBe('2000s')
    expect(yearLabel({ min: 2015, max: null })).toBe('Since 2015')
    expect(yearLabel({ min: null, max: 2009 })).toBe('Before 2010')
    expect(yearLabel({ min: null, max: 2012 })).toBe('Up to 2012')
    expect(yearLabel({ min: 2003, max: 2003 })).toBe('2003')
    expect(yearLabel({ min: 2012, max: 2016 })).toBe('2012–2016')
    expect(yearLabel({ min: null, max: null })).toBeNull()

    const nineties = { ...base, year: { min: 1990, max: 1999 } }
    const [chip] = parts(nineties, TAGS)
    expect(chip!.label).toBe('1990s')
    expect(chip!.without(nineties)).toEqual(base)
  })

  it('says how it should sound, cut short, and lets it go', () => {
    const understanding = { ...base, sound: 'calm orchestral music with strings, flute and a harp' }
    const [chip] = parts(understanding, TAGS)
    expect(chip!.label).toBe('Sounds like calm orchestral music with strings,…')
    expect(chip!.without(understanding)).toEqual(base)
  })

  it('takes one part away and leaves the rest', () => {
    const understanding = { ...base, anyTags: ['古典', 'jpop'], words: 'with' as const }
    const [classical] = parts(understanding, TAGS)
    expect(classical!.without(understanding)).toEqual({ ...understanding, anyTags: ['jpop'] })
  })
})

describe('onlyTags', () => {
  it('is true for tags and nothing else', () => {
    expect(onlyTags({ ...base, anyTags: ['jpop'] })).toBe(true)
    expect(onlyTags({ ...base, anyTags: ['jpop'], words: 'with' })).toBe(false)
    expect(onlyTags({ ...base, anyTags: ['jpop'], brief: 'for running' })).toBe(false)
    expect(onlyTags(base)).toBe(false)
    // A number of them is picks: a playlist following jpop would hold every one.
    expect(onlyTags({ ...base, anyTags: ['jpop'], size: 10 })).toBe(false)
    expect(onlyTags({ ...base, anyTags: ['jpop'], size: 2000 })).toBe(true)
  })
})

describe('picksHere', () => {
  it('turns server ids into this device’s, leaving out songs it lacks', () => {
    const onDevice = (id: number) => ({ 812: 47, 813: 48 })[id]
    const result = {
      picks: [
        { songId: 812, why: 'calm' },
        { songId: 999, why: null },
        { songId: 813, why: null },
      ],
    }
    expect(picksHere(result, onDevice)).toEqual([
      { songId: 47, why: 'calm' },
      { songId: 48, why: null },
    ])
  })
})

describe('answerSongs', () => {
  const byId = new Map([47, 48, 49].map(id => [id, { id }]))
  const onDevice = (id: number) => ({ 812: 47, 813: 48, 814: 49 })[id]
  const result = {
    picks: [
      { songId: 812, why: null },
      { songId: 813, why: null },
      { songId: 814, why: null },
      { songId: 999, why: null },
    ],
  }

  it('keeps the answer’s order until one is put in', () => {
    expect(answerSongs(result, null, onDevice, byId).map(song => song.id)).toEqual([47, 48, 49])
  })

  it('follows the order put in, a song it did not cover after the rest', () => {
    expect(answerSongs(result, [48, 47], onDevice, byId).map(song => song.id)).toEqual([48, 47, 49])
  })
})

describe('describeNotes', () => {
  it('says what fit, what it let go of, and what the library lacks', () => {
    const result: DescribeResult = {
      understanding: base,
      fit: 40,
      loosened: ['the energy'],
      unknown: ['Lo-fi'],
      notes: ['Left out 2 songs you’ve set to rest.'],
      picks: [],
    }
    expect(describeNotes(result, 25)).toEqual([
      'Picked 25 of the 40 that fit',
      'Nothing fit all of it, so it let go of the energy.',
      'Your library has no Lo-fi.',
      'Left out 2 songs you’ve set to rest.',
    ])
  })

  it('says when a song picked is not on this device yet, rather than counting it out', () => {
    const result: DescribeResult = {
      understanding: base,
      fit: 5,
      loosened: [],
      unknown: [],
      notes: [],
      picks: [1, 2, 3, 4, 5].map(songId => ({ songId, why: null })),
    }
    expect(describeNotes(result, 4)).toEqual([
      '5 songs fit',
      'One of them isn’t on this device yet.',
    ])
  })

  it('says plainly when fewer songs came than were asked for', () => {
    const asked = (size: number, fit: number, picked: number): DescribeResult => ({
      understanding: { ...base, size },
      fit,
      loosened: [],
      unknown: [],
      notes: [],
      picks: Array.from({ length: picked }, (_, at) => ({ songId: at + 1, why: null })),
    })
    // "about 15" that came back as one song.
    expect(describeNotes(asked(15, 2, 1), 1)).toEqual([
      'Picked 1 of the 2 that fit',
      'Only 1 song, not the 15 you asked for: just 2 fit.',
    ])
    expect(describeNotes(asked(15, 2, 2), 2)[1]).toBe(
      'Only 2 songs, not the 15 you asked for: no more fit.',
    )
    expect(describeNotes(asked(15, 40, 9), 9)[1]).toBe(
      'Only 9 songs, not the 15 you asked for: the rest that fit didn’t suit it.',
    )
    expect(describeNotes(asked(15, 40, 15), 15)).toEqual(['Picked 15 of the 40 that fit'])
  })

  it('says a length that came short, songs never adding up to it exactly', () => {
    const result: DescribeResult = {
      understanding: { ...base, minutes: 120 },
      fit: 8,
      loosened: [],
      unknown: [],
      notes: [],
      picks: [1, 2, 3, 4, 5, 6, 7, 8].map(songId => ({ songId, why: null })),
    }
    expect(describeNotes(result, 8, 32 * 60)[1]).toBe(
      'Only 32 min, not the 2 hr you asked for: no more fit.',
    )
    expect(describeNotes(result, 8, 113 * 60)).toEqual(['8 songs fit'])
  })
})

describe('tagIdsFor', () => {
  it('matches names whatever their case', () => {
    expect(tagIdsFor(['JPop', 'none'], TAGS)).toEqual([9])
  })
})

describe('askable', () => {
  it('offers to ask for three letters or more, matched or not', () => {
    expect(askable('calm piano')).toBe(true)
    expect(askable('yoru')).toBe(true)
    expect(askable('周杰倫的慢歌')).toBe(true)
    expect(askable('ab')).toBe(false)
  })

  it('offers two characters of Chinese, Japanese or Korean, which are a word already', () => {
    expect(askable('情歌')).toBe(true)
    expect(askable(' 摇滚 ')).toBe(true)
    expect(askable('演歌')).toBe(true)
    expect(askable('발라')).toBe(true)
    expect(askable('歌')).toBe(false)
    expect(askable('a歌')).toBe(false)
  })
})

describe('a reply of several cards', () => {
  const calm = {
    understanding: { ...base, name: 'Calm' },
    fit: 4,
    loosened: [],
    unknown: [],
    notes: [],
    picks: [
      { songId: 21, why: 'quiet' },
      { songId: 22, why: null },
    ],
  } satisfies DescribeResult
  const night = {
    kind: 'tags',
    review: {
      changes: [
        {
          key: 'a',
          op: 'add',
          tag: '夜',
          isNew: true,
          to: null,
          songIds: [21, 22],
          who: '',
          why: '',
          by: 'model',
        },
      ],
      looked: 2,
      asked: 'tag them 夜',
      unsure: [],
      note: null,
    },
  } satisfies AskCard
  const reply: AskReply = {
    say: 'Two calm songs, and 夜 for both.',
    from: [],
    cards: [
      { kind: 'songs', lead: 'play', describe: calm, like: null },
      { kind: 'remember', note: 'Calm in the evening' },
      night,
    ],
  }

  it('gives each card that showed songs its own handle, by its place in the reply', () => {
    const objects = objectsOf(
      reply,
      4,
      new Map([[0, { songIds: [22, 21], understanding: calm.understanding }]]),
    )
    expect(objects.map(object => [object.handle, object.kind, object.songIds])).toEqual([
      ['t4.1', 'songs', [22, 21]],
      ['t4.3', 'tagChanges', [21, 22]],
    ])
  })

  it('tells the model its words, then each card in order', () => {
    expect(answerRecap(reply).split('\n')).toEqual([
      'Two calm songs, and 夜 for both.',
      'Offered 2 songs (“Calm”) to play now',
      'Offered to remember: Calm in the evening',
      'Proposed 1 tag change: add 夜',
    ])
  })

  it('puts what a playback card came to in its place', () => {
    const skipped: AskReply = {
      say: null,
      cards: [{ kind: 'playback', op: 'next', place: null }],
      from: [],
    }
    expect(answerRecap(skipped, { 0: 'Nothing is playing.' })).toBe('Nothing is playing.')
  })
})

describe('asksOnEnter', () => {
  it('asks when nothing matches, and never for words too short to ask', () => {
    expect(asksOnEnter('something calm for studying', 0, false)).toBe(true)
    expect(asksOnEnter('yoru', 0, false)).toBe(true)
    expect(asksOnEnter('ab', 0, false)).toBe(false)
  })

  it('keeps a name that matched in the search, however many words', () => {
    expect(asksOnEnter('lakeside town', 1, true)).toBe(false)
    expect(asksOnEnter('yoru', 13, true)).toBe(false)
    // A long title typed whole, or the start of one, is still that song.
    expect(asksOnEnter('where mercy endures', 2, true)).toBe(false)
  })

  it('asks when the words read as a request and name nothing found, matches or not', () => {
    // A lyric line somewhere matched "studying": Ask still leads (D1).
    expect(asksOnEnter('calm songs for studying', 3, false)).toBe(true)
    expect(asksOnEnter('play jpop', 4, false)).toBe(true)
    expect(asksOnEnter('适合学习的歌', 2, false)).toBe(true)
    // Two words that start no request are a name, found or not.
    expect(asksOnEnter('lakeside town', 1, false)).toBe(false)
  })
})

describe('soundsLikeRequest', () => {
  it('hears a question, three words or more, or two that start a request', () => {
    expect(soundsLikeRequest('what did I play most?')).toBe(true)
    expect(soundsLikeRequest('jpop？')).toBe(true)
    expect(soundsLikeRequest('calm songs for studying')).toBe(true)
    expect(soundsLikeRequest('make playlist')).toBe(true)
    expect(soundsLikeRequest('Tag these')).toBe(true)
    expect(soundsLikeRequest('lakeside town')).toBe(false)
    expect(soundsLikeRequest('jpop')).toBe(false)
  })

  it('hears a word that asks in Chinese or Japanese, from four characters', () => {
    expect(soundsLikeRequest('给我来点安静的')).toBe(true)
    expect(soundsLikeRequest('おすすめの曲')).toBe(true)
    expect(soundsLikeRequest('失坠的征咎')).toBe(false)
    expect(soundsLikeRequest('什么')).toBe(false)
  })
})

describe('Tidy up', () => {
  const song = (id: number, title: string, artist: string) =>
    ({ id, title, artist, album: '', albumArtist: '' }) as unknown as Song
  const change = (over: Partial<TidyChange>): TidyChange => ({
    key: 'k',
    field: 'artist',
    from: '',
    to: '',
    why: 'w',
    by: 'rule',
    songIds: [],
    ...over,
  })
  const songs = new Map([
    [11, song(11, 'オリオン - Orion', '薛之谦, 薛之谦')],
    [12, song(12, '演员', '薛之谦')],
  ])
  const onDevice = (serverId: number) => serverId + 10
  const changes = [
    change({ key: 'a', from: '薛之谦, 薛之谦', to: '薛之谦', songIds: [1, 2], why: 'Twice' }),
    change({ key: 't', field: 'title', from: 'オリオン - Orion', to: 'オリオン', songIds: [1] }),
    change({ key: 'm', from: 'Rokudenashi', to: 'ロクデナシ', songIds: [9], by: 'model' }),
  ]

  it('leaves out songs changed since the server looked, and songs not here', () => {
    const here = tidyHere(changes, onDevice, songs)
    // Song 12's artist is already right, and song 19 is not on this device.
    expect(here.map(h => [h.change.key, h.songIds])).toEqual([
      ['a', [11]],
      ['t', [11]],
    ])
  })

  it('makes one edit per song, and ticks only what a rule found', () => {
    const here = tidyHere(changes, onDevice, songs)
    expect(tidyEdits(here)).toEqual([
      { songId: 11, patch: { artist: '薛之谦', title: 'オリオン' } },
    ])
    expect([...tickedAtFirst([...here, { change: changes[2]!, songIds: [1] }])]).toEqual(['a', 't'])
  })

  it('bands what a rule found ahead of what the model guessed, each under its reasons', () => {
    const all = [{ change: changes[2]!, songIds: [19] }, ...tidyHere(changes, onDevice, songs)]
    const bands = reviewBands(all, each => each.change.why)
    expect(bands.map(band => [band.by, band.sections.map(section => section.title)])).toEqual([
      ['rule', ['Twice', 'w']],
      ['model', ['w']],
    ])
  })

  it('fills in a year as a number and a cover through the server, only where still missing', () => {
    const bare = (id: number, over: Partial<Song>) =>
      ({ ...song(id, 't', 'a'), year: null, hasArt: false, ...over }) as Song
    const here = new Map([
      [21, bare(21, {})],
      // Given a year and a cover since the server looked: nothing to fill.
      [22, bare(22, { year: 2001, hasArt: true })],
    ])
    const fills = [
      change({ key: 'y', field: 'year', from: '', to: '2019', songIds: [11, 12] }),
      change({ key: 'c', field: 'cover', from: '', to: 'https://x/a.jpg', songIds: [11, 12] }),
      change({ key: 'l', field: 'album', from: '', to: 'THE BOOK', songIds: [11] }),
    ]
    const ours = tidyHere(fills, onDevice, here)
    expect(ours.map(h => [h.change.key, h.songIds])).toEqual([
      ['y', [21]],
      ['c', [21]],
      ['l', [21]],
    ])
    expect(tidyEdits(ours)).toEqual([{ songId: 21, patch: { year: 2019, album: 'THE BOOK' } }])
    expect(tidyEdits(ours, new Set(), true)).toEqual([
      { songId: 21, patch: { year: null, album: '' } },
    ])
    expect(tidyCovers(ours)).toEqual([{ songId: 21, artworkUrl: 'https://x/a.jpg' }])
    expect(tidyCovers(ours, new Set([leftOutKey('c', 21)]))).toEqual([])
  })

  it('says what a checkup found missing', () => {
    expect(gapWords({ album: 3, year: 10, cover: 2 })).toBe(
      '3 songs have no album, 10 no year and 2 no cover.',
    )
    expect(gapWords({ album: 0, year: 1, cover: 0 })).toBe('1 song has no year.')
  })

  it('offers a copy only while the kept song and an extra one are both here', () => {
    const here = new Map([
      [11, song(11, 'アイドル', 'YOASOBI')],
      [12, song(12, 'アイドル', 'YOASOBI')],
    ])
    const copy = { key: 'c', keep: 1, songIds: [2, 5], why: 'w', by: 'rule' as const }
    expect(copiesHere([copy], onDevice, here).map(h => [h.keep.id, h.songIds])).toEqual([
      [11, [12]],
    ])
    // The kept one is gone: deleting the rest would delete the song.
    expect(copiesHere([{ ...copy, keep: 9 }], onDevice, here)).toEqual([])
  })

  it('leaves a song out of a change, and undoes back to what each field was', () => {
    const here = [{ change: changes[0]!, songIds: [11, 12] }]
    const leftOut = new Set([leftOutKey('a', 12)])
    expect(tidyEdits(here, leftOut)).toEqual([{ songId: 11, patch: { artist: '薛之谦' } }])
    expect(tidyEdits(here, new Set(), true)).toEqual([
      { songId: 11, patch: { artist: '薛之谦, 薛之谦' } },
      { songId: 12, patch: { artist: '薛之谦, 薛之谦' } },
    ])
  })

  it('draws a change that only takes words out on one line, the later copy going', () => {
    const line = (from: string, to: string) =>
      tidyParts(from, to)
        ?.map(part => (part.kind === 'gone' ? `[${part.text}]` : part.text))
        .join('')
    expect(line('HOYO-MiX, HOYO-MiX', 'HOYO-MiX')).toBe('HOYO-MiX[, HOYO-MiX]')
    expect(
      line(
        'Yu-Peng Chen, HOYO-MiX, Yu-Peng Chen, Zach Huang',
        'Yu-Peng Chen, HOYO-MiX, Zach Huang',
      ),
    ).toBe('Yu-Peng Chen, HOYO-MiX, [Yu-Peng Chen, ]Zach Huang')
    expect(line('演员 (Official MV)', '演员')).toBe('演员[ (Official MV)]')
    expect(line('Jade Moon Upon a Sea of Clouds ,', 'Jade Moon Upon a Sea of Clouds')).toBe(
      'Jade Moon Upon a Sea of Clouds[ ,]',
    )
    expect(line('Vitaly Margulis, Frédéric Chopin', 'Vitaly Margulis')).toBe(
      'Vitaly Margulis[, Frédéric Chopin]',
    )
    // Another spelling puts words in: a rename, drawn old → new.
    expect(tidyParts('Rokudenashi', 'ロクデナシ')).toBeNull()
    expect(tidyParts('Hoyo-Mix', 'HOYO-MiX')).toBeNull()
  })
})

describe('tag changes', () => {
  const tags: Tag[] = [
    { id: 1, name: '中文流行', hue: 85, songCount: 2 },
    { id: 2, name: 'jpop', hue: 231, songCount: 2 },
    { id: 3, name: 'chinese pop', hue: 10, songCount: 1 },
  ]
  const song = (id: number, tagIds: number[]) => ({ id, tagIds }) as unknown as Song
  const songs = [song(11, [1]), song(12, []), song(13, [2]), song(14, [2, 3])]
  const songsById = new Map(songs.map(each => [each.id, each]))
  const onDevice = (serverId: number) => serverId + 10
  const change = (over: Partial<TagChange>): TagChange => ({
    key: 'k',
    op: 'add',
    tag: '中文流行',
    isNew: false,
    to: null,
    songIds: [],
    who: 'w',
    why: 'y',
    by: 'model',
    ...over,
  })
  const live = (id: number, tagIds: number[]): Playlist =>
    ({
      id,
      kind: 'live',
      rules: {
        match: 'any',
        rules: tagIds.map(tagId => ({ field: 'tag', op: 'has', tagId })),
        orderBy: 'addedAt',
        order: 'desc',
        limit: null,
      },
    }) as unknown as Playlist

  it('keeps an add’s songs still without the tag, and a remove’s still with it', () => {
    const here = tagChangesHere(
      [
        change({ key: 'a', songIds: [1, 2] }),
        change({ key: 'r', op: 'remove', tag: 'JPOP', songIds: [1, 3] }),
        change({ key: 'n', tag: 'Mandopop', isNew: true, songIds: [2] }),
        change({ key: 'gone', op: 'delete', tag: 'Nope' }),
        change({ key: 'clash', op: 'rename', tag: 'jpop', to: '中文流行' }),
        change({ key: 'm', op: 'merge', tag: 'chinese pop', to: '中文流行' }),
      ],
      onDevice,
      songsById,
      tags,
    )
    expect(here.map(each => [each.change.key, each.songIds, each.tag?.id ?? null])).toEqual([
      ['a', [12], 1],
      ['r', [13], 2],
      ['n', [12], null],
      ['m', [], 3],
    ])
  })

  it('counts songs once each while every change is on songs, else changes', () => {
    const songsOnly = tagChangesHere(
      [
        change({ key: 'a', songIds: [1, 2] }),
        change({ key: 'n', tag: 'Mandopop', isNew: true, songIds: [2] }),
      ],
      onDevice,
      songsById,
      tags,
    )
    const count = tagCounter(songsOnly)
    // Song 12 is in both changes: one song.
    expect(count(songsOnly)).toBe(1)
    expect(count(songsOnly, new Set([leftOutKey('a', 12), leftOutKey('n', 12)]))).toBe(0)
    const withMerge = tagChangesHere(
      [
        change({ key: 'a', songIds: [1, 2] }),
        change({ key: 'm', op: 'merge', tag: 'chinese pop', to: '中文流行' }),
      ],
      onDevice,
      songsById,
      tags,
    )
    expect(tagCounter(withMerge)(withMerge)).toBe(2)
  })

  it('makes new tags first, then songs, renames, merges and deletes, with what Undo needs', () => {
    const here = tagChangesHere(
      [
        change({ key: 'd', op: 'delete', tag: 'jpop' }),
        change({ key: 'm', op: 'merge', tag: 'chinese pop', to: '中文流行' }),
        change({ key: 'n', tag: 'Mandopop', isNew: true, songIds: [2] }),
        change({ key: 'a', songIds: [2] }),
      ],
      onDevice,
      songsById,
      tags,
    )
    const steps = tagSteps(here, new Set(), songs, [live(5, [3, 1]), live(6, [2])])
    expect(steps).toEqual([
      { kind: 'make', name: 'Mandopop' },
      { kind: 'songs', action: 'add', tag: { name: 'Mandopop' }, songIds: [12] },
      { kind: 'songs', action: 'add', tag: { id: 1 }, songIds: [12] },
      {
        kind: 'merge',
        from: tags[2],
        into: tags[0],
        songIds: [14],
        gaining: [14],
        playlists: [{ id: 5, rules: expect.anything() }],
      },
      {
        kind: 'delete',
        tag: tags[1],
        songIds: [13, 14],
        playlists: [{ id: 6, rules: expect.anything() }],
      },
    ])
    // A song left out of an add is not given the tag.
    const leftOut = new Set([leftOutKey('a', 12)])
    expect(tagSteps(here, leftOut, songs, []).filter(step => step.kind === 'songs')).toHaveLength(1)
  })

  it('moves a playlist from a merged tag onto the one it goes into, once', () => {
    const playlist = live(5, [3, 1])
    if (playlist.kind !== 'live') throw new Error('not live')
    expect(swapTagInRules(playlist.rules, 3, 1).rules).toEqual([
      { field: 'tag', op: 'has', tagId: 1 },
    ])
  })
})

describe('playlist edits', () => {
  const answer = (op: 'add' | 'remove' | 'sort', songIds: number[]) => ({
    kind: 'playlistSongs' as const,
    playlist: 'gym',
    op,
    songs: songIds.map(songId => ({ songId, why: songId === 2 ? 'loud' : null })),
    understanding: null,
    by: 'rule' as const,
    sortBy: null,
    order: 'asc' as const,
    unknown: [],
  })
  const onDevice = (serverId: number) => (serverId === 9 ? undefined : serverId + 100)

  it('adds only songs not in it now, and takes out only songs still in it', () => {
    const current = [101, 103]
    expect(playlistEditHere(answer('add', [1, 2, 9]), onDevice, current).songIds).toEqual([102])
    const removed = playlistEditHere(answer('remove', [1, 2]), onDevice, current)
    expect(removed.songIds).toEqual([101])
    expect(playlistEditHere(answer('add', [2]), onDevice, []).why.get(102)).toBe('loud')
  })

  it('sorts what is there, keeping a song added since at the end', () => {
    expect(playlistEditHere(answer('sort', [3, 1, 2]), onDevice, [101, 104, 103]).songIds).toEqual([
      103, 101, 104,
    ])
  })

  it('says an order the way a person would', () => {
    expect(sortWords('energy', 'asc')).toBe('calmest first')
    expect(sortWords('addedAt', 'desc')).toBe('newest first')
  })
})

describe('askSuggestions', () => {
  it('asks for the tag played most, last month, and the untagged songs', () => {
    expect(
      askSuggestions([{ name: 'night' }, { name: 'focus' }], 'Yorushika', 'Yorushika'),
    ).toEqual([
      'Something for night',
      'What did I play most last month?',
      'Tag my untagged Yorushika songs',
    ])
  })

  it('asks for more of an artist once every song has a tag, and leaves out what it cannot make', () => {
    expect(askSuggestions([], null, 'YOASOBI')).toEqual([
      'What did I play most last month?',
      'More like YOASOBI',
    ])
  })
})

describe('a short review, in words (AD1)', () => {
  it('titles a tag review in songs, or in changes when a tag itself changes', () => {
    expect(tagsTitle(['add'], 1)).toBe('Tags for one song')
    expect(tagsTitle(['add', 'add', 'add'], 5)).toBe('Tags for 5 songs')
    expect(tagsTitle(['remove', 'remove'], 2)).toBe('Tags to take off 2 songs')
    expect(tagsTitle(['add', 'remove'], 3)).toBe('Tag changes for 3 songs')
    expect(tagsTitle(['add', 'rename'], 2)).toBe('2 changes to your tags')
    expect(shortTidyTitle(1)).toBe('One thing to fix')
    expect(shortTidyTitle(4)).toBe('4 things to fix')
  })

  it('names the action on its button, by how many are ticked', () => {
    expect(tagsApply(['add'], 1)).toBe('Tag 1 song')
    expect(tagsApply(['add', 'add', 'add'], 5)).toBe('Tag 5 songs')
    // Nothing ticked keeps the verb; the button is disabled.
    expect(tagsApply(['add', 'add'], 0)).toBe('Tag')
    expect(tagsApply(['remove'], 2)).toBe('Take tags off 2 songs')
    expect(tagsApply(['add', 'merge'], 2)).toBe('Make 2 changes')
    expect(shortTidyApply(1)).toBe('Fix it')
    expect(shortTidyApply(3)).toBe('Fix 3 things')
  })
})

describe('ticking a review', () => {
  const rename: Reviewed = { change: { key: 'r', by: 'rule' }, songIds: [] }
  const fix: Reviewed = { change: { key: 'f', by: 'model' }, songIds: [1, 2, 3] }
  const none: Ticks = { chosen: new Set(), leftOut: new Set() }
  const shown = (ticks: Ticks) => ({ chosen: [...ticks.chosen], leftOut: [...ticks.leftOut] })

  it('takes a change with no songs as a whole, and one with songs while any is still in', () => {
    const all = withTicked(none, [rename, fix], true)
    expect([isTicked(all, rename), isFullyTicked(all, rename)]).toEqual([true, true])
    const twoOut = { ...all, leftOut: new Set([leftOutKey('f', 1), leftOutKey('f', 2)]) }
    expect([isTicked(twoOut, fix), isFullyTicked(twoOut, fix)]).toEqual([true, false])
    expect(isTicked(none, fix)).toBe(false)
  })

  it('ticks or unticks whole changes with every song back in', () => {
    const oneOut: Ticks = { chosen: new Set(['f']), leftOut: new Set([leftOutKey('f', 2)]) }
    expect(shown(withTicked(oneOut, [fix], true))).toEqual({ chosen: ['f'], leftOut: [] })
    expect(shown(withTicked(oneOut, [fix], false))).toEqual({ chosen: [], leftOut: [] })
  })

  it('takes one song alone from a change not ticked', () => {
    expect(shown(withSongTicked(none, fix, 2))).toEqual({
      chosen: ['f'],
      leftOut: [leftOutKey('f', 1), leftOutKey('f', 3)],
    })
  })

  it('leaves a song out and puts it back', () => {
    const all = withTicked(none, [fix], true)
    const oneOut = withSongTicked(all, fix, 2)
    expect(shown(oneOut)).toEqual({ chosen: ['f'], leftOut: [leftOutKey('f', 2)] })
    expect(shown(withSongTicked(oneOut, fix, 2))).toEqual({ chosen: ['f'], leftOut: [] })
  })

  it('unticks a change once its last song is left out', () => {
    const lastIn = withSongTicked(none, fix, 3)
    expect(shown(withSongTicked(lastIn, fix, 3))).toEqual({ chosen: [], leftOut: [] })
  })
})

describe('deleting songs from Ask', () => {
  // Server ids 1–4 are 101–104 here; 9 is not on this device.
  const onDevice = (id: number): number | undefined => (id === 9 ? undefined : id + 100)
  const answer = {
    kind: 'deleteSongs' as const,
    songs: [
      { songId: 1, why: 'live' },
      { songId: 2, why: null },
      { songId: 9, why: null },
    ],
    playlists: [
      { name: 'Concert', live: false, songIds: [1, 2], total: 2 },
      { name: 'Favourites', live: false, songIds: [2], total: 30 },
      { name: 'Jpop', live: true, songIds: [1, 2], total: 2 },
    ],
  }

  it('lines the songs up on this device, deduplicating and leaving out ones it does not have', () => {
    const duplicated = {
      ...answer,
      songs: [...answer.songs, { songId: 1, why: 'second' }],
    }
    const here = deleteSongsHere(duplicated, onDevice)
    expect(here.songIds).toEqual([101, 102])
    expect(here.why.get(101)).toBe('live')
  })

  it('deduplicates playlist edits and sorts against the current members', () => {
    const addCard: Extract<AskCard, { kind: 'playlistSongs' }> = {
      kind: 'playlistSongs',
      playlist: 'Night',
      op: 'add',
      by: 'rule',
      songs: [
        { songId: 1, why: 'calm' },
        { songId: 1, why: 'again' },
        { songId: 2, why: null },
      ],
      understanding: null,
      unknown: [],
      sortBy: null,
      order: 'asc',
    }
    expect(playlistEditHere(addCard, onDevice, [102]).songIds).toEqual([101])
    const sortCard: Extract<AskCard, { kind: 'playlistSongs' }> = {
      ...addCard,
      op: 'sort',
    }
    expect(playlistEditHere(sortCard, onDevice, [102, 101, 103]).songIds).toEqual([101, 102, 103])
  })

  it('says which playlists go too and which only lose songs, for the songs still ticked', () => {
    expect(playlistsAfterDelete(answer.playlists, onDevice, new Set([101, 102]))).toEqual({
      emptied: ['Concert'],
      thinned: [
        { name: 'Favourites', losing: 1 },
        // One that fills from tags is never emptied.
        { name: 'Jpop', losing: 2 },
      ],
    })
    // One song left out keeps Concert, and Favourites is not touched at all.
    expect(playlistsAfterDelete(answer.playlists, onDevice, new Set([101]))).toEqual({
      emptied: [],
      thinned: [
        { name: 'Concert', losing: 1 },
        { name: 'Jpop', losing: 1 },
      ],
    })
  })
})
