import { describe, expect, test } from "bun:test"
import { emptySnapshot } from "../src/board.js"
import type { GoalStep, GoalView } from "../src/goals.js"
import { setup } from "../src/gui/app.js"
import { needsHuman, parseLimit } from "../src/gui/goals.js"
import { byKey, fakeHost, fakeView, walk, words, type Node } from "./gui-host.js"

const step = (over: Partial<GoalStep> = {}): GoalStep => ({ id: "s1", title: "Write the lexer", brief: "Write it in src/lexer.ts.", role: "Worker", after: [], review: true, state: "waiting", attempts: 0, rounds: 0, ...over })
const goal = (over: Partial<GoalView> = {}): GoalView => ({
  id: "g1",
  title: "Parse config files",
  text: "Read TOML and report errors with their line.",
  status: "running",
  steps: [step()],
  notes: [],
  createdAt: 1,
  updatedAt: 1,
  spent: 1.2,
  unpriced: false,
  names: { ses_lead: "Cora", ses_alma: "Alma", ses_rev: "Rex" },
  ...over,
})

const WIDTHS = [
  ["wide", 480],
  ["narrow", 320],
] as const

/** The panel on the Goals tab, with these goals on the server. */
async function open(goals: GoalView[], width = 480, tab = "goals") {
  const host = fakeHost()
  host.server.boards.set("/app", emptySnapshot)
  host.server.outputs.goals = { goals }
  host.values.set("tab", tab)
  host.start(setup)
  const draw = () => host.draw({ width })
  draw()
  await host.pass(100)
  const press = async (key: string) => {
    const node = byKey(draw(), key)
    if (!node) throw new Error(`nothing has the key ${key}`)
    if (node.props.disabled) throw new Error(`${key} is disabled`)
    node.props.onPress()
    await host.pass(100)
  }
  const sent = (method: string) => host.server.calls.filter((call) => call.method === method).map((call) => call.input)
  return { ...host, draw, press, sent }
}

/** A word with nothing to wrap at would leave the panel. */
const unbroken = (node: Node, width: number) => walk(node).filter((item) => item.type === "text" && item.text!.split(/\s/).some((word) => word.length > (width < 420 ? 28 : 40)))
const unwrapped = (node: Node) => walk(node).filter((item) => item.type === "text" && (item.text?.length ?? 0) > 24 && !item.props.wrap && !item.props.truncate)

test("which goals need the human", () => {
  expect(needsHuman(goal())).toBe(false)
  expect(needsHuman(goal({ status: "awaiting_approval" }))).toBe(true)
  expect(needsHuman(goal({ steps: [step({ state: "blocked", ask: "Accept it?" })] }))).toBe(true)
  // Paused at the limit waits for a higher one; paused by the human waits for nobody.
  expect(needsHuman(goal({ status: "paused", budget: 1 }))).toBe(true)
  expect(needsHuman(goal({ status: "paused", budget: 5 }))).toBe(false)
  expect(needsHuman(goal({ status: "cancelled", steps: [step({ ask: "Accept it?" })] }))).toBe(false)
})

test("a limit as typed", () => {
  expect([parseLimit(""), parseLimit(" $2.50 "), parseLimit("10")]).toEqual([undefined, 2.5, 10])
  for (const typed of ["0", "-1", "ten", "1,5", "Infinity"]) expect(parseLimit(typed)).toBeNaN()
})

describe.each(WIDTHS)("goals, %s", (_name, width) => {
  test("the tab stands after Questions and counts the goals that need the human", async () => {
    const goals = [goal({ status: "awaiting_approval" }), goal({ id: "g2", status: "paused", budget: 1 }), goal({ id: "g3" })]
    const host = await open(goals, width, "questions")
    const tabs = walk(host.draw()).filter((node) => node.props.role === "tab")
    expect(tabs.map((node) => node.props.key).slice(0, 2)).toEqual(["tab-questions", "tab-goals"])
    const tab = byKey(host.draw(), "tab-goals")!
    expect(tab.props.label).toBe("Goals, 2")
    expect(words(tab)).toContain(width < 420 ? "2" : "Goals 2")
  })

  test("an older server has no Goals tab, and shows the questions in its place", async () => {
    const host = fakeHost()
    host.server.refusals.goals = { ok: false, status: 400, text: '{"_tag":"RpcError","type":"rpc.method_not_found","message":"Unknown RPC method"}' }
    host.values.set("tab", "goals")
    host.start(setup)
    const draw = () => host.draw({ width })
    draw()
    await host.pass(100)
    expect(byKey(draw(), "tab-goals")).toBeUndefined()
    expect(words(draw())).toContain("No open questions")
    for (let i = 0; i < 4; i++) {
      draw()
      await host.pass(5000)
    }
    expect(host.server.calls.filter((call) => call.method === "goals")).toHaveLength(1)
  })

  test("reads the goals while the tab is open and when the board changes", async () => {
    const host = await open([goal()], width, "questions")
    const reads = () => host.sent("goals").length
    const watch = async () => {
      for (let i = 0; i < 4; i++) {
        host.draw()
        await host.pass(5000)
      }
    }
    expect(reads()).toBe(1)
    await watch()
    expect(reads()).toBe(1)
    host.server.outputs.goals = { goals: [goal({ status: "awaiting_approval" })] }
    host.event("/app")
    await host.pass(1000)
    expect(reads()).toBe(2)
    expect(byKey(host.draw(), "tab-goals")!.props.label).toBe("Goals, 1")
    await host.press("tab-goals")
    const opened = reads()
    await watch()
    expect(reads()).toBeGreaterThan(opened + 1)
  })

  test("lists title, status, steps and cost, and the finished ones in a fold that opens in one step", async () => {
    const host = await open(
      [
        goal({ budget: 5, steps: [step({ state: "done" }), step({ id: "s2" })] }),
        goal({ id: "g2", title: "Old one", status: "done", spent: 0.4 }),
        goal({ id: "g3", title: "Dropped one", status: "cancelled", steps: [], spent: 0, unpriced: true }),
      ],
      width,
    )
    const text = words(host.draw())
    for (const part of ["Parse config files", "Running", "1 of 2 steps · $1.20 of $5.00", "Finished"]) expect(text).toContain(part)
    expect(text).not.toContain("Old one")
    await host.press("goals-over")
    for (const part of ["Old one", "1 step", "Done", "$0.40", "Dropped one", "Cancelled", "No plan yet · cost unknown"]) expect(words(host.draw())).toContain(part)
  })

  test("an open goal shows its steps in order with who works, what waits and why it is blocked", async () => {
    const steps = [
      step({ state: "done", worker: "ses_alma", reviewer: "ses_rev", rounds: 2, result: "The lexer reads every token.", reason: "Missed a case." }),
      step({ id: "s2", title: "Write the parser", after: ["s1", "s3"], review: false }),
      step({ id: "s3", title: "Pick the errors", state: "blocked", worker: "ses_alma", reason: "There is no list of errors." }),
    ]
    const host = await open([goal({ steps, coordinator: "ses_lead", reason: "One step is blocked.", branch: "goal/config" })], width)
    await host.press("goal:g1")
    const text = words(host.draw())
    for (const part of ["Read TOML and report errors with their line.", "Running", "One step is blocked.", "Led by Cora", "Branch goal/config"]) expect(text).toContain(part)
    expect(text).toContain("Worker · Alma · reviewed by Rex · 2 review rounds")
    expect(text).toContain("The lexer reads every token.")
    expect(text).not.toContain("Missed a case.")
    expect(text).toContain("Worker · not reviewed")
    expect(text).toContain("Waits for Pick the errors")
    expect(text).toContain("There is no list of errors.")
    expect(text).not.toContain("Write it in src/lexer.ts.")
    expect(text.indexOf("Write the lexer")).toBeLessThan(text.indexOf("Write the parser"))
    expect(byKey(host.draw(), "step:s3")!.props.label).toBe("Pick the errors, Blocked")
    await host.press("goal-back")
    expect(byKey(host.draw(), "goal:g1")).toBeDefined()
  })

  test("a step opens the session of the agent at work on it", async () => {
    const steps = [step({ state: "working", worker: "ses_alma" }), step({ id: "s2", state: "reviewing", worker: "ses_alma", reviewer: "ses_rev" }), step({ id: "s3" })]
    const host = await open([goal({ steps, coordinator: "ses_lead" })], width)
    await host.press("goal:g1")
    await host.press("step:s1")
    await host.press("step:s2")
    await host.press("coordinator")
    expect(host.done.opened.map((spec) => spec.sessionId)).toEqual(["ses_alma", "ses_rev", "ses_lead"])
    expect(byKey(host.draw(), "step:s3")!.props.onPress).toBeUndefined()
  })

  test("a waiting plan is approved, or sent back with what to change", async () => {
    const host = await open([goal({ status: "awaiting_approval", steps: [step()] })], width)
    await host.press("goal:g1")
    const text = words(host.draw())
    expect(text).toContain("The plan waits for your approval")
    expect(text).toContain("Write it in src/lexer.ts.")
    expect(text.indexOf("The plan waits")).toBeLessThan(text.indexOf("Read TOML"))
    expect(byKey(host.draw(), "goal-pause")).toBeUndefined()
    expect(byKey(host.draw(), "goal-change")!.props.disabled).toBe(true)
    await host.press("goal-approve")
    expect(host.sent("approveGoal")).toEqual([{ id: "g1" }])

    const field = () => byKey(host.draw(), "change:g1")!.props.editor
    field().SetText("Split the parser in two.")
    await host.press("goal-change")
    expect(host.sent("changeGoal")).toEqual([{ id: "g1", text: "Split the parser in two." }])
    expect(field().Text()).toBe("")

    field().SetText("Test first.")
    field().KeyPressed.Fire("Enter")
    await host.pass(100)
    expect(host.sent("changeGoal")[1]).toEqual({ id: "g1", text: "Test first." })
  })

  test("a change that fails keeps what was typed", async () => {
    const host = await open([goal({ status: "awaiting_approval" })], width)
    await host.press("goal:g1")
    byKey(host.draw(), "change:g1")!.props.editor.SetText("Test first.")
    host.server.refusals.changeGoal = { ok: false, status: 500, text: "", json: { message: "The plan was approved already" } }
    await host.press("goal-change")
    expect(host.done.toasts.at(-1)).toMatchObject({ variant: "error", description: "The plan was approved already" })
    expect(byKey(host.draw(), "change:g1")!.props.editor.Text()).toBe("Test first.")
  })

  test("cancelling a goal and stopping a step ask first", async () => {
    const host = await open([goal({ steps: [step({ state: "blocked", ask: "Three reviews asked for changes.", rounds: 3 })] })], width)
    await host.press("goal:g1")
    host.reply.confirm = false
    await host.press("goal-cancel-run")
    await host.press("stop:s1")
    expect(host.done.confirms).toHaveLength(2)
    for (const confirm of host.done.confirms) expect(confirm.destructive).toBe(true)
    expect([...host.sent("cancelGoal"), ...host.sent("decideStep")]).toEqual([])
    host.reply.confirm = true
    await host.press("goal-cancel-run")
    await host.press("stop:s1")
    expect(host.sent("cancelGoal")).toEqual([{ id: "g1" }])
    expect(host.sent("decideStep")).toEqual([{ id: "g1", step: "s1", decision: "stop" }])
  })

  test("a step that waits for the human is accepted or given one more round", async () => {
    const host = await open([goal({ steps: [step({ state: "blocked", ask: "Three reviews asked for changes.", rounds: 3 }), step({ id: "s2", state: "failed" })] })], width)
    await host.press("goal:g1")
    expect(words(host.draw())).toContain("Three reviews asked for changes.")
    expect(byKey(host.draw(), "step:s1")!.children.length).toBeGreaterThan(0)
    expect(byKey(host.draw(), "decide:s2")).toBeUndefined()
    await host.press("accept:s1")
    await host.press("again:s1")
    expect(host.sent("decideStep").map((input) => input.decision)).toEqual(["accept", "again"])
    expect(host.done.confirms).toEqual([])
  })

  test("pauses and resumes", async () => {
    const host = await open([goal(), goal({ id: "g2", status: "paused" })], width)
    await host.press("goal:g1")
    await host.press("goal-pause")
    await host.press("goal-back")
    await host.press("goal:g2")
    await host.press("goal-resume")
    expect(host.sent("pauseGoal")).toEqual([
      { id: "g1", paused: true },
      { id: "g2", paused: false },
    ])
  })

  test("one thing is sent at a time", async () => {
    const host = await open([goal()], width)
    await host.press("goal:g1")
    const pause = byKey(host.draw(), "goal-pause")!.props.onPress
    pause()
    expect(byKey(host.draw(), "goal-pause")!.props.disabled).toBe(true)
    pause()
    await host.pass(100)
    expect(host.sent("pauseGoal")).toHaveLength(1)
  })

  test("shows the cost against the limit, and changes it", async () => {
    const host = await open([goal({ budget: 5, spent: 4.5, unpriced: true })], width)
    await host.press("goal:g1")
    const bar = walk(host.draw()).find((node) => node.type === "progressBar")!
    expect(bar.props).toMatchObject({ value: 4.5, max: 5, tone: "warning" })
    expect(words(host.draw())).toContain("$4.50 + unknown of $5.00")
    expect(words(host.draw())).toContain("without a known price")

    for (const typed of ["$8", "", "lots", null]) {
      host.reply.prompt = typed
      await host.press("goal-limit-change")
    }
    expect(host.done.prompts[0]).toMatchObject({ initial: "5" })
    expect(host.sent("limitGoal")).toEqual([{ id: "g1", budget: 8 }, { id: "g1" }])
    expect(host.done.toasts.filter((toast) => toast.variant === "error")).toHaveLength(1)
  })

  test("without a limit there is no bar", async () => {
    const host = await open([goal()], width)
    await host.press("goal:g1")
    expect(words(host.draw())).toContain("$1.20 spent, no limit")
    expect(walk(host.draw()).some((node) => node.type === "progressBar")).toBe(false)
  })

  test("shows the notes with who wrote them", async () => {
    const host = await open([goal({ notes: [{ id: "n1", at: 999_000, agent: "Alma", text: "Comments start with #." }] })], width)
    await host.press("goal:g1")
    for (const part of ["Notes", "Comments start with #.", "Alma · just now"]) expect(words(host.draw())).toContain(part)
  })

  test("an empty tab says what a goal does and starts one", async () => {
    const host = await open([], width)
    expect(words(host.draw())).toContain("A goal is split into steps that your agents work through once you approve the plan.")
    await host.press("start-goal")
    expect(host.done.dialogs).toEqual(["goal"])
    const dialog = () => host.added.dialogs.get("goal").render(fakeView, {}) as Node
    const field = (key: string) => byKey(dialog(), key)!.props.editor
    expect(words(dialog())).toContain("/app")
    expect(byKey(dialog(), "goal-start")!.props.disabled).toBe(true)
    field("goal-text").SetText(" Parse config files. ")
    field("goal-limit").SetText("a lot")
    expect(byKey(dialog(), "goal-limit")!.props.invalid).toBe(true)
    expect(byKey(dialog(), "goal-start")!.props.disabled).toBe(true)
    field("goal-limit").SetText("2")

    host.server.refusals.startGoal = { ok: false, status: 500, text: "", json: { message: "Too many agents at work" } }
    byKey(dialog(), "goal-start")!.props.onPress()
    await host.pass(100)
    expect(host.done.toasts.at(-1)).toMatchObject({ variant: "error", description: "Too many agents at work" })
    expect(field("goal-text").Text()).toBe(" Parse config files. ")
    expect(host.done.dialogs).toEqual(["goal"])

    delete host.server.refusals.startGoal
    host.server.outputs.startGoal = { id: "g1", name: "Cora" }
    host.server.outputs.goals = { goals: [goal({ status: "planning", steps: [] })] }
    byKey(dialog(), "goal-start")!.props.onPress()
    await host.pass(100)
    expect(host.sent("startGoal").at(-1)).toEqual({ text: "Parse config files.", budget: 2 })
    expect(host.done.toasts.at(-1).title).toBe("Started Cora")
    expect(host.done.dialogs).toEqual(["goal", null])
    expect(words(host.draw())).toContain("Planning")
    expect(byKey(host.draw(), "start-goal")).toBeDefined()
  })

  test("says when the goals do not load, and tries again", async () => {
    const host = fakeHost()
    host.server.refusals.goals = { ok: false, status: 500, text: "", json: { message: "The goals file is broken" } }
    host.values.set("tab", "goals")
    host.start(setup)
    const draw = () => host.draw({ width })
    draw()
    await host.pass(100)
    expect(words(draw())).toContain("The goals file is broken")
    delete host.server.refusals.goals
    host.server.outputs.goals = { goals: [goal()] }
    byKey(draw(), "retry")!.props.onPress()
    await host.pass(100)
    expect(words(draw())).toContain("Parse config files")
  })

  test("long texts wrap", async () => {
    const path = `src/${"very-long-folder-name/".repeat(5)}lexer.ts`
    const long = `${"A sentence that goes on. ".repeat(6)}${path}`
    const goals = [
      goal({
        title: long,
        text: long,
        reason: long,
        branch: path,
        status: "awaiting_approval",
        steps: [step({ title: long, brief: long, result: long, reason: long, state: "blocked", ask: long, worker: "ses_alma", after: ["s2"] }), step({ id: "s2", title: long })],
        notes: [{ id: "n1", at: 1, text: long }],
      }),
    ]
    const host = await open(goals, width)
    for (const key of [undefined, "goal:g1"]) {
      if (key) await host.press(key)
      const body = walk(host.draw()).find((node) => String(node.props.key).startsWith("body:goals"))!
      expect(unwrapped(body)).toEqual([])
      expect(unbroken(body, width)).toEqual([])
    }
    const rows = walk(host.draw()).filter((node) => node.props.direction === "row" && walk(node).filter((item) => item.type === "button").length > 1)
    for (const row of rows) expect(row.props.wrap).toBe(true)
  })
})
