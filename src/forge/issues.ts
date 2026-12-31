import { apiFor, kindOf, repoOf, type Context } from "../forge.js"
import { NotTold, ruleSource } from "./events.js"
import { ForgeError, type ForgeApi, type Kind } from "./http.js"
import { family, NAMES } from "./instance.js"

/**
 * The open issues and pull requests of a project's repository, and what the board does to them. Text a person or an agent
 * writes is passed on as given: the caller signs what an agent wrote (see made-with.ts).
 */

type Raw = Record<string, any>

export type On = "issue" | "pr"

export type Item = {
  number: number
  title: string
  labels: string[]
  author: string
  authorID?: number
  /** The host says the author owns the repository. */
  owner?: boolean
  createdAt: number
  /** When it was last changed, when the host says. */
  updatedAt?: number
  url: string
  draft?: boolean
  branch?: string
  /** The commit a pull request is at. */
  head?: string
  base?: string
  /** A pull request from another repository: its branch cannot be pushed to from here. */
  fork?: boolean
}

export type Comment = { author: string; body: string; createdAt: number }
export type Detail = Item & { body: string; state: "open" | "closed" | "merged"; comments: Comment[] }
export type LineComment = { path: string; line: number; body: string }

export type Repo = {
  kind: Kind
  host: string
  path: string
  remote: string
  /** "owner/name on GitHub (github.com)". */
  name: string
  /** The open ones. `cut` is called when there are more than LISTED. */
  list(on: On, cut?: () => void): Promise<Item[]>
  read(on: On, number: number): Promise<Detail>
  /** The head commit of a pull request now. */
  head(number: number): Promise<string>
  /**
   * Whether a branch of this repository is at `commit`, which takes write access to do. What a pull request says of its own
   * origin does not show that: on Gitea and Forgejo one pushed to `refs/for/` by a reader names this repository.
   */
  holds(branch: string, commit: string): Promise<boolean>
  /** A branch of this repository, without a name the default one: its commit, and whether the host protects it. */
  branch(name?: string): Promise<{ name: string; sha: string; protected: boolean }>
  /** The ref a pull request's head can be fetched as. */
  headRef(number: number): string
  /** Undefined when the host does not tell this account. Throws when it could not be asked. */
  canWrite(item: Item): Promise<boolean | undefined>
  /** Whether the board's account may push to the repository. */
  pushes(): Promise<boolean | undefined>
  comment(on: On, number: number, body: string): Promise<string>
  create(title: string, body: string): Promise<{ number: number; url: string }>
  close(on: On, number: number): Promise<void>
  /** The text of everything said on it, for finding what the board has already posted. */
  said(on: On, number: number): Promise<{ body: string; url: string; commit?: string }[]>
  /** The issue made since then with `marker` in its text, for one the board may have made before it was cut off. */
  made(marker: string, since: number): Promise<{ number: number; url: string } | undefined>
  /** Whether people without access can read its issues. True when the host does not say. */
  isPublic(): Promise<boolean>
  /** A review of type comment, with comments on changed lines. Never an approval or a request for changes. */
  review(number: number, head: string, body: string, lines: (LineComment & { marker: string })[]): Promise<string>
}

/** How many open issues, and open pull requests, a list holds at most. */
export const LISTED = 1000
/** More pages than any thread a host keeps has. */
const PAGES = 200

/**
 * The rows of a list, page after page to its end. `keep` says which rows count. With `cut` the list ends at LISTED of them,
 * and `cut` is called when there are more.
 */
async function all(api: ForgeApi, path: string, size: "per_page" | "limit", { keep = () => true, cut }: { keep?: (row: Raw) => boolean; cut?: () => void } = {}): Promise<Raw[]> {
  // Gitea and Forgejo give 50 at most.
  const asked = size === "limit" ? 50 : 100
  const found: Raw[] = []
  const seen = new Set<unknown>()
  for (let page = 1; page <= PAGES; page++) {
    const rows = await api.rest("GET", `${path}${path.includes("?") ? "&" : "?"}${size}=${asked}&page=${page}`)
    if (!Array.isArray(rows)) throw new Error("The host did not answer with a list.")
    // Gitea answers with all the comments of an issue at once, and again when asked for the next page.
    const fresh = (rows as Raw[]).filter((row) => row.id === undefined || !seen.has(row.id))
    for (const row of fresh) seen.add(row.id)
    found.push(...fresh.filter(keep))
    if (cut && found.length > LISTED) break
    if (rows.length !== asked || !fresh.length) return found
  }
  if (!cut) throw new Error("The list on the host is too long to read to its end.")
  cut()
  return found.slice(0, LISTED)
}

const names = (labels: unknown[] | undefined) => (labels ?? []).map((label) => (typeof label === "string" ? label : String((label as Raw).name ?? "")))
const time = (value: unknown) => Date.parse(String(value)) || 0

type Calls = Omit<Repo, "kind" | "host" | "path" | "remote" | "name" | "canWrite">

/** GitHub, Gitea and Forgejo answer alike. `web` is the address pull request URLs are built on. */
function githubLike(api: ForgeApi, path: string, gitea: boolean, web: string): Calls {
  const repo = `repos/${path}`
  const size = gitea ? "limit" : "per_page"
  const item = (row: Raw, on: On): Item => ({
    number: row.number,
    title: String(row.title ?? ""),
    labels: names(row.labels),
    author: row.user?.login ?? "unknown",
    ...(row.author_association === "OWNER" || row.user?.login?.toLowerCase() === path.split("/")[0]!.toLowerCase() ? { owner: true } : {}),
    createdAt: time(row.created_at),
    ...(row.updated_at ? { updatedAt: time(row.updated_at) } : {}),
    url: on === "issue" ? row.html_url : `${web}/${path}/${gitea ? "pulls" : "pull"}/${row.number}`,
    ...(on === "pr"
      ? { draft: Boolean(row.draft), branch: row.head?.ref, head: row.head?.sha, base: row.base?.ref, fork: row.head?.repo?.full_name?.toLowerCase() !== path.toLowerCase() }
      : {}),
  })
  const said = async (number: number) => (await all(api, `${repo}/issues/${number}/comments`, size)).map((row) => ({ author: row.user?.login ?? "unknown", body: row.body ?? "", createdAt: time(row.created_at), url: String(row.html_url ?? "") }))
  const comment = async (number: number, body: string) => String((await api.rest("POST", `${repo}/issues/${number}/comments`, { body }))?.html_url ?? "")
  const tip = async (branch: string) => {
    const row = await api.rest("GET", `${repo}/branches/${branch.split("/").map(encodeURIComponent).join("/")}`)
    return { sha: String(row?.commit?.sha ?? row?.commit?.id ?? ""), protected: !!row?.protected }
  }
  return {
    async pushes() {
      return (await api.rest("GET", repo)).permissions?.push
    },
    async list(on, cut = () => {}) {
      const rows = await all(api, on === "issue" ? `${repo}/issues?state=open${gitea ? "&type=issues" : ""}` : `${repo}/pulls?state=open`, size, { keep: (row) => on === "pr" || !row.pull_request, cut })
      return rows.map((row) => item(row, on))
    },
    async read(on, number) {
      const row = await api.rest("GET", `${repo}/${on === "issue" ? "issues" : "pulls"}/${number}`)
      if (on === "issue" && row.pull_request) throw new Error(`#${number} is a pull request.`)
      return { ...item(row, on), body: row.body ?? "", state: row.merged ? "merged" : row.state === "closed" ? "closed" : "open", comments: (await said(number)).map(({ url, ...rest }) => rest) }
    },
    async head(number) {
      return String((await api.rest("GET", `${repo}/pulls/${number}`)).head.sha)
    },
    async holds(branch, commit) {
      return !!commit && (await tip(branch)).sha === commit
    },
    async branch(name) {
      const found = name ?? String((await api.rest("GET", repo)).default_branch ?? "")
      return { name: found, ...(await tip(found)) }
    },
    headRef: (number) => `refs/pull/${number}/head`,
    comment: (_, number, body) => comment(number, body),
    async create(title, body) {
      const made = await api.rest("POST", `${repo}/issues`, { title, body })
      return { number: made.number, url: made.html_url }
    },
    async close(on, number) {
      await api.rest("PATCH", `${repo}/${on === "issue" ? "issues" : "pulls"}/${number}`, { state: "closed" })
    },
    async made(marker, since) {
      const rows = await all(api, `${repo}/issues?state=all${gitea ? "&type=issues" : ""}&since=${new Date(since).toISOString()}`, size)
      const found = rows.find((row) => !row.pull_request && String(row.body ?? "").includes(marker))
      return found && { number: found.number, url: String(found.html_url) }
    },
    async isPublic() {
      const row = await api.rest("GET", repo)
      return !(row?.private === true || row?.internal === true)
    },
    async said(on, number) {
      const comments = await said(number)
      if (on === "issue") return comments
      const reviews = await all(api, `${repo}/pulls/${number}/reviews`, size)
      return [...comments, ...reviews.map((row) => ({ body: String(row.body ?? ""), url: String(row.html_url ?? ""), ...(row.commit_id ? { commit: String(row.commit_id) } : {}) }))]
    },
    async review(number, head, body, lines) {
      const comments = lines.map((line) => ({ path: line.path, body: `${line.body}\n${line.marker}`, ...(gitea ? { new_position: line.line } : { line: line.line, side: "RIGHT" }) }))
      const post = (given: typeof comments, text: string) => api.rest("POST", `${repo}/pulls/${number}/reviews`, { commit_id: head, event: "COMMENT", body: text, comments: given })
      let made: Raw
      try {
        made = await post(comments, body)
      } catch (error) {
        // A line the host does not count as changed refuses the whole review: the findings then go in its text.
        if (!lines.length || !(error instanceof ForgeError) || error.status !== 422) throw error
        made = await post([], `${body}\n\n${lines.map((line) => `\`${line.path}:${line.line}\`\n${line.body}`).join("\n\n")}`)
      }
      return String(made?.html_url ?? "")
    },
  }
}

function gitlab(api: ForgeApi, path: string, web: string): Calls {
  const project = `projects/${encodeURIComponent(path)}`
  const at = (on: On, number: number) => `${project}/${on === "issue" ? "issues" : "merge_requests"}/${number}`
  const item = (row: Raw, on: On): Item => ({
    number: row.iid,
    title: String(row.title ?? ""),
    labels: names(row.labels),
    author: row.author?.username ?? "unknown",
    authorID: row.author?.id,
    createdAt: time(row.created_at),
    ...(row.updated_at ? { updatedAt: time(row.updated_at) } : {}),
    url: on === "issue" ? row.web_url : `${web}/${path}/-/merge_requests/${row.iid}`,
    ...(on === "pr" ? { draft: Boolean(row.draft), branch: row.source_branch, head: row.sha, base: row.target_branch, fork: row.source_project_id !== row.target_project_id } : {}),
  })
  const link = (on: On, number: number, id: number) => `${web}/${path}/-/${on === "issue" ? "issues" : "merge_requests"}/${number}#note_${id}`
  const notes = async (on: On, number: number) => (await all(api, `${at(on, number)}/notes?sort=asc`, "per_page")).filter((row) => !row.system)
  const comment = async (on: On, number: number, body: string) => link(on, number, (await api.rest("POST", `${at(on, number)}/notes`, { body })).id)
  const tip = async (branch: string) => {
    const row = await api.rest("GET", `${project}/repository/branches/${encodeURIComponent(branch)}`)
    return { sha: String(row?.commit?.id ?? ""), protected: !!row?.protected }
  }
  return {
    async pushes() {
      const { permissions } = await api.rest("GET", project)
      if (!permissions) return undefined
      // 30 is Developer, the first level that may push.
      return Math.max(permissions.project_access?.access_level ?? 0, permissions.group_access?.access_level ?? 0) >= 30
    },
    async list(on, cut = () => {}) {
      return (await all(api, `${project}/${on === "issue" ? "issues" : "merge_requests"}?state=opened`, "per_page", { cut })).map((row) => item(row, on))
    },
    async read(on, number) {
      const row = await api.rest("GET", at(on, number))
      const comments = (await notes(on, number)).map((note) => ({ author: note.author?.username ?? "unknown", body: note.body ?? "", createdAt: time(note.created_at) }))
      return { ...item(row, on), body: row.description ?? "", state: row.state === "merged" ? "merged" : row.state === "closed" ? "closed" : "open", comments }
    },
    async head(number) {
      return String((await api.rest("GET", at("pr", number))).sha)
    },
    async holds(branch, commit) {
      return !!commit && (await tip(branch)).sha === commit
    },
    async branch(name) {
      const found = name ?? String((await api.rest("GET", project)).default_branch ?? "")
      return { name: found, ...(await tip(found)) }
    },
    headRef: (number) => `refs/merge-requests/${number}/head`,
    comment,
    async create(title, body) {
      const made = await api.rest("POST", `${project}/issues`, { title, description: body })
      return { number: made.iid, url: made.web_url }
    },
    async close(on, number) {
      await api.rest("PUT", at(on, number), { state_event: "close" })
    },
    async made(marker, since) {
      const rows = await all(api, `${project}/issues?scope=all&created_after=${new Date(since).toISOString()}`, "per_page")
      const found = rows.find((row) => String(row.description ?? "").includes(marker))
      return found && { number: found.iid, url: String(found.web_url) }
    },
    async isPublic() {
      // An internal project is read by everyone who has an account there.
      return (await api.rest("GET", project))?.visibility !== "private"
    },
    async said(on, number) {
      return (await notes(on, number)).map((note) => ({ body: String(note.body ?? ""), url: link(on, number, note.id) }))
    },
    async review(number, head, body, lines) {
      // The note with the whole message is what marks the review as posted, so it goes first.
      const posted = await notes("pr", number)
      const whole = body.split("\n").find((line) => line.startsWith("<!-- the-board:"))
      const before = whole ? posted.find((note) => String(note.body).includes(whole)) : undefined
      const url = before ? link("pr", number, before.id) : await comment("pr", number, body)
      const refs = lines.length ? (await api.rest("GET", at("pr", number))).diff_refs : undefined
      for (const line of lines) {
        if (posted.some((note) => String(note.body).includes(line.marker))) continue
        const position = { position_type: "text", base_sha: refs?.base_sha, start_sha: refs?.start_sha, head_sha: head, new_path: line.path, new_line: line.line }
        // The note above holds the finding too, so a line GitLab refuses loses nothing.
        await api.rest("POST", `${at("pr", number)}/discussions`, { body: `${line.body}\n${line.marker}`, position }).catch(() => undefined)
      }
      return url
    },
  }
}

export async function issueRepo(context: Context, directory: string, gitlabHosts?: string[]): Promise<Repo> {
  const { kind: found, host, path, remote } = await repoOf(context, directory, gitlabHosts)
  const kind = kindOf(context, { kind: found, host })
  const api = apiFor(context, kind, host)
  const web = `${context.accounts.resolve(context.projectID, host, kind)?.http ? "http" : "https"}://${host}`
  const calls = kind === "gitlab" ? gitlab(api, path, web) : githubLike(api, path, family(kind) === "gitea", web)
  return {
    kind,
    host,
    path,
    remote,
    name: `${path} on ${NAMES[kind]} (${host})`,
    ...calls,
    async canWrite(item) {
      if (item.owner) return true
      const source = await ruleSource(context, directory, gitlabHosts)
      const issue = { number: item.number, title: item.title, body: "", url: item.url, author: item.author, authorID: item.authorID, createdAt: item.createdAt, labels: item.labels }
      return source.canWrite(issue).catch((error) => {
        if (error instanceof NotTold) return undefined
        throw error
      })
    },
  }
}
