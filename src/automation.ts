import { blocking, HUMAN, LOOP, REVIEWS, type Action, type Finding } from "./action-text.js"
import type { Merged, PullSettings } from "./automation-text.js"
import { Later, Moved, type Actions, type StartRequest } from "./actions.js"
import { oneLine, type NewItem } from "./activity.js"
import { login, parsePr, type Context } from "./forge.js"
import { ForgeError } from "./forge/http.js"
import type { Item, Repo } from "./forge/issues.js"
import { mergeRequest, type Header } from "./forge/review.js"
import { globalState, JsonStore } from "./json-store.js"
import type { Question } from "./questions.js"
import { MAX_PER_DAY, startsToday } from "./rules.js"
import type { Entry } from "./store.js"

/**
 * What the board does with pull requests by itself. Each part is off until a person turns it on, and only a person's calls
 * change it (see guard.ts). Everything done once is written down first, so a restart does it no second time.
 */

export type Feature = "review" | "fix" | "merge"

const DEFAULTS: PullSettings = { review: false, post: false, fix: false, rounds: 3, merge: false, mergeWithoutCI: false, perDay: 10 }
const FEATURES: Feature[] = ["review", "fix", "merge"]
export const MAX_ROUNDS = 10

export const MORE = "Try another round"
export const LEAVE = "Leave it to me"

/** The reviews that count for a merge: those a person or these settings started, not a rule or a comment. */
const COUNTED = [HUMAN, REVIEWS, LOOP]

/** Whether a board review of exactly this commit is finished, nothing is under way and no finding from it or before stands. */
function passed(url: string, head: string, { actions, findings }: { actions: Action[]; findings: Record<string, Finding[]> }, base?: string) {
  const about = actions.filter((action) => action.url === url)
  if (about.some((action) => action.state === "working" && (action.kind === "review" || action.kind === "fix"))) return false
  const review = about.find((action) => action.kind === "review" && !!action.result && action.head === head && COUNTED.includes(action.by))
  return !!review && (base === undefined || review.base === base) && !blocking(findings[url] ?? []).length
}

const isHeld = (holds: string[], url: string) => holds.some((item) => item.toLowerCase() === url.toLowerCase())

/** A loop of fix rounds that is going on by itself: not one that waits for the human or was left to them. */
const going = (loop: Loop | undefined) => !!loop?.round && !loop.asked && !loop.stopped

/** The fix rounds of one pull request, from the first until a review finds it clean. */
type Loop = {
  round: number
  /** The action of the round that is under way, until a review has looked at what it did. */
  action?: string
  /** The findings that round was for. */
  targets: string[]
  /** The agent of the last round, which a question is asked for. */
  session: string
  /** Rounds the human allowed on top, and what they said for the next. */
  extra?: number
  note?: string
  /** The question that waits for the human. */
  asked?: string
  stopped?: boolean
}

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
  loop?: Loop
  /** The commit at which it was said that its branch cannot be pushed to. */
  unfixable?: string
  /** The commit that has another board's review: that board looks after it. */
  elsewhere?: string
  starting?: { head: string; at: number; kind: "review" | "fix" }
  tries?: number
  next?: number
  /** The commit a merge call is under way for. */
  merging?: string
  /** A merge the host did not take. */
  refused?: { head: string; tries: number; next: number }
}

type Data = {
  settings: PullSettings
  since: Partial<Record<Feature, number>>
  /** Whether the pull requests there when a setting was turned on have been noted. */
  noted: Partial<Record<Feature, number>>
  /** By URL. */
  prs: Record<string, Memo>
  starts: number[]
  /** Pull requests a person holds back from merging, by URL. */
  holds: string[]
  /** The last merges the board made by itself. */
  merged: Merged[]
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
const MAX_BACKOFF_MS = 30 * 60_000

/** The host did not answer, or not with what was asked for: worth asking again. */
const hostTrouble = (error: unknown) => error instanceof ForgeError || error instanceof TypeError || (error as Error | undefined)?.name === "TimeoutError"

export class AutomationStore extends JsonStore<Data> {
  private async load(): Promise<Data> {
    const stored = await this.readRaw()
    return { ...stored, settings: { ...DEFAULTS, ...stored?.settings }, since: stored?.since ?? {}, noted: stored?.noted ?? {}, prs: stored?.prs ?? {}, starts: stored?.starts ?? [], holds: stored?.holds ?? [], merged: stored?.merged ?? [] }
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

  /** The human's answer to a question about rounds that did not get a pull request clean. False for any other question. */
  answered(question: Question) {
    return this.change((data) => {
      const loop = Object.values(data.prs).find((memo) => memo.loop?.asked === question.id)?.loop
      if (!loop) return false
      delete loop.asked
      const said = question.status === "answered" ? question.answer?.trim() : undefined
      if (!said || said === LEAVE) loop.stopped = true
      else {
        // Rounds that are left are used; otherwise there is one more.
        if (loop.round >= data.settings.rounds + (loop.extra ?? 0)) loop.extra = (loop.extra ?? 0) + 1
        loop.note = said === MORE ? undefined : said
      }
      return true
    })
  }
}

export type AutomationDeps = {
  store: AutomationStore
  actions: () => Actions
  forge: Context
  entries: () => Promise<Entry[]>
  /** Puts a question in the board's inbox, or returns the one already waiting with these words. */
  ask: (sessionID: string, question: string, context: string, options: Question["options"]) => Promise<string>
  /** Whether as many started agents are at work as may be. */
  full: () => Promise<boolean>
  holding: () => boolean
  /** Whether another OpenCode server runs the board's queue: that one looks. */
  standby?: () => boolean
  record: (item: NewItem) => unknown
  changed: () => void
  /** What follows a merge on the board, as after a person's. */
  merged: (url: string) => Promise<unknown>
  /** How long a pull request's head has to stand still. */
  settleMs?: number
  pollMs?: number
  now?: () => number
}

/** The starts this process is in the middle of, for every plugin instance. */
const inFlight = () => globalState("automatic-starts", () => new Set<string>())

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

type Round = { repo: Repo; actions: Action[]; findings: Record<string, Finding[]> }

export class Automation {
  private timer: ReturnType<typeof setInterval> | undefined
  private running: Promise<void> | undefined
  private due = 0
  private failures = 0
  /** By pull request: one the host did not answer about waits longer each time. */
  private waits = new Map<string, { count: number; next: number; why: string }>()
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
      .then(() => void (this.failures = 0))
      .catch(async (error) => {
        this.due = this.now() + this.backoff(++this.failures)
        await this.trouble(message(error))
      })
      .finally(() => (this.running = undefined)))
  }

  private backoff(count: number) {
    return Math.min(MAX_BACKOFF_MS, this.pollMs * 2 ** (count - 1))
  }

  /** What the settings page says went wrong, or nothing. */
  private async trouble(why: string | undefined) {
    const problem = why === undefined ? undefined : oneLine(why, 300)
    const changed = await this.deps.store.change((data) => {
      const before = data.problem
      if (problem === undefined) delete data.problem
      else data.problem = problem
      return before !== problem
    })
    if (changed) this.deps.changed()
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
    const within = (value: number | undefined, most: number, name: string) => {
      if (value !== undefined && !(Number.isInteger(value) && value >= 1 && value <= most)) throw new Error(`${name} must be a whole number from 1 to ${most}.`)
    }
    within(change.perDay, MAX_PER_DAY, "Automatic starts a day")
    within(change.rounds, MAX_ROUNDS, "Fix rounds")
    await this.deps.store.change((data) => {
      for (const feature of FEATURES) if (change[feature] === true && !data.settings[feature]) data.since[feature] = this.now()
      Object.assign(data.settings, change)
      // Ticked again each time merging is turned on.
      if (!data.settings.merge) data.settings.mergeWithoutCI = false
      delete data.problem
    })
    this.deps.changed()
    this.kick()
  }

  /** What the rows of the pull requests show of the merging. */
  async rows() {
    const data = await this.deps.store.read()
    return { merges: data.settings.merge, holds: data.holds }
  }

  /** The merges of the last day, to be told about. */
  async recent() {
    return (await this.deps.store.read()).merged.filter((item) => this.now() - item.at < DAY)
  }

  async hold(url: string, held: boolean) {
    const clean = parsePr(url).url
    await this.deps.store.change((data) => void (data.holds = [...data.holds.filter((item) => item.toLowerCase() !== clean.toLowerCase()), ...(held ? [clean] : [])]))
    this.deps.changed()
    if (!held) this.kick()
  }

  /** Looks now, or right after the round that is under way. */
  kick() {
    const lead = this.started.at(-1) ?? this
    void (lead.running ?? Promise.resolve()).then(() => {
      lead.due = 0
      lead.waits.clear()
      return lead.tick()
    })
  }

  /** One round: the open pull requests are read, and what is due for them is started. */
  async check() {
    const { settings } = await this.deps.store.read()
    if (!FEATURES.some((feature) => settings[feature])) return
    const { actions } = await this.deps.actions().views()
    const repo = await this.deps.actions().repository()
    if (!this.lead) return
    await this.cutOff(repo, actions)
    const pulls = await repo.list("pr")
    await this.note(repo, pulls)
    if (this.deps.holding()) return
    for (const pull of pulls.toSorted((a, b) => a.createdAt - b.createdAt)) {
      // A board that was closed in the middle of a round asks nothing further.
      if (!this.lead) return
      if ((this.waits.get(pull.url)?.next ?? 0) > this.now()) continue
      try {
        // Read for each: what was started for the one before is part of it.
        const views = await this.deps.actions().views()
        const round = { repo, actions: views.actions, findings: views.findings }
        await this.fix(round, pull)
        await this.review(round, pull)
        await this.merge(round, pull)
        this.waits.delete(pull.url)
      } catch (error) {
        const count = (this.waits.get(pull.url)?.count ?? 0) + 1
        this.waits.set(pull.url, { count, next: this.now() + this.backoff(count), why: `PR #${pull.number}: ${message(error)}` })
      }
    }
    for (const url of this.waits.keys()) if (!pulls.some((pull) => pull.url === url)) this.waits.delete(url)
    await this.trouble(this.waits.values().next().value?.why)
  }

  private async note(repo: Repo, pulls: Item[]) {
    const now = this.now()
    const changed = await this.deps.store.change((data) => {
      const before = data.repository
      data.repository = repo.name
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
      return before !== data.repository
    })
    if (changed) this.deps.changed()
  }

  /** A start that was under way when OpenCode stopped may or may not have happened: it is said, and not made again. */
  private async cutOff(repo: Repo, actions: Action[]) {
    const { prs } = await this.deps.store.read()
    for (const [url, memo] of Object.entries(prs)) {
      if (memo.merging && !inFlight().has(url)) {
        // The host takes a merge once, so one that did not happen is simply weighed again.
        const found = await repo.read("pr", parsePr(url).number).catch(() => undefined)
        if (found?.state === "merged") await this.done({ ...found, url })
        else if (found) await this.deps.store.change((data) => void delete data.prs[url]!.merging)
      }
      const starting = memo.starting
      if (!starting || inFlight().has(url)) continue
      const made = actions.find((action) => action.url === url && action.kind === starting.kind && action.head === starting.head && action.startedAt >= starting.at)
      await this.deps.store.change((data) => {
        const memo = data.prs[url]!
        delete memo.starting
        if (starting.kind === "review") memo.reviewed = starting.head
        if (starting.kind === "fix" && made) this.entered(memo, made)
        if (!made && memo.loop) memo.loop.stopped = true
      })
      if (!made) await this.say(url, `The ${starting.kind} of PR #${parsePr(url).number} may not have started, because OpenCode stopped. Start it from the board.`)
    }
  }

  private async say(url: string, text: string, warn = true) {
    if (warn) await this.deps.store.change((data) => void (data.passed = text))
    await this.deps.record({ at: this.now(), agent: null, kind: "pr", url, text: oneLine(text, 200), ...(warn ? { tone: "warning" as const } : {}) })
    this.deps.changed()
  }

  private async me(pull: Item) {
    return (await login(this.deps.forge, parsePr(pull.url))).toLowerCase()
  }

  /** Why the board does not act on this pull request by itself, or undefined when it may: its own, or by a writer. */
  private async stranger(repo: Repo, pull: Item) {
    if (pull.author.toLowerCase() === (await this.me(pull))) return undefined
    const writes = await repo.canWrite(pull)
    if (writes) return undefined
    return writes === false ? `${pull.author} has no write access` : `the host does not tell whether ${pull.author} may write, so they count as without access`
  }

  /** Whether a branch of this repository is at its commit, which only someone with write access can do. */
  private async holds(repo: Repo, pull: Item) {
    if (pull.fork || !pull.branch || !pull.head) return false
    return repo.holds(pull.branch, pull.head).catch((error) => {
      if (error instanceof ForgeError && error.status === 404) return false
      throw error
    })
  }

  /** Whether another board's review of this very commit is on the pull request. */
  private async elsewhere(repo: Repo, pull: Item, actions: Action[]) {
    return (await repo.said("pr", pull.number)).some(
      ({ commit, body }) => commit === pull.head && [...body.matchAll(/<!-- the-board:result:([\w-]+) -->/g)].some(([, id]) => !actions.some((action) => action.id === id)),
    )
  }

  /** Whether the findings can be fixed: a board agent's own pull request, or a branch of this repository the account may push to. */
  private async fixable(repo: Repo, pull: Item) {
    const owned = (await this.deps.entries()).some((entry) => entry.sessionID && entry.url.toLowerCase() === pull.url.toLowerCase())
    if (owned && pull.author.toLowerCase() === (await this.me(pull))) return true
    return (await this.holds(repo, pull)) && (await repo.pushes()) === true
  }

  /**
   * Starts an agent, within the day's starts and the limit of agents at once. "wait" is to be tried again later, "gave up"
   * is not.
   */
  private async begin({ repo, actions }: Round, pull: Item, request: StartRequest & { kind: "review" | "fix" }): Promise<Action | "wait" | "gave up"> {
    const data = await this.deps.store.read()
    if (startsToday(data.starts, this.now()) >= data.settings.perDay || (await this.deps.full())) return "wait"
    if (!this.lead || inFlight().has(pull.url)) return "wait"
    if (await this.elsewhere(repo, pull, actions)) {
      await this.deps.store.change((data) => void (data.prs[pull.url]!.elsewhere = pull.head))
      await this.say(pull.url, `Left alone: PR #${pull.number} has a review of its latest commit from another board.`)
      return "gave up"
    }
    inFlight().add(pull.url)
    try {
      await this.deps.store.change((data) => void (data.prs[pull.url]!.starting = { head: pull.head!, at: this.now(), kind: request.kind }))
      const action = await this.deps.actions().start(request)
      await this.deps.store.change((data) => {
        data.starts = [...data.starts.filter((at) => this.now() - at < 2 * DAY), this.now()]
        const memo = data.prs[pull.url]!
        Object.assign(memo, { starting: undefined, tries: undefined, next: undefined })
        if (request.kind === "review") memo.reviewed = pull.head
        else this.entered(memo, action)
      })
      return action
    } catch (error) {
      if (hostTrouble(error)) {
        await this.deps.store.change((data) => void delete data.prs[pull.url]!.starting)
        throw error
      }
      const later = error instanceof Later || error instanceof Moved
      const given = await this.deps.store.change((data) => {
        const memo = data.prs[pull.url]!
        delete memo.starting
        if (later) return false
        memo.tries = (memo.tries ?? 0) + 1
        memo.next = this.now() + RETRY_MS
        if (memo.tries < TRIES) return false
        if (request.kind === "review") memo.reviewed = pull.head
        if (memo.loop) memo.loop.stopped = true
        return true
      })
      if (!given) return "wait"
      await this.say(pull.url, `Could not start a ${request.kind} of PR #${pull.number}: ${message(error)}`)
      return "gave up"
    } finally {
      inFlight().delete(pull.url)
    }
  }

  private entered(memo: Memo, action: Action) {
    const loop = (memo.loop ??= { round: 0, targets: [], session: action.sessionID })
    Object.assign(loop, { round: action.loop!.round, action: action.id, session: action.sessionID, note: undefined })
  }

  private settled(memo: Memo) {
    return this.now() - memo.at >= this.settleMs && (memo.next ?? 0) <= this.now()
  }

  private async review(round: Round, pull: Item) {
    const { repo, actions } = round
    const data = await this.deps.store.read()
    const memo = data.prs[pull.url]!
    if (!data.settings.review || !pull.head || pull.draft || memo.elsewhere === pull.head) return
    // While fix rounds go on, they ask for their own reviews. After they stopped or asked, the person says what is next.
    const rounds = data.settings.fix && (going(memo.loop) || !!memo.loop?.asked || !!memo.loop?.stopped)
    if (memo.old.review?.key === memo.key || memo.reviewed === pull.head || rounds) return
    if (!this.settled(memo)) return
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
    await this.begin(round, pull, { kind: "review", number: pull.number, head: pull.head, by: REVIEWS, post: data.settings.post })
  }

  /**
   * Merges a pull request that has all it takes. The host is read again for it, right before the merge call, which names the
   * reviewed commit so that a push in between makes it fail.
   */
  private async merge(round: Round, pull: Item) {
    const data = await this.deps.store.read()
    const memo = data.prs[pull.url]!
    const sha = pull.head
    // A review of another repository's commit reads it and runs nothing, so merging it is left to the human.
    if (!data.settings.merge || !sha || pull.draft || pull.fork || memo.old.merge?.key === memo.key || memo.elsewhere === sha || isHeld(data.holds, pull.url)) return
    if (memo.refused?.head === sha && (memo.refused.tries >= TRIES || memo.refused.next > this.now())) return
    if (this.now() - memo.at < this.settleMs || !passed(pull.url, sha, round) || inFlight().has(pull.url)) return
    inFlight().add(pull.url)
    let asked = false
    try {
      await mergeRequest(this.deps.forge, pull.url, { sha }, async (header) => {
        await this.ready(round.repo, pull, header)
        asked = true
      })
      await this.done(pull)
    } catch (error) {
      // Not all of it holds yet: the next round looks again.
      if (!asked) {
        if (hostTrouble(error)) throw error
        return
      }
      // The host may have taken the merge and only its answer got lost.
      if ((await round.repo.read("pr", pull.number).catch(() => undefined))?.state === "merged") return await this.done(pull)
      const tries = await this.deps.store.change((data) => {
        const memo = data.prs[pull.url]!
        delete memo.merging
        const tries = memo.refused?.head === sha ? memo.refused.tries + 1 : 1
        memo.refused = { head: sha, tries, next: this.now() + RETRY_MS }
        return tries
      })
      if (tries === 1) await this.say(pull.url, `Not merged by itself: PR #${pull.number}. ${message(error)}`)
    } finally {
      inFlight().delete(pull.url)
    }
  }

  /** Throws unless everything holds now. */
  private async ready(repo: Repo, pull: Item, header: Header) {
    const unless = (holds: boolean) => {
      if (!holds) throw new Error("Not ready.")
    }
    unless(header.conflicts === "none" && header.review !== "CHANGES_REQUESTED" && header.checks.every((check) => check.state === "pass"))
    const item = await repo.read("pr", pull.number)
    unless(item.state === "open" && !item.draft && !item.fork && item.head === header.head)
    unless((item.author.toLowerCase() === (await this.me(pull)) ? await repo.pushes() : await repo.canWrite(item)) === true)
    unless(await this.holds(repo, item))
    const views = await this.deps.actions().views()
    unless(passed(pull.url, header.head, views, header.base))
    unless(!(await this.elsewhere(repo, item, views.actions)))
    unless(this.lead && !this.deps.holding())
    // What the person set is read last.
    unless(
      await this.deps.store.change((data) => {
        if (!data.settings.merge || isHeld(data.holds, pull.url) || !(header.checks.length || data.settings.mergeWithoutCI)) return false
        data.prs[pull.url]!.merging = header.head
        return true
      }),
    )
  }

  private async done(pull: Pick<Item, "url" | "number" | "title">) {
    const { url, number, title } = pull
    await this.deps.store.change((data) => {
      const memo = data.prs[url]
      if (memo) Object.assign(memo, { merging: undefined, refused: undefined, loop: undefined })
      data.merged = [...data.merged.filter((item) => item.url !== url), { id: crypto.randomUUID().slice(0, 8), at: this.now(), number, title, url }].slice(-5)
    })
    await this.deps.record({ at: this.now(), agent: null, kind: "pr", url, text: oneLine(`Merged PR #${number} by itself: ${title}`, 200) })
    await this.deps.merged(url).catch(() => undefined)
    this.deps.changed()
  }

  /**
   * Review and fix until clean: blocking findings of a review go to a fix, a review looks at what it did, and the human is
   * asked when the rounds are used up or one of them got nowhere.
   */
  private async fix(all: Round, pull: Item) {
    const { repo, actions, findings } = all
    const data = await this.deps.store.read()
    const memo = data.prs[pull.url]!
    if (!data.settings.fix || !pull.head || memo.old.fix?.key === memo.key || memo.elsewhere === pull.head) return
    const about = actions.filter((action) => action.url === pull.url)
    if (about.some((action) => action.state === "working" && (action.kind === "review" || action.kind === "fix"))) return
    const found = findings[pull.url] ?? []
    const standing = blocking(found)
    const reviewed = about.find((action) => action.kind === "review" && action.result && action.head === pull.head)
    const loop = memo.loop
    const clean = async () => {
      if (!memo.loop) return
      await this.deps.store.change((data) => void delete data.prs[pull.url]!.loop)
      if (memo.loop.round) await this.say(pull.url, `PR #${pull.number} is clean after ${memo.loop.round} fix round${memo.loop.round === 1 ? "" : "s"}.`, false)
    }
    const look = async () => {
      if (pull.draft || !this.settled(memo)) return
      await this.begin(all, pull, { kind: "review", number: pull.number, head: pull.head, by: LOOP, post: data.settings.post, loop: { round: loop!.round, of: data.settings.rounds + (loop!.extra ?? 0) } })
    }
    if (loop?.asked || loop?.stopped) return void (reviewed && !standing.length && (await clean()))

    if (loop?.action) {
      const round = about.find((action) => action.id === loop.action)
      if (round?.state !== "done" || !round.result) return this.ask(pull, loop, standing, "ended without a result")
      const rejected = round.result.rejected?.length ?? 0
      // Nothing claimed, or nothing pushed and nothing for a review to judge: another review would say the same.
      if (!(round.result.fixed.length + rejected) || (pull.head === round.head && !rejected)) return this.ask(pull, loop, standing, "fixed nothing")
      const after = about.find((action) => action.kind === "review" && action.head === pull.head && action.startedAt >= round.finishedAt!)
      if (!after) return look()
      if (!after.result) return this.ask(pull, loop, standing, "was not reviewed")
      if (!standing.length) return clean()
      if (loop.targets.every((id) => standing.some((finding) => finding.id === id))) return this.ask(pull, loop, standing, "fixed nothing")
      await this.deps.store.change((data) => void delete data.prs[pull.url]!.loop!.action)
    } else if (!reviewed) {
      // A commit nobody has reviewed, while the rounds go on: theirs or anyone's push.
      if (going(loop) && !about.some((action) => action.kind === "review" && action.head === pull.head)) await look()
      return
    } else if (!standing.length) return clean()

    // What a fix has claimed waits for a review, not for another fix.
    const open = standing.filter((finding) => finding.state === "open" && !finding.claimed)
    if (!open.length || pull.draft || !this.settled(memo)) return
    if (!(await this.fixable(repo, pull))) {
      if (memo.unfixable === pull.head) return
      await this.deps.store.change((data) => void (data.prs[pull.url]!.unfixable = pull.head))
      return this.say(pull.url, `Not fixed by itself: PR #${pull.number} is not on a branch of this repository that the board's account can push to.`)
    }
    const round = (loop?.round ?? 0) + 1
    const of = data.settings.rounds + (loop?.extra ?? 0)
    if (round > of) return this.ask(pull, loop!, standing, "limit")
    await this.deps.store.change((data) => {
      const memo = data.prs[pull.url]!
      memo.loop = { ...(memo.loop ?? { round: 0, session: "" }), targets: standing.map((finding) => finding.id) }
    })
    await this.begin(all, pull, { kind: "fix", number: pull.number, head: pull.head, by: LOOP, post: data.settings.post, loop: { round, of }, ...(loop?.note ? { instruction: loop.note } : {}) })
  }

  private async ask(pull: Item, loop: Loop, standing: Finding[], why: "limit" | "fixed nothing" | "ended without a result" | "was not reviewed") {
    const rounds = `${loop.round} fix round${loop.round === 1 ? "" : "s"}`
    const title = why === "limit" ? `PR #${pull.number} is not clean after ${rounds}` : `PR #${pull.number}: fix round ${loop.round} ${why}`
    const open = standing.map((finding) => `${finding.id} ${finding.priority} ${finding.title}`).join("; ")
    const id = await this.deps.ask(loop.session, title, oneLine(open ? `Still open: ${open}. ${pull.url}` : pull.url, 400), [
      { label: LEAVE, description: "The board starts no more fixes until a review finds it clean.", recommended: true },
      { label: MORE, description: "Or write what the next round should do." },
    ])
    await this.deps.store.change((data) => {
      const loop = data.prs[pull.url]!.loop
      if (loop) Object.assign(loop, { asked: id, action: undefined })
    })
    await this.say(pull.url, `${title}: waiting for your answer.`)
  }
}
