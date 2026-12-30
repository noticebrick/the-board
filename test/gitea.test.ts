import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as forge from "../src/forge.ts"
import { AccountStore } from "../src/forge/accounts.ts"
import { createForgeApi, endpoints } from "../src/forge/http.ts"
import { normalizeInstance, normalizeSshHost } from "../src/forge/instance.ts"
import { locate, type Instance } from "../src/forge/locate.ts"
import { accountsForProjects } from "../src/forge/project-accounts.ts"
import { detect, mergeability, parsePr, replyToThread, splitDiff, threadsOf } from "../src/gitea.ts"
import { rawPrCommand, readsToken } from "../src/guard.ts"
import { hostOf, isPlainHttp, tokenHelp } from "../src/view/platforms.ts"

const newStore = (env: Record<string, string> = {}) => new AccountStore({ file: join(mkdtempSync(join(tmpdir(), "board-gitea-")), "accounts.json"), env, cli: false })

type Seen = { url: string; method: string; token: string | null; body: any }
/** A fetch that records what was sent where. `answer` gets "METHOD url"; nothing means 404. */
function host(answer: (request: string, seen: Seen) => unknown) {
  const seen: Seen[] = []
  const fetcher = (async (input: string | URL, init: RequestInit = {}) => {
    const call = { url: String(input), method: init.method ?? "GET", token: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(String(init.body)) : undefined }
    seen.push(call)
    const made = answer(`${call.method} ${call.url}`, call)
    if (made instanceof Response) return made
    return made === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(made))
  }) as typeof fetch
  return { seen, fetcher }
}

describe("instance names", () => {
  test("keep the port and, for Gitea and Forgejo, the sub-path", () => {
    expect(normalizeInstance("https://Git.Example.com/gitea/", "gitea")).toBe("git.example.com/gitea")
    expect(normalizeInstance("git.lan:3000", "forgejo")).toBe("git.lan:3000")
    expect(normalizeInstance("git.lan:443", "gitea")).toBe("git.lan")
    expect(normalizeInstance("http://git.lan:80", "gitea", true)).toBe("git.lan")
  })
  test("refuse plain http unless it was chosen, and anything that could point elsewhere", () => {
    expect(() => normalizeInstance("http://git.lan", "gitea")).toThrow(/plain http/)
    for (const bad of ["a@evil.com", "h/x?y", "h/../x", "h/a/./b", "ftp://h", "", "h b"]) expect(() => normalizeInstance(bad, "gitea")).toThrow(/not a host/)
    expect(() => normalizeInstance("github.corp.com/path", "github")).toThrow(/not a host/)
  })
  test("SSH hosts", () => {
    expect(normalizeSshHost("ssh://git@SSH.lan:2222")).toBe("ssh.lan:2222")
    expect(normalizeSshHost("git@ssh.lan:22")).toBe("ssh.lan")
    expect(normalizeSshHost("")).toBe("")
    expect(() => normalizeSshHost("a b")).toThrow()
  })
  test("what a person typed", () => {
    expect(hostOf("https://Git.lan:3000/Gitea/", "gitea")).toBe("git.lan:3000/Gitea")
    expect(hostOf("https://gitlab.lan/group", "gitlab")).toBe("gitlab.lan")
    expect(isPlainHttp(" http://git.lan")).toBe(true)
    expect(isPlainHttp("git.lan")).toBe(false)
    expect(tokenHelp("forgejo", "git.lan/f", true).url).toBe("http://git.lan/f/user/settings/applications")
  })
})

describe("pull request urls", () => {
  test("/pulls/N is Gitea or Forgejo, with the instance before owner and repo", () => {
    expect(parsePr("http://git.lan:3000/gitea/alma/app/pulls/4/files?x=1")).toEqual({ kind: "gitea", host: "git.lan:3000/gitea", owner: "alma", repo: "app", number: 4, url: "http://git.lan:3000/gitea/alma/app/pulls/4" })
    expect(forge.parsePr("https://codeberg.org/a/b/pulls/1").kind).toBe("gitea")
    expect(forge.parsePr("https://github.com/a/b/pull/1").kind).toBe("github")
  })
  test("dot segments are resolved before the instance is read", () => {
    expect(parsePr("https://h/gitea/../other/a/b/pulls/1").host).toBe("h/other")
  })
  test("GitHub's API address is not one", () => {
    expect(() => parsePr("https://api.github.com/repos/a/b/pulls/1")).toThrow()
  })
})

describe("remotes", () => {
  const instances: Instance[] = [
    { kind: "gitea", host: "example.com" },
    { kind: "forgejo", host: "example.com/forge" },
    { kind: "gitea", host: "git.lan:3000", sshHost: "ssh.lan:2222" },
  ]
  test("a web remote picks the longest instance", () => {
    expect(locate("https://example.com/forge/a/b.git", instances)).toMatchObject({ host: "example.com/forge", path: "a/b", kind: "forgejo" })
    expect(locate("https://example.com/a/b", instances)).toMatchObject({ host: "example.com", path: "a/b", kind: "gitea" })
  })
  test("an SSH remote goes by the account's SSH host", () => {
    expect(locate("ssh://git@ssh.lan:2222/a/b.git", instances)).toMatchObject({ host: "git.lan:3000", path: "a/b" })
    expect(locate("git@git.lan:a/b.git", instances)).toMatchObject({ host: "git.lan:3000" })
  })
  test("two instances on one name are not guessed between", () => {
    expect(locate("git@example.com:a/b.git", instances)?.ambiguous).toEqual(["example.com", "example.com/forge"])
  })
  test("an unknown host stays its own", () => {
    expect(locate("git@github.com:a/b.git", instances)).toEqual({ host: "github.com", path: "a/b" })
  })
})

describe("two instances, two accounts each", () => {
  const set = () => {
    const accounts = newStore()
    const add = (kind: "gitea" | "forgejo", instance: string, login: string, http = false) => accounts.add({ kind, host: instance, login, token: `t-${instance}-${login}`, http })
    add("gitea", "one.test/gitea", "alma")
    add("gitea", "one.test/gitea", "bo")
    const third = add("forgejo", "two.test:3000", "alma", true)
    const fourth = add("forgejo", "two.test:3000", "bo", true)
    return { accounts, third, fourth }
  }
  const pull = { number: 1, title: "T", state: "open", mergeable: true, head: { sha: "abc", ref: "f" }, base: { sha: "def", ref: "main" }, created_at: "2026-12-30T00:00:00Z" }
  const answers = (request: string) => (/pulls\/1$/.test(request) ? pull : /version$/.test(request) ? undefined : /status\?/.test(request) ? { statuses: [] } : /user$/.test(request) ? { login: "x" } : [])

  test("each request carries the token of its own instance and account, and no other", async () => {
    const { accounts, fourth } = set()
    accounts.pin("p2", fourth)
    const net = host(answers)
    for (const projectID of ["p1", "p2"]) {
      await forge.prInfo({ accounts, projectID, fetch: net.fetcher }, "https://one.test/gitea/a/b/pulls/1")
      await forge.prInfo({ accounts, projectID, fetch: net.fetcher }, "http://two.test:3000/a/b/pulls/1")
    }
    for (const call of net.seen) {
      if (call.url.startsWith("https://one.test/gitea/api/v1/")) expect(call.token).toBe("token t-one.test/gitea-alma")
      else {
        expect(call.url).toStartWith("http://two.test:3000/api/v1/")
        expect(["token t-two.test:3000-alma", "token t-two.test:3000-bo"]).toContain(call.token!)
      }
    }
    expect(net.seen.some((c) => c.token === "token t-two.test:3000-bo")).toBe(true)
  })

  test("a URL does not choose the scheme: the account does", async () => {
    const { accounts } = set()
    const net = host(answers)
    await forge.prInfo({ accounts, projectID: "p", fetch: net.fetcher }, "http://one.test/gitea/a/b/pulls/1")
    expect(net.seen.every((c) => c.url.startsWith("https://"))).toBe(true)
  })

  test("nothing is sent for a neighbour of an instance", async () => {
    const { accounts } = set()
    const net = host(answers)
    for (const url of ["https://one.test/a/b/pulls/1", "https://one.test/other/a/b/pulls/1", "https://two.test/a/b/pulls/1", "https://one.test.evil/gitea/a/b/pulls/1"])
      await expect(forge.prInfo({ accounts, projectID: "p", fetch: net.fetcher }, url)).rejects.toThrow(/Not signed in/)
    expect(net.seen).toEqual([])
  })

  test("a redirect out of the sub-path is not followed", async () => {
    const net = host((request) => (request.includes("/gitea/api") ? new Response("", { status: 302, headers: { location: "https://one.test/other/api/v1/user" } }) : {}))
    const api = createForgeApi({ kind: "gitea", host: "one.test/gitea", token: async () => "secret", fetch: net.fetcher })
    await expect(api.rest("GET", "user")).rejects.toThrow(/outside \/gitea/)
    expect(net.seen.length).toBe(1)
  })

  test("the roots", () => {
    expect(endpoints("forgejo", "two.test:3000", true).rest).toBe("http://two.test:3000/api/v1")
    expect(endpoints("gitlab", "lab.lan", true).rest).toBe("http://lab.lan/api/v4")
  })

  test("the project row names the account", async () => {
    const { accounts } = set()
    const rows = await accountsForProjects({ accounts, projects: [{ id: "p", directory: "/x" }], originOf: async () => "https://one.test/gitea/a/b.git" })
    expect(rows).toEqual([{ directory: "/x", host: "one.test/gitea", kind: "gitea", login: "alma", state: "account" }])
  })
})

describe("adding an account", () => {
  const forgejo = (request: string) => (request.endsWith("/version") ? { version: "17" } : request.endsWith("/api/v1/user") ? { login: "nora" } : undefined)

  test("detects the platform without the token, then verifies it", async () => {
    const accounts = newStore()
    const net = host(forgejo)
    await forge.addAccount(accounts, { kind: "gitea", host: "git.lan/f", token: "secret", sshHost: "ssh.lan" }, net.fetcher)
    expect(accounts.list()[0]).toMatchObject({ kind: "forgejo", host: "git.lan/f", login: "nora", sshHost: "ssh.lan" })
    expect(net.seen.filter((c) => c.url.endsWith("/version")).every((c) => c.token === null)).toBe(true)
  })

  test("sends nothing to a plain http host that was not agreed to", async () => {
    const net = host(forgejo)
    await expect(forge.addAccount(newStore(), { kind: "gitea", host: "http://git.lan", token: "secret" }, net.fetcher)).rejects.toThrow(/plain http/)
    expect(net.seen).toEqual([])
  })

  test("general variables are not read for Gitea or Forgejo", () => {
    const accounts = newStore({ GITEA_TOKEN: "a", FORGEJO_TOKEN: "b" })
    expect(accounts.resolve(undefined, "gitea.com", "gitea")).toBeUndefined()
    expect(accounts.list()).toEqual([])
  })

  test("the SSH host belongs to the instance", () => {
    const accounts = newStore()
    const a = accounts.add({ kind: "gitea", host: "h", login: "a", token: "1" })
    accounts.add({ kind: "gitea", host: "h", login: "b", token: "2" })
    accounts.setSshHost(a, "ssh.h:2222")
    expect(accounts.list().map((x) => x.sshHost)).toEqual(["ssh.h:2222", "ssh.h:2222"])
    accounts.setSshHost(a, "")
    expect(accounts.list().map((x) => x.sshHost)).toEqual([undefined, undefined])
  })

  test("detection tells the two apart, and says nothing for others", async () => {
    expect(await detect("h", false, host((r) => (r.includes("/api/v1/version") ? { version: "29" } : undefined)).fetcher)).toBe("gitea")
    expect(await detect("h", false, host(forgejo).fetcher)).toBe("forgejo")
    expect(await detect("h", false, host(() => undefined).fetcher)).toBeUndefined()
  })
})

describe("what the hosts answer", () => {
  const open = { state: "open", mergeable: false, changed_files: 1, merge_base: "a", base: { sha: "b" } }
  test("mergeability", () => {
    expect(mergeability({ ...open, mergeable_state: "dirty", draft: true })).toBe("CONFLICTING")
    expect(mergeability({ ...open, mergeable_state: "blocked", draft: true })).toBe("MERGEABLE")
    expect(mergeability(open)).toBe("CONFLICTING")
    expect(mergeability({ ...open, draft: true })).toBe("UNKNOWN")
    expect(mergeability({ ...open, merge_base: "b" })).toBe("UNKNOWN")
    expect(mergeability({ ...open, mergeable: true })).toBe("MERGEABLE")
  })
  test("a diff is split by file", () => {
    const diff = [
      "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+b",
      "diff --git a/old b/new\nsimilarity index 100%\nrename from old\nrename to new",
      'diff --git "a/\\344\\270\\255" "b/\\344\\270\\255"\n--- /dev/null\n+++ "b/\\344\\270\\255"\n@@ -0,0 +1 @@\n+x',
      "diff --git a/x y.bin b/x y.bin\nBinary files differ",
    ].join("\n") + "\n"
    const files = splitDiff(diff)
    expect([...files.keys()]).toEqual(["a.txt", "new", "\u4e2d", "x y.bin"])
    expect(files.get("a.txt")).toBe("@@ -1 +1 @@\n-a\n+b")
    expect(files.get("new")).toBe("")
  })
  test("comments on one line are one conversation", () => {
    const at = (id: number, path: string, position: number, original_position = 0) => ({ id, path, position, original_position })
    expect(threadsOf([at(3, "a", 5), at(1, "a", 5), at(2, "a", 0, 5)]).map((t) => t.map((c) => c.id))).toEqual([[1, 3], [2]])
  })
  test("without reply and resolve calls, the reply is a review comment and the thread stays open", async () => {
    const net = host((request) => {
      if (/reviews\?.*page=1$/.test(request)) return [{ id: 1, state: "COMMENT", comments_count: 1 }]
      if (/reviews\/1\/comments\?.*page=1$/.test(request)) return [{ id: 7, path: "a", position: 5, original_position: 0, body: "why" }]
      if (request.startsWith("GET")) return []
      if (request.endsWith("/pulls/1/reviews")) return { id: 2 }
      return undefined
    })
    const api = createForgeApi({ kind: "forgejo", host: "h", token: async () => "t", fetch: net.fetcher })
    const reply = await replyToThread(parsePr("https://h/a/b/pulls/1"), "7", "because", true, api, "Forgejo")
    expect(reply).toMatchObject({ resolved: false })
    expect(reply.note).toContain("no API for resolving")
    expect(net.seen.find((c) => c.method === "POST" && c.url.endsWith("/reviews"))!.body).toMatchObject({ event: "COMMENT", comments: [{ path: "a", new_position: 5, old_position: 0, body: "because" }] })
  })
})

describe("the guard", () => {
  test("raw tea, fj and API calls on pull requests", () => {
    for (const command of ["tea pr create", "tea pulls merge 3", "tea pr 3", "tea --repo a/b pr close 3", "tea comment 3 hi", "fj pr merge 3", "fj -H git.lan pr view 3", "tea api repos/a/b/pulls/3/merge -X POST"]) expect([command, rawPrCommand(command)]).toEqual([command, true])
    for (const command of ["tea pr list", "tea pr ls --state open", "tea pr checkout 3", "tea pr", "fj pr search", "tea repos list", "steam pr create"]) expect([command, rawPrCommand(command)]).toEqual([command, false])
  })
  test("reading a token", () => {
    for (const command of ["cat ~/.config/tea/config.yml", "tea login helper get", "cat ~/.local/share/forgejo-cli/keys.json"]) expect([command, readsToken(command)]).toEqual([command, true])
    expect(readsToken("tea logins list")).toBe(false)
  })
})
