import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test"
import { ActivityLog } from "../src/activity.ts"
import { JsonStore, type Storage } from "../src/json-store.ts"
import { NameStore } from "../src/names.ts"
import { UsageStore } from "../src/usage.ts"

beforeEach(() => void jest.useFakeTimers())
afterEach(() => void jest.useRealTimers())

const flush = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}
const pass = async (seconds: number) => {
  for (let i = 0; i < seconds; i++) {
    await flush()
    jest.advanceTimersByTime(1000)
  }
  await flush()
}
const later = (seconds: number) => new Promise<void>((resolve) => void setTimeout(resolve, seconds * 1000))
const never = () => new Promise<never>(() => {})

class List extends JsonStore<string[]> {
  add(item: string) {
    return this.exclusive(async () => this.persist([...((await this.readRaw()) ?? []), item]))
  }
  all() {
    return this.exclusive(async () => (await this.readRaw()) ?? [])
  }
  /** A turn that takes `seconds` between reading and writing, or writes nothing without an item. */
  hold(seconds: number, item?: string) {
    return this.exclusive(async () => {
      const now = (await this.readRaw()) ?? []
      await later(seconds)
      if (item) await this.persist([...now, item])
    })
  }
  private kept: string[] = []
  /** As the stores that keep what they hold do: one object, changed and written again. */
  push(item: string) {
    return this.exclusive(async () => {
      this.kept.push(item)
      await this.persist(this.kept)
    })
  }
}

let keys = 0
/** `before` runs ahead of each call, and `set` may write later than it is asked to. */
function store(before: { get?: (call: number) => Promise<unknown> | void; set?: (call: number) => Promise<unknown> | void } = {}) {
  const data = new Map<string, string>()
  const calls = { get: 0, set: 0 }
  const storage: Storage = {
    get: async (key) => {
      await before.get?.(++calls.get)
      return data.has(key) ? JSON.parse(data.get(key)!) : undefined
    },
    set: async (key, value) => {
      const text = JSON.stringify(value)
      await before.set?.(++calls.set)
      data.set(key, text)
    },
  }
  const key = `serial-test-${++keys}`
  return { list: new List(storage, key), stored: () => JSON.parse(data.get(key) ?? "[]"), storage }
}

/** How a call ended, without waiting for it. */
const watch = (work: Promise<unknown>) => {
  const seen = { done: false, error: "" }
  work.then(
    () => (seen.done = true),
    (error: Error) => Object.assign(seen, { done: true, error: error.message }),
  )
  return seen
}

describe("a store's lock", () => {
  test("a slow call holds the next change back, so neither is lost", async () => {
    const { list, stored } = store({ get: (call) => (call === 1 ? later(15) : undefined) })
    const first = watch(list.add("a"))
    const second = watch(list.add("b"))
    await pass(20)
    expect([first, second]).toEqual([{ done: true, error: "" }, { done: true, error: "" }])
    expect(stored()).toEqual(["a", "b"])
  })

  test("a read that never answers fails, writes nothing and lets the next one in", async () => {
    const { list, stored } = store({ get: (call) => (call === 1 ? never() : undefined) })
    const first = watch(list.add("a"))
    const second = watch(list.add("b"))
    await pass(40)
    expect(first.error).toContain("did not answer")
    expect(second).toEqual({ done: true, error: "" })
    expect(stored()).toEqual(["b"])
  })

  test("a write that never answers fails and lets the next one in, which keeps its change", async () => {
    const { list, stored } = store({ set: (call) => (call === 1 ? never() : undefined) })
    const first = watch(list.add("a"))
    const second = watch(list.add("b"))
    await pass(40)
    expect(first.error).toContain("did not answer")
    expect(second).toEqual({ done: true, error: "" })
    expect(stored()).toEqual(["a", "b"])
  })

  test("a write that lands late does not take the newer one's place", async () => {
    const { list, stored } = store({ set: (call) => (call === 1 ? later(60) : undefined) })
    watch(list.add("a"))
    watch(list.add("b"))
    await pass(40)
    expect(stored()).toEqual(["a", "b"])
    await pass(30)
    expect(stored()).toEqual(["a", "b"])
  })

  test("a write that never answers says that it may have been saved", async () => {
    const { list } = store({ set: (call) => (call === 1 ? later(60) : undefined) })
    const first = watch(list.add("a"))
    await pass(40)
    expect(first.error).toContain("may have been saved")
    expect(first.error).toContain("before you try again")
  })

  test("a late write is written over in turn, not beside a change that is being made", async () => {
    const { list, stored } = store({ set: (call) => (call === 1 ? later(60) : call === 3 ? later(15) : undefined) })
    watch(list.add("a"))
    watch(list.add("b"))
    await pass(50)
    watch(list.hold(20, "c"))
    await pass(40)
    expect(stored()).toEqual(["a", "b", "c"])
  })

  test("a change that comes before a late write is written over reads the newer one", async () => {
    const { list, stored } = store({ set: (call) => (call === 1 ? later(60) : undefined) })
    watch(list.add("a"))
    watch(list.add("b"))
    await pass(50)
    watch(list.hold(20))
    watch(list.add("c"))
    await pass(40)
    expect(stored()).toEqual(["a", "b", "c"])
  })

  test("a late write does not stay over a newer one of the same object", async () => {
    const { list, stored } = store({ set: (call) => (call === 1 ? later(60) : undefined) })
    watch(list.push("a"))
    watch(list.push("b"))
    await pass(70)
    expect(stored()).toEqual(["a", "b"])
  })

  test("a failing call fails its own change only", async () => {
    const { list, stored } = store({
      get: (call) => (call === 1 ? Promise.reject(new Error("no read")) : undefined),
      set: (call) => (call === 1 ? Promise.reject(new Error("no write")) : undefined),
    })
    const results = [watch(list.add("a")), watch(list.add("b")), watch(list.add("c"))]
    await pass(1)
    expect(results.map((result) => result.error)).toEqual(["no read", "no write", ""])
    expect(stored()).toEqual(["c"])
  })

  test("a session lookup that never answers does not hold its store for ever", async () => {
    const { storage } = store()
    const names = new NameStore(storage, `serial-test-${++keys}`)
    const usage = new UsageStore(storage, `serial-test-${++keys}`)
    const log = new ActivityLog(storage, `serial-test-${++keys}`)
    watch(names.assign("ses_old", async () => true))
    await pass(1)
    const hung = [watch(names.assign("ses_new", never)), watch(usage.update("ses_new", never)), watch(log.observe(never))]
    const next = [watch(names.all()), watch(usage.sessions()), watch(log.list())]
    await pass(40)
    expect(hung.map((result) => result.error.includes("did not answer"))).toEqual([true, true, true])
    expect(next).toEqual(Array(3).fill({ done: true, error: "" }))
  })
})
