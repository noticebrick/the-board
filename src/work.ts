import { KINDS, sameURL, type Action } from "./action-text.js"
import type { ActivityItem } from "./activity.js"
import { isActive, type AgentInfo } from "./agents.js"
import type { Goal, GoalStep } from "./goals.js"
import type { JobInfo, Recent } from "./queue.js"
import type { Question } from "./questions.js"
import type { ResumeRow } from "./resume-text.js"
import type { Entry } from "./store.js"
import { isClosed, type Task } from "./tasks.js"

/**
 * What each task that is not finished is waiting for, what runs for it now and what was done, from what the board already
 * knows: nothing is asked of an agent. The server works it out, and the panel, the web board and the terminal view draw it.
 * What a session waits for (`agentWaits`, the pill above its chat) comes from the same rules.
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
export type Helper = { title: string; sessionID?: string } & Sign

/** One thing a session waits for, or that runs for it. */
export type Item = {
  kind: "question" | "resume" | "command" | "subagent" | "agent" | "goal" | "pr"
  /** In a few words, what follows "Waiting for". */
  name: string
  /** The roadmap's line. */
  text: string
  since?: number
  seen?: number
  you?: true
  /** It goes on by itself: a running command, a subagent at work, a pull request being fixed. */
  running?: true
  note?: "queued" | "paused"
  /** What it leads to. */
  job?: string
  sessionID?: string
  question?: string
  url?: string
  pr?: number
  resume?: ResumeRow
}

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

// Nothing is left in it as `undefined`, which the schema of `waits` refuses.
const waitFor = (kind: Item["kind"], name: string, rest: Partial<Item> = {}) =>
  Object.fromEntries(Object.entries({ kind, name, text: `Waiting for ${name}`, ...rest }).filter(([, value]) => value !== undefined)) as Item

const questionItem = (q: Question): Item =>
  waitFor("question", short(q.question), { text: `Waiting for your answer: ${short(q.question)}`, since: q.askedAt, you: true, question: q.id, sessionID: q.sessionID })

const commandsOf = (jobs: WorkInput["jobs"], session: string) =>
  jobs
    .filter((job) => job.sessionID === session)
    .map((job): Item => {
      const name = short(job.description, 50)
      const base = { job: job.id, sessionID: session, since: job.startedAt ?? job.queuedAt }
      if (job.paused) return waitFor("command", name, { ...base, text: `Waiting for the paused command "${name}"`, you: true, note: "paused" })
      if (job.state === "queued") return waitFor("command", name, { ...base, since: job.queuedAt, text: `Waiting for "${name}" to start in the queue`, note: "queued" })
      if (job.weight === "watch") return waitFor("command", name, { ...base, text: `Waiting for the watcher "${name}"` })
      return waitFor("command", name, { ...base, text: `Running "${name}"`, running: true })
    })

const subagentsOf = (helpers: Helper[]) =>
  helpers.map((helper) => {
    const name = short(helper.title, 50)
    return waitFor("subagent", name, { text: `Subagent "${name}"`, since: helper.since, seen: helper.seen, sessionID: helper.sessionID, running: true })
  })

/** The agents this session started that will still report to it. */
const reportersOf = (input: Pick<WorkInput, "reporting" | "agents" | "jobs" | "turns">, session: string) =>
  Object.entries(input.reporting).flatMap(([child, by]) => {
    const other = by === session ? input.agents.find((agent) => agent.sessionID === child) : undefined
    // One that is between turns reports once its command has finished, or the board has continued it after an error.
    if (!other || !(isActive(other) || input.jobs.some((job) => job.sessionID === child) || other.resume?.some((row) => row.state !== "stopped"))) return []
    const text = `Waiting for ${other.name}${other.tasks[0] ? ` to finish "${short(other.tasks[0].title, 50)}"` : " to report"}`
    return [waitFor("agent", other.name, { text, since: input.turns[child]?.since, sessionID: child })]
  })

/** What a pull request of the session waits for, or what is being done about it. */
function prItems(entry: Entry, session: string | undefined, actions: WorkInput["actions"]): Item[] {
  const name = entry.pr ? `#${entry.pr}` : "the PR"
  const at = entry.updatedAt
  const about = { url: entry.url, ...(entry.pr ? { pr: entry.pr } : {}) }
  const wait = (what: string, rest: Partial<Item> = {}) => waitFor("pr", what, { since: at, ...about, ...rest })
  const doing = (text: string) => wait(name, { text: `${text} ${name}`, running: true })
  // Another agent the board started on it, say to review it.
  const others = (actions ?? []).filter((a) => a.sessionID !== session && sameURL(a.url, entry.url))
  const items = others.map((other) =>
    wait(`${other.agent} on ${name}`, { text: `Waiting for ${other.agent}, who is ${KINDS[other.kind].doing} ${name}`, since: other.startedAt, sessionID: other.sessionID }),
  )
  if (entry.state === "waiting_review" && others.length) return items
  const note = entry.note ? `: ${short(entry.note)}` : ""
  if (entry.state === "waiting_ci") items.push(wait(`CI on ${name}`))
  else if (entry.state === "waiting_review") items.push(wait(`a review of ${name}`))
  else if (entry.state === "ready_to_merge") items.push(wait(`you to merge ${name}`, { you: true }))
  else if (entry.state === "waiting_human") items.push(wait(`you on ${name}`, { text: `Waiting for you on ${name}${note}`, you: true }))
  else if (entry.state === "blocked") items.push(wait(`blocked ${name}`, { text: `${name} is blocked${note}` }))
  else if (entry.state === "fixing_ci") items.push(doing("Fixing CI on"))
  else if (entry.state === "addressing_review") items.push(doing("Answering the review of"))
  else if (entry.state === "resolving_conflicts") items.push(doing("Resolving conflicts on"))
  return items
}

/** What a step of a goal waits for. */
function stepItems(goal: Pick<Goal, "steps">, step: GoalStep, nameOf: (session: string) => string): Item[] {
  const items: Item[] = []
  if (step.state === "waiting")
    for (const before of goal.steps.filter((s) => step.after.includes(s.id) && s.state !== "done" && s.state !== "cancelled"))
      items.push(waitFor("goal", short(before.title, 50), { text: `Waiting for the step "${short(before.title, 50)}"` }))
  else if (step.state === "ready") items.push(waitFor("goal", "a free agent"))
  else if (step.state === "reviewing") items.push(waitFor("goal", `the review by ${nameOf(step.reviewer ?? "")}`, { sessionID: step.reviewer }))
  else if (step.ask) items.push(waitFor("goal", "your decision", { text: `Waiting for your decision: ${short(step.ask)}`, you: true }))
  else if ((step.state === "failed" || step.state === "blocked") && step.reason) items.push(waitFor("goal", `the ${step.state} step`, { text: `Step ${step.state}: ${short(step.reason)}` }))
  return items
}

/** What the agent that leads a goal waits for, once its turn is over. */
function leadItems(goal: Goal): Item[] {
  if (goal.status === "awaiting_approval") return [waitFor("goal", "your approval", { you: true })]
  if (goal.status === "paused") return [waitFor("goal", "the paused goal", { you: true })]
  if (goal.status !== "running") return []
  const atWork = goal.steps.filter((step) => step.state === "working" || step.state === "reviewing")
  if (atWork.length) return atWork.map((step) => waitFor("goal", short(step.title, 50), { sessionID: step.state === "reviewing" ? step.reviewer : step.worker }))
  if (goal.steps.some((step) => step.ask)) return [waitFor("goal", "your decision", { you: true })]
  return goal.steps.some((step) => step.state === "ready" || step.state === "waiting") ? [waitFor("goal", "a free agent")] : []
}

export type AgentWaitInput = Pick<WorkInput, "entries" | "questions" | "jobs" | "agents" | "names" | "reporting" | "turns" | "actions"> & {
  /** The subagents in a turn now that work for this session. */
  subagents: Helper[]
  /** What the board means to continue after an error: of the agent and its subagents. */
  resume: ResumeRow[]
  member?: { goal: Goal; role: "coordinator" | "worker" | "reviewer" | "former"; step?: string }
}

const KIND_ORDER: Item["kind"][] = ["command", "subagent", "agent", "goal", "pr"]
const rank = (item: Item) => (item.kind === "question" ? 0 : item.kind === "resume" ? 1 : item.you ? 2 : 3 + KIND_ORDER.indexOf(item.kind))

/**
 * What one session waits for, the thing that matters most first. A subagent's session gets only what is its own: the results
 * of its commands and the answers to its questions go to its main agent.
 */
export function agentWaits(input: AgentWaitInput, session: string, subagent = false): Item[] {
  const questions = input.questions.filter((q) => q.status === "pending" && (subagent ? q.subagent?.sessionID : q.sessionID) === session)
  const stopped = input.resume
    .filter((row) => row.state !== "stopped" && (!subagent || row.sessionID === session))
    .map((row) => waitFor("resume", row.subagent ?? "the provider", { sessionID: row.sessionID, resume: row }))
  const items = [...questions.toSorted((a, b) => a.askedAt - b.askedAt).map(questionItem), ...stopped, ...subagentsOf(input.subagents)]
  if (!subagent) {
    const step = input.member?.role === "worker" ? input.member.goal.steps.find((s) => s.id === input.member!.step) : undefined
    const goal = input.member?.role === "coordinator" ? leadItems(input.member.goal) : step ? stepItems(input.member!.goal, step, (id) => input.names[id] ?? "The agent") : []
    items.push(
      ...commandsOf(input.jobs, session),
      ...reportersOf(input, session),
      // What the goal asks the human is asked as a question too, which says it better.
      ...goal.filter((item) => !(item.you && questions.length)),
      ...input.entries.filter((entry) => entry.sessionID === session).flatMap((entry) => prItems(entry, session, input.actions).filter((item) => !item.running)),
    )
  }
  return items.toSorted((a, b) => rank(a) - rank(b))
}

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
    const add = (items: Item[]) => {
      for (const { kind, text, since, seen, you, running } of items)
        if (running) now.push({ kind: kind as Running["kind"], text, since, ...(seen === undefined ? {} : { seen }) })
        else waits.push({ text, ...(since === undefined ? {} : { since }), ...(you ? { you } : {}) })
    }

    add(pending.filter((q) => askedOn(q.sessionID)?.id === task.id).map(questionItem))
    for (const entry of input.entries) if (entry.task === task.id) add(prItems(entry, session, input.actions))

    if (mine) {
      add(commandsOf(input.jobs, session))
      if (agent?.busy) now.push({ kind: "turn", text: `${agent.name} is working`, ...input.turns[session] })
      add(subagentsOf(input.helpers[session] ?? []))
      add(reportersOf(input, session))
    }

    for (const goal of input.goals) {
      const step = goal.steps.find((s) => s.taskID === task.id)
      if (step) add(stepItems(goal, step, nameOf))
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
