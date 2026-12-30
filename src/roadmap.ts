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
 * The roadmap as rows that fold. The closed tasks of an open parent are one row after the open ones, which opens
 * with all that is below them. A key in `toggled` opens that row, and folds a task. With a `filter`, the tasks of that part of the bar
 * alone, as a flat list.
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
    const folded = parent && toggled.has(task.id)
    rows.push({ kind: "task", key: task.id, task, depth, ...(parent ? { progress: progressOf(task.id), folded } : {}) })
    if (!parent || folded) return
    // Below a closed task everything is closed, so a row that says so would only be one more to open.
    if (settled(task)) for (const child of below.get(task.id)!) add(child, depth + 1)
    else walk(task.id, depth + 1)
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

/** The lines that draw rows of any depth as a tree, one prefix for each row. */
export const treeLines = (rows: { depth: number }[]): string[] =>
  rows.map(({ depth }, index) => {
    const more = (level: number) => {
      const next = rows.slice(index + 1).find((row) => row.depth <= level)
      return next?.depth === level
    }
    if (depth === 0) return ""
    return Array.from({ length: depth - 1 }, (_, i) => (more(i + 1) ? "│  " : "   ")).join("") + (more(depth) ? "├─ " : "└─ ")
  })

/** `toggled` changed so that the task has a row. */
export function unfoldTo(all: Task[], toggled: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const byId = new Map(all.filter((task) => !task.archived).map((task) => [task.id, task]))
  const path: Task[] = []
  for (let task = byId.get(id); task && !path.includes(task); task = task.parent ? byId.get(task.parent) : undefined) path.unshift(task)
  const next = new Set(toggled)
  const flip = (key: string) => void (next.delete(key) || next.add(key))
  path.forEach((task, index) => {
    const row = () => outline(all, next).find((item) => item.key === task.id)
    if (!row()) flip(`closed:${index === 0 ? "" : path[index - 1]!.id}`)
    const shown = row()
    if (index < path.length - 1 && shown?.kind === "task" && shown.folded) flip(task.id)
  })
  return next
}
