import { describe, expect, it } from 'vitest'
import type { ImportPreviewItem } from '@selfmp3/shared'
import {
  draftSourceFor,
  emptyDraft,
  parseImportDraft,
  serialiseImportDraft,
  withSearchResults,
} from './importDraft.model'

function item(url: string, overrides: Partial<ImportPreviewItem> = {}): ImportPreviewItem {
  return {
    url,
    title: 'Song',
    artist: 'Artist',
    album: '',
    duration: 200,
    thumbnail: null,
    alreadyHave: false,
    waitingToUpload: false,
    inQueue: false,
    source: 'youtube',
    netease: null,
    youtube: null,
    ...overrides,
  }
}

describe('importDraft.model', () => {
  it('classifies draft source as own vs cloud and builds empty drafts', () => {
    expect(draftSourceFor(undefined)).toBe('own')
    expect(
      draftSourceFor({ baseUrl: 'http://localhost:4600', token: null, via: 'direct' } as never),
    ).toBe('cloud')

    const empty = emptyDraft('own')
    expect(empty.links).toBe('')
    expect(empty.review).toBeNull()
    expect(empty.search).toBeNull()
    expect(empty.tagIds.size).toBe(0)
  })

  it('keeps previously picked songs above new search results and deduplicates across shared YouTube/NetEase links', () => {
    const first = withSearchResults(null, 'query 1', [
      item('https://music.163.com/#/song?id=111', {
        title: 'Picked Song',
        youtube: {
          url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          match: 'sure',
        },
      }),
      item('https://www.youtube.com/watch?v=abc12345678', { title: 'Unpicked Song' }),
    ])
    expect(first.picked).toBe(0)
    expect(first.review.chosen.size).toBe(0)

    // User picks index 0, then runs a second search that returns the same song via YouTube alone + a new song.
    const withPick = { ...first, review: { ...first.review, chosen: new Set([0]) } }
    const second = withSearchResults(withPick, 'query 2', [
      item('https://youtu.be/dQw4w9WgXcQ?si=dup', { title: 'Same Song On YouTube' }),
      item('https://www.youtube.com/watch?v=xyz98765432', { title: 'Fresh Song' }),
    ])

    expect(second.query).toBe('query 2')
    expect(second.picked).toBe(1)
    expect(second.review.items.map(i => i.title)).toEqual(['Picked Song', 'Fresh Song'])
    expect([...second.review.chosen]).toEqual([0])
  })

  it('serialises and parses drafts cleanly, clamping out-of-range indices and rejecting corrupt input', () => {
    const draft = {
      source: 'cloud' as const,
      links: 'https://youtu.be/dQw4w9WgXcQ',
      review: {
        items: [item('https://youtu.be/dQw4w9WgXcQ')],
        chosen: new Set([0]),
        playlistTitle: 'My Mix',
        from: 'youtube' as const,
        unread: [],
      },
      search: withSearchResults(null, 'lo-fi', [item('https://youtu.be/abc12345678')]),
      tagIds: new Set([3, 7]),
    }

    const roundTripped = parseImportDraft(serialiseImportDraft(draft))
    expect(roundTripped).toEqual(draft)

    // Out-of-range chosen/picked values from edited storage are clamped safely.
    const raw = JSON.parse(serialiseImportDraft(draft)) as Record<string, unknown>
    ;(raw['review'] as { chosen: number[] }).chosen = [0, 99]
    ;(raw['search'] as { picked: number }).picked = 50
    const clamped = parseImportDraft(JSON.stringify(raw))
    expect([...clamped!.review!.chosen]).toEqual([0])
    expect(clamped!.search!.picked).toBe(1)

    expect(parseImportDraft(null)).toBeNull()
    expect(parseImportDraft('{not json')).toBeNull()
    expect(parseImportDraft(JSON.stringify({ source: 'invalid' }))).toBeNull()
  })
})
