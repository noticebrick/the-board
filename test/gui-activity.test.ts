import { describe, expect, test } from "bun:test"
import { emptySnapshot, type Snapshot } from "../src/board.js"
import { setup } from "../src/gui/app.js"
import { noTotals } from "../src/usage.js"
import { byKey, fakeHost, question, words } from "./gui-host.js"

const used = (input: number, cost: number) => ({ ...noTotals(), input, cost })
const task = (over: object = {}) => ({ id: "t1", title: "Add login", status: "working", parent: null, note: "", sessionID: "ses_cleo", createdAt: 1, updatedAt: 1, archived: false, agent: "Cleo", ...over }) as any
const agent = { sessionID: "ses_cleo", name: "Cleo", busy: true, lastActive: 990_000, running: 0, tasks: [], prs: [] } as any
const item = (over: object) => ({ id: "a1", at: 990_000, agent: "Cleo", kind: "command", text: "Something happened", session: "ses_cleo", ...over })

async function open(over: Partial<Snapshot>, tab: string, outputs: object) {
  const host = fakeHost()
  host.values.set("tab", tab)
  host.server.boards.set("/app", { ...emptySnapshot, ...over })
  Object.assign(host.server.outputs, outputs)
  host.start(setup)
  host.draw()
  await host.pass(1000)
  return host
}

describe("usage in the panel", () => {
  const spend = { hash: "h", data: { total: used(2_000_000, 4), untied: used(500_000, 1), agents: { ses_cleo: used(1_000_000, 2.5) }, tasks: { t1: used(1000, 0.25) } } }

  test("of each agent and of the project", async () => {
    const text = words((await open({ agents: [agent] }, "agents", { spend })).draw())
    for (const part of ["2.0M tokens", "$4.00", "1.0M tokens", "$2.50"]) expect(text).toContain(part)
  })

  test("of each task, and what belongs to none", async () => {
    const host = await open({ tasks: [task()] }, "roadmap", { spend })
    expect(words(host.draw())).toContain("2.0M tokens \u00b7 $4.00")
    expect(byKey(host.draw(), "usage")!.props.help).toContain("500k tokens not tied to a task")
    expect(words(host.draw())).not.toContain("$0.25")
    host.reply.menu = "work"
    byKey(host.draw(), "task:t1")!.props.onPress()
    await host.pass(100)
    expect(words(host.draw())).toContain("1.0k tokens \u00b7 $0.25")
  })

  test("is left out when the server has none", async () => {
    const host = await open({ agents: [agent] }, "agents", {})
    expect(byKey(host.draw(), "usage")).toBeUndefined()
    expect(words(host.draw())).toContain("Cleo")
  })
})

describe("the activity feed", () => {
  test("lists what happened by age, and is not sent again", async () => {
    const host = await open({}, "activity", { activity: { hash: "h1", items: [item({ id: "a2", text: "Tests failed", tone: "danger" }), item({ at: 1_000_000 - 7_200_000, text: "Opened a PR" })] } })
    const text = words(host.draw())
    for (const part of ["Last hour", "Tests failed", "Last 24 hours", "Opened a PR", "Cleo \u00b7 2h ago"]) expect(text).toContain(part)
    host.event("/app")
    await host.pass(1000)
    expect(host.server.calls.filter((call) => call.method === "activity").at(-1)!.input).toEqual({ have: "h1" })
  })

  test("says when there is none", async () => {
    expect(words((await open({}, "activity", { activity: { hash: "h", items: [] } })).draw())).toContain("No activity yet")
  })

  test("an item opens what it is about", async () => {
    const items = [item({ id: "c", job: "q7" }), item({ id: "q", kind: "question", question: "q1" }), item({ id: "p", kind: "pr", url: "https://github.com/a/b/pull/1" }), item({ id: "t", kind: "task", task: "t1" }), item({ id: "g", kind: "task", task: "gone" })]
    const host = await open({ tasks: [task()], questions: [question()] }, "activity", { activity: { hash: "h", items } })
    const press = async (id: string) => {
      byKey(host.draw(), `activity:${id}`)!.props.onPress()
      await host.pass(100)
    }
    await press("c")
    expect(host.done.dialogs).toEqual(["output"])
    await press("p")
    expect(host.done.urls).toEqual(["https://github.com/a/b/pull/1"])
    await press("t")
    expect(host.done.menus.at(-1).anchorKey).toBe("activity:t")
    await press("g")
    expect(host.done.opened.at(-1)).toEqual({ server: "local", sessionId: "ses_cleo" })
    await press("q")
    expect(host.values.get("tab")).toBe("questions")
  })
})
