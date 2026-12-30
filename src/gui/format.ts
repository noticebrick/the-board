import type { RecentRow } from "../sync.js"

type Tone = "accent" | "warning" | "danger" | "success"

/** "now", "4m", "3h", "2d": how long ago, short enough for the end of a row. */
export function age(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  return s < 60 ? "now" : s < 5400 ? `${Math.round(s / 60)}m` : s < 172800 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`
}

export const ago = (at: number, now: number) => {
  const text = age(at, now)
  return text === "now" ? "just now" : `${text} ago`
}

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The parts of a line that have something to say, with a dot between them. */
export const dots = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(" · ")

/** The dot of a PR state. Low urgency numbers need a human or a fix (see STATES), high ones are left alone and have none. */
export const stateTone = (urgency: number): Tone | undefined => (urgency < 0.2 ? "warning" : urgency < 0.45 ? "danger" : urgency < 0.7 ? "accent" : undefined)

const TASK_TONE: Record<string, Tone> = {
  waiting_human: "warning",
  in_review: "warning",
  ready: "warning",
  blocked: "danger",
  verifying: "accent",
  working: "accent",
  completed: "success",
}

/** The dot of a task status. One that is not being worked on (pending, on hold, cancelled) has none, and neither has one this panel does not know. */
export const taskTone = (status: string): Tone | undefined => TASK_TONE[status]

/** What became of a finished command. */
export function outcome(row: Pick<RecentRow, "exitCode" | "timedOut" | "cancelled" | "overBudget">): { ok: boolean; text: string } {
  if (row.overBudget) return { ok: false, text: "Over memory budget" }
  if (row.timedOut) return { ok: false, text: "Timed out" }
  if (row.cancelled) return { ok: false, text: "Cancelled" }
  if (row.exitCode === 0) return { ok: true, text: "Done" }
  return { ok: false, text: row.exitCode === null ? "Failed" : `Failed (exit ${row.exitCode})` }
}
