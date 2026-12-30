import { hashPart } from "./sync-server.js"
import type { TaskStore } from "./tasks.js"
import { ownerOf, type PluginContext, type Services } from "./tools/context.js"
import { activeTask, readingOf, usageStore, type Spend } from "./usage.js"

type Session = Parameters<typeof readingOf>[0] & { projectID?: string; time?: { created?: number } }

/** Counts what this project's sessions use, from the totals OpenCode keeps for each session. */
export function trackUsage(input: {
  ctx: PluginContext
  projectID: string
  tasks: TaskStore
  /** The sessions that have an agent name. */
  named: () => Promise<string[]>
  sessionInfo: Services["sessionInfo"]
}) {
  const { ctx, projectID, tasks, sessionInfo } = input
  const shared = usageStore(ctx.storage, projectID)
  const store = shared.store.use(ctx.storage)

  const count = (sessionID: string, live: boolean) =>
    store.update(sessionID, async () => {
      const session = (await ctx.session.get({ sessionID }).catch(() => undefined)) as Session | undefined
      if (!session || session.projectID !== projectID) return undefined
      const root = (await ownerOf(sessionInfo, sessionID)).sessionID
      return { root, created: session.time?.created ?? 0, reading: readingOf(session), task: live ? activeTask(await tasks.list(), root) : null }
    })

  const stopped = new AbortController()
  void (async () => {
    try {
      for await (const event of ctx.event.subscribe({ types: ["session.usage.updated"], signal: stopped.signal })) {
        const sessionID = (event as { data?: { sessionID?: string } }).data?.sessionID
        if (sessionID) void count(sessionID, true).catch(() => undefined)
      }
    } catch {}
  })()

  // Once per start: what agents used while nothing was listening. When it was used is not known, so no task gets it.
  if (!shared.caughtUp) {
    shared.caughtUp = true
    void (async () => {
      for (const id of new Set([...(await input.named()), ...(await store.sessions())])) await count(id, false)
    })().catch(() => undefined)
  }

  return {
    /** The report, left out when the caller already holds this very one. */
    async answer(have: string | undefined): Promise<{ hash: string; data?: Spend }> {
      const data = await store.report(await tasks.list())
      const hash = hashPart(data)
      return hash === have ? { hash } : { hash, data }
    },
    stop() {
      stopped.abort()
      void store.flush().catch(() => undefined)
    },
  }
}
