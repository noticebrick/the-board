import type { Action } from "./action-text.js"
import type { PullSettings } from "./automation-text.js"
import { NoRoom, Moved, type Actions } from "./actions.js"
import { oneLine, type NewItem } from "./activity.js"
import { login, parsePr, type Context } from "./forge.js"
import type { Item, Repo } from "./forge/issues.js"
import { globalState, JsonStore } from "./json-store.js"
import { MAX_PER_DAY, startsToday } from "./rules.js"

/**
 * What the board does with pull requests by itself. Each part is off until a person turns it on, and only a person's calls
 * change it (see guard.ts). Everything done once is written down first, so a restart does it no second time.
 */

export type Feature = "review"

const DEFAULTS: PullSettings = { review: false, post: false, perDay: 10 }
const FEATURES: Feature[] = ["review"]

export const REVIEWS = "Automatic reviews"

type Memo = {
  /** The head commit, and whether it is a draft: another value is a change. */
  key: string
  /** When `key` was first seen. */
  at: number
  seen: number
  /** By setting: since when it was weighed, and the key it had if it was there before the setting was turned on. */
  old: Partial<Record<Feature, { since: number; key?: string }>>
  /** The commit a review was started for, or given up on. */
  reviewed?: string
  starting?: { head: string; at: number }
  tries?: number
  next?: number
}

type Data = {
  settings: PullSettings
  since: Partial<Record<Feature, number>>
  /** Whether the pull requests there when a setting was turned on have been noted. */
  noted: Partial<Record<Feature, number>>
  /** By URL. */
  prs: Record<string, Memo>
  starts: number[]
  repository?: string
  problem?: string
  /** The last pull request left alone, and why. */
  passed?: string
}

const DAY = 24 * 60 * 60 * 1000
/** A memo of a pull request that has not been listed for this long is dropped. */
const FORGET_MS = 30 * DAY
const TRIES = 3
const RETRY_MS = 10 * 60_000

export class AutomationStore extends JsonStore<Data> {
  private async load(): Promise<Data> {
    const stored = await this.readRaw()
    return { ...stored, settings: { ...DEFAULTS, ...stored?.settings }, since: stored?.since ?? {}, noted: stored?.noted ?? {}, prs: stored?.prs ?? {}, starts: stored?.starts ?? [] }
  }

  read() {
    return this.exclusive(() => this.load())
  }

  change<R>(run: (data: Data) => R) {
    return this.exclusive(async () => {
      const data = await this.load()
      const result = run(data)
      await this.persist(data)
      return result
    })
  }
}

export type AutomationDeps = {
  store: AutomationStore
  actions: () => Actions
  forge: Context
  /** Whether as many started agents are at work as may be. */
  full: () => Promise<boolean>
  holding: () => boolean
  /** Whether another OpenCode server runs the board's queue: that one looks. */
  standby?: () => boolean
  record: (item: NewItem) => unknown
  changed: () => void
  /** How long a pull request's head has to stand still. */
  settleMs?: number
  pollMs?: number
  now?: () => number
}

/** The starts this process is in the middle of, for every plugin instance. */
const inFlight = () => globalState("automatic-starts", () => new Set<string>())

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export class Automation {
  private timer: ReturnType<typeof setInterval> | undefined
  private running: Promise<void> | undefined
  private due = 0
  private settleMs: number
  private pollMs: number

  constructor(
    private deps: AutomationDeps,
    private name = "automation",
  ) {
    this.settleMs = deps.settleMs ?? 3 * 60_000
    this.pollMs = deps.pollMs ?? 60_000
  }

  private now() {
    return (this.deps.now ?? Date.now)()
  }

  // Every plugin instance of a project (the main folder and each worktree) has one. Only the newest looks.
  private get started() {
    return globalState(`automations:${this.name}`, () => [] as Automation[])
  }

  start() {
    this.started.push(this)
    this.timer = setInterval(() => void this.tick(), Math.min(this.pollMs, 15_000))
    this.timer.unref?.()
  }

  stop() {
    const at = this.started.indexOf(this)
    if (at >= 0) this.started.splice(at, 1)
    clearInterval(this.timer)
  }

  /** A round that was under way when its instance was replaced starts nothing more. */
  private get lead() {
    return this.started.at(-1) === this
  }

  tick() {
    if (this.running) return this.running
    if (!this.lead || this.deps.standby?.() || this.now() < this.due) return Promise.resolve()
    this.due = this.now() + this.pollMs
    return (this.running = this.check()
      .catch(async (error) => {
        await this.deps.store.change((data) => void (data.problem = oneLine(message(error), 300)))
        this.deps.changed()
      })
      .finally(() => (this.running = undefined)))
  }

  async view() {
    const data = await this.deps.store.read()
    const { repository, problem, passed } = data
    return {
      ...data.settings,
      ...(repository ? { repository } : {}),
      ...(problem ? { problem } : {}),
      ...(passed ? { passed } : {}),
      spent: startsToday(data.starts, this.now()) >= data.settings.perDay,
    }
  }

  async save(change: Partial<PullSettings>) {
    if (change.perDay !== undefined && !(Number.isInteger(change.perDay) && change.perDay >= 1 && change.perDay <= MAX_PER_DAY))
      throw new Error(`Automatic starts a day must be a whole number from 1 to ${MAX_PER_DAY}.`)
    await this.deps.store.change((data) => {
      for (const feature of FEATURES) if (change[feature] === true && !data.settings[feature]) data.since[feature] = this.now()
      Object.assign(data.settings, change)
      delete data.problem
    })
    this.deps.changed()
    this.kick()
  }

  /** Looks now, or right after the round that is under way. */
  kick() {
    const lead = this.started.at(-1) ?? this
    void (lead.running ?? Promise.resolve()).then(() => {
      lead.due = 0
      return lead.tick()
    })
  }

  /** One round: the open pull requests are read, and what is due for them is started. */
  async check() {
    const { settings } = await this.deps.store.read()
    if (!FEATURES.some((feature) => settings[feature])) return
    const { actions } = await this.deps.actions().views()
    if (!this.lead) return
    await this.cutOff(actions)
    const repo = await this.deps.actions().repository()
    const pulls = await repo.list("pr")
    await this.note(repo, pulls)
    if (this.deps.holding()) return
    for (const pull of pulls.toSorted((a, b) => a.createdAt - b.createdAt)) await this.review(repo, pull, actions)
  }

  private async note(repo: Repo, pulls: Item[]) {
    const now = this.now()
    const changed = await this.deps.store.change((data) => {
      const before = JSON.stringify([data.repository, data.problem])
      data.repository = repo.name
      delete data.problem
      for (const pull of pulls) {
        const key = `${pull.head}${pull.draft ? " draft" : ""}`
        const memo = (data.prs[pull.url] ??= { key, at: now, seen: now, old: {} })
        if (memo.key !== key) Object.assign(memo, { key, at: now })
        memo.seen = now
        for (const feature of FEATURES) {
          const since = data.since[feature]
          if (!data.settings[feature] || since === undefined) continue
          let old = memo.old[feature]
          if (old?.since !== since) old = memo.old[feature] = { since, ...(data.noted[feature] !== since || pull.createdAt < since ? { key } : {}) }
          if (old.key && old.key !== key) delete old.key
        }
      }
      for (const feature of FEATURES) if (data.settings[feature]) data.noted[feature] = data.since[feature]
      for (const [url, memo] of Object.entries(data.prs)) if (now - memo.seen > FORGET_MS) delete data.prs[url]
      return before !== JSON.stringify([data.repository, data.problem])
    })
    if (changed) this.deps.changed()
  }

  /** A start that was under way when OpenCode stopped may or may not have happened: it is said, and not made again. */
  private async cutOff(actions: Action[]) {
    const { prs } = await this.deps.store.read()
    for (const [url, memo] of Object.entries(prs)) {
      const starting = memo.starting
      if (!starting || inFlight().has(url)) continue
      const made = actions.some((action) => action.url === url && action.head === starting.head && action.startedAt >= starting.at)
      await this.deps.store.change((data) => void Object.assign(data.prs[url]!, { starting: undefined, reviewed: starting.head }))
      if (!made) await this.say(url, `The review of PR #${parsePr(url).number} may not have started, because OpenCode stopped. Start it from the board.`)
    }
  }

  private async say(url: string, text: string) {
    await this.deps.store.change((data) => void (data.passed = text))
    await this.deps.record({ at: this.now(), agent: null, kind: "pr", url, text: oneLine(text, 200), tone: "warning" })
    this.deps.changed()
  }

  /** Why the board does not act on this pull request by itself, or undefined when it may: its own, or by a writer. */
  private async stranger(repo: Repo, pull: Item) {
    const me = await login(this.deps.forge, parsePr(pull.url))
    if (pull.author.toLowerCase() === me.toLowerCase()) return undefined
    const writes = await repo.canWrite(pull)
    if (writes) return undefined
    return writes === false ? `${pull.author} has no write access` : `the host does not tell whether ${pull.author} may write, so they count as without access`
  }

  /**
   * Starts an agent, within the day's starts and the limit of agents at once. "wait" is to be tried again later, "started"
   * and "gave up" are not.
   */
  private async begin(pull: Item, request: Parameters<Actions["start"]>[0]): Promise<"wait" | "started" | "gave up"> {
    const data = await this.deps.store.read()
    if (startsToday(data.starts, this.now()) >= data.settings.perDay || (await this.deps.full())) return "wait"
    if (!this.lead || inFlight().has(pull.url)) return "wait"
    inFlight().add(pull.url)
    try {
      await this.deps.store.change((data) => void (data.prs[pull.url]!.starting = { head: pull.head!, at: this.now() }))
      await this.deps.actions().start(request)
      await this.deps.store.change((data) => {
        data.starts = [...data.starts.filter((at) => this.now() - at < 2 * DAY), this.now()]
        Object.assign(data.prs[pull.url]!, { starting: undefined, tries: undefined, next: undefined })
      })
      return "started"
    } catch (error) {
      const later = error instanceof NoRoom || error instanceof Moved
      const given = await this.deps.store.change((data) => {
        const memo = data.prs[pull.url]!
        delete memo.starting
        if (later) return false
        memo.tries = (memo.tries ?? 0) + 1
        memo.next = this.now() + RETRY_MS
        return memo.tries >= TRIES
      })
      if (!given) return "wait"
      await this.say(pull.url, `Could not start ${request.kind === "review" ? "a review" : "a fix"} of PR #${pull.number}: ${message(error)}`)
      return "gave up"
    } finally {
      inFlight().delete(pull.url)
    }
  }

  private async review(repo: Repo, pull: Item, actions: Action[]) {
    const data = await this.deps.store.read()
    const memo = data.prs[pull.url]!
    if (!data.settings.review || !pull.head || pull.draft) return
    if (memo.old.review?.key === memo.key || memo.reviewed === pull.head) return
    if (this.now() - memo.at < this.settleMs || (memo.next ?? 0) > this.now()) return
    const done = () => this.deps.store.change((data) => void Object.assign(data.prs[pull.url]!, { reviewed: pull.head, tries: undefined, next: undefined }))
    const about = actions.filter((action) => action.url === pull.url)
    if (about.some((action) => action.kind === "review" && action.head === pull.head)) return void (await done())
    // A review or a fix that is under way ends first: a fix moves the head.
    if (about.some((action) => action.state === "working" && (action.kind === "review" || action.kind === "fix"))) return
    const why = await this.stranger(repo, pull)
    if (why) {
      await done()
      return this.say(pull.url, `Not reviewed by itself: PR #${pull.number}, ${why}.`)
    }
    if ((await this.begin(pull, { kind: "review", number: pull.number, head: pull.head, by: REVIEWS, post: data.settings.post })) !== "wait") await done()
  }
}
