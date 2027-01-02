import { expect, test } from "bun:test"
import { createRoleBadges, roleIcon, roleOfTitle } from "../src/gui/role-icons.js"
import { markedName } from "../src/role-marks.js"

test("a title's symbol tells the built-in role", () => {
  for (const role of ["Coordinator", "Worker", "Reviewer", "Investigator", "Challenger"]) expect(roleOfTitle(markedName("Kosta", role))).toBe(role)
  expect(roleOfTitle("Kosta")).toBeUndefined()
  expect(roleOfTitle(undefined)).toBeUndefined()
  expect(roleOfTitle(markedName("Kosta", "Translator"))).toBeUndefined()
  expect(roleIcon("Translator")).toBe("graduation-cap")
})

test("a badge follows the role and is set once", () => {
  const session = { id: "ses_1", title: markedName("Kosta", "Worker") }
  const calls: [string, unknown][] = []
  const badges = createRoleBadges({ List: () => [session] as unknown as Session[], SetOwner: (id, spec) => void calls.push([id, spec?.badge]) })
  badges()
  badges()
  session.title = markedName("Kosta", "Reviewer")
  badges()
  session.title = "Kosta"
  badges()
  badges()
  expect(calls).toEqual([["ses_1", "Worker"], ["ses_1", "Reviewer"], ["ses_1", undefined]])
})
