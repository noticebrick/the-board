import { describe, expect, test } from "bun:test"
import { emptySnapshot } from "../src/board.js"
import { setup } from "../src/gui/app.js"
import { BUILTIN_ROLES } from "../src/roles.js"
import { byKey, fakeHost, fakeView, walk, words, type Node } from "./gui-host.js"

const WIDTHS = { wide: 480, narrow: 360 }
const agent = (over: object = {}) => ({ sessionID: "ses_cleo", name: "Cleo", busy: true, lastActive: 990_000, running: 0, tasks: [], prs: [], ...over }) as any
const builtin = BUILTIN_ROLES.map((role) => ({ ...role, builtin: true, hidden: false }))
const own = { id: "r1", name: "Docs", instructions: "Write the docs.", access: "full", starts: false, model: { providerID: "acme", id: "small", variant: "high" }, builtin: false, hidden: false }
const roles = [...builtin, own]

const said = (node: Node, key: string) => words(byKey(node, key)!)

async function panel(width: number, server: (host: ReturnType<typeof fakeHost>) => void = () => {}) {
  const host = fakeHost()
  host.values.set("tab", "agents")
  host.server.outputs.roles = { roles: [...roles.slice(0, 2), { ...roles[2]!, hidden: true }, own] }
  host.server.outputs.templates = { templates: [] }
  host.server.outputs.startAgent = { sessionID: "ses_iris", name: "Iris" }
  server(host)
  host.start(setup)
  const draw = () => host.draw({ width })
  draw()
  await host.pass(1000)
  const called = (method: string) => host.server.calls.filter((call) => call.method === method).map((call) => call.input)
  const compose = () => host.added.dialogs.get("compose").render(fakeView, {}) as Node
  /** Opens Start agent and writes a task, leaving the dialog open. */
  const begin = async () => {
    byKey(draw(), "start-agent")!.props.onPress()
    await host.pass(100)
    byKey(compose(), "compose-text")!.props.editor.SetText("Write it down")
  }
  const send = async () => {
    byKey(compose(), "compose-send")!.props.onPress()
    await host.pass(100)
  }
  return { host, draw, called, compose, begin, send }
}

async function settings(server: (host: ReturnType<typeof fakeHost>) => void = () => {}) {
  const host = fakeHost()
  Object.assign(host.server.outputs, {
    accounts: { accounts: [] },
    templates: { templates: [] },
    settings: { capacity: 7, heavyCost: 3, stuckMinutes: 15, maxAgents: 3, reviewRequest: "" },
    roles: { roles },
    saveRole: { id: "r2" },
  })
  host.models.push({ providerId: "zed", modelId: "big", name: "Big", providerName: "Zed" }, { providerId: "acme", modelId: "small", name: "Small", providerName: "Acme" })
  server(host)
  host.start(setup)
  const draw = () => host.added.settings.render(fakeView, {}) as Node
  draw()
  await host.pass(100)
  const called = (method: string) => host.server.calls.filter((call) => call.method === method).map((call) => call.input)
  const dialog = () => host.added.dialogs.get("role").render(fakeView, {}) as Node
  const press = async (node: Node, key: string) => {
    byKey(node, key)!.props.onPress()
    await host.pass(200)
  }
  return { host, draw, called, dialog, press }
}

describe.each(Object.entries(WIDTHS))("roles in the %s panel", (_, width) => {
  test("an agent says its role and who started it", async () => {
    const agents = [agent({ role: "Worker", startedBy: "Alma" }), agent({ sessionID: "ses_b", name: "Bo", startedBy: "Alma" }), agent({ sessionID: "ses_c", name: "Cy", role: "Reviewer" }), agent({ sessionID: "ses_d", name: "Di" })]
    const { draw } = await panel(width, (host) => host.server.boards.set("/app", { ...emptySnapshot, agents }))
    const node = draw()
    expect(said(node, "agent-row:ses_cleo")).toContain("■ Cleo\nWorker · started by Alma\n")
    expect(said(node, "agent-row:ses_b")).toContain("Bo\nStarted by Alma\n")
    expect(said(node, "agent-row:ses_c")).toContain("◎ Cy\nReviewer\n")
    expect(said(node, "agent-row:ses_d")).not.toMatch(/started|Started/)
  })

  test("starts an agent with the picked role", async () => {
    const { host, called, compose, begin, send } = await panel(width)
    await begin()
    const select = byKey(compose(), "compose-choice")!
    expect(select.props.value).toBe("")
    expect(select.props.options.map((option: any) => option.label)).toEqual(["No role", "Coordinator", "Worker", "Docs"])
    expect(words(compose())).toContain("It works in /app, in a session of its own.")
    select.props.onChange({ value: "builtin:worker" })
    expect(byKey(compose(), "compose-choice")!.props.value).toBe("builtin:worker")
    for (const part of ["Edits in its own copy", "It starts from /app, in a session of its own."]) expect(words(compose())).toContain(part)
    await send()
    expect(called("startAgent")).toEqual([{ task: "Write it down", role: "builtin:worker" }])
    expect(host.done.toasts.at(-1).title).toBe("Started Iris")
  })
})

describe("starting without a role", () => {
  test("names the folder the server starts agents in", async () => {
    const { compose, begin } = await panel(WIDTHS.wide, (host) => (host.server.outputs.roles = { roles, folder: "/main" }))
    await begin()
    expect(words(compose())).toContain("It works in /main, in a session of its own.")
  })

  test("sends none when none is picked", async () => {
    const { called, begin, send } = await panel(WIDTHS.wide)
    await begin()
    await send()
    expect(called("startAgent")).toEqual([{ task: "Write it down" }])
  })

  test("offers none on a server whose board has no roles", async () => {
    const { called, compose, begin, send } = await panel(WIDTHS.wide, (host) => host.server.unknown.add("roles"))
    await begin()
    expect(byKey(compose(), "compose-choice")).toBeUndefined()
    await send()
    expect(called("startAgent")).toEqual([{ task: "Write it down" }])
  })
})

describe("roles in the settings", () => {
  test("lists them with what they may do", async () => {
    const { draw } = await settings()
    const node = draw()
    expect(byKey(node, "row:builtin:coordinator")!.props.description).toBe("Works in the project itself · May start agents")
    expect(byKey(node, "row:builtin:reviewer")!.props.description).toBe("Runs checks, edits nothing")
    expect(byKey(node, "row:r1")!.props.description).toBe("Edits in its own copy · Small · high")
  })

  test("adds one with a model picked from the catalog", async () => {
    const { host, draw, called, dialog, press } = await settings()
    await press(draw(), "add-role")
    expect(byKey(dialog(), "role-save")!.props.disabled).toBe(true)
    expect(byKey(dialog(), "role-model")!.props.text).toBe("Same as whoever starts it")
    byKey(dialog(), "role-name")!.props.editor.SetText(" Auditor ")
    byKey(dialog(), "role-instructions")!.props.editor.SetText("Audit it.")
    byKey(dialog(), "role-access:check")!.props.onChange({})
    byKey(dialog(), "role-starts")!.props.onChange({ checked: true })
    expect(walk(dialog()).filter((node) => node.type === "radio" && node.props.checked).map((node) => node.props.text)).toEqual(["Runs checks, edits nothing"])
    host.reply.select = "1"
    await press(dialog(), "role-model")
    expect(host.done.prompts.at(-1).options.map((option: any) => option.label)).toEqual(["Same as whoever starts it", "Small", "Big"])
    expect(host.done.dialogs.at(-1)).toBe("role")
    expect(byKey(dialog(), "role-model")!.props.text).toBe("Big")
    await press(dialog(), "role-save")
    expect(called("saveRole")).toEqual([{ name: "Auditor", instructions: "Audit it.", access: "check", starts: true, model: { id: "big", providerID: "zed" } }])
    expect(host.done.dialogs.at(-1)).toBeNull()
  })

  test("edits one, and keeps its model and variant unless another is picked", async () => {
    const { host, draw, called, dialog, press } = await settings()
    host.reply.menu = "edit"
    await press(draw(), "role:r1")
    expect(byKey(dialog(), "role-instructions")!.props.editor.Text()).toBe("Write the docs.")
    host.reply.select = null
    await press(dialog(), "role-model")
    host.reply.select = "0"
    await press(dialog(), "role-model")
    await press(dialog(), "role-save")
    expect(called("saveRole")).toEqual([{ id: "r1", name: "Docs", instructions: "Write the docs.", access: "full", starts: false, model: own.model }])
    await press(draw(), "role:r1")
    host.reply.select = ""
    await press(dialog(), "role-model")
    await press(dialog(), "role-save")
    expect(called("saveRole")[1]).not.toHaveProperty("model")
  })

  test("hides a built-in one and deletes its own after asking", async () => {
    const { host, draw, called, press } = await settings()
    byKey(draw(), "role:builtin:worker")!.props.onChange({ checked: false })
    await host.pass(100)
    expect(called("hideRole")).toEqual([{ id: "builtin:worker", hidden: true }])
    host.reply.menu = "delete"
    host.reply.confirm = false
    await press(draw(), "role:r1")
    expect(called("removeRole")).toEqual([])
    host.reply.confirm = true
    await press(draw(), "role:r1")
    expect(host.done.confirms.at(-1).title).toBe('Delete "Docs"?')
    expect(called("removeRole")).toEqual([{ id: "r1" }])
  })

  test("sets how many agents work at once", async () => {
    const { host, draw, called } = await settings()
    const select = byKey(draw(), "agents-max")!
    expect(select.props.value).toBe("3")
    expect(select.props.options.map((option: any) => option.value)).toEqual(Array.from({ length: 20 }, (_, index) => String(index + 1)))
    select.props.onChange({ value: "5" })
    await host.pass(100)
    expect(called("saveSettings")).toEqual([{ maxAgents: 5 }])
  })

  test("leaves roles out for a server whose board has none", async () => {
    const { draw } = await settings((host) => {
      host.server.unknown.add("roles")
      host.server.outputs.settings = { capacity: 7, heavyCost: 3, stuckMinutes: 15, reviewRequest: "" }
    })
    const node = draw()
    expect(byKey(node, "roles")).toBeUndefined()
    expect(byKey(node, "agents-max")).toBeUndefined()
    expect(byKey(node, "capacity")).toBeDefined()
    expect(byKey(node, "add-template")!.props.disabled).toBe(false)
  })
})
