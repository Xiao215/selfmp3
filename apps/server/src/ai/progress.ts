import type { AskReply, AskStep } from '@selfmp3/shared'
import type { PlannedCall, Watch, WebEvent } from './llm.js'

/**
 * What a smart answer is doing while it is asked for (docs/features/ai.md,
 * "Steps"): the stages in plain words, with the numbers they find — "349 songs
 * fit", "Choosing 25 that suit it" — so the wait says what is happening
 * rather than "Working on the answer" for everything.
 *
 * An Ask shows more (`Watch`, Xiao's A1 B1 C1, 2026-11-23): each round's calls
 * as the model plans them, waiting until they run, so the list says what is
 * still to come; the stages a call goes through and the web searches and
 * pages it reads, under it while it runs; and the model's latest thought.
 * A call's own stages are parts of its step, never steps of their own.
 *
 * The answer itself still comes back as one response. The device names its
 * request with a ticket and asks after it while it waits; the steps are kept
 * here for a few minutes, in memory only.
 *
 * An Ask also outlasts its connection (`outlast`): a phone sent to the
 * background for a moment loses it, though nobody stopped asking. The work
 * goes on for a while without the device, and what it comes to is kept under
 * the ticket for the device to collect when it is back.
 */

/**
 * Told as an answer moves from one stage to the next, and, for an Ask, how
 * its model call goes (`Watch`: planned calls, thoughts, web reads).
 */
export interface Steps extends Required<Watch> {
  /** A new stage begins; the one before it is done. */
  begin(doing: string): void
  /**
   * The stage running now says how far it has got ("525 of 1,112"): its own line
   * changes rather than a new one being added, so a long count stays one step.
   */
  update(doing: string): void
  /** The stage running now is done, saying what it found when there is something to say. */
  done(said?: string): void
}

/** A step as kept here: a stage, or a planned call (`call`, its id). */
interface Row {
  text: string
  state: 'waiting' | 'running' | 'done'
  parts: { text: string; done: boolean; web?: string }[]
  readonly call?: string
  /** Its words once done, when they differ ("Looked again"). */
  readonly then?: string
  /** What its last stage found, said after its name once it is done. */
  said?: string
}

const nothing = (): void => undefined

/** For an answer nobody is watching. */
export const NO_STEPS: Steps = {
  begin: nothing,
  update: nothing,
  done: nothing,
  planned: nothing,
  running: nothing,
  ran: nothing,
  again: nothing,
  thought: nothing,
  web: nothing,
}

/** What an Ask came to: its answer, or what stopped it (an error, as thrown). */
type Outcome = { readonly answer: AskReply } | { readonly failed: unknown }

/** An Ask as the device sees it when it asks after the ticket. */
export interface Seen {
  readonly steps: readonly AskStep[]
  readonly thought: string | null
  /** False for a ticket this server has not seen, or let go of. */
  readonly known: boolean
  readonly outcome: Outcome | null
}

const KEPT_MS = 5 * 60_000
const MAX_TICKETS = 200
/**
 * How long an Ask goes on once the device's connection has closed, unless the
 * device asks after it meanwhile: long enough to switch apps and come back,
 * not so long that a phone put away keeps the model busy for nobody.
 */
export const GONE_MS = 60_000
const GONE_CHECK_MS = 5_000

interface Entry {
  rows: Row[]
  thought: string | null
  /** When it last changed, for letting it go. */
  at: number
  /** When the device last asked after it. */
  lookedAt: number
  outcome: Outcome | null
  /** Stops the work, when it is an Ask that outlasts its connection. */
  stop: AbortController | null
}

export class AskProgress {
  readonly #tickets = new Map<string, Entry>()

  /** The steps of the request this ticket names, kept as it runs. */
  track(ticket: string | undefined): Steps {
    if (!ticket) return NO_STEPS
    return this.#stepsOf(this.#open(ticket))
  }

  /**
   * `work`, which goes on when `gone` says the device's connection closed:
   * for as long as the device asks after the ticket within `GONE_MS`, and its
   * outcome kept for the device to collect (`seen`). Without a ticket nobody
   * can collect it, so it stops with the connection, as any other request.
   */
  outlast(
    ticket: string | undefined,
    gone: AbortSignal | undefined,
    work: (steps: Steps, signal: AbortSignal | undefined) => Promise<AskReply>,
  ): Promise<AskReply> {
    if (!ticket) return work(NO_STEPS, gone)
    const entry = this.#open(ticket)
    const stop = new AbortController()
    entry.stop = stop
    const left = (): void => {
      if (entry.outcome) return
      entry.lookedAt = Date.now()
      const check = setInterval(() => {
        if (entry.outcome || stop.signal.aborted) clearInterval(check)
        else if (Date.now() - entry.lookedAt > GONE_MS) {
          clearInterval(check)
          stop.abort()
        }
      }, GONE_CHECK_MS)
      check.unref?.()
    }
    if (gone?.aborted) left()
    else gone?.addEventListener('abort', left, { once: true })
    const running = work(this.#stepsOf(entry), stop.signal)
    running.then(
      answer => this.#settle(entry, { answer }),
      (caught: unknown) => this.#settle(entry, { failed: caught }),
    )
    return running
  }

  /** Stop pressed: the Ask this ticket names asks the model no more. */
  stop(ticket: string): void {
    this.#tickets.get(ticket)?.stop?.abort()
  }

  /** How the Ask this ticket names is going, or what it came to; asking keeps it going. */
  seen(ticket: string): Seen {
    const entry = this.#tickets.get(ticket)
    if (!entry) return { steps: [], thought: null, known: false, outcome: null }
    entry.lookedAt = Date.now()
    return {
      steps: entry.rows.map(stepOf),
      thought: entry.outcome ? null : entry.thought,
      known: true,
      outcome: entry.outcome,
    }
  }

  #open(ticket: string): Entry {
    this.#sweep()
    const now = Date.now()
    const entry: Entry = {
      rows: [],
      thought: null,
      at: now,
      lookedAt: now,
      outcome: null,
      stop: null,
    }
    this.#tickets.set(ticket, entry)
    return entry
  }

  #settle(entry: Entry, outcome: Outcome): void {
    // What was planned and never ran (calls after the one that answered) goes; the rest is done.
    entry.rows = entry.rows.filter(row => row.state !== 'waiting')
    for (const row of entry.rows) if (row.state === 'running') finish(row)
    entry.outcome = outcome
    entry.at = Date.now()
    entry.stop = null
  }

  #stepsOf(entry: Entry): Steps {
    const touched = (): void => {
      entry.at = Date.now()
    }
    // The planned call running now: a stage begun meanwhile is one of its parts.
    const calling = (): Row | undefined =>
      entry.rows.find(row => row.call !== undefined && row.state === 'running')
    // The latest of that id: an endpoint may number each round's calls from the start again.
    const callRow = (id: string): Row | undefined => entry.rows.findLast(row => row.call === id)
    // The stage running now, outside any call.
    const finishStage = (said?: string): void => {
      const last = entry.rows.findLast(row => row.call === undefined && row.state === 'running')
      if (last) finish(last, said)
    }
    const finishPart = (row: Row, said?: string): void => {
      const last = row.parts.findLast(part => !part.done && part.web === undefined)
      if (last) {
        last.done = true
        if (said !== undefined) last.text = said
      }
      if (said !== undefined) row.said = said
    }
    return {
      begin: doing => {
        const call = calling()
        if (call) {
          finishPart(call)
          call.parts.push({ text: doing, done: false })
        } else {
          finishStage()
          entry.rows.push({ text: doing, state: 'running', parts: [] })
        }
        touched()
      },
      update: doing => {
        const call = calling()
        const last = call
          ? call.parts.findLast(part => !part.done && part.web === undefined)
          : entry.rows.at(-1)
        if (call && last) last.text = doing
        else if (call) call.parts.push({ text: doing, done: false })
        else if (entry.rows.at(-1)?.state === 'running' && entry.rows.at(-1)?.call === undefined)
          entry.rows.at(-1)!.text = doing
        else entry.rows.push({ text: doing, state: 'running', parts: [] })
        touched()
      },
      done: said => {
        const call = calling()
        if (call) finishPart(call, said)
        else finishStage(said)
        touched()
      },
      planned: (calls: readonly PlannedCall[]) => {
        finishStage()
        for (const { id, text } of calls)
          entry.rows.push({ text, state: 'waiting', parts: [], call: id })
        touched()
      },
      running: id => {
        const row = callRow(id)
        if (row) row.state = 'running'
        touched()
      },
      ran: (id, failed) => {
        const row = callRow(id)
        // A call that failed goes back to the model, which plans it again if it still wants it.
        if (row && failed) entry.rows.splice(entry.rows.indexOf(row), 1)
        else if (row) finish(row)
        touched()
      },
      again: () => {
        // What it planned before and did not run, it plans afresh if it still wants it.
        entry.rows = entry.rows.filter(row => row.state !== 'waiting')
        // A thought belongs to its round: the next one thinks afresh.
        entry.thought = null
        finishStage()
        entry.rows.push({
          text: 'Looking at what came back',
          then: 'Looked again',
          state: 'running',
          parts: [],
        })
        touched()
      },
      thought: text => {
        entry.thought = text
        touched()
      },
      web: (event: WebEvent) => {
        const row = calling() ?? entry.rows.findLast(each => each.state === 'running')
        if (!row) return
        const part = row.parts.find(each => each.web === event.id)
        if (part) part.done = event.state !== 'running'
        else if (event.what) {
          row.parts.push({
            text: event.kind === 'search' ? `“${event.what}”` : siteOf(event.what),
            done: event.state !== 'running',
            web: event.id,
          })
        }
        touched()
      },
    }
  }

  #sweep(): void {
    const now = Date.now()
    for (const [ticket, entry] of this.#tickets) {
      if (now - entry.at > KEPT_MS) this.#tickets.delete(ticket)
    }
    while (this.#tickets.size > MAX_TICKETS) {
      const oldest = this.#tickets.keys().next().value
      if (oldest === undefined) break
      this.#tickets.delete(oldest)
    }
  }
}

/** A step done: its parts with it, its name with what it found after it. */
function finish(row: Row, said?: string): void {
  row.state = 'done'
  for (const part of row.parts) part.done = true
  if (said !== undefined) row.said = said
}

/** What the device is told of a step. */
function stepOf(row: Row): AskStep {
  const done = row.state === 'done'
  if (!done) {
    // One stage only says again what the call's own name says; two or more show how far it is.
    const stages = row.parts.filter(part => part.web === undefined).length
    return {
      text: row.text,
      done: false,
      waiting: row.state === 'waiting',
      parts: row.parts
        .filter(part => part.web !== undefined || stages >= 2)
        .map(({ text, done: partDone }) => ({ text, done: partDone })),
    }
  }
  const pages = row.parts.filter(part => part.web !== undefined)
  // A stage outside any call is said by what it found; a call by its name, then that.
  const found =
    row.call === undefined
      ? null
      : (row.said ??
        (pages.length > 0
          ? webTally(pages.filter(part => part.text.startsWith('“')).length, pages.length)
          : null))
  const text =
    row.call === undefined
      ? (row.said ?? row.then ?? row.text)
      : found
        ? `${row.text} · ${found}`
        : row.text
  return { text, done: true, waiting: false, parts: [] }
}

/** "1 search, 2 pages". */
function webTally(searches: number, all: number): string {
  const pages = all - searches
  const said = [
    searches > 0 ? `${searches} ${searches === 1 ? 'search' : 'searches'}` : null,
    pages > 0 ? `${pages} ${pages === 1 ? 'page' : 'pages'}` : null,
  ]
  return said.filter(Boolean).join(', ')
}

/** A page by its site, the way a person names it: "natalie.mu". */
function siteOf(address: string): string {
  try {
    return new URL(address).hostname.replace(/^www\./, '')
  } catch {
    return address
  }
}
