import type { NewItem } from "./activity.js"
import { RULE } from "./agents.js"
import { starting } from "./rule-engine.js"
import type { RuleStore } from "./rule-store.js"
import { promptFor } from "./rules.js"
import { atWork, startsOf, startWithRole } from "./tools/agents.js"
import type { Services } from "./tools/context.js"

export type StarterDeps = {
  store: RuleStore
  /** The project's main folder. */
  directory: string
  /** Whether a restart waits: nothing new starts then. */
  holding: () => boolean
  /** The activity feed. */
  record: (item: NewItem) => unknown
  now?: () => number
}

type Starting = Pick<Services, "ctx" | "projectID" | "names" | "agentRoles" | "roles" | "dispatches" | "queue" | "sessionInfo" | "maxAgents">

/** Starts the agent of a waiting run, taking its turn with every other start of the project (see startsOf). */
export function ruleStarter(services: Starting, { store, directory, holding, record, now = Date.now }: StarterDeps) {
  const { projectID, names, roles, dispatches, queue, maxAgents } = services
  return (ruleID: string, runID: string) =>
    startsOf(projectID).run(async () => {
      if (holding() || (await atWork(services)).length >= maxAgents()) return "full" as const
      starting().add(runID)
      try {
        const claimed = await store.claim(ruleID, runID, now())
        if (!claimed) return
        const { rule, run } = claimed
        try {
          const role = roles.list().find((item) => item.id === rule.role && !item.hidden)
          if (!role) throw new Error("The rule's role is deleted or hidden.")
          const { sessionID, name } = await startWithRole(services, { directory, role })
          await dispatches.add(sessionID, `${RULE}${rule.name}`, await names.all(), { quiet: true })
          queue.deliver({ id: `rule:${projectID}:${run.id}`, projectID, sessionID, text: promptFor(rule, run) })
          await store.settle(ruleID, runID, { status: "started", sessionID, agent: name })
          await record({ at: now(), agent: name, kind: "agent", text: `Started by the rule "${rule.name}": ${run.text}`, session: sessionID })
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          await store.settle(ruleID, runID, { status: "failed", reason })
          await record({ at: now(), agent: null, kind: "agent", text: `The rule "${rule.name}" could not start an agent: ${reason}`.slice(0, 200), tone: "danger" })
        }
      } finally {
        starting().delete(runID)
      }
    })
}
