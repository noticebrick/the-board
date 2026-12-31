import { activity, type SessionTimes } from "./agents.js"
import type { RuleSource } from "./forge/events.js"
import type { RuleEngine } from "./rule-engine.js"
import type { Entry } from "./rule-store.js"
import { nextSlot, startsToday, type RuleInput, type Run } from "./rules.js"
import type { Role } from "./roles.js"

export type RuleHandlerDeps = {
  /** Asked for: the engine is set up after the RPC is registered. */
  engine: () => RuleEngine
  source: () => Promise<RuleSource>
  folder: string
  roles: () => Role[]
  session: (sessionID: string) => Promise<{ time?: SessionTimes } | undefined>
  willWake: (sessionID: string) => boolean
  asking: (sessionID: string) => Promise<boolean>
  reply: (sessionID: string) => Promise<string | undefined>
}

const MAX_RESULT = 400

export function ruleHandlers(deps: RuleHandlerDeps) {
  /** What became of a started run's agent. */
  const outcome = async (sessionID: string) => {
    const session = await deps.session(sessionID)
    if (!session) return { state: "gone" as const }
    if (await deps.asking(sessionID)) return { state: "asking" as const }
    if (activity(session.time, Date.now()).busy || deps.willWake(sessionID)) return { state: "working" as const }
    const said = (await deps.reply(sessionID).catch(() => undefined))?.replace(/\s+/g, " ").trim()
    return { state: "done" as const, ...(said ? { result: said.length > MAX_RESULT ? `${said.slice(0, MAX_RESULT)}…` : said } : {}) }
  }

  const shown = async (run: Run) => ({
    id: run.id,
    at: run.startedAt ?? run.at,
    status: run.status,
    text: run.text,
    ...(run.url ? { url: run.url } : {}),
    ...(run.reason ? { reason: run.reason } : {}),
    ...(run.agent ? { agent: run.agent } : {}),
    ...(run.sessionID ? { sessionID: run.sessionID, ...(await outcome(run.sessionID)) } : {}),
  })

  const view = async ({ rule, state }: Entry, roles: Role[]) => {
    const now = Date.now()
    const { since, ...fields } = rule
    const last = state.runs.toSorted((a, b) => (a.startedAt ?? a.at) - (b.startedAt ?? b.at)).at(-1)
    const next = rule.enabled ? nextSlot(rule.trigger, since, now) : undefined
    return {
      ...fields,
      // What someone asks for takes the role of its action.
      roleName: rule.trigger.type === "asked" || rule.audit ? "" : (roles.find((role) => role.id === rule.role && !role.hidden)?.name ?? "Missing role"),
      ...(next === undefined ? {} : { next }),
      waiting: state.runs.filter((run) => run.status === "waiting").length,
      spent: startsToday(state.starts, now) >= rule.perDay,
      ...(rule.enabled && state.problem ? { problem: state.problem } : {}),
      ...(state.passed ? { passed: state.passed } : {}),
      ...(last ? { last: await shown(last) } : {}),
    }
  }

  return {
    rules: async () => {
      const entries = await deps.engine().list()
      const roles = deps.roles()
      const repository = await deps.source().then(
        (source) => source.name,
        () => undefined,
      )
      return { rules: await Promise.all(entries.map((entry) => view(entry, roles))), folder: deps.folder, ...(repository ? { repository } : {}) }
    },
    saveRule: async (input: unknown) => {
      const rule = input as RuleInput
      if (rule.trigger?.type !== "asked" && !rule.audit && !deps.roles().some((role) => role.id === rule.role && !role.hidden)) throw new Error("Pick a role.")
      return { id: await deps.engine().save(rule) }
    },
    setRule: async (input: unknown) => {
      const { id, enabled } = input as { id: string; enabled: boolean }
      await deps.engine().setEnabled(id, enabled)
      return {}
    },
    removeRule: async (input: unknown) => {
      await deps.engine().remove((input as { id: string }).id)
      return {}
    },
    runRule: async (input: unknown) => {
      const { id, run } = input as { id: string; run?: string }
      const { status, agent, reason } = await deps.engine().run(id, run)
      return { status, ...(agent ? { agent } : {}), ...(reason ? { reason } : {}) }
    },
  }
}
