import { globalState, JsonStore, type Storage } from "./json-store.js"
import { within } from "./serial.js"
import type { Task } from "./tasks.js"

export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number }
/** `unpriced` counts the tokens OpenCode reported no cost for, so their cost is unknown and not zero. */
export type Totals = Tokens & { cost: number; unpriced: number }
/** A session's own running totals, as OpenCode keeps them. */
export type Reading = Tokens & { cost: number }

export type Spend = {
  total: Totals
  /** What was used while the agent had no task, or several, in "working" or "verifying". */
  untied: Totals
  /** By the main agent's session; its subagents are included. */
  agents: Record<string, Totals>
  /** By task id. */
  tasks: Record<string, Totals>
}

export type Observation = {
  /** The main agent the session belongs to. */
  root: string
  /** When the session was created. */
  created: number
  reading: Reading
  /** The task that gets what is new in this reading, or null. */
  task: string | null
}

type Saved = {
  since: number
  sessions: Record<string, { root: string; seen: Reading; total: Totals }>
  tasks: Record<string, Totals>
  untied: Totals
}

export const noTotals = (): Totals => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: 0 })

const FIELDS = ["input", "output", "cacheRead", "cacheWrite", "cost", "unpriced"] as const

export function addTotals(into: Totals, more: Totals): Totals {
  for (const field of FIELDS) into[field] += more[field]
  return into
}

export const tokenCount = (t: Tokens) => t.input + t.output + t.cacheRead + t.cacheWrite

/** A session as `ctx.session.get` returns it, cut to what is counted. Reasoning tokens are output tokens. */
export function readingOf(session: { cost?: number; tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } } }): Reading {
  const tokens = session.tokens
  return {
    input: tokens?.input ?? 0,
    output: (tokens?.output ?? 0) + (tokens?.reasoning ?? 0),
    cacheRead: tokens?.cache?.read ?? 0,
    cacheWrite: tokens?.cache?.write ?? 0,
    cost: session.cost ?? 0,
  }
}

/** A task id can be used again after the task is gone, so what a task used is kept under its creation time too. */
export const taskKey = (task: Pick<Task, "id" | "createdAt">) => `${task.id}@${task.createdAt}`

/** The one task of the agent that is being worked on now. None when it has no such task or several. */
export function activeTask(tasks: Task[], sessionID: string): string | null {
  const active = tasks.filter((t) => t.sessionID === sessionID && !t.archived && (t.status === "working" || t.status === "verifying"))
  return active.length === 1 ? taskKey(active[0]!) : null
}

/**
 * The project's usage. A session's totals only grow, so what is new is the difference from the last reading: an event that
 * arrives twice adds nothing, and what a restart missed is in the next reading.
 */
export class UsageStore extends JsonStore<Saved> {
  private data: Saved | undefined
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    storage: Storage,
    key: string,
    private options: { delayMs?: number; now?: () => number } = {},
  ) {
    super(storage, key)
  }

  /** A reloaded plugin hands over its new storage; what is in memory stays. */
  use(storage: Storage) {
    this.storage = storage
    return this
  }

  private async load(): Promise<Saved> {
    if (this.data) return this.data
    const stored = await this.readRaw()
    this.data = stored?.sessions ? stored : { since: (this.options.now ?? Date.now)(), sessions: {}, tasks: {}, untied: noTotals() }
    return this.data
  }

  /** Reads the session inside the lock, so readings are counted in the order they were taken. */
  update(sessionID: string, read: () => Promise<Observation | undefined>) {
    return this.exclusive(async () => {
      const data = await this.load()
      const seen = await within(read(), "Reading the session")
      if (!seen) return
      const session = (data.sessions[sessionID] ??= { root: seen.root, seen: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }, total: noTotals() })
      // What a session used before usage was counted here cannot belong to the task that is open now.
      const task = session.total.cost === 0 && tokenCount(session.total) === 0 && seen.created < data.since ? null : seen.task
      const delta = noTotals()
      for (const field of ["input", "output", "cacheRead", "cacheWrite", "cost"] as const) delta[field] = Math.max(0, seen.reading[field] - session.seen[field])
      session.seen = { ...seen.reading }
      if (tokenCount(delta) === 0 && delta.cost === 0) return
      if (delta.cost === 0) delta.unpriced = tokenCount(delta)
      addTotals(session.total, delta)
      addTotals(task ? (data.tasks[task] ??= noTotals()) : data.untied, delta)
      this.later()
    })
  }

  sessions() {
    return this.exclusive(async () => Object.keys((await this.load()).sessions))
  }

  report(tasks: Task[]): Promise<Spend> {
    return this.exclusive(async () => {
      const data = await this.load()
      const spend: Spend = { total: noTotals(), untied: { ...data.untied }, agents: {}, tasks: {} }
      for (const { root, total } of Object.values(data.sessions)) {
        addTotals(spend.total, total)
        if (tokenCount(total) > 0 || total.cost > 0) addTotals((spend.agents[root] ??= noTotals()), total)
      }
      for (const task of tasks) {
        const used = data.tasks[taskKey(task)]
        if (used) spend.tasks[task.id] = { ...used }
      }
      return spend
    })
  }

  private later() {
    this.timer ??= setTimeout(() => void this.flush().catch(() => undefined), this.options.delayMs ?? 5000)
    this.timer.unref?.()
  }

  flush() {
    return this.exclusive(async () => {
      if (!this.timer) return
      clearTimeout(this.timer)
      this.timer = undefined
      await this.persist(this.data!)
    })
  }
}

/** One per project and process: each folder of a project loads the plugin, and all of them hear the same events. */
export const usageStore = (storage: Storage, projectID: string) =>
  globalState(`usage.${projectID}`, () => ({ store: new UsageStore(storage, `usage/${projectID}`), caughtUp: false }))

const amount = (n: number) => {
  if (n < 1000) return `${n}`
  if (n < 9950) return `${(n / 1000).toFixed(1)}k`
  if (n < 999_500) return `${Math.round(n / 1000)}k`
  if (n < 999_950_000) return `${(n / 1_000_000).toFixed(1)}M`
  return `${(n / 1_000_000_000).toFixed(1)}B`
}

const money = (cost: number) => (cost > 0 && cost < 0.005 ? "<$0.01" : `$${cost.toFixed(2)}`)

const priced = (t: Totals) => (t.unpriced === 0 ? money(t.cost) : t.cost === 0 ? "cost unknown" : `${money(t.cost)} + unknown`)

/** "1.2M tokens" and "$3.40". */
export const spendWords = (t: Totals) => ({ tokens: `${amount(tokenCount(t))} tokens`, cost: priced(t) })

/** "1.2M  $3.40". "$?" is a cost OpenCode did not report, "$3.40+?" one it reported in part. */
export const compactSpend = (t: Totals) => `${amount(tokenCount(t))}  ${t.unpriced === 0 ? money(t.cost) : t.cost === 0 ? "$?" : `${money(t.cost)}+?`}`

/** The four token counts and the cost, as the parts a line is made of. */
export const spendParts = (t: Totals) => [
  `in ${amount(t.input)}`,
  `out ${amount(t.output)}`,
  `cache read ${amount(t.cacheRead)}`,
  `cache write ${amount(t.cacheWrite)}`,
  priced(t),
]
