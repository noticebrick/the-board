import { describe, expect, test } from "bun:test"
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readLog } from "../src/proc.ts"
import { CommandQueue } from "../src/queue.ts"
import { buildRoadmap } from "../src/roadmap.ts"
import { canArchive, TASK_STATUS_IDS, TaskStore } from "../src/tasks.ts"
import { formatAnswer } from "../src/view/answer.ts"
import { readableLog } from "../src/view/log.ts"
import { errorText, refusalIn, refusing, withRefusal } from "../src/refusal.ts"

describe("formatAnswer", () => {
  test("one label is sent as it is, several as a list", () => {
    expect(formatAnswer(["Yes"])).toBe("Yes")
    expect(formatAnswer(["A", "B"])).toBe("- A\n- B")
  })
  test("the human's own text comes after the picks, or alone", () => {
    expect(formatAnswer(["A", "B"], " and fast ")).toBe("- A\n- B\n\nand fast")
    expect(formatAnswer([], "Neither")).toBe("Neither")
    expect(formatAnswer([])).toBe("")
  })
})

describe("task statuses", () => {
  const store = async (...stored: object[]) => {
    const data = new Map<string, unknown>([["t", stored.map((t) => ({ title: "T", parent: null, note: "", sessionID: "s", archived: false, createdAt: 0, updatedAt: 0, ...t }))]])
    return new TaskStore({ get: async (key) => data.get(key), set: async (key, value) => void data.set(key, value) }, "t")
  }

  test("a cancelled subtask does not hold up its parent", async () => {
    const tasks = await store({ id: "a", status: "in_review" }, { id: "kid", status: "cancelled", parent: "a" })
    expect((await tasks.finish("a", 0))?.status).toBe("completed")
    expect(canArchive(await tasks.list(), (await tasks.get("a"))!)).toBe(true)
  })

  test("a task on hold keeps its parent open", async () => {
    const tasks = await store({ id: "a", status: "ready" }, { id: "kid", status: "paused", parent: "a" })
    expect(await tasks.finish("a", 0)).toBeUndefined()
    await expect(tasks.remove("a")).rejects.toThrow("kid: paused")
  })

  test("a status this version does not know does not cost the task", async () => {
    const tasks = await store({ id: "a", status: "from_the_future" })
    expect((await tasks.list()).map((t) => [t.id, t.status])).toEqual([["a", "pending"]])
  })

  test("the roadmap knows where every status goes, what needs the human first", () => {
    const all = TASK_STATUS_IDS.map((status) => ({ id: status, title: status, status, parent: null, note: "", sessionID: null, archived: false, createdAt: 0, updatedAt: 0 }))
    const rows = buildRoadmap(all.toReversed()).map((row) => row.task.id)
    expect(rows[0]).toBe("waiting_human")
    expect(rows.slice(-2)).toEqual(["completed", "cancelled"])
  })
})

describe("refusals", () => {
  test("a handler's error reaches the caller with its message", async () => {
    const context = { error: (type: string, message: string, data: object) => ({ type, message, data }) }
    const handlers = refusing({
      fails: async (_input: unknown, _context: unknown) => {
        throw new Error("That session is not an agent of this project.")
      },
      works: async (input: unknown, _context: unknown) => ({ input }),
    })
    const failed = await handlers.fails({}, context)
    expect(failed as unknown).toEqual({ type: "refused", message: "That session is not an agent of this project.", data: {} })
    expect(await handlers.works(1, context)).toEqual({ input: 1 })
    expect(refusalIn(JSON.stringify(failed))).toBe("That session is not an agent of this project.")
  })
  test("every method declares it, or OpenCode would drop the message", () => {
    expect(Object.keys(withRefusal({ a: { input: {} }, b: {} }).b.errors)).toEqual(["refused"])
  })
  test("other failures are not taken for a message to the person", () => {
    expect(refusalIn('{"type":"rpc.internal","message":"x"}')).toBeUndefined()
    expect(refusalIn("<html>")).toBeUndefined()
    expect(errorText({ message: "plain object" })).toBe("plain object")
  })
})

describe("readableLog", () => {
  test("colors, links and window titles are left out", () => {
    expect(readableLog("\x1b[1;32mok\x1b[0m \x1b]8;;http://x\x07link\x1b]8;;\x07\x1b]0;title\x07!")).toBe("ok link!")
  })
  test("a progress line shows how it ended", () => {
    expect(readableLog("10%\r50%\r100%\ndone\r\n")).toBe("100%\ndone\n")
    expect(readableLog("50%\r")).toBe("50%")
  })
  test("only the last lines of a long output are kept", () => {
    expect(readableLog("a\nb\nc\nd\n", 2)).toBe("c\nd\n")
    expect(readableLog("a\nb\nc", 2)).toBe("b\nc")
  })
})

describe("readLog", () => {
  const file = () => join(mkdtempSync(join(tmpdir(), "board-log-")), "job.log")

  test("goes on from where the last read ended", () => {
    const path = file()
    writeFileSync(path, "one\n")
    const first = readLog(path)
    expect(first).toEqual({ text: "one\n", next: 4, skipped: false })
    expect(readLog(path, first.next).text).toBe("")
    appendFileSync(path, "two\n")
    expect(readLog(path, first.next)).toEqual({ text: "two\n", next: 8, skipped: false })
  })

  test("a long log starts at its end, and an offset past the end starts over", () => {
    const path = file()
    writeFileSync(path, "0123456789")
    expect(readLog(path, undefined, 4)).toEqual({ text: "6789", next: 10, skipped: true })
    expect(readLog(path, 99, 4).text).toBe("6789")
    expect(readLog(path, 2, 4)).toEqual({ text: "2345", next: 6, skipped: false })
  })

  test("a character is never cut in half", () => {
    const path = file()
    writeFileSync(path, "ab漢字")
    const first = readLog(path, 0, 4)
    expect(first).toEqual({ text: "ab", next: 2, skipped: false })
    expect(readLog(path, first.next).text).toBe("漢字")
    expect(readLog(path, undefined, 4).text).toBe("字")
  })

  test("a file that is not there is empty", () => {
    expect(readLog(join(tmpdir(), "no-such-board-log"))).toEqual({ text: "", next: 0, skipped: false })
  })
})

test("a command's output can be read while it runs and after it, only from its own project", async () => {
  const queue = new CommandQueue({ logDir: mkdtempSync(join(tmpdir(), "board-queue-")), batchMs: 50 })
  const until = async (done: () => boolean) => {
    for (const start = Date.now(); !done() && Date.now() - start < 15_000; ) await new Promise((r) => setTimeout(r, 50))
  }
  try {
    queue.attach("p", async () => {})
    const command = "echo first; sleep 2; echo second"
    const id = queue.runInBackground({ command, wrapped: command, description: "Say two things", weight: "watch", cwd: tmpdir(), sessionID: "s", projectID: "p" })
    await until(() => !!queue.log(id, "p")?.text.includes("first"))
    const running = queue.log(id, "p")!
    expect(running.state).toBe("running")
    expect(running.text).not.toContain("second")
    expect(queue.log(id, "other")).toBeUndefined()
    await until(() => queue.log(id, "p")?.state === "finished")
    expect(queue.log(id, "p", running.next)).toMatchObject({ text: "second\n", state: "finished", exitCode: 0 })
  } finally {
    queue.dispose()
  }
}, 40_000)
