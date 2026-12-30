import { describe, expect, test } from "bun:test"
import { ActivityLog, diffActivity, type Observed } from "../src/activity.ts"
import { activityLoader } from "../src/activity-client.ts"
import { createRecorder } from "../src/recorder.ts"

const board = (over: Partial<Observed> = {}): Observed => ({ tasks: [], entries: [], questions: [], names: { s: "Alma" }, jobs: [], recent: [], ...over })
const task = (status: "working" | "in_review", updatedAt = 5) => ({ id: "a", title: "Fix it", status, parent: null, note: "", sessionID: "s", archived: false, createdAt: 5, updatedAt })
const entry = (state: "waiting_review" | "waiting_ci") => ({ url: "https://github.com/o/r/pull/3", pr: 3, task: "a", title: "Fix", state, note: "", sessionID: "s", updatedAt: 6 })
const result = (over: object = {}) => ({ id: "q1", description: "Run tests", sessionID: "s", exitCode: 0, timedOut: false, cancelled: false, overBudget: false, finishedAt: 9, ...over })
const question = (status: "pending" | "answered") => ({ id: "x", sessionID: "s", agent: "Alma", branch: null, question: "Which?", context: "", options: [], status, answer: null, askedAt: 7, answeredAt: status === "pending" ? null : 8, thinking: false, delivered: false, thread: [] })

describe("diffActivity", () => {
  const texts = (before: Observed, after: Observed, ended = {}) => diffActivity(diffActivity(undefined, before, {}, 1).seen, after, ended, 10).items.map((i) => i.text)

  test("the first reading of a project tells nothing", () => {
    expect(diffActivity(undefined, board({ tasks: [task("working")], recent: [result()] }), {}, 2).items).toEqual([])
  })

  test("an agent starts before what it did first", () => {
    const seen = diffActivity(undefined, board({ names: {} }), {}, 1).seen
    const items = diffActivity(seen, board({ tasks: [task("working")] }), {}, 100).items
    expect(items.map((i) => [i.text.split(" ")[0], i.at])).toEqual([["Started", 4], ["Created", 5]])
  })

  test("agents, tasks, PRs and questions", () => {
    expect(texts(board({ names: {} }), board())).toEqual(["Started"])
    expect(texts(board(), board({ tasks: [task("working")] }))).toEqual(['Created task "Fix it" (Working)'])
    expect(texts(board({ tasks: [task("working")] }), board({ tasks: [task("in_review")] }))).toEqual(['"Fix it" is now In review'])
    expect(texts(board(), board({ entries: [entry("waiting_review")] }))).toEqual(["Added PR #3: Fix"])
    expect(texts(board({ entries: [entry("waiting_review")] }), board({ entries: [entry("waiting_ci")] }))[0]).toStartWith("PR #3 is now ")
    expect(texts(board({ entries: [entry("waiting_ci")] }), board(), { [entry("waiting_ci").url]: "MERGED" })).toEqual(["PR #3 merged: Fix"])
    expect(texts(board({ entries: [entry("waiting_ci")] }), board())).toEqual(["PR #3 removed from the board: Fix"])
    expect(texts(board(), board({ questions: [question("pending")] }))).toEqual(['Asked "Which?"'])
    expect(texts(board({ questions: [question("pending")] }), board({ questions: [question("answered")] }))).toEqual(['Question answered: "Which?"'])
  })

  test("commands: started, finished, failed, and cancelled while waiting", () => {
    const job = (state: "queued" | "running") => ({ id: "q1", state, description: "Run tests", sessionID: "s", startedAt: state === "running" ? 8 : null })
    expect(texts(board(), board({ jobs: [job("queued")] }))).toEqual([])
    expect(texts(board({ jobs: [job("queued")] }), board({ jobs: [job("running")] }))).toEqual(['Started "Run tests"'])
    expect(texts(board({ jobs: [job("running")] }), board({ recent: [result()] }))).toEqual(['Finished "Run tests"'])
    expect(texts(board(), board({ recent: [result({ exitCode: 2 })] }))).toEqual(['"Run tests" failed (exit 2)'])
    expect(texts(board({ jobs: [job("queued")] }), board())).toEqual(['Cancelled "Run tests"'])
    expect(texts(board({ recent: [result()] }), board({ recent: [result()] }))).toEqual([])
  })
})

const memory = () => {
  const data = new Map<string, unknown>()
  let writes = 0
  return { data, writes: () => writes, get: async (key: string) => data.get(key), set: async (key: string, value: unknown) => void (writes++, data.set(key, structuredClone(value))) }
}
const unique = () => `test/${Math.random()}`

describe("ActivityLog", () => {
  const item = (at: number) => ({ at, agent: null, kind: "agent" as const, text: `n${at}` })

  test("keeps the newest, newest first, and writes many changes at once", async () => {
    const storage = memory()
    const key = unique()
    const log = new ActivityLog(storage, key, { keep: 3, saveMs: 60_000 })
    for (const at of [2, 1, 4, 3, 5]) await log.record(item(at))
    expect((await log.list()).map((i) => i.text)).toEqual(["n5", "n4", "n3"])
    expect(storage.writes()).toBe(0)
    await log.flush()
    expect(storage.writes()).toBe(1)
    expect((storage.data.get(key) as { items: unknown[] }).items).toHaveLength(3)
  })

  test("two instances of a project tell a change once", async () => {
    const storage = memory()
    const key = unique()
    const [a, b] = [new ActivityLog(storage, key), new ActivityLog(storage, key)]
    await a.observe(async () => board())
    const changed = board({ tasks: [task("working")] })
    await Promise.all([a.observe(async () => changed), b.observe(async () => changed)])
    expect(await b.list()).toHaveLength(1)
    await a.flush()
  })
})

describe("recorder", () => {
  const setup = (willWake = false) => {
    const log = new ActivityLog(memory(), unique())
    const recorder = createRecorder({ projectID: unique(), log, read: async () => board(), willWake: () => willWake, sessionTimes: async () => ({ busy: 1, idle: 2 }), changed: () => {}, settleMs: 1 })
    return { recorder, log }
  }

  test("records an agent that stopped, and not one that will be woken", async () => {
    const { recorder, log } = setup()
    await recorder.stopped({ id: unique(), sessionID: "s", how: "failed", detail: "no model" })
    await recorder.stopped({ id: unique(), sessionID: "other", how: "failed" })
    expect((await log.list()).map((i) => [i.agent, i.text])).toEqual([["Alma", "Failed: no model"]])
    recorder.dispose()
    const woken = setup(true)
    await woken.recorder.stopped({ id: unique(), sessionID: "s", how: "finished" })
    expect(await woken.log.list()).toEqual([])
    woken.recorder.dispose()
  })
})

test("the feed is sent again only when it changed", async () => {
  const asked: (string | undefined)[] = []
  let hash = "1"
  const load = activityLoader(
    async ({ have }) => (asked.push(have), have === hash ? { hash } : { hash, items: [{ id: hash, at: 1, agent: null, kind: "agent", text: "x" }] }),
    () => "/p",
  )
  const first = await load()
  expect(await load()).toBe(first)
  hash = "2"
  expect((await load())[0]!.id).toBe("2")
  expect(asked).toEqual([undefined, "1", "1"])
})
