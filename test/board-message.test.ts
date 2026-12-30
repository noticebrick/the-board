import { expect, test } from "bun:test"
import { describeMessage } from "../src/board-message.ts"
import { wakeText } from "../src/questions.ts"

const messageLabel = (message: string) => describeMessage(message).label

const result = (name: string, status: string) =>
  `# Queued Command Result\n\nYour run_queued command "${name}" (q1) has finished.\n\n\`\`\`sh\n# a comment\n\`\`\`\n\n## Status\n\n${status}\n\n## Command Output\n\n\`\`\`\n# Not a heading\n\`\`\`\n`

test("says which command ended and how", () => {
  expect(messageLabel(result("Run the tests", "OK after 134s (queued 0s, peak 55 MB)"))).toBe("The board: Run the tests: OK after 134s")
  expect(messageLabel(result("Run the tests", "FAILED (exit 1) after 13s (queued 0s, peak 65 MB)"))).toBe("The board: Run the tests: FAILED (exit 1) after 13s")
})

test("names every part of a message that carries several", () => {
  const both = `${result("One", "OK after 1s (queued 0s)")}\n\n---\n\n# Message from Alma\n\nHello\n\n${result("Two", "CANCELLED after 3s (queued 0s)")}`
  expect(messageLabel(both)).toBe("The board: One: OK after 1s, Message from Alma, Two: CANCELLED after 3s")
})

test("says which question was answered", () => {
  const question = { question: "Which database?", answer: "SQLite", status: "answered" }
  expect(messageLabel(wakeText(question as never))).toBe("The board: Which database? (answered)")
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
