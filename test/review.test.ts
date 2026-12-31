import { describe, expect, test } from "bun:test"
import { AccountStore } from "../src/forge/accounts.ts"
import { CHANGED, cutPatch, gitlabMethods, MAX_PATCH_BYTES, mergeRequest, readDiff, readReview } from "../src/forge/review.ts"
import { callsMerge } from "../src/guard.ts"
import { PrWatchers, SnapshotStore } from "../src/pr-watchers.ts"
import { reviewHandlers } from "../src/review-handlers.ts"
import { TheBoard } from "../src/rpc.ts"
import type { Entry } from "../src/store.ts"
import { unpassed } from "../src/view/checks.ts"
import { diffRuns, printable } from "../src/view/diff.ts"

const GH = "https://github.com/acme/app/pull/12"
const GL = "https://gitlab.com/acme/app/-/merge_requests/7"

type Sent = { method: string; url: string; body?: any }

/** The host behind a mocked fetch: `answer` says what each request gets, and everything sent is remembered. */
function host(answer: (sent: Sent) => unknown) {
  const sent: Sent[] = []
  const fetcher = (async (url: string, init: RequestInit) => {
    const call = { method: init.method!, url, body: init.body ? JSON.parse(String(init.body)) : undefined }
    sent.push(call)
    const out = answer(call)
    return out instanceof Response ? out : Response.json(out as object)
  }) as unknown as typeof fetch
  const accounts = { resolve: () => ({ id: "a", token: "secret-token", login: "me" }), reject: () => {}, redact: <T>(value: T) => value } as unknown as AccountStore
  return { sent, forge: { accounts, projectID: crypto.randomUUID(), fetch: fetcher } }
}

const pull = (over: object = {}) => ({
  number: 12, title: "feat: parser", state: "OPEN", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED",
  headRefOid: "abc123", headRefName: "parser", baseRefName: "main", createdAt: "2026-12-20T10:00:00Z", additions: 3, deletions: 1, changedFiles: 2,
  reviews: { nodes: [] },
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ name: "build", status: "COMPLETED", conclusion: "SUCCESS" }, { context: "lint", state: "FAILURE" }] } } } }] },
  ...over,
})
const github = (over: object = {}, repo: object = {}, extra: (sent: Sent) => unknown = () => ({ merged: true })) =>
  host((call) => {
    if (call.url.endsWith("/graphql")) return { data: { repository: { mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false, ...repo, pullRequest: pull(over) } } }
    if (call.url.includes("/files?")) return [
      { filename: "src/a.ts", status: "modified", additions: 3, deletions: 1, patch: "@@ -1 +1,3 @@\n-a\n+b\n+c\n+d" },
      { filename: "logo.png", status: "added", additions: 0, deletions: 0 },
    ]
    return extra(call)
  })

const mr = (over: object = {}) => ({
  iid: "7", title: "Fix it", state: "opened", draft: false, sourceBranch: "fix", targetBranch: "main", diffHeadSha: "def456", conflicts: false,
  detailedMergeStatus: "MERGEABLE", approved: false, approvedBy: { nodes: [] }, reviewers: { nodes: [] },
  headPipeline: { status: "SUCCESS", jobs: { nodes: [{ name: "test", status: "SUCCESS" }] } },
  diffStats: [{ path: "b.ts", additions: 1, deletions: 1 }],
  ...over,
})
const gitlab = (over: object = {}, project: object = { merge_method: "merge", squash_option: "default_off" }, extra: (sent: Sent) => unknown = () => ({})) =>
  host((call) => {
    if (call.url.endsWith("/graphql")) return { data: { project: { mergeRequest: mr(over) } } }
    if (call.url.includes("/diffs?")) return [{ old_path: "b.ts", new_path: "b.ts", diff: "@@ -1 +1 @@\n-x\n+y\n" }]
    if (call.url.endsWith("/projects/acme%2Fapp")) return project
    return extra(call)
  })

const writes = (sent: Sent[]) => sent.filter((s) => s.method === "PUT" || s.method === "DELETE" || (s.method === "POST" && !s.url.endsWith("/graphql")))

describe("reading a review", () => {
  test("GitHub: state, checks, decision, methods and files, without the patches", async () => {
    const { forge } = github()
    const review = await readReview(forge, GH)
    expect(review).toMatchObject({ number: 12, head: "abc123", review: "APPROVED", conflicts: "none", blocked: null, fileCount: 2, omitted: 0 })
    expect(review.checks).toEqual([{ name: "build", state: "pass" }, { name: "lint", state: "fail" }])
    expect(review.methods.map((m) => m.id)).toEqual(["merge", "squash"])
    expect(review.files[0]).toEqual({ path: "src/a.ts", status: "modified", additions: 3, deletions: 1 })
    const schema = TheBoard.methods.prReview.output as { properties: object }
    expect(Object.keys(review).sort()).toEqual(Object.keys(schema.properties).sort())
  })

  test("a file's diff comes from what was read with the review, and a file with none says why", async () => {
    const { forge, sent } = github()
    await readReview(forge, GH)
    const before = sent.length
    expect((await readDiff(forge, GH, "src/a.ts", "abc123")).patch).toContain("+b")
    expect(await readDiff(forge, GH, "logo.png", "abc123")).toMatchObject({ patch: "", note: "No text diff." })
    expect(sent.length).toBe(before)
    await expect(readDiff(forge, GH, "src/a.ts", "older")).rejects.toThrow(CHANGED)
    await expect(readDiff(forge, GH, "nope", "abc123")).rejects.toThrow(/not among/)
  })

  test("more than 300 files are cut and counted", async () => {
    const { forge, sent } = host((call) => {
      if (call.url.endsWith("/graphql")) return { data: { repository: { mergeCommitAllowed: true, pullRequest: pull({ changedFiles: 450 }) } } }
      return Array.from({ length: 100 }, (_, i) => ({ filename: `f${call.url.slice(-1)}-${i}`, status: "added", additions: 1, deletions: 0, patch: "+x" }))
    })
    const review = await readReview(forge, GH)
    expect(review.files.length).toBe(300)
    expect(review.omitted).toBe(150)
    expect(sent.filter((s) => s.url.includes("/files?")).length).toBe(3)
  })

  test("a diff over 200 KB is cut at a line", () => {
    const out = cutPatch(`${"+line of text\n".repeat(30_000)}`)
    expect(out.cut).toBe(true)
    expect(Buffer.byteLength(out.patch)).toBeLessThanOrEqual(MAX_PATCH_BYTES)
    expect(out.patch.endsWith("text")).toBe(true)
    expect(cutPatch("+a")).toEqual({ patch: "+a", cut: false })
  })

  test("GitLab: the same, with the pipeline's jobs as checks", async () => {
    const { forge } = gitlab()
    const review = await readReview(forge, GL)
    expect(review).toMatchObject({ number: 7, head: "def456", review: "NONE", blocked: null, additions: 1, deletions: 1 })
    expect(review.checks).toEqual([{ name: "test", state: "pass" }])
    expect(review.files).toEqual([{ path: "b.ts", status: "modified", additions: 1, deletions: 1 }])
    expect((await readDiff(forge, GL, "b.ts", "def456")).patch).toContain("+y")
  })

  test("GitLab's merge method and squash option limit the choice", () => {
    const ids = (merge_method: string, squash_option: string) => gitlabMethods({ merge_method, squash_option }).map((m) => m.id)
    expect(ids("merge", "default_on")).toEqual(["merge", "squash"])
    expect(ids("rebase_merge", "never")).toEqual(["merge"])
    expect(ids("ff", "default_off")).toEqual(["rebase", "squash"])
    expect(ids("ff", "always")).toEqual(["squash"])
  })

  test("the reason a request cannot be merged", async () => {
    const reason = async (over: object, repo = {}) => (await readReview(github(over, repo).forge, GH)).blocked
    expect(await reason({ isDraft: true })).toBe("It is a draft.")
    expect(await reason({ mergeable: "CONFLICTING" })).toBe("It has conflicts with main.")
    expect(await reason({ mergeable: "UNKNOWN" })).toMatch(/still checking/)
    expect(await reason({ mergeStateStatus: "BLOCKED", reviewDecision: "REVIEW_REQUIRED" })).toBe("A review is required.")
    expect(await reason({ mergeStateStatus: "BEHIND" })).toBe("The branch is behind main.")
    expect(await reason({ mergeStateStatus: "UNSTABLE" })).toBeNull()
    expect(await reason({}, { mergeCommitAllowed: false, squashMergeAllowed: false })).toMatch(/no merge method/)
    expect((await readReview(gitlab({ detailedMergeStatus: "NOT_APPROVED" }).forge, GL)).blocked).toBe("An approval is required.")
    expect((await readReview(gitlab({ detailedMergeStatus: "SOMETHING_NEW" }).forge, GL)).blocked).toBe("GitLab does not allow the merge (something new).")
  })
})

describe("merging", () => {
  test("GitHub gets the head that was looked at and the method", async () => {
    const { forge, sent } = github()
    await mergeRequest(forge, GH, { sha: "abc123", method: "squash" })
    expect(writes(sent)).toEqual([{ method: "PUT", url: "https://api.github.com/repos/acme/app/pulls/12/merge", body: { sha: "abc123", merge_method: "squash" } }])
  })

  test("GitLab gets the sha and whether to squash", async () => {
    const { forge, sent } = gitlab()
    await mergeRequest(forge, GL, { sha: "def456", method: "squash" })
    expect(writes(sent)).toEqual([{ method: "PUT", url: "https://gitlab.com/api/v4/projects/acme%2Fapp/merge_requests/7/merge", body: { sha: "def456", squash: true } }])
  })

  test("a request that changed, is blocked or does not allow the method is not sent", async () => {
    for (const [mock, url, input, why] of [
      [github(), GH, { sha: "older", method: "merge" }, CHANGED],
      [github({ mergeStateStatus: "BLOCKED" }), GH, { sha: "abc123", method: "merge" }, "A required check has failed."],
      [github(), GH, { sha: "abc123", method: "rebase" }, "does not allow this merge method"],
      [github({ state: "MERGED" }), GH, { sha: "abc123", method: "merge" }, "already merged"],
      [gitlab(), GL, { sha: "older", method: "merge" }, CHANGED],
    ] as const) {
      await expect(mergeRequest(mock.forge, url, input)).rejects.toThrow(why)
      expect(writes(mock.sent)).toEqual([])
    }
  })

  test("a push between the look and the merge is refused by the host, in readable words", async () => {
    const conflict = () => Response.json({ message: "Head branch was modified" }, { status: 409 })
    await expect(mergeRequest(github({}, {}, conflict).forge, GH, { sha: "abc123", method: "merge" })).rejects.toThrow(CHANGED)
    await expect(mergeRequest(gitlab({}, undefined, conflict).forge, GL, { sha: "def456", method: "merge" })).rejects.toThrow(CHANGED)
  })

  test("another refusal keeps the host's reason and never the token", async () => {
    const refused = () => Response.json({ message: "Required status check is expected" }, { status: 405 })
    const error = await mergeRequest(github({}, {}, refused).forge, GH, { sha: "abc123", method: "merge" }).catch((e: Error) => e)
    expect((error as Error).message).toContain("Required status check is expected")
    expect((error as Error).message).not.toContain("secret-token")
  })
})

describe("the board's calls", () => {
  const entry = (url: string): Entry => ({ url, pr: 12, task: "t", title: "feat: parser", state: "ready_to_merge", note: "", sessionID: "s", updatedAt: 0 })

  test("only a PR on this project's board is merged, and only the repository's own are read besides", async () => {
    const { forge, sent } = github()
    const handlers = reviewHandlers({ forge, entries: async () => [], repository: async () => ({ host: "github.com", path: "someone/else" }), board: () => { throw new Error("not reached") }, notify: () => {} })
    for (const call of [handlers.prReview({ url: GH }), handlers.prDiff({ url: GH, path: "a", head: "abc123" }), handlers.mergePr({ url: GH, sha: "abc123", method: "merge" })])
      await expect(call).rejects.toThrow("not on this project's board")
    expect(sent).toEqual([])
  })

  test("after a merge the watcher reports it and the row leaves", async () => {
    let rows = [entry(GH)]
    let state = "OPEN"
    const delivered: string[] = []
    const synced: string[] = []
    const data = new Map<string, unknown>()
    const sync = async (url: string) => {
      synced.push(url)
      if (state === "MERGED") rows = []
      return {}
    }
    const watchers = new PrWatchers({
      forge: {} as never,
      entries: async () => rows,
      snapshots: new SnapshotStore({ get: async (key) => data.get(key), set: async (key, value) => void data.set(key, value) }, "s"),
      deliver: (item) => delivered.push(item.text),
      sync,
      notify: () => {},
      me: async () => "me",
      poll: async (url) => ({ snapshot: { state: state as "OPEN", draft: false, head: "abc123", mergeable: "MERGEABLE", decision: "APPROVED", seen: [] }, items: [], checks: [], pr: { number: 12, title: "feat: parser", url, base: "main" } }),
    })
    await watchers.tick()
    const { forge } = github({}, {}, () => ((state = "MERGED"), { merged: true }))
    const handlers = reviewHandlers({ forge, entries: async () => rows, board: () => ({ watchers, syncPr: sync as never }), notify: () => {} })
    await handlers.mergePr({ url: GH, sha: "abc123", method: "merge" })
    expect(rows).toEqual([])
    expect(synced).toEqual([GH])
    expect(delivered.join()).toMatch(/merged/i)
  })

  test("a row nobody watches is synced after the merge", async () => {
    let rows = [{ ...entry(GH), sessionID: null }]
    const { forge } = github()
    const handlers = reviewHandlers({
      forge,
      entries: async () => rows,
      board: () => ({ watchers: { refresh: async () => {} }, syncPr: (async () => void (rows = [])) as never }),
      notify: () => {},
    })
    await handlers.mergePr({ url: GH, sha: "abc123", method: "merge" })
    expect(rows).toEqual([])
  })
})

describe("an agent's commands", () => {
  test("a call of the merge method is refused", () => {
    for (const command of [
      `curl -u opencode:x -X POST http://127.0.0.1:4096/api/rpc/the-board/mergePr -d '{"input":{}}'`,
      `Invoke-RestMethod -Method Post "$base/api/rpc/the-board/mergePr"`,
      `M=mergePr; curl $BASE/api/rpc/the-board/$M`,
      `curl "$BASE/api/rpc%2Fthe-board%2FmergePr"`,
      `await fetch(base + "/api/rpc/the-board/mergePr", { method: "POST" })`,
      `bun -e "await client.rpc(TheBoard).mergePr({ url })"`,
    ])
      expect(callsMerge(command)).toBe(true)
  })
  test("the method and the address on different lines are refused, in either order", () => {
    for (const command of [
      `const m = "mergePr"\nawait fetch(base + "/api/rpc/the-board/" + m, { method: "POST" })`,
      `URL=$BASE/api/rpc/the-board\ncurl -X POST "$URL/$METHOD"\n# METHOD=mergePr`,
      `const board = client.rpc(TheBoard)\nawait board.mergePr({ url })`,
    ])
      expect(callsMerge(command)).toBe(true)
  })
  test("reading the code is not", () => {
    for (const command of [
      "git grep mergePr",
      "rg mergePr src/rpc.ts",
      "grep -rn mergePr src/",
      "rg mergePr C:/Users/me/the-board/src",
      "cat src/rpc.ts src/review-rpc.ts src/review-handlers.ts src/forge/review.ts",
      "Get-Content C:\\Users\\me\\the-board\\src\\rpc.ts | Select-String mergePr",
      "curl http://x/api/rpc/the-board/list",
      "git log --grep merge",
    ])
      expect(callsMerge(command)).toBe(false)
  })
})

test("the merge confirmation counts the checks that have not passed", () => {
  const checks = (...states: ("pass" | "fail" | "pending" | "approval")[]) => states.map((state, i) => ({ name: `c${i}`, state }))
  expect(unpassed(checks())).toBeUndefined()
  expect(unpassed(checks("pass", "pass"))).toBeUndefined()
  expect(unpassed(checks("fail", "pass"))).toBe("1 check failed")
  expect(unpassed(checks("fail", "fail"))).toBe("2 checks failed")
  expect(unpassed(checks("pending", "fail", "pass", "pending"))).toBe("1 check failed, 2 pending")
  expect(unpassed(checks("approval"))).toBe("1 check waiting for approval")
})

test("a diff is grouped by kind, without control characters", () => {
  expect(diffRuns("@@ -1 +1 @@\n a\n-b\n-c\n+d\x1b[31m\n\\ No newline\n")).toEqual([
    { kind: "hunk", text: "@@ -1 +1 @@" },
    { kind: "context", text: " a" },
    { kind: "removed", text: "-b\n-c" },
    { kind: "added", text: "+d[31m" },
    { kind: "context", text: "\\ No newline" },
  ])
  expect(printable("\tx\r\x07")).toBe("    x")
})
