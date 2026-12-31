import { Later, type StartRequest } from "./actions.js"
import type { NewItem } from "./activity.js"
import { RULE } from "./agents.js"
import { starting } from "./rule-engine.js"
import type { RuleStore } from "./rule-store.js"
import { promptFor, type Rule, type Run } from "./rules.js"
import { atWork, launch, startsOf } from "./tools/agents.js"
import type { Services } from "./tools/context.js"

export type StarterDeps = {
  store: RuleStore
  /** The project's main folder. */
  directory: string
  /** Whether a restart waits: nothing new starts then. */
  holding: () => boolean
  /** The activity feed. */
  record: (item: NewItem) => unknown
  /** What someone asked for starts as the board's actions do, on its issue or pull request. */
  act: (request: StartRequest) => Promise<{ sessionID: string; agent: string }>
  now?: () => number
}

type Starting = Pick<Services, "ctx" | "projectID" | "names" | "agentRoles" | "roles" | "dispatches" | "queue" | "sessionInfo" | "maxAgents">
type Started = { sessionID: string; agent: string }

/** Starts the agent of a waiting run, taking its turn with every other start of the project (see startsOf). */
export function ruleStarter(services: Starting, { store, directory, holding, record, act, now = Date.now }: StarterDeps) {
  const { projectID, roles, queue, maxAgents } = services

  const withRole = async (rule: Rule, run: Run): Promise<Started> => {
    const role = roles.list().find((item) => item.id === rule.role && !item.hidden)
    if (!role) throw new Error("The rule's role is deleted or hidden.")
    const { sessionID, name } = await launch(services, { directory, role, by: `${RULE}${rule.name}` })
    queue.deliver({ id: `rule:${projectID}:${run.id}`, projectID, sessionID, text: promptFor(rule, run) })
    await record({ at: now(), agent: name, kind: "agent", text: `Started by the rule "${rule.name}": ${run.text}`, session: sessionID })
    return { sessionID, agent: name }
  }

  const asked = async (rule: Rule, run: Run): Promise<Started> => {
    if (rule.trigger.type !== "asked") throw new Error("The rule no longer starts on what someone asks.")
    const { kind, asker, words, head, updated } = run.ask!
    // A run a person tries again takes it as it is now.
    const pinned = run.manual ? {} : { ...(head ? { head } : {}), ...(updated === undefined ? {} : { updated }) }
    return act({ kind, number: run.number!, by: rule.name, asker, post: rule.trigger.post, ...(words ? { instruction: words } : {}), ...pinned })
  }

  const audit = (rule: Rule) => act({ kind: "audit", by: rule.name, ...(rule.task ? { instruction: rule.task } : {}), ...(rule.budget === undefined ? {} : { budget: rule.budget }) })

  const carry = async (ruleID: string, runID: string, begin: (rule: Rule, run: Run) => Promise<Started>) => {
    if (holding() || (await atWork(services)).length >= maxAgents()) return "full" as const
    starting().add(runID)
    try {
      const claimed = await store.claim(ruleID, runID, now())
      if (!claimed) return
      const { rule, run } = claimed
      try {
        const { sessionID, agent } = await begin(rule, run)
        await store.settle(ruleID, runID, { status: "started", sessionID, agent })
      } catch (error) {
        if (error instanceof Later) {
          await store.settle(ruleID, runID, { status: "waiting" })
          return error.full ? ("full" as const) : undefined
        }
        const reason = error instanceof Error ? error.message : String(error)
        await store.settle(ruleID, runID, { status: "failed", reason })
        await record({ at: now(), agent: null, kind: "agent", text: `The rule "${rule.name}" could not start an agent: ${reason}`.slice(0, 200), tone: "danger" })
      }
    } finally {
      starting().delete(runID)
    }
  }

  return async (ruleID: string, runID: string) => {
    const { rule, state } = await store.get(ruleID)
    // An action takes its own turn among the starts.
    if (state.runs.find((run) => run.id === runID)?.ask) return carry(ruleID, runID, asked)
    if (rule.audit) return carry(ruleID, runID, audit)
    return startsOf(projectID).run(() => carry(ruleID, runID, withRole))
  }
}
