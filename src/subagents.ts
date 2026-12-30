import { turnEnded, type SessionTimes } from "./agents.js"
import { globalState } from "./json-store.js"

export type Subagent = { sessionID: string; title: string; main: string }

type SessionInfo = (sessionID: string) => Promise<unknown>

/** The subagents seen since the server started. Shared by a project's plugin instances: a subagent can work in another folder than its main agent. */
const seen = () => globalState("subagents", () => new Map<string, Subagent>())

export function rememberSubagent(subagent: Subagent) {
  const all = seen()
  all.delete(subagent.sessionID)
  all.set(subagent.sessionID, subagent)
  if (all.size > 200) all.delete(all.keys().next().value!)
}

/** The subagents of one main agent that are in a turn now. */
export async function workingSubagents(main: string, sessionInfo: SessionInfo): Promise<Subagent[]> {
  const family = [...seen().values()].filter((s) => s.main === main)
  const working = await Promise.all(
    family.map(async (s) => {
      const info = (await sessionInfo(s.sessionID).catch(() => undefined)) as { time?: SessionTimes } | undefined
      return !!info && !turnEnded(info.time)
    }),
  )
  return family.filter((_, i) => working[i])
}

/** True while a subagent of this main agent is in a turn, or something will still wake it. */
export const hasHelp = async (main: string, sessionInfo: SessionInfo, willWake: (sessionID: string) => boolean) =>
  [...seen().values()].some((s) => s.main === main && willWake(s.sessionID)) || (await workingSubagents(main, sessionInfo)).length > 0

/** The one a name means: its title (ignoring case) or its session ID. "several" when a title fits more than one. */
export function findSubagent(subagents: Subagent[], to: string): Subagent | "several" | undefined {
  const wanted = to.trim().toLowerCase()
  const byID = subagents.find((s) => s.sessionID.toLowerCase() === wanted)
  if (byID) return byID
  const found = subagents.filter((s) => s.title.trim().toLowerCase() === wanted)
  return found.length > 1 ? "several" : found[0]
}

export const listSubagents = (subagents: Subagent[]) => subagents.map((s) => `"${s.title}" (${s.sessionID})`).join(", ")

/** What a main agent or a subagent reads when another one of the same group writes to it. */
export function formatTeamMessage(from: { title: string; sessionID: string } | "main", message: string) {
  if (from === "main")
    return [
      "# Message from Your Main Agent",
      message.trim(),
      'Take it into account and go on with your work. If your main agent needs an answer before you finish, call board_agent_send with `to: "main"`.',
    ].join("\n\n")
  return [
    `# Message from Subagent "${from.title}"`,
    "It works for the same main agent, is still working, and is not the human.",
    message.trim(),
    `To answer, call board_agent_send with \`to: "${from.sessionID}"\`. A message that needs no answer needs none.`,
  ].join("\n\n")
}
