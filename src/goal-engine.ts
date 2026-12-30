import { awaitsCause, type Goal, type GoalStep } from "./goals.js"
import type { Role } from "./roles.js"

// What moves a goal on. Everything here is pure: the runner (goal-runner.ts) gathers the facts and carries out the actions.

export const MAX_STEPS = 30
export const MAX_BRIEF_CHARS = 4000
export const MAX_TITLE_CHARS = 60
/** Reviews that may ask for changes before the human is asked. */
export const MAX_ROUNDS = 3
/** Retries of a step that did not finish before the human is asked. */
export const MAX_RETRIES = 2
/** A message that started no turn within this long did not arrive. */
export const UNHEARD_MS = 2 * 60_000
/** A stuck flag counts once the agent has had this long to act on what it was told. */
export const STUCK_GRACE_MS = 10 * 60_000

export type PlanStep = { id: string; title: string; brief: string; role: string; after?: string[]; review?: boolean; files?: string[] }

/** What the board keeps about one agent of a goal. */
export type AgentMark = {
  /** When the board last gave it something to do. */
  told: number
  /** It was reminded once and has not handed anything in since. */
  nudged?: boolean
  /** How its last turn ended, when it did not end by itself. */
  stop?: { at: number; how: "failed" | "interrupted" | "shutdown"; detail?: string }
}

/** What the board keeps about one step, beside what the view shows. */
export type StepMark = {
  retries?: number
  /** Rounds the human allowed on top of the three. */
  extra?: number
  /** The work is done and waits to be merged. */
  passed?: boolean
  /** The human took the work as it is: it needs no further review. */
  accepted?: boolean
  /** A review is wanted for what the worker reported. */
  review?: boolean
  /** What the review asked to change, until the worker has it. */
  feedback?: string
  /** What did not merge, until the worker has it. */
  conflict?: string
  /** Whose turn did not finish the step. */
  failed?: "worker" | "reviewer"
  /** What the human is asked about the step. */
  asked?: "rounds" | "attempts"
  /** The worktree the step is worked on in and the reviewer's throwaway copy, until they are removed. */
  tree?: string
  copy?: string
  /** The reviewer has answered, so its copy can go. */
  verdict?: boolean
  /** The worktree has changes that are not committed or merged, so it stays. */
  kept?: boolean
}

export type EngineGoal = Goal & {
  /** A plan was approved once: steps that have started go on while a change of it waits. */
  approved?: boolean
  /** Counts the plans handed in, so that each is asked about once. */
  version: number
  askedPlan?: number
  agents: Record<string, AgentMark>
  marks: Record<string, StepMark>
}

/** `working` also covers an agent that something will wake: a command, a message, an answer or an agent it started. */
export type AgentFact = { state: "working" | "stopped" | "gone"; /** When its last turn ended. */ idle?: number; stuck?: boolean; /** When the server started that cut its last turn off by stopping before. */ cut?: number }

export type Facts = {
  now: number
  /** In US dollars. */
  spent: number
  /** How many more agents may start. */
  room: number
  /** There is no git repository: one step works in the folder at a time. */
  serial: boolean
  agents: Record<string, AgentFact>
}

export type Action =
  | { type: "askPlan" }
  | { type: "pause"; reason: string }
  | { type: "ready"; step: string }
  | { type: "orphan"; step: string; reason: string }
  | { type: "startWorker"; step: string }
  | { type: "startReviewer"; step: string }
  | { type: "sendBack"; step: string }
  | { type: "merge"; step: string }
  | { type: "cleanup"; step: string }
  | { type: "nudge"; to: string; step?: string; counted: boolean }
  | { type: "fail"; step: string; by: "worker" | "reviewer"; reason: string }
  | { type: "ask"; step: string; why: "rounds" | "attempts"; reason: string; by?: "worker" | "reviewer" }
  | { type: "stall"; reason: string }
  | { type: "conclude" }
  | { type: "finish" }

export const isStarted = (step: GoalStep) => !!step.worker || step.attempts > 0 || step.state === "working" || step.state === "reviewing" || step.state === "done" || step.state === "failed"

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((item) => b.includes(item))

/**
 * The steps a goal has once `plan` is taken in. Steps that have started stay as they are: the plan leaves them out or lists
 * them unchanged. The rest are replaced by what the plan lists.
 */
export function planSteps(current: GoalStep[], plan: PlanStep[], roles: Role[]): GoalStep[] {
  if (!plan.length) throw new Error("The plan has no steps.")
  // One that leads works in the project itself, and a step has a copy of its own.
  const usable = roles.filter((role) => !role.hidden && role.access !== "lead")
  const started = current.filter(isStarted)
  const listed = new Set<string>()
  const planned: GoalStep[] = plan.map((input) => {
    const id = (input.id ?? "").trim().toLowerCase()
    if (!/^[a-z0-9][a-z0-9_-]{0,23}$/.test(id)) throw new Error(`Step id "${input.id}" must be 1 to 24 of a-z, 0-9, "-" and "_".`)
    if (listed.has(id)) throw new Error(`Two steps have the id "${id}".`)
    listed.add(id)
    const title = (input.title ?? "").trim()
    const brief = (input.brief ?? "").trim()
    const after = [...new Set((input.after ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean))]
    const wanted = (input.role ?? "").trim().toLowerCase()
    const old = started.find((step) => step.id === id)
    if (old) {
      const changed = title !== old.title || brief !== old.brief || wanted !== old.role.toLowerCase() || !sameList(after, old.after) || (input.review !== undefined && input.review !== old.review)
      if (changed) throw new Error(`Step "${id}" has started and stays as it is: leave it out of the plan, or list it unchanged.`)
      return old
    }
    if (!title) throw new Error(`Step "${id}" has no title.`)
    if (title.length > MAX_TITLE_CHARS) throw new Error(`The title of step "${id}" is longer than ${MAX_TITLE_CHARS} characters.`)
    if (!brief) throw new Error(`Step "${id}" has no brief.`)
    if (brief.length > MAX_BRIEF_CHARS) throw new Error(`The brief of step "${id}" is longer than ${MAX_BRIEF_CHARS} characters.`)
    const role = usable.find((item) => item.name.toLowerCase() === wanted || item.id === wanted)
    if (!role) throw new Error(`Step "${id}": there is no role "${input.role}". Roles: ${usable.map((item) => item.name).join(", ") || "none"}.`)
    const before = current.find((step) => step.id === id)
    return { id, title, brief, role: role.name, after, review: input.review ?? role.access === "full", state: "waiting", attempts: 0, rounds: 0, ...(before?.taskID ? { taskID: before.taskID } : {}) }
  })
  const steps = [...started.filter((step) => !listed.has(step.id)), ...planned]
  const byID = new Map(steps.map((step) => [step.id, step]))
  for (const step of planned) {
    if (isStarted(step)) continue
    for (const id of step.after) {
      if (id === step.id) throw new Error(`Step "${step.id}" waits for itself.`)
      const other = byID.get(id)
      if (!other) throw new Error(`Step "${step.id}" waits for "${id}", which is not a step of the plan.`)
      if (other.state === "cancelled" && isStarted(other)) throw new Error(`Step "${step.id}" waits for "${id}", which was cancelled.`)
    }
  }
  const clear = new Set<string>()
  const walk = (id: string, path: string[]) => {
    if (clear.has(id)) return
    if (path.includes(id)) throw new Error(`The steps wait for each other in a circle: ${[...path.slice(path.indexOf(id)), id].join(" -> ")}.`)
    for (const other of byID.get(id)?.after ?? []) walk(other, [...path, id])
    clear.add(id)
  }
  for (const step of steps) walk(step.id, [])
  return steps
}

type Problem = "gone" | "stuck" | "failed" | "stopped" | "cut"

/** What is wrong with an agent that was told to do something and has not handed it in. */
export function problemOf(mark: AgentMark | undefined, fact: AgentFact | undefined, now: number): Problem | undefined {
  if (!fact) return undefined
  if (fact.state === "gone") return "gone"
  const told = mark?.told ?? 0
  // One that was told something since then is on its way.
  if (fact.cut && told < fact.cut) return "cut"
  if (fact.stuck && now - told >= STUCK_GRACE_MS) return "stuck"
  if (fact.state === "working") return undefined
  const stop = mark?.stop && mark.stop.at >= told ? mark.stop : undefined
  // The human stopped it, and only the human starts it again.
  if (stop?.how === "interrupted") return undefined
  if (stop?.how === "shutdown") return "cut"
  if (stop?.how === "failed") return "failed"
  if ((fact.idle ?? 0) >= told) return "stopped"
  return now - told >= UNHEARD_MS ? "stopped" : undefined
}

const PROBLEM_WORDS: Record<Problem, string> = {
  gone: "'s session is gone",
  stuck: " is stuck",
  failed: "'s turn failed",
  stopped: " ended its turn without handing in its work",
  cut: " was cut off",
}

export const money = (amount: number) => `$${amount.toFixed(2)}`

export const settled = (step: GoalStep) => step.state === "done" || step.state === "cancelled"

/** Steps that cannot start: they wait for a cancelled one, or for one that waits so itself. */
export function orphaned(goal: EngineGoal) {
  const found = new Set<GoalStep>()
  const lost = (id: string) => goal.steps.some((other) => other.id === id && (other.state === "cancelled" || found.has(other)))
  for (let size = -1; size !== found.size; ) {
    size = found.size
    for (const step of goal.steps) if (step.state === "blocked" && !step.ask && !step.worker && step.after.some(lost)) found.add(step)
  }
  return [...found]
}

const askText = {
  rounds: "Accept the work, allow one more round, or stop the step?",
  attempts: "Accept the work as it is, try once more, or stop the step?",
}

/**
 * Which of a step's copies can go: the reviewer's after its verdict, the worktree once the step is done or stopped, or with
 * the whole goal cancelled. Neither goes while its agent is still in a turn.
 */
export function removable(goal: EngineGoal, facts: Facts, step: GoalStep) {
  const mark = goal.marks[step.id]
  const idle = (id?: string) => !id || facts.agents[id]?.state !== "working"
  return {
    copy: !!mark?.copy && (!!mark.verdict || settled(step)) && idle(step.reviewer),
    tree: !!mark?.tree && !mark.kept && (settled(step) || goal.status === "cancelled") && idle(step.worker),
  }
}

function cleanups(goal: EngineGoal, facts: Facts): Action[] {
  return goal.steps.flatMap((step) => {
    const { copy, tree } = removable(goal, facts, step)
    return copy || tree ? [{ type: "cleanup" as const, step: step.id }] : []
  })
}

export function next(goal: EngineGoal, facts: Facts): Action[] {
  const { status } = goal
  if (status === "done" || status === "cancelled") return cleanups(goal, facts)
  const finished = !!goal.approved && goal.steps.length > 0 && goal.steps.every(settled)
  // A bug hunt ends with the cause its coordinator names, not with its last theory.
  const undecided = !!goal.approved && awaitsCause(goal)
  if (finished && !undecided && (status === "running" || status === "paused")) return [{ type: "finish" }, ...cleanups(goal, facts)]

  const actions: Action[] = []
  const spentOut = goal.budget !== undefined && facts.spent >= goal.budget
  if (undecided && status === "running" && !spentOut) actions.push({ type: "conclude" })
  if (spentOut && status !== "paused") actions.push({ type: "pause", reason: `The spending limit of ${money(goal.budget!)} is reached: ${money(facts.spent)} used.` })
  const halted = status === "paused" || spentOut
  if (status === "awaiting_approval" && !spentOut && goal.askedPlan !== goal.version) actions.push({ type: "askPlan" })

  const coordinator = goal.coordinator ? facts.agents[goal.coordinator] : undefined
  const coordinatorMark = goal.coordinator ? goal.agents[goal.coordinator] : undefined
  const coordinatorTrouble = halted ? undefined : problemOf(coordinatorMark, coordinator, facts.now)
  if (status === "planning" && coordinatorTrouble) {
    if (coordinatorTrouble === "cut") actions.push({ type: "nudge", to: goal.coordinator!, counted: false })
    else if (coordinatorTrouble !== "gone" && !coordinatorMark?.nudged) actions.push({ type: "nudge", to: goal.coordinator!, counted: true })
    else actions.push({ type: "stall", reason: coordinatorTrouble === "gone" ? "The coordinator's session is gone. Ask for changes to start a new one, or cancel the goal." : `The coordinator stopped without ${undecided ? "naming the cause" : "a plan"}. Ask for changes to say what to do, or cancel the goal.` })
  }

  // Steps that have started go on while a change of the plan waits for approval. New ones wait.
  const going = !halted && (status === "running" || !!goal.approved)
  let room = facts.room
  const ask = (step: GoalStep, why: "rounds" | "attempts", reason: string, by?: "worker" | "reviewer") =>
    actions.push({ type: "ask", step: step.id, why, reason: `${reason} ${askText[why]}`.trim(), ...(by ? { by } : {}) })

  const trouble = (step: GoalStep, by: "worker" | "reviewer") => {
    if (!going) return
    const session = by === "worker" ? step.worker : step.reviewer
    if (!session) return
    const mark = goal.agents[session]
    const problem = problemOf(mark, facts.agents[session], facts.now)
    if (!problem) return
    if (problem === "cut") return void actions.push({ type: "nudge", to: session, step: step.id, counted: false })
    if (problem !== "gone" && !mark?.nudged) return void actions.push({ type: "nudge", to: session, step: step.id, counted: true })
    const detail = problem === "failed" && mark?.stop?.detail ? `: ${mark.stop.detail}` : ""
    const reason = `The ${by}${PROBLEM_WORDS[problem]}${detail}.`
    const retries = goal.marks[step.id]?.retries ?? 0
    if (retries >= MAX_RETRIES || !coordinator || coordinator.state === "gone") ask(step, "attempts", reason, by)
    else actions.push({ type: "fail", step: step.id, by, reason })
  }

  for (const step of goal.steps) {
    const mark = goal.marks[step.id] ?? {}
    if (step.state !== "working" && step.state !== "reviewing") continue
    if (mark.passed) {
      actions.push({ type: "merge", step: step.id })
      continue
    }
    const worker = step.worker ? facts.agents[step.worker] : undefined
    const sendBack = () => {
      if (!going) return
      if (worker && worker.state !== "gone") actions.push({ type: "sendBack", step: step.id })
      else if (status === "running" && room > 0) {
        room--
        actions.push({ type: "startWorker", step: step.id })
      }
    }
    if (mark.conflict) sendBack()
    else if (step.state === "working") trouble(step, "worker")
    else if (mark.feedback) {
      if (step.rounds >= MAX_ROUNDS + (mark.extra ?? 0)) ask(step, "rounds", `${step.rounds} reviews asked for changes.`)
      else sendBack()
    } else if (mark.review) {
      if (!going) continue
      // The reviewer of the round before looks again, and takes no new place.
      if (step.reviewer && facts.agents[step.reviewer] && facts.agents[step.reviewer]!.state !== "gone") actions.push({ type: "startReviewer", step: step.id })
      else if (room > 0) {
        room--
        actions.push({ type: "startReviewer", step: step.id })
      }
    } else trouble(step, "reviewer")
  }

  const failed = goal.steps.filter((step) => step.state === "failed")
  const orphans = orphaned(goal)
  if (going && (failed.length || orphans.length) && goal.coordinator) {
    const problem = coordinatorTrouble
    if (status !== "planning" && problem) {
      if (problem === "cut") actions.push({ type: "nudge", to: goal.coordinator, counted: false })
      else if (problem !== "gone" && !coordinatorMark?.nudged) actions.push({ type: "nudge", to: goal.coordinator, counted: true })
      else {
        for (const step of failed) ask(step, "attempts", `${step.reason ?? ""} The coordinator did not take it up.`.trim())
        const reason = "Steps wait for a cancelled one. Ask for changes to the plan, or cancel the goal."
        if (orphans.length && !failed.length && goal.reason !== reason) actions.push({ type: "stall", reason })
      }
    }
  }
  // A failed step with nobody left to decide about it goes to the human.
  if (going && !goal.coordinator) for (const step of failed) ask(step, "attempts", step.reason ?? "")

  let busy = goal.steps.some((step) => step.state === "working" || step.state === "reviewing" || step.state === "failed" || (step.state === "blocked" && !!step.worker))
  for (const step of goal.steps) {
    if (step.state !== "waiting" && step.state !== "ready") continue
    const after = step.after.map((id) => goal.steps.find((other) => other.id === id))
    const lost = after.find((other) => other && (other.state === "cancelled" || orphans.includes(other)))
    if (lost) {
      if (goal.approved && !halted && status === "running") actions.push({ type: "orphan", step: step.id, reason: `Waits for "${lost.title}", which ${lost.state === "cancelled" ? "was cancelled" : "cannot start"}.` })
      continue
    }
    if (status !== "running" || halted || after.some((other) => other?.state !== "done")) continue
    if (step.state === "waiting") actions.push({ type: "ready", step: step.id })
    if (room <= 0 || (facts.serial && busy)) continue
    room--
    busy = true
    actions.push({ type: "startWorker", step: step.id })
  }
  actions.push(...cleanups(goal, facts))
  return actions
}
