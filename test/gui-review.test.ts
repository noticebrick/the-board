import { describe, expect, test } from "bun:test"
import { emptySnapshot } from "../src/board.js"
import { setup } from "../src/gui/app.js"
import { wholePatch } from "../src/gui/review.js"
import { STATES } from "../src/states.js"
import { byKey, fakeHost, fakeView, walk, words } from "./gui-host.js"

const URL = "https://github.com/acme/shop/pull/7"
const entry = { url: URL, pr: 7, title: "feat: address step", state: STATES[0]!.id, task: "t1", note: "", sessionID: "ses_cleo", updatedAt: 1, agent: "Cleo" } as any
const review = (over: object = {}) => ({
  url: URL,
  number: 7,
  title: "feat: address step",
  state: "OPEN",
  draft: false,
  head: "abcdef1234",
  branch: "address",
  base: "main",
  review: "APPROVED",
  conflicts: "none",
  checks: [{ name: "build", state: "pass" }, { name: "e2e", state: "fail" }],
  blocked: null,
  methods: [{ id: "merge", label: "Merge commit" }, { id: "squash", label: "Squash" }],
  files: [{ path: "src/address.ts", status: "modified", additions: 3, deletions: 1 }],
  fileCount: 1,
  additions: 3,
  deletions: 1,
  omitted: 0,
  ...over,
})

async function open(over: object = {}) {
  const host = fakeHost()
  host.values.set("tab", "prs")
  host.server.boards.set("/app", { ...emptySnapshot, states: STATES.map((state) => ({ ...state })), entries: [entry] })
  Object.assign(host.server.outputs, { prReview: review(over), prDiff: { patch: "@@ -1 +1 @@\n-a\n+b", cut: false, note: "" } })
  host.start(setup)
  host.draw()
  await host.pass(1000)
  byKey(host.draw(), `pr:${URL}`)!.props.onPress()
  await host.pass(100)
  const draw = () => host.added.dialogs.get("review").render(fakeView, {})
  return { host, draw, called: (method: string) => host.server.calls.filter((call) => call.method === method).map((call) => call.input) }
}

describe("the review window", () => {
  test("shows the state, the checks and the files", async () => {
    const { draw } = await open()
    const text = words(draw())
    for (const part of ["#7 feat: address step", "Open \u00b7 Approved \u00b7 No conflicts \u00b7 address \u2192 main", "build", "Failed", "1 changed file", "src/address.ts"]) expect(text).toContain(part)
  })

  test("opens a file's diff at the commit that is shown, and goes back", async () => {
    const { host, draw, called } = await open()
    byKey(draw(), "file:src/address.ts")!.props.onPress()
    await host.pass(100)
    expect(called("prDiff")).toEqual([{ url: URL, path: "src/address.ts", head: "abcdef1234" }])
    expect(walk(draw()).find((node) => node.type === "diffView")!.props.diff.patch).toContain("+++ b/src/address.ts\n@@ -1 +1 @@")
    byKey(draw(), "review-back")!.props.onPress()
    expect(byKey(draw(), "files")).toBeDefined()
  })

  test("merges only after a second press, with the chosen method and the commit that was shown", async () => {
    const { host, draw, called } = await open()
    byKey(draw(), "review-merge")!.props.onPress()
    await host.pass(100)
    expect(called("mergePr")).toEqual([])
    expect(words(draw())).toContain("abcdef1")
    byKey(draw(), "method:squash")!.props.onPress()
    expect(byKey(draw(), "merge-confirm")!.props.text).toBe("Squash and merge")
    const confirm = byKey(draw(), "merge-confirm")!.props.onPress
    confirm()
    confirm()
    await host.pass(100)
    expect(called("mergePr")).toEqual([{ url: URL, sha: "abcdef1234", method: "squash" }])
    expect(host.done.toasts.at(-1).title).toBe("Merged #7")
  })

  test("a PR that cannot be merged says why", async () => {
    const { draw } = await open({ blocked: "A review is missing." })
    expect(words(draw())).toContain("Cannot merge: A review is missing.")
    expect(byKey(draw(), "review-merge")!.props.disabled).toBe(true)
  })

  test("a refused merge is explained and the PR is read again", async () => {
    const { host, draw, called } = await open()
    byKey(draw(), "review-merge")!.props.onPress()
    const rpc = host.server.rpc
    host.server.rpc = async (method: string, input: any, options: any) => (method === "mergePr" ? { ok: false, status: 400, text: "", json: { message: "The pull request changed" } } : rpc(method, input, options))
    byKey(draw(), "merge-confirm")!.props.onPress()
    await host.pass(100)
    expect(words(draw())).toContain("Could not merge: The pull request changed")
    expect(called("prReview").length).toBe(2)
  })

  test("a patch without a header gets one", () => {
    const hunk = "@@ -0,0 +1 @@\n+a"
    expect(wholePatch({ path: "a.ts", status: "added" }, hunk)).toBe(`diff --git a/a.ts b/a.ts\n--- /dev/null\n+++ b/a.ts\n${hunk}\n`)
    expect(wholePatch({ path: "b.ts", oldPath: "a.ts", status: "renamed" }, hunk)).toContain("--- a/a.ts\n+++ b/b.ts")
    expect(wholePatch({ path: "a.ts", status: "modified" }, "diff --git a/a.ts b/a.ts\n")).toBe("diff --git a/a.ts b/a.ts\n")
  })
})
