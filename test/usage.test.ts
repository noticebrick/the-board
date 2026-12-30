import { describe, expect, test } from "bun:test"
import { TaskStore, type Task } from "../src/tasks.ts"
import { activeTask, compactSpend, readingOf, spendParts, taskKey, UsageStore, type Reading } from "../src/usage.ts"
import { trackUsage } from "../src/usage-tracker.ts"

const memory = () => {
  const data = new Map<string, unknown>()
  let writes = 0
  return {
    data,
    writes: () => writes,
    get: async (key: string) => structuredClone(data.get(key)),
    set: async (key: string, value: unknown) => {
      writes++
      data.set(key, structuredClone(value))
    },
  }
}
const reading = (input: number, output: number, cost = 0, cacheRead = 0, cacheWrite = 0): Reading => ({ input, output, cacheRead, cacheWrite, cost })
const task = (id: string, status: Task["status"], sessionID = "a", createdAt = 1): Task => ({ id, title: id, status, parent: null, note: "", sessionID, archived: false, createdAt, updatedAt: 1 })
const see = (store: UsageStore, session: string, value: Reading, extra: { root?: string; task?: string | null; created?: number } = {}) =>
  store.update(session, async () => ({ root: extra.root ?? session, created: extra.created ?? 2000, reading: value, task: extra.task ?? null }))

describe("usage store", () => {
  const open = (storage = memory()) => new UsageStore(storage, "u", { delayMs: 60_000, now: () => 1000 })

  test("a reading seen twice adds nothing, and a later one adds the difference", async () => {
    const store = open()
    await see(store, "a", reading(100, 10, 0.5, 30, 4))
    await see(store, "a", reading(100, 10, 0.5, 30, 4))
    await see(store, "a", reading(150, 15, 0.75, 40, 4))
    const { total, agents } = await store.report([])
    expect(total).toEqual({ input: 150, output: 15, cacheRead: 40, cacheWrite: 4, cost: 0.75, unpriced: 0 })
    expect(agents.a).toEqual(total)
  })

  test("after a restart only what is new is added", async () => {
    const storage = memory()
    const first = open(storage)
    await see(first, "a", reading(100, 10, 1))
    await first.flush()
    const second = open(storage)
    await see(second, "a", reading(100, 10, 1))
    await see(second, "a", reading(130, 13, 1.5))
    expect((await second.report([])).total).toMatchObject({ input: 130, output: 13, cost: 1.5 })
  })

  test("writes are batched", async () => {
    const storage = memory()
    const store = open(storage)
    for (let i = 1; i <= 20; i++) await see(store, "a", reading(i, i))
    expect(storage.writes()).toBe(0)
    await store.flush()
    await store.flush()
    expect(storage.writes()).toBe(1)
  })

  test("a subagent counts for its main agent, and tasks get what was used while they were worked on", async () => {
    const store = open()
    const demo = task("demo", "working")
    await see(store, "a", reading(10, 1, 0.1), { task: taskKey(demo) })
    await see(store, "child", reading(20, 2, 0.2), { root: "a", task: taskKey(demo) })
    await see(store, "a", reading(15, 1, 0.1))
    const spend = await store.report([demo])
    expect(spend.agents.a).toMatchObject({ input: 35, output: 3 })
    expect(spend.tasks.demo).toMatchObject({ input: 30, output: 3 })
    expect(spend.untied).toMatchObject({ input: 5, output: 0 })
    // A new task under an old id starts with nothing.
    expect((await store.report([task("demo", "working", "a", 2)])).tasks).toEqual({})
  })

  test("what a session used before counting began is tied to no task", async () => {
    const store = open()
    await see(store, "old", reading(500, 5), { created: 10, task: "demo@1" })
    await see(store, "old", reading(600, 6), { created: 10, task: "demo@1" })
    const spend = await store.report([task("demo", "working", "old")])
    expect(spend.untied.input).toBe(500)
    expect(spend.tasks.demo!.input).toBe(100)
  })

  test("a cost OpenCode does not report is unknown, not zero", async () => {
    const store = open()
    await see(store, "a", reading(1000, 200))
    let { total } = await store.report([])
    expect(total.unpriced).toBe(1200)
    expect(compactSpend(total)).toBe("1.2k  $?")
    expect(spendParts(total).at(-1)).toBe("cost unknown")
    await see(store, "a", reading(2000, 400, 3.4))
    total = (await store.report([])).total
    expect(compactSpend(total)).toBe("2.4k  $3.40+?")
  })
})

test("the task is the agent's only one in working or verifying", () => {
  const all = [task("a", "working"), task("b", "pending"), task("c", "working", "other")]
  expect(activeTask(all, "a")).toBe("a@1")
  expect(activeTask([...all, task("d", "verifying")], "a")).toBeNull()
  expect(activeTask(all, "nobody")).toBeNull()
})

test("reasoning is output, and amounts are short", () => {
  expect(readingOf({ cost: 1, tokens: { input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } } })).toEqual(reading(1, 5, 1, 4, 5))
  const of = (input: number, cost: number) => compactSpend({ input, output: 0, cacheRead: 0, cacheWrite: 0, cost, unpriced: 0 })
  expect([of(950, 0.001), of(12_345, 12), of(999_600, 0), of(1_240_000, 3.4)]).toEqual(["950  <$0.01", "12k  $12.00", "1.0M  $0.00", "1.2M  $3.40"])
})

test("the tracker counts this project's sessions from the usage events", async () => {
  const sessions: Record<string, object> = {
    root: { projectID: "p-usage", cost: 0, tokens: { input: 10, output: 1 }, time: { created: Date.now() + 1000 } },
    child: { projectID: "p-usage", parentID: "root", cost: 0.5, tokens: { input: 20, output: 2 }, time: { created: Date.now() + 1000 } },
    elsewhere: { projectID: "other", cost: 9, tokens: { input: 999 }, time: { created: 0 } },
  }
  const storage = memory()
  const tasks = new TaskStore(storage, "t")
  await tasks.upsert({ id: "demo", title: "Demo", status: "working" }, "root")
  const ctx = {
    storage,
    session: { get: async ({ sessionID }: { sessionID: string }) => sessions[sessionID] },
    event: {
      async *subscribe() {
        for (const sessionID of ["root", "child", "elsewhere", "root"]) yield { data: { sessionID } }
      },
    },
  }
  const tracker = trackUsage({ ctx: ctx as never, projectID: "p-usage", tasks, named: async () => [], sessionInfo: async (id) => sessions[id] as never })
  await new Promise((resolve) => setTimeout(resolve, 100))
  const answer = await tracker.answer(undefined)
  expect(answer.data!.total).toMatchObject({ input: 30, output: 3, cost: 0.5 })
  expect(Object.keys(answer.data!.agents)).toEqual(["root"])
  expect(answer.data!.tasks.demo).toMatchObject({ input: 30 })
  expect(await tracker.answer(answer.hash)).toEqual({ hash: answer.hash })
  tracker.stop()
})
