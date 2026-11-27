import { describe, expect, it } from 'vitest'
import {
  afterStop,
  fromLine,
  listChange,
  namedObjects,
  outdatedCards,
  retried,
  scrollToShow,
  type Turn,
} from './askTurns.model'

const turn = (id: number, patch: Partial<Turn> = {}): Turn => ({
  id,
  asked: `question ${id}`,
  playing: null,
  screen: null,
  before: [],
  answered: `answer ${id}`,
  outcomes: {},
  objects: [],
  lists: [],
  kinds: [],
  reply: null,
  carried: {},
  worked: null,
  broughtBack: false,
  ...patch,
})

describe('retried', () => {
  it('waits again for the turn asked again, clearing its lists and outcomes, and only that one', () => {
    const turns = [
      turn(1, { lists: [{ id: 'a', handle: 't1.1', lead: 'play' }] }),
      turn(2, {
        answered: '(This could not be answered.)',
        lists: [{ id: 'b', handle: 't2.1', lead: 'play' }],
        outcomes: { 0: 'Closed' },
      }),
    ]
    const next = retried(turns, 2)
    expect(next.map(each => each.answered)).toEqual(['answer 1', null])
    expect(next[0]!.lists).toHaveLength(1)
    expect(next[1]!.lists).toEqual([])
    expect(next[1]!.outcomes).toEqual({})
  })
})

describe('outdatedCards', () => {
  const places = (turns: readonly Turn[]) =>
    Object.fromEntries([...outdatedCards(turns)].map(([id, cards]) => [id, [...cards]]))

  it('greys a plan once a later one of the same kind comes', () => {
    const turns = [turn(1, { kinds: ['tidy'] }), turn(2, { kinds: ['tidy'] })]
    expect(places(turns)).toEqual({ 1: [0] })
  })

  it('leaves a plan alone after a plan of another kind, or a list', () => {
    const turns = [turn(1, { kinds: ['tidy', 'tags'] }), turn(2, { kinds: ['tags', 'songs'] })]
    expect(places(turns)).toEqual({ 1: [1] })
  })

  it('never greys a list, nor a plan already acted on or put aside', () => {
    const turns = [
      turn(1, { kinds: ['songs'] }),
      turn(2, { kinds: ['tidy'], outcomes: { 0: 'Fixed 14 songs' } }),
      turn(3, { kinds: ['songs', 'tidy'] }),
    ]
    expect(places(turns)).toEqual({})
  })

  it('counts a turn still being answered as nothing yet', () => {
    expect(places([turn(1, { kinds: ['tidy'] }), turn(2, { answered: null })])).toEqual({})
  })
})

describe('afterStop', () => {
  it('puts the stopped question back, unless something new was typed', () => {
    expect(afterStop('', 'calm songs')).toBe('calm songs')
    expect(afterStop('  ', 'calm songs')).toBe('calm songs')
    expect(afterStop('and some jazz', 'calm songs')).toBe('and some jazz')
  })
})

describe('namedObjects', () => {
  it('names each answer shown by its handle, with its turn and the list it opens as', () => {
    const list = { id: 'answer-1', handle: 't1.1', lead: 'play' as const }
    const object = {
      handle: 't1.1',
      kind: 'songs' as const,
      label: 'Calm study night',
      songIds: [3, 4],
      why: [],
      playlist: null,
      lead: 'play' as const,
      like: null,
      understanding: null,
    }
    const named = namedObjects([turn(7, { objects: [object], lists: [list] }), turn(8)])
    expect(named.get('t1.1')).toEqual({
      label: 'Calm study night',
      turnId: 7,
      kind: 'songs',
      songIds: [3, 4],
      list,
    })
    expect(named.size).toBe(1)
  })
})

describe('fromLine', () => {
  it('names one, two, or the first and how many more', () => {
    expect(fromLine([])).toBeNull()
    expect(fromLine(['Calm'])).toBe('From “Calm”')
    expect(fromLine(['Calm', 'Rain'])).toBe('From “Calm” and “Rain”')
    expect(fromLine(['Calm', 'Rain', 'Night'])).toBe('From “Calm” and 2 more')
  })
})

describe('listChange', () => {
  it('counts the songs that went and came', () => {
    expect(listChange([1, 2, 3, 4], [1, 2, 3, 5, 6])).toEqual({ removed: 1, added: 2 })
    expect(listChange([1, 2, 3], [1, 3])).toEqual({ removed: 1, added: 0 })
  })

  it('says nothing of the same songs', () => {
    expect(listChange([1, 2], [2, 1])).toBeNull()
  })

  it('says nothing of a list that shares under half of the earlier one', () => {
    expect(listChange([1, 2, 3, 4], [1, 9, 10])).toBeNull()
    expect(listChange([], [1])).toBeNull()
  })
})

describe('scrollToShow', () => {
  const view = { y: 100, height: 300 }
  it('leaves a line in view where it is', () => {
    expect(scrollToShow({ y: 150, height: 50 }, view, 8)).toBeNull()
  })

  it('brings a line under the field up to the foot, and one above down to the top', () => {
    expect(scrollToShow({ y: 420, height: 50 }, view, 8)).toBe(178)
    expect(scrollToShow({ y: 40, height: 50 }, view, 8)).toBe(32)
    expect(scrollToShow({ y: 4, height: 50 }, view, 8)).toBe(0)
  })
})
