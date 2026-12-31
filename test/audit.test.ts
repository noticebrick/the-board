import { afterAll, describe, expect, test } from "bun:test"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { auditLine, auditOf, findingNotes, findingState, sameFinding } from "../src/action-text.ts"
import { personsCall } from "../src/guard.ts"
import { commit } from "./repository.ts"
import { READING_RULES } from "../src/roles.ts"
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
    const made = commit(w.sessions.get(sessionID).location.directory, "src/db.ts", "bound")
    await w.call("board_pr_create", sessionID, { title: "Bind the values", body: "Binds them.", task: "fix-audit-f1", note: "Fixes F1.", head: "topic-fix" })
    expect(w.forge.pulls.at(-1)!.body).toContain(`Closes #${created[0].number}`)
    for (let i = 0; i < 100 && (await view(w)).fix("F1")?.state !== "done"; i++) {
      w.emit("session.execution.succeeded", sessionID)
      await sleep(30)
    }
    expect((await view(w)).fix("F1")).toMatchObject({ state: "done", finding: "F1" })
    // The pull request is its report: nobody has checked it yet.
    const [claimed] = (await view(w)).claimed
    expect(claimed).toMatchObject({ id: "F1", report: { session: sessionID, how: `commit ${made.slice(0, 7)}` } })
    expect(findingState(claimed!)).toBe("fixed, not checked yet")
    await expect(w.call("board_findings", sessionID, { confirm: ["F1"] })).rejects.toThrow("Only a Reviewer or an audit agent")
    await w.rpc("dismissFinding", { id: "F2", reason: "No." })
    await expect(w.rpc("startAction", { kind: "fix", finding: "F2" })).rejects.toThrow("F2 is dismissed")
  }, 30_000)

  test("has a finding open again when the pull request that fixed it is closed unmerged", async () => {
    const w = await world()
    w.forge.keepPrivate()
    await audited(w)
    const { sessionID } = await w.rpc("startAction", { kind: "fix", finding: "F1" })
    await w.told(sessionID, "Fix audit finding F1")
    commit(w.sessions.get(sessionID).location.directory, "src/db.ts", "bound")
    await w.call("board_pr_create", sessionID, { title: "Bind the values", body: "Binds them.", task: "fix-audit-f1", note: "Fixes F1.", head: "topic-fix" })
    for (let i = 0; i < 100 && (await view(w)).fix("F1")?.state !== "done"; i++) {
      w.emit("session.execution.succeeded", sessionID)
      await sleep(30)
    }
    expect((await view(w)).claimed.map((finding) => finding.id)).toEqual(["F1"])
    const number = w.forge.pulls.at(-1)!.number
    await w.call("board_pr_close", sessionID, { url: w.url(`pulls/${number}`) })
    for (let i = 0; i < 100 && (await view(w)).claimed.length; i++) await sleep(30)
    const audit = await view(w)
    expect(audit.claimed).toEqual([])
    expect(audit.all.find((finding) => finding.id === "F1")).toMatchObject({ state: "open" })
    await w.rpc("startAction", { kind: "fix", finding: "F1" })
  }, 30_000)

  test("claims nothing for a pull request that was closed while its agent still worked", async () => {
    const w = await world()
    w.forge.keepPrivate()
    await audited(w)
    const { sessionID } = await w.rpc("startAction", { kind: "fix", finding: "F1" })
    await w.told(sessionID, "Fix audit finding F1")
    commit(w.sessions.get(sessionID).location.directory, "src/db.ts", "bound")
    await w.call("board_pr_create", sessionID, { title: "Bind the values", body: "Binds them.", task: "fix-audit-f1", note: "Fixes F1.", head: "topic-fix" })
    const number = w.forge.pulls.at(-1)!.number
    await w.call("board_pr_close", sessionID, { url: w.url(`pulls/${number}`) })
    for (let i = 0; i < 100 && (await view(w)).fix("F1")?.state === "working"; i++) {
      w.emit("session.execution.succeeded", sessionID)
      await sleep(30)
    }
    expect((await view(w)).fix("F1")).toMatchObject({ state: "stopped" })
    expect((await view(w)).claimed).toEqual([])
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

  test("is not continued past its limit by a try that was waiting", async () => {
    const w = await world({ auditTickMs: 40 })
    await w.rpc("saveSettings", { autoResume: true })
    try {
      const { sessionID } = await w.rpc("startAction", { kind: "audit", budget: 2 })
      w.sessions.get(sessionID).time = { created: 1, updated: Date.now(), busy: Date.now() - 100, idle: Date.now() }
      w.announce("session.execution.failed", { sessionID, error: { type: "provider.internal", message: "Upstream failed: error code: 1033", status: 530 } })
      const waiting = async () => (await w.rpc("list")).agents.find((agent: { sessionID: string }) => agent.sessionID === sessionID)?.resume
      for (let i = 0; i < 100 && !(await waiting()); i++) await sleep(30)
      expect(await waiting()).toMatchObject([{ state: "waiting" }])
      w.used(sessionID, 3.5)
      for (let i = 0; i < 100 && (await view(w)).working; i++) await sleep(30)
      await sleep(100)
      expect(await waiting()).toBeUndefined()
    } finally {
      await w.rpc("saveSettings", { autoResume: false })
    }
  }, 30_000)

  test("stopped at its limit is not continued when something wakes it and the provider fails", async () => {
    const w = await world({ auditTickMs: 40 })
    await w.rpc("saveSettings", { autoResume: true })
    try {
      const { sessionID } = await w.rpc("startAction", { kind: "audit", budget: 2 })
      w.used(sessionID, 3.5)
      for (let i = 0; i < 100 && (await view(w)).working; i++) await sleep(30)
      expect((await view(w)).latest).toMatchObject({ state: "stopped" })
      // A queued command or a subagent of it starts a turn, which the provider fails.
      w.sessions.get(sessionID).time = { created: 1, updated: Date.now(), busy: Date.now() - 100, idle: Date.now() }
      w.announce("session.execution.failed", { sessionID, error: { type: "provider.internal", message: "Upstream failed: error code: 1033", status: 530 } })
      await sleep(300)
      expect((await w.rpc("list")).agents.find((agent: { sessionID: string }) => agent.sessionID === sessionID)?.resume).toBeUndefined()
    } finally {
      await w.rpc("saveSettings", { autoResume: false })
    }
  }, 30_000)

  describe("whose action was stopped", () => {
    const down = { type: "provider.internal", message: "Upstream failed: error code: 1033", status: 530 }
    const row = async (w: World, sessionID: string) => (await w.rpc("list")).agents.find((agent: { sessionID: string }) => agent.sessionID === sessionID)?.resume
    /** A turn of the session ends with this, and the board is given time to act on it. */
    const turn = async (w: World, sessionID: string, type: string, more: object = {}) => {
      w.sessions.get(sessionID).time = { created: 1, updated: Date.now(), busy: Date.now() - 100, idle: Date.now() }
      w.announce(type, { sessionID, ...more })
      await sleep(100)
    }
    const resuming = async (run: (w: World) => Promise<void>) => {
      const w = await world()
      await w.rpc("saveSettings", { autoResume: true })
      try {
        await run(w)
      } finally {
        await w.rpc("saveSettings", { autoResume: false })
      }
    }
    const ended = async (w: World, sessionID: string) => {
      await turn(w, sessionID, "session.execution.succeeded")
      for (let i = 0; i < 100 && (await w.rpc("actions")).actions.find((action: { sessionID: string }) => action.sessionID === sessionID).state === "working"; i++) await sleep(50)
      expect((await w.rpc("actions")).actions.find((action: { sessionID: string }) => action.sessionID === sessionID).state).toBe("stopped")
    }

    test("is continued like any other when the stop was not the spending limit", () =>
      resuming(async (w) => {
        w.forge.keepPrivate()
        await audited(w)
        const { sessionID: fix } = await w.rpc("startAction", { kind: "fix", finding: "F1" })
        await ended(w, fix)
        await turn(w, fix, "session.execution.failed", { error: down })
        expect(await row(w, fix)).toMatchObject([{ state: "waiting" }])
        const { sessionID: audit } = await w.rpc("startAction", { kind: "audit", budget: 2 })
        w.used(audit, 0.5)
        await ended(w, audit)
        await turn(w, audit, "session.execution.failed", { error: down })
        expect(await row(w, audit)).toMatchObject([{ state: "waiting" }])
      }), 30_000)

    test("is left alone, and the feed says why, when an audit that ended otherwise is past its limit", () =>
      resuming(async (w) => {
        const { sessionID } = await w.rpc("startAction", { kind: "audit", budget: 2 })
        await ended(w, sessionID)
        w.used(sessionID, 2.5)
        await turn(w, sessionID, "session.execution.failed", { error: down })
        expect(await row(w, sessionID)).toBeUndefined()
        expect((await w.rpc("activity", {})).items.map((item: { text: string }) => item.text)).toContain("Not continued: It is past its spending limit.")
      }), 30_000)
  })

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

/** A session the main agent started with a role. */
async function withRole(w: World, role: string) {
  const before = new Set(w.sessions.keys())
  await w.call("board_agent_dispatch", w.session(`starter-${before.size}`), { task: "Check the fixes of the audit.", role })
  return [...w.sessions.keys()].filter((id) => !before.has(id) && !id.includes("starter-"))[0]!
}

describe("a finding an agent says it fixed", () => {
  test("is read by any agent, and shows as fixed and not checked, with who said so and how", async () => {
    const w = await world()
    await audited(w, [hole, leak, race])
    await w.rpc("dismissFinding", { id: "F3", reason: "One writer." })
    const alma = w.session("alma")
    const list: string = await w.call("board_findings", alma)
    expect(list.split("\n")[0]).toBe("Findings: 2 open")
    for (const part of ["F1", "P0", hole.title, "src/db.ts:12", hole.body, `Suggested fix: ${hole.fix}`, "F2", leak.body]) expect(list).toContain(part)
    expect(list).not.toContain(race.title)

    await expect(w.call("board_findings", alma, { fixed: [{ id: "F1", how: " " }] })).rejects.toThrow("the commit or a sentence")
    const answer: string = await w.call("board_findings", alma, { fixed: [{ id: "F1", how: `abc1234 binds the values in ${w.root}/src/db.ts` }, { id: "F3", how: "Gone." }, { id: "F9", how: "Gone." }] })
    // One that cannot be reported does not lose the others.
    expect(answer.split("\n")[0]).toBe("Reported F1 fixed, not checked yet")
    expect(answer).toContain("FAILED, F3: F3 is dismissed.")
    expect(answer).toContain("FAILED, F9: There is no finding F9.")
    expect(answer).toContain("2 of 3 failed: repeat only those.")
    const audit = await view(w)
    expect(audit.open.map((finding) => finding.id)).toEqual(["F2"])
    expect(audit.claimed.map((finding) => finding.id)).toEqual(["F1"])
    expect(audit.closed.map((finding) => finding.id)).toEqual(["F3"])
    const [claimed] = audit.claimed
    expect(findingState(claimed!)).toBe("fixed, not checked yet")
    // No folder of this machine is kept, as in a result.
    expect(findingNotes(claimed!)).toEqual([expect.stringMatching(/^Reported by \S+: abc1234 binds the values in src\/db\.ts$/)])
    expect(auditLine(audit)).toBe("1 open: 1 P2 · 1 fixed, not checked yet")
    expect(await w.call("board_findings", alma)).toContain("Fixed, not checked yet:\n- F1")
    await expect(w.rpc("startAction", { kind: "fix", finding: "F1" })).rejects.toThrow("F1 is fixed")
    await w.call("board_findings", alma, { fixed: [{ id: "F2", how: "Closed in finally." }] })
    expect(auditLine(await view(w))).toBe("2 fixed, not checked yet")
  }, 30_000)

  test("is confirmed by a Reviewer or the audit's agent, never by the one that reported it", async () => {
    const w = await world()
    const auditor = await audited(w, [hole, leak, race])
    const alma = w.session("alma")
    await w.call("board_findings", alma, { fixed: [{ id: "F1", how: "abc1234" }, { id: "F2", how: "abc1234" }] })
    await expect(w.call("board_findings", alma, { confirm: ["F1"] })).rejects.toThrow("Only a Reviewer or an audit agent")
    await expect(w.call("board_findings", w.session("bruno"), { confirm: ["F1"] })).rejects.toThrow("Only a Reviewer or an audit agent")

    const reviewer = await withRole(w, "Reviewer")
    await w.call("board_findings", reviewer, { fixed: [{ id: "F3", how: "abc1234" }] })
    const answer: string = await w.call("board_findings", reviewer, { confirm: ["F1", "F3"] })
    expect(answer.split("\n")[0]).toBe("Confirmed F1 fixed")
    expect(answer).toContain("You reported F3 yourself")
    // The audit's agent has handed in, and still confirms.
    expect(await w.call("board_findings", auditor, { confirm: ["F2"] })).toBe("Confirmed F2 fixed")
    const audit = await view(w)
    expect(audit.claimed.map((finding) => finding.id)).toEqual(["F3"])
    expect(audit.closed.map((finding) => [finding.id, findingState(finding)])).toEqual([["F1", "fixed"], ["F2", "fixed"]])
    expect(findingNotes(audit.closed[0]!)).toEqual([expect.stringContaining("abc1234"), expect.stringMatching(/^Checked by \S+$/)])
    expect(auditLine(audit)).toBe("3 fixed, 1 not checked yet")
    // Nothing an agent can call dismisses one or takes it back.
    expect(Object.keys((w.tool("board_findings").input as { properties: object }).properties)).toEqual(["fixed", "confirm"])
    await expect(w.call("board_findings", alma, { fixed: [{ id: "F1", how: "Again." }] })).rejects.toThrow("F1 is already fixed")
  }, 30_000)

  test("is checked by a later audit, which reopens what it finds again", async () => {
    const w = await world()
    await audited(w)
    await w.call("board_findings", w.session("alma"), { fixed: [{ id: "F1", how: "abc1234" }, { id: "F2", how: "def5678" }] })
    const { sessionID } = await w.rpc("startAction", { kind: "audit" })
    const prompt = await w.told(sessionID, "Audit the codebase")
    expect(prompt).toContain("F1 P0 SQL is built from the query string (`src/db.ts:12`): fixed, not checked yet")
    expect(prompt).toContain("open or not checked yet")
    await w.call("board_result", sessionID, { summary: "One is back.", checked: "All.", findings: [leak], fixed: ["F1"] })
    const audit = await view(w)
    expect(audit.claimed).toEqual([])
    expect(audit.all.map((finding) => [finding.id, finding.state])).toEqual([["F1", "fixed"], ["F2", "open"]])
    expect(findingNotes(audit.all[0]!)).toEqual([expect.stringContaining("abc1234"), expect.stringMatching(/^Checked by \S+$/)])
    expect(findingNotes(audit.all[1]!)).toEqual([])
    expect(audit.all[1]!.report).toBeUndefined()
  }, 30_000)

  test("is the human's to mark as fixed and to reopen", async () => {
    const w = await world()
    await audited(w, [hole, leak, race])
    await w.call("board_findings", w.session("alma"), { fixed: [{ id: "F2", how: "abc1234" }] })
    await w.rpc("dismissFinding", { id: "F1", fixed: true })
    await w.rpc("dismissFinding", { id: "F2", fixed: true })
    let audit = await view(w)
    expect(audit.closed.map((finding) => [finding.id, findingState(finding)])).toEqual([["F1", "fixed"], ["F2", "fixed"]])
    expect(findingNotes(audit.closed[0]!)).toEqual(["Marked as fixed by you"])
    await expect(w.rpc("dismissFinding", { id: "F1", fixed: true })).rejects.toThrow("F1 is fixed")
    await w.rpc("dismissFinding", { id: "F1", reopen: true })
    await w.rpc("dismissFinding", { id: "F2", reopen: true })
    audit = await view(w)
    expect(audit.open).toHaveLength(3)
    expect(audit.all.flatMap(findingNotes)).toEqual([])
    await expect(w.rpc("dismissFinding", { id: "F1", reopen: true })).rejects.toThrow("F1 is open")
    // A claim can be taken back the same way.
    await w.call("board_findings", w.session("alma"), { fixed: [{ id: "F1", how: "abc1234" }] })
    await w.rpc("dismissFinding", { id: "F1", reopen: true })
    expect((await view(w)).claimed).toEqual([])
  }, 30_000)

  test("leaves the findings of pull request reviews alone", async () => {
    const w = await world()
    w.request(7)
    await audited(w, [hole])
    const { sessionID } = await w.rpc("startAction", { kind: "review", number: 7 })
    await w.call("board_result", sessionID, { summary: "One problem.", checked: "All.", findings: [leak], verdict: "changes" })
    await w.call("board_findings", w.session("alma"), { fixed: [{ id: "F1", how: "abc1234" }] })
    const reviewer = await withRole(w, "Reviewer")
    await w.call("board_findings", reviewer, { confirm: ["F1"] })
    const { findings } = await w.rpc("actions")
    expect(findings[w.url("pulls/7")]).toMatchObject([{ id: "F1", state: "open" }])
    expect(findings.audit).toMatchObject([{ id: "F1", state: "fixed" }])
  }, 30_000)

  test("is out of reach of a session that only reads", async () => {
    const w = await world()
    rmSync(join(w.root, ".git"), { recursive: true, force: true })
    const sessionID = await audited(w)
    const refusals: string[] = []
    for (const before of w.hooks.get("execute.before")!) await (async () => before({ id: "c1", sessionID, tool: "board_findings", input: {} }))().catch((error: Error) => refusals.push(error.message))
    expect(refusals).toContainEqual(expect.stringContaining("only reads"))
    expect(READING_RULES.filter((rule) => rule.effect === "allow").map((rule) => rule.action)).not.toContain("board_findings")
  }, 30_000)
})
