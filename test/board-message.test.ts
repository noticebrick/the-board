import { expect, test } from "bun:test"
import { messageLabel } from "../src/board-message.ts"

test("names what a message is about by its headings, not by those in its code", () => {
  const result = "# Queued Command Result\n\n## Status\n\n```\n# a comment in the output\n```\n"
  expect(messageLabel(result)).toBe("The board: Queued Command Result")
  expect(messageLabel(`${result}\n# Question Answered\n\nYes\n\n${result}`)).toBe("The board: Queued Command Result, Question Answered")
  expect(messageLabel("Do the thing")).toBe("The board: message")
  expect(messageLabel(`# ${"x".repeat(300)}`)).toHaveLength(100)
})
