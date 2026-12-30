import { realpathSync } from "node:fs"
import { gitIn, readResult, type Result, type Update } from "./apply-update.js"
import { apiFor, kindOf, staticKind, detectHost, NotSignedInError, type Context } from "./forge.js"
import { family } from "./forge/instance.js"
import { locate } from "./forge/locate.js"
import { globalState } from "./json-store.js"
import type { RestartControl, RestartState } from "./restart.js"

/**
 * New versions of the board: the plugin's clone is compared with the branch it follows, the checks of the newest commit are
 * read from its host, and the update is handed to the restart, which waits until the server is idle.
 */

/** How often a new version is looked for, and how soon again while its checks still run. */
export const CHECK_MS = 30 * 60_000
export const AGAIN_MS = 60_000
/** A commit with CI files and no check this long after it was seen has none coming. */
export const NO_CHECKS_MS = 10 * 60_000
/** What happened in the last update is shown this long. */
const SHOWN_MS = 24 * 60 * 60_000
/** A result that still says `restarting` after this was not finished by its helper. */
const UNFINISHED_MS = 5 * 60_000

export type Checks = "passed" | "failed" | "pending" | "none" | "unknown"

export type Found =
  | { state: "none" }
  | { state: "current" }
  | { state: "blocked"; reason: string }
  | { state: "new"; from: string; to: string; title: string; behind: number; remote: string; ciFiles: boolean }

/** Looks at the plugin's clone and the branch it follows. `none` where the plugin is not a clone of its own. */
export async function checkClone(folder: string): Promise<Found> {
  const git = async (...args: string[]) => {
    const result = await gitIn(folder, ...args)
    if (!result.ok) throw new Error(result.out)
    return result.out
  }
  const top = await gitIn(folder, "rev-parse", "--show-toplevel")
  // A plugin installed inside another repository must not move that one.
  if (!top.ok || realpathSync.native(top.out) !== realpathSync.native(folder)) return { state: "none" }
  const branch = await gitIn(folder, "symbolic-ref", "--quiet", "--short", "HEAD")
  if (!branch.ok) return { state: "none" }
  const remote = await gitIn(folder, "config", `branch.${branch.out}.remote`)
  const merge = await gitIn(folder, "config", `branch.${branch.out}.merge`)
  if (!remote.ok || !merge.ok) return { state: "none" }
  await git("fetch", "--quiet", "--no-tags", remote.out, merge.out)
  const [from, to] = [await git("rev-parse", "HEAD"), await git("rev-parse", "FETCH_HEAD")]
  if (from === to || (await gitIn(folder, "merge-base", "--is-ancestor", to, from)).ok) return { state: "current" }
  if (!(await gitIn(folder, "merge-base", "--is-ancestor", from, to)).ok) return { state: "blocked", reason: "The plugin folder has commits of its own: update it by hand." }
  if (await git("status", "--porcelain")) return { state: "blocked", reason: "The plugin folder has local changes: update it by hand." }
  return {
    state: "new",
    from,
    to,
    title: await git("log", "-1", "--format=%s", to),
    behind: Number(await git("rev-list", "--count", `${from}..${to}`)),
    remote: await git("remote", "get-url", remote.out),
    ciFiles: !!(await git("ls-tree", "--name-only", to, ".github/workflows", ".gitea/workflows", ".forgejo/workflows", ".gitlab-ci.yml")),
  }
}

type Raw = Record<string, any>

/** The checks of one commit. `unknown` where no host or account can tell. */
export async function checksOf(forge: Context, remote: string, commit: string, gitlabHosts: string[] = []): Promise<Checks> {
  const at = locate(remote, forge.accounts.instances())
  if (!at || at.ambiguous) return "unknown"
  const found = at.kind ?? staticKind(at.host, gitlabHosts) ?? (await detectHost(at.host, forge.fetch))
  if (!found) return "unknown"
  const kind = kindOf(forge, { kind: found, host: at.host })
  const api = apiFor(forge, kind, at.host)
  try {
    const states: Checks[] = []
    if (kind === "gitlab") {
      const rows: Raw[] = await api.rest("GET", `projects/${encodeURIComponent(at.path)}/repository/commits/${commit}/statuses?per_page=100`)
      for (const row of rows) states.push(row.status === "success" || row.status === "skipped" || row.status === "manual" || row.allow_failure ? "passed" : row.status === "failed" || row.status === "canceled" ? "failed" : "pending")
    } else {
      if (family(kind) !== "gitea") {
        const runs: Raw[] = (await api.rest("GET", `repos/${at.path}/commits/${commit}/check-runs?per_page=100`)).check_runs ?? []
        for (const run of runs) states.push(run.status !== "completed" ? "pending" : ["success", "neutral", "skipped"].includes(run.conclusion) ? "passed" : "failed")
      }
      const statuses: Raw[] = (await api.rest("GET", `repos/${at.path}/commits/${commit}/status`))?.statuses ?? []
      for (const row of statuses) {
        const state = row.state ?? row.status
        states.push(state === "success" ? "passed" : state === "pending" ? "pending" : "failed")
      }
    }
    if (states.includes("failed")) return "failed"
    if (states.includes("pending")) return "pending"
    return states.length ? "passed" : "none"
  } catch (error) {
    if (error instanceof NotSignedInError) return "unknown"
    throw error
  }
}

export type UpdateState = {
  /** The board updates by itself. */
  auto?: true
  /** The newer version on the branch, when there is one. */
  version?: { commit: string; title: string; behind: number; checks: Exclude<Checks, "none"> }
  /** The button was pressed, and the checks are still awaited. */
  wanted?: true
  /** Why the board does not update. */
  blocked?: string
  last?: { at: number; text: string; failed?: true }
}

const short = (commit: string) => commit.slice(0, 7)

/** The restart as the board shows it, with what is known about new versions. */
export const withUpdate = (restart: RestartState, update: UpdateState | undefined): RestartState => (update ? { ...restart, update } : restart)

export function lastOf(result: Result | undefined, now: number): UpdateState["last"] {
  if (!result || now - result.at > SHOWN_MS) return undefined
  const { at, from, to, title, state, reason } = result
  if (state === "updated") return { at, text: `Updated to ${short(to)}: ${title}` }
  if (state === "restarting") return now - at < UNFINISHED_MS ? undefined : { at, text: `Updated to ${short(to)}; the check after the restart did not finish`, failed: true }
  if (state === "back") return { at, text: `Went back to ${short(from)} from ${short(to)}: ${reason}`, failed: true }
  return { at, text: `Not updated to ${short(to)}: ${reason}`, failed: true }
}

export type UpdateHost = {
  forge: Context
  gitlabHosts?: string[]
  changed(): void
}

type Deps = {
  folder: string
  resultFile: string
  /** The setting. */
  auto: () => boolean
  restart: Pick<RestartControl, "whenIdle" | "whenQuiet" | "dropQuiet" | "holding">
  check?: (folder: string) => Promise<Found>
  checks?: typeof checksOf
  now?: () => number
}

export class Updater {
  private hosts: UpdateHost[] = []
  private found: Found = { state: "none" }
  private checked: Checks = "unknown"
  /** Why the last look failed, and why a wanted update was not taken up. */
  private failure: string | undefined
  private refusal: string | undefined
  private wanted = false
  private checkedAt = 0
  private seen: Record<string, number> = {}
  private running: Promise<void> | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  private told = ""

  constructor(private deps: Deps) {}

  private now() {
    return (this.deps.now ?? Date.now)()
  }

  /** The first look is a minute after the start, so it holds up nothing. */
  attach(host: UpdateHost) {
    this.hosts.push(host)
    if (!this.timer) {
      this.checkedAt = this.now() - CHECK_MS + AGAIN_MS
      this.timer = setInterval(() => void this.tick(), 15_000)
      this.timer.unref?.()
    }
    return () => {
      this.hosts = this.hosts.filter((other) => other !== host)
      if (this.hosts.length || !this.timer) return
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  private result() {
    return readResult(this.deps.resultFile)
  }

  private shown(): Exclude<Checks, "none"> {
    if (this.checked !== "none" || this.found.state !== "new") return this.checked === "none" ? "unknown" : this.checked
    const waiting = this.found.ciFiles && this.now() - this.seen[this.found.to]! < NO_CHECKS_MS
    return waiting ? "pending" : "unknown"
  }

  state(): UpdateState | undefined {
    const last = lastOf(this.result(), this.now())
    const found = this.found
    // A look that failed is worth a line when the board should have updated by itself; the button says it itself.
    const blocked = found.state === "blocked" ? found.reason : (this.refusal ?? (this.deps.auto() ? this.failure : undefined))
    if (found.state !== "new" && !blocked && !last) return undefined
    return {
      ...(this.deps.auto() ? { auto: true as const } : {}),
      ...(found.state === "new" ? { version: { commit: short(found.to), title: found.title, behind: found.behind, checks: this.shown() } } : {}),
      ...(this.wanted ? { wanted: true as const } : {}),
      ...(blocked ? { blocked } : {}),
      ...(last ? { last } : {}),
    }
  }

  private publish() {
    const next = JSON.stringify(this.state() ?? null)
    if (next === this.told) return
    this.told = next
    for (const host of this.hosts) host.changed()
  }

  /** Looks for a new version now. One look at a time. */
  check() {
    return (this.running ??= this.look().finally(() => (this.running = undefined)))
  }

  private async look() {
    const host = this.hosts.at(-1)
    if (!host) return
    this.checkedAt = this.now()
    try {
      const found = await (this.deps.check ?? checkClone)(this.deps.folder)
      if (found.state === "new") {
        this.seen[found.to] ??= this.now()
        const checks = await (this.deps.checks ?? checksOf)(host.forge, found.remote, found.to, host.gitlabHosts)
        this.found = found
        this.checked = checks
      } else this.found = found
      this.failure = undefined
    } catch (error) {
      this.failure = `Could not look for a new version: ${error instanceof Error ? error.message : String(error)}`
    }
    this.act()
    this.publish()
  }

  private target(): Update | undefined {
    const found = this.found
    if (found.state !== "new" || this.failure) return undefined
    const checks = this.shown()
    if (checks === "pending" || checks === "failed") return undefined
    return { folder: this.deps.folder, from: found.from, to: found.to, title: found.title, result: this.deps.resultFile }
  }

  private act() {
    const target = this.target()
    if (this.found.state !== "new" || this.shown() === "failed") this.wanted = false
    if (this.wanted && target) {
      this.wanted = false
      void this.deps.restart.whenIdle(target).catch((error) => ((this.refusal = error instanceof Error ? error.message : String(error)), this.publish()))
      return
    }
    const last = this.result()
    // A version that did not work is not tried again by itself; a newer one is, and so is this one on the button.
    const refused = !!last && last.state !== "updated" && last.to === target?.to
    if (this.deps.auto() && target && !refused) this.deps.restart.whenQuiet(target)
    else this.deps.restart.dropQuiet()
  }

  /** "Update when idle": once, whatever the setting says. */
  async whenIdle() {
    this.refusal = undefined
    await this.check()
    if (this.failure) throw new Error(this.failure)
    if (this.found.state === "blocked") throw new Error(this.found.reason)
    if (this.found.state === "none") throw new Error("The board's folder is not a git clone that follows a branch.")
    if (this.found.state === "current") return { current: true }
    if (this.shown() === "failed") throw new Error(`The checks of ${short(this.found.to)} failed.`)
    const target = this.target()
    if (target) await this.deps.restart.whenIdle(target)
    else this.wanted = true
    this.publish()
    return { current: false }
  }

  cancel() {
    this.wanted = false
    this.publish()
  }

  /** The setting changed. */
  poke() {
    this.act()
    this.publish()
  }

  async tick() {
    if (this.deps.restart.holding) return
    const soon = this.found.state === "new" && this.shown() === "pending"
    if (this.now() - this.checkedAt >= (soon || this.failure ? AGAIN_MS : CHECK_MS)) await this.check()
    else this.publish()
  }
}

export const updater = (deps: Deps) => globalState("updater", () => new Updater(deps))
