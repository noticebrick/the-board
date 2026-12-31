import { JsonStore } from "./json-store.js"

/** The color of a status: orange waits for the human, red is stuck, blue is being worked on, green is done, grey is not moving. */
export type TaskTone = "warning" | "danger" | "accent" | "success" | "muted"

export const TASK_STATUSES = [
  { id: "waiting_human", label: "Needs you", description: "Waiting for the human: an answer, an approval or something only they can do.", urgency: 0, tone: "warning" },
  { id: "blocked", label: "Blocked", description: "Cannot continue until something other than the human changes.", urgency: 0.1, tone: "danger" },
  { id: "in_review", label: "In review", description: "Work is done and a PR is waiting for review or merge.", urgency: 0.5, tone: "warning" },
  { id: "ready", label: "Ready", description: "Done and tested, but not merged, released or live yet.", urgency: 0.6, tone: "warning" },
  { id: "verifying", label: "Testing", description: "Written, and being tested or tried out.", urgency: 0.75, tone: "accent" },
  { id: "working", label: "Working", description: "An agent is working on it now.", urgency: 0.85, tone: "accent" },
  { id: "pending", label: "Pending", description: "Planned, but nobody has started it.", urgency: 0.95, tone: "muted" },
  { id: "paused", label: "On hold", description: "Put aside on purpose, to be picked up later.", urgency: 0.97, tone: "muted" },
  { id: "completed", label: "Completed", description: "Finished: the work is done and its PRs are merged. The task stays on the roadmap as a record.", urgency: 1, tone: "success" },
  { id: "cancelled", label: "Cancelled", description: "Dropped or replaced: it will not be done. The task stays on the roadmap as a record; say why in the note.", urgency: 1, tone: "muted" },
] as const

export type TaskStatusID = (typeof TASK_STATUSES)[number]["id"]
export const TASK_STATUS_IDS = TASK_STATUSES.map((s) => s.id) as TaskStatusID[]

export const taskTone = (status: string): TaskTone => TASK_STATUSES.find((s) => s.id === status)?.tone ?? "muted"

/** Nothing more happens to the task: it is done, or it was dropped. */
export const isClosed = (task: { status: TaskStatusID }) => task.status === "completed" || task.status === "cancelled"

export type Task = {
  id: string
  title: string
  status: TaskStatusID
  parent: string | null
  note: string
  sessionID: string | null
  archived: boolean
  agent?: string | null
  createdAt: number
  updatedAt: number
  /** When the status last changed. Left out by tasks from before it was kept. */
  statusAt?: number
  /** What the agent says it waits for, where the board cannot see it: a task id or a few words. */
  waitsFor?: string
}

/** Statuses in which what a task said it waited for is over. */
const MOVING: TaskStatusID[] = ["working", "verifying", "completed", "cancelled"]

const move = (task: Task, status: TaskStatusID, now: number) => {
  if (task.status !== status || task.statusAt === undefined) task.statusAt = now
  task.status = status
  if (MOVING.includes(status)) delete task.waitsFor
}

export const normalizeTaskId = (raw: string) => {
  const id = raw.trim().toLowerCase()
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id))
    throw new Error(`invalid task id "${raw}": use lowercase letters, digits, "-", "_" or "." (at most 64 characters)`)
  return id
}

export const canArchive = (all: Task[], task: Task) => {
  if (task.archived || !isClosed(task)) return false
  if (task.parent && all.some((t) => t.id === task.parent)) return false
  const open = (id: string): boolean => all.some((t) => t.parent === id && (!isClosed(t) || open(t.id)))
  return !open(task.id)
}

/** Tasks of one session that say "working" or "verifying" but have not been touched for `maxAgeMs`: the agent most likely forgot to update them. */
export const staleTasks = (all: Task[], sessionID: string, now: number, maxAgeMs: number) =>
  all.filter((t) => !t.archived && t.sessionID === sessionID && (t.status === "working" || t.status === "verifying") && now - t.updatedAt > maxAgeMs)

/** The reminder that goes with a wake-up: the tasks of the session that say they are being worked on but have not changed for hours. */
export const roadmapReminder = (stale: Task[], now: number) =>
  stale.length === 0
    ? undefined
    : [
        "# Reminder: check the roadmap",
        "These tasks of yours still say \"working\" or \"verifying\" but have not changed for hours:",
        stale.map((t) => `- ${t.id}: ${t.title} [${t.status}] (last updated ${Math.round((now - t.updatedAt) / 3_600_000)}h ago)`).join("\n"),
        "Update each one with board_task_update now: completed if it is done, ready if it only has to be merged or go live, in_review if its PR is open, waiting_human or blocked if something stops it, paused if it was put aside, pending if you have not started. If its status is still right, call board_task_update once more so the board knows.",
      ].join("\n\n")

/** What the human gives for a task from the panel. */
export type TaskEdit = { id?: string; title?: string; status?: TaskStatusID; note?: string; parent?: string }

/** An id no task has, made from the title of one the human adds. */
const freeId = (all: Task[], title: string) => {
  const slug = title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 48).replace(/-+$/, "") || "task"
  let id = slug
  for (let n = 2; all.some((t) => t.id === id); n++) id = `${slug}-${n}`
  return id
}

/** What deleting a task takes with it: its subtasks, and the PRs on the board attached to it or to them. */
export const deletionScope = <E extends { task: string }>(all: Task[], entries: E[], id: string) => {
  const subtasks: Task[] = []
  const walk = (parent: string) => {
    for (const child of all.filter((t) => t.parent === parent)) {
      subtasks.push(child)
      walk(child.id)
    }
  }
  walk(id)
  const family = new Set([id, ...subtasks.map((t) => t.id)])
  return { subtasks, prs: entries.filter((e) => family.has(e.task)) }
}

export class TaskStore extends JsonStore<Task[]> {
  private tasks: Task[] = []

  private async refresh() {
    const stored = await this.readRaw()
    this.tasks = Array.isArray(stored)
      ? stored
          .filter((t) => typeof t.id === "string" && typeof t.title === "string")
          // A status this version does not know (a newer one wrote it) must not cost the task.
          .map((t) => ({ ...t, status: TASK_STATUS_IDS.includes(t.status) ? t.status : ("pending" as const), archived: t.archived === true }))
      : []
  }

  list() {
    return this.exclusive(async () => {
      await this.refresh()
      return this.tasks.toSorted((a, b) => a.createdAt - b.createdAt)
    })
  }

  get(id: string) {
    return this.exclusive(async () => {
      await this.refresh()
      return this.tasks.find((t) => t.id === id)
    })
  }

  upsert(
    input: { id: string; title: string; status: TaskStatusID; parent?: string; note?: string; waitsFor?: string },
    sessionID: string | null,
  ) {
    return this.exclusive(() => this.write(input, sessionID))
  }

  private async write(
    input: { id: string; title: string; status: TaskStatusID; parent?: string; note?: string; waitsFor?: string },
    sessionID: string | null,
  ) {
    await this.refresh()
    const id = normalizeTaskId(input.id)
    const title = input.title.trim()
    if (!title) throw new Error("title is required")
    if (!TASK_STATUS_IDS.includes(input.status)) throw new Error(`unknown status ${input.status}`)

    const parent = input.parent === undefined ? undefined : this.parentFor(id, input.parent, ": create it with board_task_update first")

    let task = this.tasks.find((t) => t.id === id)
    const created = !task
    const now = Date.now()
    if (!task) {
      task = { id, title, status: input.status, parent: null, note: "", sessionID, archived: false, createdAt: now, updatedAt: now }
      this.tasks.push(task)
    }
    task.title = title
    move(task, input.status, now)
    if (!isClosed(task)) task.archived = false
    if (parent !== undefined) task.parent = parent
    if (input.note !== undefined) task.note = input.note.trim()
    if (input.waitsFor !== undefined) {
      if (input.waitsFor.trim()) task.waitsFor = input.waitsFor.trim()
      else delete task.waitsFor
    }
    if (!task.sessionID) task.sessionID = sessionID
    task.updatedAt = now
    await this.save()
    return { task, created }
  }

  /** The parent a task `id` is given: null for none. It must exist and not be the task or one below it. */
  private parentFor(id: string, raw: string, hint = "") {
    if (raw.trim() === "") return null
    const parent = normalizeTaskId(raw)
    if (parent === id) throw new Error("a task cannot be its own parent")
    if (!this.tasks.some((t) => t.id === parent)) throw new Error(`unknown parent task "${parent}"${hint}`)
    for (let up = this.tasks.find((t) => t.id === parent); up; up = this.tasks.find((t) => t.id === up!.parent))
      if (up.parent === id) throw new Error(`"${parent}" is a subtask of "${id}", so it cannot become its parent`)
    return parent
  }

  /**
   * The human's change: only what is given changes, and the owner stays. Without an id it makes a task nobody owns.
   * `before` is the task as it was, left out for a new one.
   */
  edit(input: TaskEdit) {
    return this.exclusive(async () => {
      await this.refresh()
      const title = input.title?.replace(/\s+/g, " ").trim()
      if (title === "") throw new Error("title is required")
      if (input.status !== undefined && !TASK_STATUS_IDS.includes(input.status)) throw new Error(`unknown status ${input.status}`)
      const key = input.id === undefined ? undefined : normalizeTaskId(input.id)
      let task = this.tasks.find((t) => t.id === key)
      if (key !== undefined && !task) throw new Error(`unknown task "${key}"`)
      if (!task && !title) throw new Error("title is required")
      const id = task?.id ?? freeId(this.tasks, title!)
      const parent = input.parent === undefined ? undefined : this.parentFor(id, input.parent)
      const before = task && { ...task }
      const now = Date.now()
      if (!task) {
        task = { id, title: title!, status: "pending", parent: null, note: "", sessionID: null, archived: false, createdAt: now, updatedAt: now }
        this.tasks.push(task)
      }
      if (title !== undefined) task.title = title
      const status = input.status ?? (before ? undefined : "pending")
      if (status !== undefined && status !== before?.status) {
        move(task, status, now)
        if (!isClosed(task)) task.archived = false
      }
      if (input.note !== undefined) task.note = input.note.trim()
      if (parent !== undefined) task.parent = parent
      if (!before || before.title !== task.title || before.status !== task.status || before.note !== task.note || before.parent !== task.parent) {
        task.updatedAt = now
        await this.save()
      }
      return { task: { ...task }, before }
    })
  }

  /** Gives a task to the agent that works on it now, whoever had it before. */
  assign(id: string, sessionID: string) {
    return this.exclusive(async () => {
      await this.refresh()
      const task = this.tasks.find((t) => t.id === normalizeTaskId(id))
      if (!task || task.sessionID === sessionID) return
      task.sessionID = sessionID
      await this.save()
    })
  }

  private below(id: string) {
    const found: Task[] = []
    const walk = (parent: string) => {
      for (const child of this.tasks.filter((t) => t.parent === parent)) {
        found.push(child)
        walk(child.id)
      }
    }
    walk(id)
    return found
  }

  descendants(id: string) {
    return this.exclusive(async () => {
      await this.refresh()
      return this.below(normalizeTaskId(id))
    })
  }

  /** Removes a task and everything below it. Without `force`, it refuses while a subtask is not completed. */
  remove(id: string, { force = false }: { force?: boolean } = {}) {
    return this.exclusive(async () => {
      await this.refresh()
      const key = normalizeTaskId(id)
      const task = this.tasks.find((t) => t.id === key)
      if (!task) return undefined
      const below = this.below(key)
      const open = force ? [] : below.filter((t) => !isClosed(t))
      if (open.length)
        throw new Error(
          `task "${key}" still has ${open.length} subtask${open.length === 1 ? "" : "s"} that ${open.length === 1 ? "is" : "are"} not completed (${open.map((t) => `${t.id}: ${t.status}`).join(", ")}): complete, remove or move ${open.length === 1 ? "it" : "them"} first`,
        )
      const gone = new Set([task, ...below])
      this.tasks = this.tasks.filter((t) => !gone.has(t))
      await this.save()
      return { task, removedSubtasks: below }
    })
  }

  /** Changes a status the plugin knows the answer to, only when the task is in one of `from`. Returns the task when it changed. */
  setStatus(id: string, status: TaskStatusID, from: TaskStatusID[]) {
    return this.exclusive(async () => {
      await this.refresh()
      const task = this.tasks.find((t) => t.id === normalizeTaskId(id))
      if (!task || !from.includes(task.status)) return undefined
      move(task, status, Date.now())
      task.updatedAt = Date.now()
      await this.save()
      return task
    })
  }

  /**
   * The last PR of a task merged. The task is completed when it said its work was done (in_review or ready), no other PR of it is
   * still on the board and every subtask is completed. Anything else is a decision for the agent.
   */
  finish(id: string, otherPrs: number) {
    return this.exclusive(async () => {
      await this.refresh()
      const key = normalizeTaskId(id)
      const task = this.tasks.find((t) => t.id === key)
      if (!task || (task.status !== "in_review" && task.status !== "ready") || otherPrs > 0) return undefined
      if (this.below(key).some((t) => !isClosed(t))) return undefined
      move(task, "completed", Date.now())
      task.updatedAt = Date.now()
      await this.save()
      return task
    })
  }

  archive(id: string) {
    return this.exclusive(async () => {
      await this.refresh()
      const key = normalizeTaskId(id)
      const task = this.tasks.find((t) => t.id === key)
      if (!task) throw new Error(`unknown task "${key}"`)
      if (!canArchive(this.tasks, task)) throw new Error(`task "${key}" can only be archived when it is a root task and it and all its subtasks are completed or cancelled`)
      const gone = [task, ...this.below(key)]
      for (const item of gone) item.archived = true
      await this.save()
      return gone.length
    })
  }

  /** The opposite of `archive`: brings back the whole tree that was put away with this task. Returns what came back, its top first. */
  unarchive(id: string) {
    return this.exclusive(async () => {
      await this.refresh()
      const key = normalizeTaskId(id)
      let top = this.tasks.find((t) => t.id === key)
      if (!top) throw new Error(`unknown task "${key}"`)
      for (let up = this.tasks.find((t) => t.id === top!.parent); up?.archived; up = this.tasks.find((t) => t.id === up!.parent)) top = up
      const back = [top, ...this.below(top.id)].filter((t) => t.archived)
      for (const item of back) item.archived = false
      if (back.length) await this.save()
      return back
    })
  }

  clear() {
    return this.exclusive(async () => {
      await this.refresh()
      const count = this.tasks.length
      this.tasks = []
      await this.save()
      return count
    })
  }

  private save() {
    return this.persist(this.tasks)
  }
}
