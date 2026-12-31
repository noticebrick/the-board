import { apiOf, kindOf, parsePr, type Context } from "../forge.js"
import * as gitea from "../gitea.js"
import { readPrInfo, type PrRef } from "../github.js"
import { jobsQuery, readChecks, readDecision, readJobs } from "../gitlab.js"
import { checksQuery, checkState, decide, readRest, type CheckState } from "../pr-watcher.js"
import { ForgeError, type ForgeApi } from "./http.js"
import { NAMES } from "./instance.js"

/**
 * What the board's review window reads of a pull or merge request, and the merge. Read on demand and never kept in the board
 * snapshot. Merging has no agent tool: a person's `mergePr` call starts it, or the board itself where a person turned that on
 * (see automation.ts).
 */

export type MergeMethod = "merge" | "squash" | "rebase"

export type ReviewFile = { path: string; oldPath?: string; status: "added" | "modified" | "removed" | "renamed"; additions: number; deletions: number }

export type Review = {
  url: string
  number: number
  title: string
  state: "OPEN" | "CLOSED" | "MERGED"
  draft: boolean
  /** The head commit: a merge names it, so a request that changed since is refused. */
  head: string
  branch: string
  base: string
  review: string
  conflicts: "none" | "conflicting" | "unknown"
  checks: { name: string; state: CheckState }[]
  /** Why it cannot be merged, or null when the host says it can. */
  blocked: string | null
  methods: { id: MergeMethod; label: string }[]
  files: ReviewFile[]
  fileCount: number
  additions: number
  deletions: number
  /** Files of the request that are not in `files`. */
  omitted: number
}

export type FileDiff = { patch: string; cut: boolean; note: string }

/** `succeeded`: at least one check ran and passed, which a list of skipped ones does not show. */
export type Header = Omit<Review, "files" | "omitted"> & { succeeded?: boolean }
export type LoadedFile = ReviewFile & FileDiff
type Raw = Record<string, any>

export const MAX_FILES = 300
export const MAX_PATCH_BYTES = 200 * 1024
const PAGE = 100

export const CHANGED = "The pull request changed since it was opened here. Open it again to see the new commits."

export function cutPatch(patch: string, max = MAX_PATCH_BYTES): { patch: string; cut: boolean } {
  const bytes = Buffer.from(patch)
  if (bytes.length <= max) return { patch, cut: false }
  const head = bytes.subarray(0, max)
  const end = head.lastIndexOf(10)
  return { patch: head.subarray(0, end > 0 ? end : max).toString(), cut: true }
}

const GITHUB = `query($owner:String!,$name:String!,$number:Int!){ repository(owner:$owner,name:$name){ mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed pullRequest(number:$number){
  number title url state isDraft mergeable mergeStateStatus reviewDecision headRefOid headRefName baseRefName createdAt additions deletions changedFiles
  reviews(last:100){ nodes{ author{login} state } }
  ${checksQuery()}
} } }`

function githubBlocked(pull: Raw, review: string, failing: boolean): string | null {
  const base = pull.baseRefName
  if (pull.state !== "OPEN") return `It is ${String(pull.state).toLowerCase()}.`
  if (pull.isDraft) return "It is a draft."
  if (pull.mergeable === "CONFLICTING" || pull.mergeStateStatus === "DIRTY") return `It has conflicts with ${base}.`
  if (pull.mergeable !== "MERGEABLE") return "GitHub is still checking whether it can be merged."
  switch (pull.mergeStateStatus) {
    case "CLEAN":
    case "UNSTABLE":
    case "HAS_HOOKS":
      return null
    case "BEHIND":
      return `The branch is behind ${base}.`
    case "BLOCKED":
      if (review === "CHANGES_REQUESTED") return "Changes are requested."
      if (review === "REVIEW_REQUIRED") return "A review is required."
      return failing ? "A required check has failed." : "GitHub blocks the merge: a branch rule is not met."
    default:
      return "GitHub is still checking whether it can be merged."
  }
}

export function readGithubHeader(repo: Raw, ref: PrRef): Header {
  const pull = repo.pullRequest as Raw
  const info = readPrInfo(pull, ref)
  const contexts: Raw[] = pull.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? []
  const methods: Header["methods"] = []
  if (repo.mergeCommitAllowed) methods.push({ id: "merge", label: "Merge commit" })
  if (repo.squashMergeAllowed) methods.push({ id: "squash", label: "Squash" })
  if (repo.rebaseMergeAllowed) methods.push({ id: "rebase", label: "Rebase" })
  return {
    url: ref.url,
    number: info.number,
    title: info.title,
    state: info.state,
    draft: info.draft,
    head: pull.headRefOid,
    branch: info.head,
    base: info.base,
    // GitHub's decision leaves out who may not decide: their request for changes counts here too.
    review: decide(null, (pull.reviews?.nodes ?? []).map((r: Raw) => ({ author: r.author?.login ?? "", state: r.state }))) === "CHANGES_REQUESTED" ? "CHANGES_REQUESTED" : info.review,
    conflicts: info.mergeable === "CONFLICTING" ? "conflicting" : info.mergeable === "MERGEABLE" ? "none" : "unknown",
    checks: contexts.map((c) => ({ name: String(c.name ?? c.context ?? "unnamed check"), state: checkState(c) })),
    succeeded: contexts.some((c) => (c.conclusion || c.state) === "SUCCESS"),
    blocked: githubBlocked(pull, info.review, info.checks.fail > 0) ?? (methods.length ? null : "The repository allows no merge method."),
    methods,
    fileCount: pull.changedFiles ?? 0,
    additions: pull.additions ?? 0,
    deletions: pull.deletions ?? 0,
  }
}

async function githubHeader(ref: PrRef, api: ForgeApi) {
  const json = await api.graphql(GITHUB, { owner: ref.owner, name: ref.repo, number: ref.number })
  const repo = json.data?.repository
  if (!repo?.pullRequest) throw new Error(`pull request not found, or no access to it: ${ref.url}`)
  await readRest(api, ref, repo.pullRequest)
  return readGithubHeader(repo, ref)
}

export function readGithubFile(file: Raw): LoadedFile {
  const status = file.status === "added" || file.status === "removed" || file.status === "renamed" ? file.status : "modified"
  const patch = typeof file.patch === "string" ? file.patch : ""
  const additions = file.additions ?? 0
  const deletions = file.deletions ?? 0
  const note = patch ? "" : additions || deletions ? "The diff is too large for GitHub to send." : status === "renamed" ? "Renamed without changes." : "No text diff."
  return { path: file.filename, ...(file.previous_filename ? { oldPath: file.previous_filename } : {}), status, additions, deletions, ...cutPatch(patch), note }
}

/** Up to MAX_FILES entries of a paged list. */
async function pages(api: ForgeApi, path: string): Promise<Raw[]> {
  const found: Raw[] = []
  for (let page = 1; found.length < MAX_FILES; page++) {
    const rows = await api.rest("GET", `${path}?per_page=${PAGE}&page=${page}`)
    if (!Array.isArray(rows)) break
    found.push(...rows)
    if (rows.length < PAGE) break
  }
  return found.slice(0, MAX_FILES)
}

const githubFiles = async (ref: PrRef, api: ForgeApi) => (await pages(api, `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/files`)).map(readGithubFile)

const GITLAB = `query($path:ID!,$iid:String!){ project(fullPath:$path){ mergeRequest(iid:$iid){
  iid title state draft sourceBranch targetBranch diffHeadSha conflicts detailedMergeStatus approved
  approvedBy{ nodes{ username } }
  reviewers{ nodes{ username mergeRequestInteraction{ reviewState } } }
  headPipeline{ status ${jobsQuery()} }
  diffStats{ path additions deletions }
} } }`

const GITLAB_BLOCKED: Record<string, string> = {
  CHECKING: "GitLab is still checking whether it can be merged.",
  UNCHECKED: "GitLab is still checking whether it can be merged.",
  PREPARING: "GitLab is still preparing it.",
  APPROVALS_SYNCING: "GitLab is still checking the approvals.",
  CI_MUST_PASS: "The pipeline has to pass.",
  CI_STILL_RUNNING: "The pipeline is still running.",
  DISCUSSIONS_NOT_RESOLVED: "There are unresolved threads.",
  DRAFT_STATUS: "It is a draft.",
  NOT_APPROVED: "An approval is required.",
  REQUESTED_CHANGES: "Changes are requested.",
  CONFLICT: "It has conflicts.",
  NEED_REBASE: "The branch needs a rebase.",
  NOT_OPEN: "It is not open.",
  BLOCKED_STATUS: "Another merge request blocks it.",
  EXTERNAL_STATUS_CHECKS: "An external status check has not passed.",
}

/** GitLab has no rebase merge of its own: a fast-forward project takes the commits as they are, which is offered as "rebase". */
export function gitlabMethods(project: Raw): Header["methods"] {
  const methods: Header["methods"] = []
  if (project.squash_option !== "always") methods.push(project.merge_method === "ff" ? { id: "rebase", label: "Fast-forward" } : { id: "merge", label: "Merge commit" })
  if (project.squash_option !== "never") methods.push({ id: "squash", label: "Squash" })
  return methods
}

export function readGitlabHeader(mr: Raw, project: Raw, ref: PrRef): Header {
  const state = mr.state === "merged" ? "MERGED" : mr.state === "closed" ? "CLOSED" : "OPEN"
  const status = String(mr.detailedMergeStatus).toUpperCase()
  const stats: Raw[] = mr.diffStats ?? []
  const methods = gitlabMethods(project)
  const blocked =
    state !== "OPEN"
      ? `It is ${state.toLowerCase()}.`
      : mr.draft
        ? "It is a draft."
        : mr.conflicts
          ? `It has conflicts with ${mr.targetBranch}.`
          : status === "MERGEABLE"
            ? null
            : (GITLAB_BLOCKED[status] ?? `GitLab does not allow the merge (${status.toLowerCase().replaceAll("_", " ")}).`)
  return {
    url: ref.url,
    number: Number(mr.iid),
    title: mr.title,
    state,
    draft: Boolean(mr.draft),
    head: mr.diffHeadSha ?? "",
    branch: mr.sourceBranch,
    base: mr.targetBranch,
    review: readDecision(mr),
    conflicts: mr.conflicts ? "conflicting" : status === "CHECKING" || status === "UNCHECKED" ? "unknown" : "none",
    checks: readChecks(mr.headPipeline),
    succeeded: (mr.headPipeline?.jobs?.nodes ?? []).some((job: Raw) => String(job.status).toUpperCase() === "SUCCESS"),
    blocked,
    methods,
    fileCount: stats.length,
    additions: stats.reduce((n, f) => n + (f.additions ?? 0), 0),
    deletions: stats.reduce((n, f) => n + (f.deletions ?? 0), 0),
  }
}

const project = (ref: PrRef) => `projects/${encodeURIComponent(`${ref.owner}/${ref.repo}`)}`
const mrPath = (ref: PrRef) => `${project(ref)}/merge_requests/${ref.number}`

async function gitlabHeader(ref: PrRef, api: ForgeApi): Promise<{ header: Header; stats: Raw[] }> {
  const json = await api.graphql(GITLAB, { path: `${ref.owner}/${ref.repo}`, iid: String(ref.number) })
  const mr = json.data?.project?.mergeRequest
  if (!mr) throw new Error(`merge request not found, or no access to it: ${ref.url}`)
  await readJobs(api, ref, mr)
  return { header: readGitlabHeader(mr, await api.rest("GET", project(ref)), ref), stats: mr.diffStats ?? [] }
}

export function readGitlabFile(file: Raw, stats: Raw[]): LoadedFile {
  const path = file.new_path ?? file.old_path
  const status = file.new_file ? "added" : file.deleted_file ? "removed" : file.renamed_file ? "renamed" : "modified"
  const patch = typeof file.diff === "string" ? file.diff : ""
  const counted = stats.find((s) => s.path === path)
  const count = (sign: string) => patch.split("\n").filter((line) => line.startsWith(sign)).length
  const note = patch ? "" : file.too_large || file.collapsed ? "The diff is too large for GitLab to send." : status === "renamed" ? "Renamed without changes." : "No text diff."
  return {
    path,
    ...(file.renamed_file ? { oldPath: file.old_path } : {}),
    status,
    additions: counted?.additions ?? count("+"),
    deletions: counted?.deletions ?? count("-"),
    ...cutPatch(patch),
    note,
  }
}

const gitlabFiles = async (ref: PrRef, stats: Raw[], api: ForgeApi) => (await pages(api, `${mrPath(ref)}/diffs`)).map((file) => readGitlabFile(file, stats))

// The files of the last few reviews, so opening a file does not read the whole list from the host again.
const loaded = new Map<string, LoadedFile[]>()
const keep = (key: string, files: LoadedFile[]) => {
  loaded.delete(key)
  loaded.set(key, files)
  while (loaded.size > 3) loaded.delete(loaded.keys().next().value!)
}
const cacheKey = (context: Context, ref: PrRef, head: string) => `${context.projectID} ${ref.url} ${head}`

async function load(context: Context, ref: PrRef): Promise<{ header: Header; files: LoadedFile[] }> {
  const api = apiOf(context, ref)
  // The head is read before the files: a push in between leaves an older head, which the merge then refuses.
  if (ref.kind === "gitea") {
    const name = NAMES[kindOf(context, ref)]
    const header = await gitea.header(ref, api, name)
    const files = await gitea.files(ref, MAX_FILES, api, name)
    return { header, files: files.map((file) => ({ ...file, ...cutPatch(file.patch) })) }
  }
  if (ref.kind === "gitlab") {
    const { header, stats } = await gitlabHeader(ref, api)
    return { header, files: await gitlabFiles(ref, stats, api) }
  }
  const header = await githubHeader(ref, api)
  return { header, files: await githubFiles(ref, api) }
}

/** The changed files of a pull request with their patches, and the commit they belong to. */
export async function readFiles(context: Context, url: string): Promise<{ head: string; base: string; files: LoadedFile[]; omitted: number }> {
  const { header, files } = await load(context, parsePr(url))
  return { head: header.head, base: header.base, files, omitted: Math.max(0, header.fileCount - files.length) }
}

export async function readReview(context: Context, url: string): Promise<Review> {
  const ref = parsePr(url)
  const { header, files } = await load(context, ref)
  keep(cacheKey(context, ref, header.head), files)
  const { succeeded, ...shown } = header
  return {
    ...shown,
    files: files.map(({ patch, cut, note, ...file }) => file),
    omitted: Math.max(0, header.fileCount - files.length),
  }
}

export async function readDiff(context: Context, url: string, path: string, head: string): Promise<FileDiff> {
  const ref = parsePr(url)
  let files = loaded.get(cacheKey(context, ref, head))
  if (!files) {
    const fresh = await load(context, ref)
    if (fresh.header.head !== head) throw new Error(CHANGED)
    keep(cacheKey(context, ref, head), (files = fresh.files))
  }
  const file = files.find((f) => f.path === path)
  if (!file) throw new Error(`${path} is not among the changed files.`)
  return { patch: file.patch, cut: file.cut, note: file.note }
}

export async function readHeader(context: Context, url: string): Promise<Header> {
  const ref = parsePr(url)
  const api = apiOf(context, ref)
  if (ref.kind === "gitlab") return (await gitlabHeader(ref, api)).header
  return ref.kind === "gitea" ? gitea.header(ref, api, NAMES[kindOf(context, ref)]) : githubHeader(ref, api)
}

/**
 * `ready` is asked with what the host has just said, right before the merge call, and throws to leave the pull request alone.
 * Without a `method` the first the repository allows is taken, as the review window offers it.
 */
export async function mergeRequest(context: Context, url: string, input: { sha: string; method?: MergeMethod }, ready?: (header: Header) => Promise<void>): Promise<void> {
  const ref = parsePr(url)
  const api = apiOf(context, ref)
  const name = NAMES[kindOf(context, ref)]
  const now = await readHeader(context, url)
  if (now.state !== "OPEN") throw new Error(`It is already ${now.state.toLowerCase()}.`)
  if (!input.sha || now.head !== input.sha) throw new Error(CHANGED)
  if (now.blocked) throw new Error(now.blocked)
  const method = input.method ?? now.methods[0]!.id
  if (!now.methods.some((m) => m.id === method)) throw new Error("The repository does not allow this merge method.")
  await ready?.(now)
  try {
    if (ref.kind === "gitlab") await api.rest("PUT", `${mrPath(ref)}/merge`, { sha: input.sha, squash: method === "squash" })
    else if (ref.kind === "gitea") await gitea.merge(ref, { sha: input.sha, method }, api, name)
    else await api.rest("PUT", `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/merge`, { sha: input.sha, merge_method: method })
  } catch (error) {
    // Gitea and Forgejo also answer 409 when the merge itself fails, and then say why.
    if (error instanceof ForgeError && error.status === 409 && (ref.kind !== "gitea" || /head out of date/i.test(error.message))) throw new Error(CHANGED)
    throw error
  }
}
