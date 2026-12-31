import { JsonStore } from "./json-store.js"
import { startsToday, type Rule, type RuleState, type Run } from "./rules.js"

export type Entry = { rule: Rule; state: RuleState }
type Data = Record<string, Entry>

/** Finished runs kept of each rule. Waiting ones are all kept. */
const KEPT = 20
const MAX_SEEN = 500

const trim = (state: RuleState) => {
  const newest = state.starts.at(-1) ?? 0
  const done = state.runs.filter((run) => run.status === "started" || run.status === "failed")
  const old = new Set(done.slice(0, -KEPT))
  state.runs = state.runs.filter((run) => !old.has(run))
  for (const run of state.runs) if (run.status === "started") delete run.body
  state.seen = state.seen.slice(-MAX_SEEN)
  state.starts = state.starts.filter((at) => newest - at < 2 * 24 * 60 * 60_000)
}

/** The rules of a project with what each of them has seen and done. */
export class RuleStore extends JsonStore<Data> {
  private async read(): Promise<Data> {
    const stored = await this.readRaw()
    return stored && typeof stored === "object" ? structuredClone(stored) : {}
  }

  all() {
    return this.exclusive(async () => Object.values(await this.read()))
  }

  async get(id: string) {
    const found = (await this.all()).find((entry) => entry.rule.id === id)
    if (!found) throw new Error("No such rule.")
    return found
  }

  /** One change at a time over what is stored now, written only when something is different. */
  change<R>(run: (data: Data) => R): Promise<R> {
    return this.exclusive(async () => {
      const data = await this.read()
      const before = JSON.stringify(data)
      const result = run(data)
      for (const entry of Object.values(data)) trim(entry.state)
      if (JSON.stringify(data) !== before) await this.persist(data)
      return result
    })
  }

  /** Takes a waiting run for starting, or nothing when someone else did or it may not start now. */
  claim(ruleID: string, runID: string, now: number) {
    return this.change((data) => {
      const entry = data[ruleID]
      const run = entry?.state.runs.find((item) => item.id === runID)
      if (!entry || run?.status !== "waiting") return undefined
      if (!run.manual && (!entry.rule.enabled || startsToday(entry.state.starts, now) >= entry.rule.perDay)) return undefined
      Object.assign(run, { status: "starting", startedAt: now })
      entry.state.starts.push(now)
      return { rule: entry.rule, run: { ...run } }
    })
  }

  /** How a claimed run ended. One that started no agent does not count for the day. */
  settle(ruleID: string, runID: string, outcome: Pick<Run, "status" | "reason" | "sessionID" | "agent">) {
    return this.change((data) => {
      const entry = data[ruleID]
      const run = entry?.state.runs.find((item) => item.id === runID)
      if (!entry || !run) return
      Object.assign(run, outcome)
      const counted = entry.state.starts.lastIndexOf(run.startedAt!)
      if (outcome.status !== "started" && counted >= 0) entry.state.starts.splice(counted, 1)
      if (outcome.status === "waiting") delete run.startedAt
    })
  }
}
