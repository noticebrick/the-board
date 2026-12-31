import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"

test("the board's rules ask for Claude's approval of every pull request", () => {
  expect(readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8")).toContain("Get Claude's approval for every PR")
})
