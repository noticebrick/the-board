import { describe, expect, test } from "bun:test"
import { next, type EngineGoal, type Facts, type PlanStep } from "../src/goal-engine.ts"
import { causeOf, fileName, MAX_PARTS, planFor, strays } from "../src/goal-kinds.ts"
import type { Goal, GoalStep } from "../src/goals.ts"
import { BUILTIN_ROLES, type Role } from "../src/roles.ts"

const roles: Role[] = BUILTIN_ROLES.map((role) => ({ ...role, builtin: true, hidden: false }))
const step = (id: string, extra: Partial<GoalStep> = {}): GoalStep => ({ id, title: `Step ${id}`, brief: `Do ${id}`, role: "Worker", after: [], review: true, state: "waiting", attempts: 0, rounds: 0, ...extra })
const theory = (id: string, extra: Partial<PlanStep> = {}): PlanStep => ({ id, title: `The ${id}`, brief: `Is it the ${id}?`, role: "Investigator", ...extra })
const part = (id: string, ...files: string[]): PlanStep => ({ id, title: `Part ${id}`, brief: `Change ${id}`, role: "Worker", files })
const check: PlanStep = { id: "check", title: "Check it all", brief: "Run the tests", role: "Worker" }

const goal = (kind: Goal["kind"], steps: GoalStep[] = [], extra: Partial<Goal> = {}) => ({ kind, steps, ...extra })

describe("the plan of a bug hunt", () => {
  const taken = (plan: PlanStep[], current: GoalStep[] = []) => planFor(goal("bug", current), plan, roles)
  const refused = (plan: PlanStep[], message: string) => expect(() => taken(plan)).toThrow(message)

  test("is two to four theories that run at the same time and are challenged", () => {
    const steps = taken([theory("cache"), theory("clock", { review: false, role: "investigator" })])
    expect(steps.map((s) => [s.role, s.theory, s.review, s.after])).toEqual([
      ["Investigator", true, true, []],
      ["Investigator", true, true, []],
    ])
    refused([theory("cache")], "A bug takes 2 to 4 theories; this plan has 1.")
    refused(["a", "b", "c", "d", "e"].map((id) => theory(id)), "this plan has 5")
    refused([theory("a"), theory("b", { after: ["a"] })], "checked at the same time")
    refused([theory("a"), theory("b", { role: "Worker" })], "every step is a theory with the role Investigator")
    refused([theory("a"), theory("b", { brief: "Is it  the A?" })], 'Theories "a" and "b" say the same')
  })

  test("adds theories while the cause is open, and plain steps once it is named", () => {
    const checked = taken([theory("a"), theory("b")]).map((s) => ({ ...s, state: "done" as const, worker: `w-${s.id}` }))
    expect(taken([theory("c")], checked).map((s) => s.id)).toEqual(["a", "b", "c"])
    const fix = planFor(goal("bug", checked, { conclusion: { theory: "a", text: "It is a." } }), [{ id: "fix", title: "Fix it", brief: "Fix", role: "Worker", after: ["a"] }], roles)
    expect(fix.map((s) => [s.id, !!s.theory])).toEqual([
      ["a", true],
      ["b", true],
      ["fix", false],
    ])
  })

  test("names a theory that holds, and none when none does", () => {
    const steps = [step("a", { theory: true, verdict: "ruled_out" }), step("b", { theory: true, verdict: "holds" }), step("c", { theory: true, verdict: "unclear" })]
    expect(causeOf(steps, " B ")).toBe("b")
    for (const named of [undefined, "a", "c"]) expect(() => causeOf(steps, named)).toThrow("one that holds: b")
    const lost = [steps[0]!, steps[2]!]
    expect(causeOf(lost, undefined)).toBeUndefined()
    expect(causeOf(lost, " ")).toBeUndefined()
    expect(() => causeOf(lost, "c")).toThrow("No theory holds")
  })
})

describe("the plan of a split", () => {
  const taken = (plan: PlanStep[], current: GoalStep[] = []) => planFor(goal("split", current), plan, roles)
  const refused = (plan: PlanStep[], message: string, current: GoalStep[] = []) => expect(() => taken(plan, current)).toThrow(message)

  test("spells a file one way", () => {
    expect(["src\\parser.ts", "./src//parser.ts", " src/./parser.ts "].map(fileName)).toEqual(Array(3).fill("src/parser.ts"))
    expect(fileName("app/[id]/page.tsx")).toBe("app/[id]/page.tsx")
    for (const name of ["", ".", "/etc/passwd", "C:\\work\\a.ts", "\\\\host\\a.ts", "../a.ts", "src/*.ts"]) expect(() => fileName(name)).toThrow("is not a file of the project")
  })

  test("takes parts that are reviewed, and a last step that waits for all of them", () => {
    const steps = taken([part("a", "a.ts"), check, part("b", "src\\b.ts")])
    expect(steps.map((s) => [s.id, s.files, s.after, s.review])).toEqual([
      ["a", ["a.ts"], [], true],
      ["check", undefined, ["a", "b"], true],
      ["b", ["src/b.ts"], [], true],
    ])
  })

  test("refuses two parts that name one file, and says which", () => {
    refused([part("a", "src/a.ts"), part("b", "src\\A.ts"), check], '"a" and "b" both name src/A.ts')
    refused([part("a", "src"), part("b", "src/b.ts"), check], '"a" names src and "b" names src/b.ts, one inside the other')
    refused([part("a", "x.ts", "y.ts"), part("b", "y.ts"), part("c", "x.ts"), check], '"a" and "b" both name y.ts; "a" and "c" both name x.ts')
    expect(taken([part("a", "src/a.ts", "src/a.ts"), part("b", "src/a.tsx"), check])).toHaveLength(3)
  })

  test("refuses a plan without parts, without the check, or with too much", () => {
    refused([part("a", "a.ts")], "Add one last step without `files`")
    refused([check], "The plan has no parts")
    refused([part("a", "a.ts"), { ...part("b"), files: [] }, check], "Without files: b, check")
    refused([{ ...part("a", "a.ts"), role: "Reviewer" }, check], "takes a role that edits: Reviewer does not")
    const many = (n: number) => [...Array.from({ length: n }, (_, i) => part(`p${i}`, `${i}.ts`)), check]
    expect(taken(many(MAX_PARTS))).toHaveLength(MAX_PARTS + 1)
    refused(many(MAX_PARTS + 1), `at most ${MAX_PARTS} parts; this plan has ${MAX_PARTS + 1}`)
  })

  test("keeps the files of a started part, and frees those of a dropped one", () => {
    const [a, b] = taken([part("a", "a.ts"), part("b", "b.ts"), check])
    const running = [{ ...a!, state: "working" as const, worker: "w" }, { ...b!, state: "cancelled" as const, worker: "x" }]
    const steps = taken([part("c", "b.ts"), check], running)
    expect(steps.map((s) => [s.id, s.files])).toEqual([
      ["a", ["a.ts"]],
      ["b", ["b.ts"]],
      ["c", ["b.ts"]],
      ["check", undefined],
    ])
    expect(steps[3]!.after).toEqual(["a", "c"])
    refused([part("c", "a.ts"), check], '"a" and "c" both name a.ts', running)
    refused([{ ...part("a", "other.ts") }, check], "has started and stays as it is", running)
    expect(taken([{ ...part("a"), files: undefined }, check], running).find((s) => s.id === "a")!.files).toEqual(["a.ts"])
  })

  test("takes no more parts once the check of the whole has started", () => {
    const [a, all] = taken([part("a", "a.ts"), check])
    const current = [{ ...a!, state: "done" as const, worker: "w" }, { ...all!, state: "working" as const, worker: "x" }]
    expect(taken([check], current)).toHaveLength(2)
    refused([part("b", "b.ts"), check], 'The check of the whole ("check") has started', current)
  })

  test("tells a part's own files from another's", () => {
    const steps = [step("a", { files: ["src/a"] }), step("b", { files: ["src/b.ts"] }), step("c", { files: ["gone.ts"], state: "cancelled" })]
    expect(strays(steps[0]!, steps, ["src/a/new.ts", "SRC/B.ts", "gone.ts", "unnamed.ts"])).toEqual(['SRC/B.ts (part "b")'])
  })
})

describe("the engine and a bug hunt", () => {
  const theories = (state: GoalStep["state"]) => [step("a", { theory: true, state, worker: "w" }), step("b", { theory: true, state: "done", worker: "x" })]
  const hunt = (extra: Partial<EngineGoal> = {}, steps = theories("done")): EngineGoal => ({
    id: "g",
    title: "A bug",
    text: "It crashes",
    kind: "bug",
    status: "running",
    approved: true,
    coordinator: "boss",
    steps,
    notes: [],
    version: 1,
    askedPlan: 1,
    agents: { boss: { told: 1_000 } },
    marks: {},
    createdAt: 0,
    updatedAt: 0,
    ...extra,
  })
  const facts: Facts = { now: 10_000_000, spent: 0, room: 3, serial: false, agents: { boss: { state: "stopped", idle: 2_000 } } }
  const types = (g: EngineGoal) => next(g, facts).map((action) => action.type)

  test("asks for the cause when the theories are checked, and ends only with it", () => {
    expect(types(hunt())).toEqual(["conclude"])
    expect(types(hunt({}, theories("working")))).not.toContain("conclude")
    expect(types(hunt({ status: "paused" }))).toEqual([])
    expect(types(hunt({ budget: 1, spent: 2 } as never))).not.toContain("finish")
    expect(types(hunt({ conclusion: { text: "None." } }))).toEqual(["finish"])
  })

  test("reminds a coordinator that names none, then says so", () => {
    const planning = hunt({ status: "planning" })
    expect(types(planning)).toEqual(["nudge"])
    const reminded = next({ ...planning, agents: { boss: { told: 1_000, nudged: true } } }, facts)
    expect(reminded).toEqual([{ type: "stall", reason: "The coordinator stopped without naming the cause. Ask for changes to say what to do, or cancel the goal." }])
  })
})
