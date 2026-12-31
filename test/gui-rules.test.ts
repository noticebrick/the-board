import { describe, expect, test } from "bun:test"
import { setup } from "../src/gui/app.js"
import { BUILTIN_ROLES } from "../src/roles.js"
import { byKey, fakeHost, fakeView, words, type Node } from "./gui-host.js"

const roles = BUILTIN_ROLES.map((role) => ({ ...role, builtin: true, hidden: false }))
const rule = (over: object = {}) => ({ id: "r1", name: "Triage", trigger: { type: "issue", label: "bug" }, role: "builtin:worker", roleName: "Worker", task: "Look at {url}", perDay: 5, anyone: false, enabled: true, waiting: 0, spent: false, ...over })
const run = (over: object = {}) => ({ id: "n1", at: 940_000, status: "started", text: "Issue #7: It breaks", agent: "Iris", sessionID: "ses_iris", state: "done", result: "Fixed it.", ...over })

async function settings(rules: object[] = [rule()], server: (host: ReturnType<typeof fakeHost>) => void = () => {}) {
  const host = fakeHost()
  Object.assign(host.server.outputs, {
    accounts: { accounts: [] },
    templates: { templates: [] },
    settings: { capacity: 7, heavyCost: 3, stuckMinutes: 15, maxAgents: 3, reviewRequest: "" },
    roles: { roles },
    rules: { rules, folder: "/work/app", repository: "me/app on GitHub (github.com)" },
    saveRule: { id: "r2" },
    runRule: { status: "started", agent: "Otis" },
  })
  server(host)
  host.start(setup)
  const draw = () => host.added.settings.render(fakeView, {}) as Node
  draw()
  await host.pass(100)
  const called = (method: string) => host.server.calls.filter((call) => call.method === method).map((call) => call.input)
  const dialog = () => host.added.dialogs.get("rule").render(fakeView, {}) as Node
  const press = async (node: Node, key: string) => {
    byKey(node, key)!.props.onPress()
    await host.pass(200)
  }
  const said = (key: string) => words(byKey(draw(), key)!)
  return { host, draw, called, dialog, press, said }
}

const type = (node: Node, key: string, text: string) => byKey(node, key)!.props.editor.SetText(text)

describe("rules in the settings", () => {
  test("lists them with their event, role and last run", async () => {
    const { draw, said } = await settings([
      rule({ last: run() }),
      rule({ id: "r2", name: "Nightly", trigger: { type: "daily", time: "09:00", days: [1, 5] }, anyone: false, waiting: 2, next: 1_000_000 + 7_200_000 }),
      rule({ id: "r3", name: "Red", trigger: { type: "ci" }, problem: "api.github.com is rate limiting this token.", enabled: false }),
    ])
    expect(said("row:rule:r1")).toBe("Triage\nNew issue labelled bug · Worker")
    expect(said("row:run:r1")).toBe("Issue #7: It breaks · 1m ago\nIris: Fixed it.\nOpen")
    expect(said("row:rule:r2")).toContain("Mon, Fri at 09:00 · Worker · 2 waiting · Next in 2h")
    expect(said("row:rule:r3")).toContain("CI fails on the default branch · Worker · api.github.com is rate limiting this token.")
    expect(byKey(draw(), "rule-on:r3")!.props.checked).toBe(false)
    expect(said("row:rules")).toContain("Rules of app · me/app on GitHub (github.com)")
  })

  test("says where a run stands", async () => {
    for (const [over, line] of [
      [{ state: "working" }, "Iris is working"],
      [{ state: "asking" }, "Iris is waiting for your answer"],
      [{ state: "gone" }, "Iris's session is deleted"],
      [{ result: undefined }, "Iris finished"],
      [{ status: "waiting", sessionID: undefined }, "Waiting for room"],
      [{ status: "failed", reason: "The model is not there.", sessionID: undefined }, "Not started: The model is not there."],
    ] as const) {
      const { said } = await settings([rule({ last: run(over) })])
      expect(said("row:run:r1")).toContain(line)
    }
  })

  test("follows a run while the page is open, and stops when it is closed", async () => {
    const { host, draw, called, said } = await settings([rule({ last: run({ state: "working" }) })])
    host.server.outputs.rules = { rules: [rule({ last: run() })], folder: "/work/app" }
    await host.pass(5000)
    expect(said("row:run:r1")).toContain("Iris: Fixed it.")
    await host.pass(20_000)
    const before = called("rules").length
    await host.pass(20_000)
    expect(called("rules")).toHaveLength(before)
    draw()
  })

  test("adds one", async () => {
    const { host, draw, called, dialog, press } = await settings([])
    await press(draw(), "add-rule")
    expect(byKey(dialog(), "rule-save")!.props.disabled).toBe(true)
    expect(byKey(dialog(), "rule-role")!.props.value).toBe("builtin:worker")
    expect(words(dialog())).toContain("Strangers can then start this agent and write text it reads.")
    expect(byKey(dialog(), "rule-anyone")!.props.checked).toBe(false)
    type(dialog(), "rule-name", " Triage ")
    type(dialog(), "rule-label", "bug")
    type(dialog(), "rule-task", "Look at {url}")
    await press(dialog(), "rule-save")
    expect(called("saveRule")).toEqual([{ name: "Triage", trigger: { type: "issue", label: "bug" }, role: "builtin:worker", task: "Look at {url}", perDay: 5, anyone: false }])
    expect(host.done.dialogs.at(-1)).toBeNull()
  })

  test("sets a schedule", async () => {
    const { draw, called, dialog, press } = await settings([])
    await press(draw(), "add-rule")
    byKey(dialog(), "rule-event")!.props.onChange({ value: "daily" })
    expect(byKey(dialog(), "rule-label")).toBeUndefined()
    type(dialog(), "rule-name", "Nightly")
    type(dialog(), "rule-task", "Tidy up")
    type(dialog(), "rule-time", "25:00")
    expect(byKey(dialog(), "rule-save")!.props.disabled).toBe(true)
    type(dialog(), "rule-time", "7:30")
    byKey(dialog(), "rule-day:1")!.props.onChange({ checked: true })
    byKey(dialog(), "rule-per-day")!.props.onChange({ value: "1" })
    await press(dialog(), "rule-save")
    expect(called("saveRule")).toEqual([{ name: "Nightly", trigger: { type: "daily", time: "7:30", days: [1] }, role: "builtin:worker", task: "Tidy up", perDay: 1, anyone: false }])
  })

  test("edits one, and keeps the dialog open when the board refuses it", async () => {
    const { host, draw, called, dialog, press } = await settings([rule()], (host) => (host.server.refusals.saveRule = { ok: false, status: 400, text: "", json: { message: "There is already a rule called that." } }))
    host.reply.menu = "edit"
    await press(draw(), "rule:r1")
    expect(byKey(dialog(), "rule-label")!.props.editor.Text()).toBe("bug")
    byKey(dialog(), "rule-anyone")!.props.onChange({ checked: true })
    await press(dialog(), "rule-save")
    expect(called("saveRule")[0]).toMatchObject({ id: "r1", anyone: true })
    expect(host.done.toasts.at(-1).title).toBe("Could not save the rule")
    expect(host.done.dialogs.at(-1)).toBe("rule")
  })

  test("turns one off, runs it, and deletes it after asking", async () => {
    const { host, draw, called, press } = await settings()
    byKey(draw(), "rule-on:r1")!.props.onChange({ checked: false })
    await host.pass(100)
    expect(called("setRule")).toEqual([{ id: "r1", enabled: false }])
    host.reply.menu = "run"
    await press(draw(), "rule:r1")
    expect(called("runRule")).toEqual([{ id: "r1" }])
    expect(host.done.toasts.at(-1).title).toBe("Started Otis")
    host.reply.menu = "delete"
    host.reply.confirm = false
    await press(draw(), "rule:r1")
    expect(called("removeRule")).toEqual([])
    host.reply.confirm = true
    await press(draw(), "rule:r1")
    expect(host.done.confirms.at(-1).title).toBe('Delete "Triage"?')
    expect(called("removeRule")).toEqual([{ id: "r1" }])
  })

  test("opens the agent of the last run, or tries a failed one again", async () => {
    const done = await settings([rule({ last: run() })])
    await done.press(done.draw(), "rule-open:r1")
    expect(done.host.done.opened).toEqual([{ server: "local", sessionId: "ses_iris" }])
    const failed = await settings([rule({ last: run({ status: "failed", reason: "No model.", sessionID: undefined }) })])
    await failed.press(failed.draw(), "rule-retry:r1")
    expect(failed.called("runRule")).toEqual([{ id: "r1", run: "n1" }])
  })

  test("turns labels and comments on without posting results", async () => {
    const { host, draw, called } = await settings([])
    byKey(byKey(draw(), "row:asks")!, "asks")!.props.onChange({ checked: true })
    await host.pass(100)
    expect(called("saveRule")).toMatchObject([{ trigger: { type: "asked", post: false } }])
  })

  test("leaves the section out for a server whose board has no rules", async () => {
    const { draw } = await settings([], (host) => host.server.unknown.add("rules"))
    expect(byKey(draw(), "rules")).toBeUndefined()
    expect(byKey(draw(), "add-template")).toBeDefined()
  })
})
