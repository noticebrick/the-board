import { describe, expect, test } from "bun:test"
import { MAX_RETRIES, next, planSteps, problemOf, STUCK_GRACE_MS, UNHEARD_MS, type AgentFact, type EngineGoal, type Facts, type PlanStep, type StepMark } from "../src/goal-engine.ts"
import type { GoalStep } from "../src/goals.ts"
import { BUILTIN_ROLES, type Role } from "../src/roles.ts"

const roles: Role[] = BUILTIN_ROLES.map((role) => ({ ...role, builtin: true, hidden: false }))
const plan = (id: string, extra: Partial<PlanStep> = {}): PlanStep => ({ id, title: `Step ${id}`, brief: `Do ${id}`, role: "Worker", ...extra })

const NOW = 10_000_000
const step = (id: string, extra: Partial<GoalStep> = {}): GoalStep => ({ id, title: `Step ${id}`, brief: `Do ${id}`, role: "Worker", after: [], review: true, state: "waiting", attempts: 0, rounds: 0, ...extra })

const goal = (steps: GoalStep[], extra: Partial<EngineGoal> = {}): EngineGoal => ({
  id: "g",
  title: "A goal",
  text: "Do it",
  status: "running",
  approved: true,
  coordinator: "boss",
  steps,
  notes: [],
  version: 1,
  askedPlan: 1,
  agents: {},
  marks: {},
  createdAt: 0,
  updatedAt: 0,
  ...extra,
})

const facts = (extra: Partial<Facts> = {}, agents: Record<string, AgentFact> = {}): Facts => ({ now: NOW, spent: 0, room: 3, serial: false, agents: { boss: working, ...agents }, ...extra })

const working: AgentFact = { state: "working" }
/** Its last turn ended after it was told. */
const stopped: AgentFact = { state: "stopped", idle: NOW - 1_000 }
const told = { told: NOW - 60_000 }
const types = (g: EngineGoal, f: Facts) => next(g, f).map((action) => `${action.type}${"step" in action && action.step ? `:${action.step}` : ""}`)

describe("planSteps", () => {
  test("takes a plan and fills in what it leaves out", () => {
    const steps = planSteps([], [plan("a"), plan("b", { after: ["a"], role: "reviewer" }), plan("c", { review: false })], roles)
    expect(steps.map((s) => [s.id, s.role, s.review, s.state, s.after])).toEqual([
      ["a", "Worker", true, "waiting", []],
      ["b", "Reviewer", false, "waiting", ["a"]],
      ["c", "Worker", false, "waiting", []],
    ])
  })

  test("refuses what cannot run", () => {
    const refused = (steps: PlanStep[], message: string) => expect(() => planSteps([], steps, roles)).toThrow(message)
    refused([], "no steps")
    refused([plan("a"), plan("A")], "Two steps have the id")
    refused([plan("a b")], "must be 1 to 24")
    refused([plan("a", { title: " " })], "no title")
    refused([plan("a", { brief: "  " })], "no brief")
    refused([plan("a", { role: "Painter" })], 'no role "Painter"')
    refused([plan("a", { after: ["x"] })], 'waits for "x", which is not a step')
    refused([plan("a", { after: ["a"] })], "waits for itself")
    refused([plan("a", { after: ["c"] }), plan("b", { after: ["a"] }), plan("c", { after: ["b"] })], "in a circle: a -> c -> b -> a")
  })

  test("does not offer a hidden role", () => {
    const hidden = roles.map((role) => (role.name === "Worker" ? { ...role, hidden: true } : role))
    // Nor the Coordinator, which works in the project itself.
    expect(() => planSteps([], [plan("a")], hidden)).toThrow("Roles: Reviewer.")
  })

  test("keeps the started steps of a running plan", () => {
    const started = step("a", { state: "working", worker: "w", taskID: "t-a" })
    const waiting = step("b", { after: ["a"], taskID: "t-b" })
    const steps = planSteps([started, waiting], [plan("b", { after: ["a"], brief: "Do b better" }), plan("c")], roles)
    expect(steps.map((s) => s.id)).toEqual(["a", "b", "c"])
    expect(steps[0]).toBe(started)
    expect(steps[1]).toMatchObject({ brief: "Do b better", state: "waiting", taskID: "t-b" })
    expect(planSteps([started], [plan("a")], roles)).toEqual([started])
    expect(() => planSteps([started], [plan("a", { brief: "Something else" })], roles)).toThrow("has started and stays as it is")
  })

  test("drops the steps a changed plan leaves out unless they have started", () => {
    const steps = planSteps([step("a", { state: "done", worker: "w" }), step("b", { state: "blocked" })], [plan("c", { after: ["a"] })], roles)
    expect(steps.map((s) => s.id)).toEqual(["a", "c"])
  })

  test("does not let a step wait for a started step that was cancelled", () => {
    expect(() => planSteps([step("a", { state: "cancelled", worker: "w" })], [plan("b", { after: ["a"] })], roles)).toThrow("which was cancelled")
  })
})

describe("task order", () => {
  const steps = () => [step("a"), step("b"), step("c", { after: ["a", "b"] }), step("d")]

  test("starts ready steps in plan order while there is room", () => {
    expect(types(goal(steps()), facts({ room: 2 }))).toEqual(["ready:a", "startWorker:a", "ready:b", "startWorker:b", "ready:d"])
  })

  test("starts a step once all it waits for is done", () => {
    const done = [step("a", { state: "done" }), step("b", { state: "working", worker: "w" }), step("c", { after: ["a", "b"] })]
    expect(types(goal(done), facts({}, { w: working }))).toEqual([])
    done[1] = step("b", { state: "done" })
    expect(types(goal(done), facts())).toEqual(["ready:c", "startWorker:c"])
  })

  test("runs one step after another without a repository", () => {
    expect(types(goal([step("a"), step("b")]), facts({ serial: true }))).toEqual(["ready:a", "startWorker:a", "ready:b"])
    expect(types(goal([step("a", { state: "reviewing", worker: "w", reviewer: "r" }), step("b", { state: "ready" })]), facts({ serial: true }, { r: working }))).toEqual([])
  })

  test("marks the steps that wait for a cancelled one, and goes on with the others", () => {
    const steps = [step("a", { state: "cancelled" }), step("b", { after: ["a"] }), step("c", { after: ["b"] }), step("d")]
    expect(types(goal(steps), facts())).toEqual(["orphan:b", "ready:d", "startWorker:d"])
    steps[1] = step("b", { after: ["a"], state: "blocked" })
    expect(types(goal(steps), facts())).toContain("orphan:c")
  })

  test("takes a review before a new step when there is one place", () => {
    const reviewing = step("b", { state: "reviewing", worker: "w" })
    const g = goal([step("a"), reviewing], { marks: { b: { review: true } } })
    expect(types(g, facts({ room: 1 }, { w: stopped }))).toEqual(["startReviewer:b", "ready:a"])
  })
})

describe("plan approval", () => {
  test("asks about each plan once and starts nothing before it is approved", () => {
    const g = goal([step("a")], { status: "awaiting_approval", approved: false, askedPlan: undefined })
    expect(types(g, facts())).toEqual(["askPlan"])
    expect(types({ ...g, askedPlan: 1 }, facts())).toEqual([])
    expect(types({ ...g, askedPlan: 1, version: 2 }, facts())).toEqual(["askPlan"])
  })

  test("lets started steps go on while a changed plan waits", () => {
    const steps = [step("a", { state: "reviewing", worker: "w" }), step("b")]
    const g = goal(steps, { status: "awaiting_approval", marks: { a: { review: true } } })
    expect(types(g, facts({}, { w: stopped }))).toEqual(["startReviewer:a"])
  })

  test("nudges a coordinator that stops without a plan, then says so on the goal", () => {
    const g = goal([], { status: "planning", approved: false, agents: { boss: told } })
    expect(next(g, facts({}, { boss: stopped }))).toEqual([{ type: "nudge", to: "boss", counted: true }])
    const nudged = { ...g, agents: { boss: { ...told, nudged: true } } }
    expect(types(nudged, facts({}, { boss: stopped }))).toEqual(["stall"])
    expect(types(nudged, facts({}, { boss: working }))).toEqual([])
  })
})

describe("review loop", () => {
  const reviewing = (mark: StepMark, extra: Partial<GoalStep> = {}) => goal([step("a", { state: "reviewing", worker: "w", reviewer: "r", ...extra })], { marks: { a: mark } })
  const idle = facts({}, { w: stopped, r: stopped })

  test("sends what a review asks for back to the worker", () => {
    expect(types(reviewing({ feedback: "Fix it" }, { rounds: 1 }), idle)).toEqual(["sendBack:a"])
    expect(types(reviewing({ feedback: "Fix it" }, { rounds: 2 }), idle)).toEqual(["sendBack:a"])
  })

  test("asks the human after three rounds, and again after the one they add", () => {
    const [action] = next(reviewing({ feedback: "Fix it" }, { rounds: 3 }), idle)
    expect(action).toMatchObject({ type: "ask", step: "a", why: "rounds" })
    expect(types(reviewing({ feedback: "Fix it", extra: 1 }, { rounds: 3 }), idle)).toEqual(["sendBack:a"])
    expect(types(reviewing({ feedback: "Fix it", extra: 1 }, { rounds: 4 }), idle)).toEqual(["ask:a"])
  })

  test("has the reviewer of the round before look again without a new place", () => {
    expect(types(reviewing({ review: true }, { rounds: 1 }), facts({ room: 0 }, { w: stopped, r: stopped }))).toEqual(["startReviewer:a"])
    expect(types(reviewing({ review: true }, { rounds: 1 }), facts({ room: 0 }, { w: stopped, r: { state: "gone" } }))).toEqual([])
  })

  test("merges what passed", () => {
    expect(types(reviewing({ passed: true }), idle)).toEqual(["merge:a"])
    expect(types(goal([step("a", { state: "working", worker: "w", review: false })], { marks: { a: { passed: true } } }), idle)).toEqual(["merge:a"])
  })

  test("sends a merge conflict back without counting it as a round", () => {
    expect(types(reviewing({ conflict: "a.txt" }, { rounds: 3 }), idle)).toEqual(["sendBack:a"])
  })

  test("starts another worker when the one to send it back to is gone", () => {
    expect(types(reviewing({ feedback: "Fix it" }, { rounds: 1 }), facts({}, { w: { state: "gone" }, r: stopped }))).toEqual(["startWorker:a"])
  })
})

describe("spending limit", () => {
  const steps = () => [step("a", { state: "working", worker: "w" }), step("b")]

  test("pauses with a reason and starts nothing", () => {
    const g = goal(steps(), { budget: 5 })
    expect(next(g, facts({ spent: 5 }, { w: working }))).toEqual([{ type: "pause", reason: "The spending limit of $5.00 is reached: $5.00 used." }])
    expect(types(g, facts({ spent: 4 }, { w: working }))).toEqual(["ready:b", "startWorker:b"])
  })

  test("while paused merges what finished and wakes no agent", () => {
    const g = goal(steps(), { status: "paused", budget: 5 })
    expect(types(g, facts({ spent: 6 }, { w: stopped }))).toEqual([])
    expect(types({ ...g, marks: { a: { passed: true } } }, facts({ spent: 6 }, { w: stopped }))).toEqual(["merge:a"])
  })

  test("applies while the coordinator plans", () => {
    expect(types(goal([], { status: "planning", approved: false, budget: 1 }), facts({ spent: 2 }))).toEqual(["pause"])
  })
})

describe("recovery", () => {
  const at = (mark: object, extra: Partial<EngineGoal> = {}, by: "worker" | "reviewer" = "worker") =>
    goal([step("a", by === "worker" ? { state: "working", worker: "x" } : { state: "reviewing", worker: "w", reviewer: "x" })], { agents: { x: { ...told, ...mark } }, ...extra })
  const x = (fact: AgentFact) => facts({}, { w: stopped, x: fact })

  test("tells a failed turn, a stuck flag and a quiet end apart", () => {
    expect(problemOf(told, working, NOW)).toBeUndefined()
    expect(problemOf(told, stopped, NOW)).toBe("stopped")
    expect(problemOf({ ...told, stop: { at: NOW - 500, how: "failed" } }, stopped, NOW)).toBe("failed")
    expect(problemOf({ ...told, stop: { at: told.told - 1, how: "failed" } }, working, NOW)).toBeUndefined()
    expect(problemOf({ told: NOW - STUCK_GRACE_MS }, { ...working, stuck: true }, NOW)).toBe("stuck")
    expect(problemOf(told, { ...working, stuck: true }, NOW)).toBeUndefined()
    expect(problemOf({ ...told, stop: { at: NOW - 500, how: "interrupted" } }, stopped, NOW)).toBeUndefined()
  })

  test("waits for the turn of a message that is on its way, and not for ever", () => {
    const before: AgentFact = { state: "stopped", idle: told.told - 5_000 }
    expect(problemOf(told, before, NOW)).toBeUndefined()
    expect(problemOf({ told: NOW - UNHEARD_MS }, before, NOW)).toBe("stopped")
  })

  test("nudges the same agent once, then tells the coordinator", () => {
    for (const by of ["worker", "reviewer"] as const) {
      expect(next(at({}, {}, by), x(stopped))).toEqual([{ type: "nudge", to: "x", step: "a", counted: true }])
      expect(next(at({ nudged: true }, {}, by), x(stopped))).toEqual([
        { type: "fail", step: "a", by, reason: `The ${by} ended its turn without handing in its work.` },
      ])
    }
  })

  test("continues an agent whose turn a restart ended without a word, once", () => {
    const cut = { state: "stopped", idle: NOW - 60_000, cut: NOW - 5_000 } as const
    expect(next(at({ nudged: true, told: NOW - 90_000 }), x(cut))).toEqual([{ type: "nudge", to: "x", step: "a", counted: false }])
    expect(next(at({ told: NOW - 1_000 }), x(cut))).toEqual([])
  })

  test("continues an agent that a restart cut off without using up its nudge", () => {
    expect(next(at({ nudged: true, stop: { at: NOW - 1, how: "shutdown" } }), x(stopped))).toEqual([{ type: "nudge", to: "x", step: "a", counted: false }])
  })

  test("goes to the coordinator at once when the session is gone", () => {
    expect(types(at({}), x({ state: "gone" }))).toEqual(["fail:a"])
  })

  test("asks the human after two retries", () => {
    const g = at({ nudged: true }, { marks: { a: { retries: MAX_RETRIES } } })
    expect(next(g, x(stopped))).toMatchObject([{ type: "ask", step: "a", why: "attempts", by: "worker" }])
    // So that trying again starts another reviewer, not another worker.
    expect(next(at({ nudged: true }, { marks: { a: { retries: MAX_RETRIES } } }, "reviewer"), x(stopped))).toMatchObject([{ type: "ask", by: "reviewer" }])
  })

  test("nudges a coordinator that leaves a failed step, then asks the human", () => {
    const g = goal([step("a", { state: "failed", worker: "x", reason: "The worker is stuck." })], { agents: { boss: told } })
    expect(types(g, facts())).toEqual([])
    expect(next(g, facts({}, { boss: stopped }))).toEqual([{ type: "nudge", to: "boss", counted: true }])
    expect(next({ ...g, agents: { boss: { ...told, nudged: true } } }, facts({}, { boss: stopped }))).toMatchObject([{ type: "ask", step: "a", why: "attempts" }])
  })
})

describe("finish", () => {
  test("once every step is done or cancelled", () => {
    const g = goal([step("a", { state: "done" }), step("b", { state: "cancelled" })])
    expect(types(g, facts())).toEqual(["finish"])
    expect(types({ ...g, status: "done" }, facts())).toEqual([])
    expect(types({ ...g, status: "awaiting_approval" }, facts())).toEqual([])
  })

  test("removes worktrees once their agents have ended their turns", () => {
    const g = goal([step("a", { state: "done", worker: "w", reviewer: "r" })], { status: "done", marks: { a: { tree: "/t", copy: "/c" } } })
    expect(types(g, facts({}, { w: working, r: working }))).toEqual([])
    expect(types(g, facts({}, { w: stopped, r: working }))).toEqual(["cleanup:a"])
    expect(types({ ...g, marks: { a: { tree: "/t", kept: true } } }, facts({}, { w: stopped, r: stopped }))).toEqual([])
  })

  test("removes a reviewer's copy after its verdict, and keeps the worktree the step is worked on in", () => {
    const g = goal([step("a", { state: "working", worker: "w", reviewer: "r" })], { marks: { a: { tree: "/t", copy: "/c" } } })
    const idle = facts({}, { w: working, r: stopped })
    expect(types(g, idle)).toEqual([])
    expect(types({ ...g, marks: { a: { tree: "/t", copy: "/c", verdict: true } } }, idle)).toEqual(["cleanup:a"])
  })

  test("removes the worktrees of a cancelled goal and of a stopped step", () => {
    const g = goal([step("a", { state: "cancelled", worker: "w" })], { status: "cancelled", marks: { a: { tree: "/t" } } })
    expect(types(g, facts({}, { w: stopped }))).toEqual(["cleanup:a"])
    expect(types({ ...g, status: "running", steps: [...g.steps, step("b", { state: "working", worker: "v" })] }, facts({}, { w: stopped, v: working }))).toEqual(["cleanup:a"])
  })
})
