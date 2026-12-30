import { existsSync } from "node:fs"
import { isAbsolute, relative, sep } from "node:path"
import { activity, type SessionTimes } from "./agents.js"
import { git, isDirty, isMerged, removeCopy } from "./copies.js"
import type { AgentRole, AgentRoleStore } from "./roles.js"

/** How long an agent has to be at rest, with nothing left to wake it, before its copy counts as left behind. */
export const REST_MS = 24 * 60 * 60_000

type Session = { time?: SessionTimes; directory?: string }

export type Sweep = {
  agentRoles: AgentRoleStore
  names: () => Promise<Record<string, string>>
  /** null for a session that is gone, undefined when OpenCode could not be asked. */
  session: (sessionID: string) => Promise<Session | null | undefined>
  /** True while something will still wake the agent: a command, a helper, a message, the human's answer, news of a pull request. */
  waiting: (sessionID: string) => Promise<boolean>
  /** The folders that queued commands run in. */
  jobFolders: () => string[]
  now?: number
}

const inside = (folder: string, path: string) => {
  const to = relative(folder, path)
  return to !== ".." && !to.startsWith(`..${sep}`) && !isAbsolute(to)
}

const resting = (time: SessionTimes | undefined, now: number) => {
  const { busy, lastActive } = activity(time, now)
  return !busy && lastActive !== null && now - lastActive >= REST_MS
}

/**
 * Removes the copies of agents that are over: deleted, archived, or at rest for a day. A checker's copy goes with whatever is in it.
 * A worker's goes only when everything in it is committed and merged.
 */
export async function sweepCopies(sweep: Sweep) {
  for (const [sessionID, role] of Object.entries(await sweep.agentRoles.all())) {
    // git may refuse, for a locked worktree or a repository that moved: then the copy stays.
    await sweepOne(sweep, sessionID, role).catch(() => undefined)
  }
}

async function sweepOne(sweep: Sweep, sessionID: string, { access, copy, goal }: AgentRole) {
  // A goal's agents are sent back to work days later, and the goal engine removes their copies. An external copy belongs to
  // whoever made it (see startWithRole).
  if (!copy || goal || copy.external || !existsSync(copy.directory)) return
  const now = sweep.now ?? Date.now()
  const session = await sweep.session(sessionID)
  if (session === undefined) return
  const putAway = session === null || !!session.time?.archived
  if (session) {
    if (activity(session.time, now).busy || (!putAway && !resting(session.time, now))) return
    if (await sweep.waiting(sessionID)) return
  }
  if (sweep.jobFolders().some((folder) => inside(copy.directory, folder))) return
  // Another agent may have been started in this copy.
  for (const other of Object.keys(await sweep.names())) {
    if (other === sessionID) continue
    const theirs = await sweep.session(other)
    if (theirs === undefined) return
    if (theirs?.directory && inside(copy.directory, theirs.directory) && !theirs.time?.archived && !resting(theirs.time, now)) return
  }
  if (access !== "full") return removeCopy(copy, { discard: true })
  if (await isDirty(copy.directory)) return
  const head = await git(copy.directory, "rev-parse", "HEAD")
  const tip = copy.branch ? await git(copy.directory, "rev-parse", copy.branch) : head
  // One that has committed nothing may only be waiting to be told to go on.
  if (!putAway && head === copy.base && tip === copy.base) return
  if (!(await isMerged(copy.directory, head, copy.branch)) || !(await isMerged(copy.directory, tip, copy.branch))) return
  await removeCopy(copy, { branch: true })
}
