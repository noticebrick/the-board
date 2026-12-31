import { describe, expect, test } from "bun:test"
import { emptySnapshot, type Snapshot } from "../src/board.js"
import { setup } from "../src/gui/app.js"
import { byKey, fakeHost, fakeView, words } from "./gui-host.js"

const agent = (over: object = {}) => ({ sessionID: "ses_cleo", name: "Cleo", busy: true, lastActive: 990_000, running: 0, tasks: [], prs: [], ...over }) as any
const job = (over: object = {}) => ({ id: "q7", description: "Run the tests", weight: "light", sessionID: "ses_cleo", state: "running", queuedAt: 900_000, startedAt: 910_000, restored: false, paused: false, agent: "Cleo", ...over }) as any
const queue = (over: object = {}) => ({ ...emptySnapshot.queue, ...over })

async function open(over: Partial<Snapshot>, tab: string) {
  const host = fakeHost()
  host.values.set("tab", tab)
  host.server.boards.set("/app", { ...emptySnapshot, ...over })
  host.start(setup)
  host.draw()
  await host.pass(1000)
  const called = (method: string) => host.server.calls.filter((call) => call.method === method).map((call) => call.input)
  const dialog = (id: string) => host.added.dialogs.get(id).render(fakeView, {})
  return { host, called, dialog }
}

describe("agents in the panel", () => {
  test("a stuck agent says why", async () => {
    const { host } = await open({ agents: [agent({ busy: false, stuck: { kind: "quiet", reason: "quiet for 20 minutes", since: 1 } })] }, "agents")
    expect(words(host.draw())).toContain("Looks stuck: quiet for 20 minutes")
  })

  test("one word says how each is, what waits for the human first", async () => {
    const stopped = { sessionID: "ses_dora", state: "stopped", error: "400 bad request", why: "The provider refused the request." }
    const agents = [agent(), agent({ sessionID: "ses_bo", name: "Bo", busy: false }), agent({ sessionID: "ses_dora", name: "Dora", busy: false, resume: [stopped] }), agent({ sessionID: "ses_eve", name: "Eve", busy: true })]
    const questions = [{ id: "q1", question: "Ship it?", context: "", options: [], status: "pending", sessionID: "ses_eve", agent: "Eve", askedAt: 1, thread: [] }] as any
    const { host, called } = await open({ agents, questions }, "agents")
    const state = (id: string) => words(byKey(host.draw(), `state:${id}`)!)
    expect(["ses_cleo", "ses_bo", "ses_dora", "ses_eve"].map(state)).toEqual(["Working", "Idle", "Stopped on an error", "Needs your answer"])
    expect(words(byKey(host.draw(), "failures")!)).toContain("1 agent stopped on an error")
    expect(words(host.draw())).not.toContain("400 bad request")
    byKey(host.draw(), "resume-error:ses_dora")!.props.onPress()
    expect(words(host.draw())).toContain("400 bad request")
    byKey(host.draw(), "resume-now:ses_dora")!.props.onPress()
    await host.pass(100)
    expect(called("resumeAgent")).toEqual([{ sessionID: "ses_dora", action: "now" }])
  })

  test("sends a message, and stops one that works", async () => {
    const { host, called, dialog } = await open({ agents: [agent()] }, "agents")
    host.reply.menu = "message"
    byKey(host.draw(), "agent-row:ses_cleo")!.props.onPress()
    await host.pass(100)
    expect(byKey(dialog("compose"), "compose-send")!.props.disabled).toBe(true)
    byKey(dialog("compose"), "compose-text")!.props.editor.SetText(" Run them again ")
    byKey(dialog("compose"), "compose-send")!.props.onPress()
    await host.pass(100)
    expect(called("messageAgent")).toEqual([{ sessionID: "ses_cleo", text: "Run them again" }])
    host.reply.menu = "stop"
    byKey(host.draw(), "agent-row:ses_cleo")!.props.onPress()
    await host.pass(100)
    expect(called("stopAgent")).toEqual([{ sessionID: "ses_cleo" }])
  })

  test("shows an agent as a role, but not one that was started with its own", async () => {
    const { host, called } = await open({ agents: [agent()] }, "agents")
    host.server.outputs.roles = { roles: [{ id: "builtin:coordinator", name: "Coordinator", access: "plan", hidden: false }] }
    host.reply.menu = "label"
    host.reply.select = "builtin:coordinator"
    byKey(host.draw(), "agent-row:ses_cleo")!.props.onPress()
    await host.pass(100)
    expect(called("labelAgent")).toEqual([{ sessionID: "ses_cleo", role: "builtin:coordinator" }])
    host.reply.select = ""
    byKey(host.draw(), "agent-row:ses_cleo")!.props.onPress()
    await host.pass(100)
    expect(called("labelAgent").at(-1)).toEqual({ sessionID: "ses_cleo" })
  })

  test("a dismissed message is not sent", async () => {
    const { host, called, dialog } = await open({ agents: [agent()] }, "agents")
    host.reply.menu = "message"
    byKey(host.draw(), "agent-row:ses_cleo")!.props.onPress()
    await host.pass(100)
    byKey(dialog("compose"), "compose-text")!.props.editor.SetText("Never mind")
    host.added.dialogs.get("compose").onDismiss()
    await host.pass(100)
    expect(called("messageAgent")).toEqual([])
  })

  test("starts an agent from a template with a blank", async () => {
    const { host, called, dialog } = await open({}, "agents")
    host.server.outputs.templates = { templates: [{ id: "t1", name: "Release", task: "Release {{version}}.", builtin: false, hidden: false }] }
    host.server.outputs.startAgent = { sessionID: "ses_iris", name: "Iris" }
    host.reply.select = "t1"
    host.reply.prompt = "1.2"
    byKey(host.draw(), "start-agent")!.props.onPress()
    await host.pass(100)
    expect(byKey(dialog("compose"), "compose-text")!.props.editor.Text()).toBe("Release 1.2.")
    byKey(dialog("compose"), "compose-send")!.props.onPress()
    await host.pass(100)
    expect(called("startAgent")).toEqual([{ task: "Release 1.2." }])
    expect(host.done.toasts.at(-1).title).toBe("Started Iris")
  })
})

describe("commands in the panel", () => {
  test("follows the output of a command until it is closed", async () => {
    const { host, called, dialog } = await open({ queue: queue({ jobs: [job()] }) }, "queue")
    host.server.outputs.jobLog = { text: "\x1b[32mcompiling\x1b[0m\n", next: 20, skipped: true, state: "running", exitCode: null }
    byKey(host.draw(), "job:q7")!.props.onPress()
    await host.pass(100)
    for (const part of ["Run the tests", "Running", "compiling", "Earlier output is in the log file."]) expect(words(dialog("output"))).toContain(part)
    expect(words(dialog("output"))).not.toContain("\x1b")
    host.server.outputs.jobLog = { text: "done\n", next: 25, skipped: false, state: "finished", exitCode: 1 }
    await host.pass(1000)
    expect(called("jobLog").slice(0, 2)).toEqual([{ id: "q7" }, { id: "q7", offset: 20 }])
    expect(words(dialog("output"))).toContain("Failed (exit 1)")
    expect(byKey(dialog("output"), "output-cancel")).toBeUndefined()
    byKey(dialog("output"), "output-close")!.props.onPress()
    const before = called("jobLog").length
    await host.pass(5000)
    expect(called("jobLog").length).toBe(before)
  })

  test("cancels a command", async () => {
    const { host, called, dialog } = await open({ queue: queue({ jobs: [job()] }) }, "queue")
    host.server.outputs.jobLog = { text: "", next: 0, skipped: false, state: "running", exitCode: null }
    byKey(host.draw(), "job:q7")!.props.onPress()
    await host.pass(100)
    byKey(dialog("output"), "output-cancel")!.props.onPress()
    await host.pass(100)
    expect(called("cancelJob")).toEqual([{ id: "q7" }])
  })

  test("holds for a restart, and asks before it cuts agents off", async () => {
    const waiting = { phase: "waiting", auto: true, agents: ["Cleo"], commands: ["Run the tests"] } as any
    const { host, called } = await open({ queue: queue({ restart: waiting }) }, "queue")
    for (const part of ["Waiting to restart", "Agents: Cleo", "Commands: Run the tests"]) expect(words(host.draw())).toContain(part)
    host.reply.confirm = false
    byKey(host.draw(), "restart-now")!.props.onPress()
    await host.pass(100)
    expect(host.done.confirms.at(-1).body).toContain("Cleo")
    expect(called("restart")).toEqual([])
    byKey(host.draw(), "restart-cancel")!.props.onPress()
    await host.pass(100)
    expect(called("restart")).toEqual([{ action: "cancel" }])
  })
})
