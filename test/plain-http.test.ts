// A GitLab on plain http: the board keeps a merge request's URL with https://, as its parser writes it, and the host's
// own lists say http://. Both name the same merge request.
import { afterAll, afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { findingsOf, holding, HUMAN, otherPulls, workOn, type Action, type Finding } from "../src/action-text.ts"
import { Automation, AutomationStore, type AutomationDeps } from "../src/automation.ts"
import { accountStoreSingleton, AccountStore } from "../src/forge/accounts.ts"
import { issueRepo } from "../src/forge/issues.ts"
import { TheBoard } from "../src/rpc.ts"
import { BoardStore } from "../src/store.ts"
import { git, repository } from "./repository.ts"
import { closeWorlds, world } from "./world.ts"

afterAll(closeWorlds)

const servers: { stop(force?: boolean): void }[] = []
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
})

const memory = () => {
  const data = new Map<string, string>()
  return {
    get: async (key: string) => (data.has(key) ? JSON.parse(data.get(key)!) : undefined),
    set: async (key: string, value: unknown) => void data.set(key, JSON.stringify(value)),
  }
}

const SHA = "a".repeat(40)
let boards = 0

/** A board that merges by itself, on a GitLab whose one merge request is approved and green. */
async function gitlab({ earlier = [] as string[] } = {}) {
  const merged: string[] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url)
      const path = url.pathname.replace("/api/v4/", "")
      const mr = { iid: 7, title: "Change 7", author: { username: "bot" }, labels: [], created_at: "2026-12-20T00:00:00Z", source_branch: "topic", target_branch: "main", sha: SHA, source_project_id: 1, target_project_id: 1, state: merged.length ? "merged" : "opened" }
      const job = { name: "ci", status: "SUCCESS", allowFailure: false }
      if (url.pathname === "/api/graphql")
        return Response.json({ data: { project: { mergeRequest: { iid: "7", title: mr.title, state: mr.state, draft: false, sourceBranch: "topic", targetBranch: "main", diffHeadSha: SHA, conflicts: false, detailedMergeStatus: "MERGEABLE", approved: false, approvedBy: { nodes: [] }, reviewers: { nodes: [] }, headPipeline: { status: "SUCCESS", jobs: { nodes: [job] } }, diffStats: [] } } } })
      if (path === "user") return Response.json({ username: "bot" })
      if (path === "projects/me%2Fapp") return Response.json({ default_branch: "main", merge_method: "merge", permissions: { project_access: { access_level: 40 } } })
      if (path.endsWith("/merge_requests")) return Response.json(url.searchParams.get("state") === "opened" && !merged.length ? [mr] : [])
      if (path.endsWith("/merge_requests/7/merge")) return merged.push(url.pathname), Response.json({})
      if (path.endsWith("/merge_requests/7")) return Response.json(mr)
      if (path.endsWith("/repository/commits")) return Response.json([{ id: "base" }])
      if (path.endsWith("/commits/base/statuses")) return Response.json(["ci", ...earlier].map((name) => ({ name, status: "success" })))
      if (path.endsWith("/repository/branches/topic")) return Response.json({ commit: { id: SHA } })
      return Response.json([])
    },
  })
  servers.push(server)
  const host = `127.0.0.1:${server.port}`
  const accounts = new AccountStore({ file: join(mkdtempSync(join(tmpdir(), "board-accounts-")), "accounts.json"), env: {}, cli: false })
  accounts.add({ kind: "gitlab", host, login: "bot", token: "t", http: true })
  const directory = repository()
  git(directory, "remote", "add", "origin", `http://${host}/me/app.git`)
  const forge = { accounts, projectID: "p" }
  const repo = await issueRepo(forge, directory)
  const listed = `http://${host}/me/app/-/merge_requests/7`
  const kept = `https://${host}/me/app/-/merge_requests/7`
  const review: Action = { id: "r1", kind: "review", on: "pr", number: 7, url: listed, title: "Change 7", by: HUMAN, post: false, sessionID: "s", agent: "Ada", startedAt: 1, state: "done", head: SHA, base: "main", round: 1, result: { summary: "Fine.", checked: "All.", findings: [], fixed: [], verdict: "approve" } }
  const store = new AutomationStore(memory(), `automation/plain-${++boards}`)
  await store.change((data) => {
    data.settings.merge = true
    // As if merging had been turned on before this merge request was opened.
    data.since.merge = data.noted.merge = 1
  })
  const deps: AutomationDeps = {
    store,
    actions: () => ({ views: async () => ({ actions: [review], findings: {}, post: {} }), repository: async () => repo, loaded: async () => [] }) as never,
    forge,
    entries: async () => [],
    ask: async () => "q",
    full: async () => false,
    holding: () => false,
    record: () => {},
    changed: () => {},
    merged: async () => {},
    settleMs: 0,
    pollMs: 1e9,
  }
  const automation = new Automation(deps, `plain-${boards}`)
  const look = async () => {
    automation.start()
    await automation.check().finally(() => automation.stop())
  }
  return { automation, store, look, merged, listed, kept }
}

describe("a merge request on a plain-http GitLab", () => {
  test("is merged when nothing holds it", async () => {
    const board = await gitlab()
    await board.look()
    expect(board.merged).toHaveLength(1)
  })

  test("is not merged while a person holds it, also by a hold stored before", async () => {
    const board = await gitlab()
    await board.automation.hold(board.listed, true)
    expect((await board.store.read()).holds).toEqual([board.kept])
    await board.look()
    expect(board.merged).toEqual([])
    await board.automation.hold(board.listed, false)
    await board.look()
    expect(board.merged).toHaveLength(1)
  })

  test("is merged without a check a person says not to wait for", async () => {
    const board = await gitlab({ earlier: ["deploy"] })
    await board.look()
    const rows = await board.automation.rows()
    expect(holding(rows, board.kept)).toMatchObject({ note: "Merge waits for the check deploy to report", skips: ["deploy"] })
    await board.automation.skip(board.listed, "deploy")
    await board.look()
    expect(board.merged).toHaveLength(1)
  })
})

describe("one pull request under either scheme", () => {
  const listed = "http://git.example/group/app/-/merge_requests/7"
  const kept = "https://git.example/group/app/-/merge_requests/7"
  const action = { id: "a", kind: "review", url: listed } as Action
  const found = [{ id: "F1", priority: "P1", title: "Leak", state: "open" }] as Finding[]

  test("shows its work, findings and hold on the board's row", () => {
    expect(workOn(kept, [action], { [listed]: found })).toMatchObject({ actions: [action], findings: found, open: found })
    expect(findingsOf({ [listed]: found }, kept)).toEqual(found)
    expect(holding({ holds: [kept] }, listed).held).toBe(true)
    expect(otherPulls({ issues: [], pulls: [{ url: listed }] as never }, [{ url: kept }])).toEqual([])
  })

  test("has one row on the board", async () => {
    const store = new BoardStore(memory(), "board/plain")
    await store.update({ url: kept, task: "t", title: "Change", state: "waiting_review" }, "s")
    await store.update({ url: listed, task: "t", title: "Change", state: "fixing_ci" }, "s")
    expect((await store.list()).map((entry) => [entry.url, entry.state])).toEqual([[kept, "fixing_ci"]])
    expect(await store.remove(listed)).toMatchObject({ url: kept })
  })
})

test("a CLI login is imported over plain http when that was chosen", async () => {
  const w = await world()
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => (new URL(request.url).pathname === "/api/v4/user" ? Response.json({ username: "nora" }) : new Response("{}", { status: 404 })) })
  servers.push(server)
  const host = `127.0.0.1:${server.port}`
  const accounts = accountStoreSingleton()
  const found = accounts.importable
  accounts.importable = async () => "cli-token"
  try {
    expect(await w.rpc("importAccount", { kind: "gitlab", host, http: true })).toMatchObject({ login: "nora" })
    expect(accounts.list().find((account) => account.host === host)).toMatchObject({ login: "nora", http: true })
    expect(TheBoard.methods.importAccount.input.properties).toHaveProperty("http")
  } finally {
    accounts.importable = found
  }
}, 30_000)
