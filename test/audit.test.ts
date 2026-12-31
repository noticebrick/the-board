import { afterAll, describe, expect, test } from "bun:test"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { auditLine, auditOf, sameFinding } from "../src/action-text.ts"
import { personsCall } from "../src/guard.ts"
import { closeWorlds, sleep, world } from "./world.ts"

afterAll(closeWorlds)

const hole = { priority: "P0", title: "SQL is built from the query string", body: "Anyone can read the table.", fix: "Bind the values.", file: "src/db.ts", line: 12, security: true }
const leak = { priority: "P2", title: "The file handle is never closed", body: "Each call leaks one.", file: "src/read.ts", line: 40 }
const race = { priority: "P1", title: "Two writers lose each other's change", body: "There is no lock.", file: "src/store.ts", line: 7 }

type World = Awaited<ReturnType<typeof world>>
const view = async (w: World) => auditOf((await w.rpc("actions")).actions, (await w.rpc("actions")).findings)

async function audited(w: World, findings: object[] = [hole, leak], more: object = {}) {
  const { sessionID } = await w.rpc("startAction", { kind: "audit", ...more })
  await w.call("board_result", sessionID, { summary: "Mostly sound.", checked: "Covered src. Not covered: web.", findings })
  return sessionID as string
}

describe("a codebase audit", () => {
  test("reads in a copy with a reviewer, and lists what it hands in", async () => {
    const w = await world()
    const { sessionID } = await w.rpc("startAction", { kind: "audit", instruction: "Look at the database first." })
    const prompt = await w.told(sessionID, "Audit the codebase")
    expect(prompt).toContain("Change nothing")
    expect(prompt).toContain("what you did not cover")
    expect(prompt).toContain("Look at the database first.")
    expect(prompt).not.toContain("Earlier audits")
    expect(w.sessions.get(sessionID).location.directory).not.toBe(w.root)
    await expect(w.rpc("startAction", { kind: "audit" })).rejects.toThrow("already auditing the codebase")
    await expect(w.call("board_result", sessionID, { summary: "Done.", checked: "All." })).rejects.toThrow("An audit needs `findings`")
    await w.call("board_result", sessionID, { summary: "Mostly sound.", checked: "All of src.", findings: [leak, hole] })
    const audit = await view(w)
    expect(audit.open.map((finding) => [finding.id, finding.priority, finding.security])).toEqual([["F2", "P0", true], ["F1", "P2", undefined]])
    expect(auditLine(audit)).toBe("2 open: 1 P0, 1 P2")
    expect(w.forge.posted).toEqual([])
    expect((await w.task("codebase-audit")).status).toBe("completed")
  }, 30_000)

  test("tells a later one what was reported, and does not take a finding twice, dismissed ones included", async () => {
    const w = await world()
    await audited(w)
    await expect(w.rpc("dismissFinding", { id: "F2" })).rejects.toThrow("Say why")
    await w.rpc("dismissFinding", { id: "F2", reason: "The process ends right after." })
    const { sessionID } = await w.rpc("startAction", { kind: "audit" })
    const prompt = await w.told(sessionID, "Audit the codebase")
    expect(prompt).toContain("F1 P0 SQL is built from the query string (`src/db.ts:12`): open")
    expect(prompt).toContain("F2 P2 The file handle is never closed (`src/read.ts:40`): dismissed: The process ends right after.")
    await w.call("board_result", sessionID, { summary: "One more.", checked: "All.", findings: [{ ...leak, title: "File handle is never closed", line: 41 }, race], fixed: ["F1"] })
    let audit = await view(w)
    expect(audit.all.map((finding) => [finding.id, finding.state])).toEqual([["F1", "fixed"], ["F2", "dismissed"], ["F3", "open"]])
    // What was fixed and is reported again is open again.
    await audited(w, [hole])
    audit = await view(w)
    expect(audit.all.map((finding) => [finding.id, finding.state])).toEqual([["F1", "open"], ["F2", "dismissed"], ["F3", "open"]])
    await w.rpc("dismissFinding", { id: "F2", reopen: true })
    expect((await view(w)).all[1]).toMatchObject({ state: "open" })
  }, 30_000)

  test("tells findings apart by file, title and line", () => {
    expect(sameFinding(leak, { ...leak, title: "Never closed: the file handle", line: 90 })).toBe(true)
    expect(sameFinding(leak, { ...leak, file: "src/other.ts" })).toBe(false)
    expect(sameFinding(leak, { ...leak, title: "The path is not checked" })).toBe(false)
    expect(sameFinding(leak, { ...leak, title: "Handle of the file stays open", line: 41 })).toBe(true)
  })

  test("makes an issue of a finding once, signed, and asks before a security one goes where all can read it", async () => {
    const w = await world()
    await audited(w)
    expect(await w.rpc("createIssues", { ids: ["F1", "F2"] })).toEqual({ created: [], ask: ["F1"] })
    expect(w.forge.posted).toEqual([])
    const made = await w.rpc("createIssues", { ids: ["F1", "F2"], publicOK: true })
    expect(made.created.map((item: { id: string }) => item.id)).toEqual(["F1", "F2"])
    const [first] = w.forge.posted
    expect(first!.body.title).toBe(hole.title)
    expect(first!.body.body).toContain("Where: `src/db.ts:12`")
    expect(first!.body.body).toContain("[The Board](https://github.com/noticebrick/the-board)")
    expect((await view(w)).all[0]!.issue).toEqual({ number: made.created[0].number, url: made.created[0].url })
    expect(await w.rpc("createIssues", { ids: ["F1", "F2"], publicOK: true })).toEqual({ created: [] })
    expect(w.forge.posted).toHaveLength(2)
  }, 30_000)

  test("does not ask for a private repository, and finds the issue a restart cut off", async () => {
    const w = await world()
    w.forge.keepPrivate()
    await audited(w)
    const { created } = await w.rpc("createIssues", { ids: ["F1"] })
    expect(created).toHaveLength(1)
    // As if the board stopped between the host taking the issue and it being written down.
    await w.restart(async () => {
      const key = `actions/${w.projectID}`
      const book = (await w.storage.get(key)) as any
      delete book.findings.audit[0].issue
      book.findings.audit[0].creating = Date.now()
      await w.storage.set(key, book)
    })
    expect((await w.rpc("createIssues", { ids: ["F1"] })).created).toEqual(created)
    expect(w.forge.posted).toHaveLength(1)
  }, 30_000)

  test("has a worker fix a finding, whose pull request closes its issue", async () => {
    const w = await world()
    w.forge.keepPrivate()
    await audited(w)
    const { created } = await w.rpc("createIssues", { ids: ["F1"] })
    await expect(w.rpc("startAction", { kind: "fix", finding: "F9" })).rejects.toThrow("no finding F9")
    const { sessionID } = await w.rpc("startAction", { kind: "fix", finding: "F1" })
    const prompt = await w.told(sessionID, "Fix audit finding F1")
    expect(prompt).toContain("Anyone can read the table.")
    expect(prompt).toContain(`Closes #${created[0].number}`)
    await expect(w.rpc("startAction", { kind: "fix", finding: "F1" })).rejects.toThrow("already fixing F1")
    await w.call("board_pr_create", sessionID, { title: "Bind the values", body: "Binds them.", task: "fix-audit-f1", note: "Fixes F1.", head: "topic-fix" })
    expect(w.forge.pulls.at(-1)!.body).toContain(`Closes #${created[0].number}`)
    for (let i = 0; i < 100 && (await view(w)).fix("F1")?.state !== "done"; i++) {
      w.emit("session.execution.succeeded", sessionID)
      await sleep(30)
    }
    expect((await view(w)).fix("F1")).toMatchObject({ state: "done", finding: "F1" })
    await w.rpc("dismissFinding", { id: "F2", reason: "No." })
    await expect(w.rpc("startAction", { kind: "fix", finding: "F2" })).rejects.toThrow("F2 is dismissed")
  }, 30_000)

  test("is told to hand in at its spending limit, and stopped well past it", async () => {
    const w = await world({ auditTickMs: 40 })
    await expect(w.rpc("startAction", { kind: "audit", budget: 0 })).rejects.toThrow("number of dollars above 0")
    const { sessionID } = await w.rpc("startAction", { kind: "audit", budget: 2 })
    w.used(sessionID, 2.1)
    expect(await w.told(sessionID, "spending limit")).toContain("Hand in with board_result now")
    expect((await view(w)).working).toMatchObject({ budget: 2, spent: 2.1, limited: true })
    w.used(sessionID, 3.5)
    for (let i = 0; i < 100 && (await view(w)).working; i++) await sleep(30)
    expect((await view(w)).latest).toMatchObject({ state: "stopped", reason: "The spending limit of $2.00 was reached: $3.50 used." })
    expect(w.interrupted).toEqual([sessionID])
    expect(w.prompts.filter((item) => item.text.includes("spending limit"))).toHaveLength(1)
  }, 30_000)

  test("runs from a schedule, with its instruction and limit", async () => {
    const w = await world()
    const { id } = await w.rpc("saveRule", { name: "Weekly audit", trigger: { type: "hours", hours: 168 }, role: "", task: "Mind the parser.", perDay: 1, anyone: false, audit: true, budget: 4 })
    await w.rpc("runRule", { id })
    let audit = await view(w)
    for (let i = 0; i < 100 && !audit.working; i++) {
      await sleep(30)
      audit = await view(w)
    }
    expect(audit.working).toMatchObject({ kind: "audit", by: "Weekly audit", instruction: "Mind the parser.", budget: 4 })
    expect((await w.rpc("rules")).rules[0]).toMatchObject({ audit: true, budget: 4, roleName: "" })
  }, 30_000)

  test("reads a folder without git itself, and starts no fix there", async () => {
    const w = await world()
    rmSync(join(w.root, ".git"), { recursive: true, force: true })
    const sessionID = await audited(w)
    const started = w.sessions.size
    await expect(w.rpc("startAction", { kind: "fix", finding: "F1" })).rejects.toThrow("The project is not in git")
    expect(w.sessions.size).toBe(started)
    const prompt = await w.told(sessionID, "Audit the codebase")
    expect(prompt).toContain("not in git")
    expect(prompt).not.toContain("your copy")
  }, 30_000)

  test("is a person's to start and to judge", () => {
    for (const method of ["startAction", "createIssues", "dismissFinding"]) expect(personsCall(`curl -X POST http://localhost:4096/rpc/the-board/${method}`)).toContain("Only a person")
  })
})
