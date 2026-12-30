import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../src/index.ts"
import type { GoalStep, GoalView } from "../src/goals.ts"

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

function world({ repository = true } = {}) {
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
  const storage = {
    get: async (key: string) => (data.has(key) ? JSON.parse(data.get(key)!) : undefined),
    set: async (key: string, value: unknown) => void data.set(key, JSON.stringify(value)),
  }
  const sessions = new Map<string, Session>()
  const prompts: { sessionID: string; text: string }[] = []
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
      options: { web: false, nix: false, logDir, batchMs: 20, goalTickMs: 100, goalSettleMs: 20 },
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

  return { root, sessions, prompts, permissions, interrupted, emit, end, boot, to, told }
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
  await w.told(coordinator, "Hand in the plan with goal_plan")
  await board.call("goal_plan", coordinator, { steps })
  w.end(coordinator)
  await board.rpc("approveGoal", { id })
  return { id, coordinator }
}

/** The worker of a step writes its file, hands it in and ends its turn. */
async function work(w: World, board: Board, goal: string, id: string, content = `${id}\n`) {
  const { worker, directory } = await when(board, goal, id, (s) => s.state === "working" && s.worker)
  await until(() => w.sessions.get(worker!)!.time.busy, `a turn of ${id}'s worker`)
  commit(directory!, `${id}.txt`, content)
  await board.call("goal_report", worker!, { result: `Wrote ${id}.txt` })
  w.end(worker!)
  return { worker: worker!, directory: directory! }
}

/** The reviewer of a step answers and ends its turn. */
async function review(w: World, board: Board, goal: string, id: string, verdict: "pass" | "changes", times = 1) {
  const { reviewer } = await when(board, goal, id, (s) => s.state === "reviewing" && s.reviewer)
  await w.told(reviewer!, "Review step", times)
  await board.call("goal_verdict", reviewer!, { verdict, ...(verdict === "changes" ? { findings: `${id}.txt:1 is wrong` } : {}) })
  w.end(reviewer!)
  return reviewer!
}

describe("a goal", () => {
  test("goes from a plan to merged work: parallel steps, a failed review, a failed agent, a restart and the limit", async () => {
    const w = world()
    let board = await w.boot()
    const head = git(w.root, "rev-parse", "HEAD")

    const { id, name } = await board.rpc("startGoal", { text: "Add the features\nall three", budget: 10 })
    let goal = await board.goal(id)
    expect([goal.status, goal.title, name.length > 0]).toEqual(["planning", "Add the features", true])
    const coordinator = goal.coordinator!
    expect(w.permissions.get(coordinator)).toContainEqual({ action: "edit", resource: "*", effect: "deny" })
    await w.told(coordinator, "Hand in the plan with goal_plan")
    await expect(board.call("goal_report", coordinator, { result: "Done" })).rejects.toThrow("Only the worker")

    await board.call("goal_plan", coordinator, { steps: [plan("a"), plan("b"), plan("c", { after: ["a", "b"] })] })
    w.end(coordinator)
    await until(async () => (await board.board()).questions.some((q) => q.status === "pending" && q.question.startsWith("Approve the plan")), "the plan question")
    goal = await board.goal(id)
    expect([goal.status, goal.steps.map((s) => s.state)]).toEqual(["awaiting_approval", ["waiting", "waiting", "waiting"]])
    await sleep(300)
    expect(w.sessions.size).toBe(1)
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
    expect(await w.told(a.worker!, "goal_report")).toContain("Write a.txt")
    await expect(board.call("goal_plan", a.worker!, { steps: [plan("a")] })).rejects.toThrow("Only the coordinator")
    await expect(board.call("goal_verdict", a.worker!, { verdict: "pass" })).rejects.toThrow("Only the reviewer")
    await board.call("goal_note", a.worker!, { note: "The files end with a newline." })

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
    await board.call("goal_verdict", reviewerA, { verdict: "pass" })
    w.end(reviewerA)
    await when(board, id, "a", (s) => s.state === "done" && !s.directory)
    expect(git(w.root, "show", `goal/${id}:a.txt`)).toBe("a again")
    expect(existsSync(a.directory!)).toBe(false)
    await until(() => !existsSync(w.sessions.get(reviewerA)!.location.directory), "the reviewer's copy to go")

    // b: uncommitted work is refused, and the reviewer fails twice, so the coordinator sends another.
    writeFileSync(join(b.directory!, "b.txt"), "b\n")
    await expect(board.call("goal_report", b.worker!, { result: "Wrote it" })).rejects.toThrow("Commit your work first. Not committed: b.txt")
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
    await board.call("goal_retry", coordinator, { step: "b", agent: "new" })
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
      await board.call("goal_verdict", reviewer, { verdict: "changes", findings: `Still wrong, round ${round}` })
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
    await board.call("goal_verdict", reviewer, { verdict: "changes", findings: "No" })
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
      const answer = await board.call("goal_retry", coordinator, { step: "a", agent: "new" })
      expect(answer).toContain("A new worker")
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

    await board.call("goal_plan", coordinator, { steps: [plan("b")] })
    w.end(coordinator)
    const goal = await board.goal(id)
    expect([goal.status, goal.steps.map((s) => s.id)]).toEqual(["awaiting_approval", ["a", "d", "b"]])
    await board.rpc("approveGoal", { id })
    await work(w, board, id, "b")
    await review(w, board, id, "b", "pass")
    await until(async () => (await board.goal(id)).status === "done", "the end")
  }, 60_000)

  test("sends a merge conflict back to the worker, and interrupts and tidies when cancelled", async () => {
    const w = world()
    const board = await w.boot()
    const { id, coordinator } = await approved(w, board, [plan("a", { review: false }), plan("b", { review: false }), plan("c", { after: ["b"] })])
    const a = await when(board, id, "a", (s) => s.worker)
    const b = await when(board, id, "b", (s) => s.worker)
    for (const s of [a, b]) await w.told(s.worker!, "goal_report")
    commit(a.directory!, "same.txt", "from a\n")
    commit(b.directory!, "same.txt", "from b\n")
    await board.call("goal_report", a.worker!, { result: "a" })
    w.end(a.worker!)
    await when(board, id, "a", (s) => s.state === "done")
    await board.call("goal_report", b.worker!, { result: "b" })
    const conflict = await w.told(b.worker!, "does not merge")
    expect(conflict).toContain("same.txt")
    expect(step(await board.goal(id), "b").state).toBe("working")
    expect(() => git(b.directory!, "merge", `goal/${id}`)).toThrow()
    commit(b.directory!, "same.txt", "from both\n")
    await board.call("goal_report", b.worker!, { result: "b, merged" })
    w.end(b.worker!)
    await when(board, id, "b", (s) => s.state === "done")
    expect(git(w.root, "show", `goal/${id}:same.txt`)).toBe("from both")

    const c = await when(board, id, "c", (s) => s.state === "working")
    await w.told(c.worker!, "goal_report")
    commit(c.directory!, "c.txt", "c\n")
    await board.rpc("cancelGoal", { id })
    expect(w.interrupted).toContain(c.worker!)
    const goal = await board.goal(id)
    expect([goal.status, goal.steps.map((s) => s.state)]).toEqual(["cancelled", ["done", "done", "cancelled"]])
    await until(() => !existsSync(c.directory!), "c's worktree to go")
    expect(git(w.root, "show", `goal-step/${id}/c:c.txt`)).toBe("c")
    await until(async () => (await board.board()).tasks.find((t) => t.id === `goal-${id}-c`)?.status === "cancelled", "the task")
    await expect(board.call("goal_note", coordinator, { note: "Too late" })).rejects.toThrow("cancelled")
  }, 60_000)

  test("runs one step after another in a folder without a repository", async () => {
    const w = world({ repository: false })
    const board = await w.boot()
    const { id } = await approved(w, board, [plan("a", { review: false }), plan("b", { review: false })])
    const a = await when(board, id, "a", (s) => s.state === "working")
    await sleep(400)
    expect([a.directory, a.branch, step(await board.goal(id), "b").state]).toEqual([w.root, undefined, "ready"])
    await w.told(a.worker!, "Write a.txt")
    await board.call("goal_report", a.worker!, { result: "a" })
    w.end(a.worker!)
    const b = await when(board, id, "b", (s) => s.state === "working")
    await w.told(b.worker!, "Write b.txt")
    await board.call("goal_report", b.worker!, { result: "b" })
    w.end(b.worker!)
    await until(async () => (await board.goal(id)).status === "done", "the end")
  }, 30_000)
})
