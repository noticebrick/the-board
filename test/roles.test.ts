import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { RoleStore } from "../src/role-store.ts"
import { AgentRoleStore, BUILTIN_ROLES, deniesShell, findRole, permissionsFor, roleText, type AgentRole } from "../src/roles.ts"

const file = () => join(mkdtempSync(join(tmpdir(), "board-roles-")), "roles.json")
const role = { name: "Scribe", instructions: "Write the docs.", access: "full" as const, starts: false }

describe("the role store", () => {
  test("has the built-in roles, and keeps the ones a person makes for every store of the installation", () => {
    const path = file()
    const store = new RoleStore(path)
    expect(store.list().map((r) => r.name)).toEqual(["Coordinator", "Worker", "Reviewer"])
    const id = store.save({ ...role, name: " Scribe ", model: { id: "m", providerID: "p" } })
    expect(new RoleStore(path).list().at(-1)).toEqual({ ...role, id, model: { id: "m", providerID: "p" }, builtin: false, hidden: false })
    store.save({ ...role, id, access: "check" })
    expect(store.list().at(-1)).toMatchObject({ id, access: "check" })
    expect(store.list()).toHaveLength(4)
    store.remove(id)
    expect(store.list()).toHaveLength(3)
  })

  test("refuses a name that is taken, also by a hidden built-in role, and an empty role", () => {
    const store = new RoleStore(file())
    store.hide("builtin:worker", true)
    expect(() => store.save({ ...role, name: "worker" })).toThrow("already a role")
    expect(() => store.save({ ...role, name: " " })).toThrow("no name")
    expect(() => store.save({ ...role, instructions: "" })).toThrow("no instructions")
    expect(() => store.save({ ...role, id: "nothing" })).toThrow("No such role")
    expect(() => store.remove("builtin:worker")).toThrow("No such role")
  })

  test("hides a built-in role and shows it again", () => {
    const store = new RoleStore(file())
    store.hide("builtin:reviewer", true)
    expect(store.list().find((r) => r.name === "Reviewer")!.hidden).toBe(true)
    expect(() => findRole(store.list(), "Reviewer")).toThrow("Roles: Coordinator, Worker.")
    store.hide("builtin:reviewer", false)
    expect(findRole(store.list(), " reviewer ").access).toBe("check")
    expect(() => store.hide("x", true)).toThrow("built-in")
  })

  test("leaves a file it cannot read as it is", () => {
    const path = file()
    writeFileSync(path, "{")
    expect(() => new RoleStore(path).save(role)).toThrow()
    expect(readFileSync(path, "utf8")).toBe("{")
  })
})

describe("what a role may do", () => {
  test("is held to by the session's permission rules", () => {
    expect(permissionsFor("full")).toBeUndefined()
    expect(permissionsFor("lead")).toBeUndefined()
    expect(permissionsFor("check")).toEqual([{ action: "edit", resource: "*", effect: "deny" }])
    // Not even a git command that reads: it can be made to run any program.
    expect(permissionsFor("plan")).toEqual([{ action: "edit", resource: "*", effect: "deny" }, { action: "shell", resource: "*", effect: "deny" }])
    expect([deniesShell(permissionsFor("plan")), deniesShell(permissionsFor("check")), deniesShell(undefined)]).toEqual([true, false, false])
  })

  test("only the Coordinator starts agents", () => {
    expect(BUILTIN_ROLES.filter((r) => r.starts).map((r) => r.name)).toEqual(["Coordinator"])
  })
})

describe("what an agent reads about its role", () => {
  const given: AgentRole = { name: "Worker", instructions: "Do the task.", access: "full", starts: false }

  test("says where its copy is and what happens to it", () => {
    const base = "0123456789abcdef"
    expect(roleText(given)).toBe("# Your role: Worker\n\nDo the task.")
    expect(roleText({ ...given, copy: { directory: "/c/1", branch: "board/1", base } })).toContain("/c/1, on the branch `board/1`, which started at commit 0123456789ab.")
    expect(roleText({ ...given, access: "check", copy: { directory: "/c/2", base } })).toContain("throwaway copy of the repository, /c/2")
    const external = roleText({ ...given, access: "check", copy: { directory: "/c/3", base, external: true } })
    expect(external).toContain("/c/3")
    expect(external).not.toContain("throwaway")
  })

  test("says that a role that starts agents may", () => {
    expect(roleText({ ...given, starts: true })).toContain("board_agent_dispatch without asking")
  })

  test("names the tools as they are now, whenever its instructions were saved", () => {
    const instructions = "Start with agent_dispatch, hand in with goal_report, ask with board_ask. Keep my_task_list and task_list-old."
    expect(roleText({ ...given, instructions })).toContain("Start with board_agent_dispatch, hand in with board_goal_report, ask with board_ask. Keep my_task_list and task_list-old.")
  })
})

describe("the roles agents were started with", () => {
  const data = new Map<string, unknown>()
  const storage = { get: async (key: string) => structuredClone(data.get(key)), set: async (key: string, value: unknown) => void data.set(key, structuredClone(value)) }
  const given: AgentRole = { name: "Worker", instructions: "i", access: "full", starts: false }

  test("are seen by every store of the project, and forgotten with the agent unless its copy is still there", async () => {
    const [one, two] = [new AgentRoleStore(storage, "agent-roles/p"), new AgentRoleStore(storage, "agent-roles/p")]
    const there = { directory: tmpdir(), base: "b" }
    await one.set("plain", given, { plain: "Alma" })
    expect(await two.get("plain")).toEqual(given)
    await one.set("kept", { ...given, copy: there }, { kept: "Otis", plain: "Alma" })
    await one.set("goal", { ...given, copy: there, goal: "g1" }, { goal: "Vera", kept: "Otis", plain: "Alma" })
    await two.set("new", given, { new: "Zane" })
    expect(Object.keys(await one.all()).toSorted()).toEqual(["kept", "new"])
  })
})
