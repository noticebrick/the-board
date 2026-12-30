import type { SessionTimes } from "./agents.js"

// Apart from agents.ts, which the panel and the web board share: they have no `process`.

/** When this server started. */
export const SERVER_START = Date.now() - process.uptime() * 1000

/**
 * OpenCode writes no end for a turn that was running when the server stopped. Such a turn has not touched its session since
 * this server started, and it ended with the last thing it did.
 */
export function endCut(time: SessionTimes, since = SERVER_START): SessionTimes & { cut?: true } {
  if (time.busy === undefined || (time.idle ?? 0) >= time.busy) return time
  const last = Math.max(time.busy, time.updated ?? 0)
  return last < since ? { ...time, idle: last, cut: true } : time
}
