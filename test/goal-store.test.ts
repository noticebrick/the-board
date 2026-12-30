import { describe, expect, test } from "bun:test"
import { CLAIM_MS, GoalStore, viewOf, type StoredGoal } from "../src/goal-store.ts"

let keys = 0
function stores() {
  const data = new Map<string, string>()
  const storage = {
    get: async (key: string) => (data.has(key) ? JSON.parse(data.get(key)!) : undefined),
    set: async (key: string, value: unknown) => void data.set(key, JSON.stringify(value)),
  }
  const key = `goals/test-${++keys}-${Date.now()}`
  // As two plugin instances of one project have them.
  return [new GoalStore(storage, key), new GoalStore(storage, key)] as const
}

const goal = (id: string, extra: Partial<StoredGoal> = {}): StoredGoal => ({
  id,
  title: "A goal",
  text: "Do it",
  status: "running",
  steps: [],
  notes: [],
  version: 0,
  agents: {},
  marks: {},
  directory: "/p",
  sessions: [],
  claims: {},
  asks: {},
  createdAt: 1,
  updatedAt: 1,
  ...extra,
})

const wanted = () => true

describe("claims", () => {
  test("go to one of two instances that try at once", async () => {
    const [a, b] = stores()
    await a.add(goal("g"))
    const got = await Promise.all([a.claim("g", "startWorker:s", wanted), b.claim("g", "startWorker:s", wanted)])
    expect(got.filter(Boolean)).toHaveLength(1)
  })

  test("are free again after two minutes without a result, and at once when released", async () => {
    const [a, b] = stores()
    await a.add(goal("g"))
    expect(await a.claim("g", "k", wanted, 1_000)).toBe(true)
    expect(await b.claim("g", "k", wanted, 1_000 + CLAIM_MS - 1)).toBe(false)
    expect(await b.claim("g", "k", wanted, 1_000 + CLAIM_MS)).toBe(true)
    await b.release("g", "k")
    expect(await a.claim("g", "k", wanted)).toBe(true)
  })

  test("are refused for what the goal as it is now no longer asks for", async () => {
    const [a, b] = stores()
    await a.add(goal("g"))
    await b.update("g", (g) => void (g.status = "cancelled"))
    expect(await a.claim("g", "k", (g) => g.status === "running")).toBe(false)
  })

  test("count the failures of an action and keep it claimed", async () => {
    const [a] = stores()
    await a.add(goal("g"))
    await a.claim("g", "k", wanted)
    expect(await a.failed("g", "k")).toBe(1)
    expect(await a.claim("g", "k", wanted)).toBe(false)
    expect(await a.claim("g", "k", wanted, Date.now() + CLAIM_MS)).toBe(true)
    expect(await a.failed("g", "k")).toBe(2)
  })
})

describe("goals", () => {
  test("are changed by both instances without losing either change", async () => {
    const [a, b] = stores()
    await a.add(goal("g"))
    await Promise.all([a.update("g", (g) => void g.notes.push({ id: "1", at: 1, text: "one" })), b.update("g", (g) => void g.notes.push({ id: "2", at: 2, text: "two" }))])
    expect((await a.get("g")).notes.map((n) => n.text).toSorted()).toEqual(["one", "two"])
  })

  test("know what a session does in them", async () => {
    const [a] = stores()
    await a.add(goal("old", { status: "done", coordinator: "s", createdAt: 9 }))
    await a.add(goal("g", { coordinator: "boss", sessions: ["boss", "w", "r", "gone"], steps: [{ id: "x", title: "X", brief: "b", role: "Worker", after: [], review: true, state: "reviewing", attempts: 1, rounds: 0, worker: "w", reviewer: "r" }] }))
    expect(await a.memberOf("boss")).toMatchObject({ role: "coordinator" })
    expect(await a.memberOf("w")).toMatchObject({ role: "worker", step: "x" })
    expect(await a.memberOf("r")).toMatchObject({ role: "reviewer", step: "x" })
    expect(await a.memberOf("gone")).toMatchObject({ role: "former" })
    expect(await a.memberOf("s")).toMatchObject({ role: "coordinator", goal: { id: "old" } })
    expect(await a.memberOf("stranger")).toBeUndefined()
  })

  test("show the board nothing of what the engine keeps for itself", () => {
    const view = viewOf(goal("g", { coordinator: "boss", budget: 2, approved: true, claims: { k: { at: 1, by: "x", failures: 0 } } }), { spent: 1, unpriced: false }, { boss: "Alma", other: "Theo" })
    expect(Object.keys(view).toSorted()).toEqual(["budget", "coordinator", "createdAt", "id", "names", "notes", "spent", "status", "steps", "text", "title", "unpriced", "updatedAt"])
    expect(view.names).toEqual({ boss: "Alma" })
  })

  test("keep only the newest finished ones", async () => {
    const [a] = stores()
    for (let i = 0; i < 33; i++) await a.add(goal(`g${i}`, { status: "done", updatedAt: i }))
    await a.add(goal("live"))
    const ids = (await a.list()).map((g) => g.id)
    expect(ids).toHaveLength(31)
    expect(ids).not.toContain("g0")
    expect(ids).toContain("live")
  })
})
