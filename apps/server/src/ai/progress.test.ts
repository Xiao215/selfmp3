import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AskReply } from '@selfmp3/shared'
import { AskProgress, GONE_MS, type Steps } from './progress.js'

describe('AskProgress', () => {
  const answer: AskReply = { say: 'Done.', cards: [{ kind: 'remember', note: 'Done.' }], from: [] }

  it('keeps a count on the running step’s own line', async () => {
    const progress = new AskProgress()
    await progress.outlast('t', undefined, async steps => {
      steps.begin('Looking up 75 songs')
      steps.update('Looking up 75 songs · 25 done')
      steps.update('Looking up 75 songs · 50 done')
      expect(progress.seen('t').steps).toEqual([
        { text: 'Looking up 75 songs · 50 done', done: false, waiting: false, parts: [] },
      ])

      steps.done('Found 70 of 75')
      steps.update('Reading 70 songs · 10 done')
      expect(progress.seen('t').steps).toEqual([
        { text: 'Found 70 of 75', done: true, waiting: false, parts: [] },
        { text: 'Reading 70 songs · 10 done', done: false, waiting: false, parts: [] },
      ])
      return answer
    })
  })

  it('lists the calls the model plans before they run, each with its stages and web reads under it', async () => {
    const progress = new AskProgress()
    await progress.outlast('t', undefined, async steps => {
      steps.begin('Reading what you asked')
      steps.thought('They want calm songs and news.')
      steps.done('Read what you asked')
      steps.planned([
        { id: 'a', text: 'Find songs tagged calm' },
        { id: 'b', text: 'Search the web: Aimer news' },
        { id: 'c', text: 'Write the answer' },
      ])
      steps.running('a')
      steps.begin('Looking through your songs')
      expect(progress.seen('t')).toMatchObject({
        thought: 'They want calm songs and news.',
        steps: [
          { text: 'Read what you asked', done: true },
          {
            text: 'Find songs tagged calm',
            done: false,
            waiting: false,
            // Its one stage says no more than its name.
            parts: [],
          },
          { text: 'Search the web: Aimer news', done: false, waiting: true },
          { text: 'Write the answer', done: false, waiting: true },
        ],
      })

      steps.done('349 songs')
      steps.ran('a', false)
      steps.running('b')
      steps.begin('Searching the web')
      steps.web({ id: 's1', kind: 'search', what: 'Aimer new single', state: 'running' })
      steps.web({ id: 's1', kind: 'search', what: '', state: 'done' })
      steps.web({
        id: 'p1',
        kind: 'page',
        what: 'https://www.natalie.mu/music/news/1',
        state: 'running',
      })
      expect(progress.seen('t').steps[2]).toEqual({
        text: 'Search the web: Aimer news',
        done: false,
        waiting: false,
        parts: [
          { text: '“Aimer new single”', done: true },
          { text: 'natalie.mu', done: false },
        ],
      })
      expect(progress.seen('t').steps[1]).toMatchObject({
        text: 'Find songs tagged calm · 349 songs',
        done: true,
        parts: [],
      })

      steps.ran('b', false)
      expect(progress.seen('t').steps[2]!.text).toBe(
        'Search the web: Aimer news · 1 search, 1 page',
      )

      steps.again()
      expect(progress.seen('t').thought).toBeNull()
      return answer
    })
  })

  it('shows a call’s stages under it once it has more than one', async () => {
    const progress = new AskProgress()
    await progress.outlast('t', undefined, async steps => {
      steps.planned([{ id: 'a', text: 'Check your song names' }])
      steps.running('a')
      steps.begin('Finding which of 1,112 songs need it')
      steps.done('40 of 1,112 need it')
      steps.begin('Looking up 40 songs')
      steps.update('Looking up 40 songs · 25 done')
      expect(progress.seen('t').steps[0]!.parts).toEqual([
        { text: '40 of 1,112 need it', done: true },
        { text: 'Looking up 40 songs · 25 done', done: false },
      ])
      return answer
    })
  })

  it('drops a call that failed, says when the model looks again, and forgets what never ran', async () => {
    const progress = new AskProgress()
    await progress.outlast('t', undefined, async steps => {
      steps.planned([
        { id: 'a', text: 'Find songs' },
        { id: 'b', text: 'Count your songs by year' },
      ])
      steps.running('a')
      steps.ran('a', true)
      steps.again()
      steps.thought('Nothing by that name; trying Aimer.')
      // Numbered from the start again, as an endpoint may.
      steps.planned([
        { id: 'a', text: 'Find songs by Aimer' },
        { id: 'b', text: 'Write the answer' },
        { id: 'c', text: 'Count your songs by year' },
      ])
      steps.running('a')
      steps.ran('a', false)
      steps.running('b')
      steps.ran('b', false)
      return answer
    })
    expect(progress.seen('t')).toMatchObject({
      thought: null,
      steps: [
        { text: 'Looked again', done: true },
        { text: 'Find songs by Aimer', done: true },
        { text: 'Write the answer', done: true },
      ],
    })
  })
})

describe('AskProgress.outlast', () => {
  const answer: AskReply = { say: 'Done.', cards: [{ kind: 'remember', note: 'Done.' }] }

  /** Work that waits for its signal or to be let finish. */
  function waiting(): {
    work: (steps: Steps, signal: AbortSignal | undefined) => Promise<AskReply>
    finish: () => void
    stopped: () => boolean
  } {
    let finish = (): void => undefined
    let signal: AbortSignal | undefined
    return {
      work: (_steps, given) => {
        signal = given
        return new Promise<AskReply>((resolve, reject) => {
          finish = () => resolve(answer)
          given?.addEventListener('abort', () => reject(new Error('stopped')))
        })
      },
      finish: () => finish(),
      stopped: () => signal?.aborted ?? false,
    }
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it('goes on after the connection closes, and keeps the answer for the device to collect', async () => {
    vi.useFakeTimers()
    const progress = new AskProgress()
    const gone = new AbortController()
    const { work, finish, stopped } = waiting()
    const running = progress.outlast('ticket-1', gone.signal, work)

    gone.abort()
    await vi.advanceTimersByTimeAsync(GONE_MS / 2)
    // Back from the background: asking after it keeps it going.
    expect(progress.seen('ticket-1')).toMatchObject({ known: true, outcome: null })
    await vi.advanceTimersByTimeAsync(GONE_MS / 2 + 10_000)
    expect(stopped()).toBe(false)

    finish()
    await running
    expect(progress.seen('ticket-1').outcome).toEqual({ answer })
  })

  it('stops once the device has not asked after it for a while', async () => {
    vi.useFakeTimers()
    const progress = new AskProgress()
    const gone = new AbortController()
    const { work, stopped } = waiting()
    const running = progress.outlast('ticket-2', gone.signal, work)
    running.catch(() => undefined)

    gone.abort()
    await vi.advanceTimersByTimeAsync(GONE_MS + 10_000)
    expect(stopped()).toBe(true)
    await expect(running).rejects.toThrow('stopped')
    expect(progress.seen('ticket-2').outcome).toEqual({ failed: expect.any(Error) })
  })

  it('stops at once when Stop is pressed, connection or not', () => {
    const progress = new AskProgress()
    const { work, stopped } = waiting()
    progress.outlast('ticket-3', new AbortController().signal, work).catch(() => undefined)
    progress.stop('ticket-3')
    expect(stopped()).toBe(true)
  })

  it('stops with the connection when there is no ticket to collect it by', () => {
    const progress = new AskProgress()
    const gone = new AbortController()
    const { work, stopped } = waiting()
    progress.outlast(undefined, gone.signal, work).catch(() => undefined)
    gone.abort()
    expect(stopped()).toBe(true)
  })

  it('says it does not know a ticket it never saw', () => {
    expect(new AskProgress().seen('nobody-asked')).toEqual({
      steps: [],
      thought: null,
      known: false,
      outcome: null,
    })
  })
})
