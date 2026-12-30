import { MAX_RETRIES, money, type EngineGoal } from "./goal-engine.js"
import { MAX_PARTS, MAX_THEORIES, MIN_THEORIES } from "./goal-kinds.js"
import { awaitsCause, type GoalKind, type GoalStep } from "./goals.js"
import type { Role } from "./roles.js"

// What the agents of a goal read: the instructions of their role, their first prompt and what the board tells them later.

export type GoalPart = "coordinator" | "worker" | "reviewer"

const COORDINATOR = [
  "You lead a goal. You plan it; the board starts the agents, has their work reviewed and merges it.",
  "- Read enough of the project to split the goal into steps one agent can finish and check on its own.",
  "- Each brief stands alone: what to do, the files or parts it concerns, what not to touch and how the result is checked. A step that changes the same files as another, or builds on it, names it in `after`.",
  "- Hand in the plan with board_goal_plan and end your turn: the human approves it on the board.",
  "- Leave the agents and the roadmap tasks of the steps to the board.",
  "- When the board says a step failed, decide with board_goal_retry.",
  "- When it says the goal is done, reply to the human with what was done, on which branch, how it was checked and what is left.",
].join("\n")

const COORDINATORS: Record<GoalKind, string> = {
  bug: [
    "You find the cause of a bug by setting rival theories against each other. The board starts one agent to investigate each theory and another to prove it wrong.",
    `- Read enough of the project to name ${MIN_THEORIES} to ${MAX_THEORIES} causes that could each produce the bug on its own.`,
    "- Hand them in with board_goal_plan, one step for each theory, with the role `Investigator` and no `after`. The brief stands alone: the bug as described, the suspected cause and where to look.",
    "- End your turn: the human approves the plan on the board, and the theories are then checked at the same time.",
    "- When the board says the theories are checked, name the cause with board_goal_conclude: the theory that holds and the evidence for it. When none holds, say that no theory survived.",
    "- Steps that fix the bug go in `fix` of board_goal_conclude. The human approves them before they start.",
    "- When the board says a step failed, decide with board_goal_retry.",
    "- When it says the goal is done, reply to the human with the cause, its evidence and what was done about it.",
  ].join("\n"),
  split: [
    "You lead one large change that is made in many small parts at the same time. You write the recipe and split the work; the board starts an agent for each part, has it reviewed and merges it.",
    "- Read enough of the project to find every file the change touches.",
    "- Write the recipe, which every part gets: what changes and how, with an example, and how a part is checked.",
    `- Split the work into at most ${MAX_PARTS} steps with \`files\`: the files each changes, named from the project's folder. No two parts share a file. Keep each brief to what is special about its part.`,
    "- Add one last step without `files` that checks the whole. The board makes it wait for every part.",
    "- Hand in the plan with board_goal_plan, with `recipe`, and end your turn: the human approves it on the board.",
    "- Leave the agents and the roadmap tasks of the steps to the board.",
    "- When the board says a step failed, decide with board_goal_retry.",
    "- When it says the goal is done, reply to the human with what was done, on which branch, how it was checked and what is left.",
  ].join("\n"),
}

const PART: Record<"worker" | "reviewer", string> = {
  worker: [
    "You work on one step of a goal.",
    "- Hand it in with board_goal_report. The step is finished by that call, not by a reply.",
    "- The board has your work reviewed and merged and keeps the roadmap task of the step: leave both to it.",
    "- Share a finding or decision that others of the goal need with board_goal_note.",
  ].join("\n"),
  reviewer: [
    "You review one step of a goal.",
    "- Answer with board_goal_verdict. The review is finished by that call, not by a reply.",
    "- The board keeps the roadmap task of the step: leave it to it.",
  ].join("\n"),
}

/** The role as an agent of a goal has it. It starts no agents itself: the board does. */
export const goalRole = (role: Role, part: GoalPart, kind?: GoalKind): Role => ({
  ...role,
  starts: false,
  // It only plans, so that nothing changes before the human has approved the plan.
  ...(part === "coordinator" ? { access: "plan" as const } : {}),
  // The roles of a bug hunt say all there is to their part.
  instructions: part === "coordinator" ? (kind ? COORDINATORS[kind] : COORDINATOR) : role.id.startsWith("goal:") ? role.instructions : `${role.instructions}\n\n${PART[part]}`,
})

const short = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, chars)}…` : text)

const notes = (goal: EngineGoal) => (goal.notes.length ? [`## Notes of the goal\n\n${goal.notes.map((note) => `- ${note.text}`).join("\n")}`] : [])

const head = (goal: EngineGoal) => `${goal.kind === "bug" ? "The bug, as the human described it" : "The goal, as the human gave it"}:\n\n${goal.text}`

const stepName = (goal: EngineGoal, step: GoalStep) => `step "${step.title}" (\`${step.id}\`) of the goal "${goal.title}"`

const fileList = (files: string[]) => files.map((file) => `- ${file}`).join("\n")

/** What the step's agents are told to do: its brief, and with it what its kind of goal adds. */
function task(goal: EngineGoal, step: GoalStep, heading: string) {
  if (step.theory) return [`## The theory: ${step.title}\n\n${step.brief}`]
  if (step.files) return [`## The recipe, the same for every part\n\n${goal.recipe}`, `## ${heading}\n\n${step.brief}`, `## The files of this part\n\n${fileList(step.files)}`]
  return [
    ...(goal.recipe ? [`## The recipe the parts were given\n\n${goal.recipe}`] : []),
    ...(goal.conclusion ? [`## The cause of the bug\n\n${goal.conclusion.text}`] : []),
    `## ${heading}\n\n${step.brief}`,
  ]
}

const THEORY_REPORT = "evidence for the theory, evidence against it, how to reproduce the bug and how sure you are"

const verdictOf = (step: GoalStep) => (step.verdict === "holds" ? "holds" : step.verdict === "ruled_out" ? "ruled out" : step.verdict === "unclear" ? "unclear" : step.state === "cancelled" ? "dropped" : "not challenged")

const theories = (goal: EngineGoal, chars: number) =>
  goal.steps
    .filter((step) => step.theory)
    .map((step) =>
      [`### \`${step.id}\` ${step.title}: ${verdictOf(step)}`, ...(step.result ? [`Investigator: ${short(step.result, chars)}`] : []), ...(step.challenge ? [`Challenger: ${short(step.challenge, chars)}`] : [])].join("\n\n"),
    )
    .join("\n\n")

const conclude = (goal: EngineGoal) => {
  const holding = goal.steps.filter((step) => step.theory && step.verdict === "holds")
  return holding.length
    ? "Name the cause with board_goal_conclude: in `theory` the one that holds, in `conclusion` the evidence for it, and in `fix` any steps that fix the bug."
    : "No theory holds. Call board_goal_conclude without `theory`, and say in `conclusion` that no theory survived and what was ruled out."
}

export const coordinatorPrompt = (goal: EngineGoal, change?: string) =>
  [
    `# You lead the goal "${goal.title}"`,
    head(goal),
    ...(goal.recipe ? [`## The recipe so far\n\n${goal.recipe}`] : []),
    ...(goal.steps.length
      ? [
          `## The plan so far\n\n${goal.steps.map((step) => `- \`${step.id}\` ${step.title} [${step.state}]${step.files ? `, files ${step.files.join(", ")}` : step.after.length ? `, after ${step.after.join(", ")}` : ""}`).join("\n")}`,
        ]
      : []),
    ...(awaitsCause(goal) ? [`## The theories\n\n${theories(goal, 1500)}`] : []),
    ...(goal.conclusion ? [`## The cause you named\n\n${goal.conclusion.text}`] : []),
    ...notes(goal),
    ...(change ? [`## What the human asks to change\n\n${change}`] : []),
    awaitsCause(goal) ? conclude(goal) : "Hand in the plan with board_goal_plan.",
  ].join("\n\n")

export const changeText = (goal: EngineGoal, change: string) =>
  [
    `# The human asks for changes to the plan of "${goal.title}"`,
    change,
    awaitsCause(goal)
      ? "Name the cause with board_goal_conclude, or add theories with board_goal_plan."
      : "Hand in the whole plan again with board_goal_plan. Steps that have started stay as they are: leave them out or list them unchanged.",
  ].join("\n\n")

export function workerPrompt(goal: EngineGoal, step: GoalStep, extra: { commit: boolean; again?: string; change?: string }) {
  const before = goal.steps.filter((other) => step.after.includes(other.id) && other.result)
  return [
    `# Your ${stepName(goal, step)}`,
    head(goal),
    ...task(goal, step, step.files ? "Your part" : "Your task"),
    ...(step.files ? ["Change only the files of your part: other agents change the other parts' files at the same time, and board_goal_report refuses a part that changed one."] : []),
    ...(before.length ? [`## Done before yours\n\n${before.map((other) => `- ${other.title}: ${short(other.result!, before.length > 8 ? 150 : 600)}`).join("\n")}`] : []),
    ...(extra.again ? [`## An agent before you did not finish\n\n${extra.again}${step.theory ? "" : " What it left is in your folder: look at it before you start."}`] : []),
    ...(extra.change ? [`## To change\n\n${extra.change}`] : []),
    ...notes(goal),
    `## When you are done\n\n${step.theory ? `Call board_goal_report with ${THEORY_REPORT}.` : `${extra.commit ? "Commit your work, then call" : "Call"} board_goal_report with what you changed, how you checked it and what is left.`}`,
  ].join("\n\n")
}

const change = (range?: { branch: string; base: string; head: string }) =>
  range ? [`## The change\n\nBranch \`${range.branch}\`, from commit ${range.base.slice(0, 12)} to ${range.head.slice(0, 12)}: \`git diff ${range.base.slice(0, 12)} ${range.head.slice(0, 12)}\`.`] : []

const CHALLENGE_ANSWER = "Try to prove the theory wrong, then call board_goal_verdict with `holds`, `ruled_out` or `unclear`, and in `findings` what you tried and what you saw."

export const reviewerPrompt = (goal: EngineGoal, step: GoalStep, range?: { branch: string; base: string; head: string }) =>
  [
    `# ${step.theory ? "Challenge" : "Review"} ${stepName(goal, step)}`,
    head(goal),
    ...task(goal, step, "The task"),
    `## What the ${step.theory ? "investigator found" : "worker reported"}\n\n${step.result ?? "Nothing."}`,
    ...change(range),
    ...notes(goal),
    `## Your answer\n\n${step.theory ? CHALLENGE_ANSWER : "Call board_goal_verdict with `pass`, or with `changes` and each problem: the file and line, what happens and how to see it."}`,
  ].join("\n\n")

export const reviewAgainText = (goal: EngineGoal, step: GoalStep, range?: { branch: string; base: string; head: string }) =>
  [
    `# ${step.theory ? "Challenge" : "Review"} ${stepName(goal, step)} again`,
    `${step.theory ? "The investigator found" : "The worker reported"}:\n\n${step.result ?? "Nothing."}`,
    ...change(range),
    step.theory ? CHALLENGE_ANSWER : "Check what you asked for and what changed since, then answer with board_goal_verdict.",
  ].join("\n\n")

export const feedbackText = (goal: EngineGoal, step: GoalStep, feedback: string) =>
  [`# The review of ${stepName(goal, step)} asks for changes`, feedback, ...notes(goal), "Make them, commit, and call board_goal_report again."].join("\n\n")

export const conflictText = (goal: EngineGoal, step: GoalStep, branch: string, files: string[]) =>
  `Merging your branch into \`${branch}\` conflicts in: ${files.join(", ")}. Run \`git merge ${branch}\` in your folder, resolve the conflicts, check your work and commit.`

export const conflictMessage = (goal: EngineGoal, step: GoalStep, conflict: string) =>
  [`# Your ${stepName(goal, step)} does not merge`, conflict, "Then call board_goal_report again."].join("\n\n")

export function nudgeText(goal: EngineGoal, part: GoalPart, step: GoalStep | undefined, cut: boolean) {
  const start = cut ? "Your turn was cut off." : "The board is still waiting for you."
  if (part === "worker" && step)
    return [
      `# Go on with ${stepName(goal, step)}`,
      `${start} When ${step.theory ? "you have checked the theory" : "the work is done and committed"}, call board_goal_report. For a decision that is the human's, ask with board_ask.`,
      ...task(goal, step, "The task"),
    ].join("\n\n")
  if (part === "reviewer" && step)
    return [`# Go on with the review of ${stepName(goal, step)}`, `${start} Answer with board_goal_verdict.`, ...task(goal, step, "The task"), `## What the worker reported\n\n${step.result ?? "Nothing."}`].join("\n\n")
  const failed = goal.steps.filter((item) => item.state === "failed")
  if (goal.status === "planning" && awaitsCause(goal)) return [`# The goal "${goal.title}" waits for the cause`, `${start} ${conclude(goal)}`, theories(goal, 600)].join("\n\n")
  if (goal.status === "planning") return [`# The goal "${goal.title}" has no plan yet`, `${start} Hand in the plan with board_goal_plan.`, head(goal)].join("\n\n")
  return [
    `# Steps of "${goal.title}" wait for you`,
    `${start}`,
    failed.map((item) => `- \`${item.id}\` ${item.title}: ${item.reason ?? item.state}`).join("\n") || "A step waits for a cancelled one.",
    "Decide with board_goal_retry, or change the plan with board_goal_plan.",
  ].join("\n\n")
}

export const failedText = (goal: EngineGoal, step: GoalStep, reason: string, retries: number, reply?: string) =>
  [
    `# ${stepName(goal, step).replace(/^s/, "S")} failed`,
    reason,
    `## Its brief\n\n${step.brief}`,
    ...(reply ? [`## The agent's last reply\n\n${short(reply, 1200)}`] : []),
    `Call board_goal_retry with \`step: "${step.id}"\`: the same agent or a new one, another role or a changed brief, or \`cancel: true\` to drop the step. ${MAX_RETRIES - retries === 1 ? "This is the last retry" : `There are ${MAX_RETRIES - retries} retries`} before the human is asked.`,
  ].join("\n\n")

export const retryText = (goal: EngineGoal, step: GoalStep, part: "worker" | "reviewer") =>
  [
    `# Try ${stepName(goal, step)} again`,
    step.reason ?? "It did not finish.",
    ...task(goal, step, "The task"),
    part === "reviewer" ? "Answer with board_goal_verdict." : `When ${step.theory ? "you have checked the theory" : "it is done and committed"}, call board_goal_report.`,
  ].join("\n\n")

export const orphanText = (goal: EngineGoal, step: GoalStep, reason: string) =>
  [`# ${stepName(goal, step).replace(/^s/, "S")} cannot start`, reason, "Change the plan with board_goal_plan, so that it no longer waits for that step or is left out."].join("\n\n")

export const concludeText = (goal: EngineGoal) => [`# The theories of "${goal.title}" are checked`, theories(goal, 1500), ...notes(goal), conclude(goal)].join("\n\n")

const results = (goal: EngineGoal, steps: GoalStep[]) => steps.map((step) => `- ${step.title} [${step.state}]${step.result ? `: ${short(step.result, steps.length > 8 ? 150 : 400)}` : ""}`).join("\n")

export function doneText(goal: EngineGoal) {
  const worked = goal.steps.filter((step) => !step.theory)
  const merged = goal.branch && worked.some((step) => step.state === "done")
  const branch = `The work of the steps is merged into the branch \`${goal.branch}\`, which is the human's to merge.`
  if (goal.kind === "bug")
    return [
      `# The goal "${goal.title}" is done`,
      theories(goal, 300),
      `## The cause\n\n${goal.conclusion?.theory ? goal.conclusion.text : `No theory survived. ${goal.conclusion?.text ?? ""}`}`,
      ...(worked.length ? [results(goal, worked), merged ? branch : "The work is in the project folder."] : []),
      `Reply to the human with ${goal.conclusion?.theory ? "the cause and the evidence for it" : "that no theory survived and what was ruled out"}${worked.length ? ", what was done about it and what is left" : ""}.`,
    ].join("\n\n")
  if (goal.status === "cancelled") return [`# The goal "${goal.title}" is over`, "Every step of it was stopped.", results(goal, goal.steps), "Reply to the human with what was tried and what is left."].join("\n\n")
  return [
    `# The goal "${goal.title}" is done`,
    results(goal, goal.steps),
    merged ? branch : goal.branch ? "Nothing was merged." : "The work is in the project folder.",
    "Reply to the human with what was done, on which branch, how it was checked and what is left.",
  ].join("\n\n")
}

/** What the inbox says beside the question about a plan. */
export function planSummary(goal: EngineGoal) {
  const waiting = goal.steps.filter((step) => step.state === "waiting")
  const titles = (steps: GoalStep[]) => steps.map((step) => step.title).join("; ")
  if (goal.kind === "split") {
    const parts = goal.steps.filter((step) => step.files && step.state !== "cancelled")
    return `One recipe for ${parts.length} ${parts.length === 1 ? "part" : "parts"}, then a check of the whole: ${titles(parts)}.`
  }
  if (goal.kind === "bug" && goal.conclusion) return `The cause: ${short(goal.conclusion.text, 180)} Fix in ${waiting.length} ${waiting.length === 1 ? "step" : "steps"}: ${titles(waiting)}.`
  if (goal.kind === "bug") return `${waiting.length} theories to check: ${titles(waiting)}.`
  return `${goal.steps.length} steps: ${titles(goal.steps)}.`
}

export const limitQuestion = (goal: EngineGoal, spent: number) => ({
  question: `Spending limit reached: ${short(goal.title, 40)}`,
  context: `${money(spent)} of ${money(goal.budget!)} used. Agents at work finish their turn and no new one starts.`,
})
