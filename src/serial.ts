const CALL_MS = 30_000

/** The answer of a call that may never come: after `ms` it is an error, and a later answer goes nowhere. */
export const within = <T>(call: Promise<T>, what: string, ms = CALL_MS) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} did not answer in ${ms / 1000} seconds.`)), ms)
    timer.unref?.()
    void call.then(resolve, reject).finally(() => clearTimeout(timer))
  })

export class Serial {
  private tail: Promise<void> = Promise.resolve()

  /**
   * The next piece of work waits until this one has settled. Work that reads and then writes must not overlap, so it puts a
   * limit on each call it waits for (see `within`). `stallMs` is for work that may overlap after that long.
   */
  constructor(private stallMs?: number) {}

  run<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.tail
    let release!: () => void
    this.tail = new Promise<void>((resolve) => (release = resolve))
    return previous.then(() => {
      const timer = this.stallMs === undefined ? undefined : setTimeout(release, this.stallMs)
      timer?.unref?.()
      return Promise.resolve()
        .then(work)
        .finally(() => {
          clearTimeout(timer)
          release()
        })
    })
  }
}
