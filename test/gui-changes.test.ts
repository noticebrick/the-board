import { describe, expect, test } from "bun:test"
import { emptySnapshot } from "../src/board.js"
import { setup } from "../src/gui/app.js"
import { byKey, fakeHost, fakeView, walk, words } from "./gui-host.js"

const agent = { sessionID: "ses_cleo", name: "Cleo", busy: false, lastActive: 990_000, running: 0, tasks: [], prs: [] } as any
const patch = "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n keep\n-const a = 1\n+const b = 1\n"
const changes = {
  source: "copy",
  branch: "board/1a2b",
  base: "abcdef1234567",
  files: [
    { path: "src/a.ts", status: "modified", additions: 1, deletions: 1 },
    { path: "logo.png", status: "added", additions: 0, deletions: 0, binary: true },
  ],
  omitted: 3,
  note: "",
}

async function open(diff: object = { patches: [patch], cut: false, note: "" }) {
  const host = fakeHost()
  host.values.set("tab", "agents")
  host.server.boards.set("/app", { ...emptySnapshot, agents: [agent] })
  Object.assign(host.server.outputs, { agentChanges: changes, agentDiff: diff })
  host.start(setup)
  host.draw()
  await host.pass(1000)
  const view = async () => {
    host.reply.menu = "changes"
    byKey(host.draw(), "agent-row:ses_cleo")!.props.onPress()
    await host.pass(100)
  }
  await view()
  const draw = () => host.added.dialogs.get("changes").render(fakeView, {})
  const press = async (key: string) => {
    byKey(draw(), key)!.props.onPress()
    await host.pass(100)
  }
  const type = (key: string, text: string) => byKey(draw(), key)!.props.editor.SetText(text)
  const comment = async (lines: string, text: string) => {
    type("comment-lines", lines)
    type("comment-text", text)
    await press("comment-add")
  }
  return { host, view, draw, press, type, comment, called: (method: string) => host.server.calls.filter((call) => call.method === method).map((call) => call.input) }
}

describe("an agent's changes", () => {
  test("open from the agent's menu with the files, and a file's diff", async () => {
    const { host, draw, press, called } = await open()
    expect(host.done.menus.at(-1).items.map((item: any) => item.title)).toContain("View changes")
    const text = words(draw())
    for (const part of ["Changes by Cleo", "board/1a2b \u00b7 since abcdef1", "5 changed files", "src/a.ts", "logo.png", "binary", "3 more files not listed"]) expect(text).toContain(part)
    expect(byKey(draw(), "changes-send")!.props.disabled).toBe(true)
    await press("file:src/a.ts")
    expect(called("agentDiff")).toEqual([{ sessionID: "ses_cleo", path: "src/a.ts" }])
    expect(walk(draw()).find((node) => node.type === "diffView")!.props.diff.patch).toBe(patch)
  })

  test("comments on lines are drafts that stay when the view closes, and are sent together", async () => {
    const { host, view, draw, press, type, comment, called } = await open()
    await press("file:src/a.ts")
    type("comment-lines", "2")
    expect(words(draw())).toContain("const b = 1")
    await comment("2", "Call it total.")
    await comment("1-2", "Explain both.")
    byKey(draw(), "comment-side")!.props.onChange({ value: "old" })
    await comment("2", "Why did a go?")
    type("comment-text", "Not added yet")
    await press("changes-close")
    await view()
    expect(words(draw())).toContain("3 comments")
    await press("file:src/a.ts")
    expect(byKey(draw(), "comment-text")!.props.editor.Text()).toBe("Not added yet")
    await press("review-back")
    await press("changes-send")
    expect(called("commentAgent")).toEqual([
      {
        sessionID: "ses_cleo",
        comments: [
          { file: "src/a.ts", line: 2, quote: "const b = 1", text: "Call it total." },
          { file: "src/a.ts", line: 1, endLine: 2, quote: "keep\nconst b = 1", text: "Explain both." },
          { file: "src/a.ts", line: 2, side: "old", quote: "const a = 1", text: "Why did a go?" },
        ],
      },
    ])
    expect(host.done.toasts.at(-1).title).toBe("Sent 3 comments to Cleo")
    await view()
    expect(byKey(draw(), "drafts")).toBeUndefined()
  })

  test("a comment needs lines that the diff shows, or none", async () => {
    const { draw, press, type, called, comment } = await open()
    await press("file:src/a.ts")
    type("comment-lines", "40")
    type("comment-text", "Here")
    expect(words(draw())).toContain("Those lines are not in this diff.")
    expect(byKey(draw(), "comment-add")!.props.disabled).toBe(true)
    await comment("", "Split this file.")
    await press("changes-send")
    expect((called("commentAgent")[0] as any).comments).toEqual([{ file: "src/a.ts", text: "Split this file." }])
  })

  test("a draft can be removed", async () => {
    const { draw, press, comment } = await open()
    await press("file:src/a.ts")
    await comment("1", "First")
    await press("draft-remove:0")
    expect(byKey(draw(), "drafts")).toBeUndefined()
    expect(byKey(draw(), "changes-send")!.props.disabled).toBe(true)
  })

  test("a refused send keeps the comments and says why", async () => {
    const { host, draw, press, comment } = await open()
    await press("file:src/a.ts")
    await comment("1", "First")
    host.server.refusals.commentAgent = { ok: false, status: 400, text: "", json: { message: "Cleo is archived." } }
    await press("changes-send")
    expect(words(draw())).toContain("Could not send: Cleo is archived.")
    expect(words(draw())).toContain("First")
    expect(byKey(draw(), "changes-send")!.props.text).toBe("Send 1 comment")
  })

  test("a file written several times is shown one change at a time, the latest first", async () => {
    const later = patch.replace("+const b = 1", "+const c = 1")
    const { draw, press, comment, called } = await open({ patches: [patch, later], cut: true, note: "Older changes are left out (over 200 KB)" })
    await press("file:src/a.ts")
    const shown = () => walk(draw()).find((node) => node.type === "diffView")!.props.diff.patch
    expect(shown()).toBe(later)
    expect(words(draw())).toContain("Change 2 of 2")
    expect(words(draw())).toContain("Older changes are left out")
    await press("change-earlier")
    expect(shown()).toBe(patch)
    await comment("2", "Which name?")
    await press("changes-send")
    expect((called("commentAgent")[0] as any).comments[0].quote).toBe("const b = 1")
  })
})
