// What a view shows of an agent the board means to continue after an error (see resume.ts). Both boards use it.

export type ResumeRow = {
  sessionID: string
  /** The title of a subagent of the agent. Left out for the agent itself. */
  subagent?: string
  /** `stopped`: the board will not continue it. */
  state: "waiting" | "trying" | "stopped"
  /** When the next try is due. Left out while another agent of the provider is tried first. */
  at?: number
  limit?: true
  /** The error's own words. */
  error: string
  /** Why it was stopped. */
  why?: string
}

/** The rows of an agent worth showing: an old stop says nothing while the agent works. */
export const shownStops = (agent: { busy: boolean; resume?: ResumeRow[] }) => (agent.resume ?? []).filter((row) => row.state !== "stopped" || !agent.busy)

export function until(at: number, now: number) {
  const minutes = Math.ceil((at - now) / 60_000)
  return minutes <= 1 ? "in under a minute" : minutes < 90 ? `in ${minutes} min` : minutes < 2880 ? `in ${Math.round(minutes / 60)} h` : `in ${Math.round(minutes / 1440)} days`
}

export function resumeLine(row: ResumeRow, now: number) {
  const what = row.limit ? "Usage limit" : "Provider error"
  const line =
    row.state === "stopped"
      ? `Stopped on an error. ${row.why ?? ""}`.trim()
      : row.state === "trying"
        ? `${what}, trying again now`
        : row.at === undefined
          ? `${what}, waiting for the provider`
          : `${what}, trying again ${until(row.at, now)}`
  return row.subagent ? `Subagent "${row.subagent}": ${line.charAt(0).toLowerCase()}${line.slice(1)}` : line
}
