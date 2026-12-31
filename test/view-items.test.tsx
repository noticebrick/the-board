/** @jsxImportSource @opentui/solid */
import { describe, expect, test } from "bun:test"
import { testRender, useRenderer } from "@opentui/solid"
import { createWebHost } from "../src/web/host.tsx"
import { emptySnapshot } from "../src/board.ts"
import { STATES } from "../src/states.ts"
import type { Action, ActionsView, HostItems } from "../src/action-text.ts"

const url = (path: string) => `https://host/me/app/${path}`
const made = Date.now() - 3_600_000
const issue = { number: 12, title: "Crash on start", labels: ["bug", "crash"], author: "mira", createdAt: made, url: url("issues/12") }
const outside = { number: 9, title: "Typo in the guide", labels: [], author: "lee", createdAt: made, url: url("pulls/9"), head: "abc1234", branch: "typo", base: "main" }
const mine = { url: url("pulls/7"), pr: 7, task: "t", title: "Address step", state: "waiting_review", note: "", sessionID: "s1", updatedAt: made, agent: "Arya" }

const roles: ActionsView["roles"] = [
  { kind: "implement", roles: ["Worker"], standard: "Worker" },
  { kind: "investigate", roles: ["Reviewer"], standard: "Reviewer" },
  { kind: "review", roles: ["Reviewer"], standard: "Reviewer" },
  { kind: "fix", roles: ["Worker"], standard: "Worker" },
]

const reviewed: Action = {
  id: "r1", kind: "review", on: "pr", number: 7, url: mine.url, title: mine.title, by: "human", post: false, sessionID: "s2", agent: "Deniz", startedAt: made, finishedAt: made, state: "done", head: "abc1234", round: 1,
  result: { summary: "Crashes without a street.", checked: "Read the diff.", findings: ["F1"], fixed: [] },
}

async function open({ width = 100, older = false, actions = [] as Action[], audited = [] as object[] } = {}) {
  const calls: [string, unknown][] = []
  const said = (name: string) => calls.filter(([called]) => called === name).map(([, input]) => input)
  const record = (name: string, answer: unknown) => async (input?: unknown) => (calls.push([name, input]), answer)
  const lists: HostItems = { repo: "me/app on Gitea (host)", issues: [issue], pulls: [outside, { ...outside, number: 7, url: mine.url, title: mine.title, author: "me" }] }
  const view: ActionsView = { actions, findings: { audit: audited as never, [mine.url]: actions.length ? [{ id: "F1", priority: "P1", title: "No street", body: "It throws.", state: "open", round: 1 }] : [] }, post: {}, roles }
  const review = { url: "", number: 9, title: outside.title, state: "OPEN", draft: false, head: "abc1234", branch: "typo", base: "main", review: "NONE", conflicts: "none", checks: [], blocked: null, methods: [{ id: "merge", label: "Merge" }], files: [], fileCount: 0, additions: 0, deletions: 0, omitted: 0 }
  const api: any = {
    list: async () => ({ ...emptySnapshot, states: STATES.map(({ id, label, urgency }) => ({ id, label, urgency })), entries: [mine] }),
    onUpdated: () => () => {},
    projectAccounts: async () => ({ rows: [] }),
    prReview: record("prReview", review),
    ...(older
      ? {}
      : {
          actions: async () => view,
          hostItems: async () => lists,
          hostItem: async ({ on, number }: { on: string; number: number }) => ({ ...(on === "issue" ? issue : outside), number, body: "Saving an empty name crashes.", state: "open", comments: [{ author: "jonas", body: "Same here.", createdAt: made }], writer: false }),
          startAction: record("startAction", { id: "a1", sessionID: "s3", agent: "Mira" }),
          commentItem: record("commentItem", {}),
          closeItem: record("closeItem", {}),
          resultText: record("resultText", { text: "## Review of #7" }),
          postResult: record("postResult", { url: "link" }),
          dismissFinding: record("dismissFinding", {}),
        }),
  }
  let web: ReturnType<typeof createWebHost> | undefined
  const App = () => {
    web = createWebHost({ api, renderer: useRenderer() })
    return <web.App />
  }
  const screen = await testRender(() => <App />, { width, height: 44 })
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      await screen.renderOnce()
    }
    return screen.captureCharFrame()
  }
  const press = async (key: string) => {
    if (key === "return") screen.mockInput.pressEnter()
    else if (key === "escape") screen.mockInput.pressEscape()
    else if (key === "down" || key === "up") screen.mockInput.pressArrow(key)
    else screen.mockInput.pressKey(key)
    return settle()
  }
  const click = async (text: string) => {
    const rows = (await settle()).split("\n")
    const y = rows.findIndex((row) => row.includes(text))
    if (y < 0) throw new Error(`"${text}" is not on screen:\n${rows.join("\n")}`)
    await screen.mockMouse.click(rows[y]!.indexOf(text) + 1, y)
    return settle()
  }
  await settle()
  return { settle, press, click, said, dispose: () => (web!.dispose(), screen.renderer.destroy()) }
}

describe.each([
  ["wide", 100],
  ["narrow", 40],
] as const)("the board's issues, %s", (_name, width) => {
  test("lists them, and starts work from the issue's window", async () => {
    const screen = await open({ width })
    const list = await screen.press("2")
    for (const part of ["Issues (1)", "Open issues (1)", "#12", "mira", "[bug] [crash]", "Implement ]"]) expect(list).toContain(part)
    const window = await screen.press("return")
    for (const part of ["#12 Crash on start", "no write access", "Saving an empty name crashes.", "jonas", "More ]"]) expect(window).toContain(part)
    const dialog = await screen.press("i")
    expect(dialog).toContain("Implement issue #12")
    expect(dialog.replace(/\s+/g, " ")).toContain("closes the issue.")
    await screen.press("return")
    expect(screen.said("startAction")).toEqual([{ kind: "implement", number: 12, role: "Worker" }])
    screen.dispose()
  })

  test("shows the other pull requests apart, and reviews one without offering to merge it", async () => {
    const screen = await open({ width })
    const list = await screen.settle()
    expect(list).toContain("Open on the repository (1)")
    expect(list.indexOf("#7")).toBeLessThan(list.indexOf("Open on the repository"))
    const window = await screen.click("#9 Typo")
    expect(window).toContain("Review ]")
    expect(window).not.toContain("Merge")
    const dialog = await screen.press("v")
    expect(dialog).toContain("[ ] Post the review on the PR")
    await screen.click("Post the review on the PR")
    expect(await screen.settle()).toContain("[x] Post the review on the PR")
    await screen.press("return")
    expect(screen.said("startAction")).toEqual([{ kind: "review", number: 9, role: "Reviewer", post: true }])
    screen.dispose()
  })
})

test("a finished review is read in the pull request's window and posted after editing", async () => {
  const screen = await open({ actions: [reviewed] })
  expect(await screen.settle()).toContain("Reviewed by Deniz · 1 finding (1 P1) · not posted")
  const window = await screen.click("#7 Address")
  for (const part of ["Crashes without a street.", "F1 · P1 · No street", "Go to Deniz", "Fix ]", "Merge ]"]) expect(window).toContain(part)
  expect(window).not.toContain("No review")
  const text = await screen.click("Post review")
  expect(text).toContain("## Review of #7")
  expect(screen.said("postResult")).toEqual([])
  await screen.click("[ Post ]")
  expect(screen.said("postResult")).toEqual([{ id: "r1", text: "## Review of #7" }])
  screen.dispose()
})

test("the line on a review wraps inside its list on a phone", async () => {
  for (const width of [36, 37, 38, 39, 40, 41, 42, 43]) {
    const screen = await open({ width, actions: [reviewed] })
    const rows = (await screen.settle()).split("\n").map((row) => row.trimEnd())
    const top = rows.findIndex((row) => row.includes("Waiting for review"))
    const list = rows.slice(top + 1, rows.findIndex((row, at) => at > top && row.includes("╰")))
    expect(list.join(" ")).toContain("Reviewed")
    expect(list.filter((row) => !row.endsWith("│"))).toEqual([])
    screen.dispose()
  }
})

test("a server without issues has the board as it was", async () => {
  const screen = await open({ older: true })
  const frame = await screen.settle()
  expect(frame).toContain("PRs")
  expect(frame).not.toContain("Issues")
  expect(frame).not.toContain("Open on the repository")
  screen.dispose()
})

describe.each([
  ["wide", 100],
  ["narrow", 40],
] as const)("the codebase audit, %s", (_name, width) => {
  const audit: Action = {
    id: "au1", kind: "audit", on: "project", title: "Codebase audit", by: "human", post: false, sessionID: "s4", agent: "Deniz", startedAt: made, finishedAt: made, state: "done", round: 1,
    result: { summary: "One problem.", checked: "src.", findings: ["F1"], fixed: [] },
  }
  const claimed = { id: "F1", priority: "P1", title: "No street", body: "It throws.", state: "fixed", claimed: made, report: { by: "Alma", session: "s5", how: "abc1234" }, audit: "au1", round: 1 }

  test("shows what is only said to be fixed, and marks it as fixed or reopens it", async () => {
    const screen = await open({ width, actions: [audit], audited: [claimed] })
    expect(await screen.press("2")).toContain("1 fixed, not checked yet")
    const window = (await screen.click("Codebase audit")).replace(/\s+/g, " ")
    for (const part of ["F1 · P1 · fixed, not checked yet", "Reported by Alma: abc1234", "Mark as fixed ]", "Reopen ]"]) expect(window).toContain(part)
    await screen.click("Mark as fixed ]")
    await screen.click("Reopen ]")
    expect(screen.said("dismissFinding")).toEqual([{ id: "F1", fixed: true }, { id: "F1", reopen: true }])
    screen.dispose()
  })
})
