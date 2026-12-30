import { isStarted, MAX_STEPS, planSteps, type PlanStep } from "./goal-engine.js"
import type { Goal, GoalStep } from "./goals.js"
import { findRole, type Role } from "./roles.js"

// What a plan of each kind of goal must be, and the two roles of a bug hunt. Pure, like the engine.

export const MIN_THEORIES = 2
export const MAX_THEORIES = 4
export const MAX_PARTS = 30

export const INVESTIGATOR: Role = {
  id: "goal:investigator",
  name: "Investigator",
  access: "check",
  starts: false,
  builtin: true,
  hidden: false,
  instructions: [
    "You check one theory of what causes a bug. Run the project and try things in your copy: nothing written in it is kept.",
    "- Look for what speaks against the theory as hard as for what speaks for it.",
    "- Hand in with board_goal_report: evidence for, evidence against, how to reproduce the bug and how sure you are, with the files, lines and commands. The step is finished by that call, not by a reply.",
    "- Another agent then tries to prove you wrong, so write down what it needs to check you.",
  ].join("\n"),
}

export const CHALLENGER: Role = {
  id: "goal:challenger",
  name: "Challenger",
  access: "check",
  starts: false,
  builtin: true,
  hidden: false,
  instructions: [
    "Another agent investigated a theory of what causes a bug. You try to prove that theory wrong. Nothing written in your copy is kept.",
    "- Check its evidence yourself, and look for another explanation of what it saw.",
    "- Answer with board_goal_verdict: `holds` when you could not break it and saw the evidence yourself, `ruled_out` when something shows it is not the cause, `unclear` when neither can be shown. The review is finished by that call, not by a reply.",
  ].join("\n"),
}

const idOf = (step: { id?: string }) => (step.id ?? "").trim().toLowerCase()

/** A file as a plan names it, from the project's folder, in one spelling. */
export function fileName(name: string) {
  const slashed = name.trim().replace(/\\/g, "/")
  const parts = slashed.split("/").filter((part) => part && part !== ".")
  if (!parts.length || /^([a-z]:|\/)/i.test(slashed) || parts.includes("..") || /[*?]/.test(slashed))
    throw new Error(`"${name}" is not a file of the project: name each file from the project's folder, such as src/parser.ts.`)
  return parts.join("/")
}

/** Whether two names mean one file, or one is a folder that holds the other. Windows tells no files apart by case. */
const meets = (a: string, b: string) => {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()]
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`)
}

const sameFiles = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((file) => b.includes(file))

const isPart = (step: GoalStep) => !!step.files && step.state !== "cancelled"

/** The files a part changed that are another part's. */
export const strays = (step: GoalStep, steps: GoalStep[], changed: string[]) =>
  changed.flatMap((file) => {
    if (step.files!.some((own) => meets(own, file))) return []
    const other = steps.find((item) => item.id !== step.id && isPart(item) && item.files!.some((theirs) => meets(theirs, file)))
    return other ? [`${file} (part "${other.id}")`] : []
  })

function refuseOverlap(parts: GoalStep[]) {
  const found: string[] = []
  const named: { file: string; part: string }[] = []
  for (const part of parts)
    for (const file of part.files!) {
      const other = named.find((item) => item.part !== part.id && meets(item.file, file))
      if (other)
        found.push(
          other.file.toLowerCase() === file.toLowerCase()
            ? `"${other.part}" and "${part.id}" both name ${file}`
            : `"${other.part}" names ${other.file} and "${part.id}" names ${file}, one inside the other`,
        )
      named.push({ file, part: part.id })
    }
  if (found.length) throw new Error(`Parts must not share files. ${found.slice(0, 8).join("; ")}${found.length > 8 ? `; and ${found.length - 8} more` : ""}.`)
}

function splitSteps(current: GoalStep[], plan: PlanStep[], roles: Role[]) {
  const started = current.filter(isStarted)
  const before = (id: string) => started.find((step) => step.id === id)
  const files = new Map<string, string[]>()
  for (const input of plan) {
    const old = before(idOf(input))
    const given = input.files && [...new Set(input.files.map(fileName))]
    if (old && given && !sameFiles(given, old.files)) throw new Error(`Step "${old.id}" has started and stays as it is: leave it out of the plan, or list it unchanged.`)
    const named = old ? old.files : given
    if (named?.length) files.set(idOf(input), named)
  }

  // The check of the whole is the step without files. The board makes it wait for every part.
  const listed = new Set(plan.map(idOf))
  const kept = started.filter((step) => !listed.has(step.id))
  const live = [...new Set([...kept.map((step) => step.id), ...listed])].filter((id) => before(id)?.state !== "cancelled")
  const filesOf = (id: string) => files.get(id) ?? before(id)?.files
  const checks = live.filter((id) => !filesOf(id))
  const parts = live.filter((id) => filesOf(id))
  if (!checks.length) throw new Error("Add one last step without `files`, which checks the whole.")
  if (checks.length > 1) throw new Error(`Give every part its \`files\`: only the check of the whole has none. Without files: ${checks.join(", ")}.`)
  if (!parts.length) throw new Error("The plan has no parts: give each part its `files`.")
  if (parts.length > MAX_PARTS) throw new Error(`A split has at most ${MAX_PARTS} parts; this plan has ${parts.length}.`)
  const running = before(checks[0]!)
  if (running && parts.some((id) => !running.after.includes(id))) throw new Error(`The check of the whole ("${running.id}") has started, so no part can be added.`)

  const steps = planSteps(current, plan.map((input) => (idOf(input) === checks[0] ? { ...input, after: running ? running.after : parts } : input)), roles).map((step) => {
    const named = files.get(step.id)
    if (isStarted(step) || !named) return step
    if (findRole(roles, step.role).access !== "full") throw new Error(`Step "${step.id}" is a part, so it takes a role that edits: ${step.role} does not.`)
    return { ...step, files: named, review: true }
  })
  refuseOverlap(steps.filter(isPart))
  return steps
}

function theorySteps(current: GoalStep[], plan: PlanStep[], roles: Role[]) {
  const started = new Set(current.filter(isStarted).map((step) => step.id))
  for (const input of plan) {
    if (started.has(idOf(input))) continue
    if ((input.role ?? "").trim().toLowerCase() !== "investigator")
      throw new Error(`Step "${input.id}": until the cause is named with board_goal_conclude, every step is a theory with the role Investigator.`)
    if (input.after?.length) throw new Error(`Step "${input.id}": theories are checked at the same time, so none has \`after\`.`)
  }
  const steps = planSteps(current, plan, [INVESTIGATOR, ...roles]).map((step) => (isStarted(step) ? step : { ...step, theory: true, review: true }))
  const live = steps.filter((step) => step.state !== "cancelled")
  if (live.length < MIN_THEORIES || live.length > MAX_THEORIES) throw new Error(`A bug takes ${MIN_THEORIES} to ${MAX_THEORIES} theories; this plan has ${live.length}.`)
  const said = (step: GoalStep) => [step.title, step.brief].map((text) => text.toLowerCase().replace(/\s+/g, " "))
  for (const [index, step] of live.entries()) {
    const twin = live.slice(0, index).find((other) => said(other).some((text, i) => text === said(step)[i]))
    if (twin) throw new Error(`Theories "${twin.id}" and "${step.id}" say the same: give each a cause of its own.`)
  }
  return steps
}

/** The steps of a goal once `plan` is taken in, held to the rules of the goal's kind. */
export function planFor(goal: Pick<Goal, "kind" | "conclusion" | "steps">, plan: PlanStep[], roles: Role[]): GoalStep[] {
  if (goal.kind === "split") return splitSteps(goal.steps, plan, roles)
  if (goal.kind === "bug" && !goal.conclusion) return theorySteps(goal.steps, plan, roles)
  if (plan.length > MAX_STEPS) throw new Error(`A plan has at most ${MAX_STEPS} steps; this one has ${plan.length}.`)
  return planSteps(goal.steps, plan, roles)
}

/** What may be named as the cause: a theory that holds, or none when none does. */
export function causeOf(steps: GoalStep[], named: string | undefined) {
  const holding = steps.filter((step) => step.theory && step.verdict === "holds").map((step) => step.id)
  const id = named?.trim().toLowerCase()
  if (!holding.length) {
    if (id) throw new Error("No theory holds: conclude without `theory`, and say that none survived.")
    return undefined
  }
  if (!id || !holding.includes(id)) throw new Error(`Name in \`theory\` one that holds: ${holding.join(", ")}.`)
  return id
}
