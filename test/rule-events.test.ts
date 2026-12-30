import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AccountStore } from "../src/forge/accounts.ts"
import { ruleSource } from "../src/forge/events.ts"
import type { Kind } from "../src/forge/http.ts"
import { git, repository } from "./repository.ts"

const SINCE = Date.parse("2026-12-01T00:00:00Z")

/** A rule source for a repository on `host`, with a fetch that records what was asked. `answer` gets "METHOD url"; nothing means 404. */
async function source(kind: Kind, host: string, answer: (request: string, body: any) => unknown) {
  const seen: string[] = []
  const fetcher = (async (input: string | URL, init: RequestInit = {}) => {
    const request = `${init.method ?? "GET"} ${input}`
    seen.push(request)
    const made = answer(request, init.body ? JSON.parse(String(init.body)) : undefined)
    if (made instanceof Response) return made
    return made === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(made))
  }) as typeof fetch
  const accounts = new AccountStore({ file: join(mkdtempSync(join(tmpdir(), "board-rule-accounts-")), "accounts.json"), env: {}, cli: false })
  accounts.add({ kind, host, login: "bot", token: "t" })
  const directory = repository()
  git(directory, "remote", "add", "origin", `https://${host}/me/app.git`)
  return { seen, source: await ruleSource({ accounts, projectID: "p", fetch: fetcher }, directory) }
}

const forbidden = () => new Response(JSON.stringify({ message: "Forbidden" }), { status: 403 })

describe("GitHub", () => {
  const issue = (number: number, more: object = {}) => ({ number, title: `T${number}`, body: null, html_url: `https://github.com/me/app/issues/${number}`, user: { login: "alma" }, author_association: "NONE", created_at: "2026-12-02T00:00:00Z", labels: [{ name: "bug" }], ...more })

  test("lists open issues without the pull requests among them", async () => {
    const { source: github, seen } = await source("github", "github.com", (request) => (request.includes("/issues?") ? [issue(2), issue(3, { pull_request: {} }), issue(4, { author_association: "OWNER" })] : undefined))
    expect(github.name).toBe("me/app on GitHub (github.com)")
    const found = await github.issues(SINCE, "bug")
    expect(found.map((item) => [item.number, item.owner, item.body, item.labels])).toEqual([[2, false, "", ["bug"]], [4, true, "", ["bug"]]])
    expect(seen[0]).toBe("GET https://api.github.com/repos/me/app/issues?state=open&sort=created&direction=desc&since=2026-12-01T00:00:00.000Z&labels=bug&per_page=50&page=1")
  })

  test("asks for the next page only while the issues are new enough", async () => {
    const full = Array.from({ length: 50 }, (_, index) => issue(index + 1))
    const many = await source("github", "github.com", () => full)
    await many.source.issues(SINCE)
    expect(many.seen).toHaveLength(2)
    const old = await source("github", "github.com", () => [...full.slice(1), issue(99, { created_at: "2026-11-01T00:00:00Z" })])
    await old.source.issues(SINCE)
    expect(old.seen).toHaveLength(1)
  })

  test("says who may write", async () => {
    const answers: Record<string, unknown> = { alma: { permission: "write" }, eve: { permission: "read" }, max: { permission: "admin" }, hid: forbidden() }
    const { source: github, seen } = await source("github", "github.com", (request) => answers[request.match(/collaborators\/([^/]+)\/permission/)?.[1] ?? ""])
    const by = (author: string, owner = false) => github.canWrite({ number: 1, title: "", body: "", url: "", author, owner, createdAt: 0, labels: [] })
    expect(await Promise.all([by("alma"), by("eve"), by("max"), by("gone"), by("boss", true)])).toEqual([true, false, true, false, true])
    expect(seen).toHaveLength(4)
    await expect(by("hid")).rejects.toThrow("needs write access")
  })

  test("reads the checks of the default branch or of one", async () => {
    const nodes = [
      { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE", completedAt: "2026-12-02T00:00:00Z" },
      { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
      { __typename: "StatusContext", context: "deploy", state: "ERROR", createdAt: "2026-12-03T00:00:00Z" },
    ]
    const asked: any[] = []
    const ref = (list: object[]) => ({ name: "main", target: { oid: "c1", messageHeadline: "Change", url: "https://github.com/me/app/commit/c1", statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes: list } } } })
    const { source: github } = await source("github", "github.com", (_, body) => {
      asked.push(body.variables)
      return { data: { repository: body.variables.ref ? { ref: body.variables.ref === "refs/heads/dev" ? ref([{ __typename: "CheckRun", name: "test", status: "IN_PROGRESS" }]) : null } : { defaultBranchRef: ref(nodes) } } }
    })
    expect(await github.head()).toEqual({ branch: "main", commit: "c1", title: "Change", url: "https://github.com/me/app/commit/c1", unsettled: false, failing: [{ name: "test", at: Date.parse("2026-12-02T00:00:00Z") }, { name: "deploy", at: Date.parse("2026-12-03T00:00:00Z") }] })
    expect(await github.head("dev")).toMatchObject({ failing: [], unsettled: true })
    await expect(github.head("nope")).rejects.toThrow('There is no branch "nope"')
    expect(asked[0]).toEqual({ owner: "me", name: "app", after: null })
  })
})

describe("GitLab", () => {
  test("lists open issues and takes members from Developer up as writers", async () => {
    const { source: gitlab, seen } = await source("gitlab", "gitlab.com", (request) => {
      if (request.includes("/issues?")) return [{ iid: 3, title: "T", description: "D", web_url: "https://gitlab.com/me/app/-/issues/3", author: { username: "alma", id: 7 }, created_at: "2026-12-02T00:00:00Z", labels: ["bug"] }]
      return request.endsWith("/members/all/7") ? { access_level: 30 } : request.endsWith("/members/all/8") ? { access_level: 20 } : undefined
    })
    const [found] = await gitlab.issues(SINCE)
    expect(found).toMatchObject({ number: 3, body: "D", author: "alma", authorID: 7, labels: ["bug"] })
    expect(seen[0]).toContain("/api/v4/projects/me%2Fapp/issues?state=opened&order_by=created_at&sort=desc&created_after=2026-12-01T00:00:00.000Z&per_page=50&page=1")
    expect(await Promise.all([7, 8, 9].map((authorID) => gitlab.canWrite({ ...found!, authorID })))).toEqual([true, false, false])
  })

  test("reads the jobs of a branch's newest commit, and leaves out the ones allowed to fail", async () => {
    const { source: gitlab } = await source("gitlab", "gitlab.com", (request) => {
      if (request.endsWith("/projects/me%2Fapp")) return { default_branch: "main" }
      if (request.includes("/repository/branches/main")) return { commit: { id: "c1", title: "Change", web_url: "https://gitlab.com/me/app/-/commit/c1" } }
      if (request.includes("/commits/c1/statuses"))
        return [
          { name: "test", status: "failed", allow_failure: false, finished_at: "2026-12-02T00:00:00Z" },
          { name: "extra", status: "failed", allow_failure: true },
          { name: "build", status: "success" },
        ]
      return undefined
    })
    expect(await gitlab.head()).toMatchObject({ branch: "main", commit: "c1", title: "Change", unsettled: false, failing: [{ name: "test" }] })
  })
})

describe.each([
  ["Gitea", "gitea" as const],
  ["Forgejo", "forgejo" as const],
])("%s", (name, kind) => {
  test("lists open issues, and says who may write as far as the account may ask", async () => {
    const { source: gitea, seen } = await source(kind, "git.lan", (request) => {
      if (request.includes("/issues?")) return [{ number: 5, title: "T", body: "D", html_url: "https://git.lan/me/app/issues/5", user: { login: "alma" }, created_at: "2026-12-02T08:00:00+08:00", labels: [] }]
      if (request.endsWith("/collaborators/alma/permission")) return { permission: "write" }
      if (request.endsWith("/collaborators/eve/permission")) return { permission: "read" }
      return forbidden()
    })
    expect(gitea.name).toBe(`me/app on ${name} (git.lan)`)
    const [found] = await gitea.issues(SINCE)
    expect(seen[0]).toContain("/api/v1/repos/me/app/issues?state=open&type=issues&since=2026-12-01T00:00:00.000Z&limit=50&page=1")
    expect(await Promise.all(["alma", "eve", "Me"].map((author) => gitea.canWrite({ ...found!, author })))).toEqual([true, false, true])
    await expect(gitea.canWrite({ ...found!, author: "max" })).rejects.toThrow("needs admin access")
  })

  test("reads the latest status of each check", async () => {
    const { source: gitea } = await source(kind, "git.lan", (request) => {
      if (request.endsWith("/repos/me/app")) return { default_branch: "main" }
      if (request.endsWith("/branches/release/1")) return { commit: { id: "c1", message: "Change\n\nMore", url: "https://git.lan/me/app/commit/c1" } }
      if (request.includes("/commits/c1/status"))
        return {
          statuses: [
            { id: 1, context: "test", status: "pending" },
            { id: 3, context: "test", status: "failure", updated_at: "2026-12-02T00:00:00Z" },
            { id: 2, context: "lint", status: "failure", description: "Has been cancelled" },
            { id: 4, context: "docs", status: "skipped" },
          ],
        }
      return undefined
    })
    expect(await gitea.head("release/1")).toMatchObject({ commit: "c1", title: "Change", unsettled: true, failing: [{ name: "test" }] })
  })
})
