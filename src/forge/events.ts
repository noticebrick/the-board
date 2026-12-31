import type { Told } from "../asks.js"
import type { BranchHead } from "../rules.js"
import { checkState } from "../pr-watcher.js"
import { apiFor, kindOf, repoOf, type Context } from "../forge.js"
import { ForgeError, type ForgeApi } from "./http.js"
import { family, NAMES } from "./instance.js"
import type { PrRef } from "../github.js"

/** What rules watch on a git host: new issues, comments and labels, who may write to the repository, and the checks of a branch's newest commit. */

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
  canWrite(who: Pick<Issue, "author" | "authorID" | "owner">): Promise<boolean>
  /**
   * The comments written since then, and the labels of `labels` (lower case) added since then to an open issue or pull
   * request that still carries them. A label whose host does not say who added it has no actor.
   */
  asked(since: number, labels: Set<string>): Promise<Told[]>
  head(branch?: string): Promise<BranchHead>
}

/** The host will not tell this account, so asking again will not help. */
export class NotTold extends Error {}

const PAGE = 50
const PAGES = 2
/** How far back one look for comments and labels reads. */
const ASKED_PAGES = 10

async function pages(api: ForgeApi, path: string, size: string, done: (rows: Raw[]) => boolean, most: number): Promise<Raw[]> {
  const found: Raw[] = []
  for (let page = 1; page <= most; page++) {
    const rows = await api.rest("GET", `${path}${path.includes("?") ? "&" : "?"}${size}=${PAGE}&page=${page}`)
    if (!Array.isArray(rows)) throw new Error("The host did not answer with a list.")
    found.push(...rows)
    if (rows.length < PAGE || done(rows)) break
  }
  return found
}

const older = (since: number) => (rows: Raw[]) => Date.parse(rows.at(-1)?.created_at) < since
const named = (labels: unknown[] | undefined) => (labels ?? []).map((label) => (typeof label === "string" ? label : String((label as Raw).name ?? "")))
/** The names among an item's labels that are looked for. */
const carried = (labels: unknown[] | undefined, wanted: Set<string>) => named(labels).filter((name) => wanted.has(name.toLowerCase()))
const numberOf = (address: unknown) => Number(String(address).match(/(\d+)\/?$/)?.[1]) || 0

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
      throw new NotTold(`Cannot check whether ${author} may write to the repository: the board's account needs ${needs} access to it.`)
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
    canWrite: (who: Pick<Issue, "author" | "owner">) => (who.owner ? Promise.resolve(true) : permission(api, `repos/${path}`, who.author, "write")),
    async asked(since: number, labels: Set<string>): Promise<Told[]> {
      const events = labels.size ? await pages(api, `repos/${path}/issues/events`, "per_page", older(since), ASKED_PAGES) : []
      const comments = await pages(api, `repos/${path}/issues/comments?sort=created&direction=desc&since=${new Date(since).toISOString()}`, "per_page", older(since), ASKED_PAGES)
      const fresh = (row: Raw) => Date.parse(row.created_at) >= since
      return [
        ...events
          .filter((row) => row.event === "labeled" && fresh(row) && row.issue?.state === "open" && carried(row.issue.labels, labels).includes(String(row.label?.name)))
          .map((row) => ({
            key: `l:${row.id}`,
            at: Date.parse(row.created_at),
            on: row.issue.pull_request ? ("pr" as const) : ("issue" as const),
            number: row.issue.number,
            url: String(row.issue.html_url),
            label: String(row.label.name),
            ...(row.actor?.login ? { actor: String(row.actor.login) } : {}),
          })),
        ...comments.filter(fresh).map((row) => ({
          key: `c:${row.id}`,
          at: Date.parse(row.created_at),
          on: /\/pull\/\d+#/.test(row.html_url) ? ("pr" as const) : ("issue" as const),
          number: numberOf(row.issue_url),
          url: String(row.html_url),
          body: String(row.body ?? ""),
          ...(row.user?.login ? { actor: String(row.user.login) } : {}),
        })),
      ]
    },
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
    async canWrite(who: Pick<Issue, "author" | "authorID">) {
      try {
        // 30 is Developer, the first level that may push.
        return (await api.rest("GET", `${project}/members/all/${who.authorID}`))?.access_level >= 30
      } catch (error) {
        if (error instanceof ForgeError && error.status === 404) return false
        if (error instanceof ForgeError && error.status === 403 && !/rate limiting/.test(error.message))
          throw new NotTold(`Cannot check whether ${who.author} may write to the repository: the board's account may not list its members.`)
        throw error
      }
    },
    async asked(since: number, labels: Set<string>): Promise<Told[]> {
      const found: Told[] = []
      const fresh = (at: unknown) => Date.parse(String(at)) >= since
      for (const [kind, on] of [["issues", "issue"], ["merge_requests", "pr"]] as const) {
        const rows = await pages(api, `${project}/${kind}?state=opened&updated_after=${new Date(since).toISOString()}&order_by=updated_at&sort=desc`, "per_page", () => false, ASKED_PAGES)
        for (const row of rows) {
          const about = { on, number: row.iid as number, url: String(row.web_url) }
          const notes = await pages(api, `${project}/${kind}/${row.iid}/notes?sort=desc&order_by=created_at`, "per_page", older(since), ASKED_PAGES)
          for (const note of notes.filter((note) => !note.system && fresh(note.created_at)))
            found.push({ ...about, key: `c:${note.id}`, at: Date.parse(note.created_at), url: `${row.web_url}#note_${note.id}`, body: String(note.body ?? ""), actor: note.author?.username, actorID: note.author?.id })
          const wanted = carried(row.labels, labels)
          if (!wanted.length) continue
          const events = await pages(api, `${project}/${kind}/${row.iid}/resource_label_events`, "per_page", () => false, ASKED_PAGES)
          for (const label of wanted) {
            const adds = events.filter((event) => event.action === "add" && String(event.label?.name).toLowerCase() === label.toLowerCase())
            for (const event of adds.filter((event) => fresh(event.created_at)))
              found.push({ ...about, key: `l:${event.id}`, at: Date.parse(event.created_at), label, ...(event.user?.username ? { actor: String(event.user.username), actorID: event.user.id } : {}) })
            if (!adds.length && fresh(row.created_at)) found.push({ ...about, key: `l:${on}:${row.iid}:${label.toLowerCase()}`, at: Date.parse(row.created_at), label })
          }
        }
      }
      return found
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
    canWrite(who: Pick<Issue, "author">) {
      if (who.author.toLowerCase() === path.split("/")[0]!.toLowerCase()) return Promise.resolve(true)
      // Only an admin of the repository may ask about someone else.
      return permission(api, repo, who.author, "admin")
    },
    async asked(since: number, labels: Set<string>): Promise<Told[]> {
      const after = new Date(since).toISOString()
      const fresh = (at: unknown) => Date.parse(String(at)) >= since
      const read = (from: string) => pages(api, from, "limit", () => false, ASKED_PAGES)
      const found: Told[] = (await read(`${repo}/issues/comments?since=${after}`))
        .filter((row) => fresh(row.created_at))
        .map((row) => ({
          key: `c:${row.id}`,
          at: Date.parse(row.created_at),
          on: row.pull_request_url ? ("pr" as const) : ("issue" as const),
          number: numberOf(row.pull_request_url || row.issue_url),
          url: String(row.html_url),
          body: String(row.body ?? ""),
          ...(row.user?.login ? { actor: String(row.user.login) } : {}),
        }))
      // Without a type the list holds pull requests too.
      for (const row of labels.size ? await read(`${repo}/issues?state=open&since=${after}`) : []) {
        const wanted = carried(row.labels, labels)
        if (!wanted.length) continue
        const about = { on: row.pull_request ? ("pr" as const) : ("issue" as const), number: row.number as number, url: String(row.html_url) }
        const timeline = await read(`${repo}/issues/${row.number}/timeline?since=${after}`).catch((error) => {
          // An older server has no timeline, so it cannot tell.
          if (error instanceof ForgeError && error.status === 404) return undefined
          throw error
        })
        for (const label of wanted) {
          // A label comment holds "1" when the label was added, and nothing when it was taken off.
          const adds = (timeline ?? []).filter((event) => event.type === "label" && event.body === "1" && String(event.label?.name).toLowerCase() === label.toLowerCase() && fresh(event.created_at))
          for (const event of adds) found.push({ ...about, key: `l:${event.id}`, at: Date.parse(event.created_at), label, ...(event.user?.login ? { actor: String(event.user.login) } : {}) })
          if (!adds.length && (!timeline || fresh(row.created_at))) found.push({ ...about, key: `l:${about.on}:${row.number}:${label.toLowerCase()}`, at: Date.parse(timeline ? row.created_at : row.updated_at), label })
        }
      }
      return found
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
