import type { BranchHead } from "../rules.js"
import { checkState } from "../pr-watcher.js"
import { apiFor, kindOf, repoOf, type Context } from "../forge.js"
import { ForgeError, type ForgeApi } from "./http.js"
import { family, NAMES } from "./instance.js"
import type { PrRef } from "../github.js"

/** What rules watch on a git host: new issues, who may write to the repository, and the checks of a branch's newest commit. */

type Raw = Record<string, any>

export type Issue = {
  number: number
  title: string
  body: string
  url: string
  author: string
  authorID?: number
  /** The host says the author owns the repository, so there is nothing to ask. */
  owner?: boolean
  createdAt: number
  labels: string[]
}

export type RuleSource = {
  /** "owner/name on host". */
  name: string
  /** Open issues, the newest first, created at `since` or later, with `label` when one is given. */
  issues(since: number, label?: string): Promise<Issue[]>
  canWrite(issue: Issue): Promise<boolean>
  head(branch?: string): Promise<BranchHead>
}

const PAGE = 50
const PAGES = 2

async function pages(api: ForgeApi, path: string, size: string, done: (rows: Raw[]) => boolean, most: number): Promise<Raw[]> {
  const found: Raw[] = []
  for (let page = 1; page <= most; page++) {
    const rows = await api.rest("GET", `${path}&${size}=${PAGE}&page=${page}`)
    if (!Array.isArray(rows)) throw new Error("The host did not answer with a list.")
    found.push(...rows)
    if (rows.length < PAGE || done(rows)) break
  }
  return found
}

const older = (since: number) => (rows: Raw[]) => Date.parse(rows.at(-1)?.created_at) < since
const named = (labels: unknown[] | undefined) => (labels ?? []).map((label) => (typeof label === "string" ? label : String((label as Raw).name ?? "")))

const issueOf = (row: Raw, more: Pick<Issue, "number" | "body" | "url" | "author"> & Partial<Issue>): Issue => ({
  title: String(row.title ?? ""),
  createdAt: Date.parse(row.created_at),
  labels: named(row.labels),
  ...more,
})

/** The host refuses to say who may write, and the answer is not a guess. */
async function permission(api: ForgeApi, path: string, author: string, needs: string) {
  try {
    const answer = await api.rest("GET", `${path}/collaborators/${encodeURIComponent(author)}/permission`)
    return ["owner", "admin", "write"].includes(answer?.permission)
  } catch (error) {
    if (error instanceof ForgeError && error.status === 404) return false
    if (error instanceof ForgeError && error.status === 403 && !/rate limiting/.test(error.message))
      throw new Error(`Cannot check whether ${author} may write to the repository: the board's account needs ${needs} access to it.`)
    throw error
  }
}

function github(api: ForgeApi, path: string) {
  const COMMIT = `... on Commit{ oid messageHeadline url statusCheckRollup{ contexts(first:100, after:$after){ pageInfo{ hasNextPage endCursor }
    nodes{ __typename ... on CheckRun{ name status conclusion completedAt } ... on StatusContext{ context state createdAt } } } } }`
  const [owner, repo] = path.split("/")
  return {
    async issues(since: number, label?: string) {
      // The host takes a list of labels separated by commas, so a name with one is only matched here.
      const filter = label && !label.includes(",") ? `&labels=${encodeURIComponent(label)}` : ""
      const rows = await pages(api, `repos/${path}/issues?state=open&sort=created&direction=desc&since=${new Date(since).toISOString()}${filter}`, "per_page", older(since), PAGES)
      return rows
        .filter((row) => !row.pull_request)
        .map((row) => issueOf(row, { number: row.number, body: row.body ?? "", url: row.html_url, author: row.user?.login ?? "unknown", owner: row.author_association === "OWNER" }))
    },
    canWrite: (issue: Issue) => (issue.owner ? Promise.resolve(true) : permission(api, `repos/${path}`, issue.author, "write")),
    async head(branch?: string): Promise<BranchHead> {
      const select = branch ? `ref(qualifiedName:$ref){ name target{ ${COMMIT} } }` : `defaultBranchRef{ name target{ ${COMMIT} } }`
      const query = `query($owner:String!,$name:String!,$after:String${branch ? ",$ref:String!" : ""}){ repository(owner:$owner,name:$name){ ${select} } }`
      const contexts: Raw[] = []
      let found: Raw | undefined
      for (let after: string | null = null, page = 0; page < 10; page++) {
        const json: Raw = await api.graphql(query, { owner, name: repo, after, ...(branch ? { ref: `refs/heads/${branch}` } : {}) })
        const ref: Raw | null = json.data?.repository?.[branch ? "ref" : "defaultBranchRef"]
        if (!ref?.target?.oid) throw new Error(branch ? `There is no branch "${branch}" in ${path}.` : `${path} has no commit yet.`)
        found = ref
        const list: Raw | undefined = ref.target.statusCheckRollup?.contexts
        contexts.push(...(list?.nodes ?? []))
        if (!list?.pageInfo?.hasNextPage) break
        after = list.pageInfo.endCursor
      }
      const commit = found!.target
      const failing: BranchHead["failing"] = []
      let unsettled = false
      for (const item of contexts) {
        const state = item.conclusion === "CANCELLED" ? "pending" : checkState(item)
        if (state === "pending" || state === "approval") unsettled = true
        if (state === "fail") failing.push({ name: String(item.name ?? item.context ?? "unnamed check"), at: Date.parse(item.completedAt ?? item.createdAt) || undefined })
      }
      return { branch: found!.name, commit: commit.oid, title: commit.messageHeadline ?? "", url: commit.url, failing, unsettled }
    },
  }
}

const RUNNING = ["created", "waiting_for_resource", "preparing", "pending", "running", "scheduled", "canceling", "canceled"]

function gitlab(api: ForgeApi, path: string) {
  const project = `projects/${encodeURIComponent(path)}`
  return {
    async issues(since: number) {
      // The host's label filter minds case, so labels are only compared here.
      const rows = await pages(api, `${project}/issues?state=opened&order_by=created_at&sort=desc&created_after=${new Date(since).toISOString()}`, "per_page", older(since), PAGES)
      return rows.map((row) => issueOf(row, { number: row.iid, body: row.description ?? "", url: row.web_url, author: row.author?.username ?? "unknown", authorID: row.author?.id }))
    },
    async canWrite(issue: Issue) {
      try {
        // 30 is Developer, the first level that may push.
        return (await api.rest("GET", `${project}/members/all/${issue.authorID}`))?.access_level >= 30
      } catch (error) {
        if (error instanceof ForgeError && error.status === 404) return false
        throw error
      }
    },
    async head(branch?: string): Promise<BranchHead> {
      const name = branch ?? String((await api.rest("GET", project)).default_branch ?? "")
      const commit = (await api.rest("GET", `${project}/repository/branches/${encodeURIComponent(name)}`)).commit
      const rows = await pages(api, `${project}/repository/commits/${commit.id}/statuses?ref=${encodeURIComponent(name)}`, "per_page", () => false, 5)
      return {
        branch: name,
        commit: commit.id,
        title: commit.title ?? "",
        url: commit.web_url,
        failing: rows.filter((row) => row.status === "failed" && !row.allow_failure).map((row) => ({ name: String(row.name ?? "unnamed job"), at: Date.parse(row.finished_at ?? row.created_at) || undefined })),
        unsettled: rows.some((row) => RUNNING.includes(row.status)),
      }
    },
  }
}

function gitea(api: ForgeApi, path: string) {
  const repo = `repos/${path}`
  return {
    async issues(since: number, label?: string) {
      // A label the repository does not have is dropped from the filter by the host, so the names are compared here as well.
      const filter = label && !label.includes(",") ? `&labels=${encodeURIComponent(label)}` : ""
      const rows = await pages(api, `${repo}/issues?state=open&type=issues&since=${new Date(since).toISOString()}${filter}`, "limit", older(since), PAGES)
      return rows.filter((row) => !row.pull_request).map((row) => issueOf(row, { number: row.number, body: row.body ?? "", url: row.html_url, author: row.user?.login ?? "unknown" }))
    },
    canWrite(issue: Issue) {
      if (issue.author.toLowerCase() === path.split("/")[0]!.toLowerCase()) return Promise.resolve(true)
      // Only an admin of the repository may ask about someone else.
      return permission(api, repo, issue.author, "admin")
    },
    async head(branch?: string): Promise<BranchHead> {
      const name = branch ?? String((await api.rest("GET", repo)).default_branch ?? "")
      const commit = (await api.rest("GET", `${repo}/branches/${name.split("/").map(encodeURIComponent).join("/")}`)).commit
      const combined = await api.rest("GET", `${repo}/commits/${commit.id}/status?limit=${PAGE}`)
      const latest = new Map<string, Raw>()
      for (const row of ((combined?.statuses ?? []) as Raw[]).toSorted((a, b) => a.id - b.id)) latest.set(String(row.context || "unnamed check"), row)
      const failing: BranchHead["failing"] = []
      let unsettled = false
      for (const [context, row] of latest) {
        const status = row.status ?? row.state
        if (status === "pending" || /cancel/i.test(row.description ?? "")) unsettled = true
        else if (status === "failure" || status === "error") failing.push({ name: context, at: Date.parse(row.updated_at ?? row.created_at) || undefined })
      }
      return { branch: name, commit: commit.id, title: String(commit.message ?? "").split("\n")[0]!, url: commit.url, failing, unsettled }
    },
  }
}

/** Whether `login` may write to the repository of a pull request. Rejects when the host does not tell this account. */
export async function mayWrite(forge: Context, ref: PrRef, login: string): Promise<boolean> {
  const path = `${ref.owner}/${ref.repo}`
  const api = apiFor(forge, ref.kind, ref.host)
  if (ref.kind === "gitlab") {
    const rows = (await api.rest("GET", `projects/${encodeURIComponent(path)}/members/all?query=${encodeURIComponent(login)}&per_page=${PAGE}`)) as Raw[]
    // 30 is Developer, the first level that may push.
    return (rows.find((row) => row.username === login)?.access_level ?? 0) >= 30
  }
  if (login.toLowerCase() === ref.owner.toLowerCase()) return true
  // Gitea lets only an admin of the repository ask about someone else.
  return permission(api, `repos/${path}`, login, ref.kind === "gitea" ? "admin" : "write")
}

/** What the rules of a project read, for the repository its folder's pull requests go to. */
export async function ruleSource(forge: Context, directory: string, gitlabHosts?: string[]): Promise<RuleSource> {
  const { kind: found, host, path } = await repoOf(forge, directory, gitlabHosts)
  const kind = kindOf(forge, { kind: found, host })
  const api = apiFor(forge, kind, host)
  const calls = family(kind) === "gitea" ? gitea(api, path) : kind === "gitlab" ? gitlab(api, path) : github(api, path)
  return { name: `${path} on ${NAMES[kind]} (${host})`, ...calls }
}
