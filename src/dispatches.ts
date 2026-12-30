import { lastSeen, type AgentInfo } from "./agents.js"
import { globalState, JsonStore } from "./json-store.js"

/** Longest part of an agent's last reply that is passed on. */
export const MAX_REPLY_CHARS = 4000

/** The session that started an agent. A quiet start's stop is not reported to it: whoever started it handles that. */
type Dispatch = string | { by: string; quiet: true }

const starters = (entries: Record<string, Dispatch>, keep: (entry: Dispatch) => boolean = () => true): Record<string, string> =>
  Object.fromEntries(Object.entries(entries).flatMap(([child, entry]) => (keep(entry) ? [[child, typeof entry === "string" ? entry : entry.by]] : [])))

/** Which session started which agent, by the started agent's session. */
export class DispatchStore extends JsonStore<Record<string, Dispatch>> {
  private async read() {
    const stored = await this.readRaw()
    return stored && typeof stored === "object" ? { ...stored } : {}
  }

  private entries() {
    return this.exclusive(() => this.read())
  }

  async all() {
    return starters(await this.entries())
  }

  /** The starts whose stop is reported to the one that started. */
  async reporting() {
    return starters(await this.entries(), (entry) => typeof entry === "string")
  }

  /** Records who started an agent, and forgets the agents that have no name any more: their sessions are gone. */
  add(child: string, by: string, names: Record<string, string>, { quiet }: { quiet?: boolean } = {}) {
    return this.exclusive(async () => {
      const kept = Object.entries(await this.read()).filter(([id]) => names[id])
      await this.persist({ ...Object.fromEntries(kept), [child]: quiet ? { by, quiet } : by })
    })
  }
}

/** How a turn ended, from OpenCode's session.execution.* events. */
export type Stop = { id: string; sessionID: string; how: "finished" | "failed" | "interrupted"; detail?: string }

type StopEvent = { id?: string; type?: string; data?: { sessionID?: string; reason?: string; error?: { message?: string } } }

const INTERRUPTED: Record<string, string> = {
  user: "the human stopped it",
  shutdown: "OpenCode was shut down",
  inactivity: "it was inactive for too long",
}

/** Undefined for an event that does not end the agent's work: a turn that was superseded goes on as another one. */
export function readStop(event: unknown): Stop | undefined {
  const { id, type, data } = (event ?? {}) as StopEvent
  if (!id || !data?.sessionID) return undefined
  const stop = { id, sessionID: data.sessionID }
  if (type === "session.execution.succeeded") return { ...stop, how: "finished" }
  if (type === "session.execution.failed") return { ...stop, how: "failed", detail: data.error?.message }
  if (type === "session.execution.interrupted" && data.reason !== "superseded")
    return { ...stop, how: "interrupted", detail: INTERRUPTED[data.reason ?? ""] ?? data.reason }
  return undefined
}

/**
 * True the first time an event is seen. A project can have several plugin instances at once (its main folder and each
 * worktree). Each hears the events of its own folder's sessions, and an older OpenCode sends every event to all of them.
 */
export function firstSight(id: string) {
  const seen = globalState("agent-stops", () => new Set<string>())
  if (seen.has(id)) return false
  seen.add(id)
  if (seen.size > 500) seen.delete(seen.values().next().value!)
  return true
}

type ContextMessage = { type?: string; time?: { created?: number }; content?: unknown }

/** The text of an agent's last reply, or undefined when it wrote none since `since`. */
export function lastReply(messages: readonly unknown[], since = 0): string | undefined {
  for (const message of messages.toReversed() as ContextMessage[]) {
    if (message.type !== "assistant" || !Array.isArray(message.content)) continue
    if ((message.time?.created ?? 0) < since) return undefined
    const text = (message.content as { type?: string; text?: string }[])
      .filter((part) => part.type === "text" && part.text)
      .map((part) => part.text)
      .join("\n\n")
      .trim()
    if (text) return text.length > MAX_REPLY_CHARS ? `${text.slice(0, MAX_REPLY_CHARS)}\n\n[Cut: the reply is ${text.length} characters]` : text
  }
  return undefined
}

const list = (label: string, items: string[]) => (items.length ? [`- ${label}: ${items.join("; ")}`] : [])

const openWork = (agent: Pick<AgentInfo, "tasks" | "prs"> | undefined, questions: string[]) => [
  ...list("Waiting for the human to answer", questions.map((q) => `"${q}"`)),
  ...list("Open tasks", (agent?.tasks ?? []).map((t) => `${t.title} [${t.status}]`)),
  ...list("Pull requests", (agent?.prs ?? []).map((p) => `${p.url} [${p.state}]`)),
]

/** What the agent that started another one reads when that one stops. */
export function formatStop(input: { name: string; stop: Stop; reply?: string; agent?: AgentInfo; questions: string[]; deleted?: boolean }) {
  const { name, stop, reply } = input
  if (input.deleted)
    return [
      `# ${name} Was Deleted`,
      `${name}, an agent you started, is gone: its session was deleted, and its replies with it.`,
      "This report is automatic.",
    ].join("\n\n")
  const title = { finished: `${name} Stopped`, failed: `${name} Failed`, interrupted: `${name} Was Interrupted` }[stop.how]
  const how = {
    finished: "ended its turn, and no command of its own is left to wake it",
    failed: "stopped on an error",
    interrupted: "was cut off before it ended its turn",
  }[stop.how]
  const open = openWork(input.agent, input.questions)
  return [
    `# ${title}`,
    `${name}, an agent you started, ${how}${stop.detail ? `: ${stop.detail}` : "."}`,
    ...(open.length ? [`## Still open\n\n${open.join("\n")}`] : []),
    `## Its last reply\n\n${reply ?? "It wrote none in this turn."}`,
    `This report is automatic. To give ${name} more work or an answer, call board_agent_send with \`to: "${name}"\`. If nothing is left for it to do, do not answer.`,
  ].join("\n\n")
}

export type StatusJob = { id: string; description: string; state: "queued" | "running"; paused?: boolean }

export type AgentStatus = {
  name: string
  me: boolean
  startedBy?: string
  role?: string
  /** Undefined for an agent that was not active lately and has nothing open. */
  agent?: AgentInfo
  jobs: StatusJob[]
  /** Its subagents that are in a turn now. */
  subagents?: string[]
  questions: string[]
}

/** One agent as board_agent_status shows it. */
export function formatStatus({ name, me, startedBy, role, agent, jobs, subagents, questions }: AgentStatus, now: number) {
  const state = agent ? lastSeen(agent, now) : "nothing open, not active lately"
  return [
    `${name}${me ? " (you)" : ""}${role ? `, ${role}` : ""}: ${state}${startedBy ? `, started by ${startedBy}` : ""}`,
    ...list("Commands", jobs.map((j) => `${j.description} (${j.id}) [${j.paused ? "paused" : j.state}]`)),
    ...list("Subagents at work", subagents ?? []),
    ...openWork(agent, questions),
  ].join("\n")
}
