import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ActivityLog, diffActivity, type Observed } from "../src/activity.ts"
import { activityLoader } from "../src/activity-client.ts"
import type { AgentInfo } from "../src/agents.ts"
import { CommandQueue } from "../src/queue.ts"
import { createRecorder } from "../src/recorder.ts"
import { stuckReason, type Run } from "../src/stuck.ts"
import { hasHelp, rememberSubagent } from "../src/subagents.ts"
import { countsOf } from "../src/sync.ts"

const MINUTE = 60_000
const NOW = 1_000_000_000

describe("stuckReason", () => {
  const agent = (over: Partial<AgentInfo> = {}) => ({ busy: false, running: 0, lastActive: NOW - 20 * MINUTE, tasks: [{ id: "a", title: "Fix it", status: "working" as const }], ...over })
  const run = (at: number, over: Partial<Run> = {}): Run => ({ command: "k", description: "Run tests", failed: true, cancelled: false, at: NOW - at * MINUTE, ...over })
  const reason = (input: Partial<Parameters<typeof stuckReason>[0]> = {}) => stuckReason({ agent: agent(), waiting: false, runs: [], now: NOW, ...input })

  test("quiet with a task that is working or verifying", () => {
    expect(reason()).toEqual({ kind: "quiet", reason: 'Quiet with unfinished task "Fix it"', since: NOW - 20 * MINUTE, key: `quiet:${NOW - 20 * MINUTE}` })
    expect(reason({ agent: agent({ tasks: [{ id: "a", title: "A", status: "verifying" }, { id: "b", title: "B", status: "working" }] }) })?.reason).toBe("Quiet with unfinished 2 tasks")
  })

  test("not quiet while it works, waits, was just active or has nothing in progress", () => {
    expect(reason({ agent: agent({ busy: true }) })).toBeUndefined()
    expect(reason({ agent: agent({ running: 1 }) })).toBeUndefined()
    expect(reason({ waiting: true })).toBeUndefined()
    expect(reason({ agent: agent({ lastActive: NOW - 14 * MINUTE }) })).toBeUndefined()
    expect(reason({ agent: agent({ lastActive: null }) })).toBeUndefined()
    expect(reason({ agent: agent({ tasks: [{ id: "a", title: "A", status: "in_review" }] }) })).toBeUndefined()
    expect(reason({ agent: agent({ lastActive: NOW - 2 * MINUTE }), quietMs: MINUTE })?.kind).toBe("quiet")
  })

  test("the same command failing three times in a row, busy or not", () => {
    const flag = reason({ agent: agent({ busy: true }), waiting: true, runs: [run(1), run(3), run(2)] })
    expect(flag).toEqual({ kind: "failing", reason: '"Run tests" failed 3 times in a row', since: NOW - 3 * MINUTE, key: `failing:${NOW - 3 * MINUTE}` })
  })

  test("a success, another command or an old streak ends it; a cancelled run does not count", () => {
    const busy = { agent: agent({ busy: true }) }
    expect(reason({ ...busy, runs: [run(1), run(2)] })).toBeUndefined()
    expect(reason({ ...busy, runs: [run(1), run(2, { failed: false }), run(3), run(4)] })).toBeUndefined()
    expect(reason({ ...busy, runs: [run(1), run(2, { command: "other" }), run(3), run(4)] })).toBeUndefined()
    expect(reason({ ...busy, runs: [run(25 * 60), run(25 * 60 + 1), run(25 * 60 + 2)] })).toBeUndefined()
    expect(reason({ ...busy, runs: [run(1), run(2, { cancelled: true }), run(3), run(4)] })?.kind).toBe("failing")
  })
})

const board = (over: Partial<Observed> = {}): Observed => ({ tasks: [], entries: [], questions: [], names: { s: "Alma" }, jobs: [], recent: [], stuck: {}, ...over })
const task = (status: "working" | "in_review", updatedAt = 5) => ({ id: "a", title: "Fix it", status, parent: null, note: "", sessionID: "s", archived: false, createdAt: 5, updatedAt })
const entry = (state: "waiting_review" | "waiting_ci") => ({ url: "https://github.com/o/r/pull/3", pr: 3, task: "a", title: "Fix", state, note: "", sessionID: "s", updatedAt: 6 })
const result = (over: object = {}) => ({ id: "q1", description: "Run tests", sessionID: "s", exitCode: 0, timedOut: false, cancelled: false, overBudget: false, finishedAt: 9, ...over })
const question = (status: "pending" | "answered") => ({ id: "x", sessionID: "s", agent: "Alma", branch: null, question: "Which?", context: "", options: [], status, answer: null, askedAt: 7, answeredAt: status === "pending" ? null : 8, thinking: false, delivered: false, thread: [] })

describe("diffActivity", () => {
  const texts = (before: Observed, after: Observed, ended = {}) => diffActivity(diffActivity(undefined, before, {}, 1).seen, after, ended, 10).items.map((i) => i.text)

  test("the first reading tells only who is stuck", () => {
    const first = diffActivity(undefined, board({ tasks: [task("working")], recent: [result()], stuck: { s: { kind: "quiet", reason: "Quiet", since: 1, key: "quiet:1" } } }), {}, 2)
    expect(first.items.map((i) => [i.kind, i.text, i.agent])).toEqual([["agent", "Stuck: Quiet", "Alma"]])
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

  test("a stuck episode is told once", () => {
    const stuck = { s: { kind: "quiet" as const, reason: "Quiet", since: 1, key: "quiet:1" } }
    expect(texts(board(), board({ stuck }))).toEqual(["Stuck: Quiet"])
    const seen = diffActivity(diffActivity(undefined, board({ stuck }), {}, 1).seen, board(), {}, 2).seen
    expect(diffActivity(seen, board({ stuck }), {}, 3).items).toEqual([])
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
  const quietSince = Date.now() - 10 * MINUTE
  const info = (over: Partial<AgentInfo> = {}): AgentInfo => ({ sessionID: "s", name: "Alma", busy: false, running: 0, lastActive: quietSince, tasks: [{ id: "a", title: "Fix it", status: "working" }], prs: [], ...over })
  const setup = (over: { willWake?: boolean; hasHelp?: boolean; startedBy?: Record<string, string>; agents?: () => AgentInfo[] } = {}) => {
    const log = new ActivityLog(memory(), unique())
    let changes = 0
    const recorder = createRecorder({
      projectID: unique(),
      log,
      read: async () => ({ ...board(), startedBy: over.startedBy ?? {}, agents: over.agents?.() ?? [info()] }),
      willWake: () => over.willWake === true,
      hasHelp: async () => over.hasHelp === true,
      sessionTimes: async () => ({ busy: 1, idle: 2 }),
      changed: () => void changes++,
      quietMs: () => MINUTE,
      settleMs: 1,
    })
    return { recorder, log, changes: () => changes }
  }

  test("flags a quiet agent and records it once", async () => {
    const { recorder, log, changes } = setup()
    await recorder.observe()
    await recorder.observe()
    expect(recorder.mark(info()).stuck?.kind).toBe("quiet")
    expect(recorder.mark(info({ busy: true })).stuck).toBeUndefined()
    expect((await log.list()).map((i) => i.text)).toEqual(['Stuck: Quiet with unfinished task "Fix it"'])
    expect(changes()).toBe(1)
    recorder.dispose()
  })

  test("an agent that will be woken, or whose subagent just did something, is not flagged", async () => {
    const woken = setup({ willWake: true })
    await woken.recorder.observe()
    expect(woken.recorder.mark(info()).stuck).toBeUndefined()
    woken.recorder.dispose()
    const helped = setup()
    helped.recorder.sign("s")
    await helped.recorder.observe()
    expect(helped.recorder.mark(info()).stuck).toBeUndefined()
    helped.recorder.dispose()
  })

  test("an agent whose subagent or started agent is still at work is not flagged", async () => {
    const helped = setup({ hasHelp: true })
    await helped.recorder.observe()
    expect(helped.recorder.mark(info()).stuck).toBeUndefined()
    helped.recorder.dispose()
    for (const busy of [true, false]) {
      const started = setup({ startedBy: { t: "s" }, agents: () => [info(), info({ sessionID: "t", name: "Otis", busy, tasks: [] })] })
      await started.recorder.observe()
      expect(started.recorder.mark(info()).stuck?.kind).toBe(busy ? undefined : "quiet")
      started.recorder.dispose()
    }
  })

  test("a subagent helps while it is in a turn or will be woken", async () => {
    const [main, sub] = [unique(), unique()]
    rememberSubagent({ sessionID: sub, title: "Helper", main })
    const at = (time: { busy: number; idle: number }) => async () => ({ time })
    expect(await hasHelp(main, at({ busy: 2, idle: 1 }), () => false)).toBe(true)
    expect(await hasHelp(main, at({ busy: 1, idle: 2 }), () => false)).toBe(false)
    expect(await hasHelp(main, at({ busy: 1, idle: 2 }), (id) => id === sub)).toBe(true)
    expect(await hasHelp(unique(), at({ busy: 2, idle: 1 }), () => true)).toBe(false)
  })

  test("an agent that waits for its subagents or an agent it started has not stopped", async () => {
    const stop = () => ({ id: unique(), sessionID: "s", how: "finished" as const })
    for (const over of [{ hasHelp: true }, { startedBy: { c: "s" }, agents: () => [info(), info({ sessionID: "c", busy: true })] }]) {
      const { recorder, log } = setup(over)
      await recorder.stopped(stop())
      expect((await log.list()).filter((i) => i.text === "Stopped")).toEqual([])
      recorder.dispose()
    }
  })

  test("records an agent that stopped, and not one that will be woken", async () => {
    const { recorder, log } = setup()
    await recorder.stopped({ id: unique(), sessionID: "s", how: "failed", detail: "no model" })
    await recorder.stopped({ id: unique(), sessionID: "other", how: "failed" })
    expect((await log.list()).map((i) => [i.agent, i.text])).toEqual([["Alma", "Failed: no model"]])
    recorder.dispose()
    const woken = setup({ willWake: true })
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

test("the Agents tab counts the stuck agents", () => {
  const agent = { sessionID: "s", name: "A", busy: false, running: 0, lastActive: 1, tasks: [], prs: [] }
  const counts = (agents: AgentInfo[]) => countsOf({ entries: [], questions: [], tasks: [], agents })
  expect(counts([agent])).not.toHaveProperty("stuck")
  expect(counts([{ ...agent, stuck: { kind: "quiet", reason: "r", since: 1 } }]).stuck).toBe(1)
})

test("a finished command says which command it ran on the server only", async () => {
  const queue = new CommandQueue({ logDir: mkdtempSync(join(tmpdir(), "board-queue-")), batchMs: 50 })
  try {
    queue.attach("p", async () => {})
    queue.runInBackground({ command: "false", wrapped: "false", description: "Fail", weight: "watch", cwd: tmpdir(), sessionID: "s", projectID: "p" })
    for (const start = Date.now(); queue.history("p").recent.length === 0 && Date.now() - start < 15_000; ) await new Promise((r) => setTimeout(r, 50))
    expect(queue.history("p").recent[0]!.command).toBeString()
    expect(queue.snapshot("p").recent[0]).not.toHaveProperty("command")
  } finally {
    queue.dispose()
  }
}, 30_000)
