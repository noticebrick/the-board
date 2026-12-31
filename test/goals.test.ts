import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../src/index.ts"
import type { GoalStep, GoalView } from "../src/goals.ts"
import { TheBoard } from "../src/rpc.ts"

// Goals on the real setup, against a stand-in for OpenCode as in plugin.test.ts: a prompt starts a session's turn, the test
// ends it, and the agents work with real commits in real worktrees.

const scratch = mkdtempSync(join(tmpdir(), "board-goals-"))
// The queue is one per process and keeps writing here after this file, so it is not removed with the rest.
const logDir = mkdtempSync(join(tmpdir(), "board-goals-log-"))
const before = process.env.XDG_DATA_HOME
beforeAll(() => void (process.env.XDG_DATA_HOME = join(scratch, "data")))
afterAll(() => {
  if (before === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = before
  rmSync(scratch, { recursive: true, force: true })
})

const sleep = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms))

const git = (directory: string, ...args: string[]) => execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" }).trim()

const commit = (directory: string, file: string, content: string) => {
  writeFileSync(join(directory, file), content)
  git(directory, "add", "-A")
  git(directory, "commit", "-q", "-m", `write ${file}`)
}

type Session = { id: string; projectID: string; title?: string; parentID?: string; cost?: number; location: { directory: string }; time: { created: number; updated: number; busy?: number; idle?: number; archived?: number } }

const notFound = (sessionID: string) => Object.assign(new Error(`Session not found: ${sessionID}`), { _tag: "SessionNotFoundError" })

const disposals: (() => unknown)[] = []
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose()
})

let worlds = 0

function world({ repository = true, maxAgents = 3 } = {}) {
  const projectID = `goals-${++worlds}-${Date.now()}`
  const root = join(scratch, projectID)
  mkdirSync(root)
  if (repository) {
    git(root, "init", "-q", "-b", "main")
    git(root, "config", "user.name", "Test")
    git(root, "config", "user.email", "test@example.com")
    git(root, "config", "core.autocrlf", "false")
    commit(root, "readme.txt", "a project\n")
  }
  const data = new Map<string, string>()
  /** Runs right after a write, to do something between two steps of the board. */
  const writes: { onSet?: (value: string) => Promise<void> } = {}
  const storage = {
    get: async (key: string) => (data.has(key) ? JSON.parse(data.get(key)!) : undefined),
    set: async (key: string, value: unknown) => {
      data.set(key, JSON.stringify(value))
      await writes.onSet?.(data.get(key)!)
    },
  }
  const sessions = new Map<string, Session>()
  const prompts: { sessionID: string; text: string; description?: string }[] = []
  const interrupted: string[] = []
  const permissions = new Map<string, unknown>()
  let listeners: { types: string[]; push: (event: unknown) => void }[] = []
  let count = 0

  const emit = (type: string, event: Record<string, unknown>) => {
    for (const listener of listeners) if (listener.types.includes(type)) listener.push({ id: `${projectID}-evt-${++count}`, type, data: event })
  }

  const end = (sessionID: string) => {
    const time = sessions.get(sessionID)!.time
    time.idle = time.updated = Date.now()
  }

  async function boot() {
    const tools = new Map<string, any>()
    const hooks = new Map<string, ((event: any) => unknown)[]>()
    const hook = async (name: string, callback: (event: any) => unknown) => {
      hooks.set(name, [...(hooks.get(name) ?? []), callback])
      return { dispose: async () => {} }
    }
    let handlers: Record<string, (input: unknown, context: unknown) => Promise<any>> = {}
    const mine: typeof listeners = []
    const ctx = {
      location: { directory: root, project: { id: projectID, canonical: root } },
      options: { web: false, nix: false, logDir, batchMs: 20, goalTickMs: 100, goalSettleMs: 20, maxAgents },
      storage,
      rpc: {
        register: async (_: unknown, given: typeof handlers) => {
          handlers = given
          return { events: { emit: async () => {} }, dispose: async () => {} }
        },
      },
      event: {
        subscribe: ({ types, signal }: { types: string[]; signal: AbortSignal }) => {
          const queue: unknown[] = []
          let wake = () => {}
          const listener = { types, push: (event: unknown) => (queue.push(event), wake()) }
          listeners.push(listener)
          mine.push(listener)
          signal.addEventListener("abort", () => wake(), { once: true })
          return (async function* () {
            while (!signal.aborted) {
              if (queue.length) yield queue.shift()
              else await new Promise<void>((resolve) => (wake = resolve))
            }
          })()
        },
      },
      tool: {
        hook,
        transform: async (transform: (editor: any) => void) => transform({ add: (tool: any) => tools.set(tool.name, tool) }),
      },
      shell: { hook: (name: string, callback: (event: any) => unknown) => hook(`shell.${name}`, callback) },
      session: {
        hook: (name: string, callback: (event: any) => unknown) => hook(`session.${name}`, callback),
        get: async ({ sessionID }: { sessionID: string }) => {
          const found = sessions.get(sessionID)
          if (!found) throw notFound(sessionID)
          return structuredClone(found)
        },
        list: async () => ({ data: [...sessions.values()] }),
        create: async ({ location, permissions: rules }: { location: { directory: string }; permissions?: unknown }) => {
          const id = `${projectID}-s${++count}`
          sessions.set(id, { id, projectID, location, time: { created: Date.now(), updated: Date.now() } })
          permissions.set(id, rules)
          return structuredClone(sessions.get(id)!)
        },
        remove: async ({ sessionID }: { sessionID: string }) => void sessions.delete(sessionID),
        update: async ({ sessionID, title }: { sessionID: string; title: string }) => {
          const found = sessions.get(sessionID)
          if (found) found.title = title
        },
        prompt: async ({ sessionID, text }: { sessionID: string; text: string }) => {
          const found = sessions.get(sessionID)
          if (!found) throw notFound(sessionID)
          found.time.busy = found.time.updated = Date.now()
          delete found.time.idle
          prompts.push({ sessionID, text })
        },
        synthetic: async ({ sessionID, text, description }: { sessionID: string; text: string; description: string }) => {
          const found = sessions.get(sessionID)
          if (!found) throw notFound(sessionID)
          found.time.busy = found.time.updated = Date.now()
          delete found.time.idle
          prompts.push({ sessionID, text, description })
        },
        context: async () => [],
        generate: async () => ({ text: "reply" }),
        interrupt: async ({ sessionID }: { sessionID: string }) => {
          interrupted.push(sessionID)
          end(sessionID)
        },
        wait: async () => {},
      },
    }
    const cleanup = (await plugin.setup(ctx as never)) as () => void
    const dispose = () => {
      cleanup()
      listeners = listeners.filter((listener) => !mine.includes(listener))
    }
    disposals.push(dispose)
    const rpc = (name: string, input: unknown = {}) =>
      handlers[name]!(input, {
        error: (_: string, message: string) => {
          throw new Error(message)
        },
      })
    return {
      dispose: () => {
        disposals.splice(disposals.indexOf(dispose), 1)
        dispose()
      },
      rpc,
      call: async (tool: string, sessionID: string, input: unknown = {}) => (await tools.get(tool).execute(input, { sessionID })).content as string,
      goal: async (id: string) => (await rpc("goals")).goals.find((goal: GoalView) => goal.id === id) as GoalView,
      board: () => rpc("list") as Promise<{ tasks: { id: string; status: string; parent: string | null; sessionID: string | null }[]; questions: { id: string; question: string; status: string }[] }>,
    }
  }

  const to = (sessionID: string) => prompts.filter((p) => p.sessionID === sessionID).map((p) => p.text)
  /** Waits until the agent has been told something that holds `words`, and returns it. */
  const told = async (sessionID: string, words: string, times = 1) => {
    let found: string[] = []
    await until(async () => (found = to(sessionID).filter((text) => text.includes(words))).length >= times, `"${words}" x${times} for ${sessionID}: ${JSON.stringify(to(sessionID).map((t) => t.slice(0, 80)))}`)
    return found[times - 1]!
  }

  return { writes, projectID, root, sessions, prompts, permissions, interrupted, emit, end, boot, to, told }
}

async function until(ready: () => unknown, what: string | (() => string) = "it", ms = 8_000) {
  for (const start = Date.now(); Date.now() - start < ms; await sleep(20)) if (await ready()) return
  throw new Error(`Never came: ${typeof what === "function" ? what() : what}`)
}

type World = ReturnType<typeof world>
type Board = Awaited<ReturnType<World["boot"]>>

const step = (goal: GoalView, id: string) => goal.steps.find((item) => item.id === id)!

/** The goal once the step satisfies `ready`, and the step. */
async function when(board: Board, goal: string, id: string, ready: (step: GoalStep) => unknown) {
  let found: GoalStep | undefined
  await until(async () => ready((found = step(await board.goal(goal), id))), () => `step ${id}: ${JSON.stringify(found)}`)
  return found!
}

const plan = (id: string, extra: object = {}) => ({ id, title: `Make ${id}`, brief: `Write ${id}.txt`, role: "Worker", ...extra })

/** A goal with its coordinator, its plan handed in and approved. */
async function approved(w: World, board: Board, steps: object[], budget?: number) {
  const { id } = await board.rpc("startGoal", { text: "Add the features", ...(budget ? { budget } : {}) })
  const coordinator = (await board.goal(id)).coordinator!
  await w.told(coordinator, "Hand in the plan with board_goal_plan")
  await board.call("board_goal_plan", coordinator, { steps })
  w.end(coordinator)
  await board.rpc("approveGoal", { id })
  return { id, coordinator }
}

/** The worker of a step writes its file, hands it in and ends its turn. */
async function work(w: World, board: Board, goal: string, id: string, content = `${id}\n`) {
  const { worker, directory } = await when(board, goal, id, (s) => s.state === "working" && s.worker)
  await until(() => w.sessions.get(worker!)!.time.busy, `a turn of ${id}'s worker`)
  commit(directory!, `${id}.txt`, content)
  await board.call("board_goal_report", worker!, { result: `Wrote ${id}.txt` })
  w.end(worker!)
  return { worker: worker!, directory: directory! }
}

/** The reviewer of a step answers and ends its turn. */
async function review(w: World, board: Board, goal: string, id: string, verdict: "pass" | "changes", times = 1) {
  const { reviewer } = await when(board, goal, id, (s) => s.state === "reviewing" && s.reviewer)
  await w.told(reviewer!, "Review step", times)
  await board.call("board_goal_verdict", reviewer!, { verdict, ...(verdict === "changes" ? { findings: `${id}.txt:1 is wrong` } : {}) })
  w.end(reviewer!)
  return reviewer!
}

/** Where `value` does not fit the strict schema, as OpenCode would refuse it. */
function misfits(schema: any, value: any, path: string): string[] {
  if (schema.enum) return schema.enum.includes(value) ? [] : [`${path}: ${value}`]
  if (schema.type === "array") return value.flatMap((item: unknown, i: number) => misfits(schema.items, item, `${path}[${i}]`))
  if (schema.type !== "object") return typeof value === schema.type ? [] : [`${path} is ${typeof value}`]
  return [
    ...(schema.required ?? []).filter((key: string) => value[key] === undefined).map((key: string) => `${path}.${key} is missing`),
    ...Object.entries(value).flatMap(([key, item]) => {
      const inner = schema.properties?.[key] ?? schema.additionalProperties
      return inner ? misfits(inner, item, `${path}.${key}`) : [`${path}.${key} is not in the schema`]
    }),
  ]
}

describe("a goal", () => {
  test("shares the places for started agents with board_agent_dispatch", async () => {
    const w = world({ maxAgents: 1 })
    const board = await w.boot()
    const { id, coordinator } = await approved(w, board, [plan("a", { review: false }), plan("b", { review: false })])
    const a = await when(board, id, "a", (s) => s.state === "working")
    await sleep(400)
    expect(step(await board.goal(id), "b").state).toBe("ready")
    await expect(board.call("board_agent_dispatch", coordinator, { task: "A part" })).rejects.toThrow("you do not start agents")
    w.sessions.set("other", { id: "other", projectID: w.projectID, location: { directory: w.root }, time: { created: 1, updated: 1 } })
    await expect(board.call("board_agent_dispatch", "other", { task: "Something beside the goal" })).rejects.toThrow("allows 1 at once")
    // Its place is free once a is handed in and its turn is over, and the next step takes it.
    await work(w, board, id, "a")
    await when(board, id, "b", (s) => s.state === "working")
    expect(w.to(coordinator).some((text) => text.includes("Stopped"))).toBe(false)
    expect(a.worker).toBeDefined()
  }, 30_000)

  test("takes what the human says about a plan, a pause and a stopped agent", async () => {
    const w = world()
    const board = await w.boot()
    await expect(board.rpc("startGoal", { text: "  " })).rejects.toThrow("The goal is empty")
    await expect(board.rpc("startGoal", { text: "Add it", budget: 0 })).rejects.toThrow("above 0")
    const { id } = await board.rpc("startGoal", { text: "Add the features", title: "Features" })
    const coordinator = (await board.goal(id)).coordinator!
    await w.told(coordinator, "Hand in the plan")
    await expect(board.rpc("approveGoal", { id })).rejects.toThrow("no plan waiting")
    expect(await board.call("board_goal_plan", coordinator, { steps: [plan("a")] })).toStartWith("Plan handed in: it is with the human\n")
    w.end(coordinator)

    // Written beside the question of the inbox, a change goes back to the coordinator.
    const asked = async () => (await board.board()).questions.find((q) => q.status === "pending")
    await until(asked, "the plan question")
    await board.rpc("answer", { id: (await asked())!.id, answer: "Call it b instead" })
    await w.told(coordinator, "Call it b instead")
    expect((await board.goal(id)).status).toBe("planning")
    await board.call("board_goal_plan", coordinator, { steps: [plan("b", { review: false })] })
    w.end(coordinator)

    await board.rpc("pauseGoal", { id, paused: true })
    await board.rpc("approveGoal", { id })
    await sleep(300)
    expect([(await board.goal(id)).status, step(await board.goal(id), "b").state, w.sessions.size]).toEqual(["paused", "waiting", 1])
    await board.rpc("pauseGoal", { id, paused: false })
    const b = await when(board, id, "b", (s) => s.state === "working")
    await w.told(b.worker!, "Write b.txt")

    // An agent the human stopped is left alone until they take it up again.
    w.emit("session.execution.interrupted", { sessionID: b.worker!, reason: "user" })
    w.end(b.worker!)
    await when(board, id, "b", (s) => s.reason === "The human stopped its agent.")
    await sleep(400)
    expect(w.to(b.worker!)).toHaveLength(1)
    w.emit("session.execution.succeeded", { sessionID: b.worker! })
    await w.told(b.worker!, "Go on with")

    expect(await board.call("board_goal_note", b.worker!, { note: "Mind the newline." })).toStartWith("Note saved\n")
    await expect(board.call("board_goal_note", b.worker!, { note: "x".repeat(501) })).rejects.toThrow("the limit is 500")
    for (let i = 1; i < 50; i++) await board.call("board_goal_note", coordinator, { note: `Note ${i}` })
    await expect(board.call("board_goal_note", coordinator, { note: "One more" })).rejects.toThrow("most it holds")
    const shown = await board.call("board_goal_status", coordinator)
    expect(shown).toStartWith("# Goal: Features [")
    expect(shown).toContain("Mind the newline.")

    const views = (await board.rpc("goals")).goals
    expect(misfits(TheBoard.methods.goals.output, { goals: views }, "out")).toEqual([])
    expect(Object.keys(views[0].names).toSorted()).toEqual([b.worker!, coordinator].toSorted())
  }, 30_000)

  test("goes from a plan to merged work: parallel steps, a failed review, a failed agent, a restart and the limit", async () => {
    const w = world()
    let board = await w.boot()
    const head = git(w.root, "rev-parse", "HEAD")

    const { id, name } = await board.rpc("startGoal", { text: "Add the features\nall three", budget: 10 })
    let goal = await board.goal(id)
    expect([goal.status, goal.title, name.length > 0]).toEqual(["planning", "Add the features", true])
    const coordinator = goal.coordinator!
    expect(w.permissions.get(coordinator)).toContainEqual({ action: "edit", resource: "*", effect: "deny" })
    await w.told(coordinator, "Hand in the plan with board_goal_plan")
    await expect(board.call("board_goal_report", coordinator, { result: "Done" })).rejects.toThrow("Only the worker")

    await board.call("board_goal_plan", coordinator, { steps: [plan("a"), plan("b"), plan("c", { after: ["a", "b"] })] })
    w.end(coordinator)
    await until(async () => (await board.board()).questions.some((q) => q.status === "pending" && q.question.startsWith("Approve the plan")), "the plan question")
    goal = await board.goal(id)
    expect([goal.status, goal.steps.map((s) => s.state)]).toEqual(["awaiting_approval", ["waiting", "waiting", "waiting"]])
    await sleep(300)
    expect(w.sessions.size).toBe(1)
    // Nothing changes before the plan is approved, so the coordinator of a goal only reads.
    expect(w.permissions.get(coordinator)).toEqual([{ action: "edit", resource: "*", effect: "deny" }, { action: "shell", resource: "*", effect: "deny" }])
    expect((await board.board()).tasks).toEqual([])

    await board.rpc("approveGoal", { id })
    const a = await when(board, id, "a", (s) => s.state === "working")
    const b = await when(board, id, "b", (s) => s.state === "working")
    expect([a.branch, b.branch]).toEqual([`goal-step/${id}/a`, `goal-step/${id}/b`])
    expect(a.directory).not.toBe(b.directory)
    expect(step(await board.goal(id), "c").state).toBe("waiting")
    await until(async () => (await board.board()).questions.every((q) => q.status !== "pending"), "the plan question to close")
    await until(async () => (await board.board()).tasks.find((t) => t.id === `goal-${id}-b`)?.status === "working", "the task of b")
    expect((await board.board()).tasks.map((t) => [t.id, t.status, t.parent])).toEqual([
      [`goal-${id}`, "working", null],
      [`goal-${id}-a`, "working", `goal-${id}`],
      [`goal-${id}-b`, "working", `goal-${id}`],
      [`goal-${id}-c`, "pending", `goal-${id}`],
    ])
    expect(await w.told(a.worker!, "board_goal_report")).toContain("Write a.txt")
    await expect(board.call("board_goal_plan", a.worker!, { steps: [plan("a")] })).rejects.toThrow("Only the coordinator")
    await expect(board.call("board_goal_verdict", a.worker!, { verdict: "pass" })).rejects.toThrow("Only the reviewer")
    await board.call("board_goal_note", a.worker!, { note: "The files end with a newline." })

    // a: a review asks for changes, the same worker makes them, the same reviewer looks again.
    await work(w, board, id, "a")
    const reviewerA = await review(w, board, id, "a", "changes")
    const back = await w.told(a.worker!, "asks for changes")
    expect(back).toContain("a.txt:1 is wrong")
    await when(board, id, "a", (s) => s.state === "working" && s.rounds === 1)
    await work(w, board, id, "a", "a again\n")
    await w.told(reviewerA, "again")
    const reviewed = (await board.goal(id)).steps[0]!
    expect(reviewed.reviewer).toBe(reviewerA)
    expect(await board.call("board_goal_verdict", reviewerA, { verdict: "pass" })).toStartWith("Verdict recorded: pass\n")
    w.end(reviewerA)
    await when(board, id, "a", (s) => s.state === "done" && !s.directory)
    expect(git(w.root, "show", `goal/${id}:a.txt`)).toBe("a again")
    expect(existsSync(a.directory!)).toBe(false)
    await until(() => !existsSync(w.sessions.get(reviewerA)!.location.directory), "the reviewer's copy to go")

    // b: uncommitted work is refused, and the reviewer fails twice, so the coordinator sends another.
    writeFileSync(join(b.directory!, "b.txt"), "b\n")
    await expect(board.call("board_goal_report", b.worker!, { result: "Wrote it" })).rejects.toThrow("Commit your work first. Not committed: b.txt")
    await work(w, board, id, "b")
    const reviewerB = (await when(board, id, "b", (s) => s.reviewer)).reviewer!
    await w.told(reviewerB, "Review step")
    w.emit("session.execution.failed", { sessionID: reviewerB, error: { message: "provider down" } })
    w.end(reviewerB)
    await w.told(reviewerB, "Go on with the review")
    w.end(reviewerB)
    const failed = await w.told(coordinator, "failed")
    expect(failed).toContain("The reviewer ended its turn without handing in its work.")
    expect(step(await board.goal(id), "b").state).toBe("failed")
    await until(async () => (await board.board()).tasks.find((t) => t.id === `goal-${id}-b`)?.status === "blocked", "the blocked task")
    await board.call("board_goal_retry", coordinator, { step: "b", agent: "new" })
    w.end(coordinator)
    const second = await when(board, id, "b", (s) => s.reviewer && s.reviewer !== reviewerB)
    expect(second.attempts).toBe(1)
    await review(w, board, id, "b", "pass")
    await when(board, id, "b", (s) => s.state === "done")

    // c waits for both and starts from their work, with the notes of the goal.
    const c = await when(board, id, "c", (s) => s.state === "working")
    expect(existsSync(join(c.directory!, "a.txt")) && existsSync(join(c.directory!, "b.txt"))).toBe(true)
    expect(await w.told(c.worker!, "Write c.txt")).toContain("The files end with a newline.")

    // The server restarts while c is at work, and its turn is gone after it.
    board.dispose()
    w.end(c.worker!)
    board = await w.boot()
    await w.told(c.worker!, "Go on with")
    expect((await board.goal(id)).steps.map((s) => s.worker)).toEqual([a.worker, b.worker, c.worker])

    // The limit is reached: what is at work finishes, nothing new starts.
    w.sessions.get(c.worker!)!.cost = 12
    w.emit("session.usage.updated", { sessionID: c.worker! })
    await until(async () => (await board.goal(id)).status === "paused", "the pause")
    goal = await board.goal(id)
    expect([goal.spent, goal.budget, goal.reason]).toEqual([12, 10, "The spending limit of $10.00 is reached: $12.00 used."])
    await until(async () => (await board.board()).questions.some((q) => q.status === "pending" && q.question.startsWith("Spending limit")), "the limit question")
    const started = w.sessions.size
    await work(w, board, id, "c")
    await sleep(400)
    expect([w.sessions.size, step(await board.goal(id), "c").state]).toEqual([started, "reviewing"])
    await expect(board.rpc("pauseGoal", { id, paused: false })).rejects.toThrow("raise it first")

    await board.rpc("limitGoal", { id, budget: 100 })
    expect((await board.goal(id)).status).toBe("running")
    await review(w, board, id, "c", "pass")
    await until(async () => (await board.goal(id)).status === "done", "the end")
    await w.told(coordinator, "is done")
    expect(git(w.root, "ls-tree", "--name-only", `goal/${id}`).split("\n")).toEqual(["a.txt", "b.txt", "c.txt", "readme.txt"])
    expect([git(w.root, "rev-parse", "HEAD"), git(w.root, "status", "--porcelain")]).toEqual([head, ""])
    await until(async () => (await board.board()).tasks.every((t) => t.status === "completed"), "the tasks")
    expect((await board.board()).questions.filter((q) => q.status === "pending")).toEqual([])
    await until(() => git(w.root, "worktree", "list").split("\n").length === 1, () => git(w.root, "worktree", "list"))
  }, 60_000)

  test("asks the human after three reviews, says so on the step, and takes their decision", async () => {
    const w = world()
    const board = await w.boot()
    const { id } = await approved(w, board, [plan("a"), plan("b", { after: ["a"] })])
    let reviewer = ""
    for (let round = 1; round <= 3; round++) {
      await work(w, board, id, "a", `round ${round}\n`)
      reviewer = (await when(board, id, "a", (s) => s.state === "reviewing" && s.reviewer)).reviewer!
      await w.told(reviewer, round === 1 ? "Review step" : "again", round === 1 ? 1 : round - 1)
      await board.call("board_goal_verdict", reviewer, { verdict: "changes", findings: `Still wrong, round ${round}` })
      w.end(reviewer)
    }
    const asked = await when(board, id, "a", (s) => s.ask)
    expect([asked.state, asked.rounds, asked.ask]).toEqual(["blocked", 3, "3 reviews asked for changes. Accept the work, allow one more round, or stop the step?"])
    await until(async () => (await board.board()).tasks.find((t) => t.id === `goal-${id}-a`)?.status === "waiting_human", "the task")
    const question = (await board.board()).questions.find((q) => q.status === "pending")!
    expect(question.question).toBe("Make a: what now?")

    await board.rpc("decideStep", { id, step: "a", decision: "again" })
    expect(step(await board.goal(id), "a").ask).toBeUndefined()
    await until(async () => (await board.board()).questions.every((q) => q.status !== "pending"), "the question to close")
    await w.told(step(await board.goal(id), "a").worker!, "asks for changes", 3)
    await work(w, board, id, "a", "round 4\n")
    await w.told(reviewer, "again", 3)
    await board.call("board_goal_verdict", reviewer, { verdict: "changes", findings: "No" })
    w.end(reviewer)

    // This time the answer comes through the inbox.
    await when(board, id, "a", (s) => s.ask && s.rounds === 4)
    const next = (await board.board()).questions.find((q) => q.status === "pending")!
    const prompts = w.prompts.length
    await board.rpc("answer", { id: next.id, answer: "Accept the work" })
    await when(board, id, "a", (s) => s.state === "done" && !s.ask)
    expect(git(w.root, "show", `goal/${id}:a.txt`)).toBe("round 4")
    await when(board, id, "b", (s) => s.state === "working")
    // The answer was the board's to take: no agent got it as a message.
    expect(w.prompts.slice(prompts).some((p) => p.text.includes("# Question Answered"))).toBe(false)
  }, 60_000)

  test("asks the human after two retries, and goes on without a step they stop", async () => {
    const w = world()
    const board = await w.boot()
    const { id, coordinator } = await approved(w, board, [plan("a"), plan("b", { after: ["a"] }), plan("d")])
    const fail = async (worker: string) => {
      await w.told(worker, "Write a.txt")
      w.end(worker)
      await w.told(worker, "Go on with", 1)
      w.end(worker)
    }
    let { worker } = await when(board, id, "a", (s) => s.worker)
    for (let retry = 1; retry <= 2; retry++) {
      await fail(worker!)
      await w.told(coordinator, "Its brief", retry)
      const answer = await board.call("board_goal_retry", coordinator, { step: "a", agent: "new" })
      expect(answer).toStartWith('Retrying: step "a" with a new worker\n')
      w.end(coordinator)
      worker = (await when(board, id, "a", (s) => s.state === "working" && s.worker !== worker)).worker
    }
    await fail(worker!)
    const asked = await when(board, id, "a", (s) => s.ask)
    expect([asked.state, asked.attempts, asked.ask]).toEqual(["blocked", 2, "The worker ended its turn without handing in its work. Accept the work as it is, try once more, or stop the step?"])

    await board.rpc("decideStep", { id, step: "a", decision: "stop" })
    const blocked = await when(board, id, "b", (s) => s.state === "blocked")
    expect([blocked.reason, step(await board.goal(id), "a").ask]).toEqual(['Waits for "Make a", which was cancelled.', undefined])
    await w.told(coordinator, "cannot start")
    // The step that does not depend on it goes on.
    await work(w, board, id, "d")
    await review(w, board, id, "d", "pass")
    await when(board, id, "d", (s) => s.state === "done")

    await board.call("board_goal_plan", coordinator, { steps: [plan("b")] })
    w.end(coordinator)
    const goal = await board.goal(id)
    expect([goal.status, goal.steps.map((s) => s.id)]).toEqual(["awaiting_approval", ["a", "d", "b"]])
    await board.rpc("approveGoal", { id })
    await work(w, board, id, "b")
    await review(w, board, id, "b", "pass")
    await until(async () => (await board.goal(id)).status === "done", "the end")
  }, 60_000)

  test("leaves an agent that the board resumes after a provider error to the board", async () => {
    const w = world()
    const board = await w.boot()
    await board.rpc("saveSettings", { autoResume: true })
    try {
      const { id } = await approved(w, board, [plan("a")])
      const { worker } = await when(board, id, "a", (s) => s.worker)
      await w.told(worker!, "Write a.txt")
      const before = w.to(worker!).length
      w.end(worker!)
      w.emit("session.execution.failed", { sessionID: worker!, error: { type: "provider.internal", message: "error code: 1033", status: 530 } })
      // Many rounds of the goal: none of them reminds, fails or replaces the worker.
      await sleep(1_500)
      expect(w.to(worker!)).toHaveLength(before)
      expect(step(await board.goal(id), "a")).toMatchObject({ state: "working", worker })
      await board.rpc("resumeAgent", { sessionID: worker!, action: "now" })
      await w.told(worker!, "# Provider Error")
      w.emit("session.execution.succeeded", { sessionID: worker! })
      // It ran and handed nothing in: the goal's own reminder is due again.
      w.end(worker!)
      await w.told(worker!, "Go on with")
    } finally {
      await board.rpc("saveSettings", { autoResume: false })
    }
  }, 60_000)

  test("sends a merge conflict back to the worker, and interrupts and tidies when cancelled", async () => {
    const w = world()
    const board = await w.boot()
    const { id, coordinator } = await approved(w, board, [plan("a", { review: false }), plan("b", { review: false }), plan("c", { after: ["b"] })])
    const a = await when(board, id, "a", (s) => s.worker)
    const b = await when(board, id, "b", (s) => s.worker)
    for (const s of [a, b]) await w.told(s.worker!, "board_goal_report")
    commit(a.directory!, "same.txt", "from a\n")
    commit(b.directory!, "same.txt", "from b\n")
    await board.call("board_goal_report", a.worker!, { result: "a" })
    w.end(a.worker!)
    await when(board, id, "a", (s) => s.state === "done")
    await board.call("board_goal_report", b.worker!, { result: "b" })
    const conflict = await w.told(b.worker!, "does not merge")
    expect(conflict).toContain("same.txt")
    expect(step(await board.goal(id), "b").state).toBe("working")
    expect(() => git(b.directory!, "merge", `goal/${id}`)).toThrow()
    commit(b.directory!, "same.txt", "from both\n")
    await board.call("board_goal_report", b.worker!, { result: "b, merged" })
    w.end(b.worker!)
    await when(board, id, "b", (s) => s.state === "done")
    expect(git(w.root, "show", `goal/${id}:same.txt`)).toBe("from both")

    const c = await when(board, id, "c", (s) => s.state === "working")
    await w.told(c.worker!, "board_goal_report")
    commit(c.directory!, "c.txt", "c\n")
    await board.rpc("cancelGoal", { id })
    expect(w.interrupted).toContain(c.worker!)
    const goal = await board.goal(id)
    expect([goal.status, goal.steps.map((s) => s.state)]).toEqual(["cancelled", ["done", "done", "cancelled"]])
    await until(() => !existsSync(c.directory!), "c's worktree to go")
    expect(git(w.root, "show", `goal-step/${id}/c:c.txt`)).toBe("c")
    await until(async () => (await board.board()).tasks.find((t) => t.id === `goal-${id}-c`)?.status === "cancelled", "the task")
    await expect(board.call("board_goal_note", coordinator, { note: "Too late" })).rejects.toThrow("cancelled")
  }, 60_000)

  test("leaves no question open when the goal is cancelled while one is being asked", async () => {
    const w = world()
    const board = await w.boot()
    const cancelOn = (id: string, words: string) => {
      w.writes.onSet = async (value) => {
        if (!value.includes(words)) return
        w.writes.onSet = undefined
        await board.rpc("cancelGoal", { id })
      }
    }
    const open = async () => (await board.board()).questions.filter((q) => q.status === "pending")

    const limit = await approved(w, board, [plan("a")], 10)
    const { worker } = await when(board, limit.id, "a", (s) => s.state === "working")
    cancelOn(limit.id, "Spending limit reached")
    w.sessions.get(worker!)!.cost = 12
    w.emit("session.usage.updated", { sessionID: worker! })
    await until(async () => !w.writes.onSet && (await board.goal(limit.id)).status === "cancelled", "the cancel")
    await until(async () => (await open()).length === 0, "the limit question to close")

    const step = await approved(w, board, [plan("a")])
    const second = (await when(board, step.id, "a", (s) => s.state === "working")).worker!
    await w.told(second, "Write a.txt")
    w.sessions.delete(step.coordinator)
    cancelOn(step.id, "what now?")
    w.end(second)
    await w.told(second, "Go on with")
    w.end(second)
    await until(async () => !w.writes.onSet && (await board.goal(step.id)).status === "cancelled", "the cancel")
    await until(async () => (await open()).length === 0, "the step question to close")
  }, 30_000)

  const theory = (id: string) => ({ id, title: `The ${id}`, brief: `Is it the ${id}?`, role: "Investigator" })

  /** A bug hunt whose theories are approved. */
  async function hunting(w: World, board: Board, ids: string[]) {
    const { id } = await board.rpc("startGoal", { text: "The list is empty after a reload", kind: "bug" })
    const coordinator = (await board.goal(id)).coordinator!
    await w.told(coordinator, "Hand in the plan with board_goal_plan")
    await board.call("board_goal_plan", coordinator, { steps: ids.map(theory) })
    w.end(coordinator)
    await board.rpc("approveGoal", { id })
    return { id, coordinator }
  }

  async function investigate(w: World, board: Board, goal: string, id: string) {
    const { worker } = await when(board, goal, id, (s) => s.state === "working" && s.worker)
    await w.told(worker!, "Call board_goal_report with evidence for")
    await board.call("board_goal_report", worker!, { result: `Evidence about the ${id}` })
    w.end(worker!)
    return worker!
  }

  async function challenge(w: World, board: Board, goal: string, id: string, verdict: "holds" | "ruled_out" | "unclear") {
    const { reviewer } = await when(board, goal, id, (s) => s.state === "reviewing" && s.reviewer)
    await w.told(reviewer!, "Challenge step")
    await board.call("board_goal_verdict", reviewer!, { verdict, findings: `Tried the ${id}` })
    w.end(reviewer!)
    return reviewer!
  }

  test("finds a bug: theories side by side, each challenged, a cause named and its fix approved", async () => {
    const w = world()
    const board = await w.boot()
    const { id, coordinator } = await hunting(w, board, ["cache", "clock", "race"])
    const running = await Promise.all(["cache", "clock", "race"].map((theory) => when(board, id, theory, (s) => s.state === "working" && s.worker)))
    for (const item of running) {
      expect([item.theory, item.branch]).toEqual([true, undefined])
      expect(w.permissions.get(item.worker!)).toContainEqual({ action: "edit", resource: "*", effect: "deny" })
      // A copy of its own, which is on no branch and is thrown away.
      expect(git(item.directory!, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD")
    }
    const scratched = running[0]!.directory!
    writeFileSync(join(scratched, "probe.txt"), "a probe\n")

    const investigator = await investigate(w, board, id, "cache")
    await expect(board.call("board_goal_verdict", investigator, { verdict: "holds", findings: "Mine" })).rejects.toThrow("Only the reviewer")
    const { reviewer } = await when(board, id, "cache", (s) => s.state === "reviewing" && s.reviewer)
    expect(reviewer).not.toBe(investigator)
    expect(await w.told(reviewer!, "Challenge step")).toContain("Evidence about the cache")
    await expect(board.call("board_goal_verdict", reviewer!, { verdict: "pass" })).rejects.toThrow('"holds", "ruled_out" or "unclear"')
    await expect(board.call("board_goal_verdict", reviewer!, { verdict: "holds" })).rejects.toThrow("The findings is empty")
    await expect(board.call("board_goal_conclude", coordinator, { theory: "cache", conclusion: "Early" })).rejects.toThrow("still being checked")
    await board.call("board_goal_verdict", reviewer!, { verdict: "holds", findings: "Tried the cache" })
    w.end(reviewer!)
    await when(board, id, "cache", (s) => s.state === "done" && !s.directory)
    expect(existsSync(scratched)).toBe(false)

    await investigate(w, board, id, "clock")
    await challenge(w, board, id, "clock", "ruled_out")
    await investigate(w, board, id, "race")
    await challenge(w, board, id, "race", "unclear")

    const asked = await w.told(coordinator, "are checked")
    for (const part of ["The cache: holds", "The clock: ruled out", "The race: unclear", "Tried the clock", "board_goal_conclude"]) expect(asked).toContain(part)
    // It is reminded when it ends its turn without naming the cause.
    w.end(coordinator)
    await w.told(coordinator, "waits for the cause")
    expect((await board.goal(id)).status).toBe("planning")

    const fix = [{ id: "fix", title: "Fix the cache", brief: "Write fix.txt", role: "Worker" }]
    await expect(board.call("board_goal_conclude", coordinator, { theory: "clock", conclusion: "No", fix })).rejects.toThrow("one that holds: cache")
    await board.call("board_goal_conclude", coordinator, { theory: "cache", conclusion: "The cache is never cleared.", fix })
    w.end(coordinator)
    await until(async () => (await board.board()).questions.some((q) => q.status === "pending" && q.question.startsWith("Approve the plan")), "the question about the fix")
    let goal = await board.goal(id)
    expect([goal.status, goal.conclusion, step(goal, "fix").state]).toEqual(["awaiting_approval", { theory: "cache", text: "The cache is never cleared." }, "waiting"])
    await sleep(300)
    expect(step(await board.goal(id), "fix").state).toBe("waiting")

    await board.rpc("approveGoal", { id })
    const { worker } = await when(board, id, "fix", (s) => s.state === "working" && s.worker)
    expect(await w.told(worker!, "Write fix.txt")).toContain("The cache is never cleared.")
    await work(w, board, id, "fix")
    await review(w, board, id, "fix", "pass")
    await until(async () => (await board.goal(id)).status === "done", "the end")
    expect(await w.told(coordinator, "is done")).toContain("The cache is never cleared.")
    expect(git(w.root, "ls-tree", "--name-only", `goal/${id}`).split("\n")).toEqual(["fix.txt", "readme.txt"])
    goal = await board.goal(id)
    expect(misfits(TheBoard.methods.goals.output, { goals: [goal] }, "out")).toEqual([])
    await until(async () => (await board.board()).tasks.every((t) => t.status === "completed"), "the tasks")
    await until(() => git(w.root, "worktree", "list").split("\n").length === 1, () => git(w.root, "worktree", "list"))
  }, 60_000)

  test("finds a bug: says that no theory survived, and fixes nothing", async () => {
    const w = world()
    const board = await w.boot()
    const { id, coordinator } = await hunting(w, board, ["cache", "clock"])
    for (const theory of ["cache", "clock"]) {
      await investigate(w, board, id, theory)
      await challenge(w, board, id, theory, "ruled_out")
    }
    expect(await w.told(coordinator, "are checked")).toContain("No theory holds")
    await expect(board.call("board_goal_conclude", coordinator, { theory: "clock", conclusion: "The clock, surely" })).rejects.toThrow("No theory holds")
    await expect(board.call("board_goal_conclude", coordinator, { conclusion: "Neither", fix: [{ id: "fix", title: "Fix", brief: "Fix", role: "Worker" }] })).rejects.toThrow("nothing to fix yet")
    await board.call("board_goal_conclude", coordinator, { conclusion: "Neither the cache nor the clock." })
    w.end(coordinator)
    await until(async () => (await board.goal(id)).status === "done", "the end")
    expect((await board.goal(id)).conclusion).toEqual({ text: "Neither the cache nor the clock." })
    expect(await w.told(coordinator, "is done")).toContain("No theory survived.")
  }, 30_000)

  test("makes one big change: parts that share no file, side by side, then a check of the whole", async () => {
    const w = world()
    const board = await w.boot()
    const { id } = await board.rpc("startGoal", { text: "Rename every greeting", kind: "split" })
    const coordinator = (await board.goal(id)).coordinator!
    await w.told(coordinator, "Hand in the plan with board_goal_plan")
    const part = (name: string, ...files: string[]) => ({ ...plan(name), files })
    const all = { id: "check", title: "Check it all", brief: "Write check.txt", role: "Worker" }
    await expect(board.call("board_goal_plan", coordinator, { steps: [part("a", "a.txt"), part("b", ".\\A.txt"), all], recipe: "Say hello" })).rejects.toThrow('"a" and "b" both name A.txt')
    await expect(board.call("board_goal_plan", coordinator, { steps: [part("a", "a.txt"), all] })).rejects.toThrow("takes a `recipe`")
    await board.call("board_goal_plan", coordinator, { steps: [part("a", "a.txt"), part("b", "b.txt"), all], recipe: "Say hello, not hi." })
    w.end(coordinator)
    await until(async () => (await board.board()).questions.some((q) => q.status === "pending"), "the plan question")
    let goal = await board.goal(id)
    expect([goal.recipe, step(goal, "check").after]).toEqual(["Say hello, not hi.", ["a", "b"]])

    await board.rpc("approveGoal", { id })
    const a = await when(board, id, "a", (s) => s.state === "working" && s.worker)
    const b = await when(board, id, "b", (s) => s.state === "working" && s.worker)
    expect(step(await board.goal(id), "check").state).toBe("waiting")
    const told = await w.told(a.worker!, "Say hello, not hi.")
    for (const words of ["Write a.txt", "- a.txt", "Change only the files of your part"]) expect(told).toContain(words)

    // A file of the other part is refused until it is as it was.
    await w.told(b.worker!, "Write b.txt")
    commit(b.directory!, "a.txt", "from b\n")
    commit(b.directory!, "b.txt", "b\n")
    await expect(board.call("board_goal_report", b.worker!, { result: "Wrote both" })).rejects.toThrow('files of other parts: a.txt (part "a")')
    git(b.directory!, "rm", "-q", "a.txt")
    git(b.directory!, "commit", "-q", "-m", "leave a.txt")
    await board.call("board_goal_report", b.worker!, { result: "Wrote b.txt" })
    w.end(b.worker!)
    await work(w, board, id, "a")
    await review(w, board, id, "a", "pass")
    await review(w, board, id, "b", "pass")

    const last = await when(board, id, "check", (s) => s.state === "working" && s.worker)
    expect(existsSync(join(last.directory!, "a.txt")) && existsSync(join(last.directory!, "b.txt"))).toBe(true)
    expect(await w.told(last.worker!, "Write check.txt")).toContain("Say hello, not hi.")
    await work(w, board, id, "check")
    await review(w, board, id, "check", "pass")
    await until(async () => (await board.goal(id)).status === "done", "the end")
    goal = await board.goal(id)
    expect(misfits(TheBoard.methods.goals.output, { goals: [goal] }, "out")).toEqual([])
    expect(git(w.root, "ls-tree", "--name-only", `goal/${id}`).split("\n")).toEqual(["a.txt", "b.txt", "check.txt", "readme.txt"])
  }, 60_000)

  test("runs one step after another in a folder without a repository", async () => {
    const w = world({ repository: false })
    const board = await w.boot()
    const { id } = await approved(w, board, [plan("a", { review: false }), plan("b", { review: false })])
    const a = await when(board, id, "a", (s) => s.state === "working")
    await sleep(400)
    expect([a.directory, a.branch, step(await board.goal(id), "b").state]).toEqual([w.root, undefined, "ready"])
    await w.told(a.worker!, "Write a.txt")
    await board.call("board_goal_report", a.worker!, { result: "a" })
    w.end(a.worker!)
    const b = await when(board, id, "b", (s) => s.state === "working")
    await w.told(b.worker!, "Write b.txt")
    await board.call("board_goal_report", b.worker!, { result: "b" })
    w.end(b.worker!)
    await until(async () => (await board.goal(id)).status === "done", "the end")
  }, 30_000)
})
