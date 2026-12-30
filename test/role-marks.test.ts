import { expect, test } from "bun:test"
import { CHALLENGER, INVESTIGATOR } from "../src/goal-kinds.ts"
import { markedName } from "../src/role-marks.ts"
import { BUILTIN_ROLES } from "../src/roles.ts"

test("every role of the board has a symbol of its own, and the human's roles share one", () => {
  const roles = [...BUILTIN_ROLES, INVESTIGATOR, CHALLENGER].map((role) => role.name)
  const marks = [...roles, "Docs"].map((role) => markedName("Cleo", role))
  expect(new Set(marks).size).toBe(roles.length + 1)
  expect(markedName("Cleo", "constructor")).toBe(markedName("Cleo", "Docs"))
  expect(markedName("Cleo")).toBe("Cleo")
})
