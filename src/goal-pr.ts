import { homedir } from "node:os"
import { defused, issueOfGoal, withoutFolders } from "./action-text.js"
import { gitOutput } from "./copies.js"
import { createPr, type Context } from "./forge.js"
import { issueRepo } from "./forge/issues.js"
import type { GoalStore, StoredGoal } from "./goal-store.js"
import { globalState } from "./json-store.js"
import { signed } from "./made-with.js"
import { Serial } from "./serial.js"

// "Open PR" on a finished goal that was started from an issue: its branch is pushed and the description is written from
// what its steps reported.

export type GoalPrDeps = {
  projectID: string | undefined
  goals: GoalStore
  forge: Context
  gitlabHosts?: string[]
  /** Puts the opened pull request on the board and has it reviewed and watched. */
  add: (url: string, goal: StoredGoal) => Promise<unknown>
  madeWith: () => boolean
}

export function goalBody(goal: StoredGoal, number: number) {
  const folders = [goal.directory, ...goal.steps.map((step) => step.directory ?? ""), homedir()]
  const clean = (text: string) => withoutFolders(defused(text), folders, homedir()).trim().slice(0, 4000)
  const worked = goal.steps.filter((step) => !step.theory)
  const done = worked.filter((step) => step.state === "done")
  const left = worked.filter((step) => step.state !== "done")
  const reviewed = done.filter((step) => step.review)
  return [
    `The work of a goal on the board, started from issue #${number}.`,
    "## What was done",
    ...done.flatMap((step) => [`### ${clean(step.title)}`, clean(step.result ?? "") || "No report."]),
    ...(left.length ? ["## Left out", left.map((step) => `- ${clean(step.title)}${step.reason ? `: ${clean(step.reason)}` : ""}`).join("\n")] : []),
    ...(reviewed.length ? ["## Review", `A Reviewer agent checked: ${reviewed.map((step) => clean(step.title)).join(", ")}.`] : []),
    `Closes #${number}`,
  ].join("\n\n")
}

export function goalPr({ projectID, goals, forge, gitlabHosts, add, madeWith }: GoalPrDeps) {
  const opening = globalState(`goal-prs:${projectID}`, () => new Serial(2 * 60_000))
  return (id: string) =>
    opening.run(async () => {
      const goal = await goals.get(id)
      if (goal.pr) return goal.pr
      const number = issueOfGoal(goal.text)
      if (goal.status !== "done" || !goal.branch || !number || !goal.steps.some((step) => !step.theory && step.state === "done"))
        throw new Error("Only a finished goal that was started from an issue, with work on its branch, gets a pull request here.")
      const repo = await issueRepo(forge, goal.directory, gitlabHosts)
      const { title } = await repo.read("issue", number)
      await gitOutput(goal.directory, ["push", repo.remote, `refs/heads/${goal.branch}:refs/heads/${goal.branch}`], { env: { GIT_TERMINAL_PROMPT: "0" } })
      const body = goalBody(goal, number)
      const { url } = await createPr(forge, { title, body: madeWith() ? signed(body) : body, head: goal.branch }, goal.directory, gitlabHosts)
      await goals.update(id, (g) => void (g.pr = url))
      await add(url, goal)
      return url
    })
}
