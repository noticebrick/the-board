import { describe, expect, test } from "bun:test"
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { changesMethods } from "../src/changes-rpc.js"
import { copyChanges, copyDiff, sessionChanges, sessionDiff, type Sessions } from "../src/changes.js"
import { formatComments, parseLines, quoteLines } from "../src/comments.js"
import { createCopy } from "../src/copies.js"
import { callsComment, COMMENT_MESSAGE, refusalFor } from "../src/guard.js"
import { codeLines } from "../src/patch.js"
import { commit, git, repository } from "./repository.js"

/** The keys of an answer are the ones its strict schema names. */
const fits = (value: object, schema: { properties: object; required: readonly string[] }) => {
  expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining(Object.keys(value)))
  expect(Object.keys(value)).toEqual(expect.arrayContaining([...schema.required]))
}

const write = (directory: string, file: string, text: string | Uint8Array) => {
  mkdirSync(dirname(join(directory, file)), { recursive: true })
  writeFileSync(join(directory, file), text)
}

const copyOf = async () => {
  const repo = repository()
  commit(repo, "gone.txt")
  commit(repo, "moved.txt", "one\ntwo\nthree\nfour\n")
  commit(repo, "kept.txt", "a\nb\nc\n")
  commit(repo, ".gitignore", "ignored.log\n")
  return (await createCopy({ directory: repo, name: "work", branch: "board/work", under: join(dirname(repo), "copies") }))!
}

describe("the changes in an agent's copy", () => {
  test("are everything since the commit it started from, committed or not, and the copy stays as it is", async () => {
    const copy = await copyOf()
    const at = copy.directory
    commit(at, "committed.txt", "done\n")
    write(at, "kept.txt", "a\nB\nc\n")
    write(at, "staged.txt", "staged\n")
    git(at, "add", "staged.txt")
    write(at, "new folder/new file.txt", "first\nsecond\n")
    write(at, "ignored.log", "noise")
    write(at, "picture.bin", new Uint8Array([0, 1, 2, 0]))
    rmSync(join(at, "gone.txt"))
    renameSync(join(at, "moved.txt"), join(at, "renamed.txt"))
    const index = git(at, "rev-parse", "--path-format=absolute", "--git-path", "index")
    const before = { status: git(at, "status", "--porcelain"), index: readFileSync(index) }

    const changes = await copyChanges(copy)

    fits(changes, changesMethods.agentChanges.output)
    for (const file of changes.files) fits(file, changesMethods.agentChanges.output.properties.files.items)
    expect(changes).toMatchObject({ source: "copy", branch: "board/work", base: copy.base, omitted: 0, note: "" })
    expect(Object.fromEntries(changes.files.map((file) => [file.path, file.status]))).toEqual({
      "committed.txt": "added",
      "gone.txt": "removed",
      "kept.txt": "modified",
      "new folder/new file.txt": "added",
      "picture.bin": "added",
      "renamed.txt": "renamed",
      "staged.txt": "added",
    })
    expect(changes.files.find((file) => file.path === "new folder/new file.txt")).toMatchObject({ additions: 2, deletions: 0 })
    expect(changes.files.find((file) => file.path === "renamed.txt")).toMatchObject({ oldPath: "moved.txt" })
    expect(changes.files.find((file) => file.path === "picture.bin")).toMatchObject({ binary: true })

    const untracked = await copyDiff(copy, "new folder/new file.txt")
    fits(untracked, changesMethods.agentDiff.output)
    expect(untracked.patches).toHaveLength(1)
    expect(untracked.patches[0]).toContain("@@ -0,0 +1,2 @@\n+first\n+second\n")
    expect((await copyDiff(copy, "kept.txt")).patches[0]).toContain("@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n")
    expect(await copyDiff(copy, "picture.bin")).toEqual({ patches: [], cut: false, note: "Binary file" })
    expect(await copyDiff(copy, "renamed.txt")).toEqual({ patches: [], cut: false, note: "Renamed without changes" })
    await expect(copyDiff(copy, "ignored.log")).rejects.toThrow("not among the changed files")

    expect(git(at, "status", "--porcelain")).toBe(before.status)
    expect(readFileSync(index).equals(before.index)).toBe(true)
  }, 20_000)

  test("are cut where they are too large, and say so", async () => {
    const copy = await copyOf()
    write(copy.directory, "big.txt", "a line of some length\n".repeat(20_000))
    write(copy.directory, "huge.txt", "a line of some length\n".repeat(900_000))
    const big = await copyDiff(copy, "big.txt")
    expect(big).toMatchObject({ cut: true, note: "The rest of this diff is left out (over 200 KB)" })
    expect(Buffer.byteLength(big.patches[0]!)).toBeLessThanOrEqual(200 * 1024)
    expect(await copyDiff(copy, "huge.txt")).toEqual({ patches: [], cut: true, note: "The diff is too large to show" })
    for (let i = 0; i < 305; i++) write(copy.directory, `many/${i}.txt`, "x\n")
    const changes = await copyChanges(copy)
    expect(changes.files).toHaveLength(300)
    expect(changes.omitted).toBe(7)
  }, 60_000)
})

const edit = (at: number, file: string, patch: string, over: object = {}, tool = "edit") => ({
  type: "tool",
  name: tool,
  time: { created: at },
  state: { status: "completed", metadata: { files: [{ file, patch: `Index: ${file}\n===\n--- ${file}\n+++ ${file}\n${patch}`, status: "modified", additions: 1, deletions: 1, ...over }] } },
})
const turn = (...content: object[]) => ({ type: "assistant", time: { created: 1 }, content })

function sessions(history: Record<string, unknown[]>, parents: Record<string, string> = {}): Sessions {
  return {
    get: async ({ sessionID }) => ({ id: sessionID, location: { directory: "/app" } }),
    context: async ({ sessionID }) => history[sessionID] ?? [],
    list: async () => ({ data: Object.entries(parents).map(([id, parentID]) => ({ id, parentID, location: { directory: "/app/web" } })) }),
  }
}

describe("the changes of an agent in a shared folder", () => {
  const history = {
    mine: [
      turn(edit(10, "src/a.ts", "@@ -1 +1 @@\n-one\n+two\n"), { type: "tool", name: "shell", time: { created: 11 }, state: { status: "completed", metadata: { files: [{ file: "shell.txt", patch: "@@ -1 +1 @@\n-a\n+b\n" }] } } }),
      turn(edit(30, "src/a.ts", "@@ -1 +1 @@\n-two\n+three\n"), edit(31, "new.ts", "@@ -0,0 +1 @@\n+x\n", { status: "added", deletions: 0 }, "write")),
      turn({ type: "tool", name: "edit", time: { created: 40 }, state: { status: "error", metadata: { files: [{ file: "failed.ts", patch: "@@ -1 +1 @@\n-a\n+b\n" }] } } }),
    ],
    helper: [turn(edit(20, "page.ts", "@@ -1 +1 @@\n-a\n+b\n", {}, "patch"))],
    // Another agent in the same folder.
    other: [turn(edit(15, "theirs.ts", "@@ -1 +1 @@\n-a\n+b\n"))],
  }

  test("are what its editing tools and its subagents' recorded, and nobody else's", async () => {
    const changes = await sessionChanges(sessions(history, { helper: "mine" }), "mine")
    fits(changes, changesMethods.agentChanges.output)
    expect(changes.files).toEqual([
      { path: "new.ts", status: "added", additions: 1, deletions: 0 },
      { path: "src/a.ts", status: "modified", additions: 2, deletions: 2 },
      { path: "web/page.ts", status: "modified", additions: 1, deletions: 1 },
    ])
    expect(changes.source).toBe("session")
    expect(changes.note).toContain("Changes made by shell commands are not listed.")
    expect(changes.note).not.toContain("summarised")
  })

  test("show each edit of a file in turn, with the header the diff needs", async () => {
    const diff = await sessionDiff(sessions(history), "mine", "src/a.ts")
    fits(diff, changesMethods.agentDiff.output)
    expect(diff).toEqual({
      patches: [
        "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-one\n+two\n",
        "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-two\n+three\n",
      ],
      cut: false,
      note: "",
    })
    await expect(sessionDiff(sessions(history), "mine", "theirs.ts")).rejects.toThrow("not among the changed files")
  })

  test("say when a summary of the session took the earlier ones, and when older ones are too large", async () => {
    const long = `@@ -0,0 +1,6000 @@\n${"+a line of some length\n".repeat(6000)}`
    const read = sessions({ mine: [{ type: "compaction", status: "completed" }, turn(edit(1, "a.ts", long), edit(2, "a.ts", long))] })
    expect((await sessionChanges(read, "mine")).note).toContain("Changes from before its session was last summarised are not listed.")
    const diff = await sessionDiff(read, "mine", "a.ts")
    expect(diff.patches).toHaveLength(1)
    expect(diff).toMatchObject({ cut: true, note: "Older changes are left out (over 200 KB)" })
  })
})

describe("comments", () => {
  const patch = "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -3,3 +3,3 @@ title\n keep\n---old\n+++new\n last\n@@ -20 +20 @@\n-x\n+y\n"

  test("name lines by their numbers in the diff", () => {
    expect(codeLines(patch)).toEqual([
      { old: 3, new: 3, text: "keep" },
      { old: 4, text: "--old" },
      { new: 4, text: "++new" },
      { old: 5, new: 5, text: "last" },
      { old: 20, text: "x" },
      { new: 20, text: "y" },
    ])
    expect(quoteLines(patch, "new", 3, 5)).toBe("keep\n++new\nlast")
    expect(quoteLines(patch, "old", 4)).toBe("--old")
    expect(quoteLines(patch, "new", 6)).toBeUndefined()
    expect(quoteLines(patch, "new", 5, 20)).toBe("last\ny")
    expect(quoteLines(patch, "new", 5, 21)).toBeUndefined()
    expect([parseLines(""), parseLines(" 12 "), parseLines("12-18"), parseLines("18-12"), parseLines("0"), parseLines("x")]).toEqual([{}, { line: 12 }, { line: 12, endLine: 18 }, undefined, undefined, undefined])
  })

  test("become one message that quotes the code", () => {
    const message = formatComments([
      { file: "src/a.ts", line: 3, endLine: 4, quote: "const a = 1\n```", text: " Name it. " },
      { file: "src/b.ts", line: 8, side: "old", quote: "gone()", text: "Keep this call." },
      { file: "c.png", text: "Too large." },
    ])
    expect(message).toStartWith("# Comments on Your Changes\n\n")
    expect(message).toContain("## src/a.ts, lines 3-4\n\n    const a = 1\n    ```\n\nName it.\n\n## src/b.ts, line 8 before the change\n\n    gone()\n\nKeep this call.\n\n## c.png\n\nToo large.")
  })

  test("are the human's to send", () => {
    for (const command of [`curl -X POST "$BASE/api/rpc/the-board/commentAgent" -d '{}'`, `M=commentAgent; curl $BASE/api/rpc/the-board/$M`, `await client.rpc(TheBoard).commentAgent(input)`]) expect(callsComment(command)).toBe(true)
    expect(callsComment("rg commentAgent src/")).toBe(false)
    expect(refusalFor("execute", { code: "await fetch('/api/plugin/rpc/the-board/commentAgent')" })).toBe(COMMENT_MESSAGE)
  })
})
