import { isClosed, normalizeTaskId, TASK_STATUSES, TASK_STATUS_IDS, type Task, type TaskStatusID } from "../tasks.js"
import { doEach, MAX_READ } from "./many.js"
import { agentName, requireCapital, text, type Editor, type Services } from "./context.js"

const taskStatusHelp = TASK_STATUSES.map((t) => `- ${t.id}: ${t.description}`).join("\n")

type TaskInput = { id: string; title: string; status: TaskStatusID; parent?: string; note?: string; waitsFor?: string }

export type TreeOptions = {
  /** Agent name by session id. */
  owners?: Record<string, string>
  /** The session asking: its tasks are marked "(you)". */
  me?: string
  compact?: boolean
}

export const renderTree = (
  all: Task[],
  prs: { task: string; pr: number | null; url: string; state: string }[],
  { owners = {}, me, compact = false }: TreeOptions = {},
) => {
  const lines: string[] = []
  const owner = (task: Task) => {
    const name = task.sessionID ? owners[task.sessionID] : undefined
    if (task.sessionID && task.sessionID === me) return ` · ${name ?? "you"} (you)`
    return name ? ` · ${name}` : ""
  }
  const listed = new Set(all.map((t) => t.id))
  const walk = (parent: string | null, indent: string) => {
    // A task whose parent is left out (an archived one) stands at the top, or it would not be listed at all.
    for (const task of all.filter((t) => (parent === null ? !t.parent || !listed.has(t.parent) : t.parent === parent))) {
      const done = compact && isClosed(task)
      const attached = prs.filter((p) => p.task === task.id).map((p) => `#${p.pr ?? p.url}`)
      lines.push(
        `${indent}${task.id} [${task.archived ? "archived" : task.status}] ${task.title}${!done && task.note ? ` — ${task.note}` : ""}${attached.length ? ` (PRs: ${attached.join(", ")})` : ""}${owner(task)}`,
      )
      if (!done) walk(task.id, `${indent}  `)
    }
  }
  walk(null, "")
  return lines.join("\n")
}

export function registerTaskTools(editor: Editor, { tasks, store, notify, names, owner, sessionInfo }: Services) {
  // The agent's own name, given out on first use like the session title is.
  const nameOf = (sessionID: string) => agentName({ names, sessionInfo }, sessionID)

  editor.add({
    name: "board_task_update",
    options: { codemode: false },
    description: [
      "Create or update a task on this project's roadmap, a tree of tasks and subtasks. Create a task before its work starts or its PR opens, and call this again whenever its status changes. Pass several in one call with `tasks`.",
      "",
      "Statuses:",
      taskStatusHelp,
    ].join("\n"),
    input: {
      type: "object",
      properties: {
        id: { type: "string", description: "Short stable id: lowercase letters, digits, '-', '_' or '.'." },
        title: {
          type: "string",
          description: "2 to 5 words, at most 40 characters, starting with a capital letter. Detail goes in the note.",
        },
        status: { enum: [...TASK_STATUS_IDS] },
        parent: {
          type: "string",
          description: "Id of the parent task, which must exist. Leave it out to keep the current parent; send an empty string to make this a top-level task.",
        },
        note: {
          type: "string",
          description: "Optional short description. Leave it out to keep the current note; send an empty string to clear it.",
        },
        waitsFor: {
          type: "string",
          description:
            "Optional: what a blocked, paused or pending task waits for when the board cannot see it: the id of another task, or a few words. Commands, CI, reviews and questions show by themselves. Cleared when the task is worked on or closed.",
        },
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: MAX_READ,
          description: "Several tasks instead of one, each with the fields above, a parent before its subtasks.",
          items: {
            type: "object",
            properties: { id: { type: "string" }, title: { type: "string" }, status: { enum: [...TASK_STATUS_IDS] }, parent: { type: "string" }, note: { type: "string" }, waitsFor: { type: "string" } },
            required: ["id", "title", "status"],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const { tasks: several, ...one } = input as Partial<TaskInput> & { tasks?: TaskInput[] }
      if (several && Object.values(one).some((value) => value !== undefined)) throw new Error("Pass one task, or `tasks`, not both.")
      const given = several ?? [one as TaskInput]
      if (!given.length || given.some((task) => !task.id || !task.title || !task.status)) throw new Error("A task needs `id`, `title` and `status`.")
      for (const task of given) requireCapital("title", task.title)
      const { sessionID } = await owner(context.sessionID)
      const update = async (input: TaskInput) => {
        const { task, created } = await tasks.upsert(input, sessionID)
        const label = TASK_STATUSES.find((s) => s.id === task.status)?.label ?? task.status
        const long = task.title.length > 40 ? `\nThe title is ${task.title.length} characters: shorten it to at most 40 and move the detail to the note.` : ""
        return `${created ? "New task" : "Task"}: ${task.title}, ${label}${task.parent ? `, under "${task.parent}"` : ""}${long}`
      }
      return text(await doEach(given, update, (task) => task.title).finally(notify))
    },
  })

  editor.add({
    name: "board_task_list",
    options: { codemode: false },
    description: [
      "Show the roadmap of this project: every agent's tasks as a tree, with status, note, PRs and owner. The first line has your own name, and your tasks are marked \"(you)\".",
      "Each line starts with the task's id, which is for the tools: tell the human the title.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        mine: { type: "boolean", description: "Only your own tasks (and the tasks above them, so the tree stays readable). Default false." },
        archived: { type: "boolean", description: "Include archived tasks. Default false." },
      },
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { mine?: boolean; archived?: boolean }
      const { sessionID: mine, subagent } = await owner(context.sessionID)
      const me = await nameOf(mine)
      const owners = await names.all()
      const everything = (await tasks.list()).filter((t) => args.archived === true || !t.archived)
      const keep = new Set<string>()
      if (args.mine === true) {
        for (const task of everything.filter((t) => t.sessionID === mine))
          for (let up: Task | undefined = task; up && !keep.has(up.id); up = everything.find((t) => t.id === up!.parent)) keep.add(up.id)
      }
      const shown = args.mine === true ? everything.filter((t) => keep.has(t.id)) : everything
      const who = subagent
        ? `You are a subagent of ${me}. Tasks marked (you) are ${me}'s, and so is every task you add; the others belong to the agent named after the dot.`
        : `You are ${me}. Tasks marked (you) are yours; the others belong to the agent named after the dot.`
      if (shown.length === 0) return text(`Roadmap: ${args.mine === true ? "you have no task on it yet" : "no active task"}\n${who}`)
      return text(`Roadmap: ${shown.length} task${shown.length === 1 ? "" : "s"}\n${who}\n\n${renderTree(shown, await store.list(), { owners, me: mine })}`)
    },
  })

  editor.add({
    name: "board_task_remove",
    options: { codemode: false },
    description:
      "Remove a task that was created by mistake, or that the human asked to remove. Mark a finished or dropped one completed or cancelled instead. Its closed subtasks go with it; it fails while a subtask is open or a PR is attached.",
    input: {
      type: "object",
      properties: { id: { type: "string", description: "Id of the task." } },
      required: ["id"],
      additionalProperties: false,
    },
    execute: async (input) => {
      const id = normalizeTaskId((input as { id: string }).id)
      const family = new Set([id, ...(await tasks.descendants(id)).map((t) => t.id)])
      const attached = (await store.list()).filter((e) => family.has(e.task))
      if (attached.length)
        throw new Error(`task "${id}" or one of its subtasks still has ${attached.length} PR${attached.length === 1 ? "" : "s"} on the board (${attached.map((e) => (e.pr ? `#${e.pr}` : e.url)).join(", ")}): a PR leaves the board when board_pr_status sees it merged or closed, so finish it first.`)
      const removed = await tasks.remove(id)
      notify()
      if (!removed) return text(`Nothing removed: no task "${id}" on the roadmap.`)
      const sub = removed.removedSubtasks.length
      return text(`Removed: ${removed.task.title}${sub ? `, with its ${sub} completed subtask${sub === 1 ? "" : "s"}` : ""}`)
    },
  })
}
