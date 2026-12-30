import { expect, test } from "bun:test"
import { describeMessage } from "../src/board-message.ts"
import { wakeText } from "../src/questions.ts"

const messageLabel = (message: string) => describeMessage(message).label

const result = (name: string, status: string) =>
  `# Queued Command Result\n\nYour board_run_queued command "${name}" (q1) has finished.\n\n\`\`\`sh\n# a comment\n\`\`\`\n\n## Status\n\n${status}\n\n## Command Output\n\n\`\`\`\n# Not a heading\n\`\`\`\n`

test("says which command ended and how", () => {
  expect(messageLabel(result("Run the tests", "OK after 134s (queued 0s, peak 55 MB)"))).toBe("The board: Run the tests: OK after 134s")
  expect(messageLabel(result("Run the tests", "FAILED (exit 1) after 13s (queued 0s, peak 65 MB)"))).toBe("The board: Run the tests: FAILED (exit 1) after 13s")
})

test("reads a result that was written before the tools were renamed", () => {
  const old = result("Run the tests", "OK after 1s (queued 0s)").replace("board_run_queued", "run_queued")
  expect(messageLabel(old)).toBe("The board: Run the tests: OK after 1s")
})

test("names every part of a message that carries several", () => {
  const both = `${result("One", "OK after 1s (queued 0s)")}\n\n---\n\n# Message from Alma\n\nHello\n\n${result("Two", "CANCELLED after 3s (queued 0s)")}`
  expect(messageLabel(both)).toBe("The board: One: OK after 1s, Message from Alma, Two: CANCELLED after 3s")
})

test("says the answer itself when all of it fits", () => {
  const text = (answer: string, status = "answered") => wakeText({ question: "Which database?", answer, status } as never)
  expect(describeMessage(text("SQLite"))).toEqual({ label: 'The board: SQLite (answer to "Which database?")', failed: false, whole: true })
  expect(describeMessage(text("", "dismissed"))).toEqual({ label: 'The board: dismissed "Which database?"', failed: false, whole: true })
  for (const long of ["x".repeat(31), "W".repeat(16), "A".repeat(21), "資".repeat(16), "SQLite\nbut only for now"]) expect(describeMessage(text(long))).toEqual({ label: "The board: Which database? (answered)", failed: false, whole: false })
  expect(describeMessage(`${text("SQLite")}\n\n---\n\nOne more thing`).whole).toBe(false)
})

test("does without a heading, and stays short", () => {
  expect(messageLabel("Do the thing")).toBe("The board: message")
  expect(messageLabel(`# ${"x".repeat(300)}`)).toHaveLength(140)
})

test("says when a command failed, also among others", () => {
  const ok = result("One", "OK after 1s (queued 0s)")
  const cancelled = result("Two", "CANCELLED after 3s (queued 0s)")
  expect(describeMessage(`${ok}\n${cancelled}`).failed).toBe(false)
  expect(describeMessage(`${ok}\n${result("Three", "FAILED (exit 1) after 1s (queued 0s)")}\n${cancelled}`).failed).toBe(true)
})
