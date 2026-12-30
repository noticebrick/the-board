import { turnEnded, type SessionTimes } from "./agents.js"
import type { ActivityLog, Ended, Observed } from "./activity.js"
import { firstSight, type Stop } from "./dispatches.js"

export type RecorderDeps = {
  projectID: string
  log: ActivityLog
  read: () => Promise<Observed>
  willWake: (sessionID: string) => boolean
  sessionTimes: (sessionID: string) => Promise<SessionTimes | null | undefined>
  /** The feed changed. */
  changed: () => void
  settleMs?: number
}

/** Keeps the activity feed of a project up to date: it reads the board after each change and every few seconds. */
export function createRecorder(deps: RecorderDeps) {
  let pending: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  const observe = async () => {
    if (await deps.log.observe(deps.read)) deps.changed()
  }

  /** Reads the board soon. Changes come in bursts, so those within a second are read together. */
  const poke = () => {
    if (pending || stopped) return
    pending = setTimeout(() => {
      pending = undefined
      void observe().catch(() => undefined)
    }, 1000)
    pending.unref?.()
  }
  const timer = setInterval(poke, 15_000)
  timer.unref?.()
  poke()

  return {
    observe,
    poke,
    list: () => deps.log.list(),
    prEnded(url: string, how: Ended) {
      deps.log.prEnded(url, how)
    },
    /** A turn of a session ended. An agent that something will still wake has not stopped. */
    async stopped(stop: Stop) {
      const name = (await deps.read()).names[stop.sessionID]
      if (!name || !firstSight(`activity:${deps.projectID}:${stop.id}`)) return
      if (stop.how === "finished") {
        await new Promise<void>((resolve) => void setTimeout(resolve, deps.settleMs ?? 2000).unref?.())
        if (!turnEnded((await deps.sessionTimes(stop.sessionID)) ?? undefined) || deps.willWake(stop.sessionID)) return
      }
      const text = { finished: "Stopped", failed: "Failed", interrupted: "Was interrupted" }[stop.how]
      await deps.log.record({
        at: Date.now(),
        agent: name,
        kind: "agent",
        text: stop.detail ? `${text}: ${stop.detail}`.replace(/\s+/g, " ").slice(0, 200) : text,
        ...(stop.how === "failed" ? { tone: "danger" as const } : {}),
        session: stop.sessionID,
      })
      deps.changed()
    },
    dispose() {
      stopped = true
      clearTimeout(pending)
      clearInterval(timer)
      void deps.log.flush()
    },
  }
}
