import { isActive, turnEnded, type AgentInfo, type SessionTimes } from "./agents.js"
import type { ActivityLog, Ended, Observed } from "./activity.js"
import { firstSight, type Stop } from "./dispatches.js"
import { globalState } from "./json-store.js"
import { QUIET_MS, stuckReason, type Run, type Stuck } from "./stuck.js"

export type RecorderDeps = {
  projectID: string
  log: ActivityLog
  read: () => Promise<
    Omit<Observed, "stuck" | "recent"> & {
      agents: AgentInfo[]
      recent: (Observed["recent"][number] & { command?: string })[]
      /** Which session started which agent, by the started agent's session. */
      startedBy: Record<string, string>
    }
  >
  willWake: (sessionID: string) => boolean
  /** A subagent is still working for this agent. */
  hasHelp: (sessionID: string) => Promise<boolean>
  sessionTimes: (sessionID: string) => Promise<SessionTimes | null | undefined>
  /** The feed or the flags changed. */
  changed: () => void
  /** An agent was flagged as stuck, or a flag went. */
  flagsMoved?: () => void
  /** How long an agent may be silent. Asked each time, because a person can change it. */
  quietMs?: () => number | undefined
  settleMs?: number
}

// Shared by the project's plugin instances: a tool call is heard by one of them only.
const sharedState = (projectID: string) => globalState(`recorder:${projectID}`, () => ({ flags: {} as Record<string, Stuck>, signs: {} as Record<string, number> }))

/** The stuck flags of a project, by session. Only a project whose plugin is loaded has any. */
export const stuckFlags = (projectID: string) => sharedState(projectID).flags

/**
 * Keeps the activity feed and the stuck flags of a project up to date: it reads the board after each change and every
 * few seconds, so a silent agent is noticed too.
 */
export function createRecorder(deps: RecorderDeps) {
  const quietMs = () => deps.quietMs?.() ?? QUIET_MS
  const shared = sharedState(deps.projectID)
  let pending: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  /** An agent it started is still at work. */
  const startedOne = (board: Awaited<ReturnType<RecorderDeps["read"]>>, id: string) =>
    board.agents.some((other) => board.startedBy[other.sessionID] === id && (isActive(other) || deps.willWake(other.sessionID)))

  const observe = async () => {
    let moved = false
    const added = await deps.log.observe(async () => {
      const board = await deps.read()
      const now = Date.now()
      const stuck: Record<string, Stuck> = {}
      for (const agent of board.agents) {
        const id = agent.sessionID
        const sign = shared.signs[id] ?? 0
        const runs: Run[] = board.recent
          .filter((r) => r.sessionID === id)
          .map((r) => ({ command: r.command ?? r.description, description: r.description, failed: r.exitCode !== 0 || r.timedOut || r.overBudget, cancelled: r.cancelled, at: r.finishedAt }))
        const flag = stuckReason({
          agent: { ...agent, lastActive: agent.lastActive === null ? null : Math.max(agent.lastActive, sign) },
          waiting:
            deps.willWake(id) ||
            board.questions.some((q) => q.sessionID === id && q.status === "pending") ||
            startedOne(board, id),
          runs,
          now,
          quietMs: quietMs(),
        })
        if (flag && !(flag.kind === "quiet" && (await deps.hasHelp(id)))) stuck[id] = flag
      }
      moved = JSON.stringify(stuck) !== JSON.stringify(shared.flags)
      shared.flags = stuck
      return { ...board, stuck }
    })
    if (added || moved) deps.changed()
    if (moved) deps.flagsMoved?.()
  }

  /** Reads the board soon. Changes come in bursts, so those within a second are read together. */
  const poke = () => {
    if (pending || stopped) return
    pending = setTimeout(() => {
      pending = undefined
      void observe().catch(() => undefined)
    }, 1000)
    pending.unref?.()
  }
  const timer = setInterval(poke, Math.max(1000, Math.min(15_000, quietMs() / 2)))
  timer.unref?.()
  poke()

  return {
    observe,
    poke,
    list: () => deps.log.list(),
    /** The agent, or a subagent working for it, just did something. */
    sign(sessionID: string) {
      shared.signs[sessionID] = Date.now()
    },
    signed: (sessionID: string) => shared.signs[sessionID],
    /** The agent with its warning, when it has one. */
    mark(agent: AgentInfo): AgentInfo {
      const flag = shared.flags[agent.sessionID]
      if (!flag || (flag.kind === "quiet" && isActive(agent))) return agent
      return { ...agent, stuck: { kind: flag.kind, reason: flag.reason, since: flag.since } }
    },
    prEnded(url: string, how: Ended) {
      deps.log.prEnded(url, how)
    },
    /** A turn of a session ended. An agent that something will still wake has not stopped. */
    async stopped(stop: Stop) {
      const name = (await deps.read()).names[stop.sessionID]
      if (!name || !firstSight(`activity:${deps.projectID}:${stop.id}`)) return
      if (stop.how === "finished") {
        await new Promise<void>((resolve) => void setTimeout(resolve, deps.settleMs ?? 2000).unref?.())
        if (!turnEnded((await deps.sessionTimes(stop.sessionID)) ?? undefined) || deps.willWake(stop.sessionID)) return
        if ((await deps.hasHelp(stop.sessionID)) || startedOne(await deps.read(), stop.sessionID)) return
      }
      const text = { finished: "Stopped", failed: "Failed", interrupted: "Was interrupted" }[stop.how]
      await deps.log.record({
        at: Date.now(),
        agent: name,
        kind: "agent",
        text: stop.detail ? `${text}: ${stop.detail}`.replace(/\s+/g, " ").slice(0, 200) : text,
        ...(stop.how === "failed" ? { tone: "danger" as const } : {}),
        session: stop.sessionID,
      })
      deps.changed()
    },
    dispose() {
      stopped = true
      clearTimeout(pending)
      clearInterval(timer)
      void deps.log.flush()
    },
  }
}
