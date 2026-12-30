/** A piece of work with a plan, which the board moves on step by step. */
export const GOAL_STATUSES = ["planning", "awaiting_approval", "running", "paused", "done", "cancelled"] as const
export type GoalStatus = (typeof GOAL_STATUSES)[number]

export const STEP_STATES = ["waiting", "ready", "working", "reviewing", "done", "failed", "blocked", "cancelled"] as const
export type StepState = (typeof STEP_STATES)[number]

/** Special kinds of goals, on the same engine. `bug`: rival theories of its cause. `split`: one large change in parts that share no file. */
export const GOAL_KINDS = ["bug", "split"] as const
export type GoalKind = (typeof GOAL_KINDS)[number]

/** What the challenge of a theory came to. */
export const THEORY_VERDICTS = ["holds", "ruled_out", "unclear"] as const
export type TheoryVerdict = (typeof THEORY_VERDICTS)[number]

export type GoalNote = { id: string; at: number; /** The agent that wrote it. */ agent?: string; text: string }

export type GoalStep = {
  id: string
  title: string
  /** What the agent must do, written to stand alone. */
  brief: string
  /** The name of the role that does it. */
  role: string
  /** Ids of the steps that must be done first. */
  after: string[]
  /** Whether a Reviewer checks it. */
  review: boolean
  state: StepState
  /** Agents that were started for it because the one before did not finish. */
  attempts: number
  /** Reviews that asked for changes. */
  rounds: number
  /** Its task on the roadmap, once the plan is approved. */
  taskID?: string
  /** Sessions. */
  worker?: string
  reviewer?: string
  directory?: string
  branch?: string
  /** What the worker reported. */
  result?: string
  /** Why it failed, is blocked or was sent back. */
  reason?: string
  /** What the human has to decide, set only while the step waits for decideStep. */
  ask?: string
  /** It investigates a theory of a bug's cause, and its review is the challenge. */
  theory?: boolean
  verdict?: TheoryVerdict
  /** What the challenger found. */
  challenge?: string
  /** The files of a part of a split, from the project's folder. */
  files?: string[]
}

export type Goal = {
  id: string
  title: string
  /** What the human asked for. */
  text: string
  /** Without one, a plan of any steps. */
  kind?: GoalKind
  /** What every part of a split gets. */
  recipe?: string
  /** The cause a bug hunt came to. Without `theory`, none survived. */
  conclusion?: { theory?: string; text: string }
  status: GoalStatus
  /** The session that leads it. */
  coordinator?: string
  taskID?: string
  /** The branch the finished steps are merged into. */
  branch?: string
  /** The pull request opened from that branch on the board. */
  pr?: string
  /** In US dollars, over every agent of the goal. */
  budget?: number
  steps: GoalStep[]
  notes: GoalNote[]
  /** Why it is paused, or what the human has to decide. */
  reason?: string
  createdAt: number
  updatedAt: number
}

/** A goal as the board shows it. */
export type GoalView = Goal & {
  /** Used so far, in US dollars. */
  spent: number
  /** Some of the work ran on a model without a known price. */
  unpriced: boolean
  /** Agent names by session, for the sessions the goal and its steps name. */
  names: Record<string, string>
}

/**
 * What a person does to a goal, as RPC methods. Agents have no tool for these.
 * goals {} -> { goals: GoalView[] }
 * startGoal { text, title?, budget?, kind? } -> { id, name }   starts a Coordinator
 * approveGoal { id } -> {}                                      the plan, or the changed plan
 * changeGoal { id, text } -> {}                                 sends the plan back with what to change
 * pauseGoal { id, paused } -> {}
 * limitGoal { id, budget? } -> {}                               without a budget there is no limit
 * cancelGoal { id } -> {}
 * openGoalPr { id } -> { url }                                  a finished goal that was started from an issue
 * decideStep { id, step, decision: "accept" | "again" | "stop" } -> {}   after three failed reviews or two failed attempts
 */
export type GoalDecision = "accept" | "again" | "stop"

/** A bug hunt whose theories are all checked and whose cause is not named yet. */
export const awaitsCause = (goal: Pick<Goal, "kind" | "conclusion" | "steps">) =>
  goal.kind === "bug" && !goal.conclusion && goal.steps.length > 0 && goal.steps.every((step) => step.state === "done" || step.state === "cancelled")
