import { randomUUID } from "node:crypto"
import { judge, labelsOf, type Judged } from "./asks.js"
import { NotTold, type Issue, type RuleSource } from "./forge/events.js"
import { globalState } from "./json-store.js"
import type { Entry, RuleStore } from "./rule-store.js"
import { branchNews, ciHappening, cleanRule, emptyState, isSchedule, lastSlot, MAX_BODY, startsToday, type Happening, type Rule, type RuleInput, type RuleState, type Run } from "./rules.js"

export const POLL_MS = 2 * 60_000
/** What was asked for and could not start for this long is dropped. */
const ASK_WAIT_MS = 24 * 60 * 60_000
const TICK_MS = 30_000
/** The longest a host that cannot be read is left alone. */
const BACKOFF_MS = 10 * 60_000
/** A start that has not ended after this long was cut off. */
const START_MS = 2 * 60_000
export const MAX_WAITING = 50
/** How many of the newest issues Run now looks at for one by a person with write access. */
const LOOKED_AT = 10
/** Comments and labels are read this far back again, for a host whose clock or index is behind. */
const OVERLAP_MS = 10 * 60_000
const MAX_WORDS = 4000
/** A host's clock for a comment or a label and for the change it makes may differ this much. */
const PIN_SLACK_MS = 5000

/** The runs this process is starting. Kept for every plugin instance, so none of them calls another's start cut off. */
export const starting = () => globalState("rule-starts", () => new Set<string>())

export type RuleDeps = {
  store: RuleStore
  /** The host the project's rules are about, read anew: its remote and accounts may have changed. */
  source: () => Promise<RuleSource>
  /** Starts the agent of a waiting run, or says that there is no room now. */
  start: (ruleID: string, runID: string) => Promise<"full" | void>
  /** Whether another OpenCode server runs the board's queue: that one watches. */
  standby?: () => boolean
  /** What an issue or pull request is at now, for a start someone asked for to keep to. */
  pin?: (on: "issue" | "pr", number: number) => Promise<{ head?: string; updated?: number }>
  changed?: () => void
  /** Why something that was asked for starts nothing. */
  note?: (text: string) => unknown
  now?: () => number
}

const issueHappening = (issue: Issue): Happening => ({
  key: `issue:${issue.number}`,
  text: `Issue #${issue.number}: ${issue.title}`.replace(/\s+/g, " ").slice(0, 160),
  title: issue.title,
  url: issue.url,
  number: issue.number,
  // One more than the prompt takes, so that it says when it cut.
  body: issue.body.slice(0, MAX_BODY + 1),
  author: issue.author,
})

const labelled = (issue: Issue, label: string | undefined) => !label || issue.labels.some((name) => name.toLowerCase() === label.toLowerCase())

const askedHappening = ({ told, ask }: Judged): Happening => ({
  key: told.key,
  text: `${ask!.kind[0]!.toUpperCase()}${ask!.kind.slice(1)} ${told.on === "issue" ? "issue" : "PR"} #${told.number}, asked by ${ask!.asker}`,
  url: told.url,
  number: told.number,
  ask: ask!,
})

/** What makes it another rule as far as the past goes. */
const past = (rule: { trigger: Rule["trigger"]; anyone: boolean }) => {
  const trigger = rule.trigger.type === "asked" ? { ...rule.trigger, post: false } : rule.trigger
  return JSON.stringify([trigger, rule.anyone])
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

function add(state: RuleState, happened: Happening, now: number, more: Partial<Run> = {}) {
  const full = state.runs.filter((run) => run.status === "waiting").length >= MAX_WAITING
  const run: Run = { ...happened, id: randomUUID().slice(0, 8), at: now, status: "waiting", ...more, ...(full ? { status: "failed", reason: `${MAX_WAITING} events were already waiting.` } : {}) }
  state.runs.push(run)
  state.seen.push(happened.key)
  return run
}

/** From now on: what waits and what was seen of the branch and the schedule is forgotten. */
function restart(entry: Entry, now: number) {
  entry.rule.since = now
  entry.state.runs = entry.state.runs.filter((run) => run.status !== "waiting")
  delete entry.state.slot
  delete entry.state.red
  delete entry.state.problem
  delete entry.state.passed
  delete entry.state.cursor
}

export class RuleEngine {
  private timer: ReturnType<typeof setInterval> | undefined
  private soon: ReturnType<typeof setTimeout> | undefined
  private running = false
  private due = new Map<string, number>()
  private failures = new Map<string, number>()

  constructor(
    private deps: RuleDeps,
    private name = "rules",
  ) {}

  private now() {
    return (this.deps.now ?? Date.now)()
  }

  // Every plugin instance of a project (the main folder and each worktree) has one. Only the newest looks.
  private get started() {
    return globalState(`rule-engines:${this.name}`, () => [] as RuleEngine[])
  }

  start() {
    this.started.push(this)
    this.timer = setInterval(() => void this.tick().catch(() => undefined), TICK_MS)
    this.soon = setTimeout(() => void this.tick().catch(() => undefined), 3_000)
    this.timer.unref?.()
    this.soon.unref?.()
  }

  stop() {
    const at = this.started.indexOf(this)
    if (at >= 0) this.started.splice(at, 1)
    clearInterval(this.timer)
    clearTimeout(this.soon)
  }

  list() {
    return this.deps.store.all()
  }

  async save(input: RuleInput) {
    const clean = cleanRule(input)
    const now = this.now()
    const id = input.id ?? randomUUID().slice(0, 8)
    await this.deps.store.change((data) => {
      const entry = data[id]
      if (input.id && !entry) throw new Error("No such rule.")
      if (Object.values(data).some((other) => other.rule.id !== id && other.rule.name.toLowerCase() === clean.name.toLowerCase())) throw new Error(`There is already a rule called "${clean.name}".`)
      if (clean.trigger.type === "asked" && Object.values(data).some((other) => other.rule.id !== id && other.rule.trigger.type === "asked"))
        throw new Error("There is already a rule for what someone asks. Change that one.")
      if (!entry) return void (data[id] = { rule: { ...clean, id, enabled: true, since: now }, state: emptyState() })
      // Another event, or other people, is another rule as far as the past goes.
      const moved = past(entry.rule) !== past(clean)
      entry.rule = { ...entry.rule, ...clean }
      if (moved) restart(entry, now)
    })
    this.due.delete(id)
    this.deps.changed?.()
    return id
  }

  async setEnabled(id: string, enabled: boolean) {
    const now = this.now()
    await this.deps.store.change((data) => {
      const entry = data[id]
      if (!entry) throw new Error("No such rule.")
      if (entry.rule.enabled === enabled) return
      entry.rule.enabled = enabled
      restart(entry, now)
    })
    this.due.delete(id)
    this.deps.changed?.()
  }

  async remove(id: string) {
    await this.deps.store.change((data) => void delete data[id])
    this.deps.changed?.()
  }

  async tick() {
    if (this.running || this.started.length === 0 || this.started.at(-1) !== this || this.deps.standby?.()) return
    this.running = true
    try {
      await this.check()
    } finally {
      this.running = false
    }
  }

  /** One round: what happened is noted, and what waits is started as far as there is room. */
  async check() {
    const now = this.now()
    await this.cutOff(now)
    let source: Promise<RuleSource> | undefined
    for (const { rule } of await this.deps.store.all()) {
      if (!rule.enabled) continue
      if (isSchedule(rule.trigger)) await this.schedule(rule.id, now)
      else if ((this.due.get(rule.id) ?? 0) <= now) await this.poll(rule, (source ??= this.deps.source()), now)
    }
    await this.drain()
  }

  private async cutOff(now: number) {
    const changed = await this.deps.store.change((data) => {
      let found = false
      for (const { state } of Object.values(data))
        for (const run of state.runs)
          if (run.status === "starting" && now - (run.startedAt ?? 0) > START_MS && !starting().has(run.id)) {
            Object.assign(run, { status: "failed", reason: "OpenCode stopped while the agent was starting." })
            found = true
          }
      return found
    })
    if (changed) this.deps.changed?.()
  }

  private async schedule(id: string, now: number) {
    const added = await this.deps.store.change((data) => {
      const entry = data[id]
      if (!entry?.rule.enabled) return false
      const slot = lastSlot(entry.rule.trigger, entry.rule.since, now)
      if (slot === undefined || slot <= (entry.state.slot ?? 0)) return false
      entry.state.slot = slot
      // One that still waits for room stands for this one too.
      if (entry.state.runs.some((run) => run.status === "waiting")) return false
      add(entry.state, { key: `at:${slot}`, text: "Scheduled run" }, now)
      return true
    })
    if (added) this.deps.changed?.()
  }

  /** Runs `change` on the rule as it is now, unless it was turned off or restarted while the host was read. */
  private apply(rule: Rule, change: (entry: Entry) => void) {
    // The board is not told of every look.
    const shown = (entry: Entry) => JSON.stringify({ ...entry, state: { ...entry.state, cursor: undefined } })
    return this.deps.store.change((data) => {
      const entry = data[rule.id]
      if (!entry?.rule.enabled || entry.rule.since !== rule.since) return false
      const before = shown(entry)
      change(entry)
      return shown(entry) !== before
    })
  }

  private async poll(rule: Rule, source: Promise<RuleSource>, now: number) {
    let changed = false
    try {
      const look = rule.trigger.type === "ci" ? this.pollBranch : rule.trigger.type === "asked" ? this.pollAsked : this.pollIssues
      changed = await look.call(this, rule, await source, now)
      this.failures.delete(rule.id)
      this.due.set(rule.id, now + POLL_MS)
    } catch (error) {
      const count = (this.failures.get(rule.id) ?? 0) + 1
      this.failures.set(rule.id, count)
      this.due.set(rule.id, now + Math.min(BACKOFF_MS, POLL_MS * 2 ** (count - 1)))
      changed = await this.apply(rule, (entry) => (entry.state.problem = message(error)))
    }
    if (changed) this.deps.changed?.()
  }

  private async pollBranch(rule: Rule, source: RuleSource, now: number) {
    if (rule.trigger.type !== "ci") return false
    const head = await source.head(rule.trigger.branch)
    return this.apply(rule, ({ state }) => {
      delete state.problem
      const news = branchNews(head, state.red ?? [], rule.since)
      state.red = news.red
      if (news.happened && !state.seen.includes(news.happened.key)) add(state, news.happened, now)
    })
  }

  private async pollIssues(rule: Rule, source: RuleSource, now: number) {
    if (rule.trigger.type !== "issue") return false
    const { label } = rule.trigger
    const { state } = await this.deps.store.get(rule.id)
    const seen = new Set(state.seen)
    const fresh = (await source.issues(rule.since, label))
      .filter((issue) => issue.createdAt >= rule.since && labelled(issue, label) && !seen.has(`issue:${issue.number}`))
      .toReversed()
    const looked: { issue: Issue; allowed: boolean }[] = []
    let failed: unknown
    for (const issue of fresh) {
      try {
        looked.push({ issue, allowed: rule.anyone || (await source.canWrite(issue)) })
      } catch (error) {
        // It is asked about again the next time.
        failed = error
      }
    }
    const moved = await this.apply(rule, ({ state }) => {
      delete state.problem
      for (const { issue, allowed } of looked) {
        if (state.seen.includes(`issue:${issue.number}`)) continue
        if (allowed) add(state, issueHappening(issue), now)
        else {
          state.seen.push(`issue:${issue.number}`)
          state.passed = `Issue #${issue.number} by ${issue.author}, who has no write access`
        }
      }
    })
    if (failed) throw failed
    return moved
  }

  /** Each comment and label is taken once: its key is noted before anything starts. */
  private async pollAsked(rule: Rule, source: RuleSource, now: number) {
    if (rule.trigger.type !== "asked") return false
    const { state } = await this.deps.store.get(rule.id)
    const seen = new Set(state.seen)
    const told = await source.asked(Math.max(rule.since, (state.cursor ?? 0) - OVERLAP_MS), labelsOf(rule.trigger))
    const answer = await judge(
      told.filter((item) => item.at >= rule.since && !seen.has(item.key)),
      rule.trigger,
      (author, authorID) => source.canWrite({ author, ...(authorID === undefined ? {} : { authorID }) }),
      (error) => error instanceof NotTold,
    )
    let failed = answer.failed
    const judged: typeof answer.judged = []
    for (const item of answer.judged) {
      try {
        const pinned = item.ask && (await this.deps.pin?.(item.told.on, item.told.number))
        // What changed between the asking and this look is not what was asked for.
        if (pinned?.updated && pinned.updated > item.told.at + PIN_SLACK_MS) judged.push({ told: item.told, passed: `#${item.told.number} changed after ${item.ask!.asker} asked. Ask again.` })
        else judged.push(item.ask ? { ...item, ask: { ...item.ask, ...pinned } } : item)
      } catch (error) {
        // It is judged again the next time.
        failed = error
      }
    }
    const passed: string[] = []
    const moved = await this.apply(rule, ({ state }) => {
      delete state.problem
      // What could not be asked about is read again the next time.
      if (failed === undefined) state.cursor = now
      for (const item of judged) {
        const { key, number } = item.told
        if (state.seen.includes(key)) continue
        // What waits for the same thing takes the new words with it.
        const waiting = item.ask && state.runs.find((run) => run.status === "waiting" && run.number === number && run.ask?.kind === item.ask!.kind)
        if (item.ask && !waiting) {
          add(state, askedHappening(item), now)
          continue
        }
        state.seen.push(key)
        // Asking again is for what is there now.
        if (waiting) Object.assign(waiting.ask!, { head: item.ask!.head, updated: item.ask!.updated })
        if (waiting && item.ask!.words) waiting.ask!.words = [waiting.ask!.words, item.ask!.words].filter(Boolean).join("\n\n").slice(-MAX_WORDS)
        if (item.passed) {
          state.passed = item.passed
          passed.push(item.passed)
        }
      }
    })
    for (const text of passed) await this.deps.note?.(`Not started: ${text}`)
    if (failed !== undefined) throw failed
    return moved
  }

  /** Starts what waits, the longest waiting first, until there is no room. */
  async drain() {
    const now = this.now()
    const dropped = await this.deps.store.change((data) => {
      let found = false
      for (const { state } of Object.values(data))
        for (const run of state.runs)
          if (run.status === "waiting" && run.ask && !run.manual && now - run.at > ASK_WAIT_MS) {
            Object.assign(run, { status: "failed", reason: "Waited more than a day. Ask again." })
            found = true
          }
      return found
    })
    if (dropped) this.deps.changed?.()
    const waiting = (await this.deps.store.all())
      .flatMap(({ rule, state }) =>
        state.runs
          .filter((run) => run.status === "waiting" && (run.manual || (rule.enabled && startsToday(state.starts, now) < rule.perDay)))
          .map((run) => ({ rule, run })),
      )
      .toSorted((a, b) => a.run.at - b.run.at)
    for (const { rule, run } of waiting) {
      if ((await this.deps.start(rule.id, run.id)) === "full") break
    }
  }

  /** What a person asks for with Run now, or with Try again on a run that failed. Returns the run as it stands. */
  async run(id: string, retry?: string) {
    const { rule, state } = await this.deps.store.get(id)
    const now = this.now()
    let happened: Happening
    let red: string[] = []
    if (retry) {
      const failed = state.runs.find((run) => run.id === retry && run.status === "failed")
      if (!failed) throw new Error("That run is not there to try again.")
      const again: Run = { ...failed, reason: undefined }
      happened = again
    } else if (rule.trigger.type === "asked") {
      throw new Error("This rule starts when someone asks, with a label or a comment.")
    } else if (rule.trigger.type === "issue") {
      happened = issueHappening(await this.newest(rule, rule.trigger.label))
    } else if (rule.trigger.type === "ci") {
      const head = await (await this.deps.source()).head(rule.trigger.branch)
      if (!head.failing.length) throw new Error(`CI of ${head.branch} is not failing.`)
      happened = ciHappening(head)
      red = head.failing.map((check) => check.name)
    } else happened = { key: `now:${now}`, text: "Run now" }
    const made = await this.deps.store.change((data) => {
      const entry = data[id]
      if (!entry) throw new Error("No such rule.")
      // The person's run stands for one of the same event that waits.
      entry.state.runs = entry.state.runs.filter((run) => !(run.status === "waiting" && run.key === happened.key))
      if (red.length) entry.state.red = [...new Set([...(entry.state.red ?? []), ...red])]
      return add(entry.state, happened, now, { manual: true }).id
    })
    this.deps.changed?.()
    await this.drain()
    return (await this.deps.store.get(id)).state.runs.find((run) => run.id === made)!
  }

  private async newest(rule: Rule, label: string | undefined) {
    const source = await this.deps.source()
    for (const issue of (await source.issues(0, label)).filter((item) => labelled(item, label)).slice(0, LOOKED_AT))
      if (rule.anyone || (await source.canWrite(issue))) return issue
    throw new Error("There is no open issue this rule would take.")
  }
}
