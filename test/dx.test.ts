import { describe, expect, test } from "bun:test"
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readLog } from "../src/proc.ts"
import { CommandQueue } from "../src/queue.ts"
import { formatAnswer } from "../src/view/answer.ts"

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
