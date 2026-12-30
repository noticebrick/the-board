import { Serial } from "./serial.js"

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

  protected readRaw() {
    return this.storage.get(this.key) as Promise<T | undefined>
  }

  protected persist(value: T) {
    return this.storage.set(this.key, value)
  }
}

export const globalState = <T>(name: string, init: () => T): T => {
  const key = Symbol.for(`the-board.${name}`)
  const holder = globalThis as unknown as Record<symbol, T | undefined>
  return (holder[key] ??= init())
}
