import { describe, expect, test } from "bun:test"
import { emptySnapshot, type Snapshot } from "../src/board.js"
import { setup } from "../src/gui/app.js"
import { STATES } from "../src/states.js"
import { byKey, fakeHost, fakeView, question, words } from "./gui-host.js"

const REPO = "https://github.com/acme/shop"
const task = (over: object = {}) => ({ id: "t1", title: "Add login", status: "working", parent: null, note: "", sessionID: "ses_cleo", archived: false, agent: "Cleo", createdAt: 1, updatedAt: 1, ...over }) as any
const agent = (over: object = {}) => ({ sessionID: "ses_cleo", name: "Cleo", busy: true, lastActive: 990_000, running: 0, tasks: [], prs: [], ...over }) as any
const issue = (number: number) => ({ number, title: `Issue ${number}`, labels: [], author: "ana", createdAt: 1000, url: `${REPO}/issues/${number}` })
const pull = (number: number) => ({ number, title: `PR ${number}`, labels: [], author: "ana", createdAt: 1000, url: `${REPO}/pull/${number}`, head: `${number}abcdef0` })
const roles = [{ kind: "implement", roles: ["Worker"], standard: "Worker" }, { kind: "review", roles: ["Reviewer"], standard: "Reviewer" }]

async function open(tab: string, over: Partial<Snapshot>, outputs: Record<string, unknown> = {}) {
  const host = fakeHost()
  host.values.set("tab", tab)
  host.server.boards.set("/app", { ...emptySnapshot, states: STATES.map((state) => ({ ...state })), ...over })
  Object.assign(host.server.outputs, { actions: { actions: [], findings: {}, post: {}, roles }, hostItems: { repo: "acme/shop", issues: [], pulls: [] }, ...outputs })
  host.start(setup)
  host.draw()
  await host.pass(1000)
  const press = async (...keys: string[]) => {
    for (const key of keys) {
      const node = byKey(host.draw(), key)
      if (!node) throw new Error(`Nothing has the key ${key}`)
      node.props.onPress()
      await host.pass(200)
    }
  }
  const called = (method: string) => host.server.calls.filter((call) => call.method === method).map((call) => call.input)
  const bar = () => {
    const found = byKey(host.draw(), "select-bar")
    return found && words(found)
  }
  return { host, press, called, bar }
}

describe("several rows at once", () => {
  test("are picked with a press, all of them, and none again", async () => {
    const { host, press, bar } = await open("roadmap", { tasks: [task(), task({ id: "t2", title: "Add logout" })] })
    expect(bar()).toBeUndefined()
    await press("select")
    expect(bar()).toContain("0 selected")
    await press("task:t1")
    expect(byKey(host.draw(), "task:t1")!.props.checked).toBe(true)
    expect(host.done.menus).toEqual([])
    expect(bar()).toContain("1 selected")
    await press("select-all")
    expect(bar()).toContain("2 selected")
    await press("select-all")
    expect(bar()).toContain("0 selected")
    await press("select-stop")
    expect(bar()).toBeUndefined()
  })

  test("are left when the tab changes", async () => {
    const { press, bar } = await open("roadmap", { tasks: [task()] })
    await press("select", "task:t1", "tab-queue")
    expect(bar()).toBeUndefined()
  })

  test("get a status together, and what fails stays picked with its reason", async () => {
    const { host, press, called, bar } = await open("roadmap", { tasks: [task(), task({ id: "t2", title: "Add logout" })] })
    host.reply.menu = "status:paused"
    await press("select", "select-all", "select:status")
    expect(called("saveTask")).toEqual([{ id: "t1", status: "paused" }, { id: "t2", status: "paused" }])
    expect(host.done.toasts.at(-1)).toMatchObject({ variant: "success", title: "Set to On hold: 2 tasks" })
    expect(bar()).toBeUndefined()
    host.server.refusals.saveTask = { ok: false, status: 400, text: "", json: { message: "No such task" } }
    await press("select", "task:t1", "select:status")
    expect(host.done.toasts.at(-1).variant).toBe("error")
    expect(host.done.toasts.at(-1).description).toContain("Add login: ")
    expect(bar()).toContain("1 selected")
  })

  test("delete a task once when its subtask is picked too", async () => {
    const { host, press, called } = await open("roadmap", { tasks: [task(), task({ id: "t2", title: "Form", parent: "t1" })] })
    await press("select", "select-all", "select:delete")
    expect(host.done.confirms.at(-1).title).toBe("Delete 2 tasks?")
    expect(called("deleteTask")).toEqual([{ id: "t1" }])
  })

  test("start an agent on each issue after a question, and close them with one comment", async () => {
    const { host, press, called } = await open("issues", {}, { hostItems: { repo: "acme/shop", issues: [issue(1), issue(2)], pulls: [] } })
    await press("select", "select-all", "select:implement")
    expect(host.done.confirms.at(-1).title).toBe("Implement 2 issues?")
    expect(called("startAction")).toEqual([1, 2].map((number) => ({ kind: "implement", number, role: "Worker" })))
    host.reply.menu = "close"
    host.reply.prompt = "Done elsewhere"
    await press("select", "issue:2", "select-more")
    expect(called("closeItem")).toEqual([{ on: "issue", number: 2, comment: "Done elsewhere" }])
  })

  test("leave a PR of another repository out of what the board does to PRs", async () => {
    const entry = { url: "https://github.com/other/lib/pull/3", pr: 3, title: "Elsewhere", state: "waiting_review", note: "", sessionID: "ses_cleo", updatedAt: 1, task: "", agent: "Cleo" } as any
    const { host, press, called, bar } = await open("prs", { entries: [entry] }, { hostItems: { repo: "acme/shop", issues: [], pulls: [pull(9)] } })
    await press("select", "select-all")
    expect(bar()).toContain("Review (1)")
    await press("select:review")
    expect(called("startAction")).toEqual([{ kind: "review", number: 9, role: "Reviewer", post: false }])
    host.reply.menu = "copy"
    await press("select", "select-all", "select-more")
    expect(host.done.copied.at(-1)).toBe(`${entry.url}\n${REPO}/pull/9`)
  })

  test("message, stop and archive agents, each for those it fits", async () => {
    const { host, press, called, bar } = await open("agents", { agents: [agent(), agent({ sessionID: "ses_bo", name: "Bo", busy: false })] })
    await press("select", "select-all")
    for (const part of ["Message", "Archive (1)", "Stop (1)"]) expect(bar()).toContain(part)
    await press("select:message")
    byKey(host.added.dialogs.get("compose").render(fakeView, {}), "compose-text")!.props.editor.SetText("Report")
    byKey(host.added.dialogs.get("compose").render(fakeView, {}), "compose-send")!.props.onPress()
    await host.pass(200)
    expect(called("messageAgent")).toEqual([{ sessionID: "ses_cleo", text: "Report" }, { sessionID: "ses_bo", text: "Report" }])
    await press("select", "select-all", "select:archive")
    expect(called("archiveAgent")).toEqual([{ sessionID: "ses_bo" }])
  })

  test("cancel commands and run finished ones again", async () => {
    const live = { id: "q1", description: "Build", weight: "light", sessionID: "ses_cleo", state: "running", queuedAt: 1, startedAt: 1, restored: false, paused: false, agent: "Cleo" } as any
    const ended = { id: "q2", description: "Test", weight: "light", sessionID: "ses_cleo", finishedAt: 1, exitCode: 0, agent: "Cleo" } as any
    const { press, called } = await open("queue", { queue: { ...emptySnapshot.queue, jobs: [live], recent: [ended] } })
    await press("select", "select-all", "select:again")
    await press("select", "select-all", "select:cancel")
    expect(called("rerunJob")).toEqual([{ id: "q2" }])
    expect(called("cancelJob")).toEqual([{ id: "q1" }])
  })

  test("answer questions as recommended where something is", async () => {
    const { press, called, bar } = await open("questions", { questions: [question(), question({ id: "q2", options: [] })] })
    await press("select", "select-all")
    expect(bar()).toContain("Answer as recommended (1)")
    await press("select:recommended")
    expect(called("answer")).toEqual([{ id: "q1", answer: "Postgres" }])
  })
})

describe("more on one row", () => {
  test("a task is renamed, moved, noted and given a status from its menu", async () => {
    const { host, press, called } = await open("roadmap", { tasks: [task({ note: "Old" }), task({ id: "t2", title: "Accounts" })] })
    host.reply.menu = "rename"
    host.reply.prompt = "Add sign-in"
    await press("task:t1")
    host.reply.menu = "move"
    host.reply.select = "t2"
    await press("task:t1")
    const Menu = host.ctx.GetService("Menu")
    const { OpenAsync } = Menu
    const picks = ["status", "status:ready"]
    Menu.OpenAsync = async () => picks.shift() ?? null
    await press("task:t1")
    Menu.OpenAsync = OpenAsync
    host.reply.menu = "note"
    await press("task:t1")
    byKey(host.added.dialogs.get("compose").render(fakeView, {}), "compose-text")!.props.editor.SetText("")
    byKey(host.added.dialogs.get("compose").render(fakeView, {}), "compose-send")!.props.onPress()
    await host.pass(200)
    expect(called("saveTask")).toEqual([{ id: "t1", title: "Add sign-in" }, { id: "t1", parent: "t2" }, { id: "t1", status: "ready" }, { id: "t1", note: "" }])
  })

  test("a task cannot go under itself or its subtasks", async () => {
    const { host, press } = await open("roadmap", { tasks: [task(), task({ id: "t2", title: "Form", parent: "t1" }), task({ id: "t3", title: "Other" })] })
    host.reply.menu = "move"
    await press("task:t1")
    expect(host.done.prompts.at(-1).options.map((option: any) => option.label)).toEqual(["Top level", "Other"])
  })

  test("a new task is added, also to an empty roadmap", async () => {
    const { host, press, called } = await open("roadmap", {})
    host.reply.prompt = "Write docs"
    await press("new-task")
    expect(called("saveTask")).toEqual([{ title: "Write docs" }])
  })

  test("a finished command is copied from its menu", async () => {
    const ended = { id: "q2", description: "Test", weight: "light", sessionID: "ses_cleo", finishedAt: 1, exitCode: 0, agent: "Cleo" } as any
    const { host, press } = await open("queue", { queue: { ...emptySnapshot.queue, recent: [ended] } }, { jobLog: { text: "", next: 0, skipped: false, state: "finished", exitCode: 0, command: "bun test" } })
    host.reply.menu = "copy"
    await press("more:job:q2")
    expect(host.done.copied).toEqual(["bun test"])
  })

  test("a PR of another repository has a menu too, without what the board cannot do there", async () => {
    const entry = { url: "https://github.com/other/lib/pull/3", pr: 3, title: "Elsewhere", state: "waiting_review", note: "", sessionID: "ses_cleo", updatedAt: 1, task: "", agent: "Cleo" } as any
    const { host, press, called } = await open("prs", { entries: [entry] })
    host.reply.menu = "remove"
    await press(`more:pr:${entry.url}`)
    expect(host.done.menus.at(-1).items.map((item: any) => item.title)).toEqual(["Open in browser", "Copy link", "Go to Cleo", "Remove from board", "Select"])
    expect(called("remove")).toEqual([{ url: entry.url }])
  })
})
