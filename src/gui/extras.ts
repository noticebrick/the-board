import type { ActivityItem } from "../activity.js"
import type { Spend } from "../usage.js"
import type { Feed } from "./feed.js"

/** Usage changes with every message of every agent, so it is asked for at most this often. */
const SPEND_MS = 5000

export type Extras = { spend?: Spend; activity?: ActivityItem[]; problem?: string }

/** What a tab shows besides the board: what the agents used, and what they did. Each board keeps its own. */
export function createExtras(now: () => number, onChange: () => void) {
  type Held = Extras & { spendHash?: string; activityHash?: string; asked: number }
  const held = new Map<Feed, Held>()
  const of = (feed: Feed) => {
    let mine = held.get(feed)
    if (!mine) held.set(feed, (mine = { asked: -Infinity }))
    return mine
  }

  const spend = async (feed: Feed) => {
    const mine = of(feed)
    if (now() - mine.asked < SPEND_MS - 500) return
    mine.asked = now()
    // A server without usage: the panel leaves it out.
    const answer = await feed.run<{ hash?: string; data?: Spend }>("spend", { have: mine.spendHash }).catch(() => undefined)
    if (!answer?.data) return
    mine.spendHash = answer.hash
    mine.spend = answer.data
    onChange()
  }

  const activity = async (feed: Feed) => {
    const mine = of(feed)
    try {
      const answer = await feed.run<{ hash?: string; items?: ActivityItem[] }>("activity", { have: mine.activityHash })
      if (!answer.items && !mine.problem) return
      mine.problem = undefined
      if (answer.items) {
        mine.activityHash = answer.hash
        mine.activity = answer.items
      }
    } catch (error) {
      mine.problem = error instanceof Error ? error.message : String(error)
    }
    onChange()
  }

  return {
    of: (feed: Feed): Extras => of(feed),
    load: (feed: Feed, tab: string) => (tab === "activity" ? activity(feed) : tab === "agents" || tab === "roadmap" ? spend(feed) : Promise.resolve()),
  }
}
