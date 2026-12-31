import { execFile } from "node:child_process"
import { AccountStore } from "./forge/accounts.js"
import { createForgeApi, NotSignedInError, type ForgeApi, type Kind } from "./forge/http.js"
import { family, NAMES, normalizeInstance, normalizeSshHost } from "./forge/instance.js"
import { locate } from "./forge/locate.js"
import { chooseTarget } from "./forge/target.js"
import { authored, authoredRequest } from "./made-with.js"
import * as gitea from "./gitea.js"
import * as github from "./github.js"
import * as gitlab from "./gitlab.js"
import type { PrInfo, PrRef } from "./github.js"
import type { Mark } from "./trust.js"
import { pollPr as pollGithub, type Poll } from "./pr-watcher.js"

export type { PrInfo, PrRef }
export { boardState, describe } from "./github.js"
export { NotSignedInError }

/**
 * One front for every host. A URL says which one it is: `/pull/12` is GitHub, `/pulls/12` Gitea or Forgejo and
 * `/merge_requests/12` GitLab, so everything that has a URL needs no setting. Each call runs as an account of that host: the one the project was pinned to, else the host's
 * default (see forge/accounts.ts). A call with no account says so, in words a person can act on.
 */

export function parsePr(url: string): PrRef {
  if (/\/merge_requests\/\d+/.test(url)) return gitlab.parseMr(url)
  if (/\/pulls\/\d+/.test(url)) return gitea.parsePr(url)
  return github.parsePr(url)
}

/** Where an account is added, shown with "not signed in" errors. The board and the web page both have it. */
const HINT = "Add an account for it on the board (press a), or set THE_BOARD_TOKEN_<HOST>."

export type Context = {
  accounts: AccountStore
  projectID: string | undefined
  fetch?: typeof fetch
}

/** The platform of the account in use on a host, which tells Gitea from Forgejo; else what was asked for. */
export const kindOf = (context: Context, ref: { kind: Kind; host: string }): Kind => context.accounts.resolve(context.projectID, ref.host, ref.kind)?.kind ?? ref.kind

export const apiFor = (context: Context, kind: Kind, host: string): ForgeApi => {
  // The account is looked up on every request, so one added a moment ago is used at once, and one that was refused is dropped.
  let used: { id: string; token: string; http: boolean } | undefined
  return createForgeApi({
    kind: kindOf(context, { kind, host }),
    host,
    fetch: context.fetch,
    hint: HINT,
    token: async () => {
      const account = context.accounts.resolve(context.projectID, host, kind)
      used = account ? { id: account.id, token: account.token, http: account.http } : undefined
      return account?.token
    },
    http: () => used?.http === true,
    rejected: () => used && context.accounts.reject(used.id, used.token),
    redact: (body) => context.accounts.redact(body),
  })
}

const onGitlab = (ref: PrRef) => ref.kind === "gitlab"
const onGitea = (ref: PrRef) => ref.kind === "gitea"
export const apiOf = (context: Context, ref: PrRef) => apiFor(context, ref.kind, ref.host)

export const prInfo = (context: Context, url: string): Promise<PrInfo> => {
  const ref = parsePr(url)
  if (onGitea(ref)) return gitea.prInfo(ref, apiOf(context, ref))
  return onGitlab(ref) ? gitlab.mrInfo(ref, apiOf(context, ref)) : github.prInfo(ref, apiOf(context, ref))
}

export const pollPr = (context: Context, ref: PrRef): Promise<Poll> => {
  if (onGitea(ref)) return gitea.pollPr(ref, apiOf(context, ref))
  return onGitlab(ref) ? gitlab.pollMr(ref, apiOf(context, ref)) : pollGithub(ref, apiOf(context, ref))
}

const logins = new Map<string, Promise<string>>()

/** The account the agents write with on that host, so what it wrote is not reported back as news. Asked once per account and token. */
export const login = async (context: Context, ref: PrRef): Promise<string> => {
  const account = context.accounts.resolve(context.projectID, ref.host, ref.kind)
  if (!account) throw new NotSignedInError(`Not signed in to ${ref.host}. ${HINT}`, ref.host)
  if (account.login) return account.login
  const key = `${account.id}:${account.token}`
  let found = logins.get(key)
  if (!found) {
    const who = onGitea(ref) ? gitea.whoAmI : onGitlab(ref) ? gitlab.whoAmI : github.whoAmI
    found = who(apiOf(context, ref)).then(
      (name) => (context.accounts.learnLogin(account.id, name), name),
      (error) => (logins.delete(key), Promise.reject(error)),
    )
    logins.set(key, found)
  }
  return found
}

/** Asks the host who a token belongs to. Used to verify a token when an account is added. Throws when the host refuses it. */
export async function verifyToken(kind: Kind, host: string, token: string, fetcher?: typeof fetch, http = false): Promise<string> {
  const api = createForgeApi({ kind, host, token: async () => token, fetch: fetcher, hint: "Check the token.", http: () => http })
  if (family(kind) === "gitea") return gitea.whoAmI(api)
  return kind === "gitlab" ? gitlab.whoAmI(api) : github.whoAmI(api)
}

/**
 * Verifies a token with its host and saves the account under the login the host reports. A host that was picked as Gitea or
 * Forgejo is saved as whichever it says it is, asked without the token.
 */
export async function addAccount(accounts: AccountStore, input: { kind: Kind; host: string; token: string; http?: boolean; sshHost?: string }, fetcher?: typeof fetch) {
  const http = input.http === true
  // Everything that can be wrong with the input is found before the token is sent anywhere.
  const host = normalizeInstance(input.host, input.kind, http)
  const sshHost = input.sshHost === undefined ? undefined : normalizeSshHost(input.sshHost)
  const token = input.token.trim()
  const kind = family(input.kind) === "gitea" ? ((await gitea.detect(host, http, fetcher)) ?? input.kind) : input.kind
  const login = await verifyToken(kind, host, token, fetcher, http)
  return { id: accounts.add({ kind, host, login, token, http, sshHost }), login }
}

export const conversations = (context: Context, url: string, all: boolean, mark?: Mark) => {
  const ref = parsePr(url)
  if (onGitea(ref)) return gitea.conversations(ref, all, apiOf(context, ref), mark)
  return onGitlab(ref) ? gitlab.conversationsMr(ref, all, apiOf(context, ref), mark) : github.conversations(ref, all, apiOf(context, ref), mark)
}

export const replyToThread = (context: Context, url: string, thread: string, body: string, resolve: boolean): Promise<{ link: string; resolved: boolean; note?: string }> => {
  const ref = parsePr(url)
  if (onGitea(ref)) return gitea.replyToThread(ref, thread, body, resolve, apiOf(context, ref), NAMES[kindOf(context, ref)])
  return onGitlab(ref) ? gitlab.replyToDiscussion(ref, thread, body, resolve, apiOf(context, ref)) : github.replyToThread(thread, body, resolve, apiOf(context, ref))
}

/** `plain` is for a comment the board makes by itself. */
export const commentOnPr = async (context: Context, url: string, text: string, plain = false) => {
  const ref = parsePr(url)
  const body = plain ? text : await authored(text)
  if (onGitea(ref)) return gitea.commentOnPr(ref, body, apiOf(context, ref))
  return onGitlab(ref) ? gitlab.commentOnMr(ref, body, apiOf(context, ref)) : github.commentOnPr(ref, body, apiOf(context, ref))
}

export const viewPr = (context: Context, url: string, files: boolean, mark?: Mark) => {
  const ref = parsePr(url)
  if (onGitea(ref)) return gitea.viewPr(ref, files, apiOf(context, ref), mark)
  return onGitlab(ref) ? gitlab.viewMr(ref, files, apiOf(context, ref), mark) : github.viewPr(ref, files, apiOf(context, ref), mark)
}

export const editPr = async (context: Context, url: string, change: { title?: string; body?: string }) => {
  const ref = parsePr(url)
  const input = change.body === undefined ? change : { ...change, body: await authoredRequest(change.body) }
  if (onGitea(ref)) return gitea.editPr(ref, input, apiOf(context, ref))
  return onGitlab(ref) ? gitlab.editMr(ref, input, apiOf(context, ref)) : github.editPr(ref, input, apiOf(context, ref))
}

export const closePr = async (context: Context, url: string, text?: string) => {
  const ref = parsePr(url)
  const comment = text === undefined ? undefined : await authored(text)
  if (onGitea(ref)) return gitea.closePr(ref, comment, apiOf(context, ref))
  return onGitlab(ref) ? gitlab.closeMr(ref, comment, apiOf(context, ref)) : github.closePr(ref, comment, apiOf(context, ref))
}

/** The host of a git remote url: `https://host/o/r.git`, `git@host:o/r.git` or `ssh://git@host:22/o/r.git`. */
export function remoteHost(remote: string) {
  const text = remote.trim()
  const url = text.match(/^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)/i)
  if (url) return url[1].toLowerCase()
  const scp = text.match(/^(?:[^@/]+@)?([^:/]+):/)
  return scp ? scp[1].toLowerCase() : undefined
}

/** GitLab when the host says so or is listed as one (a self-hosted one rarely has "gitlab" in its name), else GitHub. */
export function forgeOf(host: string | undefined, gitlabHosts: string[] = []): Kind {
  if (!host) return "github"
  const name = host.toLowerCase()
  return name.includes("gitlab") || gitlabHosts.some((h) => h.toLowerCase() === name) ? "gitlab" : "github"
}

/** The platform a host's name gives away, without asking it. */
export function staticKind(host: string, gitlabHosts: string[] = []): Kind | undefined {
  const name = host.toLowerCase()
  if (name === "github.com" || name.endsWith(".ghe.com")) return "github"
  if (name === "codeberg.org") return "forgejo"
  if (name === "gitea.com") return "gitea"
  return forgeOf(name, gitlabHosts) === "gitlab" ? "gitlab" : undefined
}

const detected = new Map<string, { until: number; found: Promise<Kind | undefined> }>()
const ASK_AGAIN_MS = 10 * 60 * 1000

/** Asks an unknown host, without a token, whether it is Gitea or Forgejo. The board reads this often, so the answer is kept: a "neither" for ten minutes. */
export function detectHost(host: string, fetcher?: typeof fetch): Promise<Kind | undefined> {
  if (fetcher) return gitea.detect(host, false, fetcher)
  const kept = detected.get(host)
  if (kept && kept.until > Date.now()) return kept.found
  const entry = { until: Infinity, found: gitea.detect(host) }
  detected.set(host, entry)
  void entry.found.then((kind) => void (kind || (entry.until = Date.now() + ASK_AGAIN_MS)))
  return entry.found
}

/** The URL of a folder's origin remote, or undefined when it has none or is not a repository. */
export const gitOrigin = (cwd: string) => git(cwd, ["remote", "get-url", "origin"])

const git = (cwd: string, args: string[]) =>
  new Promise<string | undefined>((resolve) => execFile("git", args, { cwd, timeout: 10_000, windowsHide: true }, (error, stdout) => resolve(error ? undefined : stdout.toString().trim() || undefined)))

/** Every remote of a folder with its url. */
async function remotesOf(cwd: string): Promise<Record<string, string>> {
  const names = ((await git(cwd, ["remote"])) ?? "").split("\n").map((n) => n.trim()).filter(Boolean)
  const found: Record<string, string> = {}
  for (const name of names) {
    const url = await git(cwd, ["remote", "get-url", name])
    if (url) found[name] = url
  }
  return found
}

/** The repository a folder's pull requests go to (see forge/target.ts), with the platform of its host. */
export async function repoOf(context: Context, cwd: string, gitlabHosts: string[] = []): Promise<{ kind: Kind; host: string; path: string; remote: string }> {
  const remotes = await remotesOf(cwd)
  const instances = context.accounts.instances()
  const { target } = chooseTarget({ remotes, branch: undefined, place: (url) => locate(url, instances) })
  const at = locate(remotes[target.remote!] ?? "", instances)
  if (at?.ambiguous) throw new Error(`The remote on ${at.host} could belong to ${at.ambiguous.join(" or ")}: set the SSH host of the right account on the board.`)
  const kind = at?.kind ?? staticKind(target.host, gitlabHosts) ?? (await detectHost(target.host, context.fetch)) ?? "github"
  return { kind, host: target.host, path: target.path, remote: target.remote! }
}

/** The result of opening a request: its address, and what the board chose that the caller should know. */
export type Opened = { url: string; notes: string[] }

export async function createPr(
  context: Context,
  request: { title: string; body: string; base?: string; head?: string; draft?: boolean; repo?: string },
  cwd: string,
  gitlabHosts: string[] = [],
): Promise<Opened> {
  const input = { ...request, body: await authoredRequest(request.body) }
  const remotes = await remotesOf(cwd)
  // The head is the branch asked for, else the one the folder is on. "owner:branch" names a branch of a fork and is passed through.
  const asked = input.head?.trim()
  const branch = asked || (await git(cwd, ["branch", "--show-current"]))
  const plain = branch && !branch.includes(":") ? branch : undefined
  const tracking = plain ? await git(cwd, ["config", `branch.${plain}.remote`]) : undefined
  const pushedTo: string[] = []
  if (plain) for (const name of Object.keys(remotes)) if (await git(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/${name}/${plain}`])) pushedTo.push(name)
  const instances = context.accounts.instances()
  const chosen = chooseTarget({ remotes, branch: plain, tracking, pushedTo, repo: input.repo, place: (url) => locate(url, instances) })
  const used = chosen.target.remote ?? Object.keys(remotes).find((name) => locate(remotes[name], instances)?.host === chosen.target.host)
  const at = locate(remotes[used ?? ""] ?? "", instances)
  if (at?.ambiguous) throw new Error(`The remote on ${at.host} could belong to ${at.ambiguous.join(" or ")}: set the SSH host of the right account on the board.`)
  let { host, path } = chosen.target
  let kind = at?.kind ?? staticKind(host, gitlabHosts)
  if (!kind) {
    // No account and no telling name. A port or a sub-path of a web remote is part of the address to ask.
    const parts = path.split("/")
    const web = at?.authority ?? host
    const tries: [string, string][] = [...(parts.length > 2 ? [[`${web}/${parts.slice(0, -2).join("/")}`, parts.slice(-2).join("/")] as [string, string]] : []), [web, path]]
    for (const [instance, rest] of tries) {
      kind = await detectHost(instance, context.fetch)
      if (kind) {
        ;[host, path] = [instance, rest]
        break
      }
    }
  }
  kind ??= "github"
  const api = apiFor(context, kind, host)
  const head = branch?.includes(":") ? branch : chosen.head?.owner ? `${chosen.head.owner}:${chosen.head.branch}` : chosen.head?.branch
  const where = { path, branch: head }
  if (family(kind) === "gitea") {
    const web = `${context.accounts.resolve(context.projectID, host, kind)?.http ? "http" : "https"}://${host}`
    return { url: await gitea.createPr({ ...input, head: undefined }, where, api, web), notes: chosen.notes }
  }
  if (kind !== "gitlab") return { url: await github.createPr({ ...input, head: undefined }, where, api), notes: chosen.notes }
  // GitLab has no "owner:branch": the request is made on the fork, so its whole path is needed. A fork that was only named keeps the project's name.
  const [owner, named] = asked?.includes(":") ? asked.split(":") : []
  const mr = named ? { branch: named, from: `${owner}/${path.split("/").at(-1)}` } : { branch: chosen.head?.branch, from: chosen.from }
  return { url: await gitlab.createMr({ ...input, head: undefined }, { path, ...mr }, api), notes: chosen.notes }
}
