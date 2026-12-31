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
    return globalState(`writes:${this.key}`, () => ({ out: 0, latest: undefined as unknown }))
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
    const write = this.storage.set(this.key, value).finally(() => written.out--)
    return within(write, "Writing the board's storage").catch((error) => {
      // A write cannot be taken back: one that lands late may be on top of a newer one, which is then written again.
      void write.then(() => (written.latest === value ? undefined : this.persist(written.latest as T))).catch(() => undefined)
      throw error
    })
  }
}

export const globalState = <T>(name: string, init: () => T): T => {
  const key = Symbol.for(`the-board.${name}`)
  const holder = globalThis as unknown as Record<symbol, T | undefined>
  return (holder[key] ??= init())
}
