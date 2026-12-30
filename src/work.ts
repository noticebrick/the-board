import { KINDS, type Action } from "./action-text.js"
import type { ActivityItem } from "./activity.js"
import { isActive, type AgentInfo } from "./agents.js"
import type { Goal } from "./goals.js"
import type { JobInfo, Recent } from "./queue.js"
import type { Question } from "./questions.js"
import type { Entry } from "./store.js"
import { isClosed, type Task } from "./tasks.js"

/**
 * What each task that is not finished is waiting for, what runs for it now and what was done, from what the board already
 * knows: nothing is asked of an agent. The server works it out, and the panel, the web board and the terminal view draw it.
 */

export type Wait = { text: string; since?: number; /** The human is the one it waits for. */ you?: true }
export type Running = { kind: "turn" | "command" | "subagent" | "pr"; text: string; since?: number; /** The last sign of life. */ seen?: number }
export type Done = { text: string; at: number; failed?: true }

export type TaskWork = {
  task: string
  /** The task says it waits (needs you, blocked, in review, ready), so what it waits for goes first. */
  held?: true
  waits: Wait[]
  now: Running[]
  done: Done[]
  /** The task says it is being worked on and nothing runs for it: when its agent was last active, or null. */
  idle?: number | null
  stuck?: string
}

export type Sign = { since?: number; seen?: number }
export type Helper = { title: string } & Sign

export type WorkInput = {
  tasks: Task[]
  entries: Entry[]
  questions: Question[]
  jobs: Pick<JobInfo, "id" | "description" | "weight" | "sessionID" | "state" | "queuedAt" | "startedAt" | "paused">[]
  recent: Pick<Recent, "id" | "description" | "sessionID" | "exitCode" | "timedOut" | "cancelled" | "finishedAt">[]
  agents: AgentInfo[]
  /** Agent names by session. */
  names: Record<string, string>
  /** The turn each agent is in: since when, and its last sign of life. */
  turns: Record<string, Sign>
  /** The subagents in a turn now, by main agent. */
  helpers: Record<string, Helper[]>
  /** Agents that report to the one that started them when they stop: the starter by the started one. */
  reporting: Record<string, string>
  goals: Pick<Goal, "steps">[]
  /** What the board started on issues and pull requests and is still at it. */
  actions?: Pick<Action, "kind" | "url" | "agent" | "sessionID" | "startedAt">[]
  activity: Pick<ActivityItem, "kind" | "task" | "text" | "at">[]
}

const AT_WORK = ["working", "verifying"]
const HELD = ["waiting_human", "blocked", "in_review", "ready"]
const DONE_KEPT = 5

const short = (text: string, max = 90) => {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}
const since = (task: Task) => task.statusAt ?? task.updatedAt
const recentFirst = (tasks: Task[]) => tasks.toSorted((a, b) => b.updatedAt - a.updatedAt)

/**
 * The one task of a session that its turn, commands and subagents are shown on. An agent with several tasks is on one of
 * them: the one it touched last, and the subtask before the task above it.
 */
function frontTasks(tasks: Task[]) {
  const front: Record<string, Task> = {}
  const open = tasks.filter((t) => !t.archived && t.sessionID && !isClosed(t))
  const byID = new Map(tasks.map((t) => [t.id, t]))
  for (const session of new Set(open.map((t) => t.sessionID!))) {
    const mine = open.filter((t) => t.sessionID === session)
    const working = mine.filter((t) => AT_WORK.includes(t.status))
    const candidates = working.length ? working : mine.filter((t) => HELD.includes(t.status))
    const above = new Set<string>()
    for (const task of candidates) for (let up = byID.get(task.parent ?? ""), depth = 0; up && depth < 20; up = byID.get(up.parent ?? ""), depth++) above.add(up.id)
    const first = recentFirst(candidates.filter((t) => !above.has(t.id)))[0]
    if (first) front[session] = first
  }
  return front
}

export function taskWork(input: WorkInput): TaskWork[] {
  const front = frontTasks(input.tasks)
  const byID = new Map(input.tasks.map((t) => [t.id, t]))
  const agentOf = new Map(input.agents.map((a) => [a.sessionID, a]))
  const nameOf = (session: string) => input.names[session] ?? "The agent"
  /** A question is about the task that says it needs the human, else the one the agent is on. */
  const askedOn = (session: string) => recentFirst(input.tasks.filter((t) => !t.archived && t.sessionID === session && t.status === "waiting_human"))[0] ?? front[session]
  const pending = input.questions.filter((q) => q.status === "pending").toSorted((a, b) => a.askedAt - b.askedAt)

  const result: TaskWork[] = []
  for (const task of input.tasks) {
    if (task.archived || isClosed(task)) continue
    const session = task.sessionID ?? undefined
    const mine = !!session && front[session]?.id === task.id
    const agent = session ? agentOf.get(session) : undefined
    const held = HELD.includes(task.status)
    const waits: Wait[] = []
    const now: Running[] = []
    const done: Done[] = []

    for (const q of pending)
      if (askedOn(q.sessionID)?.id === task.id) waits.push({ text: `Waiting for your answer: ${short(q.question)}`, since: q.askedAt, you: true })

    for (const entry of input.entries) {
      if (entry.task !== task.id) continue
      const name = entry.pr ? `#${entry.pr}` : "the PR"
      const at = entry.updatedAt
      // Another agent the board started on it, say to review it.
      const others = (input.actions ?? []).filter((a) => a.sessionID !== session && a.url?.toLowerCase() === entry.url.toLowerCase())
      for (const other of others) waits.push({ text: `Waiting for ${other.agent}, who is ${KINDS[other.kind].doing} ${name}`, since: other.startedAt })
      if (entry.state === "waiting_review" && others.length) continue
      if (entry.state === "waiting_ci") waits.push({ text: `Waiting for CI on ${name}`, since: at })
      else if (entry.state === "waiting_review") waits.push({ text: `Waiting for a review of ${name}`, since: at })
      else if (entry.state === "ready_to_merge") waits.push({ text: `Waiting for you to merge ${name}`, since: at, you: true })
      else if (entry.state === "waiting_human") waits.push({ text: `Waiting for you on ${name}${entry.note ? `: ${short(entry.note)}` : ""}`, since: at, you: true })
      else if (entry.state === "blocked") waits.push({ text: `${name} is blocked${entry.note ? `: ${short(entry.note)}` : ""}`, since: at })
      else if (entry.state === "fixing_ci") now.push({ kind: "pr", text: `Fixing CI on ${name}`, since: at })
      else if (entry.state === "addressing_review") now.push({ kind: "pr", text: `Answering the review of ${name}`, since: at })
      else if (entry.state === "resolving_conflicts") now.push({ kind: "pr", text: `Resolving conflicts on ${name}`, since: at })
    }

    if (mine) {
      const jobs = input.jobs.filter((job) => job.sessionID === session)
      for (const job of jobs) {
        const name = `"${short(job.description, 50)}"`
        if (job.paused) waits.push({ text: `Waiting for the paused command ${name}`, since: job.startedAt ?? job.queuedAt, you: true })
        else if (job.state === "queued") waits.push({ text: `Waiting for ${name} to start in the queue`, since: job.queuedAt })
        else if (job.weight === "watch") waits.push({ text: `Waiting for the watcher ${name}`, since: job.startedAt ?? job.queuedAt })
        else now.push({ kind: "command", text: `Running ${name}`, since: job.startedAt ?? job.queuedAt })
      }
      if (agent?.busy) now.push({ kind: "turn", text: `${agent.name} is working`, ...input.turns[session] })
      for (const helper of input.helpers[session] ?? []) now.push({ kind: "subagent", text: `Subagent "${short(helper.title, 50)}"`, since: helper.since, seen: helper.seen })
      for (const [child, by] of Object.entries(input.reporting)) {
        const other = agentOf.get(child)
        if (by !== session || !other || !isActive(other)) continue
        waits.push({ text: `Waiting for ${other.name}${other.tasks[0] ? ` to finish "${short(other.tasks[0].title, 50)}"` : " to report"}`, since: input.turns[child]?.since })
      }
    }

    for (const goal of input.goals) {
      const step = goal.steps.find((s) => s.taskID === task.id)
      if (!step) continue
      if (step.state === "waiting")
        for (const before of goal.steps.filter((s) => step.after.includes(s.id) && s.state !== "done" && s.state !== "cancelled"))
          waits.push({ text: `Waiting for the step "${short(before.title, 50)}"` })
      else if (step.state === "ready") waits.push({ text: "Waiting for a free agent" })
      else if (step.state === "reviewing") waits.push({ text: `Waiting for the review by ${nameOf(step.reviewer ?? "")}` })
      else if (step.ask) waits.push({ text: `Waiting for your decision: ${short(step.ask)}`, you: true })
      else if ((step.state === "failed" || step.state === "blocked") && step.reason) waits.push({ text: `Step ${step.state}: ${short(step.reason)}` })
    }

    const named = task.waitsFor ? byID.get(task.waitsFor.toLowerCase()) : undefined
    if (named && !isClosed(named)) waits.push({ text: `Waiting for "${short(named.title, 50)}"${named.sessionID && named.sessionID !== session ? ` (${nameOf(named.sessionID)})` : ""}`, since: since(task) })
    else if (task.waitsFor && !named) waits.push({ text: `Waiting for ${short(task.waitsFor)}`, since: since(task) })

    const below = input.tasks.filter((t) => t.parent === task.id)
    if (now.length === 0 && waits.length === 0)
      for (const child of below)
        if (!child.archived && [...AT_WORK, ...HELD].includes(child.status)) waits.push({ text: `Waiting for the subtask "${short(child.title, 50)}"`, since: since(child) })

    if (task.status === "waiting_human" && !waits.some((w) => w.you))
      waits.unshift({ text: task.note ? `Waiting for you: ${short(task.note)}` : "Waiting for you", since: since(task), you: true })
    if (task.status === "blocked" && waits.length === 0) waits.push({ text: task.note ? `Blocked: ${short(task.note)}` : "Blocked", since: since(task) })

    const atWork = AT_WORK.includes(task.status)
    if (atWork && now.length === 0 && waits.length === 0 && session && !mine && front[session] && agent && isActive(agent))
      waits.push({ text: `Waiting for ${agent.name}, who is on "${short(front[session]!.title, 50)}"` })

    for (const child of below) if (child.status === "completed") done.push({ text: `"${short(child.title, 50)}" completed`, at: since(child) })
    for (const item of input.activity) if (item.kind === "pr" && item.task === task.id && /^PR( #\d+)? merged:/.test(item.text)) done.push({ text: short(item.text), at: item.at })
    if (atWork || held) {
      if (mine)
        for (const row of input.recent) {
          if (row.sessionID !== session || row.cancelled || row.finishedAt < task.createdAt) continue
          const failed = row.timedOut || row.exitCode !== 0
          done.push({ text: `"${short(row.description, 50)}" ${failed ? "failed" : "finished"}`, at: row.finishedAt, ...(failed ? { failed: true as const } : {}) })
        }
      for (const q of input.questions)
        if (q.status === "answered" && (q.answeredAt ?? 0) >= task.createdAt && askedOn(q.sessionID)?.id === task.id) done.push({ text: `You answered "${short(q.question, 60)}"`, at: q.answeredAt! })
    }

    const idle = atWork && now.length === 0 && waits.length === 0
    const stuck = mine ? agent?.stuck?.reason : undefined
    if (!waits.length && !now.length && !idle && !stuck && !((atWork || held) && done.length)) continue
    result.push({
      task: task.id,
      ...(held ? { held: true as const } : {}),
      waits: waits.toSorted((a, b) => Number(!!b.you) - Number(!!a.you)),
      now,
      done: done.toSorted((a, b) => b.at - a.at).slice(0, DONE_KEPT),
      ...(idle ? { idle: agent?.lastActive ?? null } : {}),
      ...(stuck ? { stuck } : {}),
    })
  }
  return result
}

/** "40s", "12m", "5h", "3d". */
export function span(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : s < 172800 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`
}

const timed = (text: string, at: number | undefined, now: number) => (at === undefined ? text : `${text} · ${span(now - at)}`)

/** The one line a task's row shows. */
export function workLine(work: TaskWork, now: number): { text: string; alert?: true } | undefined {
  const [first] = work.waits
  if (first?.you) return { text: timed(first.text, first.since, now), alert: true }
  if (work.stuck) return { text: `Looks stuck: ${work.stuck}`, alert: true }
  const commands = work.now.filter((r) => r.kind === "command")
  const helpers = work.now.filter((r) => r.kind === "subagent")
  const also = helpers.length ? ` · ${helpers.length === 1 ? "1 subagent" : `${helpers.length} subagents`}` : ""
  if (first && (work.held || work.now.length === 0)) return { text: timed(first.text, first.since, now) }
  if (commands.length) return { text: `${timed(commands[0]!.text, commands[0]!.since, now)}${also}` }
  if (helpers.length) return { text: timed(helpers.length === 1 ? helpers[0]!.text : `${helpers.length} subagents working`, helpers[0]!.since, now) }
  if (work.now.length) return { text: timed(work.now[0]!.text, work.now[0]!.since, now) }
  if (work.idle !== undefined) return { text: work.idle === null ? "Nothing running" : `Nothing running · last active ${span(now - work.idle)} ago` }
  if (work.done.length) return { text: `${work.done[0]!.text} · ${span(now - work.done[0]!.at)} ago` }
  return undefined
}

export type WorkSection = { heading: "Now" | "Waiting" | "Done"; lines: { text: string; alert?: true }[] }

/** Everything about one task, for when it is opened. */
export function workSections(work: TaskWork, now: number): WorkSection[] {
  const sign = (at: number | undefined) => (at === undefined ? "" : now - at < 60_000 ? " · active now" : ` · last sign ${span(now - at)} ago`)
  const running: WorkSection["lines"] = work.now.map((r) => ({ text: `${timed(r.text, r.since, now)}${sign(r.seen)}` }))
  if (work.stuck) running.unshift({ text: `Looks stuck: ${work.stuck}`, alert: true })
  if (work.idle !== undefined) running.push({ text: work.idle === null ? "Nothing running" : `Nothing running · last active ${span(now - work.idle)} ago` })
  const sections: WorkSection[] = [
    { heading: "Now", lines: running },
    { heading: "Waiting", lines: work.waits.map((w) => ({ text: timed(w.text.replace(/^Waiting for /, "For "), w.since, now), ...(w.you ? { alert: true as const } : {}) })) },
    { heading: "Done", lines: work.done.map((d) => ({ text: `${d.text} · ${span(now - d.at)} ago`, ...(d.failed ? { alert: true as const } : {}) })) },
  ]
  return sections.filter((section) => section.lines.length)
}
