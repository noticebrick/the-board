import { expect, test } from "bun:test"
import { foldersToWake } from "../src/wake-projects.ts"

test("wakes the other projects that have something going on, and no more", async () => {
  const stored: Record<string, unknown> = {
    ...Object.fromEntries(["own", "goal", "done", "rule", "off", "job", "pr", "gone"].map((id) => [`folders/${id}`, `/${id}`])),
    "goals/own": [{ status: "running", directory: "/own" }],
    "goals/goal": [{ status: "done" }, { status: "running", directory: "/goal" }],
    "goals/done": [{ status: "done" }, { status: "cancelled" }],
    "goals/gone": [{ status: "running" }],
    "goals/global": [{ status: "paused", directory: "/plain" }],
    "rules/rule": { r: { rule: { enabled: true } } },
    "rules/off": { r: { rule: { enabled: false } } },
    "rules/global:/notes": { r: { rule: { enabled: true } } },
    "board/pr": { entries: [{ url: "https://github.com/o/r/pull/1", pr: 1, task: "t", title: "x", state: "working", sessionID: "s", updatedAt: 1 }] },
    "board/done": { entries: [] },
  }
  const storage = {
    get: async (key: string) => stored[key],
    set: async () => {},
    scan: async ({ prefix }: { prefix: string }) => ({ entries: Object.entries(stored).flatMap(([key, value]) => (key.startsWith(prefix) ? [{ key, value }] : [])) }),
  }
  const found = await foldersToWake({ storage: storage as never, own: "own", busy: ["job", "own", "global"], exists: (path) => path !== "/gone" })
  expect(found.toSorted()).toEqual(["/goal", "/job", "/notes", "/plain", "/pr", "/rule"])
})
