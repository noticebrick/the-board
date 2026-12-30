import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DispatchStore, firstSight, formatStatus, formatStop, lastReply, MAX_REPLY_CHARS, readStop } from "../src/dispatches.ts"
import { CommandQueue } from "../src/queue.ts"
import type { AgentInfo } from "../src/agents.ts"

const memory = () => {
  const data = new Map<string, unknown>()
  return { get: async (key: string) => data.get(key), set: async (key: string, value: unknown) => void data.set(key, value) }
}

const agent: AgentInfo = {
  sessionID: "ses_b",
  name: "Otis",
  busy: false,
  running: 0,
  lastActive: 0,
  tasks: [{ id: "fix", title: "Fix the test", status: "in_review" }],
  prs: [{ url: "https://github.com/a/b/pull/1", pr: 1, title: "fix: test", state: "waiting_review" }],
}

describe("DispatchStore", () => {
  test("remembers who started an agent, and forgets agents that lost their name", async () => {
    const store = new DispatchStore(memory(), "dispatches/p")
    await store.add("ses_b", "ses_a", { ses_a: "Alma", ses_b: "Otis" })
    expect(await store.all()).toEqual({ ses_b: "ses_a" })
    await store.add("ses_c", "ses_a", { ses_a: "Alma", ses_c: "Rune" })
    expect(await store.all()).toEqual({ ses_c: "ses_a" })
  })
})

describe("readStop", () => {
  const event = (type: string, data = {}) => ({ id: "evt_1", type: `session.execution.${type}`, data: { sessionID: "ses_b", ...data } })

  test("tells a finished, a failed and an interrupted turn apart", () => {
    expect(readStop(event("succeeded"))?.how).toBe("finished")
    expect(readStop(event("failed", { error: { message: "no quota" } }))).toMatchObject({ how: "failed", detail: "no quota" })
    expect(readStop(event("interrupted", { reason: "user" }))).toMatchObject({ how: "interrupted", detail: "the human stopped it" })
  })

  test("a superseded turn, another event and an event without a session are no stop", () => {
    expect(readStop(event("interrupted", { reason: "superseded" }))).toBeUndefined()
    expect(readStop(event("started"))).toBeUndefined()
    expect(readStop({ id: "evt_1", type: "session.execution.succeeded" })).toBeUndefined()
    expect(readStop(undefined)).toBeUndefined()
  })
})

test("an event is reported once, however many plugin instances hear it", () => {
  expect(firstSight("evt_once")).toBe(true)
  expect(firstSight("evt_once")).toBe(false)
})

describe("lastReply", () => {
  const said = (created: number, ...texts: string[]) => ({ type: "assistant", time: { created }, content: texts.map((text) => ({ type: "text", text })) })
  const tool = (created: number) => ({ type: "assistant", time: { created }, content: [{ type: "tool" }, { type: "reasoning", text: "hidden" }] })

  test("is the text of the last message that has any, without reasoning", () => {
    expect(lastReply([said(1, "first"), said(2, "done", "all of it"), tool(3), { type: "user", text: "ok" }])).toBe("done\n\nall of it")
  })

  test("a reply from before the turn does not count", () => {
    expect(lastReply([said(1, "old"), tool(5)], 4)).toBeUndefined()
    expect(lastReply([], 4)).toBeUndefined()
  })

  test("a long reply is cut and says so", () => {
    const text = lastReply([said(1, "x".repeat(MAX_REPLY_CHARS + 10))])!
    expect(text).toContain(`[Cut: the reply is ${MAX_REPLY_CHARS + 10} characters]`)
  })
})

describe("formatStop", () => {
  const stop = { id: "evt_1", sessionID: "ses_b", how: "finished" as const }

  test("carries the reply, what is still open, and how to give more work", () => {
    const text = formatStop({ name: "Otis", stop, reply: "Fixed it.", agent, questions: ["Merge now?"] })
    expect(text.startsWith("# Otis Stopped\n")).toBe(true)
    expect(text).toContain("## Its last reply\n\nFixed it.")
    expect(text).toContain('Waiting for the human to answer: "Merge now?"')
    expect(text).toContain("Fix the test [in_review]")
    expect(text).toContain("https://github.com/a/b/pull/1 [waiting_review]")
    expect(text).toContain('board_agent_send with `to: "Otis"`')
  })

  test("names the error of a failed agent, and leaves out what is not there", () => {
    const text = formatStop({ name: "Otis", stop: { ...stop, how: "failed", detail: "no quota" }, questions: [] })
    expect(text).toContain("# Otis Failed")
    expect(text).toContain("stopped on an error: no quota")
    expect(text).not.toContain("Still open")
    expect(text).toContain("It wrote none in this turn.")
  })
})

describe("formatStatus", () => {
  test("shows the state, who started it, and its commands", () => {
    const text = formatStatus(
      { name: "Otis", me: false, startedBy: "Alma", agent: { ...agent, running: 1 }, jobs: [{ id: "q3", description: "Run tests", state: "running" }], questions: [] },
      1000,
    )
    expect(text).toContain("Otis: running a command, started by Alma")
    expect(text).toContain("- Commands: Run tests (q3) [running]")
  })

  test("an agent with nothing open is one line", () => {
    expect(formatStatus({ name: "Alma", me: true, jobs: [], questions: [] }, 0)).toBe("Alma (you): nothing open, not active lately")
  })
})

test("the queue knows which sessions it will still wake", async () => {
  const queue = new CommandQueue({ logDir: mkdtempSync(join(tmpdir(), "board-queue-")), batchMs: 50 })
  try {
    queue.attach("p", async () => {})
    expect(queue.willWake("ses_b")).toBe(false)
    queue.deliver({ id: "m1", projectID: "p", sessionID: "ses_b", text: "hello" })
    expect(queue.willWake("ses_b")).toBe(true)
    expect(queue.willWake("ses_a")).toBe(false)
    for (const start = Date.now(); queue.willWake("ses_b") && Date.now() - start < 5_000; ) await new Promise((r) => setTimeout(r, 25))
    expect(queue.willWake("ses_b")).toBe(false)
  } finally {
    queue.dispose()
  }
})
