import { expect, test } from "bun:test"
import { limitFrom } from "../src/goal-commands.ts"

test("a typed answer sets the spending limit, or adds to it", () => {
  expect(limitFrom("$20")).toBe(20)
  expect(limitFrom("Raise the limit to $12.50", 5)).toBe(12.5)
  expect(limitFrom("5 more", 10)).toBe(15)
  expect(limitFrom("+5", 10)).toBe(15)
  for (const unclear of ["go on", "10 or 20"]) expect(() => limitFrom(unclear, 10)).toThrow("is not a spending limit")
})
