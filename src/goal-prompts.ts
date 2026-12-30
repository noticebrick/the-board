import { MAX_RETRIES, money, type EngineGoal } from "./goal-engine.js"
import type { GoalStep } from "./goals.js"
import type { Role } from "./roles.js"

// What the agents of a goal read: the instructions of their role, their first prompt and what the board tells them later.

export type GoalPart = "coordinator" | "worker" | "reviewer"

const COORDINATOR = [
  "You lead a goal. You plan it; the board starts the agents, has their work reviewed and merges it.",
  "- Read enough of the project to split the goal into steps one agent can finish and check on its own.",
  "- Each brief stands alone: what to do, the files or parts it concerns, what not to touch and how the result is checked. A step that changes the same files as another, or builds on it, names it in `after`.",
  "- Hand in the plan with goal_plan and end your turn: the human approves it on the board.",
  "- Leave the agents and the roadmap tasks of the steps to the board.",
  "- When the board says a step failed, decide with goal_retry.",
  "- When it says the goal is done, reply to the human with what was done, on which branch, how it was checked and what is left.",
].join("\n")

const PART: Record<"worker" | "reviewer", string> = {
  worker: [
    "You work on one step of a goal.",
    "- Hand it in with goal_report. The step is finished by that call, not by a reply.",
    "- The board has your work reviewed and merged and keeps the roadmap task of the step: leave both to it.",
    "- Share a finding or decision that others of the goal need with goal_note.",
  ].join("\n"),
  reviewer: [
    "You review one step of a goal.",
    "- Answer with goal_verdict. The review is finished by that call, not by a reply.",
    "- The board keeps the roadmap task of the step: leave it to it.",
  ].join("\n"),
}

/** The role as an agent of a goal has it. It starts no agents itself: the board does. */
export const goalRole = (role: Role, part: GoalPart): Role => ({
  ...role,
  starts: false,
  instructions: part === "coordinator" ? COORDINATOR : `${role.instructions}\n\n${PART[part]}`,
})

const short = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, chars)}…` : text)

const notes = (goal: EngineGoal) => (goal.notes.length ? [`## Notes of the goal\n\n${goal.notes.map((note) => `- ${note.text}`).join("\n")}`] : [])

const head = (goal: EngineGoal) => `The goal, as the human gave it:\n\n${goal.text}`

const stepName = (goal: EngineGoal, step: GoalStep) => `step "${step.title}" (\`${step.id}\`) of the goal "${goal.title}"`

export const coordinatorPrompt = (goal: EngineGoal, change?: string) =>
  [
    `# You lead the goal "${goal.title}"`,
    head(goal),
    ...(goal.steps.length ? [`## The plan so far\n\n${goal.steps.map((step) => `- \`${step.id}\` ${step.title} [${step.state}]${step.after.length ? `, after ${step.after.join(", ")}` : ""}`).join("\n")}`] : []),
    ...notes(goal),
    ...(change ? [`## What the human asks to change\n\n${change}`] : []),
    "Hand in the plan with goal_plan.",
  ].join("\n\n")

export const changeText = (goal: EngineGoal, change: string) =>
  [`# The human asks for changes to the plan of "${goal.title}"`, change, "Hand in the whole plan again with goal_plan. Steps that have started stay as they are: leave them out or list them unchanged."].join("\n\n")

export function workerPrompt(goal: EngineGoal, step: GoalStep, extra: { commit: boolean; again?: string; change?: string }) {
  const before = goal.steps.filter((other) => step.after.includes(other.id) && other.result)
  return [
    `# Your ${stepName(goal, step)}`,
    head(goal),
    `## Your task\n\n${step.brief}`,
    ...(before.length ? [`## Done before yours\n\n${before.map((other) => `- ${other.title}: ${short(other.result!, 600)}`).join("\n")}`] : []),
    ...(extra.again ? [`## An agent before you did not finish\n\n${extra.again} What it left is in your folder: look at it before you start.`] : []),
    ...(extra.change ? [`## To change\n\n${extra.change}`] : []),
    ...notes(goal),
    `## When you are done\n\n${extra.commit ? "Commit your work, then call" : "Call"} goal_report with what you changed, how you checked it and what is left.`,
  ].join("\n\n")
}

const change = (range?: { branch: string; base: string; head: string }) =>
  range ? [`## The change\n\nBranch \`${range.branch}\`, from commit ${range.base.slice(0, 12)} to ${range.head.slice(0, 12)}: \`git diff ${range.base.slice(0, 12)} ${range.head.slice(0, 12)}\`.`] : []

export const reviewerPrompt = (goal: EngineGoal, step: GoalStep, range?: { branch: string; base: string; head: string }) =>
  [
    `# Review ${stepName(goal, step)}`,
    head(goal),
    `## The task\n\n${step.brief}`,
    `## What the worker reported\n\n${step.result ?? "Nothing."}`,
    ...change(range),
    ...notes(goal),
    "## Your answer\n\nCall goal_verdict with `pass`, or with `changes` and each problem: the file and line, what happens and how to see it.",
  ].join("\n\n")

export const reviewAgainText = (goal: EngineGoal, step: GoalStep, range?: { branch: string; base: string; head: string }) =>
  [
    `# Review ${stepName(goal, step)} again`,
    `The worker reported:\n\n${step.result ?? "Nothing."}`,
    ...change(range),
    "Check what you asked for and what changed since, then answer with goal_verdict.",
  ].join("\n\n")

export const feedbackText = (goal: EngineGoal, step: GoalStep, feedback: string) =>
  [`# The review of ${stepName(goal, step)} asks for changes`, feedback, ...notes(goal), "Make them, commit, and call goal_report again."].join("\n\n")

export const conflictText = (goal: EngineGoal, step: GoalStep, branch: string, files: string[]) =>
  `Merging your branch into \`${branch}\` conflicts in: ${files.join(", ")}. Run \`git merge ${branch}\` in your folder, resolve the conflicts, check your work and commit.`

export const conflictMessage = (goal: EngineGoal, step: GoalStep, conflict: string) =>
  [`# Your ${stepName(goal, step)} does not merge`, conflict, "Then call goal_report again."].join("\n\n")

export function nudgeText(goal: EngineGoal, part: GoalPart, step: GoalStep | undefined, cut: boolean) {
  const start = cut ? "Your turn was cut off." : "The board is still waiting for you."
  if (part === "worker" && step)
    return [`# Go on with ${stepName(goal, step)}`, `${start} When the work is done and committed, call goal_report. For a decision that is the human's, ask with board_ask.`, `## The task\n\n${step.brief}`].join("\n\n")
  if (part === "reviewer" && step)
    return [`# Go on with the review of ${stepName(goal, step)}`, `${start} Answer with goal_verdict.`, `## The task\n\n${step.brief}`, `## What the worker reported\n\n${step.result ?? "Nothing."}`].join("\n\n")
  const failed = goal.steps.filter((item) => item.state === "failed")
  if (goal.status === "planning") return [`# The goal "${goal.title}" has no plan yet`, `${start} Hand in the plan with goal_plan.`, head(goal)].join("\n\n")
  return [
    `# Steps of "${goal.title}" wait for you`,
    `${start}`,
    failed.map((item) => `- \`${item.id}\` ${item.title}: ${item.reason ?? item.state}`).join("\n") || "A step waits for a cancelled one.",
    "Decide with goal_retry, or change the plan with goal_plan.",
  ].join("\n\n")
}

export const failedText = (goal: EngineGoal, step: GoalStep, reason: string, retries: number, reply?: string) =>
  [
    `# ${stepName(goal, step).replace(/^s/, "S")} failed`,
    reason,
    `## Its brief\n\n${step.brief}`,
    ...(reply ? [`## The agent's last reply\n\n${short(reply, 1200)}`] : []),
    `Call goal_retry with \`step: "${step.id}"\`: the same agent or a new one, another role or a changed brief, or \`cancel: true\` to drop the step. ${MAX_RETRIES - retries === 1 ? "This is the last retry" : `There are ${MAX_RETRIES - retries} retries`} before the human is asked.`,
  ].join("\n\n")

export const retryText = (goal: EngineGoal, step: GoalStep, part: "worker" | "reviewer") =>
  [
    `# Try ${stepName(goal, step)} again`,
    step.reason ?? "It did not finish.",
    `## The task\n\n${step.brief}`,
    part === "worker" ? "When it is done and committed, call goal_report." : "Answer with goal_verdict.",
  ].join("\n\n")

export const orphanText = (goal: EngineGoal, step: GoalStep, reason: string) =>
  [`# ${stepName(goal, step).replace(/^s/, "S")} cannot start`, reason, "Change the plan with goal_plan, so that it no longer waits for that step or is left out."].join("\n\n")

export const doneText = (goal: EngineGoal) =>
  [
    `# The goal "${goal.title}" is done`,
    goal.steps.map((step) => `- ${step.title} [${step.state}]${step.result ? `: ${short(step.result, 400)}` : ""}`).join("\n"),
    goal.branch ? `The work of the steps is merged into the branch \`${goal.branch}\`, which is the human's to merge.` : "The work is in the project folder.",
    "Reply to the human with what was done, on which branch, how it was checked and what is left.",
  ].join("\n\n")

export const limitQuestion = (goal: EngineGoal, spent: number) => ({
  question: `Spending limit reached: ${short(goal.title, 40)}`,
  context: `${money(spent)} of ${money(goal.budget!)} used. Agents at work finish their turn and no new one starts.`,
})
