import { Serial, within } from "./serial.js"

export type Storage = {
  get(key: string): Promise<unknown>
  set(key: string, value: any): Promise<void>
}

export class JsonStore<T> {
  constructor(
    protected storage: Storage,
    protected key: string,
  ) {}

  // A project can have several plugin instances at once, each with its own stores: they take turns on one key, or a
  // change made by one is written over by another that read before it.
  protected exclusive<R>(run: () => Promise<R>): Promise<R> {
    return globalState(`serial:${this.key}`, () => new Serial()).run(run)
  }

  /** What was last handed to storage for this key, and how many writes of it have not come back. */
  private get written() {
    return globalState(`writes:${this.key}`, () => ({ out: 0, latest: undefined as unknown, count: 0 }))
  }

  protected async readRaw() {
    const written = this.written
    // A write that has not come back may not be in storage yet.
    if (written.out) return structuredClone(written.latest) as T | undefined
    return (await within(this.storage.get(this.key), "Reading the board's storage")) as T | undefined
  }

  protected persist(value: T): Promise<void> {
    const written = this.written
    written.latest = value
    written.out++
    // Counted, because a store may hand over the same object again, changed.
    const mine = (written.count = (written.count ?? 0) + 1)
    const write = this.storage.set(this.key, value).finally(() => written.out--)
    return within(write, "Writing the board's storage").catch((error) => {
      // A write cannot be taken back: one that lands late may be on top of a newer one, which is then written again, in
      // turn with the other changes. Until then readers get the newer one from memory.
      written.out++
      void write
        .then(() => (written.count === mine ? undefined : this.exclusive(() => this.persist(written.latest as T))))
        .catch(() => undefined)
        .finally(() => written.out--)
      if (!/did not answer/.test(error?.message)) throw error
      throw new Error(`${error.message} The change may have been saved all the same: check before you try again.`)
    })
  }
}

export const globalState = <T>(name: string, init: () => T): T => {
  const key = Symbol.for(`the-board.${name}`)
  const holder = globalThis as unknown as Record<symbol, T | undefined>
  return (holder[key] ??= init())
}
