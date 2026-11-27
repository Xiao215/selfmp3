/**
 * At most `size` of something at once, the rest waiting their turn in order.
 * A wait given up (`stop`) leaves the queue.
 *
 * For work that is cheap to queue and expensive to run side by side: a server
 * working for several libraries analyses one song at a time across all of them
 * (docs/features/shared-server.md), where each library alone would run its own.
 */
export class Gate {
  readonly #size: number
  #running = 0
  readonly #waiting: (() => void)[] = []

  constructor(size: number) {
    if (!Number.isInteger(size) || size < 1) throw new Error('a gate lets at least one through')
    this.#size = size
  }

  /** How many are waiting for a turn. */
  get queued(): number {
    return this.#waiting.length
  }

  run<T>(work: () => Promise<T>, stop?: AbortSignal): Promise<T> {
    if (stop?.aborted) return Promise.reject(new Error('stopped while waiting'))
    // With a turn free the work starts now, not a tick later, as a call with no gate would.
    if (this.#running < this.#size) {
      this.#running++
      return this.#during(work)
    }
    return this.#enter(stop).then(() => this.#during(work))
  }

  async #during<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } finally {
      // The turn passes straight to the next in line, so `#running` holds.
      const next = this.#waiting.shift()
      if (next) next()
      else this.#running--
    }
  }

  #enter(stop: AbortSignal | undefined): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    const go = (): void => {
      stop?.removeEventListener('abort', leave)
      resolve()
    }
    const leave = (): void => {
      const at = this.#waiting.indexOf(go)
      if (at >= 0) this.#waiting.splice(at, 1)
      reject(new Error('stopped while waiting'))
    }
    this.#waiting.push(go)
    stop?.addEventListener('abort', leave, { once: true })
    return promise
  }
}
