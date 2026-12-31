import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { emptySnapshot, type Snapshot } from "../src/board.js"
import { setup } from "../src/gui/app.js"
import { createFeed, failureOf, type Reply } from "../src/gui/feed.js"
import { age, outcome, stateTone, taskTone } from "../src/gui/format.js"
import { claim, createMergeWatch, createQuestionWatch, howToTell } from "../src/gui/notify.js"
import { answerOf, togglePick } from "../src/gui/view.js"
import { formatAnswer } from "../src/view/answer.js"
import { STATES } from "../src/states.js"
import { byKey, fakeHost, fakeServer, fakeUi, fakeView, question, walk, words } from "./gui-host.js"

const task = (over: object) => ({ id: "t1", title: "Build the parser", status: "working", parent: null, note: "", sessionID: "ses_alma", archived: false, agent: "Alma", createdAt: 1, updatedAt: 1, ...over }) as any
const entry = (over: object = {}) => ({ url: "https://github.com/a/b/pull/12", pr: 12, task: "t1", title: "feat: parser", state: "fixing_ci", note: "", sessionID: "ses_alma", updatedAt: 1, agent: "Alma", ...over }) as any
const board = (over: Partial<Snapshot> = {}): Snapshot => ({ ...emptySnapshot, states: STATES.map((state) => ({ ...state })), ...over })

/** The plugin running against a fake app, with the panel on screen. */
async function open(snapshot: Snapshot, tab?: string) {
  const host = fakeHost()
  host.server.boards.set("/app", snapshot)
  if (tab) host.values.set("tab", tab)
  host.start(setup)
  host.draw()
  await host.pass(100)
  return host
}

const missing: Reply = { ok: false, status: 400, text: '{"_tag":"RpcError","type":"rpc.unavailable","message":"RPC is unavailable: the-board"}', json: { message: "RPC is unavailable: the-board" } }
const offline: Reply = { ok: false, status: 0, text: "", error: "connection refused" }

describe("what a task is waiting for", () => {
  test("is one line on its row, and everything when opened", async () => {
    const work = [{ task: "t1", waits: [], now: [{ kind: "command" as const, text: 'Running "Run tests"', since: 640_000 }], done: [{ text: '"Build" finished', at: 940_000 }] }]
    const host = await open(board({ tasks: [task({})], work }), "roadmap")
    const panel = host.draw()
    expect(words(panel)).toContain('Running "Run tests" · 6m')
    expect(words(panel)).not.toContain('"Build" finished')
    byKey(panel, "work:t1")!.props.onPress()
    expect(words(host.draw())).toContain('"Build" finished · 60s ago')
    host.reply.menu = "work"
    byKey(host.draw(), "task:t1")!.props.onPress()
    await host.pass(10)
    expect(host.done.menus.at(-1).items[0]).toMatchObject({ id: "work", title: "Hide details" })
    expect(words(host.draw())).not.toContain('"Build" finished')
  })

  test("is left out where it is no news, and a note waits among the details", async () => {
    const tasks = [task({ note: "Uses the new lexer." }), task({ id: "t2", title: "Lexer", parent: "t1" })]
    const work = [
      { task: "t1", waits: [{ text: 'Waiting for the subtask "Lexer"' }], now: [], done: [] },
      { task: "t2", waits: [], now: [], done: [], idle: 940_000 },
    ] as any
    const host = await open(board({ tasks, work }), "roadmap")
    for (const part of ["Waiting for the subtask", "Nothing running", "Uses the new lexer."]) expect(words(host.draw())).not.toContain(part)
    host.reply.menu = "work"
    byKey(host.draw(), "task:t1")!.props.onPress()
    await host.pass(10)
    for (const part of ["Waiting for the subtask", "Uses the new lexer."]) expect(words(host.draw())).toContain(part)
  })
})

describe("which questions to tell about", () => {
  test("not the ones already open when the project was first read", () => {
    const watch = createQuestionWatch(5000)
    expect(watch.take("local", "/app", [question({ askedAt: 1000 })])).toEqual([])
    expect(watch.take("local", "/app", [question({ askedAt: 1000 }), question({ id: "q2", askedAt: 6000 })]).map((q) => q.id)).toEqual(["q2"])
  })

  test("a project first heard of through its new question", () => {
    const watch = createQuestionWatch(5000)
    expect(watch.take("local", "/other", [question({ id: "old", askedAt: 4000 }), question({ id: "new", askedAt: 5001 })]).map((q) => q.id)).toEqual(["new"])
  })

  test("once, whichever folder of the project reports it, and per server", () => {
    const watch = createQuestionWatch(0)
    expect(watch.take("local", "/app", [question()])).toHaveLength(1)
    expect(watch.take("local", "/app-worktree", [question()])).toHaveLength(0)
    expect(watch.take("remote", "/app", [question()])).toHaveLength(1)
  })

  test("not one that was settled before it was read, oldest first", () => {
    const watch = createQuestionWatch(0)
    const list = [question({ id: "b", askedAt: 2 }), question({ id: "a", askedAt: 1 }), question({ id: "c", status: "answered" })]
    expect(watch.take("local", "/app", list).map((q) => q.id)).toEqual(["a", "b"])
  })

  test("a merge by the board, once, and none from before the app started", () => {
    const watch = createMergeWatch(5000)
    const merge = (id: string, at: number) => ({ id, at, number: 7, title: "Change 7", url: "https://host/me/app/pulls/7" })
    expect(watch.take("local", [merge("a", 4000), merge("b", 6000)]).map((item) => item.id)).toEqual(["b"])
    expect(watch.take("local", [merge("a", 4000), merge("b", 6000)])).toEqual([])
    expect(watch.take("remote", [merge("b", 6000)])).toHaveLength(1)
  })

  test("how a window tells, and one window claims", () => {
    expect(howToTell({ focused: true, showingQuestions: true })).toBe("nothing")
    expect(howToTell({ focused: true, showingQuestions: false })).toBe("toast")
    expect(howToTell({ focused: false, showingQuestions: true })).toBe("system")
    expect(claim(["a"], "a")).toBeUndefined()
    expect(claim(["a"], "b")).toEqual(["a", "b"])
    expect(claim(Array.from({ length: 100 }, (_, i) => String(i)), "x")).toHaveLength(100)
  })
})

describe("notifications", () => {
  test("a new question is told once while the panel is closed, and opens from the notification", async () => {
    const host = fakeHost()
    host.server.boards.set("/app", board({ questions: [question()] }))
    host.start(setup)
    host.focus(false)
    await host.pass(5000)
    expect(host.done.notified).toHaveLength(0)

    host.server.boards.set("/app", board({ questions: [question(), question({ id: "q2", question: "Ship it?", agent: "Cleo", sessionID: "ses_cleo", askedAt: host.clock.now })] }))
    host.event("/app")
    host.event("/app")
    await host.pass(10_000)
    expect(host.done.notified).toHaveLength(1)
    expect(host.done.toasts).toHaveLength(0)
    expect(host.done.notified[0]).toMatchObject({ title: "Cleo has a question", body: "Ship it?", sessionId: "ses_cleo", server: "local" })

    host.done.notified[0].onClick()
    host.draw()
    await host.pass(10)
    expect(host.done.opened).toEqual([{ server: "local", sessionId: "ses_cleo" }])
    expect(host.done.panels).toEqual([{ id: "board", sessionId: "ses_cleo" }])
    expect(byKey(host.draw(), "send:q2")).toBeDefined()
  })

  test("a project with no open tab, on another server", async () => {
    const host = fakeHost()
    host.start(setup)
    host.focus(false)
    await host.pass(5000)
    host.server.boards.set("/elsewhere", board({ questions: [question({ askedAt: host.clock.now })] }))
    host.event("/elsewhere", "remote")
    await host.pass(10_000)
    expect(host.done.notified).toHaveLength(1)
    expect(host.done.notified[0].server).toBe("remote")
    expect(host.server.calls.at(-1)).toMatchObject({ server: "remote", directory: "/elsewhere" })
  })

  test("nothing while the questions are on screen, a toast on another tab", async () => {
    for (const [tab, toasts] of [["questions", 0], ["queue", 1]] as const) {
      const host = await open(board(), tab)
      host.server.boards.set("/app", board({ questions: [question({ askedAt: host.clock.now })] }))
      host.event("/app")
      await host.pass(400)
      host.draw()
      await host.pass(4000)
      expect(host.done.toasts).toHaveLength(toasts)
      expect(host.done.notified).toHaveLength(toasts)
    }
  })

  test("nothing when another window claimed it", async () => {
    const host = fakeHost()
    host.start(setup)
    host.focus(false)
    await host.pass(5000)
    host.values.set("told", ["local:q1"])
    host.server.boards.set("/app", board({ questions: [question({ askedAt: host.clock.now })] }))
    host.event("/app")
    await host.pass(10_000)
    expect(host.done.notified).toHaveLength(0)
  })

  test("a server that comes back is asked what was missed", async () => {
    const host = fakeHost()
    host.start(setup)
    host.focus(false)
    await host.pass(5000)
    host.servers[0].state = "failed"
    host.serversChanged()
    host.server.boards.set("/app", board({ questions: [question({ askedAt: host.clock.now })] }))
    host.servers[0].state = "ready"
    host.serversChanged()
    await host.pass(10_000)
    expect(host.done.notified).toHaveLength(1)
  })
})

describe("questions", () => {
  test("shows the options with the recommended one marked, and sends it", async () => {
    const host = await open(board({ questions: [question()] }))
    const panel = host.draw()
    expect(words(panel)).toContain("Which database?")
    expect(words(panel)).toContain("Postgres (Recommended)")
    expect(byKey(panel, "option:q1:1")!.props.selected).toBe(true)
    byKey(panel, "send:q1")!.props.onPress()
    await host.pass(100)
    expect(host.server.calls.find((call) => call.method === "answer")).toMatchObject({ input: { id: "q1", answer: "Postgres" }, server: "local", directory: "/app" })
    expect(host.done.toasts.at(-1).title).toBe("Answer sent")
  })

  test("the recommended option counts until the user picks or types", () => {
    expect(answerOf(question(), undefined, "")).toBe("Postgres")
    expect(answerOf(question(), undefined, " DuckDB ")).toBe("DuckDB")
    expect(answerOf(question(), [0], " ")).toBe("SQLite")
    expect(answerOf(question(), [0], "In memory.")).toBe("SQLite\n\nIn memory.")
    expect(answerOf(question({ options: [{ label: "A" }] }), undefined, "")).toBeUndefined()
  })

  test("checkboxes: any number, several recommended", () => {
    const many = question({ multiple: true, options: [{ label: "A", recommended: true }, { label: "B" }, { label: "C", recommended: true }] })
    expect(answerOf(many, undefined, "")).toBe("- A\n- C")
    expect(togglePick(many, undefined, "", 1)).toEqual([0, 1, 2])
    expect(togglePick(many, [0, 2], "", 0)).toEqual([2])
    expect(answerOf(many, [], "")).toBeUndefined()
    expect(answerOf(many, [0, 1], "And D.")).toBe("- A\n- B\n\nAnd D.")
    expect(togglePick(question(), undefined, "", 0)).toEqual([0])
    expect(togglePick(question(), [0], "", 0)).toEqual([0])
    expect(togglePick(question(), [0], "own", 0)).toEqual([])
    expect(formatAnswer([], " x ")).toBe("x")
  })

  test("picks an option on a press", async () => {
    const host = await open(board({ questions: [question()] }))
    byKey(host.draw(), "option:q1:0")!.props.onPress()
    byKey(host.draw(), "send:q1")!.props.onPress()
    await host.pass(100)
    expect(host.server.calls.find((call) => call.method === "answer")!.input.answer).toBe("SQLite")
  })

  test("Enter sends what was typed, and never a recommended answer nobody picked", async () => {
    const host = await open(board({ questions: [question()] }))
    const editor = byKey(host.draw(), "answer:q1")!.props.editor
    editor.KeyPressed.Fire("Enter")
    await host.pass(100)
    expect(host.server.calls.some((call) => call.method === "answer")).toBe(false)
    editor.SetText("DuckDB")
    editor.KeyPressed.Fire("Shift+Enter")
    editor.Insert("For now.")
    editor.KeyPressed.Fire("Enter")
    await host.pass(100)
    expect(host.server.calls.find((call) => call.method === "answer")!.input).toEqual({ id: "q1", answer: "DuckDB\nFor now." })
  })

  test("what was typed for a question stays with it", async () => {
    const host = await open(board({ questions: [question(), question({ id: "q2", question: "Ship it?", askedAt: 2000 })] }))
    const editor = byKey(host.draw(), "answer:q1")!.props.editor
    editor.SetText("DuckDB")
    walk(host.draw()).find((node) => node.props.label === "Ship it?")!.props.onPress()
    expect(byKey(host.draw(), "answer:q2")!.props.editor.Text()).toBe("")
    walk(host.draw()).find((node) => node.props.label === "Which database?")!.props.onPress()
    expect(byKey(host.draw(), "answer:q1")!.props.editor.Text()).toBe("DuckDB")
  })

  test("a pick and typed text do not carry over to the question that opens next", async () => {
    const next = question({ id: "q2", question: "Ship it?", askedAt: 2000 })
    const host = await open(board({ questions: [question(), next] }))
    byKey(host.draw(), "option:q1:0")!.props.onPress()
    byKey(host.draw(), "answer:q1")!.props.editor.SetText("For now.")
    // Answered in another window or by the terminal.
    host.server.boards.set("/app", board({ questions: [question({ status: "answered" }), next] }))
    host.event("/app")
    await host.pass(2000)
    expect(byKey(host.draw(), "answer:q2")!.props.editor.Text()).toBe("")
    byKey(host.draw(), "send:q2")!.props.onPress()
    await host.pass(100)
    expect(host.server.calls.find((call) => call.method === "answer")!.input).toEqual({ id: "q2", answer: "Postgres" })
  })

  test("a side question goes to the agent, and its reply is shown", async () => {
    const host = await open(board({ questions: [question()] }))
    byKey(host.draw(), "aside:q1")!.props.onPress()
    byKey(host.draw(), "side-field:q1")!.props.editor.SetText("How big?")
    byKey(host.draw(), "ask:q1")!.props.onPress()
    host.server.boards.set("/app", board({ questions: [question({ thread: [{ role: "user", text: "How big?", at: 1 }, { role: "assistant", text: "About 2 GB.", at: 2 }] })] }))
    await host.pass(100)
    expect(host.server.calls.find((call) => call.method === "btw")!.input).toEqual({ id: "q1", text: "How big?" })
    expect(words(host.draw())).toContain("About 2 GB.")
  })

  test("dismisses after a confirmation, and keeps the question when it is refused", async () => {
    const host = await open(board({ questions: [question()] }))
    host.reply.confirm = false
    byKey(host.draw(), "dismiss:q1")!.props.onPress()
    await host.pass(100)
    expect(host.server.calls.some((call) => call.method === "dismiss")).toBe(false)
    host.reply.confirm = true
    byKey(host.draw(), "dismiss:q1")!.props.onPress()
    await host.pass(100)
    expect(host.server.calls.some((call) => call.method === "dismiss")).toBe(true)
  })

  test("an answer that fails says why and keeps what was typed", async () => {
    const host = await open(board({ questions: [question()] }))
    const editor = byKey(host.draw(), "answer:q1")!.props.editor
    editor.SetText("DuckDB")
    host.server.fail({ ok: false, status: 500, text: "", json: { message: "disk full" } })
    byKey(host.draw(), "send:q1")!.props.onPress()
    await host.pass(100)
    expect(host.done.toasts.at(-1)).toMatchObject({ variant: "error", description: "disk full" })
    expect(editor.Text()).toBe("DuckDB")
  })
})

describe("roadmap and PRs", () => {
  const work = board({ tasks: [task({}), task({ id: "t2", title: "Old work", status: "completed", archived: true })], entries: [entry(), entry({ url: "https://github.com/a/b/pull/9", pr: 9, state: "waiting_human", title: "docs: guide" })] })

  test("lists tasks with agent, PRs and status, and archived ones on request", async () => {
    const host = await open(work, "roadmap")
    const text = words(host.draw())
    expect(text).toContain("Build the parser")
    expect(text).toContain("Build the parser\nPR #12\nPR #9\nAlma ·\nWorking")
    expect(byKey(host.draw(), "archived")!.props.label).toBe("Archived, 1")
    expect(text).not.toContain("Old work")
    byKey(host.draw(), "archived")!.props.onPress()
    expect(words(host.draw())).toContain("Old work")
  })

  test("shows how far it is, folds what is done, and cuts down to one kind of status", async () => {
    const tasks = [task({}), task({ id: "a", title: "Lexer", status: "completed", parent: "t1" }), task({ id: "b", title: "Errors", status: "blocked", parent: "t1", note: "Needs a spec." }), task({ id: "c", title: "Docs", status: "pending" })]
    const host = await open(board({ tasks }), "roadmap")
    const text = words(host.draw())
    for (const part of ["1 of 4 completed", "25%", "1/2", "Errors", "Needs a spec.", "1 completed"]) expect(text).toContain(part)
    expect(text).not.toContain("Alma · Needs a spec.")
    expect(text).not.toContain("Lexer")
    byKey(host.draw(), "closed:t1")!.props.onPress()
    expect(words(host.draw())).toContain("Lexer")
    byKey(host.draw(), "fold:t1")!.props.onPress()
    expect(words(host.draw())).not.toContain("Errors")
    byKey(host.draw(), "filter:danger")!.props.onPress()
    expect(words(host.draw())).toContain("Errors\nBuild the parser\nNeeds a spec.\nAlma ·\nBlocked")
    expect(byKey(host.draw(), "task:c")).toBeUndefined()
    byKey(host.draw(), "filter:danger")!.props.onPress()
    expect(byKey(host.draw(), "task:c")).toBeDefined()
  })

  test("a chip beside a task opens its pull request", async () => {
    const host = await open(work, "roadmap")
    byKey(host.draw(), "chip:https://github.com/a/b/pull/12")!.props.onPress()
    await host.pass(100)
    expect(host.done.dialogs.length).toBe(1)
    expect(host.done.menus).toEqual([])
  })

  test("deletes a task after saying what goes with it", async () => {
    const host = await open(work, "roadmap")
    host.reply.menu = "delete"
    byKey(host.draw(), "task:t1")!.props.onPress()
    await host.pass(100)
    expect(host.done.confirms[0]).toMatchObject({ body: "This also removes 2 PRs on the board. The PRs stay open on their host.", destructive: true })
    expect(host.server.calls.find((call) => call.method === "deleteTask")!.input).toEqual({ id: "t1" })
  })

  test("offers to archive only what can be archived", async () => {
    const host = await open(board({ tasks: [task({}), task({ id: "done", title: "Done", status: "completed" })] }), "roadmap")
    byKey(host.draw(), "task:t1")!.props.onPress()
    byKey(host.draw(), "closed:")!.props.onPress()
    host.reply.menu = "archive"
    byKey(host.draw(), "task:done")!.props.onPress()
    await host.pass(100)
    const offered = host.done.menus.map((menu) => menu.items.some((item: any) => item.id === "archive"))
    expect(offered).toEqual([false, true])
    expect(host.server.calls.find((call) => call.method === "archive")!.input).toEqual({ id: "done" })
  })

  test("groups PRs with the ones that need a human first, and opens one in the browser", async () => {
    const host = await open(work, "prs")
    const text = words(host.draw())
    expect(text.indexOf("Needs human")).toBeLessThan(text.indexOf("Fixing CI"))
    byKey(host.draw(), "browser:https://github.com/a/b/pull/12")!.props.onPress()
    expect(host.done.urls).toEqual(["https://github.com/a/b/pull/12"])
  })
})

describe("agents and queue", () => {
  const job = { id: "q7", description: "Run the tests", weight: "heavy", sessionID: "ses_alma", state: "running", queuedAt: 1, startedAt: 2, restored: false, paused: false, agent: "Alma" } as any
  const recent = { id: "q6", description: "Build", weight: "light", exitCode: 2, timedOut: false, cancelled: false, finishedAt: 1, peakMb: 5, overBudget: false, sessionID: "ses_alma", agent: "Alma" } as any

  test("goes to an agent's session", async () => {
    const host = await open(board({ agents: [{ sessionID: "ses_cleo", name: "Cleo", busy: true, running: 0, lastActive: null, tasks: [], prs: [] }] }), "agents")
    expect(words(host.draw())).toContain("working now")
    host.reply.menu = "session"
    walk(host.draw()).find((node) => node.props.label === "Cleo")!.props.onPress()
    await host.pass(100)
    expect(host.done.opened).toEqual([{ server: "local", sessionId: "ses_cleo" }])
  })

  test("shows running and finished commands", async () => {
    const host = await open(board({ queue: { ...emptySnapshot.queue, capacity: 5, used: 3, cpuPercent: 12, memPercent: 40, jobs: [job], recent: [recent] } }), "queue")
    const text = words(host.draw())
    for (const part of ["Running", "Run the tests", "Finished", "Failed (exit 2) · Alma · light", "3 of 5 slots in use", "12%"]) expect(text).toContain(part)
  })

  test("offers a new version of the board, and says what it waits for", async () => {
    const version = { commit: "2222222", title: "feat: two", behind: 1, checks: "passed" as const }
    const queue = (restart: object) => board({ queue: { ...emptySnapshot.queue, restart: { phase: "off", auto: false, agents: [], commands: [], ...restart } as any } })
    const host = await open(queue({ update: { version, last: { at: 1, text: "Went back to 1111111 from 3333333: no board", failed: true } } }), "queue")
    host.server.outputs.update = { current: true }
    for (const part of ["New version of the board", "2222222 · feat: two", "Checks passed", "Went back to 1111111"]) expect(words(host.draw())).toContain(part)
    byKey(host.draw(), "update-idle")!.props.onPress()
    await host.pass(100)
    expect(host.server.calls.some((call) => call.method === "update")).toBe(true)
    expect(host.done.toasts.at(-1).title).toBe("The board is up to date")

    const waiting = await open(queue({ phase: "waiting", auto: true, agents: ["Alma"], target: { commit: "2222222", title: "feat: two" }, update: { version } }), "queue")
    const text = words(waiting.draw())
    for (const part of ["Waiting to update", "Update now", "2222222 · feat: two", "Agents: Alma"]) expect(text).toContain(part)
    expect(byKey(waiting.draw(), "update-idle")).toBeUndefined()
  })

  test("words and colors", () => {
    expect([age(0, 10_000), age(0, 240_000), age(0, 3 * 3_600_000), age(0, 3 * 86_400_000)]).toEqual(["now", "4m", "3h", "3d"])
    expect(outcome({ exitCode: 0, timedOut: false, cancelled: false, overBudget: false })).toEqual({ ok: true, text: "Done" })
    expect(outcome({ exitCode: null, timedOut: true, cancelled: false, overBudget: false }).text).toBe("Timed out")
    expect([0, 0.38, 0.5, 1].map(stateTone)).toEqual(["warning", "danger", "accent", undefined])
    expect(["waiting_human", "blocked", "working", "completed", "pending", "a status of a newer plugin"].map(taskTone)).toEqual(["warning", "danger", "accent", "success", undefined, undefined])
  })
})

describe("what the panel says when there is no board", () => {
  test("loading, missing, disconnected and empty", async () => {
    const host = fakeHost()
    host.start(setup)
    expect(words(host.draw())).toContain("Loading the board")
    host.server.fail(missing)
    await host.pass(100)
    expect(words(host.draw())).toContain("The board is not on this server")
    expect(host.added.titlebar.show()).toBeNull()
    host.server.fail(offline)
    byKey(host.draw(), "retry")!.props.onPress()
    await host.pass(100)
    expect(words(host.draw())).toContain("Can't reach this server")
    host.server.fail(undefined)
    byKey(host.draw(), "retry")!.props.onPress()
    await host.pass(100)
    expect(words(host.draw())).toContain("No open questions")
  })

  test("finds a board plugin that starts after the server", async () => {
    const host = fakeHost()
    host.server.fail(missing)
    host.start(setup)
    await host.pass(1000)
    expect(host.added.titlebar.show()).toBeNull()
    host.server.fail(undefined)
    await host.pass(20_000)
    expect(host.added.titlebar.show()).toMatchObject({ label: "Board" })
  })

  test("keeps the last board under a notice when the server goes away", async () => {
    const host = await open(board({ questions: [question()] }))
    host.server.fail(offline)
    for (let i = 0; i < 5; i++) {
      host.draw()
      await host.pass(5000)
    }
    const text = words(host.draw())
    expect(text).toContain("Can't reach this server · showing the board from")
    expect(text).toContain("Which database?")
  })

  test("tells the failures apart", () => {
    expect(failureOf(offline)).toBe("offline")
    expect(failureOf(missing)).toBe("missing")
    expect(failureOf({ ok: false, status: 400, text: '{"type":"rpc.method_not_found","message":"Unknown RPC method"}' })).toBe("no-method")
    expect(failureOf({ ok: false, status: 500, text: "boom" })).toBe("error")
  })
})

describe("loading", () => {
  test("asks only for what it does not hold", async () => {
    const server = fakeServer()
    server.boards.set("/app", board({ tasks: [task({})] }))
    let changes = 0
    const feed = createFeed({ server: "local", directory: "/app", call: (method, input) => server.rpc(method, input, { directory: "/app" }), onChange: () => changes++ })
    await feed.refresh(["tasks"])
    expect(feed.has("tasks")).toBe(true)
    expect(feed.has("entries")).toBe(false)
    await feed.refresh(["tasks"])
    expect(server.calls[1]!.input.have.tasks).toBeString()
    expect(changes).toBe(1)
  })

  test("one request at a time, and what is asked for meanwhile is one more", async () => {
    let out = 0
    let most = 0
    const wants: string[][] = []
    const feed = createFeed({
      server: "local",
      directory: "/app",
      call: async (_method, input: any) => {
        most = Math.max(most, ++out)
        wants.push(input.want)
        await new Promise((resolve) => setTimeout(resolve, 5))
        out--
        return { ok: true, status: 200, text: "", json: { output: { changed: {} } } }
      },
      onChange() {},
    })
    await Promise.all([feed.refresh(["tasks"]), feed.refresh(["entries"]), feed.refresh(["questions"])])
    expect(most).toBe(1)
    expect(wants).toEqual([["tasks"], ["entries", "questions"]])
  })

  test("an older plugin without sync is asked for the whole board", async () => {
    const feed = createFeed({
      server: "local",
      directory: "/app",
      call: async (method) =>
        method === "sync"
          ? { ok: false, status: 400, text: "Unknown RPC method" }
          : { ok: true, status: 200, text: "", json: { output: board({ questions: [question()] }) } },
      onChange() {},
    })
    await feed.refresh(["questions"])
    expect(feed.status()).toBe("ready")
    expect(feed.snapshot().questions).toHaveLength(1)
  })

  test("a panel that is no longer drawn stops polling", async () => {
    const host = await open(board())
    for (let i = 0; i < 6; i++) {
      host.draw()
      await host.pass(5000)
    }
    const drawn = host.server.calls.length
    expect(drawn).toBeGreaterThan(2)
    await host.pass(60_000)
    expect(host.server.calls.length - drawn).toBeLessThanOrEqual(1)
  })
})

describe("the button and the built bundle", () => {
  test("the titlebar button and the tab show the number of open questions", async () => {
    const host = await open(board({ questions: [question(), question({ id: "q2" })] }))
    expect(host.added.titlebar.show()).toMatchObject({ label: "Board 2", title: "Board, 2 open questions" })
    expect(host.added.panel.tabTitle("ses_alma")).toBe("Board 2")
    host.route(null)
    expect(host.added.titlebar.show()).toMatchObject({ label: "Board 2" })
  })

  test("gui/init.js is what plugin.toml names, and draws the board", async () => {
    const root = new URL("../", import.meta.url)
    const manifest = Bun.TOML.parse(readFileSync(new URL("gui/plugin.toml", root), "utf8")) as any
    const code = readFileSync(new URL(`gui/${manifest.entry}`, root), "utf8")
    const module = { exports: {} as any }
    let run: ((ctx: any) => void) | undefined
    const plugin = { defineWindow: (setup: (ctx: any) => void) => ((run = setup), { half: "window" }) }
    // The panel has none of these, and reading one stops it from starting. As parameters they are undefined here too.
    const missing = ["process", "Buffer", "Bun", "window", "document", "globalThis"]
    expect(code).not.toMatch(/(?<![\w.$])(process|Buffer|Bun)\s*[.([]/)
    new Function("module", "exports", "require", ...missing, code)(module, module.exports, (id: string) => (id === "@opencode/ui" ? fakeUi : plugin))
    const host = fakeHost()
    host.server.boards.set("/app", board({ questions: [question()] }))
    host.start(() => run!(host.ctx))
    host.draw()
    await host.pass(100)
    expect(words(host.draw())).toContain("Which database?")
  })
})

test("starts in OpenCode Web, where a plugin hears only its own server", async () => {
  const host = fakeHost(undefined, true)
  host.start(setup)
  host.draw()
  await host.pass(1000)
  const before = host.server.calls.length
  host.event("/app")
  await host.pass(1000)
  expect(host.server.calls.length).toBeGreaterThan(before)
})

test("a project whose plugins are still starting shows its board soon after", async () => {
  const host = fakeHost()
  host.server.fail({ ok: false, status: 400, text: "RPC is unavailable: the-board" })
  host.start(setup)
  await host.pass(1000)
  expect(host.added.titlebar.show()).toBeNull()
  host.server.fail(undefined)
  await host.pass(2000)
  expect(host.added.titlebar.show()).not.toBeNull()
})

test("without a session the board opens in a window, which comes back after a dialog opened from it", async () => {
  const host = fakeHost()
  host.server.boards.set("/app", { ...emptySnapshot, questions: [question()] })
  host.start(setup)
  host.route(null)
  await host.pass(3000)
  expect(host.added.titlebar.show().label).toBe("Board 1")
  host.added.titlebar.run()
  expect(host.done.dialogs).toEqual(["board-window"])
  expect(host.done.panels).toEqual([])
  const node = host.added.dialogs.get("board-window").render(fakeView, {})
  expect(words(node)).toContain("Which database?")
  host.ctx.GetService("Dialog").Open("output")
  host.added.dialogs.get("output").onDismiss()
  host.ctx.GetService("Dialog").Close()
  await host.pass(500)
  expect(host.done.dialogs.at(-1)).toBe("board-window")
  host.added.titlebar.run()
  expect(host.done.dialogs.at(-1)).toBeNull()
})
