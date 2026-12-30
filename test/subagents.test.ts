import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { forSubagent } from "../src/format.ts"
import { findSubagent, formatTeamMessage, rememberSubagent, workingSubagents } from "../src/subagents.ts"
import { QuestionStore, wakeText } from "../src/questions.ts"
import { CommandQueue } from "../src/queue.ts"
import { ownerOf } from "../src/tools/context.ts"

const sessions: Record<string, { title: string; parentID?: string }> = {
  main: { title: "Alma" },
  child: { title: "Read the docs", parentID: "main" },
  grandchild: { title: "Read one page", parentID: "child" },
  orphan: { title: "Left behind", parentID: "deleted" },
  loop: { title: "Loop", parentID: "loop" },
}
const info = async (id: string) => sessions[id]

describe("ownerOf", () => {
  test("a main agent owns its own work", async () => {
    expect(await ownerOf(info, "main")).toEqual({ sessionID: "main" })
    expect(await ownerOf(info, "unknown")).toEqual({ sessionID: "unknown" })
  })

  test("a subagent's work belongs to the main agent, however deep it is", async () => {
    expect(await ownerOf(info, "child")).toEqual({ sessionID: "main", subagent: { sessionID: "child", title: "Read the docs" } })
    expect(await ownerOf(info, "grandchild")).toEqual({ sessionID: "main", subagent: { sessionID: "grandchild", title: "Read one page" } })
  })

  test("a subagent without a main agent keeps its own, and a loop ends", async () => {
    expect(await ownerOf(info, "orphan")).toEqual({ sessionID: "orphan" })
    expect(await ownerOf(info, "loop")).toEqual({ sessionID: "loop" })
  })
})

describe("subagents that write to each other", () => {
  const times: Record<string, object> = { a: { busy: 2, idle: 1 }, b: { busy: 1, idle: 2 }, c: { busy: 2, idle: 1 } }
  const team = [
    { sessionID: "a", title: "Read the docs", main: "m1" },
    { sessionID: "b", title: "Fix the tests", main: "m1" },
    { sessionID: "c", title: "Elsewhere", main: "m2" },
  ]

  test("only the ones of the same main agent that are at work can be reached", async () => {
    team.forEach(rememberSubagent)
    const working = await workingSubagents("m1", async (id) => ({ time: times[id] }))
    expect(working.map((s) => s.sessionID)).toEqual(["a"])
  })

  test("a title or a session ID finds one, and a shared title is not guessed", () => {
    expect(findSubagent(team, "read THE docs")).toBe(team[0])
    expect(findSubagent(team, "b")).toBe(team[1])
    expect(findSubagent([...team, { ...team[0], sessionID: "d" }], "Read the docs")).toBe("several")
    expect(findSubagent(team, "nobody")).toBeUndefined()
  })

  test("the reader learns who wrote and how to answer", () => {
    expect(formatTeamMessage({ title: "Read the docs", sessionID: "a" }, "The API changed.")).toContain('to: "a"')
    expect(formatTeamMessage("main", "Skip step 2.")).toContain('to: "main"')
  })
})

test("a message for a subagent says so under its heading, and any other is unchanged", () => {
  expect(forSubagent("# Title\n\nBody", undefined)).toBe("# Title\n\nBody")
  const text = forSubagent("# Title\n\nBody\n\nMore", "Read the docs")
  expect(text.startsWith('# Title\n\nYour subagent "Read the docs" started this')).toBe(true)
  expect(text.endsWith("\n\nBody\n\nMore")).toBe(true)
})

test("the answer to a subagent's question names the subagent", async () => {
  const data = new Map<string, unknown>()
  const store = new QuestionStore({ get: async (key) => data.get(key), set: async (key, value) => void data.set(key, value) }, "questions/p")
  const asked = await store.ask({ sessionID: "main", agent: "Alma (Read the docs)", subagent: { sessionID: "child", title: "Read the docs" }, branch: null, question: "Which page?", context: "", options: [] })
  const text = wakeText((await store.close(asked.id, { status: "answered", answer: "The first" }))!.question)
  expect(text).toContain('Your subagent "Read the docs"')
  expect(text).toContain("The first")
})

test("the result of a subagent's command goes to the main agent and names the subagent", async () => {
  const queue = new CommandQueue({ logDir: mkdtempSync(join(tmpdir(), "board-queue-")), batchMs: 50 })
  const got: [string, string][] = []
  try {
    queue.attach("p", async (session, text) => void got.push([session, text]))
    queue.runInBackground({ command: "echo hi", wrapped: "echo hi", description: "Say hi", weight: "watch", cwd: tmpdir(), sessionID: "main", subagent: "Read the docs", projectID: "p" })
    for (const start = Date.now(); !got.length && Date.now() - start < 15_000; ) await new Promise((r) => setTimeout(r, 50))
    expect(got[0]?.[0]).toBe("main")
    expect(got[0]?.[1]).toContain('Your subagent "Read the docs"')
  } finally {
    queue.dispose()
  }
}, 20_000)
