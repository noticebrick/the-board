import { turnEnded, type SessionTimes } from "./agents.js"
import { globalState } from "./json-store.js"

/** How long a message that no turn has taken yet holds news back, as after an interrupt. */
export const UNTAKEN_MS = 60_000

type Asked = {
  /** When the first message without a finished reply was sent. */
  since: number
  /** When the latest was. */
  last: number
  /** The messages no turn has taken yet. */
  pending: Set<string>
}

/**
 * The sessions where the human has said something that has no finished reply yet: routine news waits there (see queue.ts).
 * Kept in memory only, since a restart ends every turn.
 */
export class AskedStore {
  private sessions = new Map<string, Asked>()

  sent(sessionID: string, messageID: string, at = Date.now()) {
    const asked = this.sessions.get(sessionID) ?? { since: at, last: at, pending: new Set<string>() }
    asked.last = at
    asked.pending.add(messageID)
    this.sessions.set(sessionID, asked)
  }

  /** A turn took the message in, or the human took it back. */
  taken(sessionID: string, messageID: string) {
    this.sessions.get(sessionID)?.pending.delete(messageID)
  }

  /** A turn of the session ended. True when something was held for it. */
  ended(sessionID: string) {
    const asked = this.sessions.get(sessionID)
    if (asked && !asked.pending.size) this.sessions.delete(sessionID)
    return !!asked
  }

  /** Since when the human waits for a reply in this session, or undefined. `time` is the session's, when it can be read. */
  since(sessionID: string, time: SessionTimes | undefined, now = Date.now()) {
    const asked = this.sessions.get(sessionID)
    if (!asked) return undefined
    if (time) {
      if (!turnEnded(time)) return asked.since
      const unanswered = asked.pending.size > 0 || (time.idle ?? 0) < asked.last
      if (unanswered && now - Math.max(asked.last, time.idle ?? 0) < UNTAKEN_MS) return asked.since
    }
    this.sessions.delete(sessionID)
    return undefined
  }
}

export const askedStore = () => globalState("asked", () => new AskedStore())
