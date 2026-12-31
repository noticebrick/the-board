import { globalState, type Storage } from "./json-store.js"
import type { JobInfo, Recent } from "./queue.js"
import type { Question } from "./questions.js"
import { Serial, within } from "./serial.js"
import { STATES } from "./states.js"
import type { Entry } from "./store.js"
import type { Stuck } from "./stuck.js"
import { TASK_STATUSES, type Task } from "./tasks.js"

export type ActivityItem = {
  id: string
  at: number
  /** The agent's name, null where the board does not know it. */
  agent: string | null
  kind: "task" | "pr" | "command" | "question" | "agent"
  text: string
  tone?: "danger" | "warning"
  /** What the item is about, as far as it exists. */
  task?: string
  url?: string
  job?: string
  question?: string
  session?: string
}

export type NewItem = Omit<ActivityItem, "id">

type SeenPr = Pick<Entry, "state" | "pr" | "title" | "task" | "sessionID">
type SeenJob = Pick<JobInfo, "state" | "description" | "sessionID">

/** What the board looked like the last time it was read: the feed is the difference to now. */
export type Seen = {
  tasks: Record<string, Task["status"]>
  prs: Record<string, SeenPr>
  questions: Record<string, Question["status"]>
  jobs: Record<string, SeenJob>
  /** The finished commands already told. */
  done: string[]
  agents: Record<string, string>
  /** The last stuck episode told of each agent. */
  stuck: Record<string, string>
}

export type Observed = {
  tasks: Task[]
  entries: Entry[]
  questions: Question[]
  names: Record<string, string>
  jobs: Pick<JobInfo, "id" | "state" | "description" | "sessionID" | "startedAt">[]
  recent: Pick<Recent, "id" | "description" | "sessionID" | "exitCode" | "timedOut" | "cancelled" | "overBudget" | "finishedAt">[]
  /** The agents that are stuck now, by session. */
  stuck: Record<string, Stuck>
}

export type Ended = "MERGED" | "CLOSED"

const EMPTY: Seen = { tasks: {}, prs: {}, questions: {}, jobs: {}, done: [], agents: {}, stuck: {} }

export const oneLine = (text: string, max = 200) => {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

const statusLabel = (id: string) => TASK_STATUSES.find((s) => s.id === id)?.label ?? id
const stateLabel = (id: string) => STATES.find((s) => s.id === id)?.label ?? id
const prName = (pr: number | null) => (pr ? `PR #${pr}` : "PR")

function outcome(row: Observed["recent"][number]): Pick<NewItem, "text" | "tone"> {
  const name = `"${row.description}"`
  if (row.cancelled) return { text: `Cancelled ${name}` }
  if (row.overBudget) return { text: `${name} failed: over its memory budget`, tone: "danger" }
  if (row.timedOut) return { text: `${name} failed: timed out`, tone: "danger" }
  if (row.exitCode === 0) return { text: `Finished ${name}` }
  return { text: `${name} failed${row.exitCode === null ? "" : ` (exit ${row.exitCode})`}`, tone: "danger" }
}

/**
 * What happened between two readings of the board. Without an earlier reading (the first one of a project) everything
 * on the board is already old, so only who is stuck is told.
 */
export function diffActivity(before: Seen | undefined, board: Observed, ended: Record<string, Ended>, now: number): { items: NewItem[]; seen: Seen } {
  const old = before ?? EMPTY
  const items: NewItem[] = []
  const who = (sessionID: string | null | undefined) => (sessionID && board.names[sessionID]) || null
  const add = (item: Omit<NewItem, "agent"> & { agent?: string | null }) =>
    items.push({ ...item, agent: item.agent !== undefined ? item.agent : who(item.session), text: oneLine(item.text) })
  const session = (id: string | null | undefined) => (id ? { session: id } : {})

  for (const [id, name] of Object.entries(board.names))
    if (!old.agents[id]) add({ kind: "agent", at: now, text: "Started", agent: name, session: id })

  const tasks: Seen["tasks"] = {}
  for (const task of board.tasks) {
    tasks[task.id] = task.status
    const about = { kind: "task" as const, task: task.id, ...session(task.sessionID) }
    if (!old.tasks[task.id]) add({ ...about, at: task.createdAt, text: `Created task "${task.title}" (${statusLabel(task.status)})` })
    else if (old.tasks[task.id] !== task.status) add({ ...about, at: task.updatedAt, text: `"${task.title}" is now ${statusLabel(task.status)}` })
  }

  const prs: Seen["prs"] = {}
  for (const entry of board.entries) {
    prs[entry.url] = { state: entry.state, pr: entry.pr, title: entry.title, task: entry.task, sessionID: entry.sessionID }
    const about = { kind: "pr" as const, url: entry.url, task: entry.task, at: entry.updatedAt, ...session(entry.sessionID) }
    const known = old.prs[entry.url]
    if (!known) add({ ...about, text: `Added ${prName(entry.pr)}: ${entry.title}` })
    else if (known.state !== entry.state) add({ ...about, text: `${prName(entry.pr)} is now ${stateLabel(entry.state)}: ${entry.title}` })
  }
  for (const [url, pr] of Object.entries(old.prs)) {
    if (prs[url]) continue
    const how = ended[url] === "MERGED" ? "merged" : ended[url] === "CLOSED" ? "closed" : "removed from the board"
    add({ kind: "pr", url, task: pr.task, at: now, text: `${prName(pr.pr)} ${how}: ${pr.title}`, ...session(pr.sessionID) })
  }

  const questions: Seen["questions"] = {}
  for (const question of board.questions) {
    questions[question.id] = question.status
    const about = { kind: "question" as const, question: question.id, agent: question.agent, session: question.sessionID }
    if (!old.questions[question.id]) add({ ...about, at: question.askedAt, text: `Asked "${question.question}"` })
    if (question.status !== "pending" && old.questions[question.id] !== question.status) {
      const what = question.status === "answered" ? "Question answered" : question.status === "dismissed" ? "Question dismissed" : "Question lost"
      add({ ...about, at: question.answeredAt ?? now, text: `${what}: "${question.question}"` })
    }
  }

  const jobs: Seen["jobs"] = {}
  for (const job of board.jobs) {
    jobs[job.id] = { state: job.state, description: job.description, sessionID: job.sessionID }
    if (job.state === "running" && old.jobs[job.id]?.state !== "running")
      add({ kind: "command", job: job.id, at: job.startedAt ?? now, text: `Started "${job.description}"`, session: job.sessionID })
  }
  const told = new Set(old.done)
  const done: string[] = []
  for (const row of board.recent) {
    const key = `${row.id}:${row.finishedAt}`
    done.push(key)
    if (!told.has(key)) add({ kind: "command", job: row.id, at: row.finishedAt, ...outcome(row), ...session(row.sessionID) })
  }
  // A command cancelled while it waited leaves the queue without a result.
  const finished = new Set(board.recent.map((row) => row.id))
  for (const [id, job] of Object.entries(old.jobs))
    if (!jobs[id] && job.state === "queued" && !finished.has(id))
      add({ kind: "command", job: id, at: now, text: `Cancelled "${job.description}"`, session: job.sessionID })

  // An episode stays noted after it ends, so a reading that could not ask about the session does not tell it twice.
  const stuck: Seen["stuck"] = Object.fromEntries(Object.entries(old.stuck).filter(([id]) => board.names[id]))
  for (const [id, flag] of Object.entries(board.stuck)) {
    if (stuck[id] !== flag.key) add({ kind: "agent", at: now, text: `Stuck: ${flag.reason}`, tone: "warning", session: id })
    stuck[id] = flag.key
  }

  // An agent is noticed with its first change, so its start goes before what it did in the same reading.
  for (const item of items)
    if (item.kind === "agent" && item.text === "Started")
      item.at = Math.min(item.at, ...items.filter((other) => other !== item && other.session === item.session).map((other) => other.at - 1))

  return {
    items: before ? items : items.filter((item) => item.tone === "warning" && item.kind === "agent"),
    seen: { tasks, prs, questions, jobs, done, agents: { ...board.names }, stuck },
  }
}

type Data = { items: ActivityItem[]; seen?: Seen }

type Shared = { serial: Serial; data?: Data; timer?: ReturnType<typeof setTimeout>; ended: Record<string, Ended> }

/**
 * The feed of one project, newest first. A project can have several plugin instances at once, so they share what is in
 * memory: each change is told once, and storage has one writer. Writes are collected for `saveMs`.
 */
export class ActivityLog {
  private shared: Shared

  constructor(
    private storage: Storage,
    private key: string,
    private options: { keep?: number; saveMs?: number } = {},
  ) {
    this.shared = globalState<Shared>(`activity:${key}`, () => ({ serial: new Serial(), ended: {} }))
  }

  private async data() {
    if (this.shared.data) return this.shared.data
    const stored = (await within(this.storage.get(this.key), "Reading the board's storage")) as Data | undefined
    return (this.shared.data = { items: Array.isArray(stored?.items) ? stored.items : [], seen: stored?.seen })
  }

  list() {
    return this.shared.serial.run(async () => (await this.data()).items)
  }

  /** How a PR that is about to leave the board ended. */
  prEnded(url: string, how: Ended) {
    this.shared.ended[url] = how
  }

  record(item: NewItem) {
    return this.shared.serial.run(async () => this.add(await this.data(), [item]))
  }

  /** Reads the board and adds what changed. Returns how many items that made. */
  observe(read: () => Promise<Observed>, now = Date.now) {
    return this.shared.serial.run(async () => {
      const data = await this.data()
      const board = await within(read(), "Reading the board")
      const { items, seen } = diffActivity(data.seen, board, this.shared.ended, now())
      for (const url of Object.keys(this.shared.ended)) if (!seen.prs[url]) delete this.shared.ended[url]
      const moved = JSON.stringify(seen) !== JSON.stringify(data.seen)
      data.seen = seen
      if (items.length) this.add(data, items)
      else if (moved) this.schedule()
      return items.length
    })
  }

  private add(data: Data, items: NewItem[]) {
    const made = items.map((item) => ({ id: `${item.at.toString(36)}-${Math.random().toString(36).slice(2, 8)}`, ...item }))
    data.items = [...made.toReversed(), ...data.items].toSorted((a, b) => b.at - a.at).slice(0, this.options.keep ?? 500)
    this.schedule()
  }

  private schedule() {
    if (this.shared.timer) return
    this.shared.timer = setTimeout(() => void this.flush(), this.options.saveMs ?? 5000)
    this.shared.timer.unref?.()
  }

  async flush() {
    if (!this.shared.timer) return
    clearTimeout(this.shared.timer)
    this.shared.timer = undefined
    await this.storage.set(this.key, this.shared.data).catch(() => undefined)
  }
}
