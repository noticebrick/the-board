import { ForgeError, type ForgeApi, type Kind } from "./forge/http.js"
import type { Header, LoadedFile, MergeMethod } from "./forge/review.js"
import { renderConversations, renderView, resolveAfterReply, type NewPr, type PrInfo, type PrRef } from "./github.js"
import { clip, type Check, type CheckState, type Item, type Poll } from "./pr-watcher.js"
import { unmarked, type Mark } from "./trust.js"

/** Gitea and Forgejo. One REST API under `/api/v1`; where the two differ, the code asks and falls back. */

type Raw = Record<string, any>

export type Options = {
  /** How long to give the host to finish checking before an unmergeable request counts as conflicting. */
  settleMs?: number
}

/** `https://host[/sub/path]/owner/repo/pulls/12`. The instance is everything before owner/repo. */
export function parsePr(url: string): PrRef {
  const bad = () => new Error(`not a Gitea or Forgejo pull request url: ${url}`)
  let at: URL
  try {
    at = new URL(url.trim())
  } catch {
    throw bad()
  }
  if (!/^https?:$/.test(at.protocol) || at.username || at.password || at.host === "api.github.com") throw bad()
  const parts = at.pathname.split("/").filter(Boolean)
  const i = parts.findLastIndex((part, index) => part === "pulls" && /^\d+$/.test(parts[index + 1] ?? ""))
  if (i < 2) throw bad()
  const [owner, repo] = [parts[i - 2], parts[i - 1]]
  const host = [at.host, ...parts.slice(0, i - 2)].join("/")
  const number = Number(parts[i + 1])
  return { kind: "gitea", host, owner, repo, number, url: `${at.protocol}//${host}/${owner}/${repo}/pulls/${number}` }
}

const repoPath = (ref: PrRef) => `repos/${ref.owner}/${ref.repo}`
const prPath = (ref: PrRef) => `${repoPath(ref)}/pulls/${ref.number}`
const who = (user: Raw | null | undefined): string => user?.login ?? "unknown"

/**
 * Every row of a paged list. A server may give fewer rows than asked for, and some lists ignore `page`, so it reads until a page
 * brings nothing new.
 */
async function list(api: ForgeApi, path: string, max = 1000, rows: (body: any) => unknown = (body) => body): Promise<Raw[]> {
  const found = new Map<unknown, Raw>()
  for (let page = 1; found.size < max && page <= 50; page++) {
    const got = rows(await api.rest("GET", `${path}?limit=50&page=${page}`))
    if (!Array.isArray(got)) break
    const before = found.size
    for (const row of got) found.set(row.id ?? row.filename, row)
    // No server is set to give fewer than ten rows a page.
    if (found.size === before || got.length < 10) break
  }
  return [...found.values()].slice(0, max)
}

export function mergeability(pr: Raw): "MERGEABLE" | "CONFLICTING" | "UNKNOWN" {
  if (pr.merged || pr.state === "closed") return "UNKNOWN"
  // Gitea says why; Forgejo only says whether.
  const why = typeof pr.mergeable_state === "string" ? pr.mergeable_state : ""
  if (why === "dirty") return "CONFLICTING"
  if (pr.mergeable) return "MERGEABLE"
  if (why) return why === "unknown" || why === "checking" ? "UNKNOWN" : "MERGEABLE"
  // A draft is never "mergeable", and a base that has not moved cannot conflict.
  if (pr.draft || pr.changed_files === 0 || (pr.merge_base && pr.merge_base === pr.base?.sha)) return "UNKNOWN"
  return "CONFLICTING"
}

async function readPull(api: ForgeApi, ref: PrRef, options: Options = {}): Promise<Raw> {
  const pr = await api.rest("GET", prPath(ref))
  if (!pr?.number) throw new Error(`pull request not found, or no access to it: ${ref.url}`)
  if (pr.mergeable_state || mergeability(pr) !== "CONFLICTING") return pr
  // Right after a push the host is still checking, and says the same as for a conflict.
  await new Promise((resolve) => setTimeout(resolve, options.settleMs ?? 3000))
  return api.rest("GET", prPath(ref))
}

/** Real reviews: not drafts of one, and not the entries that only say someone was asked. */
const readReviews = async (api: ForgeApi, ref: PrRef) => (await list(api, `${prPath(ref)}/reviews`)).filter((r) => r.state !== "PENDING" && r.state !== "REQUEST_REVIEW")

const STATE: Record<string, string> = { APPROVED: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED", COMMENT: "COMMENTED" }
const reviewState = (review: Raw) => (review.dismissed ? "DISMISSED" : (STATE[review.state] ?? String(review.state)))

/** The newest verdict of each reviewer. */
export function verdicts(reviews: Raw[]): Map<string, Raw> {
  const latest = new Map<string, Raw>()
  for (const review of reviews.toSorted((a, b) => a.id - b.id)) {
    const state = reviewState(review)
    if (state === "APPROVED" || state === "CHANGES_REQUESTED") latest.set(who(review.user), review)
    else if (state === "DISMISSED") latest.delete(who(review.user))
  }
  return latest
}

export function decide(reviews: Raw[]) {
  const states = [...verdicts(reviews).values()].map(reviewState)
  return states.includes("CHANGES_REQUESTED") ? "CHANGES_REQUESTED" : states.includes("APPROVED") ? "APPROVED" : "NONE"
}

const CHECKS: Record<string, CheckState> = { success: "pass", warning: "pass", skipped: "pass", failure: "fail", error: "fail" }

async function statuses(api: ForgeApi, ref: PrRef, sha: string) {
  const rows = await list(api, `${repoPath(ref)}/commits/${sha}/status`, 500, (body) => body?.statuses ?? [])
  const latest = new Map<string, Raw>()
  for (const row of rows.toSorted((a, b) => a.id - b.id)) latest.set(String(row.context || "unnamed check"), row)
  return latest
}

const checksOf = (latest: Map<string, Raw>) => [...latest].map(([name, row]): Check => ({ name, state: CHECKS[row.status ?? row.state] ?? "pending" })).toSorted((a, b) => a.name.localeCompare(b.name))

export const readChecks = async (api: ForgeApi, ref: PrRef, sha: string) => checksOf(await statuses(api, ref, sha))

const stateOf = (pr: Raw): PrInfo["state"] => (pr.merged ? "MERGED" : pr.state === "closed" ? "CLOSED" : "OPEN")
/** A deleted branch leaves `refs/pull/N/head` as the ref. */
const branchOf = (side: Raw | undefined): string => (side?.ref?.startsWith("refs/") ? (side.label ?? side.ref) : (side?.ref ?? ""))

export async function prInfo(ref: PrRef, api: ForgeApi, options: Options = {}): Promise<PrInfo> {
  const pr = await readPull(api, ref, options)
  const [reviews, found] = await Promise.all([readReviews(api, ref), readChecks(api, ref, pr.head.sha)])
  const checks = { total: 0, pass: 0, fail: 0, pending: 0, approval: 0, failing: [] as string[] }
  for (const check of found) {
    checks.total++
    checks[check.state]++
    if (check.state === "fail") checks.failing.push(check.name)
  }
  return {
    url: ref.url,
    number: pr.number,
    title: pr.title,
    state: stateOf(pr),
    draft: Boolean(pr.draft),
    mergeable: mergeability(pr),
    review: decide(reviews),
    head: branchOf(pr.head),
    base: branchOf(pr.base),
    createdAt: Date.parse(pr.created_at) || Date.now(),
    checks,
  }
}

const issueComments = (api: ForgeApi, ref: PrRef) => list(api, `${repoPath(ref)}/issues/${ref.number}/comments`)

async function reviewComments(api: ForgeApi, ref: PrRef, reviews: Raw[]): Promise<Raw[]> {
  const found = await Promise.all(reviews.filter((r) => r.comments_count !== 0).map((r) => list(api, `${prPath(ref)}/reviews/${r.id}/comments`)))
  return found.flat().toSorted((a, b) => a.id - b.id)
}

/** Review comments on the same line of the same file are one conversation, as the web page shows them. */
export function threadsOf(comments: Raw[]) {
  const threads = new Map<string, Raw[]>()
  for (const comment of comments.toSorted((a, b) => a.id - b.id)) {
    const key = `${comment.path}\0${comment.position ? `new ${comment.position}` : `old ${comment.original_position}`}`
    threads.set(key, [...(threads.get(key) ?? []), comment])
  }
  return [...threads.values()]
}

export async function pollPr(ref: PrRef, api: ForgeApi, options: Options = {}): Promise<Poll> {
  const pr = await readPull(api, ref, options)
  const [reviews, comments, checks] = await Promise.all([readReviews(api, ref), issueComments(api, ref), readChecks(api, ref, pr.head.sha)])
  const inline = await reviewComments(api, ref, reviews)
  const items: Item[] = [
    ...comments.map((c): Item => ({ id: `c${c.id}`, kind: "comment", author: who(c.user), text: clip(c.body) })),
    ...reviews.map((r): Item => ({ id: `r${r.id}`, kind: "review", author: who(r.user), text: clip(r.body), state: reviewState(r) })),
    ...inline.map((c): Item => ({ id: `rc${c.id}`, kind: "reply", author: who(c.user), text: clip(c.body), path: c.path })),
  ]
  return {
    snapshot: { state: stateOf(pr), draft: Boolean(pr.draft), head: pr.head.sha, mergeable: mergeability(pr), decision: decide(reviews), seen: items.map((i) => i.id) },
    items,
    checks,
    pr: { number: pr.number, title: pr.title, url: ref.url, base: branchOf(pr.base) },
  }
}

export async function whoAmI(api: ForgeApi): Promise<string> {
  const user = await api.rest("GET", "user")
  if (!user?.login) throw new Error("The host did not say who the token belongs to.")
  return String(user.login)
}

export async function conversations(ref: PrRef, all: boolean, api: ForgeApi, mark: Mark = unmarked) {
  const [reviews, comments] = await Promise.all([readReviews(api, ref), issueComments(api, ref)])
  const author = (row: Raw) => ({ login: who(row.user) })
  const entry = (row: Raw) => ({ author: author(row), body: row.body ?? "", createdAt: row.created_at })
  const pull = {
    reviewThreads: {
      nodes: threadsOf(await reviewComments(api, ref, reviews)).map((thread) => ({
        id: String(thread[0].id),
        isResolved: thread.some((c) => c.resolver),
        isOutdated: false,
        path: thread[0].path,
        line: thread[0].position || thread[0].original_position || null,
        comments: { nodes: thread.map(entry) },
      })),
    },
    comments: { nodes: comments.map(entry) },
    reviews: { nodes: reviews.map((r) => ({ ...entry(r), createdAt: r.submitted_at, state: reviewState(r) })) },
  }
  return mark((name) => renderConversations(pull, all, name))
}

/** A call one of the two, or an older version, does not have. */
const missing = (error: unknown) => error instanceof ForgeError && (error.status === 404 || error.status === 405)

export async function replyToThread(ref: PrRef, thread: string, body: string, resolve: boolean, api: ForgeApi, name: string) {
  const id = Number(thread.trim())
  const threads = Number.isInteger(id) ? threadsOf(await reviewComments(api, ref, await readReviews(api, ref))) : []
  const first = threads.find((t) => t.some((c) => c.id === id))?.[0]
  if (!first) throw new Error(`"${thread}" is not a thread id of this pull request: take it from board_pr_conversations.`)
  let link = ref.url
  try {
    const made = await api.rest("POST", `${prPath(ref)}/comments/${first.id}/replies`, { body })
    link = `${ref.url}#issuecomment-${made.id}`
  } catch (error) {
    if (!missing(error)) throw error
    // Without a reply call, a review comment on the same line joins the conversation.
    await api.rest("POST", `${prPath(ref)}/reviews`, {
      event: "COMMENT",
      body: "",
      comments: [{ path: first.path, body, new_position: first.position || 0, old_position: first.position ? 0 : first.original_position || 0 }],
    })
  }
  let unsupported = false
  const done = await resolveAfterReply(link, resolve, () =>
    api.rest("POST", `${repoPath(ref)}/pulls/comments/${first.id}/resolve`).catch((error) => {
      unsupported = missing(error)
      throw error
    }),
  )
  return unsupported ? { ...done, note: `The reply is posted. This ${name} server has no API for resolving a review thread, so it stays open: a person can resolve it on the web page.` } : done
}

export async function commentOnPr(ref: PrRef, body: string, api: ForgeApi) {
  const made = await api.rest("POST", `${repoPath(ref)}/issues/${ref.number}/comments`, { body })
  return made?.id ? `${ref.url}#issuecomment-${made.id}` : ref.url
}

export async function viewPr(ref: PrRef, files: boolean, api: ForgeApi, mark: Mark = unmarked) {
  const pr = await readPull(api, ref, { settleMs: 0 })
  const [reviews, changed] = await Promise.all([readReviews(api, ref), files ? list(api, `${prPath(ref)}/files`, 100) : Promise.resolve([] as Raw[])])
  const nodes = (items: unknown[]) => ({ nodes: items })
  const data = {
    number: pr.number,
    title: pr.title,
    url: ref.url,
    state: stateOf(pr),
    isDraft: Boolean(pr.draft),
    author: pr.user,
    headRefName: branchOf(pr.head),
    baseRefName: branchOf(pr.base),
    labels: nodes(pr.labels ?? []),
    assignees: nodes(pr.assignees ?? []),
    reviewRequests: nodes([...(pr.requested_reviewers ?? []), ...(pr.requested_reviewers_teams ?? [])].map((r: Raw) => ({ requestedReviewer: r }))),
    latestReviews: nodes([...verdicts(reviews)].map(([login, r]) => ({ author: { login }, state: reviewState(r) }))),
    milestone: pr.milestone,
    changedFiles: pr.changed_files,
    additions: pr.additions,
    deletions: pr.deletions,
    createdAt: pr.created_at,
    updatedAt: pr.updated_at,
    mergedAt: pr.merged_at,
    closedAt: pr.closed_at,
    body: pr.body,
    files: nodes(changed.map((f) => ({ path: f.filename, additions: f.additions, deletions: f.deletions }))),
  }
  return mark((name) => renderView(data, files, name))
}

/** The title prefixes both hosts read as a draft by default. */
const DRAFT = /^\s*(wip:|\[wip\])/i

/** `web` is the instance's address with its scheme; the request's URL is built on it, whatever the server calls itself. */
export async function createPr(input: NewPr, where: { path: string; branch: string | undefined }, api: ForgeApi, web: string) {
  const head = input.head ?? where.branch
  if (!head) throw new Error("There is no branch to open the pull request from: pass `head`, or check out a branch.")
  const base = input.base ?? ((await api.rest("GET", `repos/${where.path}`)).default_branch as string | undefined)
  if (!base) throw new Error("Could not find the repository's default branch: pass `base`.")
  const title = input.draft && !DRAFT.test(input.title) ? `WIP: ${input.title}` : input.title
  const made = await api.rest("POST", `repos/${where.path}/pulls`, { title, body: input.body, head, base })
  if (!made?.number) throw new Error("The host did not return the pull request's number.")
  return `${web}/${where.path}/pulls/${made.number}`
}

export async function editPr(ref: PrRef, input: { title?: string; body?: string }, api: ForgeApi) {
  const change: Record<string, string> = {}
  if (input.title !== undefined) {
    const name = input.title.trim()
    if (!name) throw new Error("the title must not be empty")
    if (name.includes("\n")) throw new Error("the title must be a single line")
    // A draft is one by its title, and a new title is not meant to change that.
    const current = DRAFT.test(name) ? "" : String((await api.rest("GET", prPath(ref))).title ?? "")
    const prefix = current.match(DRAFT)?.[1]
    change.title = prefix ? `${prefix} ${name}` : name
  }
  if (input.body !== undefined) change.body = input.body
  if (Object.keys(change).length === 0) throw new Error("pass a title, a body or both")
  await api.rest("PATCH", prPath(ref), change)
  return ref.url
}

export async function closePr(ref: PrRef, comment: string | undefined, api: ForgeApi) {
  if (comment?.trim()) await commentOnPr(ref, comment, api)
  await api.rest("PATCH", prPath(ref), { state: "closed" })
  return ref.url
}

/** Which of the two a host is, asked without a token. Nothing when it is neither, or does not say without signing in. */
export async function detect(host: string, http = false, fetcher: typeof fetch = fetch): Promise<Extract<Kind, "gitea" | "forgejo"> | undefined> {
  const has = async (path: string) => {
    try {
      const response = await fetcher(`${http ? "http" : "https"}://${host}/${path}`, {
        headers: { accept: "application/json", "user-agent": "opencode-the-board" },
        redirect: "manual",
        signal: AbortSignal.timeout(5_000),
      })
      return response.ok && typeof ((await response.json()) as Raw)?.version === "string"
    } catch {
      return false
    }
  }
  if (await has("api/forgejo/v1/version")) return "forgejo"
  return (await has("api/v1/version")) ? "gitea" : undefined
}

// The review window.

function methodsOf(repo: Raw): Header["methods"] {
  const methods: Header["methods"] = []
  if (repo.allow_merge_commits) methods.push({ id: "merge", label: "Merge commit" })
  if (repo.allow_squash_merge) methods.push({ id: "squash", label: "Squash" })
  if (repo.allow_rebase) methods.push({ id: "rebase", label: "Rebase" })
  else if (repo.allow_rebase_explicit) methods.push({ id: "rebase", label: "Rebase and merge commit" })
  else if (repo.allow_fast_forward_only_merge) methods.push({ id: "rebase", label: "Fast-forward" })
  return methods
}

export const glob = (pattern: string) => new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`)

/** What the branch's protection, as far as a reader of the repository is told, still asks for. The host checks all of it at the merge. */
function protection(branch: Raw, reviews: Raw[], checks: Check[], base: string): string | null {
  if (branch.user_can_merge === false) return `This account may not merge into ${base}.`
  const approvals = [...verdicts(reviews).values()].filter((r) => r.official && reviewState(r) === "APPROVED").length
  const wanted = branch.required_approvals ?? 0
  if (approvals < wanted) return `It needs ${wanted} approval${wanted === 1 ? "" : "s"} and has ${approvals}.`
  if (branch.enable_status_check) {
    for (const pattern of (branch.status_check_contexts ?? []) as string[]) {
      const matched = checks.filter((c) => glob(pattern).test(c.name))
      if (matched.some((c) => c.state === "fail")) return "A required check has failed."
      if (!matched.length || matched.some((c) => c.state !== "pass")) return `The required check ${pattern} has not passed yet.`
    }
  }
  return null
}

export async function header(ref: PrRef, api: ForgeApi, name: string, options: Options = {}): Promise<Header> {
  const [pr, repo] = await Promise.all([readPull(api, ref, options), api.rest("GET", repoPath(ref))])
  const base = branchOf(pr.base)
  const [reviews, latest, branch] = await Promise.all([
    readReviews(api, ref),
    statuses(api, ref, pr.head.sha),
    api.rest("GET", `${repoPath(ref)}/branches/${encodeURIComponent(base)}`),
  ])
  const checks = checksOf(latest)
  const state = stateOf(pr)
  const mergeable = mergeability(pr)
  const methods = methodsOf(repo)
  const blocked =
    state !== "OPEN"
      ? `It is ${state.toLowerCase()}.`
      : pr.draft
        ? "It is a draft."
        : mergeable === "CONFLICTING"
          ? `It has conflicts with ${base}.`
          : mergeable === "UNKNOWN" && !pr.mergeable
            ? `${name} is still checking whether it can be merged.`
            : (protection(branch, reviews, checks, base) ?? (methods.length ? null : "The repository allows no merge method."))
  return {
    url: ref.url,
    number: pr.number,
    title: pr.title,
    state,
    draft: Boolean(pr.draft),
    head: pr.head.sha,
    branch: branchOf(pr.head),
    base,
    succeeded: [...latest.values()].some((row) => (row.status ?? row.state) === "success"),
    review: decide(reviews),
    conflicts: mergeable === "CONFLICTING" ? "conflicting" : mergeable === "MERGEABLE" ? "none" : "unknown",
    checks,
    blocked,
    methods,
    fileCount: pr.changed_files ?? 0,
    additions: pr.additions ?? 0,
    deletions: pr.deletions ?? 0,
  }
}

/** A path as git writes it in a diff: quoted with octal escapes when it has unusual bytes, followed by a tab when it has spaces. */
function diffPath(text: string): string {
  const path = text.replace(/\t$/, "")
  if (!path.startsWith('"')) return path
  const bytes: number[] = []
  const escapes: Record<string, string> = { t: "\t", n: "\n", r: "\r", '"': '"', "\\": "\\" }
  for (const [token] of path.slice(1, -1).matchAll(/\\[0-7]{3}|\\.|[^\\]+/g)) {
    if (/^\\[0-7]{3}$/.test(token)) bytes.push(parseInt(token.slice(1), 8))
    else bytes.push(...Buffer.from(token.startsWith("\\") ? (escapes[token[1]] ?? token[1]) : token))
  }
  return Buffer.from(bytes).toString()
}

/** The hunks of each file of a whole diff, by the file's new name (the old one for a removed file). */
export function splitDiff(diff: string): Map<string, string> {
  const files = new Map<string, string>()
  for (const chunk of diff.split(/^diff --git /m).slice(1)) {
    const at = chunk.indexOf("\n@@")
    const head = (at < 0 ? chunk : chunk.slice(0, at)).split("\n")
    const after = (prefix: string) => {
      const line = head.find((l) => l.startsWith(prefix))
      return line === undefined ? undefined : diffPath(line.slice(prefix.length))
    }
    const side = (prefix: "--- " | "+++ ") => {
      const path = after(prefix)
      return path === undefined || path === "/dev/null" ? undefined : path.replace(/^[ab]\//, "")
    }
    // A change with no text (binary, mode, empty file) has only the first line, with the name twice.
    const name = after("rename to ") ?? side("+++ ") ?? side("--- ") ?? head[0].match(/^a\/(.*) b\/\1$/)?.[1]
    if (name !== undefined) files.set(name, at < 0 ? "" : chunk.slice(at + 1).replace(/\n$/, ""))
  }
  return files
}

export function readFile(file: Raw, patches: Map<string, string>, name: string): Omit<LoadedFile, "cut"> {
  const status = file.status === "added" || file.status === "copied" ? "added" : file.status === "deleted" || file.status === "removed" ? "removed" : file.status === "renamed" ? "renamed" : "modified"
  const patch = patches.get(file.filename) ?? ""
  const additions = file.additions ?? 0
  const deletions = file.deletions ?? 0
  const note = patch ? "" : additions || deletions ? `The diff is too large for ${name} to send.` : status === "renamed" ? "Renamed without changes." : "No text diff."
  return { path: file.filename, ...(file.previous_filename ? { oldPath: file.previous_filename } : {}), status, additions, deletions, patch, note }
}

export async function files(ref: PrRef, max: number, api: ForgeApi, name: string) {
  const [rows, diff] = await Promise.all([list(api, `${prPath(ref)}/files`, max), api.text(`${prPath(ref)}.diff`)])
  const patches = splitDiff(diff)
  return rows.map((row) => readFile(row, patches, name))
}

export async function merge(ref: PrRef, input: { sha: string; method: MergeMethod }, api: ForgeApi, name: string) {
  let how: string = input.method
  if (input.method === "rebase") {
    const repo = await api.rest("GET", repoPath(ref))
    how = repo.allow_rebase ? "rebase" : repo.allow_rebase_explicit ? "rebase-merge" : "fast-forward-only"
  }
  try {
    await api.rest("POST", `${prPath(ref)}/merge`, { Do: how, head_commit_id: input.sha })
  } catch (error) {
    // The host's words for every other refusal at this point say nothing a person can act on.
    if (error instanceof ForgeError && error.status === 405 && /try again later/i.test(error.message))
      throw new ForgeError(`${name} cannot merge it right now: it has conflicts or the host is still checking it. Open it again in a moment.`, ref.host, 405)
    throw error
  }
}
