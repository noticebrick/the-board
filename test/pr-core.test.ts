import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as forge from "../src/forge.ts"
import type { AccountStore } from "../src/forge/accounts.ts"
import { createForgeApi, NotSignedInError } from "../src/forge/http.ts"
import { locate } from "../src/forge/locate.ts"
import { readReview } from "../src/forge/review.ts"
import * as gitea from "../src/gitea.ts"
import * as github from "../src/github.ts"
import * as gitlab from "../src/gitlab.ts"
import { next, type Check, type Item, type Poll } from "../src/pr-watcher.ts"
import { PrWatchers, SnapshotStore, type WatcherDeps } from "../src/pr-watchers.ts"
import type { Entry } from "../src/store.ts"
import { registerPrTools } from "../src/tools/pr.ts"
import { createSyncPr } from "../src/tools/sync.ts"

const url = (n: number) => `https://github.com/o/r/pull/${n}`
const entry = (n: number, over: Partial<Entry> = {}): Entry => ({ url: url(n), pr: n, task: "t", title: "A PR", state: "waiting_review", note: "", sessionID: "ses_a", updatedAt: 0, ...over })
const poll = (over: Partial<Poll["snapshot"]> = {}, items: Item[] = [], checks: Check[] = [], title = "A PR"): Poll => ({
  snapshot: { state: "OPEN", draft: false, head: "aaaaaaaaaaaa", mergeable: "MERGEABLE", decision: "NONE", seen: items.map((i) => i.id), ...over },
  items,
  checks,
  pr: { number: 1, title, url: url(1), base: "main" },
})
const comment = (id: string, author = "claude"): Item => ({ id, kind: "comment", author, text: `text of ${id}` })
const memory = () => {
  const data = new Map<string, unknown>()
  return { get: async (key: string) => structuredClone(data.get(key)), set: async (key: string, value: unknown) => void data.set(key, structuredClone(value)) }
}
const gate = () => {
  let open!: () => void
  const wait = new Promise<void>((resolve) => (open = resolve))
  return { open, wait }
}

/** A board with its watcher, and a clock. `answer` is what the host says about a PR right now. */
function watched(entries: Entry[], over: Partial<WatcherDeps> = {}, storage = memory(), key = crypto.randomUUID()) {
  const delivered: string[] = []
  const synced: { url: string; opts: unknown }[] = []
  const answers = new Map<string, Poll>()
  const clock = { now: 0 }
  const watchers = new PrWatchers({
    forge: { accounts: {} as AccountStore, projectID: "p" },
    entries: async () => entries,
    snapshots: new SnapshotStore(storage, key),
    deliver: (item) => void delivered.push(item.text),
    sync: async (address: string, _session: string, opts?: unknown) => void synced.push({ url: address, opts }) as undefined,
    notify: () => {},
    poll: async (address) => answers.get(address)!,
    me: async () => "agent",
    now: () => clock.now,
    ...over,
  })
  const look = async () => ((clock.now += 600_000), await watchers.tick())
  return { watchers, delivered, synced, answers, clock, look }
}

describe("the watcher: told once", () => {
  test("two plugin instances of one project report a change once, and poll it once", async () => {
    const storage = memory()
    const key = crypto.randomUUID()
    let current = poll()
    let polls = 0
    const delivered: string[] = []
    const over: Partial<WatcherDeps> = { poll: async () => (polls++, current), deliver: (item) => void delivered.push(item.text) }
    const main = watched([entry(1)], over, storage, key)
    const worktree = watched([entry(1)], over, storage, key)
    main.watchers.start()
    worktree.watchers.start()
    try {
      await Promise.all([main.look(), worktree.look()])
      current = poll({}, [comment("c1")])
      polls = 0
      await Promise.all([main.look(), worktree.look()])
      expect(delivered).toHaveLength(1)
      expect(polls).toBe(1)
      // The one that stays takes over.
      worktree.watchers.stop()
      current = poll({}, [comment("c1"), comment("c2")])
      main.clock.now += 600_000
      await main.look()
      expect(delivered).toHaveLength(2)
    } finally {
      main.watchers.stop()
      worktree.watchers.stop()
    }
  })

  test("what another server stored while this one was busy is not reported again", async () => {
    const storage = memory()
    const key = crypto.randomUUID()
    const entries = [entry(1), entry(2)]
    const slow = gate()
    let hold = false
    const here = watched(entries, { poll: async (address) => (address === url(1) && hold && (await slow.wait), here.answers.get(address)!) }, storage, key)
    const there = watched([entry(2), entry(1)], {}, storage, key)
    for (const side of [here, there]) for (const n of [1, 2]) side.answers.set(url(n), poll())
    await here.look()
    hold = true
    const running = here.look()
    here.answers.set(url(2), poll({}, [comment("c1")]))
    there.answers.set(url(2), poll({}, [comment("c1")]))
    await there.look()
    slow.open()
    await running
    expect([...there.delivered, ...here.delivered]).toHaveLength(1)
  })

  test("a restart in the middle of a round does not repeat what was already sent", async () => {
    const storage = memory()
    const key = crypto.randomUUID()
    let stuck = false
    const before = watched([entry(1), entry(2)], { poll: async (address) => (address === url(2) && stuck && (await new Promise(() => {})), before.answers.get(address)!) }, storage, key)
    before.answers.set(url(1), poll())
    before.answers.set(url(2), poll())
    await before.look()
    stuck = true
    before.answers.set(url(1), poll({}, [comment("c1")]))
    void before.look()
    await Bun.sleep(20)
    expect(before.delivered).toHaveLength(1)
    const after = watched([entry(1), entry(2)], {}, storage, key)
    after.answers.set(url(1), poll({}, [comment("c1")]))
    after.answers.set(url(2), poll())
    await after.look()
    expect(after.delivered).toEqual([])
  })

  test("a failed login is not remembered, so the agent's own comments stay out", async () => {
    let online = false
    const t = watched([entry(1)], { me: async () => (online ? "agent" : Promise.reject(new Error("502"))) })
    t.answers.set(url(1), poll())
    await t.look()
    online = true
    t.answers.set(url(1), poll({}, [comment("mine", "agent")]))
    await t.look()
    expect(t.delivered).toEqual([])
  })

  test("after the project switches account, the new account's comments are its own", async () => {
    let account = "old-bot"
    const t = watched([entry(1)], { me: async () => account })
    t.answers.set(url(1), poll())
    await t.look()
    account = "new-bot"
    t.answers.set(url(1), poll({}, [comment("mine", "new-bot")]))
    await t.look()
    expect(t.delivered).toEqual([])
  })

  test("a merge is told once while the board cannot be updated, and the update is tried until it works", async () => {
    const entries = [entry(1)]
    let down = true
    let tries = 0
    const t = watched(entries, {
      sync: async () => {
        tries++
        if (down) throw new Error("502")
        entries.length = 0
        return { auto: "The board marked task completed." }
      },
    })
    t.answers.set(url(1), poll({ state: "MERGED" }))
    await t.look()
    await t.look()
    expect(t.delivered).toHaveLength(1)
    down = false
    await t.look()
    await t.look()
    expect(tries).toBe(3)
    expect(t.delivered).toHaveLength(2)
    expect(t.delivered[1]).toBe("The board marked task completed.")
  })

  test("a refused or missing account is told to the session once, not silently retried", async () => {
    let signedIn = false
    const t = watched([entry(1), entry(2)], {
      poll: async () => {
        if (signedIn) return poll()
        throw new NotSignedInError("GitHub (github.com) refused the token (401). Add an account.", "github.com", true)
      },
    })
    await t.look()
    await t.look()
    expect(t.delivered).toHaveLength(1)
    expect(t.delivered[0]).toContain("refused the token")
    signedIn = true
    await t.look()
    signedIn = false
    await t.look()
    expect(t.delivered).toHaveLength(2)
  })
})

describe("the watcher: the board row follows the host", () => {
  const pass: Check[] = [{ name: "build", state: "pass" }]
  const pending: Check[] = [{ name: "build", state: "pending" }]

  test("CI that starts without any news moves the row", async () => {
    const t = watched([entry(1, { state: "ready_to_merge" })])
    t.answers.set(url(1), poll())
    await t.look()
    t.answers.set(url(1), poll({}, [], pending))
    await t.look()
    expect(t.synced).toHaveLength(1)
    expect(t.delivered).toEqual([])
  })

  test("a PR without CI leaves waiting_ci once the host has nothing pending", async () => {
    const t = watched([entry(1, { state: "waiting_ci" })])
    t.answers.set(url(1), poll())
    await t.look()
    await t.look()
    expect(t.synced.length).toBeGreaterThan(0)
  })

  test("a new title reaches the board", async () => {
    const t = watched([entry(1)])
    t.answers.set(url(1), poll())
    await t.look()
    t.answers.set(url(1), poll({}, [], [], "A better title"))
    await t.look()
    expect(t.synced).toHaveLength(1)
  })

  test("an update of the row that failed is tried again", async () => {
    let tries = 0
    const t = watched([entry(1)], {
      sync: async () => {
        if (++tries === 1) throw new Error("502")
        return undefined
      },
    })
    t.answers.set(url(1), poll())
    await t.look()
    t.answers.set(url(1), poll({ decision: "APPROVED" }))
    await t.look()
    await t.look()
    await t.look()
    expect(tries).toBe(2)
  })

  test("a run that no longer waits for approval releases the row from waiting_human", async () => {
    const t = watched([entry(1, { state: "waiting_human" })])
    t.answers.set(url(1), poll({}, [], pending))
    await t.look()
    t.answers.set(url(1), poll({}, [], [{ name: "build", state: "approval" }]))
    await t.look()
    t.answers.set(url(1), poll({}, [], pending))
    await t.look()
    expect(t.synced.at(-1)?.opts).toEqual({ release: true })
  })

  test("a release that could not be written is tried again", async () => {
    const tried: unknown[] = []
    const t = watched([entry(1, { state: "waiting_human" })], {
      sync: async (_url, _session, opts) => {
        tried.push(opts)
        if (tried.length === 2) throw new Error("502")
        return undefined
      },
    })
    t.answers.set(url(1), poll({}, [], pending))
    await t.look()
    t.answers.set(url(1), poll({}, [], [{ name: "build", state: "approval" }]))
    await t.look()
    t.answers.set(url(1), poll({}, [], pending))
    await t.look()
    await t.look()
    expect(tried).toEqual([undefined, { release: true }, { release: true }])
  })

  test("a conflict stands while the host is still computing", () => {
    const conflicted = next(undefined, poll({ mergeable: "CONFLICTING" }), "agent").snapshot
    const computing = next(conflicted, poll({ mergeable: "UNKNOWN" }), "agent")
    expect(computing.events).toEqual([])
    expect(next(computing.snapshot, poll({ mergeable: "CONFLICTING" }), "agent").events).toEqual([])
    expect(next(computing.snapshot, poll({ mergeable: "MERGEABLE" }), "agent").events).toEqual([{ type: "conflict", conflicting: false }])
  })
})

const pull = (over: object = {}) => ({
  number: 1, title: "A PR", url: url(1), state: "OPEN", isDraft: false, mergeable: "MERGEABLE", reviewDecision: null, headRefName: "f", headRefOid: "abc", baseRefName: "main",
  createdAt: "2026-12-20T10:00:00Z", reviews: { nodes: [] }, comments: { nodes: [] }, reviewThreads: { nodes: [] }, commits: { nodes: [] }, ...over,
})

/** A fetch that answers from `answer` and remembers what was sent. */
function host(answer: (request: { method: string; url: string; body?: any }) => unknown, account: object = {}) {
  const sent: { method: string; url: string; body?: any }[] = []
  const fetcher = (async (address: string, init: RequestInit) => {
    const request = { method: init.method!, url: String(address), body: init.body ? JSON.parse(String(init.body)) : undefined }
    sent.push(request)
    const out = answer(request)
    return out instanceof Response ? out : Response.json(out as object)
  }) as unknown as typeof fetch
  const accounts = { resolve: () => ({ id: "a", token: "secret", login: "agent", ...account }), reject: () => {}, instances: () => [], redact: <T>(value: T) => value } as unknown as AccountStore
  return { sent, fetcher, context: { accounts, projectID: "p", fetch: fetcher } }
}
const api = (kind: "github" | "gitlab" | "gitea", fetcher: typeof fetch) => createForgeApi({ kind, host: `${kind}.test`, token: async () => "secret", fetch: fetcher })

describe("sync", () => {
  const sync = (info: object, existing: Partial<Entry>) => {
    const written: string[] = []
    const run = createSyncPr({
      store: { list: async () => [entry(1, existing)], update: async (input: { state: string }) => (written.push(input.state), { created: false }) } as never,
      tasks: { get: async () => ({ id: "t" }) } as never,
      notify: () => {},
      forge: host(() => ({ data: { repository: { pullRequest: pull(info) } } })).context,
    })
    return { run, written }
  }

  test("a conflict is not dropped from the board while the host is still computing", async () => {
    const t = sync({ mergeable: "UNKNOWN" }, { state: "resolving_conflicts" })
    await t.run(url(1), "ses_a")
    expect(t.written).toEqual(["resolving_conflicts"])
  })

  test("waiting_human stays, unless the board's own reason for it has passed", async () => {
    const t = sync({}, { state: "waiting_human" })
    await t.run(url(1), "ses_a")
    await t.run(url(1), "ses_a", { release: true } as never)
    expect(t.written).toEqual(["waiting_human", "waiting_review"])
  })
})

describe("GitHub", () => {
  const read = async (over: object) => {
    const net = host(() => ({ data: { repository: { pullRequest: pull(over) } } }))
    return github.prInfo(github.parsePr(url(1)), api("github", net.fetcher))
  }
  const approved = { reviews: { nodes: [{ author: { login: "claude" }, state: "APPROVED" }] } }

  test("an approval counts in a repository that requires no review", async () => {
    const info = await read({ ...approved })
    expect(info.review).toBe("APPROVED")
    expect(github.boardState(info)).toBe("ready_to_merge")
  })

  test("an approved draft is not waiting to be merged", async () => {
    expect(github.boardState(await read({ ...approved, isDraft: true }))).not.toBe("ready_to_merge")
  })

  // 150 review threads and 150 checks, handed out 100 at a time as GitHub does.
  const big = () => {
    const threads = Array.from({ length: 150 }, (_, i) => ({ id: `T${i}`, isResolved: false, isOutdated: false, path: "a.ts", line: 1, comments: { nodes: [{ id: `C${i}`, author: { login: "claude" }, body: `thread ${i}`, createdAt: "x" }] } }))
    const checks = Array.from({ length: 150 }, (_, i) => ({ name: `job${i}`, status: "COMPLETED", conclusion: i === 140 ? "FAILURE" : "SUCCESS" }))
    const many = Array.from({ length: 150 }, (_, i) => ({ id: `n${i}`, author: { login: "claude" }, body: `note ${i}`, state: "COMMENTED", createdAt: "x" }))
    return host((request) => {
      const { query, variables } = request.body
      const from = variables.after ? Number(variables.after) : 0
      const page = (all: unknown[]) => ({ nodes: all.slice(from, from + 100), pageInfo: { hasNextPage: all.length > from + 100, endCursor: String(from + 100) } })
      const side = (name: string) => (new RegExp(`${name}\\(last:`).test(query) ? { nodes: many.slice(-100) } : { nodes: many.slice(0, 100) })
      return {
        data: {
          repository: {
            pullRequest: pull({ reviewThreads: page(threads), comments: side("comments"), reviews: side("reviews"), commits: { nodes: [{ commit: { statusCheckRollup: { contexts: page(checks) } } }] } }),
          },
        },
      }
    })
  }

  test("the watcher and board_pr_status see every review thread and check", async () => {
    const net = big()
    const seen = await forge.pollPr(net.context, forge.parsePr(url(1)))
    expect(seen.items.some((i) => i.id === "C149")).toBe(true)
    expect(seen.checks).toHaveLength(150)
    const info = await forge.prInfo(net.context, url(1))
    expect(info.checks).toMatchObject({ total: 150, fail: 1 })
  })

  test("board_pr_conversations has the newest comments and every thread", async () => {
    const text = await forge.conversations(big().context, url(1), false)
    expect(text).toContain("thread 149")
    expect(text).toContain("note 149")
  })

  test("a reply that was posted is reported when resolving the thread fails", async () => {
    const net = host((request) =>
      request.body.query.includes("resolveReviewThread") ? { errors: [{ message: "Resource not accessible" }] } : { data: { addPullRequestReviewThreadReply: { comment: { url: "link" } } } },
    )
    const out = await forge.replyToThread(net.context, url(1), "PRRT_1", "done", true)
    expect(out).toMatchObject({ link: "link", resolved: false })
    expect(out.note).toContain("Resource not accessible")
  })
})

describe("GitLab", () => {
  const MR = "https://gitlab.com/group/app/-/merge_requests/7"
  const mr = (over: object = {}) => ({
    iid: "7", title: "Fix it", webUrl: MR, state: "opened", draft: false, createdAt: "2026-12-20T10:00:00Z", sourceBranch: "fix", targetBranch: "main", diffHeadSha: "def", conflicts: false,
    detailedMergeStatus: "MERGEABLE", approved: false, approvedBy: { nodes: [] }, reviewers: { nodes: [] }, headPipeline: null, discussions: { nodes: [] }, ...over,
  })
  const answer = (merge: object) => ({ data: { project: { mergeRequest: merge } } })

  test("a job that failed and passed on retry is not failing", async () => {
    const jobs = [{ name: "test", status: "SUCCESS" }, { name: "test", status: "FAILED", retried: true }]
    // GitLab lists retried runs unless the query says `retried: false`.
    const net = host((request) => answer(mr({ headPipeline: { status: "SUCCESS", jobs: { nodes: /jobs\([^)]*retried:\s*false/.test(request.body.query) ? jobs.slice(0, 1) : jobs } } })))
    const info = await forge.prInfo(net.context, MR)
    expect(info.checks).toMatchObject({ total: 1, fail: 0, pass: 1 })
  })

  test("discussions and jobs beyond the first hundred are read", async () => {
    const all = Array.from({ length: 150 }, (_, i) => ({ id: `gid://gitlab/Discussion/${i}`, resolvable: false, resolved: false, notes: { nodes: [{ id: `n${i}`, body: `note ${i}`, system: false, author: { username: "claude" }, position: null }] } }))
    const jobs = Array.from({ length: 150 }, (_, i) => ({ name: `job${i}`, status: i === 140 ? "FAILED" : "SUCCESS" }))
    const net = host((request) => {
      const from = Number(request.body.variables.after ?? 0)
      const page = (rows: unknown[]) => ({ nodes: rows.slice(from, from + 100), pageInfo: { hasNextPage: rows.length > from + 100, endCursor: String(from + 100) } })
      return answer(mr({ discussions: page(all), headPipeline: { status: "FAILED", jobs: page(jobs) } }))
    })
    const seen = await forge.pollPr(net.context, forge.parsePr(MR))
    expect(seen.items.some((i) => i.id === "n149")).toBe(true)
    expect(seen.checks.filter((c) => c.state === "fail")).toHaveLength(1)
    expect(await forge.conversations(net.context, MR, false)).toContain("note 149")
  })

  test("the review window does not count retried jobs either", async () => {
    const net = host((request) => {
      if (request.url.endsWith("/graphql")) {
        const fresh = /jobs\([^)]*retried:\s*false/.test(request.body.query)
        return answer(mr({ diffStats: [], headPipeline: { status: "SUCCESS", jobs: { nodes: fresh ? [{ name: "test", status: "SUCCESS" }] : [{ name: "test", status: "SUCCESS" }, { name: "test", status: "FAILED" }] } } }))
      }
      return request.url.includes("/diffs?") ? [] : { merge_method: "merge" }
    })
    expect((await readReview(net.context, MR)).checks).toEqual([{ name: "test", state: "pass" }])
  })

  test("a new title leaves a draft a draft", async () => {
    const net = host((request) => (request.method === "GET" ? { title: "Draft: old name", draft: true } : {}))
    await gitlab.editMr(gitlab.parseMr(MR), { title: "New name" }, api("gitlab", net.fetcher))
    expect(net.sent.at(-1)).toMatchObject({ method: "PUT", body: { title: "Draft: New name" } })
  })

  test("a reply that was posted is reported when resolving the discussion fails", async () => {
    const net = host((request) => (request.method === "PUT" ? new Response('{"message":"403 Forbidden"}', { status: 403 }) : { id: 5 }))
    const out = await gitlab.replyToDiscussion(gitlab.parseMr(MR), "0123456789abcdef", "done", true, api("gitlab", net.fetcher))
    expect(out.resolved).toBe(false)
    expect(out.note).toContain("403")
  })

  const repo = () => {
    const directory = mkdtempSync(join(tmpdir(), "board-fork-"))
    const git = (...args: string[]) => execFileSync("git", args, { cwd: directory })
    git("init", "-q", "-b", "feature")
    git("remote", "add", "upstream", "https://gitlab.com/group/app.git")
    git("remote", "add", "origin", "https://gitlab.com/me/app.git")
    git("config", "branch.feature.remote", "origin")
    return directory
  }
  for (const head of [undefined, "me:feature"]) {
    test(`a merge request from a fork (${head ?? "tracked branch"}) is made on the fork, into the upstream project`, async () => {
      const directory = repo()
      const net = host((request) => (request.method === "GET" ? { id: 42, default_branch: "main" } : { web_url: MR }))
      try {
        await forge.createPr(net.context, { title: "T", body: "B", head }, directory)
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
      const made = net.sent.find((r) => r.method === "POST")!
      expect(made.url).toBe("https://gitlab.com/api/v4/projects/me%2Fapp/merge_requests")
      expect(made.body).toMatchObject({ source_branch: "feature", target_branch: "main", target_project_id: 42 })
    })
  }
})

describe("Gitea", () => {
  test("a reply that was posted is reported when resolving the thread fails", async () => {
    const net = host((request) => {
      if (request.url.includes("/resolve")) return new Response('{"message":"no permission"}', { status: 403 })
      if (request.method === "POST") return { id: 9 }
      return request.url.includes("/comments") ? [{ id: 3, path: "a.ts", position: 1 }] : [{ id: 2, state: "COMMENT" }]
    })
    const ref = gitea.parsePr("https://gitea.test/o/r/pulls/1")
    const out = await gitea.replyToThread(ref, "3", "done", true, api("gitea", net.fetcher), "Gitea")
    expect(out.resolved).toBe(false)
    expect(out.note).toContain("no permission")
  })
})

describe("remotes", () => {
  test("the SSH-over-443 names of GitHub and GitLab are those hosts", () => {
    expect(locate("ssh://git@ssh.github.com:443/o/r.git")).toEqual({ host: "github.com", path: "o/r" })
    expect(locate("ssh://git@altssh.gitlab.com:443/g/p.git")).toEqual({ host: "gitlab.com", path: "g/p" })
  })
})

describe("PR tools: what reached the host is not reported as failed", () => {
  const tools = (context: forge.Context) => {
    const found = new Map<string, (input: unknown, context: unknown) => Promise<{ content: string }>>()
    registerPrTools(
      { add: (tool: { name: string; execute: never }) => void found.set(tool.name, tool.execute) } as never,
      { ctx: { location: { directory: tmpdir() } }, tasks: { get: async () => ({ id: "t" }) }, sessionInfo: async () => undefined, owner: async (sessionID: string) => ({ sessionID }), options: {}, reviewRequest: () => "", forge: context } as never,
      async () => {
        throw new Error("GitHub (github.com) answered 502")
      },
      { hurry: () => {} } as never,
    )
    return (name: string, input: object) => found.get(name)!(input, { sessionID: "ses_a" })
  }

  test("board_pr_comment and board_pr_close", async () => {
    const net = host(() => ({ html_url: "the-comment" }))
    const run = tools(net.context)
    const said = (await run("board_pr_comment", { url: url(1), body: "hello" })).content
    expect(said).toContain("Commented: the-comment")
    expect(said).toContain("502")
    expect((await run("board_pr_close", { url: url(1) })).content).toContain("Closed")
  })

  test("board_pr_reply", async () => {
    const net = host(() => ({ data: { addPullRequestReviewThreadReply: { comment: { url: "the-reply" } } } }))
    expect((await tools(net.context)("board_pr_reply", { url: url(1), thread: "PRRT_1", body: "done" })).content).toContain("Replied: the-reply")
  })

  test("board_pr_reply answers several threads in one call, and names the one that failed", async () => {
    let asked = 0
    const net = host(() => (++asked === 2 ? { errors: [{ message: "gone" }] } : { data: { addPullRequestReviewThreadReply: { comment: { url: `reply-${asked}` } } } }))
    const run = tools(net.context)
    const replies = ["A", "B", "C"].map((thread) => ({ thread, body: "done" }))
    const said = (await run("board_pr_reply", { url: url(1), replies })).content
    expect(said).toContain("Replied: reply-1")
    expect(said).toContain("FAILED, thread B: ")
    expect(said).toContain("Replied: reply-3")
    expect(said).toContain("1 of 3 failed: repeat only those.")
    const before = asked
    await expect(run("board_pr_reply", { url: url(1), replies: [replies[0], { thread: "B", body: "@claude review" }] })).rejects.toThrow("Do not ask Claude")
    await expect(run("board_pr_reply", { url: url(1), replies: [replies[0], { thread: "B", body: " " }] })).rejects.toThrow("needs `thread` and `body`")
    await expect(run("board_pr_reply", { url: url(1), thread: "A", body: "done", replies })).rejects.toThrow("not both")
    expect(asked).toBe(before)
  })

  test("board_pr_create names the PR it opened", async () => {
    const directory = mkdtempSync(join(tmpdir(), "board-open-"))
    execFileSync("git", ["init", "-q", "-b", "feature"], { cwd: directory })
    execFileSync("git", ["remote", "add", "origin", "https://github.com/o/r.git"], { cwd: directory })
    const net = host((request) => (request.method === "GET" ? { default_branch: "main" } : { html_url: url(1) }))
    try {
      const out = (await tools(net.context)("board_pr_create", { title: "T", body: "B", task: "t", note: "", directory })).content
      expect(out).toContain(url(1))
      expect(out).toContain("board_pr_status")
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
