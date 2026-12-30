import { isClosed, TASK_STATUSES, taskTone, type Task, type TaskStatusID, type TaskTone } from "./tasks.js"

export type RoadmapRow = { task: Task; depth: number; prefix: string; archived: boolean }

export const taskUrgency = (task: Task) => TASK_STATUSES.find((s) => s.id === task.status)?.urgency ?? 1

const ROOT_ORDER: TaskStatusID[] = ["waiting_human", "working", "verifying", "blocked", "ready", "pending", "in_review", "paused", "completed", "cancelled"]
const rootRank = (task: Task) => ROOT_ORDER.indexOf(task.status)

export const buildRoadmap = (everything: Task[]): RoadmapRow[] => [
  ...buildSection(everything.filter((t) => !t.archived), false),
  ...buildSection(everything.filter((t) => t.archived), true),
]

const buildSection = (all: Task[], archived: boolean): RoadmapRow[] => {
  const known = new Set(all.map((t) => t.id))
  const order = (a: Task, b: Task) => taskUrgency(a) - taskUrgency(b) || a.createdAt - b.createdAt
  const rootOrder = (a: Task, b: Task) => rootRank(a) - rootRank(b) || a.createdAt - b.createdAt
  const rows: RoadmapRow[] = []
  const walk = (parent: string | null, trail: boolean[]) => {
    const kids = all.filter((t) => (parent === null ? !t.parent || !known.has(t.parent) : t.parent === parent)).toSorted(parent === null ? rootOrder : order)
    kids.forEach((task, index) => {
      const last = index === kids.length - 1
      const prefix =
        trail.length === 0 ? "" : trail.slice(1).map((more) => (more ? "│  " : "   ")).join("") + (last ? "└─ " : "├─ ")
      rows.push({ task, depth: trail.length, prefix, archived })
      walk(task.id, [...trail, !last])
    })
  }
  walk(null, [])
  return rows
}

/** The parts of the progress bar, in its order. A cancelled task is in none of them: it was not done, and nobody will do it. */
export const ROADMAP_PARTS: { tone: TaskTone; label: string }[] = [
  { tone: "success", label: "Completed" },
  { tone: "accent", label: "In progress" },
  { tone: "warning", label: "Waiting" },
  { tone: "danger", label: "Blocked" },
  { tone: "muted", label: "Not started" },
]

const counted = (task: Task) => !task.archived && task.status !== "cancelled"

/** How many tasks each part of the bar stands for, without the empty ones. */
export const roadmapParts = (all: Task[]) =>
  ROADMAP_PARTS.map((part) => ({ ...part, count: all.filter((task) => counted(task) && taskTone(task.status) === part.tone).length })).filter((part) => part.count > 0)

export type OutlineRow =
  | { kind: "task"; key: string; task: Task; depth: number; /** Of the tasks below it. */ progress?: { done: number; total: number }; folded?: boolean; /** Named when the row stands without its parent. */ under?: string }
  /** The closed tasks of one parent, folded into a row. */
  | { kind: "closed"; key: string; depth: number; count: number; completed: boolean; folded: boolean }

/**
 * The roadmap as rows that fold. The closed tasks of a parent are one row after the open ones, and a closed parent hides what is below it,
 * until its key is in `toggled`. With a `filter`, the tasks of that part of the bar alone, as a flat list.
 */
export function outline(everything: Task[], toggled: ReadonlySet<string>, filter?: TaskTone): OutlineRow[] {
  const sorted = buildRoadmap(everything.filter((task) => !task.archived))
  if (filter) {
    const title = new Map(everything.map((task) => [task.id, task.title]))
    return sorted
      .filter(({ task }) => counted(task) && taskTone(task.status) === filter)
      .map(({ task }) => ({ kind: "task", key: task.id, task, depth: 0, under: task.parent ? title.get(task.parent) : undefined }))
  }
  const known = new Set(sorted.map(({ task }) => task.id))
  const below = new Map<string, Task[]>()
  for (const { task } of sorted) {
    const parent = task.parent && known.has(task.parent) ? task.parent : ""
    below.set(parent, [...(below.get(parent) ?? []), task])
  }
  const progressOf = (id: string): { done: number; total: number } =>
    (below.get(id) ?? []).reduce(
      (sum, task) => {
        const deeper = progressOf(task.id)
        return { done: sum.done + deeper.done + (task.status === "completed" ? 1 : 0), total: sum.total + deeper.total + (counted(task) ? 1 : 0) }
      },
      { done: 0, total: 0 },
    )
  // A closed task with open ones below it stays where it can be seen.
  const settled = (task: Task): boolean => isClosed(task) && (below.get(task.id) ?? []).every(settled)
  const rows: OutlineRow[] = []
  const add = (task: Task, depth: number) => {
    const parent = below.has(task.id)
    const folded = parent && settled(task) !== toggled.has(task.id)
    rows.push({ kind: "task", key: task.id, task, depth, ...(parent ? { progress: progressOf(task.id), folded } : {}) })
    if (parent && !folded) walk(task.id, depth + 1)
  }
  const walk = (parent: string, depth: number) => {
    const all = below.get(parent) ?? []
    const closed = all.filter(settled)
    for (const task of all) if (!settled(task)) add(task, depth)
    if (closed.length === 0) return
    const key = `closed:${parent}`
    const folded = !toggled.has(key)
    rows.push({ kind: "closed", key, depth, count: closed.length, completed: closed.every((task) => task.status === "completed"), folded })
    if (!folded) for (const task of closed) add(task, depth)
  }
  walk("", 0)
  return rows
}
