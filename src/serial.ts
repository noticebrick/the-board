const STALL_MS = 10_000

export class Serial {
  private tail: Promise<void> = Promise.resolve()

  /** `stallMs` is how long one piece of work may hold the others back. */
  constructor(private stallMs = STALL_MS) {}

  run<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.tail
    let release!: () => void
    this.tail = new Promise<void>((resolve) => (release = resolve))
    return previous.then(() => {
      const timer = setTimeout(release, this.stallMs)
      timer.unref?.()
      return Promise.resolve()
        .then(work)
        .finally(() => {
          clearTimeout(timer)
          release()
        })
    })
  }
}
