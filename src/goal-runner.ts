import { turnEnded, type SessionTimes } from "./agents.js"
import { endCut, SERVER_START } from "./server-start.js"
import { inheritModel } from "./agent-messages.js"
import type { Stop } from "./dispatches.js"
import { mergeStep, removeStepWorktree, removeThrowaway, repoTop, reviewRange, stepBranch, stepWorktree, throwaway, type Tree } from "./goal-branches.js"
import { next, removable, type Action, type AgentFact, type Facts } from "./goal-engine.js"
import { CHALLENGER, INVESTIGATOR } from "./goal-kinds.js"
import { concludeText, conflictMessage, conflictText, doneText, failedText, feedbackText, goalRole, limitQuestion, nudgeText, orphanText, planSummary, reviewAgainText, reviewerPrompt, workerPrompt, type GoalPart } from "./goal-prompts.js"
import type { GoalStore, StoredGoal } from "./goal-store.js"
import type { GoalStep, StepState } from "./goals.js"
import { globalState } from "./json-store.js"
import { findRole } from "./roles.js"
import { Serial } from "./serial.js"
import { hasHelp } from "./subagents.js"
import type { Task, TaskStatusID } from "./tasks.js"
import { atWork, startsOf, startWithRole } from "./tools/agents.js"
import type { Services } from "./tools/context.js"
import type { Totals } from "./usage.js"

export type GoalDeps = Pick<Services, "ctx" | "projectID" | "queue" | "questions" | "tasks" | "names" | "dispatches" | "roles" | "agentRoles" | "maxAgents" | "sessionInfo" | "reply" | "notify" | "owner"> & {
  goals: GoalStore
  /** What each agent and its subagents used, by the agent's session. */
  spend: () => Promise<Record<string, Totals>>
  /** Whether the board flags the agent as stuck. */
  flagged: (sessionID: string) => boolean
  /** Whether the board waits to continue it or a subagent of it after an error (see resume.ts). */
  resuming?: (sessionID: string) => boolean
  /** Nothing new starts while a restart waits. */
  holding: () => boolean
  quietMs: () => number
}

/** Starts of one step that failed this often in a row go to the human. */
const START_FAILURES = 3
const STOPPED = "The human stopped its agent."

const notFound = (error: unknown) =>
  /not.?found/i.test(`${(error as { _tag?: string })?._tag ?? ""} ${(error as { name?: string })?.name ?? ""} ${error instanceof Error ? error.message : ""}`)

const short = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, chars - 1)}…` : text)

const over = (goal: StoredGoal) => goal.status === "done" || goal.status === "cancelled"

const STEP_TASK: Record<Exclude<StepState, "blocked">, TaskStatusID> = { waiting: "pending", ready: "pending", working: "working", reviewing: "verifying", done: "completed", failed: "blocked", cancelled: "cancelled" }

const goalTask = (goal: StoredGoal): TaskStatusID => {
  if (goal.status === "paused") return goal.limited ? "waiting_human" : "paused"
  return ({ planning: "working", awaiting_approval: "waiting_human", running: "working", done: "completed", cancelled: "cancelled" } as const)[goal.status]
}

export function createGoalRunner(deps: GoalDeps, { tickMs = 30_000, settleMs = 2_000 } = {}) {
  const { ctx, projectID, queue, questions, tasks, names, dispatches, roles, maxAgents, sessionInfo, goals } = deps
  // One run at a time in the process, whichever plugin instance it comes from.
  const serial = globalState(`goal-runs:${projectID}`, () => new Serial(2 * 60_000))
  let counter = 0
  let disposed = false

  const send = (goal: StoredGoal, sessionID: string, text: string, routine = false) => queue.deliver({ id: `goal:${goal.id}:${sessionID}:${Date.now()}:${++counter}`, projectID, sessionID, text, routine })

  /** Null when the session no longer exists, undefined when OpenCode could not be asked. */
  const times = async (sessionID: string) => {
    try {
      return endCut(((await ctx.session.get({ sessionID })) as { time?: SessionTimes }).time ?? {})
    } catch (error) {
      return notFound(error) ? null : undefined
    }
  }

  const factOf = async (sessionID: string, asking: Set<string>): Promise<AgentFact | undefined> => {
    const time = await times(sessionID)
    if (time === undefined) return undefined
    if (time === null) return { state: "gone" }
    const turning = !turnEnded(time)
    // One the board means to continue after an error has not stopped, and is left to it.
    const resuming = !!deps.resuming?.(sessionID)
    const waiting = resuming || queue.willWake(sessionID) || asking.has(sessionID) || (await hasHelp(sessionID, sessionInfo, (id) => queue.willWake(id)))
    if (time.archived && !turning && !waiting) return { state: "gone" }
    if (time.cut && !waiting) return { state: "stopped", idle: time.idle, cut: SERVER_START }
    const quiet = turning && !waiting && Date.now() - (time.updated ?? time.busy!) >= deps.quietMs()
    const stuck = !resuming && (quiet || deps.flagged(sessionID)) ? { stuck: true } : {}
    return turning || waiting ? { state: "working", ...stuck } : { state: "stopped", ...(time.idle ? { idle: time.idle } : {}), ...stuck }
  }

  const used = async (goal: StoredGoal) => {
    const agents = await deps.spend()
    const mine = [...new Set(goal.sessions)].flatMap((id) => (agents[id] ? [agents[id]!] : []))
    return { spent: mine.reduce((sum, totals) => sum + totals.cost, 0), unpriced: mine.some((totals) => totals.unpriced > 0) }
  }

  const gather = async (goal: StoredGoal): Promise<Facts> => {
    // An agent that waits for the human has not stopped. The goal's own questions are not the agent's.
    const asking = new Set((await questions.list()).filter((q) => q.status === "pending" && !goal.asks[q.id]).map((q) => q.sessionID))
    const sessions = [goal.coordinator, ...goal.steps.flatMap((step) => [step.worker, step.reviewer])].filter((id): id is string => !!id)
    const agents = await Promise.all(sessions.map(async (id) => [id, await factOf(id, asking)] as const))
    return {
      now: Date.now(),
      spent: (await used(goal)).spent,
      room: deps.holding() ? 0 : Math.max(0, maxAgents() - (await atWork(deps)).length),
      serial: !(await repoTop(goal.directory).catch(() => undefined)),
      agents: Object.fromEntries(agents.filter((entry): entry is [string, AgentFact] => !!entry[1])),
    }
  }

  const ask = async (goal: StoredGoal, question: string, context: string, options: { label: string; recommended?: boolean }[]) => {
    const sessionID = goal.coordinator ?? ""
    return (await questions.ask({ sessionID, agent: (await names.all())[sessionID] ?? null, branch: null, question, context, options })).id
  }

  /** Marks what an agent is told now. It starts over: an older stop or reminder says nothing about this. */
  const told = (goal: StoredGoal, sessionID: string, nudged = false) => void (goal.agents[sessionID] = { told: Date.now(), ...(nudged ? { nudged } : {}) })

  const stepOf = (goal: StoredGoal, id: string) => {
    const step = goal.steps.find((item) => item.id === id)
    if (!step) throw new Error(`There is no step "${id}".`)
    return step
  }

  const builtin = (name: "worker" | "reviewer") => roles.list().find((role) => role.id === `builtin:${name}`)!
  // A theory is investigated and challenged by the roles of a bug hunt, on the models of the Worker and the Reviewer.
  const workerRole = (step: GoalStep) => (step.theory ? { ...INVESTIGATOR, model: builtin("worker").model } : findRole(roles.list(), step.role))
  const reviewerRole = (step: GoalStep) => (step.theory ? { ...CHALLENGER, model: builtin("reviewer").model } : builtin("reviewer"))

  /**
   * Starts an agent for a step, when there is room: counting, starting, recording and the first prompt are one step for
   * every start of the project (see startsOf).
   */
  const start = (goal: StoredGoal, prepare: () => Promise<Parameters<typeof startWithRole>[1]>, record: (goal: StoredGoal, sessionID: string) => boolean, prompt: (goal: StoredGoal) => string) =>
    startsOf(projectID).run(async () => {
      if (deps.holding() || (await atWork(deps)).length >= maxAgents()) return false
      const { sessionID } = await startWithRole(deps, { ...(await prepare()), goal: goal.id })
      const fresh = await goals.update(goal.id, (g) => {
        // The human may have cancelled or stopped it while the agent was being made.
        if (!record(g, sessionID)) return undefined
        g.sessions.push(sessionID)
        told(g, sessionID)
        return g
      })
      if (!fresh) {
        await ctx.session.remove({ sessionID } as Parameters<typeof ctx.session.remove>[0]).catch(() => undefined)
        return false
      }
      await dispatches.add(sessionID, goal.coordinator ?? "board", await names.all(), { quiet: true })
      send(fresh, sessionID, prompt(fresh))
      return true
    })

  const coordinatorModel = async (goal: StoredGoal) => inheritModel(goal.coordinator ? (await sessionInfo(goal.coordinator))?.model : undefined)

  const startWorker = async (goal: StoredGoal, step: GoalStep) => {
    const role = workerRole(step)
    const repo = await repoTop(goal.directory)
    const mark = goal.marks[step.id]
    const again = step.worker || step.attempts > 0 ? (step.reason ?? "It did not finish.") : undefined
    const change = mark?.conflict ?? mark?.feedback
    // A role that edits works on the step's branch. One that does not reads the goal's branch in a copy nobody keeps.
    let tree: Tree | undefined
    let directory = goal.directory
    return start(
      goal,
      async () => {
        if (repo) {
          tree = role.access === "full" ? await stepWorktree(goal.directory, goal.id, step.id) : await throwaway(goal.directory, `goal-${goal.id}-${step.id}-work`, goal.branch!)
          directory = tree.inside
          // Recorded before the agent starts: a start that fails leaves nothing nobody knows of.
          await goals.update(goal.id, (g) => void ((g.marks[step.id] ??= {}).tree = tree!.directory))
        }
        return { directory, role: goalRole(role, "worker"), model: await coordinatorModel(goal), ...(tree ? { copy: { directory: tree.directory, base: tree.base, ...(tree.branch ? { branch: tree.branch } : {}) } } : {}) }
      },
      (g, sessionID) => {
        const current = stepOf(g, step.id)
        const kept = (g.marks[step.id] ??= {})
        if (over(g) || current.state === "done" || current.state === "cancelled" || current.state === "blocked") return false
        if (current.worker) current.attempts++
        current.worker = sessionID
        current.state = "working"
        current.directory = directory
        if (tree?.branch) current.branch = tree.branch
        else delete current.branch
        delete current.reason
        delete current.result
        delete kept.kept
        delete kept.conflict
        delete kept.feedback
        delete kept.passed
        delete kept.review
        return true
      },
      (g) => workerPrompt(g, stepOf(g, step.id), { commit: !!tree?.branch, ...(again ? { again } : {}), ...(change ? { change } : {}) }),
    )
  }

  const startReviewer = async (goal: StoredGoal, step: GoalStep, facts: Facts) => {
    const repo = await repoTop(goal.directory)
    const branch = repo ? step.branch : undefined
    const range = branch ? { branch, ...(await reviewRange(goal.directory, goal.id, step.id)) } : undefined
    // The reviewer of an earlier round keeps its session, so its copy is made again where it was.
    const makeCopy = async () => {
      if (!repo) return undefined
      const copy = await throwaway(goal.directory, `goal-${goal.id}-${step.id}-review`, branch ?? goal.branch!)
      await goals.update(goal.id, (g) => {
        const mark = (g.marks[step.id] ??= {})
        mark.copy = copy.directory
        delete mark.verdict
      })
      return copy
    }
    const record = (g: StoredGoal, sessionID: string) => {
      const current = stepOf(g, step.id)
      if (over(g) || current.state !== "reviewing") return false
      current.reviewer = sessionID
      delete g.marks[step.id]?.review
      return true
    }
    const before = step.reviewer && facts.agents[step.reviewer] && facts.agents[step.reviewer]!.state !== "gone" ? step.reviewer : undefined
    if (before) {
      await makeCopy()
      const fresh = await goals.update(goal.id, (g) => {
        if (!record(g, before)) return undefined
        told(g, before)
        return g
      })
      if (fresh) send(fresh, before, reviewAgainText(fresh, stepOf(fresh, step.id), range))
      return !!fresh
    }
    return start(
      goal,
      async () => {
        const copy = await makeCopy()
        const directory = copy?.inside ?? step.directory ?? goal.directory
        return { directory, role: goalRole(reviewerRole(step), "reviewer"), model: await coordinatorModel(goal), ...(copy ? { copy: { directory: copy.directory, base: copy.base } } : {}) }
      },
      record,
      (g) => reviewerPrompt(g, stepOf(g, step.id), range),
    )
  }

  /** Carries one action out. False when nothing changed, such as a start there was no room for. */
  const perform = async (id: string, action: Action, facts: Facts): Promise<boolean> => {
    const goal = await goals.get(id)
    switch (action.type) {
      case "askPlan": {
        const question = await ask(goal, `Approve the plan of "${short(goal.title, 40)}"?`, short(`${planSummary(goal)} Approve it, or write what to change.`, 400), [
          { label: "Approve", recommended: true },
          { label: "Cancel the goal" },
        ])
        await goals.update(id, (g) => {
          g.askedPlan = goal.version
          g.asks[question] = { what: "plan", version: goal.version }
        })
        return true
      }
      case "pause": {
        const words = limitQuestion(goal, facts.spent)
        const question = await ask(goal, words.question, words.context, [{ label: `Raise the limit to $${Math.ceil(Math.max(goal.budget! * 2, facts.spent * 1.5))}`, recommended: true }, { label: "Stop the goal" }])
        await goals.update(id, (g) => {
          // Recorded either way, so that a question the goal has overtaken is closed.
          g.asks[question] = { what: "limit" }
          if (over(g) || g.status === "paused") return
          g.resume = g.status
          g.status = "paused"
          g.limited = true
          g.reason = action.reason
        })
        return true
      }
      case "ready":
        await goals.update(id, (g) => void (stepOf(g, action.step).state = "ready"))
        return true
      case "orphan": {
        const fresh = await goals.update(id, (g) => {
          const step = stepOf(g, action.step)
          step.state = "blocked"
          step.reason = action.reason
          if (g.coordinator) told(g, g.coordinator)
          return g
        })
        if (fresh.coordinator) send(fresh, fresh.coordinator, orphanText(fresh, stepOf(fresh, action.step), action.reason))
        return true
      }
      case "startWorker":
        return startWorker(goal, stepOf(goal, action.step))
      case "startReviewer":
        return startReviewer(goal, stepOf(goal, action.step), facts)
      case "sendBack": {
        const step = stepOf(goal, action.step)
        const mark = goal.marks[step.id]!
        const worker = step.worker!
        const fresh = await goals.update(id, (g) => {
          const current = stepOf(g, step.id)
          const kept = g.marks[step.id]!
          current.state = "working"
          delete kept.conflict
          delete kept.feedback
          delete kept.passed
          delete kept.review
          told(g, worker)
          return g
        })
        send(fresh, worker, mark.conflict ? conflictMessage(fresh, step, mark.conflict) : feedbackText(fresh, step, mark.feedback!))
        return true
      }
      case "merge": {
        const step = stepOf(goal, action.step)
        const conflicts = step.branch && (await repoTop(goal.directory)) ? await mergeStep(goal.directory, goal.id, step.id, step.title) : undefined
        await goals.update(id, (g) => {
          const current = stepOf(g, step.id)
          const mark = (g.marks[step.id] ??= {})
          delete mark.passed
          if (current.state !== "working" && current.state !== "reviewing") return
          if (conflicts) {
            mark.conflict = conflictText(g, current, g.branch!, conflicts)
            current.reason = `Does not merge: ${conflicts.join(", ")}`
          } else {
            current.state = "done"
            delete current.reason
          }
        })
        return true
      }
      case "cleanup": {
        const step = stepOf(goal, action.step)
        const mark = goal.marks[step.id]!
        const can = removable(goal, facts, step)
        if (can.copy) await removeThrowaway(goal.directory, mark.copy!)
        let gone = false
        if (can.tree) {
          if (step.branch === stepBranch(goal.id, step.id)) gone = await removeStepWorktree(goal.directory, goal.id, step.id, mark.tree!, { abandoned: goal.status === "cancelled" || step.state === "cancelled" })
          else {
            await removeThrowaway(goal.directory, mark.tree!)
            gone = true
          }
        }
        await goals.update(id, (g) => {
          const kept = g.marks[step.id]!
          if (can.copy) delete kept.copy
          if (!can.tree) return
          if (gone) {
            delete kept.tree
            delete stepOf(g, step.id).directory
          } else kept.kept = true
        })
        return true
      }
      case "nudge": {
        const step = goal.steps.find((item) => item.id === action.step)
        const part: GoalPart = action.to === goal.coordinator ? "coordinator" : step?.worker === action.to ? "worker" : "reviewer"
        const fresh = await goals.update(id, (g) => {
          told(g, action.to, action.counted || !!g.agents[action.to]?.nudged)
          return g
        })
        send(fresh, action.to, nudgeText(fresh, part, step, !action.counted), true)
        return true
      }
      case "fail": {
        const step = stepOf(goal, action.step)
        const agent = action.by === "worker" ? step.worker : step.reviewer
        const last = agent ? await deps.reply(agent).catch(() => undefined) : undefined
        const fresh = await goals.update(id, (g) => {
          const current = stepOf(g, step.id)
          // It may have been handed in this very moment.
          if (current.state !== (action.by === "worker" ? "working" : "reviewing") || g.marks[step.id]?.passed) return undefined
          current.state = "failed"
          current.reason = action.reason
          ;(g.marks[step.id] ??= {}).failed = action.by
          told(g, g.coordinator!)
          return g
        })
        if (fresh) send(fresh, fresh.coordinator!, failedText(fresh, stepOf(fresh, step.id), action.reason, fresh.marks[step.id]?.retries ?? 0, last))
        return !!fresh
      }
      case "ask": {
        await askAbout(id, action.step, action.why, action.reason, action.by)
        return true
      }
      case "stall":
        await goals.update(id, (g) => void (g.reason = action.reason))
        return true
      case "conclude": {
        // The coordinator is planning again, so it is reminded and stalls as for a plan.
        const fresh = await goals.update(id, (g) => {
          if (g.status !== "running" || g.conclusion) return undefined
          g.status = "planning"
          delete g.reason
          if (g.coordinator) told(g, g.coordinator)
          return g
        })
        if (fresh?.coordinator) send(fresh, fresh.coordinator, concludeText(fresh))
        return !!fresh
      }
      case "finish": {
        const fresh = await goals.update(id, (g) => {
          if (g.status !== "running" && g.status !== "paused") return undefined
          // With every step stopped there is nothing to be done with.
          g.status = g.kind !== "bug" && !g.steps.some((step) => step.state === "done") ? "cancelled" : "done"
          delete g.reason
          delete g.resume
          delete g.limited
          return g
        })
        if (!fresh) return false
        const spent = (await used(fresh)).spent
        if (fresh.coordinator && (fresh.budget === undefined || spent < fresh.budget) && (await times(fresh.coordinator))) send(fresh, fresh.coordinator, doneText(fresh), true)
        return true
      }
    }
  }

  /** Puts a decision about a step before the human: in the goal's view and in the inbox. */
  const askAbout = async (id: string, stepID: string, why: "rounds" | "attempts", words: string, by?: "worker" | "reviewer") => {
    const goal = await goals.get(id)
    const step = stepOf(goal, stepID)
    const options =
      why === "rounds"
        ? [{ label: "One more round", recommended: true }, { label: "Accept the work" }, { label: "Stop the step" }]
        : [{ label: "Try once more", recommended: true }, { label: "Accept the work" }, { label: "Stop the step" }]
    const question = await ask(goal, `${short(step.title, 50)}: what now?`, short([step.reason, words].filter(Boolean).join(" "), 600), options)
    await goals.update(id, (g) => {
      g.asks[question] = { what: "step", step: stepID }
      const current = stepOf(g, stepID)
      if (over(g) || current.state === "done" || current.state === "cancelled") return
      current.state = "blocked"
      current.ask = words
      const mark = (g.marks[stepID] ??= {})
      mark.asked = why
      if (by) mark.failed = by
    })
  }

  const carry = async (id: string, action: Action, facts: Facts) => {
    const about = "step" in action ? action.step : undefined
    const to = "to" in action ? action.to : undefined
    const key = `${action.type}:${about ?? to ?? ""}`
    const wanted = (goal: StoredGoal) => next(goal, facts).some((other) => other.type === action.type && ("step" in other ? other.step : undefined) === about && ("to" in other ? other.to : undefined) === to)
    if (!(await goals.claim(id, key, wanted))) return false
    try {
      const did = await perform(id, action, facts)
      await goals.release(id, key)
      return did
    } catch (error) {
      const failures = await goals.failed(id, key)
      const message = error instanceof Error ? error.message : String(error)
      await goals.update(id, (g) => {
        const step = g.steps.find((item) => item.id === about)
        if (step) step.reason = message
        else g.reason = message
      })
      if (failures >= START_FAILURES && about && (action.type === "startWorker" || action.type === "startReviewer")) {
        await askAbout(id, about, "attempts", "No agent could be started. Accept the work as it is, try once more, or stop the step?", action.type === "startReviewer" ? "reviewer" : "worker")
        await goals.release(id, key)
      }
      deps.notify()
      return false
    }
  }

  /** Keeps the roadmap tasks of the goal and its steps as the goal is. */
  const syncTasks = async (goal: StoredGoal) => {
    if (!goal.taskID) return false
    const all = new Map<string, Task>((await tasks.list()).map((task) => [task.id, task]))
    const wanted = [
      { id: goal.taskID, title: goal.title, status: goalTask(goal), parent: "", note: goal.reason ?? "", owner: undefined as string | undefined },
      ...goal.steps.flatMap((step) =>
        step.taskID
          ? [
              {
                id: step.taskID,
                title: step.title,
                status: step.state === "blocked" ? (step.ask ? ("waiting_human" as const) : ("blocked" as const)) : STEP_TASK[step.state],
                parent: goal.taskID!,
                note: step.ask ?? step.reason ?? "",
                // The one at work on it now: a worker that waits for its review is not stuck.
                owner: step.state === "reviewing" ? (step.reviewer ?? step.worker) : step.worker,
              },
            ]
          : [],
      ),
    ]
    let changed = false
    for (const item of wanted) {
      const have = all.get(item.id)
      const title = item.title.charAt(0).toUpperCase() + item.title.slice(1)
      const note = short(item.note.replace(/\s+/g, " ").trim(), 300)
      if (!have || have.status !== item.status || have.title !== title || (have.parent ?? "") !== item.parent || have.note !== note) {
        await tasks.upsert({ id: item.id, title, status: item.status, parent: item.parent, note }, null)
        changed = true
      }
      if (item.owner && have?.sessionID !== item.owner) await tasks.assign(item.id, item.owner)
    }
    return changed
  }

  /** Closes the goal's questions that no longer ask anything. */
  const syncQuestions = async (goal: StoredGoal) => {
    let changed = false
    for (const [id, about] of Object.entries(goal.asks)) {
      const live =
        about.what === "plan"
          ? goal.status === "awaiting_approval" && about.version === goal.version
          : about.what === "limit"
            ? goal.status === "paused" && !!goal.limited
            : goal.steps.some((step) => step.id === about.step && !!step.ask)
      if (live) continue
      await questions.close(id, { status: "dismissed" })
      await questions.markDelivered(id)
      await goals.update(goal.id, (g) => void delete g.asks[id])
      changed = true
    }
    return changed
  }

  const tidy = (goal: StoredGoal) =>
    goal.steps.every((step) => {
      const mark = goal.marks[step.id]
      return !mark?.copy && !(mark?.tree && !mark.kept && (step.state === "done" || goal.status === "cancelled"))
    })

  const advance = async (id: string) => {
    // A question the human has just dealt with elsewhere goes before anything slow starts.
    let changed = await syncQuestions(await goals.get(id))
    for (let pass = 0; pass < 10; pass++) {
      const goal = await goals.get(id)
      const facts = await gather(goal)
      let done = 0
      for (const action of next(goal, facts)) if (await carry(id, action, facts)) done++
      if (!done) break
      changed = true
    }
    let goal = await goals.get(id)
    if (await syncTasks(goal)) changed = true
    if (await syncQuestions(goal)) changed = true
    goal = await goals.get(id)
    if (over(goal) && tidy(goal) && !Object.keys(goal.asks).length) await goals.update(id, (g) => void (g.closed = true))
    if (changed) deps.notify()
  }

  let queued: Promise<void> | undefined
  /** Moves every goal of the project on. Calls made while one waits to start share it. */
  const run = () =>
    (queued ??= serial.run(async () => {
      queued = undefined
      if (disposed) return
      for (const goal of await goals.list()) if (!goal.closed) await advance(goal.id).catch((error) => console.error("the-board: goal", goal.id, error))
    }))
  const poke = () => {
    if (!disposed) void run().catch(() => undefined)
  }

  const settling = new Set<ReturnType<typeof setTimeout>>()
  /** A turn of a session ended. `reason` is why it was interrupted. */
  const stopped = async (stop: Stop, reason?: string) => {
    const member = await goals.memberOf(stop.sessionID)
    if (!member || member.role === "former") return
    if (stop.how === "finished") {
      // A turn that ran to its end after the human stopped the agent: they took it up again, and so does the board.
      if (member.goal.agents[stop.sessionID]?.stop?.how === "interrupted")
        await goals.update(member.goal.id, (g) => {
          delete g.agents[stop.sessionID]?.stop
          const step = g.steps.find((item) => item.id === member.step)
          if (step?.reason === STOPPED) delete step.reason
        })
    } else {
      const how = reason === "user" ? "interrupted" : reason === "shutdown" ? "shutdown" : "failed"
      await goals.update(member.goal.id, (g) => {
        const mark = (g.agents[stop.sessionID] ??= { told: 0 })
        mark.stop = { at: Date.now(), how, ...(stop.detail ? { detail: stop.detail } : {}) }
        const step = g.steps.find((item) => item.id === member.step)
        if (how === "interrupted" && step && (step.state === "working" || step.state === "reviewing")) step.reason = STOPPED
      })
      if (how === "interrupted") deps.notify()
    }
    // A message that is on its way starts the next turn first.
    const timer = setTimeout(() => {
      settling.delete(timer)
      poke()
    }, settleMs)
    timer.unref?.()
    settling.add(timer)
  }

  const timer = setInterval(poke, tickMs)
  timer.unref?.()

  return {
    run,
    poke,
    stopped,
    times,
    used,
    send,
    start,
    told,
    dispose() {
      disposed = true
      clearInterval(timer)
      for (const item of settling) clearTimeout(item)
    },
  }
}

export type GoalRunner = ReturnType<typeof createGoalRunner>
