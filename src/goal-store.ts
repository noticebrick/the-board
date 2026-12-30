import { randomUUID } from "node:crypto"
import type { EngineGoal } from "./goal-engine.js"
import type { GoalStatus, GoalView } from "./goals.js"
import { globalState, JsonStore } from "./json-store.js"

/** An action that is being carried out. */
export type Claim = { at: number; by: string; failures: number }

/** What a question of the goal in the human's inbox is about. `taken` once its answer has been acted on. */
export type GoalAsk = ({ what: "plan"; version: number } | { what: "limit" } | { what: "step"; step: string }) & { taken?: boolean }

export type StoredGoal = EngineGoal & {
  /** The folder it was started in. */
  directory: string
  /** Every session that has worked on it, for the spending. */
  sessions: string[]
  claims: Record<string, Claim>
  /** By question id. */
  asks: Record<string, GoalAsk>
  /** The status a pause goes back to. */
  resume?: GoalStatus
  /** The pause is the spending limit's. */
  limited?: boolean
  /** It is finished and nothing of it is left to tidy, so the runner passes it by. */
  closed?: boolean
}

/** A claim without a result is free again after this long. */
export const CLAIM_MS = 2 * 60_000
/** Finished goals that are kept, the newest ones. */
const KEPT = 30

const claimer = () => globalState("goal-claimer", () => randomUUID())

const over = (goal: StoredGoal) => goal.status === "done" || goal.status === "cancelled"

export function viewOf(goal: StoredGoal, used: { spent: number; unpriced: boolean }, names: Record<string, string>): GoalView {
  const { id, title, text, kind, recipe, conclusion, status, coordinator, taskID, branch, pr, budget, steps, notes, reason, createdAt, updatedAt } = goal
  const sessions = [coordinator, ...steps.flatMap((step) => [step.worker, step.reviewer]), ...notes.map((note) => note.agent)]
  return {
    id,
    title,
    text,
    ...(kind ? { kind } : {}),
    ...(recipe ? { recipe } : {}),
    ...(conclusion ? { conclusion } : {}),
    status,
    ...(coordinator ? { coordinator } : {}),
    ...(taskID ? { taskID } : {}),
    ...(branch ? { branch } : {}),
    ...(pr ? { pr } : {}),
    ...(budget !== undefined ? { budget } : {}),
    steps,
    notes,
    ...(reason ? { reason } : {}),
    createdAt,
    updatedAt,
    ...used,
    names: Object.fromEntries(sessions.flatMap((session) => (session && names[session] ? [[session, names[session]!]] : []))),
  }
}

export type Member = { goal: StoredGoal; role: "coordinator" | "worker" | "reviewer" | "former"; step?: string }

/**
 * The goals of one project, under one key. Plugin instances in one process take turns on it (see JsonStore). The storage
 * has no compare-and-swap, so two OpenCode servers on one project can still both claim an action between each other's read
 * and write, and can write over each other's changes.
 */
export class GoalStore extends JsonStore<StoredGoal[]> {
  private async read(): Promise<StoredGoal[]> {
    const stored = await this.readRaw()
    return Array.isArray(stored) ? stored.filter((goal) => goal && typeof goal.id === "string" && Array.isArray(goal.steps)) : []
  }

  list() {
    return this.exclusive(() => this.read())
  }

  async get(id: string) {
    const goal = (await this.list()).find((item) => item.id === id)
    if (!goal) throw new Error(`There is no goal "${id}".`)
    return goal
  }

  add(goal: StoredGoal) {
    return this.exclusive(async () => {
      const all = [...(await this.read()), goal]
      const old = new Set(all.filter(over).toSorted((a, b) => b.updatedAt - a.updatedAt).slice(KEPT))
      await this.persist(all.filter((item) => !old.has(item)))
    })
  }

  /** Reads a goal, changes it and writes it back as one step. A change that throws writes nothing. */
  update<R>(id: string, change: (goal: StoredGoal) => R): Promise<R> {
    return this.exclusive(async () => {
      const all = await this.read()
      const goal = all.find((item) => item.id === id)
      if (!goal) throw new Error(`There is no goal "${id}".`)
      const before = JSON.stringify(goal)
      const result = change(goal)
      if (JSON.stringify(goal) !== before) {
        goal.updatedAt = Date.now()
        await this.persist(all)
      }
      return result
    })
  }

  /**
   * Records that an action is about to be carried out. False when someone is at it, or `wanted` says the goal as it is now
   * no longer asks for it.
   */
  claim(id: string, key: string, wanted: (goal: StoredGoal) => boolean, now = Date.now()) {
    return this.exclusive(async () => {
      const all = await this.read()
      const goal = all.find((item) => item.id === id)
      const held = goal?.claims[key]
      if (!goal || (held && now - held.at < CLAIM_MS) || !wanted(goal)) return false
      goal.claims[key] = { at: now, by: claimer(), failures: held?.failures ?? 0 }
      await this.persist(all)
      // Another server may have written in between.
      return (await this.read()).find((item) => item.id === id)?.claims[key]?.by === claimer()
    })
  }

  release(id: string, key: string) {
    return this.update(id, (goal) => void delete goal.claims[key])
  }

  /** The action did not work: it stays claimed, so it is tried again after the claim's time. Returns how often it failed. */
  failed(id: string, key: string) {
    return this.update(id, (goal) => {
      const claim = (goal.claims[key] ??= { at: 0, by: claimer(), failures: 0 })
      claim.at = Date.now()
      return ++claim.failures
    })
  }

  /** The goal a session belongs to and what it does there. A goal that is still going comes before a finished one. */
  async memberOf(sessionID: string): Promise<Member | undefined> {
    const all = (await this.list()).toSorted((a, b) => Number(over(a)) - Number(over(b)) || b.createdAt - a.createdAt)
    for (const goal of all) {
      if (goal.coordinator === sessionID) return { goal, role: "coordinator" }
      for (const step of goal.steps) {
        if (step.worker === sessionID) return { goal, role: "worker", step: step.id }
        if (step.reviewer === sessionID) return { goal, role: "reviewer", step: step.id }
      }
    }
    const goal = all.find((item) => item.sessions.includes(sessionID))
    return goal && { goal, role: "former" }
  }
}
