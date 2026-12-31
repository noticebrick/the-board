import { describe, expect, test } from "bun:test"
import { emptySnapshot } from "../src/board.ts"
import { mergeParts, splitSnapshot } from "../src/sync.ts"
import { TaskStore, type Task } from "../src/tasks.ts"
import { agentWaits, taskWork, workLine, workSections, type AgentWaitInput, type TaskWork, type WorkInput } from "../src/work.ts"

const NOW = 10_000_000
const ago = (s: number) => NOW - s * 1000

const task = (id: string, over: Partial<Task> = {}): Task => ({ id, title: `Task ${id}`, status: "working", parent: null, note: "", sessionID: "alma", archived: false, createdAt: ago(3600), updatedAt: ago(600), ...over })
const agent = (sessionID: string, name: string, over: object = {}) => ({ sessionID, name, busy: false, running: 0, lastActive: ago(2400), tasks: [], prs: [], ...over }) as WorkInput["agents"][number]
const job = (over: object = {}) => ({ id: "q1", description: "Run tests", weight: "heavy", sessionID: "alma", state: "running", queuedAt: ago(400), startedAt: ago(360), paused: false, ...over }) as WorkInput["jobs"][number]
const question = (over: object = {}) => ({ id: "x", sessionID: "alma", status: "pending", question: "Which license?", askedAt: ago(720), answeredAt: null, ...over }) as WorkInput["questions"][number]
const entry = (over: object = {}) => ({ url: "u", pr: 12, task: "a", title: "t", state: "waiting_ci", note: "", sessionID: "alma", updatedAt: ago(240), ...over }) as WorkInput["entries"][number]

const work = (over: Partial<WorkInput>) =>
  taskWork({ tasks: [task("a")], entries: [], questions: [], jobs: [], recent: [], agents: [agent("alma", "Alma")], names: { alma: "Alma", bram: "Bram" }, turns: {}, helpers: {}, reporting: {}, goals: [], activity: [], ...over })
const of = (all: TaskWork[], id = "a") => all.find((item) => item.task === id)!
const line = (over: Partial<WorkInput>, id = "a") => workLine(of(work(over), id), NOW)?.text

describe("what a task is waiting for", () => {
  test("the human's answer goes first", () => {
    const all = work({ tasks: [task("a", { status: "waiting_human" })], questions: [question()], jobs: [job()] })
    expect(workLine(of(all), NOW)).toEqual({ text: "Waiting for your answer: Which license? · 12m", alert: true })
  })

  test("a command that runs, and one that waits for its turn", () => {
    expect(line({ jobs: [job()] })).toBe('Running "Run tests" · 6m')
    expect(line({ jobs: [job({ state: "queued", startedAt: null })] })).toBe('Waiting for "Run tests" to start in the queue · 7m')
    expect(line({ jobs: [job({ weight: "watch" })] })).toBe('Waiting for the watcher "Run tests" · 6m')
  })

  test("CI, a review and a merge", () => {
    const held = [task("a", { status: "in_review" })]
    expect(line({ tasks: held, entries: [entry()] })).toBe("Waiting for CI on #12 · 4m")
    expect(line({ tasks: held, entries: [entry({ state: "waiting_review" })] })).toBe("Waiting for a review of #12 · 4m")
    expect(work({ tasks: held, entries: [entry({ state: "ready_to_merge" })] })[0]!.waits[0]).toMatchObject({ text: "Waiting for you to merge #12", you: true })
  })

  test("subagents, with how long and their last sign of life", () => {
    const all = work({ agents: [agent("alma", "Alma", { helpers: 1 })], helpers: { alma: [{ title: "Read the docs", since: ago(360), seen: ago(180) }] } })
    expect(workLine(of(all), NOW)!.text).toBe('Subagent "Read the docs" · 6m')
    expect(workSections(of(all), NOW)[0]).toEqual({ heading: "Now", lines: [{ text: 'Subagent "Read the docs" · 6m · last sign 3m ago' }] })
  })

  test("a task that says working while nothing runs", () => {
    expect(line({})).toBe("Nothing running · last active 40m ago")
  })

  test("an agent with two tasks is shown on the one it touched last", () => {
    const all = work({ tasks: [task("a", { updatedAt: ago(900) }), task("b")], agents: [agent("alma", "Alma", { busy: true })], turns: { alma: { since: ago(60) } } })
    expect(workLine(of(all, "b"), NOW)!.text).toBe("Alma is working · 60s")
    expect(workLine(of(all, "a"), NOW)!.text).toBe('Waiting for Alma, who is on "Task b"')
  })

  test("a task above the one worked on names that subtask", () => {
    const all = work({ tasks: [task("a"), task("b", { parent: "a", updatedAt: ago(900) }), task("c", { parent: "a", status: "completed" })], jobs: [job()] })
    expect(workLine(of(all, "b"), NOW)!.text).toBe('Running "Run tests" · 6m')
    expect(of(all, "a").waits.map((w) => w.text)).toEqual(['Waiting for the subtask "Task b"'])
    expect(of(all, "a").done.map((d) => d.text)).toEqual(['"Task c" completed'])
  })

  test("another task, named by the agent or by a goal's plan", () => {
    const tasks = [task("a", { status: "blocked", waitsFor: "b" }), task("b", { sessionID: "bram" })]
    expect(line({ tasks })).toBe('Waiting for "Task b" (Bram) · 10m')
    expect(line({ tasks: [task("a", { status: "blocked", waitsFor: "the new server" })] })).toBe("Waiting for the new server · 10m")
    const goals = [{ steps: [{ id: "one", title: "Parser", after: [], state: "working" }, { id: "two", title: "Docs", after: ["one"], state: "waiting", taskID: "a" }] }] as unknown as WorkInput["goals"]
    expect(line({ tasks: [task("a", { status: "pending", sessionID: null })], goals })).toBe('Waiting for the step "Parser"')
  })

  test("an agent it started", () => {
    const agents = [agent("alma", "Alma"), agent("bram", "Bram", { busy: true, tasks: [{ id: "b", title: "Docs", status: "working" }] })]
    expect(line({ agents, reporting: { bram: "alma" } })).toBe('Waiting for Bram to finish "Docs"')
  })

  test("what was done, newest first", () => {
    const recent = [
      { id: "1", description: "Build", sessionID: "alma", exitCode: 0, timedOut: false, cancelled: false, finishedAt: ago(100) },
      { id: "2", description: "Test", sessionID: "alma", exitCode: 1, timedOut: false, cancelled: false, finishedAt: ago(50) },
      { id: "3", description: "Old", sessionID: "alma", exitCode: 0, timedOut: false, cancelled: false, finishedAt: ago(9000) },
    ]
    const activity = [{ kind: "pr" as const, task: "a", text: "PR #3 merged: feat: x", at: ago(200) }]
    const questions = [question({ status: "answered", answeredAt: ago(10) })]
    expect(of(work({ recent, activity, questions })).done.map((d) => d.text)).toEqual(['You answered "Which license?"', '"Test" failed', '"Build" finished', "PR #3 merged: feat: x"])
  })

  test("a finished task and one not started have nothing to say", () => {
    expect(work({ tasks: [task("a", { status: "completed" }), task("b", { status: "pending" })] })).toEqual([])
  })
})

describe("what a session waits for", () => {
  const waits = (over: Partial<AgentWaitInput> = {}, session = "alma", subagent = false) =>
    agentWaits({ entries: [], questions: [], jobs: [], agents: [], names: { alma: "Alma", bram: "Bram" }, reporting: {}, turns: {}, subagents: [], resume: [], ...over }, session, subagent)
  const said = (over: Partial<AgentWaitInput> = {}, session = "alma", subagent = false) => waits(over, session, subagent).map((item) => `${item.kind}: ${item.name}`)
  const row = (over: object = {}) => ({ sessionID: "alma", state: "waiting", at: NOW + 240_000, error: "529", ...over }) as AgentWaitInput["resume"][number]

  test("the question first, then an error the board retries, what needs you, and what runs", () => {
    const items = said({
      questions: [question()],
      resume: [row()],
      jobs: [job(), job({ id: "q2", description: "Build", state: "queued", startedAt: null }), job({ id: "q3", sessionID: "bram" })],
      subagents: [{ title: "Read the docs", sessionID: "sub", since: ago(60) }],
      entries: [entry(), entry({ url: "v", pr: 13, state: "ready_to_merge" }), entry({ url: "w", pr: 14, state: "fixing_ci" }), entry({ url: "x", pr: 15, sessionID: "bram" })],
    })
    expect(items).toEqual(["question: Which license?", "resume: the provider", "pr: you to merge #13", "command: Run tests", "command: Build", "subagent: Read the docs", "pr: CI on #12"])
  })

  test("an agent it started, while that one works or still has a command", () => {
    const reporting = { bram: "alma" }
    expect(said({ reporting, agents: [agent("bram", "Bram", { busy: true })] })).toEqual(["agent: Bram"])
    expect(said({ reporting, agents: [agent("bram", "Bram")], jobs: [job({ sessionID: "bram", weight: "watch" })] })).toEqual(["agent: Bram"])
    expect(said({ reporting, agents: [agent("bram", "Bram", { resume: [row({ sessionID: "bram" })] })] })).toEqual(["agent: Bram"])
    expect(said({ reporting, agents: [agent("bram", "Bram")] })).toEqual([])
  })

  test("nothing for an error the board gave up on, an answered question or a PR in progress", () => {
    expect(said({ resume: [row({ state: "stopped" })], questions: [question({ status: "answered" })], entries: [entry({ state: "addressing_review" })] })).toEqual([])
  })

  test("a subagent's session: its own question, subagents and retries, not the commands that report to the main agent", () => {
    const over = {
      questions: [question({ subagent: { sessionID: "sub", title: "Read" } }), question({ id: "y" })],
      resume: [row({ sessionID: "sub", subagent: "Read" }), row()],
      jobs: [job()],
      subagents: [{ title: "Deeper", sessionID: "sub2" }],
      entries: [entry()],
    }
    expect(said(over, "sub", true)).toEqual(["question: Which license?", "resume: Read", "subagent: Deeper"])
  })

  test("the agent that leads a goal waits for the plan's approval, then the steps at work", () => {
    const goal = (status: string, steps: object[] = []) => ({ member: { role: "coordinator" as const, goal: { status, steps } as never } })
    expect(said(goal("awaiting_approval"))).toEqual(["goal: your approval"])
    expect(said({ ...goal("awaiting_approval"), questions: [question()] })).toEqual(["question: Which license?"])
    expect(said(goal("running", [{ title: "Parser", state: "working", worker: "bram" }, { title: "Docs", state: "waiting" }]))).toEqual(["goal: Parser"])
    expect(said(goal("running", [{ title: "Docs", state: "ready" }]))).toEqual(["goal: a free agent"])
    expect(said(goal("done"))).toEqual([])
  })

  test("a step's agent waits for its review", () => {
    const step = { id: "one", title: "Parser", after: [], state: "reviewing", reviewer: "bram" }
    const items = waits({ member: { role: "worker", step: "one", goal: { steps: [step] } as never } })
    expect(items.map((item) => [item.name, item.sessionID])).toEqual([["the review by Bram", "bram"]])
  })
})

describe("the task keeps since when", () => {
  test("its status changes, and what it says it waits for until it moves on", async () => {
    const data = new Map<string, unknown>()
    const tasks = new TaskStore({ get: async (key) => data.get(key), set: async (key, value) => void data.set(key, value) }, "work-test")
    const first = (await tasks.upsert({ id: "a", title: "A", status: "blocked", waitsFor: " b " }, "alma")).task
    expect(first.waitsFor).toBe("b")
    const since = first.statusAt!
    await Bun.sleep(5)
    const again = (await tasks.upsert({ id: "a", title: "A", status: "blocked", note: "still" }, "alma")).task
    expect([again.statusAt, again.waitsFor]).toEqual([since, "b"])
    const moved = (await tasks.upsert({ id: "a", title: "A", status: "working" }, "alma")).task
    expect(moved.statusAt).toBeGreaterThan(since)
    expect(moved.waitsFor).toBeUndefined()
  })
})

test("sync carries it with the load figures, so an older server is asked for nothing new", () => {
  const work = [{ task: "a", waits: [{ text: "Waiting for CI" }], now: [], done: [] }]
  const parts = splitSnapshot({ ...emptySnapshot, work })
  expect(parts.usage.work).toEqual(work)
  expect(mergeParts(emptySnapshot, { usage: parts.usage }).work).toEqual(work)
  expect(mergeParts({ ...emptySnapshot, work }, { counts: parts.counts }).work).toEqual(work)
  expect("work" in mergeParts(emptySnapshot, { usage: parts.usage }).queue).toBe(false)
})
