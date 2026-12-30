import type { Action, ActionKind, Finding } from "../action-text.js"
import type { ActivityItem } from "../activity.js"
import type { Item } from "../forge/issues.js"
import type { GoalView } from "../goals.js"
import type { Spend } from "../usage.js"
import { failureOfError, type Feed } from "./feed.js"

/** Usage changes with every message of every agent, so it is asked for at most this often. */
const SPEND_MS = 5000
/** A server without goals is asked again this often: its plugin may have been updated. */
const NO_GOALS_MS = 60_000

/** What the board did and does on issues and pull requests, and the roles that can be picked for more. */
export type Acts = { actions: Action[]; findings: Record<string, Finding[]>; post: Partial<Record<ActionKind, boolean>>; roles: { kind: ActionKind; roles: string[]; standard?: string }[] }
/** The open issues and pull requests of the project's repository, or why they could not be read. */
export type HostItems = { repo?: string; problem?: string; signIn?: boolean; issues: Item[]; pulls: Item[] }

/** `noGoals`, `noIssues`: the server's board plugin has none, and the panel leaves the tab out. */
export type Extras = { spend?: Spend; activity?: ActivityItem[]; problem?: string; goals?: GoalView[]; goalsProblem?: string; noGoals?: boolean; acts?: Acts; items?: HostItems; noIssues?: boolean }

/** What the panel shows besides the board: what the agents used and did, and the goals. Each board keeps its own. */
export function createExtras(now: () => number, onChange: () => void) {
  type Held = Extras & { spendHash?: string; activityHash?: string; asked: number; goalsAsked: number; goalsStale: boolean; issuesAsked: number; reading?: Promise<void>; listing?: Promise<void> }
  const held = new Map<Feed, Held>()
  const of = (feed: Feed) => {
    let mine = held.get(feed)
    if (!mine) held.set(feed, (mine = { asked: -Infinity, goalsAsked: -Infinity, goalsStale: true, issuesAsked: -Infinity }))
    return mine
  }

  const readGoals = async (feed: Feed) => {
    const mine = of(feed)
    if (mine.noGoals && now() - mine.goalsAsked < NO_GOALS_MS) return
    mine.goalsAsked = now()
    mine.goalsStale = false
    const before = JSON.stringify([mine.goals, mine.goalsProblem, mine.noGoals])
    try {
      mine.goals = (await feed.run<{ goals?: GoalView[] }>("goals", {})).goals
      mine.goalsProblem = undefined
      mine.noGoals = false
    } catch (error) {
      const failure = failureOfError(error)
      if (failure === "no-method") {
        mine.noGoals = true
        mine.goals = mine.goalsProblem = undefined
      } else if (failure === "error") mine.goalsProblem = (error as Error).message
      // A server that is away is said by the panel, and asked again.
      else mine.goalsStale = true
    }
    if (JSON.stringify([mine.goals, mine.goalsProblem, mine.noGoals]) !== before) onChange()
  }

  /** One request at a time, so that an older answer cannot arrive last. */
  const goals = (feed: Feed) => {
    const mine = of(feed)
    return (mine.reading = (mine.reading ?? Promise.resolve()).then(() => readGoals(feed)))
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

  const acts = async (feed: Feed) => {
    const mine = of(feed)
    if (mine.noIssues && now() - mine.issuesAsked < NO_GOALS_MS) return
    mine.issuesAsked = now()
    const before = JSON.stringify([mine.acts, mine.noIssues])
    try {
      const answer = await feed.run<Acts>("actions", {})
      if (Array.isArray(answer.actions)) mine.acts = answer
      mine.noIssues = false
    } catch (error) {
      if (failureOfError(error) === "no-method") {
        mine.noIssues = true
        mine.acts = mine.items = undefined
      }
    }
    if (JSON.stringify([mine.acts, mine.noIssues]) !== before) onChange()
  }

  /** The server keeps what it read from the host for a minute; `fresh` reads it anew. */
  const items = async (feed: Feed, fresh = false) => {
    const mine = of(feed)
    if (mine.noIssues) return
    const before = JSON.stringify(mine.items)
    try {
      const answer = await feed.run<HostItems>("hostItems", fresh ? { fresh: true } : {})
      if (Array.isArray(answer.issues) && Array.isArray(answer.pulls)) mine.items = answer
    } catch (error) {
      const failure = failureOfError(error)
      if (failure === "error") mine.items = { issues: [], pulls: [], problem: (error as Error).message }
    }
    if (JSON.stringify(mine.items) !== before) onChange()
  }

  /** The issues and pull requests, when a list of them is on screen. */
  const lists = (feed: Feed, fresh = false) => {
    const mine = of(feed)
    return (mine.listing = (mine.listing ?? Promise.resolve()).then(async () => {
      await acts(feed)
      await items(feed, fresh)
    }))
  }

  return {
    of: (feed: Feed): Extras => of(feed),
    lists,
    goals,
    /** The board changed, so the goals are read with its next load. */
    changed: (feed: Feed) => {
      of(feed).goalsStale = true
    },
    load: async (feed: Feed, tab: string) => {
      await Promise.all([
        tab === "goals" || of(feed).goalsStale ? goals(feed) : undefined,
        tab === "activity" ? activity(feed) : tab === "agents" || tab === "roadmap" ? spend(feed) : undefined,
        tab === "issues" || tab === "prs" ? lists(feed) : tab === "agents" || tab === "roadmap" ? acts(feed) : undefined,
      ])
    },
  }
}
