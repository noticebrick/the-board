import { describe, expect, test } from "bun:test"
import { emptySnapshot } from "../src/board.js"
import { setup } from "../src/gui/app.js"
import { STATES } from "../src/states.js"
import { byKey, fakeHost, fakeView, walk, words, type Node } from "./gui-host.js"

const REPO = "https://github.com/acme/shop"
const issue = { number: 12, title: "Crash on start", labels: ["bug"], author: "stranger", createdAt: 1000, url: `${REPO}/issues/12` }
const mine = { number: 7, title: "feat: address step", labels: [], author: "bot", createdAt: 1000, url: `${REPO}/pull/7`, head: "abcdef1234" }
const theirs = { number: 9, title: "fix: typo", labels: [], author: "visitor", createdAt: 1000, url: `${REPO}/pull/9`, head: "99999999" }
const entry = { url: mine.url, pr: 7, title: mine.title, state: "waiting_review", note: "", sessionID: "ses_cleo", updatedAt: 1, task: "t1", agent: "Cleo" } as any
const roles = [
  { kind: "implement", roles: ["Worker"], standard: "Worker" },
  { kind: "investigate", roles: ["Reviewer"], standard: "Reviewer" },
  { kind: "review", roles: ["Reviewer"], standard: "Reviewer" },
  { kind: "fix", roles: ["Worker"], standard: "Worker" },
]
const action = (over: object) => ({ id: "a1", kind: "implement", on: "issue", number: 12, url: issue.url, title: issue.title, by: "human", post: false, sessionID: "ses_bo", agent: "Bo", taskID: "implement-issue-12", startedAt: 1000, state: "working", round: 1, ...over })
const reviewed = action({
  id: "r1",
  kind: "review",
  on: "pr",
  number: 7,
  url: mine.url,
  head: mine.head,
  state: "done",
  finishedAt: 2000,
  taskID: "review-pr-7",
  result: { summary: "One bug.", checked: "Read the diff.", findings: ["F1"], fixed: [] },
})
const finding = { id: "F1", priority: "P1", title: "Crash", body: "It crashes.", file: "src/a.ts", line: 3, state: "open", round: 1 }
const detail = { ...issue, body: "It crashes on start.", state: "open", writer: false, comments: [{ author: "ana", body: "Me too.", createdAt: 2000 }] }

async function open(tab: "issues" | "prs", outputs: Record<string, unknown> = {}, narrow = false) {
  const host = fakeHost()
  host.values.set("tab", tab)
  host.server.boards.set("/app", { ...emptySnapshot, states: STATES.map((state) => ({ ...state })), entries: [entry] })
  Object.assign(host.server.outputs, {
    actions: { actions: [], findings: {}, post: {}, roles },
    hostItems: { repo: "acme/shop on GitHub (github.com)", issues: [issue], pulls: [mine, theirs] },
    hostItem: detail,
    startAction: { id: "a1", sessionID: "ses_bo", agent: "Bo" },
    ...outputs,
  })
  host.ctx.GetService("Layout").Narrow = () => narrow
  host.start(setup)
  const draw = () => host.draw(narrow ? { width: 390 } : {})
  draw()
  await host.pass(1000)
  const dialog = (id: string): Node => host.added.dialogs.get(id).render(fakeView, {})
  const press = async (tree: Node, key: string) => {
    const node = byKey(tree, key)
    if (!node) throw new Error(`Nothing has the key ${key}`)
    node.props.onPress()
    await host.pass(200)
  }
  const called = (method: string) => host.server.calls.filter((call) => call.method === method).map((call) => call.input)
  return { host, draw, dialog, press, called }
}

describe("the Issues tab", () => {
  test("lists the open issues with one button, which asks for the role and more before it starts", async () => {
    const { host, draw, dialog, press, called } = await open("issues")
    const text = words(draw())
    for (const part of ["Issues 1", "Crash on start", "#12", "stranger", "bug", "Implement"]) expect(text).toContain(part)
    expect(walk(draw()).filter((node) => node.type === "badge").map((node) => node.props.text)).toEqual(["bug"])
    await press(draw(), "implement:issue:12")
    const start = dialog("start-action")
    expect(words(start)).toContain("Implement issue #12")
    expect(words(start)).toContain("stranger has no write access to this repository.")
    expect(byKey(start, "start-post")).toBeUndefined()
    byKey(start, "start-instruction")!.props.editor.SetText("Add a test")
    await press(dialog("start-action"), "start-confirm")
    expect(called("startAction")).toEqual([{ kind: "implement", number: 12, role: "Worker", instruction: "Add a test" }])
    expect(host.done.toasts.at(-1).title).toBe("Bo is implementing #12")
  })

  test("says who works on an issue instead of offering the button", async () => {
    const { draw } = await open("issues", { actions: { actions: [action({})], findings: {}, post: {}, roles } })
    expect(words(draw())).toContain("Bo is implementing")
    expect(byKey(draw(), "implement:issue:12")).toBeUndefined()
  })

  test("opens an issue with its text, comments and result, and posts the result after it was read", async () => {
    const done = action({ kind: "investigate", state: "done", finishedAt: 2000, result: { summary: "The cause is a null.", checked: "Ran it.", findings: [], fixed: [] } })
    const { host, draw, dialog, press, called } = await open("issues", { actions: { actions: [done], findings: {}, post: {}, roles }, resultText: { text: "## Investigation of #12" }, postResult: { url: "x" } })
    await press(draw(), "issue:12")
    const window = () => dialog("issue")
    for (const part of ["#12 Crash on start", "It crashes on start.", "Me too.", "1 comment", "The cause is a null.", "Ran it.", "Investigated by Bo", "not posted"]) expect(words(window())).toContain(part)
    await press(window(), "post:a1")
    const compose = dialog("compose")
    expect(byKey(compose, "compose-text")!.props.editor.Text()).toBe("## Investigation of #12")
    byKey(compose, "compose-text")!.props.editor.SetText("Edited")
    await press(dialog("compose"), "compose-send")
    expect(called("postResult")).toEqual([{ id: "a1", text: "Edited" }])
    // The window of the issue is back.
    expect(host.done.dialogs.at(-1)).toBe("issue")
  })

  test("offers the other actions and a goal for the issue in the menu", async () => {
    const { host, draw, dialog, press } = await open("issues")
    await press(draw(), "issue:12")
    host.reply.menu = "goal"
    await press(dialog("issue"), "item-more")
    expect(host.done.menus.at(-1).items.map((item: any) => item.title).filter(Boolean)).toEqual(["Investigate", "Start goal", "Comment", "Close issue"])
    expect(byKey(dialog("goal"), "goal-text")!.props.editor.Text()).toBe(`Resolve issue #12: Crash on start\n${issue.url}`)
  })

  test("closes an issue after asking, with the comment typed there", async () => {
    const { host, draw, dialog, press, called } = await open("issues")
    await press(draw(), "issue:12")
    // The window's own "Close" only closes the window.
    await press(dialog("issue"), "item-close")
    expect([called("closeItem"), host.done.prompts]).toEqual([[], []])
    await press(draw(), "issue:12")
    host.reply.menu = "close"
    host.reply.prompt = "Not ours"
    await press(dialog("issue"), "item-more")
    expect(called("closeItem")).toEqual([{ on: "issue", number: 12, comment: "Not ours" }])
  })

  test("says in one line that nothing is signed in, with the way to the settings", async () => {
    const { host, draw, press } = await open("issues", { hostItems: { issues: [], pulls: [], problem: "No account for github.com.", signIn: true } })
    expect(words(draw())).toContain("No account for github.com.")
    await press(draw(), "issues-signin")
    expect(host.done.settings).toEqual(["board"])
  })

  test("is left out for a server whose board has no issues", async () => {
    const host = fakeHost()
    host.values.set("tab", "issues")
    host.server.unknown.add("actions")
    host.server.unknown.add("hostItems")
    host.start(setup)
    host.draw()
    await host.pass(1000)
    expect(byKey(host.draw(), "tab-issues")).toBeUndefined()
    expect(byKey(host.draw(), "tab-prs")!.props.selected).toBe(true)
  })
})

describe("the PRs tab", () => {
  test("lists the repository's other pull requests apart, with Review", async () => {
    const { draw, dialog, press, called } = await open("prs")
    const text = words(draw())
    expect(text.indexOf("Open on the repository")).toBeGreaterThan(text.indexOf("feat: address step"))
    expect(text).toContain("fix: typo")
    expect(text.match(/feat: address step/g)).toHaveLength(1)
    await press(draw(), "review:pr:9")
    expect(byKey(dialog("start-action"), "start-post")!.props.checked).toBe(false)
    byKey(dialog("start-action"), "start-post")!.props.onChange({ checked: true })
    await press(dialog("start-action"), "start-confirm")
    expect(called("startAction")).toEqual([{ kind: "review", number: 9, role: "Reviewer", post: true }])
  })

  test("offers Fix for open findings, and says who has the pull request", async () => {
    const { draw, dialog, press } = await open("prs", { actions: { actions: [reviewed], findings: { [mine.url]: [finding] }, post: {}, roles } })
    expect(words(draw())).toContain("Reviewed by Bo · 1 finding (1 P1) · not posted")
    expect(byKey(draw(), "review:pr:7")).toBeUndefined()
    await press(draw(), "fix:pr:7")
    expect(words(dialog("start-action"))).toContain("Cleo has this pull request and gets the work.")
    expect(byKey(dialog("start-action"), "start-role")).toBeUndefined()
  })

  test("shows the result with its findings in the review window, and merges only the board's own", async () => {
    const review = { url: mine.url, number: 7, title: mine.title, state: "OPEN", draft: false, head: mine.head, branch: "b", base: "main", review: "NONE", conflicts: "none", checks: [], blocked: null, methods: [{ id: "merge", label: "Merge" }], files: [], fileCount: 0, additions: 0, deletions: 0, omitted: 0 }
    const { draw, dialog, press } = await open("prs", { actions: { actions: [reviewed], findings: { [mine.url]: [finding] }, post: {}, roles }, prReview: review })
    await press(draw(), `pr:${mine.url}`)
    const window = dialog("review")
    for (const part of ["One bug.", "F1 · P1 · Crash", "src/a.ts:3", "Post review"]) expect(words(window)).toContain(part)
    // What has to be fixed comes before the merge, and the finished review asks for attention.
    expect(byKey(window, "item-fix")!.props.variant).toBe("primary")
    expect(byKey(window, "review-merge")!.props.variant).toBe("neutral")
    expect(walk(window).some((node) => node.props.fill === "status-warning")).toBe(true)
    expect(byKey(window, "review-session")!.props.text).toBe("Go to Cleo")
    expect(byKey(window, "session:r1")!.props.text).toBe("Go to Bo")
    expect(words(window)).not.toContain("No review")
    await press(draw(), `other:9`)
    expect(byKey(dialog("review"), "review-merge")).toBeUndefined()
  })

  test("keeps Merge the main button when the review found nothing", async () => {
    const review = { url: mine.url, number: 7, title: mine.title, state: "OPEN", draft: false, head: mine.head, branch: "b", base: "main", review: "NONE", conflicts: "none", checks: [], blocked: null, methods: [{ id: "merge", label: "Merge" }], files: [], fileCount: 0, additions: 0, deletions: 0, omitted: 0 }
    const clean = { ...reviewed, result: { ...reviewed.result!, findings: [] } }
    const { draw, dialog, press } = await open("prs", { actions: { actions: [clean], findings: {}, post: {}, roles }, prReview: review })
    expect(walk(draw()).some((node) => node.props.fill === "status-success")).toBe(true)
    await press(draw(), `pr:${mine.url}`)
    expect(byKey(dialog("review"), "review-merge")!.props.variant).toBe("primary")
  })

  test("on a narrow screen puts the links of the window into the menu", async () => {
    const review = { url: mine.url, number: 7, title: mine.title, state: "OPEN", draft: false, head: mine.head, branch: "b", base: "main", review: "NONE", conflicts: "none", checks: [], blocked: null, methods: [], files: [], fileCount: 0, additions: 0, deletions: 0, omitted: 0 }
    const { host, draw, dialog, press } = await open("prs", { prReview: review }, true)
    await press(draw(), `pr:${mine.url}`)
    expect(byKey(dialog("review"), "review-browser")).toBeUndefined()
    await press(dialog("review"), "item-more")
    expect(host.done.menus.at(-1).items.map((item: any) => item.title).filter(Boolean)).toEqual(["Fix", "Comment", "Open in browser", "Go to Cleo", "Close PR"])
  })

  test("leads from a task and from an agent to the issue the board started them on", async () => {
    const { host, draw, dialog, press } = await open("prs", { actions: { actions: [action({})], findings: {}, post: {}, roles } })
    const task = { id: "implement-issue-12", title: "Implement issue #12", status: "working", note: "", parent: null, archived: false, createdAt: 1, updatedAt: 1, sessionID: "ses_bo", agent: "Bo" } as any
    const agent = { sessionID: "ses_bo", name: "Bo", busy: true, lastSeen: 1, tasks: [], prs: [] } as any
    host.server.boards.set("/app", { ...emptySnapshot, states: STATES.map((state) => ({ ...state })), tasks: [task], agents: [agent] })
    for (const [tab, row] of [["roadmap", "task:implement-issue-12"], ["agents", "agent-row:ses_bo"]] as const) {
      await press(draw(), `tab-${tab}`)
      await host.pass(1000)
      host.reply.menu = "about"
      await press(draw(), row)
      expect(host.done.menus.at(-1).items.map((item: any) => item.title)).toContain("Open issue #12")
      expect(words(dialog("issue"))).toContain("It crashes on start.")
    }
  })

  test("keeps the rows as they were when the repository cannot be read", async () => {
    const { draw } = await open("prs", { hostItems: { issues: [], pulls: [], problem: "No account.", signIn: true } })
    expect(words(draw())).not.toContain("No account.")
    expect(walk(draw()).filter((node) => node.type === "button").map((node) => node.props.text)).not.toContain("Review")
  })
})

describe("the codebase audit", () => {
  const found = (over: object) => ({ ...finding, audit: "au1", ...over })
  const audit = action({ id: "au1", kind: "audit", on: "project", number: undefined, url: undefined, title: "Codebase audit", state: "done", finishedAt: 2000, taskID: "codebase-audit", result: { summary: "Three problems.", checked: "src.", findings: ["F1", "F2", "F3"], fixed: [] } })
  const findings = {
    audit: [
      found({ id: "F1", state: "fixed", claimed: 3000, report: { by: "Alma", session: "ses_alma", how: "abc1234 checks the street" } }),
      found({ id: "F2", title: "Leak" }),
      found({ id: "F3", title: "Race", state: "fixed", checkedBy: "human" }),
    ],
  }

  test("tells what is only said to be fixed, and lets a person mark findings as fixed and reopen them", async () => {
    const { draw, dialog, press, called } = await open("issues", { actions: { actions: [audit], findings, post: {}, roles }, dismissFinding: {} })
    expect(words(draw())).toContain("1 open: 1 P1 · 2 fixed, 1 not checked yet")
    await press(draw(), "audit")
    const window = () => dialog("audit")
    for (const part of ["1 open finding", "1 fixed, not checked yet", "fixed, not checked yet", "Reported by Alma: abc1234 checks the street", "Show 1 fixed or dismissed"]) expect(words(window())).toContain(part)
    await press(window(), "fixed:F2")
    await press(window(), "fixed:F1")
    await press(window(), "reopen:F1")
    await press(window(), "closed-findings")
    expect(words(window())).toContain("Marked as fixed by you")
    expect(byKey(window(), "fixed:F3")).toBeUndefined()
    await press(window(), "reopen:F3")
    expect(called("dismissFinding")).toEqual([{ id: "F2", fixed: true }, { id: "F1", fixed: true }, { id: "F1", reopen: true }, { id: "F3", reopen: true }])
  })
})
