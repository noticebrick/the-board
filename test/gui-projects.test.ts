import { describe, expect, test } from "bun:test"
import { emptySnapshot } from "../src/board.js"
import { setup } from "../src/gui/app.js"
import type { ProjectAgent, ProjectBoard, Projects } from "../src/projects.js"
import { byKey, fakeHost, question, walk, words, type Node } from "./gui-host.js"

const agent = (over: Partial<ProjectAgent> = {}): ProjectAgent => ({ sessionID: "ses_alma", name: "Alma", state: "working", work: "Write the lexer", ...over })
const project = (over: Partial<ProjectBoard> = {}): ProjectBoard => ({ id: "p1", name: "app", directory: "/app", agents: [agent()], questions: 0, plans: 0, decisions: 0, ...over })
const list = (projects: ProjectBoard[], known = 2): Projects => ({ known, projects })

const BOTH = list([
  project({ agents: [agent()] }),
  project({
    id: "p2",
    name: "site",
    directory: "/site",
    questions: 1,
    plans: 1,
    agents: [
      agent({ sessionID: "ses_bram", name: "Bram", state: "waiting", note: "Which database?", question: "q9", since: 900_000 }),
      agent({ sessionID: "ses_cora", name: "Cora", state: "waiting", note: "Plan to approve: Parse config", goal: "g1", since: 800_000, directory: "/site-copy" }),
      agent({ sessionID: "ses_dara", name: "Dara", state: "stuck", note: "Quiet with unfinished work", work: "Fix the menu" }),
      agent({ sessionID: "ses_enzo", name: "Enzo", state: "resting", role: "Reviewer", work: undefined, lastActive: 1_000_000 - 3_600_000 }),
    ],
  }),
])

const WIDTHS = [
  ["wide", 480],
  ["narrow", 390],
] as const

/** The panel on the Agents tab, with this list on the server. */
async function open(data: Projects | undefined, width = 480, all = true) {
  const host = fakeHost()
  host.server.boards.set("/app", emptySnapshot)
  if (data) host.server.outputs.projects = { hash: "h1", data }
  else host.server.unknown.add("projects")
  host.values.set("tab", "agents")
  host.values.set("allProjects", all)
  host.start(setup)
  const draw = () => host.draw({ width })
  draw()
  await host.pass(100)
  const press = async (key: string) => {
    const node = byKey(draw(), key)
    if (!node) throw new Error(`nothing has the key ${key}`)
    node.props.onPress()
    await host.pass(100)
  }
  const scope = async (value: string) => {
    byKey(draw(), "scope-switch")!.props.onChange({ value })
    await host.pass(100)
  }
  const asked = () => host.server.calls.filter((call) => call.method === "projects")
  /** The panel as the app draws it once that session is the one on screen. */
  const follow = async (sessionId: string, directory: string) => {
    host.sessions.push({ id: sessionId, serverId: "local", directory })
    const panel = () => host.draw({ sessionId, directory, width })
    for (let i = 0; i < 2; i++) {
      panel()
      await host.pass(100)
    }
    return panel()
  }
  return { ...host, draw, press, scope, asked, follow }
}

const keys = (node: Node) => walk(node).map((item) => String(item.props.key))

describe.each(WIDTHS)("all projects, %s", (_name, width) => {
  test("the switch shows this project or all of them, and is remembered", async () => {
    const host = await open(BOTH, width, false)
    const control = byKey(host.draw(), "scope-switch")!
    expect(control.props.value).toBe("this")
    expect(control.props.items.map((item: any) => item.label)).toEqual(["This project", "All projects 2"])
    expect(words(host.draw())).toContain("No agents yet")

    await host.scope("all")
    expect(host.values.get("allProjects")).toBe(true)
    expect(byKey(host.draw(), "scope-switch")!.props.value).toBe("all")
    expect(words(host.draw())).toContain("Needs you")
    expect(byKey(host.draw(), "start-agent")).toBeUndefined()

    await host.scope("this")
    expect(words(host.draw())).toContain("No agents yet")
  })

  test("puts who needs the human first, the longest waiting on top, then one group per project", async () => {
    const host = await open(BOTH, width)
    const order = keys(host.draw()).filter((key) => /^(needs-you|project-agent:|project-head:)/.test(key))
    expect(order).toEqual(["needs-you", "project-agent:p2:ses_cora", "project-agent:p2:ses_bram", "project-head:p1", "project-agent:p1:ses_alma", "project-head:p2", "project-agent:p2:ses_dara", "project-agent:p2:ses_enzo"])
    const text = words(host.draw())
    for (const part of ["Which database?", "Plan to approve: Parse config", "site · ", "1 working", "1 question · 1 plan to approve", "Write the lexer", "working now", "Looks stuck: Quiet with unfinished work", "Reviewer · active 60m ago"])
      expect(text).toContain(part)
    // Flat: no row is folded away.
    expect(walk(host.draw()).some((node) => node.type === "icon" && node.text?.startsWith("chevron"))).toBe(false)
  })

  test("a press opens the session, and what waits for the human in that project's board", async () => {
    const host = await open(BOTH, width)
    await host.press("project-agent:p1:ses_alma")
    expect(host.done.opened).toEqual([{ server: "local", sessionId: "ses_alma" }])
    expect(host.done.panels).toEqual([])

    await host.press("project-agent:p2:ses_bram")
    expect(host.done.opened.at(-1)).toEqual({ server: "local", sessionId: "ses_bram" })
    expect(host.done.panels.at(-1)).toEqual({ id: "board", sessionId: "ses_bram" })
    expect(host.values.get("tab")).toBe("questions")
  })

  test("a plan to approve opens its goal on that project's Goals tab", async () => {
    const host = await open(BOTH, width)
    host.server.boards.set("/site-copy", emptySnapshot)
    host.server.outputs.goals = { goals: [{ id: "g1", title: "Parse config", text: "Read TOML.", status: "awaiting_approval", steps: [], notes: [], createdAt: 1, updatedAt: 1, spent: 0, unpriced: false, names: {} }] }
    await host.press("project-agent:p2:ses_cora")
    expect(host.done.panels.at(-1)).toEqual({ id: "board", sessionId: "ses_cora" })
    expect(host.values.get("tab")).toBe("goals")
    expect(words(await host.follow("ses_cora", "/site-copy"))).toContain("The plan waits for your approval")
  })

  test("the question that is pressed is the one that opens", async () => {
    const host = await open(BOTH, width)
    host.server.boards.set("/site", { ...emptySnapshot, questions: [question({ id: "q8", question: "An older one?", askedAt: 1 }), question({ id: "q9", askedAt: 2 })] })
    await host.press("project-agent:p2:ses_bram")
    const panel = await host.follow("ses_bram", "/site")
    expect(byKey(panel, "answer:q9")).toBeDefined()
    expect(byKey(panel, "answer:q8")).toBeUndefined()
  })

  test("long texts wrap", async () => {
    const path = `src/${"very-long-folder-name/".repeat(5)}lexer.ts`
    const host = await open(list([project({ name: path, error: path, agents: [agent({ state: "waiting", note: path }), agent({ sessionID: "s2", work: path })] })]), width)
    const long = walk(host.draw()).filter((node) => node.type === "text" && (node.text?.length ?? 0) > 40)
    expect(long.filter((node) => !node.props.wrap && !node.props.truncate)).toEqual([])
    expect(long.filter((node) => node.text!.split(/\s/).some((word) => word.length > 40))).toEqual([])
  })
})

test("a server with one project has no switch, also when all projects were chosen before", async () => {
  const host = await open(list([project()], 1))
  expect(byKey(host.draw(), "scope-switch")).toBeUndefined()
  expect(words(host.draw())).toContain("No agents yet")
})

test("an older server has no switch, and is asked again only now and then", async () => {
  const host = await open(undefined)
  for (let i = 0; i < 4; i++) {
    host.draw()
    await host.pass(5000)
  }
  expect(byKey(host.draw(), "scope-switch")).toBeUndefined()
  expect(words(host.draw())).toContain("No agents yet")
  expect(host.asked()).toHaveLength(1)
})

test("the list is read while the Agents tab is open, and is sent again only when it changed", async () => {
  const host = await open(BOTH)
  host.draw()
  await host.pass(5000)
  expect(host.asked().length).toBeGreaterThan(1)
  expect(host.asked()[0]!.input).toEqual({})
  expect(host.asked().at(-1)!.input).toEqual({ have: "h1" })
  host.server.outputs.projects = { hash: "h1" }
  host.draw()
  await host.pass(5000)
  expect(words(host.draw())).toContain("Needs you")
})

test("says when the list does not load, and keeps the switch to get back", async () => {
  const host = await open(BOTH, 480, true)
  host.server.refusals.projects = { ok: false, status: 500, text: "", json: { message: "The storage is broken" } }
  const fresh = fakeHost(host.server)
  fresh.values.set("tab", "agents")
  fresh.values.set("allProjects", true)
  fresh.start(setup)
  fresh.draw()
  await fresh.pass(100)
  expect(words(fresh.draw())).toContain("The storage is broken")
  expect(byKey(fresh.draw(), "scope-switch")).toBeDefined()
  delete host.server.refusals.projects
  byKey(fresh.draw(), "retry")!.props.onPress()
  await fresh.pass(100)
  expect(words(fresh.draw())).toContain("Needs you")
})
