import type { AgentInfo } from "./agents.js"

/** How long an agent with unfinished work may be silent before it is flagged. */
export const QUIET_MS = 15 * 60_000
const FAILS = 3
const FAILING_KEEP_MS = 24 * 60 * 60_000

/** `key` names one episode: it stays the same while the agent stays stuck for the same reason. */
export type Stuck = { kind: "quiet" | "failing"; reason: string; since: number; key: string }

/** A finished command of one agent. `command` is the same for two runs of the same command line in the same folder. */
export type Run = { command: string; description: string; failed: boolean; cancelled: boolean; at: number }

export function stuckReason(input: {
  agent: Pick<AgentInfo, "busy" | "running" | "lastActive" | "tasks">
  /** Something will still move it on: a queued command, a message on its way, an open question or an agent it started. */
  waiting: boolean
  runs: Run[]
  now: number
  quietMs?: number
}): Stuck | undefined {
  const { agent, now } = input
  const runs = input.runs.filter((run) => !run.cancelled).toSorted((a, b) => b.at - a.at)
  const last = runs[0]
  if (last?.failed && now - last.at < FAILING_KEEP_MS) {
    const end = runs.findIndex((run) => !run.failed || run.command !== last.command)
    const streak = end < 0 ? runs : runs.slice(0, end)
    if (streak.length >= FAILS) {
      const since = streak.at(-1)!.at
      return { kind: "failing", reason: `"${last.description}" failed ${streak.length} times in a row`, since, key: `failing:${since}` }
    }
  }
  if (agent.busy || agent.running > 0 || input.waiting || agent.lastActive === null || now - agent.lastActive < (input.quietMs ?? QUIET_MS)) return undefined
  const open = agent.tasks.filter((task) => task.status === "working" || task.status === "verifying")
  if (open.length === 0) return undefined
  const what = open.length === 1 ? `task "${open[0]!.title}"` : `${open.length} tasks`
  return { kind: "quiet", reason: `Quiet with unfinished ${what}`, since: agent.lastActive, key: `quiet:${agent.lastActive}` }
}
