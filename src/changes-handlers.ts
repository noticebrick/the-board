import { existsSync } from "node:fs"
import { copyChanges, copyDiff, sessionChanges, sessionDiff, type Sessions } from "./changes.js"
import { formatComments, type Comment } from "./comments.js"
import { requireCopy, type AgentRoleStore } from "./roles.js"

export type ChangesDeps = {
  /** The name of the project's agent with this session, or an error. */
  agentOf: (sessionID: string) => Promise<string>
  agentRoles: AgentRoleStore
  sessions: Sessions
  /** How the board passes the human's words to an agent. */
  prompt: (sessionID: string, text: string) => Promise<void>
}

export function changesHandlers({ agentOf, agentRoles, sessions, prompt }: ChangesDeps) {
  const read = async (sessionID: string) => {
    const name = await agentOf(sessionID)
    const copy = (await agentRoles.all())[sessionID]?.copy
    if (copy && !existsSync(copy.directory)) throw new Error(`${name}'s copy of the repository has been removed, so its changes cannot be read.`)
    return copy
  }

  return {
    agentChanges: async (input: unknown) => {
      const { sessionID } = input as { sessionID: string }
      const copy = await read(sessionID)
      return copy ? copyChanges(copy) : sessionChanges(sessions, sessionID)
    },
    agentDiff: async (input: unknown) => {
      const { sessionID, path } = input as { sessionID: string; path: string }
      const copy = await read(sessionID)
      return copy ? copyDiff(copy, path) : sessionDiff(sessions, sessionID, path)
    },
    commentAgent: async (input: unknown) => {
      const { sessionID, comments } = input as { sessionID: string; comments: Comment[] }
      const name = await agentOf(sessionID)
      if (!comments.length || comments.some((comment) => !comment.text.trim())) throw new Error("A comment is empty.")
      const session = (await sessions.get({ sessionID }).catch(() => undefined)) as { time?: { archived?: number } } | undefined
      if (!session) throw new Error(`${name}'s session no longer exists.`)
      if (session.time?.archived) throw new Error(`${name} is archived, and a message would wake it. Unarchive it to send the comments.`)
      requireCopy(name, (await agentRoles.all())[sessionID]?.copy)
      await prompt(sessionID, formatComments(comments))
      return {}
    },
  }
}
