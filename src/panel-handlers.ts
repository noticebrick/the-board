import { oneLine, type NewItem } from "./activity.js"
import { activity, turnEnded, type SessionTimes } from "./agents.js"
import { fence } from "./format.js"
import type { CommandQueue } from "./queue.js"
import { requireCopy, type AgentRoleStore } from "./roles.js"
import { workingSubagents } from "./subagents.js"
import type { Task, TaskEdit, TaskStore } from "./tasks.js"

export type PanelDeps = {
  projectID: string
  queue: CommandQueue
  tasks: TaskStore
  names: () => Promise<Record<string, string>>
  /** The name of the project's agent with this session, or an error. */
  agentOf: (sessionID: string) => Promise<string>
  agentRoles: AgentRoleStore
  sessionInfo: (sessionID: string) => Promise<{ time?: SessionTimes } | undefined>
  archiveSession: (sessionID: string) => Promise<unknown>
  inToolCall: (sessionID: string) => boolean
  /** A reviewer takes no messages until it has handed in. */
  reviewing: (sessionID: string) => Promise<boolean>
  record: (item: NewItem) => Promise<unknown>
  notify: () => void
  /** The session changed: what was read of it before no longer holds. */
  forget: (sessionID: string) => void
}

/** What an agent reads about the human's change of its task, or undefined when nothing it is told of changed. */
export function taskNote(before: Task, task: Task) {
  const changes = [
    before.status === task.status ? "" : `- Status: now \`${task.status}\`, was \`${before.status}\`.`,
    before.title === task.title ? "" : `- Title: now "${task.title}".`,
    before.note === task.note ? "" : task.note ? `- Note: now\n\n${fence(task.note)}` : "- Note: cleared.",
  ].filter(Boolean)
  if (!changes.length) return undefined
  return [
    "# Task Changed by the Human",
    `The human changed your task "${before.title}" (${task.id}) on the board. The board tells you: it is not a message they typed.`,
    changes.join("\n"),
    "Take it into account. No reply is needed.",
  ].join("\n\n")
}

/** What the human does to tasks, finished commands and agents from the panel. */
export function panelHandlers({ projectID, queue, tasks, names, agentOf, agentRoles, sessionInfo, archiveSession, inToolCall, reviewing, record, notify, forget }: PanelDeps) {
  let notes = 0

  // A status change and a new task reach the feed by themselves (see activity.ts).
  const told = async (before: Task, task: Task) => {
    const add = (text: string) => record({ at: Date.now(), agent: null, kind: "task", task: task.id, text: oneLine(text) })
    if (before.title !== task.title) await add(`Renamed "${before.title}" to "${task.title}"`)
    if (before.note !== task.note) await add(`${task.note ? "Changed" : "Cleared"} the note of "${task.title}"`)
    if (before.parent !== task.parent) await add(task.parent ? `Moved "${task.title}" under "${(await tasks.get(task.parent))?.title ?? task.parent}"` : `Moved "${task.title}" to the top level`)
  }

  const tell = async (before: Task, task: Task) => {
    const sessionID = task.sessionID
    const text = taskNote(before, task)
    if (!sessionID || !text) return
    const info = await sessionInfo(sessionID)
    if (!info || info.time?.archived || (await reviewing(sessionID))) return
    queue.deliver({ id: `task:${projectID}:${task.id}:${Date.now()}:${++notes}`, projectID, sessionID, text, quiet: true })
  }

  return {
    saveTask: async (input: unknown) => {
      const { task, before } = await tasks.edit(input as TaskEdit)
      if (before) {
        await told(before, task)
        await tell(before, task)
      }
      notify()
      return { id: task.id }
    },
    unarchive: async (input: unknown) => {
      const [top] = await tasks.unarchive((input as { id: string }).id)
      if (top) await record({ at: Date.now(), agent: null, kind: "task", task: top.id, text: oneLine(`Unarchived "${top.title}"`) })
      notify()
      return {}
    },
    rerunJob: async (input: unknown) => {
      const { id } = input as { id: string }
      const { sessionID } = queue.finished(id, projectID)
      const name = (await names())[sessionID] ?? "The agent"
      const info = await sessionInfo(sessionID)
      if (!info) throw new Error(`${name}'s session no longer exists.`)
      if (info.time?.archived) throw new Error(`${name} is archived, and the result would wake it. Unarchive it to run the command again.`)
      requireCopy(name, (await agentRoles.all())[sessionID]?.copy)
      return { id: queue.rerun(id, projectID) }
    },
    archiveAgent: async (input: unknown) => {
      const { sessionID } = input as { sessionID: string }
      const name = await agentOf(sessionID)
      const info = await sessionInfo(sessionID)
      if (!info) throw new Error(`${name}'s session no longer exists.`)
      if (info.time?.archived) return {}
      if (!turnEnded(info.time) && (activity(info.time, Date.now()).busy || inToolCall(sessionID))) throw new Error(`${name} is in a turn. Stop it first, or wait until it ends.`)
      if ((await workingSubagents(sessionID, sessionInfo)).length) throw new Error(`A subagent of ${name} is in a turn. Wait until it ends.`)
      if (queue.history(projectID).jobs.some((job) => job.sessionID === sessionID)) throw new Error(`${name} has commands queued or running. Cancel them first, or wait for them.`)
      if (queue.willWake(sessionID)) throw new Error(`A message is on its way to ${name} and would wake it. Try again in a moment.`)
      await archiveSession(sessionID)
      // An OpenCode that cannot archive for a plugin ignores the request without an error.
      const after = await sessionInfo(sessionID)
      if (after && !after.time?.archived) throw new Error("This version of OpenCode cannot archive a session from the board. Archive it in OpenCode.")
      forget(sessionID)
      await record({ at: Date.now(), agent: name, kind: "agent", text: "Archived", session: sessionID })
      notify()
      return {}
    },
  }
}
