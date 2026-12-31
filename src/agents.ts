import type { ResumeRow } from "./resume-text.js"
import type { Entry } from "./store.js"
import { isClosed, type Task, type TaskStatusID } from "./tasks.js"

export type AgentInfo = {
  sessionID: string
  name: string
  /** True while the session is running a turn. */
  busy: boolean
  /** How many queued commands of the agent are running right now (watchers that only wait are not counted). */
  running: number
  /** How many subagents of the agent are in a turn right now. Left out when none is. */
  helpers?: number
  /** The name of the role it was started with. */
  role?: string
  /** True when the human only shows it as that role (see agent-labels.ts). */
  shownAs?: true
  /** The name of the agent that started it. */
  startedBy?: string
  /** When the agent last did something: now while it is busy, null when the session does not say. */
  lastActive: number | null
  /** Its tasks that are not closed or archived, the ones in progress first. */
  tasks: { id: string; title: string; status: TaskStatusID }[]
  /** Its pull requests on the board. */
  prs: { url: string; pr: number | null; title: string; state: string }[]
  /** Set when the agent looks stuck (see stuck.ts). */
  stuck?: { kind: "quiet" | "failing"; reason: string; since: number }
  /** Set while an error has it or a subagent stopped (see resume.ts). Such an agent is listed. */
  resume?: ResumeRow[]
}

/** Before the name of a rule, where the board records who started an agent. */
export const RULE = "rule:"

/** The name of who started an agent: another agent, or a rule. */
export const starterName = (names: Record<string, string>, by: string | undefined) => (by?.startsWith(RULE) ? by.slice(RULE.length) : names[by ?? ""])

/** The times OpenCode keeps for a session. `busy` is when the last turn started and `idle` when the last one ended. */
export type SessionTimes = { updated?: number; busy?: number; idle?: number; archived?: number }

/** A turn that started and never ended: a session that crashed or was cut off, not one that is working. */
const STUCK_MS = 10 * 60_000
/** An agent with nothing open is listed while it was active within this long. */
const RECENT_MS = 24 * 60 * 60_000

/** An agent is active while its session or a subagent's runs a turn, or one of its queued commands runs. */
export const isActive = (agent: Pick<AgentInfo, "busy" | "running" | "helpers">) => agent.busy || agent.running > 0 || !!agent.helpers

/** The jobs of the queue that say an agent is at work: running, not paused, and not a watcher that only waits. */
export const runningJobs = (jobs: { sessionID: string; state: string; weight: string; paused?: boolean }[]) => {
  const count: Record<string, number> = {}
  for (const job of jobs) if (job.state === "running" && !job.paused && job.weight !== "watch") count[job.sessionID] = (count[job.sessionID] ?? 0) + 1
  return count
}

/** "now", "40s ago", "12m ago", "5h ago", "3d ago", or "unknown" when the session does not say. */
export function lastSeen(agent: Pick<AgentInfo, "busy" | "running" | "helpers" | "lastActive">, now: number) {
  if (agent.busy) return "working now"
  if (agent.running > 0) return agent.running === 1 ? "running a command" : `running ${agent.running} commands`
  if (agent.helpers) return agent.helpers === 1 ? "1 subagent working" : `${agent.helpers} subagents working`
  if (agent.lastActive === null) return "activity unknown"
  const s = Math.max(0, Math.round((now - agent.lastActive) / 1000))
  const span = s < 5 ? "just now" : s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)}m ago` : s < 172800 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`
  return span === "just now" ? span : `active ${span}`
}

const RANK: Record<TaskStatusID, number> = { waiting_human: 0, working: 1, verifying: 2, blocked: 3, ready: 4, in_review: 5, pending: 6, paused: 7, completed: 8, cancelled: 9 }

/**
 * True when OpenCode says the session's last turn has ended: it has never run one, or its last idle is not before its last busy.
 * Nothing can be running in such a session, so a tool call the board still counts there is one whose end it never heard.
 */
export function turnEnded(time: SessionTimes | undefined): boolean {
  if (!time) return false
  return time.busy === undefined || (time.idle ?? 0) >= time.busy
}

export function activity(time: SessionTimes | undefined, now: number): { busy: boolean; lastActive: number | null } {
  if (!time) return { busy: false, lastActive: null }
  const started = time.busy !== undefined && time.busy > (time.idle ?? 0)
  const busy = started && now - (time.updated ?? time.busy!) < STUCK_MS
  if (busy) return { busy, lastActive: now }
  // A turn that never ended has no end time: the last thing it did is the last time the session changed.
  return { busy, lastActive: started ? (time.updated ?? time.busy ?? null) : (time.idle ?? time.updated ?? time.busy ?? null) }
}

/**
 * Who is doing what. `times` has an entry for every named session: undefined when OpenCode could not be asked, null
 * when the session no longer exists (that agent is left out).
 */
export function buildAgents(input: {
  names: Record<string, string>
  tasks: Task[]
  entries: Entry[]
  times: Record<string, SessionTimes | null | undefined>
  /** Running commands per session, see runningJobs. */
  running?: Record<string, number>
  /** Subagents in a turn per main agent. */
  helpers?: Record<string, number>
  /** Role names per session. */
  roles?: Record<string, string>
  /** The roles the human shows agents as. One the agent was started with goes first. */
  labels?: Record<string, string>
  /** Which session started which, by the started one. */
  startedBy?: Record<string, string>
  /** What the board does about errors, per main agent. */
  resume?: Record<string, ResumeRow[]>
  now: number
}): AgentInfo[] {
  const agents: AgentInfo[] = []
  for (const [sessionID, name] of Object.entries(input.names)) {
    const time = input.times[sessionID]
    if (time === null) continue
    const turn = activity(time, input.now)
    const running = input.running?.[sessionID] ?? 0
    const busy = turn.busy
    const helpers = input.helpers?.[sessionID] ?? 0
    const atWork = isActive({ busy, running, helpers })
    // An archived session was put away by the human. It comes back when it is unarchived, so it keeps its name.
    if (time?.archived && !atWork) continue
    // A command or a subagent that is running is activity too, so the agent was last active just now.
    const lastActive = running > 0 || helpers > 0 ? input.now : turn.lastActive
    const tasks = input.tasks
      .filter((t) => t.sessionID === sessionID && !t.archived && !isClosed(t))
      .toSorted((a, b) => RANK[a.status] - RANK[b.status] || b.updatedAt - a.updatedAt)
      .map((t) => ({ id: t.id, title: t.title, status: t.status }))
    const prs = input.entries
      .filter((e) => e.sessionID === sessionID)
      .toSorted((a, b) => b.updatedAt - a.updatedAt)
      .map((e) => ({ url: e.url, pr: e.pr, title: e.title, state: e.state as string }))
    const given = input.roles?.[sessionID]
    const role = given ?? input.labels?.[sessionID]
    const startedBy = starterName(input.names, input.startedBy?.[sessionID])
    const recent = lastActive !== null && input.now - lastActive < RECENT_MS
    const resume = input.resume?.[sessionID]
    if (!atWork && !recent && !resume && tasks.length === 0 && prs.length === 0) continue
    agents.push({ sessionID, name, busy, running, ...(helpers ? { helpers } : {}), ...(role ? { role } : {}), ...(role && !given ? { shownAs: true as const } : {}), ...(startedBy ? { startedBy } : {}), lastActive, tasks, prs, ...(resume ? { resume } : {}) })
  }
  return agents.toSorted(
    (a, b) => Number(isActive(b)) - Number(isActive(a)) || Number(b.busy) - Number(a.busy) || (b.lastActive ?? 0) - (a.lastActive ?? 0) || a.name.localeCompare(b.name),
  )
}
