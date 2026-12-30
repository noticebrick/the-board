import { randomBytes } from "node:crypto"
import { MAX_MESSAGE_CHARS } from "./agent-messages.js"
import { turnEnded } from "./agents.js"
import { changedFiles, createGoalBranch, repoTop, uncommitted } from "./goal-branches.js"
import { MAX_BRIEF_CHARS, MAX_RETRIES, MAX_STEPS, money, planSteps, settled, type PlanStep, type StepMark } from "./goal-engine.js"
import { causeOf, INVESTIGATOR, planFor, strays } from "./goal-kinds.js"
import { changeText, coordinatorPrompt, goalRole, retryText } from "./goal-prompts.js"
import type { GoalDeps, GoalRunner } from "./goal-runner.js"
import { viewOf, type Member, type StoredGoal } from "./goal-store.js"
import { THEORY_VERDICTS, type GoalDecision, type GoalKind, type GoalStep, type GoalView, type TheoryVerdict } from "./goals.js"
import type { Question } from "./questions.js"
import { findRole } from "./roles.js"
import { startWithRole } from "./tools/agents.js"

// What a person does to a goal from the board, and what its agents do with their tools.

export const MAX_NOTE_CHARS = 500
export const MAX_NOTES = 50

const COORDINATOR_ROLE = "builtin:coordinator"

const slug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 24)
    .replace(/^-+|-+$/g, "") || "goal"

const over = (goal: StoredGoal) => goal.status === "done" || goal.status === "cancelled"

const requireGoing = (goal: StoredGoal) => {
  if (over(goal)) throw new Error(`The goal is ${goal.status}.`)
}

const words = (what: string, value: unknown, max: number) => {
  const clean = typeof value === "string" ? value.trim() : ""
  if (!clean) throw new Error(`The ${what} is empty.`)
  if (clean.length > max) throw new Error(`The ${what} is ${clean.length} characters; the limit is ${max}.`)
  return clean
}

/** The new limit an answer in one's own words names: "20" is a total, "5 more" is on top of the limit there is. */
export function limitFrom(answer: string, budget = 0) {
  const amounts = answer.match(/\d+(\.\d+)?/g) ?? []
  if (amounts.length !== 1) throw new Error(`"${answer}" is not a spending limit. Set it on the goal.`)
  return Number(amounts[0]) + (/\+|\b(more|extra|another|add)\b/i.test(answer) ? budget : 0)
}

const checkBudget = (budget: number | undefined) => {
  if (budget !== undefined && !(Number.isFinite(budget) && budget > 0)) throw new Error("The spending limit is a number of dollars above 0.")
}

const stepOf = (goal: StoredGoal, id: string) => {
  const step = goal.steps.find((item) => item.id === id.trim().toLowerCase())
  if (!step) throw new Error(`There is no step "${id}". Steps: ${goal.steps.map((item) => item.id).join(", ") || "none"}.`)
  return step
}

const clearReview = (mark: StepMark) => {
  delete mark.passed
  delete mark.failed
  delete mark.accepted
}

/** Sends the step to a new agent: a reviewer for work that is there, or else a worker in the same worktree. */
function replace(step: GoalStep, mark: StepMark, who: "worker" | "reviewer") {
  clearReview(mark)
  if (who === "reviewer" && step.worker) {
    delete step.reviewer
    mark.review = true
    step.state = "reviewing"
    step.attempts++
    return
  }
  if (step.worker) step.attempts++
  delete step.worker
  delete mark.review
  step.state = "ready"
}

export function createGoalCommands(deps: GoalDeps, runner: GoalRunner) {
  const { ctx, goals, names, roles, tasks } = deps

  /** Stops the turns that are running for these sessions. */
  const interrupt = async (sessions: (string | undefined)[]) => {
    for (const sessionID of sessions) {
      if (!sessionID) continue
      const time = await runner.times(sessionID)
      if (time && !turnEnded(time)) await ctx.session.interrupt({ sessionID }).catch(() => undefined)
    }
  }

  const gone = async (sessionID: string) => {
    const time = await runner.times(sessionID)
    return time === null || !!time?.archived
  }

  const startCoordinator = async (id: string, change?: string) => {
    const goal = await goals.get(id)
    const role = roles.list().find((item) => item.id === COORDINATOR_ROLE)!
    const started = await startWithRole(deps, { directory: goal.directory, role: goalRole(role, "coordinator", goal.kind), goal: id })
    const fresh = await goals.update(id, (g) => {
      g.coordinator = started.sessionID
      g.sessions.push(started.sessionID)
      runner.told(g, started.sessionID)
      delete g.reason
      return g
    })
    runner.send(fresh, started.sessionID, coordinatorPrompt(fresh, change))
    return started.name
  }

  const changed = () => {
    deps.notify()
    runner.poke()
  }

  const human = {
    async views(): Promise<GoalView[]> {
      const named = await names.all()
      const all = (await goals.list()).toSorted((a, b) => b.createdAt - a.createdAt)
      return Promise.all(all.map(async (goal) => viewOf(goal, await runner.used(goal), named)))
    },

    async start(input: { text: string; title?: string; budget?: number; kind?: GoalKind; directory: string }) {
      const text = words("goal", input.text, MAX_MESSAGE_CHARS)
      checkBudget(input.budget)
      const title = input.title?.trim() || text.split("\n")[0]!.slice(0, 60).trim()
      const id = `${slug(title)}-${randomBytes(2).toString("hex")}`
      const now = Date.now()
      await goals.add({
        id,
        title,
        text,
        ...(input.kind ? { kind: input.kind } : {}),
        status: "planning",
        ...(input.budget !== undefined ? { budget: input.budget } : {}),
        steps: [],
        notes: [],
        version: 0,
        agents: {},
        marks: {},
        directory: input.directory,
        sessions: [],
        claims: {},
        asks: {},
        createdAt: now,
        updatedAt: now,
      })
      const name = await startCoordinator(id).catch(async (error) => {
        await goals.update(id, (g) => {
          g.status = "cancelled"
          g.reason = "The coordinator could not be started."
          g.closed = true
        })
        throw error
      })
      changed()
      return { id, name }
    },

    async approve(id: string) {
      const goal = await goals.get(id)
      if (goal.limited) throw new Error("The spending limit is reached: raise it first.")
      if (!(goal.status === "awaiting_approval" || (goal.status === "paused" && goal.resume === "awaiting_approval"))) throw new Error("There is no plan waiting for approval.")
      const branch = (await repoTop(goal.directory)) ? await createGoalBranch(goal.directory, id) : undefined
      await goals.update(id, (g) => {
        if (g.version !== goal.version) throw new Error("The plan changed just now: read it again.")
        if (g.status === "paused") g.resume = "running"
        else g.status = "running"
        g.approved = true
        if (branch) g.branch = branch
        g.taskID = `goal-${g.id}`
        for (const step of g.steps) step.taskID ??= `goal-${g.id}-${step.id}`
        delete g.reason
      })
      changed()
    },

    async change(id: string, text: string) {
      const change = words("change", text, MAX_MESSAGE_CHARS)
      const goal = await goals.get(id)
      requireGoing(goal)
      if (goal.limited) throw new Error("The spending limit is reached: raise it first.")
      const lost = !goal.coordinator || (await gone(goal.coordinator))
      const fresh = await goals.update(id, (g) => {
        if (g.status === "paused") g.resume = "planning"
        else g.status = "planning"
        delete g.reason
        if (!lost) runner.told(g, g.coordinator!)
        return g
      })
      if (lost) await startCoordinator(id, change)
      else runner.send(fresh, fresh.coordinator!, changeText(fresh, change))
      changed()
    },

    async pause(id: string, paused: boolean) {
      const goal = await goals.get(id)
      requireGoing(goal)
      const { spent } = await runner.used(goal)
      await goals.update(id, (g) => {
        if (paused) {
          if (g.status === "paused") return
          g.resume = g.status
          g.status = "paused"
          g.reason = "Paused."
          return
        }
        if (g.status !== "paused") return
        if (g.budget !== undefined && spent >= g.budget) throw new Error("The spending limit is reached: raise it first.")
        g.status = g.resume ?? "running"
        delete g.resume
        delete g.limited
        delete g.reason
      })
      changed()
    },

    async limit(id: string, budget?: number) {
      checkBudget(budget)
      const goal = await goals.get(id)
      requireGoing(goal)
      const { spent } = await runner.used(goal)
      await goals.update(id, (g) => {
        if (budget === undefined) delete g.budget
        else g.budget = budget
        if (!g.limited) return
        if (budget !== undefined && spent >= budget) {
          g.reason = `The spending limit of ${money(budget)} is reached: ${money(spent)} used.`
          return
        }
        g.status = g.resume ?? "running"
        delete g.resume
        delete g.limited
        delete g.reason
      })
      changed()
    },

    async cancel(id: string) {
      const sessions = await goals.update(id, (g) => {
        requireGoing(g)
        g.status = "cancelled"
        delete g.reason
        delete g.resume
        delete g.limited
        for (const step of g.steps) {
          delete step.ask
          if (step.state !== "done") step.state = "cancelled"
        }
        return [g.coordinator, ...g.steps.flatMap((step) => [step.worker, step.reviewer])]
      })
      await interrupt(sessions)
      changed()
    },

    /** What the human says about a step that waits for them. `guidance` is what they wrote beside it. */
    async decide(id: string, stepID: string, decision: GoalDecision, guidance?: string) {
      const stop = await goals.update(id, (g) => {
        requireGoing(g)
        const step = stepOf(g, stepID)
        if (step.state !== "blocked" || !step.ask) throw new Error("That step does not wait for a decision.")
        const mark = (g.marks[step.id] ??= {})
        const why = mark.asked
        delete step.ask
        delete mark.asked
        if (decision === "stop") {
          step.state = "cancelled"
          step.reason = "Stopped by the human."
          return [step.worker, step.reviewer]
        }
        if (decision === "accept") {
          delete step.reason
          clearReview(mark)
          delete mark.feedback
          delete mark.conflict
          delete mark.review
          mark.accepted = true
          if (step.worker) {
            mark.passed = true
            step.state = "working"
          } else step.state = "done"
          return []
        }
        if (guidance) step.reason = `The human says: ${guidance}`
        if (why === "rounds" && mark.feedback) {
          mark.extra = (mark.extra ?? 0) + 1
          if (guidance) mark.feedback += `\n\nThe human says: ${guidance}`
          step.state = "reviewing"
        } else replace(step, mark, mark.failed ?? "worker")
        return []
      })
      await interrupt(stop)
      changed()
    },

    /** Takes the answer to a question of a goal. False for any other question, which goes to the agent that asked. */
    async answered(question: Question) {
      const goal = (await goals.list()).find((item) => item.asks[question.id])
      if (!goal) return false
      // An answer can be delivered twice over, by the call that gave it and by the retry of unsent ones.
      const about = await goals.update(goal.id, (g) => {
        const ask = g.asks[question.id]
        if (!ask || ask.taken) return undefined
        ask.taken = true
        return ask
      })
      if (!about) return true
      const answer = question.status === "answered" ? (question.answer ?? "").trim() : ""
      if (!answer) return true
      try {
        if (about.what === "plan") {
          if (about.version !== goal.version) return true
          if (answer === "Approve") await human.approve(goal.id)
          else if (answer === "Cancel the goal") await human.cancel(goal.id)
          else await human.change(goal.id, answer)
        } else if (about.what === "limit") {
          if (answer === "Stop the goal") await human.cancel(goal.id)
          else await human.limit(goal.id, limitFrom(answer, goal.budget))
        } else {
          if (answer === "Accept the work") await human.decide(goal.id, about.step, "accept")
          else if (answer === "Stop the step") await human.decide(goal.id, about.step, "stop")
          else await human.decide(goal.id, about.step, "again", answer === "One more round" || answer === "Try once more" ? undefined : answer)
        }
      } catch (error) {
        await goals.update(goal.id, (g) => void (g.reason = error instanceof Error ? error.message : String(error)))
        changed()
      }
      return true
    },
  }

  /** The caller as a member of a goal with that part, or the reason it is refused. */
  const as = async (sessionID: string, role: Member["role"], refusal: string) => {
    const member = await goals.memberOf(sessionID)
    if (!member || member.role !== role) throw new Error(member?.role === "former" ? "Another agent has taken over your part of this goal. End your turn." : refusal)
    requireGoing(member.goal)
    return member
  }

  const anyMember = async (sessionID: string) => {
    const main = (await deps.owner(sessionID)).sessionID
    const member = await goals.memberOf(main)
    if (!member) throw new Error("You are not an agent of a goal.")
    return { ...member, sessionID: main }
  }

  /** Takes new steps in, to be approved. Returns the steps with a task that the plan no longer has. */
  const replan = (goal: StoredGoal, steps: GoalStep[]) => {
    const left = goal.steps.filter((step) => step.taskID && !steps.some((other) => other.id === step.id))
    for (const step of steps) if (!goal.steps.includes(step)) delete goal.marks[step.id]
    goal.steps = steps
    goal.version++
    if (goal.status === "paused") goal.resume = "awaiting_approval"
    else {
      goal.status = "awaiting_approval"
      delete goal.reason
    }
    return left
  }

  const dropTasks = async (steps: GoalStep[]) => {
    for (const step of steps) await tasks.setStatus(step.taskID!, "cancelled", ["pending", "blocked", "waiting_human"])
  }

  const agent = {
    async plan(sessionID: string, plan: PlanStep[], recipe?: string) {
      const { goal } = await as(sessionID, "coordinator", "Only the coordinator of a goal hands in its plan.")
      const shape = (steps: GoalStep[]) => JSON.stringify(steps.map((step) => [step.id, step.title, step.brief, step.role, [...step.after].sort(), step.review, [...(step.files ?? [])].sort()]).sort())
      const dropped = await goals.update(goal.id, (g) => {
        requireGoing(g)
        const steps = planFor(g, plan, roles.list())
        const shared = g.kind !== "split" ? undefined : recipe?.trim() ? words("recipe", recipe, MAX_BRIEF_CHARS) : g.recipe
        if (g.kind === "split" && !shared) throw new Error("A split takes a `recipe`: what every part gets.")
        runner.told(g, sessionID)
        if (g.status === "running" && shape(steps) === shape(g.steps) && shared === g.recipe) return undefined
        if (shared) g.recipe = shared
        return replan(g, steps)
      })
      if (!dropped) return "Plan unchanged: it is the approved one\nEnd your turn."
      await dropTasks(dropped)
      changed()
      return "Plan handed in: it is with the human\nEnd your turn: the board starts the steps once it is approved, and tells you when something needs you."
    },

    async conclude(sessionID: string, input: { theory?: string; conclusion?: string; fix?: PlanStep[] }) {
      const { goal } = await as(sessionID, "coordinator", "Only the coordinator of a goal names its cause.")
      if (goal.kind !== "bug") throw new Error("board_goal_conclude is for a goal that finds a bug.")
      const found = words("conclusion", input.conclusion, MAX_MESSAGE_CHARS)
      const fix = input.fix ?? []
      if (fix.length > MAX_STEPS) throw new Error(`A plan has at most ${MAX_STEPS} steps.`)
      const dropped = await goals.update(goal.id, (g) => {
        requireGoing(g)
        const theories = g.steps.filter((step) => step.theory)
        if (!g.approved || !theories.every(settled)) throw new Error("The theories are still being checked. The board tells you when to name the cause.")
        if (g.status === "awaiting_approval") throw new Error("The plan waits for the human.")
        if (g.steps.some((step) => !step.theory && (step.worker || step.state === "done"))) throw new Error("The fix has started: change it with board_goal_plan.")
        const cause = causeOf(theories, input.theory)
        if (!cause && fix.length) throw new Error("No theory holds, so there is nothing to fix yet.")
        const steps = fix.length ? planSteps(theories, fix, roles.list()) : theories
        g.conclusion = { ...(cause ? { theory: cause } : {}), text: found }
        runner.told(g, sessionID)
        if (fix.length) return replan(g, steps)
        const left = g.steps.filter((step) => step.taskID && !step.theory)
        g.steps = steps
        if (g.status === "paused") g.resume = "running"
        else g.status = "running"
        delete g.reason
        return left
      })
      await dropTasks(dropped)
      changed()
      return fix.length ? "Cause and fix handed in: they are with the human\nEnd your turn: the board starts the fix once it is approved." : "Cause recorded\nEnd your turn: the board closes the goal and asks for your reply."
    },

    async report(sessionID: string, result: unknown) {
      const member = await as(sessionID, "worker", "Only the worker of a step reports on it.")
      const clean = words("report", result, MAX_MESSAGE_CHARS)
      const mine = stepOf(member.goal, member.step!)
      const mark = member.goal.marks[mine.id]
      if (mine.branch && mark?.tree) {
        const dirty = await uncommitted(mark.tree)
        if (dirty.length) throw new Error(`Commit your work first. Not committed: ${dirty.slice(0, 10).join(", ")}${dirty.length > 10 ? ` and ${dirty.length - 10} more` : ""}.`)
      }
      if (mine.files && mine.branch && mine.directory) {
        const wrong = strays(mine, member.goal.steps, await changedFiles(mine.directory, member.goal.id))
        if (wrong.length)
          throw new Error(
            `You changed files of other parts: ${wrong.slice(0, 10).join(", ")}${wrong.length > 10 ? ` and ${wrong.length - 10} more` : ""}. Undo your changes to them (compare with \`git diff ${member.goal.branch}...HEAD\`), commit, and say in your report what they need: the last step checks the whole.`,
          )
      }
      const review = await goals.update(member.goal.id, (g) => {
        requireGoing(g)
        const step = stepOf(g, member.step!)
        const kept = (g.marks[step.id] ??= {})
        const late = (step.state === "failed" || (step.state === "blocked" && kept.asked === "attempts")) && kept.failed !== "reviewer"
        if (step.state !== "working" && !late) throw new Error(`The step is ${step.state}: there is nothing to report now.`)
        step.result = clean
        delete step.reason
        delete step.ask
        delete kept.asked
        delete kept.failed
        delete kept.feedback
        delete kept.conflict
        const wanted = step.review && !kept.accepted
        if (wanted) kept.review = true
        else kept.passed = true
        step.state = wanted ? "reviewing" : "working"
        runner.told(g, sessionID)
        return wanted
      })
      changed()
      return `Handed in: ${review ? "a reviewer checks it next" : "the board merges it next"}\nEnd your turn: the board tells you if something is left to do.`
    },

    async verdict(sessionID: string, verdict: unknown, findings: unknown) {
      const member = await as(sessionID, "reviewer", "Only the reviewer of a step gives its verdict.")
      const theory = stepOf(member.goal, member.step!).theory
      if (theory && !THEORY_VERDICTS.includes(verdict as TheoryVerdict)) throw new Error('The verdict of a theory is "holds", "ruled_out" or "unclear".')
      if (!theory && verdict !== "pass" && verdict !== "changes") throw new Error('The verdict is "pass" or "changes".')
      const found = theory ? words("findings", findings, MAX_MESSAGE_CHARS) : verdict === "changes" ? words("list of changes", findings, MAX_MESSAGE_CHARS) : ""
      await goals.update(member.goal.id, (g) => {
        requireGoing(g)
        const step = stepOf(g, member.step!)
        const mark = (g.marks[step.id] ??= {})
        const late = (step.state === "failed" || (step.state === "blocked" && mark.asked === "attempts")) && mark.failed === "reviewer"
        if (!late && (step.state !== "reviewing" || mark.passed || mark.review || mark.feedback || mark.conflict)) throw new Error("No review is wanted from you now. End your turn.")
        delete step.ask
        delete mark.asked
        delete mark.failed
        mark.verdict = true
        step.state = "reviewing"
        // A theory is challenged once: whatever comes of it, the step is done.
        if (theory) {
          step.verdict = verdict as TheoryVerdict
          step.challenge = found
        }
        if (theory || verdict === "pass") {
          mark.passed = true
          delete step.reason
        } else {
          step.rounds++
          mark.feedback = found
          step.reason = `Changes asked: ${found.split("\n")[0]!.slice(0, 200)}`
        }
        runner.told(g, sessionID)
      })
      changed()
      return `Verdict recorded: ${verdict}\nEnd your turn.`
    },

    async retry(sessionID: string, input: { step: string; agent?: string; role?: string; brief?: string; cancel?: boolean }) {
      const { goal } = await as(sessionID, "coordinator", "Only the coordinator of a goal retries its steps.")
      const step = stepOf(goal, input.step ?? "")
      const mark = goal.marks[step.id] ?? {}
      if (input.cancel) {
        const stop = await goals.update(goal.id, (g) => {
          const current = stepOf(g, step.id)
          if (current.state !== "failed" && !(current.state === "blocked" && !current.ask)) throw new Error("board_goal_retry cancels a step that failed or cannot start. Change the plan with board_goal_plan for the others.")
          current.state = "cancelled"
          current.reason = "Cancelled by the coordinator."
          runner.told(g, sessionID)
          return [current.worker, current.reviewer]
        })
        await interrupt(stop)
        changed()
        return `Cancelled: step "${step.id}"\nEnd your turn.`
      }
      const given = input.role?.trim()
      if (step.theory && given && given.toLowerCase() !== INVESTIGATOR.name.toLowerCase()) throw new Error("A theory is checked by an Investigator.")
      const other = given && !step.theory ? findRole(roles.list().filter((role) => role.access !== "lead"), given) : undefined
      if (step.files && other && other.access !== "full") throw new Error(`Step "${step.id}" is a part, so it takes a role that edits: ${other.name} does not.`)
      const role = other?.name
      const brief = input.brief?.trim() ? words("brief", input.brief, MAX_BRIEF_CHARS) : undefined
      // A changed brief or role is about the work, so it goes to a worker.
      const who = brief || role ? "worker" : (mark.failed ?? "worker")
      const session = who === "worker" ? step.worker : step.reviewer
      // A role is set when a session is made, so another role is another agent.
      const fresh = input.agent === "new" || (!!role && role !== step.role) || !session || (await gone(session))
      const sent = await goals.update(goal.id, (g) => {
        requireGoing(g)
        const current = stepOf(g, step.id)
        if (current.state !== "failed") throw new Error(`Step "${current.id}" is ${current.state}: board_goal_retry is for a failed step.`)
        const kept = (g.marks[current.id] ??= {})
        kept.retries = (kept.retries ?? 0) + 1
        if (brief) current.brief = brief
        if (role) current.role = role
        runner.told(g, sessionID)
        if (fresh) {
          replace(current, kept, who)
          return undefined
        }
        clearReview(kept)
        current.state = who === "worker" ? "working" : "reviewing"
        runner.told(g, session!)
        return g
      })
      if (sent) runner.send(sent, session!, retryText(sent, stepOf(sent, step.id), who))
      changed()
      const left = MAX_RETRIES - ((mark.retries ?? 0) + 1)
      return `Retrying: step "${step.id}" with ${fresh ? "a new" : "the same"} ${who}\n${left > 0 ? `${left} retry left` : "No retry is left"} before the human is asked. End your turn.`
    },

    async note(sessionID: string, text: unknown) {
      const member = await anyMember(sessionID)
      const clean = words("note", text, MAX_NOTE_CHARS)
      await goals.update(member.goal.id, (g) => {
        requireGoing(g)
        if (g.notes.length >= MAX_NOTES) throw new Error(`The goal has ${MAX_NOTES} notes, which is the most it holds.`)
        g.notes.push({ id: randomBytes(4).toString("hex"), at: Date.now(), agent: member.sessionID, text: clean })
      })
      deps.notify()
      return "Note saved\nAgents of the goal started from now on read it, and board_goal_status shows it to everyone."
    },

    async status(sessionID: string) {
      const { goal } = await anyMember(sessionID)
      const named = await names.all()
      const { spent, unpriced } = await runner.used(goal)
      const name = (session?: string) => (session ? (named[session] ?? session) : undefined)
      const steps = goal.steps.map((step) => {
        const who = [step.worker && `worker ${name(step.worker)}`, step.reviewer && `reviewer ${name(step.reviewer)}`].filter(Boolean).join(", ")
        return [
          `- \`${step.id}\` ${step.title} [${step.state}${step.verdict ? `, ${step.verdict}` : ""}] ${step.role}${step.files ? `, files ${step.files.join(", ")}` : step.after.length ? `, after ${step.after.join(", ")}` : ""}${who ? `: ${who}` : ""}${step.rounds ? `, ${step.rounds} rounds` : ""}`,
          ...(step.ask ? [`  Waits for the human: ${step.ask}`] : []),
          ...(step.reason ? [`  ${step.reason.slice(0, 300)}`] : []),
          ...(step.result ? [`  Reported: ${step.result.slice(0, step.theory ? 2000 : 600)}`] : []),
          ...(step.challenge ? [`  Challenged: ${step.challenge.slice(0, 2000)}`] : []),
        ].join("\n")
      })
      return [
        `# Goal: ${goal.title} [${goal.status}]`,
        goal.text,
        ...(goal.reason ? [goal.reason] : []),
        ...(goal.recipe ? [`## Recipe\n\n${goal.recipe}`] : []),
        ...(goal.conclusion ? [`## Cause\n\n${goal.conclusion.theory ? `Theory \`${goal.conclusion.theory}\`. ` : "No theory survived. "}${goal.conclusion.text}`] : []),
        ...(goal.branch ? [`Branch: \`${goal.branch}\``] : []),
        `Used ${money(spent)}${goal.budget !== undefined ? ` of ${money(goal.budget)}` : ""}${unpriced ? ", and some work on a model without a known price" : ""}.`,
        steps.length ? `## Steps\n\n${steps.join("\n")}` : "No plan yet.",
        ...(goal.notes.length ? [`## Notes\n\n${goal.notes.map((note) => `- ${name(note.agent) ?? "Someone"}: ${note.text}`).join("\n")}`] : []),
      ].join("\n\n")
    },
  }

  return { ...human, ...agent }
}

export type GoalCommands = ReturnType<typeof createGoalCommands>
