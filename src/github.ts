import type { ForgeApi } from "./forge/http.js"
import { quoted } from "./rules.js"
import { indented, unmarked, type Mark, type Name } from "./trust.js"
import { checksQuery, checkState, decide, readRest, threadsQuery } from "./pr-watcher.js"
import type { StateID } from "./states.js"

/**
 * `kind` says which host the pull request (GitHub, Gitea or Forgejo) or merge request (GitLab) lives on. "gitea" stands for both
 * Gitea and Forgejo, which a URL does not tell apart. `owner` is the whole namespace, which on GitLab may have subgroups, and
 * `host` includes the sub-path of a Gitea or Forgejo served under one.
 */
export type PrRef = { kind: "github" | "gitlab" | "gitea"; host: string; owner: string; repo: string; number: number; url: string }

export type PrInfo = {
  url: string
  number: number
  title: string
  state: "OPEN" | "CLOSED" | "MERGED"
  draft: boolean
  mergeable: string
  review: string
  head: string
  base: string
  createdAt: number
  checks: { total: number; pass: number; fail: number; pending: number; approval: number; failing: string[] }
}

const NEW_PR_GRACE_MS = 5 * 60 * 1000

export function parsePr(url: string): PrRef {
  const match = url
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .match(/^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)/)
  if (!match) throw new Error(`not a GitHub pull request or GitLab merge request url: ${url}`)
  const [, host, owner, repo, number] = match
  return { kind: "github", host, owner, repo, number: Number(number), url: `https://${host}/${owner}/${repo}/pull/${number}` }
}

type Raw = Record<string, any>
const nodes = (list: Raw | null | undefined): Raw[] => list?.nodes ?? []
const login = (user: Raw | null | undefined) => user?.login ?? user?.name ?? "unknown"

const INFO = `query($owner:String!,$name:String!,$number:Int!){ repository(owner:$owner,name:$name){ pullRequest(number:$number){
  number title url state isDraft mergeable reviewDecision headRefName baseRefName createdAt
  reviews(last:100){ nodes{ author{login} state } }
  ${checksQuery()}
} } }`

async function readPull(api: ForgeApi, ref: PrRef, query: string, thread?: string): Promise<Raw> {
  const json = await api.graphql(query, { owner: ref.owner, name: ref.repo, number: ref.number })
  const pull = json.data?.repository?.pullRequest
  if (!pull) throw new Error(`pull request not found, or no access to it: ${ref.url}`)
  await readRest(api, ref, pull, thread)
  return pull
}

/** What the board needs of a pull request. Pure, so it can be tested. */
export function readPrInfo(pull: Raw, ref: PrRef): PrInfo {
  const checks = { total: 0, pass: 0, fail: 0, pending: 0, approval: 0, failing: [] as string[] }
  const contexts = nodes(pull.commits?.nodes?.[0] ? { nodes: pull.commits.nodes[0].commit?.statusCheckRollup?.contexts?.nodes } : undefined)
  for (const item of contexts) {
    checks.total++
    const state = checkState(item)
    if (state === "fail") checks.failing.push(String(item.name ?? item.context ?? "unnamed check"))
    checks[state]++
  }
  return {
    url: ref.url,
    number: pull.number,
    title: pull.title,
    state: pull.state,
    draft: Boolean(pull.isDraft),
    mergeable: pull.mergeable ?? "UNKNOWN",
    review: decide(pull.reviewDecision, nodes(pull.reviews).map((r) => ({ author: r.author?.login ?? "", state: r.state }))),
    head: pull.headRefName,
    base: pull.baseRefName,
    createdAt: Date.parse(pull.createdAt) || Date.now(),
    checks,
  }
}

export async function prInfo(ref: PrRef, api: ForgeApi): Promise<PrInfo> {
  return readPrInfo(await readPull(api, ref, INFO), ref)
}

export function boardState(info: PrInfo): StateID | undefined {
  if (info.state !== "OPEN") return undefined
  if (info.mergeable === "CONFLICTING") return "resolving_conflicts"
  if (info.checks.approval > 0) return "waiting_human"
  if (info.checks.fail > 0) return "fixing_ci"
  if (info.review === "CHANGES_REQUESTED") return "addressing_review"
  const young = Date.now() - info.createdAt < NEW_PR_GRACE_MS
  if (info.checks.pending > 0 || (info.checks.total === 0 && young)) return "waiting_ci"
  if (info.review === "APPROVED" && !info.draft) return "ready_to_merge"
  return "waiting_review"
}

export function describe(info: PrInfo, state: string | undefined) {
  const checks = info.checks
  const ci =
    checks.total === 0
      ? "no checks reported"
      : [
          checks.pass ? `${checks.pass} passed` : "",
          checks.fail ? `${checks.fail} failed (${checks.failing.join(", ")})` : "",
          checks.pending ? `${checks.pending} pending` : "",
          checks.approval ? `${checks.approval} waiting for someone to approve the run` : "",
        ]
          .filter(Boolean)
          .join(", ")
  return [
    `PR #${info.number} ${info.title} (${info.state}${info.draft ? ", draft" : ""}) ${info.head} -> ${info.base}`,
    `Board: ${state ?? "removed from the board"}`,
    `CI: ${ci}`,
    `Review: ${info.review}`,
    `Mergeable: ${info.mergeable}`,
    info.url,
  ].join("\n")
}

/** The account the token belongs to. */
export async function whoAmI(api: ForgeApi): Promise<string> {
  const user = await api.rest("GET", "user")
  if (!user?.login) throw new Error("GitHub did not say who the token belongs to.")
  return String(user.login)
}

const THREAD = "id isResolved isOutdated path line comments(first:100){ nodes{ author{__typename login} body createdAt } }"
const THREADS = `query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){ pullRequest(number:$number){
    ${threadsQuery(THREAD)}
    comments(last:100){ nodes{ author{__typename login} body createdAt } }
    reviews(last:100){ nodes{ author{__typename login} state body createdAt } }
  } }
}`

type Author = { __typename?: string; login?: string } | null
type Entry = { author: Author; body: string; createdAt: string }

const clipBody = (body: string) => {
  const flat = body.trim()
  return flat.length > 1500 ? `${flat.slice(0, 1500)}… (cut)` : flat
}

export function renderConversations(
  pr: {
    reviewThreads: { nodes: { id: string; isResolved: boolean; isOutdated: boolean; path: string; line: number | null; comments: { nodes: Entry[] } }[] }
    comments: { nodes: Entry[] }
    reviews: { nodes: (Entry & { state: string })[] }
  },
  all: boolean,
  name: Name = (login) => login,
) {
  const who = (author: Author) => name(author?.login ?? "unknown", author?.__typename === "Bot")
  const threads = pr.reviewThreads.nodes.filter((t) => all || !t.isResolved)
  const lines: string[] = []
  lines.push(`Review threads (${threads.length}${all ? "" : " unresolved"}):`)
  if (threads.length === 0) lines.push("  none")
  for (const thread of threads) {
    lines.push(`- thread ${thread.id} ${thread.path}${thread.line ? `:${thread.line}` : ""}${thread.isResolved ? " [resolved]" : ""}${thread.isOutdated ? " [outdated]" : ""}`)
    for (const comment of thread.comments.nodes) lines.push(`    ${who(comment.author)}: ${indented(clipBody(comment.body), "      ")}`)
  }
  const reviews = pr.reviews.nodes.filter((r) => r.body.trim() || r.state !== "COMMENTED")
  lines.push("", `Reviews (${reviews.length}):`)
  if (reviews.length === 0) lines.push("  none")
  for (const review of reviews) lines.push(`- ${who(review.author)} ${review.state}${review.body.trim() ? `: ${indented(clipBody(review.body), "    ")}` : ""}`)
  lines.push("", `Comments (${pr.comments.nodes.length}):`)
  if (pr.comments.nodes.length === 0) lines.push("  none")
  for (const comment of pr.comments.nodes) lines.push(`- ${who(comment.author)}: ${indented(clipBody(comment.body), "    ")}`)
  return lines.join("\n")
}

export async function conversations(ref: PrRef, all: boolean, api: ForgeApi, mark: Mark = unmarked) {
  const pull = (await readPull(api, ref, THREADS, THREAD)) as Parameters<typeof renderConversations>[0]
  return mark((name) => renderConversations(pull, all, name))
}

const REPLY = `mutation($thread:ID!,$body:String!){ addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$thread, body:$body}){ comment{ url } } }`
const RESOLVE = `mutation($thread:ID!){ resolveReviewThread(input:{threadId:$thread}){ thread{ isResolved } } }`

/** The reply is already posted: a failure to resolve is a note, so nobody posts it twice. */
export async function resolveAfterReply(link: string, resolve: boolean, run: () => Promise<unknown>): Promise<{ link: string; resolved: boolean; note?: string }> {
  if (!resolve) return { link, resolved: false }
  try {
    await run()
    return { link, resolved: true }
  } catch (error) {
    return { link, resolved: false, note: `The reply is posted, but the thread could not be resolved: ${error instanceof Error ? error.message : String(error)}` }
  }
}

export async function replyToThread(thread: string, body: string, resolve: boolean, api: ForgeApi) {
  const out = await api.graphql(REPLY, { thread, body })
  const link = out.data.addPullRequestReviewThreadReply.comment.url as string
  return resolveAfterReply(link, resolve, () => api.graphql(RESOLVE, { thread }))
}

/** The repository a git remote url points at: `https://host/owner/repo.git`, `git@host:owner/repo.git`, `ssh://git@host:22/owner/repo`. */
export function remotePath(remote: string): { host: string; path: string } | undefined {
  const text = remote.trim()
  const url = text.match(/^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i)
  const scp = text.match(/^(?:[^@/]+@)?([^:/]+):(?!\/\/)(.+)$/)
  const match = url ?? scp
  if (!match) return undefined
  const path = match[2].replace(/\.git$/, "").replace(/^\/+|\/+$/g, "")
  return path.includes("/") ? { host: match[1].toLowerCase(), path } : undefined
}

export type NewPr = { title: string; body: string; base?: string; head?: string; draft?: boolean }

/** `where` is the repository and the branch the folder is on, read from git. */
export async function createPr(input: NewPr, where: { path: string; branch: string | undefined }, api: ForgeApi) {
  const head = input.head ?? where.branch
  if (!head) throw new Error("There is no branch to open the pull request from: pass `head`, or check out a branch.")
  const base = input.base ?? ((await api.rest("GET", `repos/${where.path}`)).default_branch as string | undefined)
  if (!base) throw new Error("Could not find the repository's default branch: pass `base`.")
  const made = await api.rest("POST", `repos/${where.path}/pulls`, { title: input.title, body: input.body, head, base, draft: input.draft === true })
  const url = made?.html_url as string | undefined
  if (!url) throw new Error("GitHub did not return the pull request's address.")
  return url
}

export async function commentOnPr(ref: PrRef, body: string, api: ForgeApi) {
  const made = await api.rest("POST", `repos/${ref.owner}/${ref.repo}/issues/${ref.number}/comments`, { body })
  return (made?.html_url as string | undefined) ?? ref.url
}

const VIEW = `query($owner:String!,$name:String!,$number:Int!,$files:Boolean!){ repository(owner:$owner,name:$name){ pullRequest(number:$number){
  number title body url state isDraft author{__typename login} baseRefName headRefName createdAt updatedAt mergedAt closedAt additions deletions changedFiles milestone{title}
  labels(first:50){ nodes{ name } }
  assignees(first:20){ nodes{ login } }
  reviewRequests(first:20){ nodes{ requestedReviewer{ __typename ... on User{ login } ... on Team{ name } } } }
  latestReviews(first:20){ nodes{ author{__typename login} state } }
  files(first:100) @include(if:$files){ nodes{ path additions deletions } }
} } }`

export function renderView(data: Raw, files: boolean, name: Name = (login) => login): string {
  const who = (author: Raw) => name(login(author), author?.__typename === "Bot")
  const author = who(data.author)
  const list = (items: string[]) => (items.length ? items.join(", ") : "none")
  const reviews = nodes(data.latestReviews)
  const dates = [`created ${data.createdAt}`, `updated ${data.updatedAt}`, data.mergedAt ? `merged ${data.mergedAt}` : "", data.closedAt && !data.mergedAt ? `closed ${data.closedAt}` : ""].filter(Boolean)
  const lines = [
    `PR #${data.number} ${data.title} (${data.state}${data.isDraft ? ", draft" : ""})`,
    data.url,
    `Author: ${author}`,
    `Branches: ${data.headRefName} -> ${data.baseRefName}`,
    `Labels: ${nodes(data.labels).map((l) => l.name).join(", ") || "none"}`,
    `Assignees: ${list(nodes(data.assignees).map(login))}`,
    `Review requested from: ${list(nodes(data.reviewRequests).map((r) => login(r.requestedReviewer)))}`,
    `Latest reviews: ${reviews.length ? reviews.map((r) => `${who(r.author)} ${r.state}`).join(", ") : "none"}`,
    data.milestone?.title ? `Milestone: ${data.milestone.title}` : "",
    `Changes: ${data.changedFiles} files, +${data.additions} -${data.deletions}`,
    `Dates: ${dates.join(", ")}`,
  ].filter(Boolean)
  if (files) {
    const changed = nodes(data.files)
    lines.push("", `Files (${changed.length}):`, ...changed.map((f) => `  ${f.path} (+${f.additions} -${f.deletions})`))
  }
  const body = (data.body ?? "").trim() || "(empty)"
  lines.push("", "Description:", author === login(data.author) ? body : quoted(body))
  return lines.join("\n")
}

export async function viewPr(ref: PrRef, files: boolean, api: ForgeApi, mark: Mark = unmarked) {
  const json = await api.graphql(VIEW, { owner: ref.owner, name: ref.repo, number: ref.number, files })
  const pull = json.data?.repository?.pullRequest
  if (!pull) throw new Error(`pull request not found, or no access to it: ${ref.url}`)
  return mark((name) => renderView(pull, files, name))
}

export async function editPr(ref: PrRef, input: { title?: string; body?: string }, api: ForgeApi) {
  const change: Record<string, string> = {}
  if (input.title !== undefined) {
    const name = input.title.trim()
    if (!name) throw new Error("the title must not be empty")
    if (name.includes("\n")) throw new Error("the title must be a single line")
    change.title = name
  }
  if (input.body !== undefined) change.body = input.body
  if (Object.keys(change).length === 0) throw new Error("pass a title, a body or both")
  await api.rest("PATCH", `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}`, change)
  return ref.url
}

export async function closePr(ref: PrRef, comment: string | undefined, api: ForgeApi) {
  if (comment?.trim()) await commentOnPr(ref, comment, api)
  await api.rest("PATCH", `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}`, { state: "closed" })
  return ref.url
}
