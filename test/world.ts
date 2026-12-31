// The real setup against a stand-in for OpenCode (see plugin.test.ts) and a stand-in git host on this machine.
import { cpSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { accountStoreSingleton } from "../src/forge/accounts.ts"
import plugin from "../src/index.ts"
import { commit, git, repository } from "./repository.ts"
import { standIn } from "./stand-in.ts"

export const sleep = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms))

const disposals: (() => unknown)[] = []
const servers: { stop(force?: boolean): void }[] = []
/**
 * For `afterAll` in every file that makes a world: a hook set here would only run for the first file that loads this one, and the
 * boards of the others would go on working through all later tests.
 */
export async function closeWorlds() {
  for (const dispose of disposals.splice(0)) await dispose()
  for (const server of servers.splice(0)) server.stop(true)
}

let worlds = 0
/** Made once and copied for each world, which takes fewer git processes. */
let first: string | undefined
const copied = () => {
  const directory = join(mkdtempSync(join(tmpdir(), "board-repo-")), "app")
  cpSync((first ??= repository()), directory, { recursive: true })
  return directory
}

export async function world(options: object = {}) {
  const projectID = `issues-${++worlds}-${Date.now()}`
  const forge = standIn()
  /** Every request the host got. */
  const requests: string[] = []
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => (requests.push(request.url), forge.fetch(request)) })
  servers.push(server)
  const name = `127.0.0.1:${server.port}`
  accountStoreSingleton().add({ kind: "gitea", host: name, login: "bot", token: "t", http: true })
  const root = copied()
  git(root, "remote", "add", "origin", `http://${name}/me/app.git`)
  forge.branches.set("main", git(root, "rev-parse", "HEAD"))

  const data = new Map<string, string>()
  const storage = {
    get: async (key: string) => (data.has(key) ? JSON.parse(data.get(key)!) : undefined),
    set: async (key: string, value: unknown) => void data.set(key, JSON.stringify(value)),
  }
  const sessions = new Map<string, any>()
  const prompts: { sessionID: string; text: string; quiet?: boolean }[] = []
  /** By session, what OpenCode has recorded as its context. */
  const recorded = new Map<string, any[]>()
  const record = (sessionID: string, message: object) => void recorded.set(sessionID, [...(recorded.get(sessionID) ?? []), message])
  const listeners: { types: string[]; push: (event: unknown) => void }[] = []
  let ids = 0
  const interrupted: string[] = []
  const session = (title: string, directory = root) => {
    const id = `${projectID}-${title}`
    sessions.set(id, { id, projectID, location: { directory }, model: { id: "claude-x", providerID: "anthropic" }, time: { created: 1, updated: Date.now() } })
    return id
  }
  const tools = new Map<string, any>()
  let handlers: Record<string, (input: unknown, context: unknown) => Promise<any>> = {}
  const nothing = async () => ({ dispose: async () => {} })
  const hooks = new Map<string, ((event: any) => unknown)[]>()
  const hook = async (name: string, callback: (event: any) => unknown) => (hooks.set(name, [...(hooks.get(name) ?? []), callback]), nothing())
  const ctx = {
    location: { directory: root, project: { id: projectID, canonical: root } },
    options: { web: false, nix: false, logDir: mkdtempSync(join(tmpdir(), "board-issue-log-")), batchMs: 20, ...options },
    storage,
    rpc: { register: async (_: unknown, given: typeof handlers) => ((handlers = given), { events: { emit: async () => {} }, dispose: async () => {} }) },
    event: {
      subscribe: ({ types, signal }: { types: string[]; signal: AbortSignal }) => {
        const queue: unknown[] = []
        let wake = () => {}
        listeners.push({ types, push: (event) => (queue.push(event), wake()) })
        signal.addEventListener("abort", () => wake(), { once: true })
        return (async function* () {
          while (!signal.aborted) {
            if (queue.length) yield queue.shift()
            else await new Promise<void>((resolve) => (wake = resolve))
          }
        })()
      },
    },
    tool: { hook, transform: async (transform: (editor: any) => void) => transform({ add: (tool: any) => tools.set(tool.name, tool) }) },
    shell: { hook: nothing },
    session: {
      hook,
      get: async ({ sessionID }: { sessionID: string }) => {
        const found = sessions.get(sessionID)
        if (!found) throw Object.assign(new Error("Session not found"), { _tag: "SessionNotFoundError" })
        return structuredClone(found)
      },
      list: async () => ({ data: [...sessions.values()] }),
      create: async (input: { location: { directory: string }; permissions?: unknown }) => {
        const found = sessions.get(session(`new${++ids}`, input.location.directory))
        if (input.permissions) found.permissions = input.permissions
        return structuredClone(found)
      },
      remove: async () => {},
      update: async ({ sessionID, archived }: { sessionID: string; archived?: boolean }) => {
        // `keeps`: an OpenCode that ignores the request.
        if (archived && !sessions.get(sessionID).keeps) sessions.get(sessionID).time.archived = Date.now()
      },
      prompt: async ({ sessionID, text }: { sessionID: string; text: string }) => void (prompts.push({ sessionID, text }), record(sessionID, { type: "user", text })),
      // `quiet`: it was to start no turn.
      synthetic: async ({ sessionID, text, resume }: { sessionID: string; text: string; resume?: boolean }) => void (prompts.push({ sessionID, text, ...(resume === false ? { quiet: true } : {}) }), record(sessionID, { type: "synthetic", text })),
      context: async ({ sessionID }: { sessionID: string }) => structuredClone(recorded.get(sessionID) ?? []),
      generate: async () => ({ text: "" }),
      interrupt: async ({ sessionID }: { sessionID: string }) => void interrupted.push(sessionID),
      wait: async () => {},
    },
  }
  let dispose = (await plugin.setup(ctx as never)) as () => unknown
  disposals.push(() => dispose())
  /** As if OpenCode had stopped and started again: the same storage, sessions and host. */
  const restart = async (between: () => unknown = () => {}) => {
    await dispose()
    listeners.length = 0
    await between()
    dispose = (await plugin.setup(ctx as never)) as () => unknown
  }

  const rpc = (method: string, input: unknown = {}) =>
    handlers[method]!(input, {
      error: (_: string, message: string) => {
        throw new Error(message)
      },
    })
  const call = async (tool: string, sessionID: string, input: unknown = {}) => (await tools.get(tool).execute(input, { sessionID })).content as string
  const told = async (sessionID: string, part: string) => {
    for (let i = 0; i < 100; i++) {
      const found = prompts.find((item) => item.sessionID === sessionID && item.text.includes(part))
      if (found) return found.text
      await sleep(20)
    }
    throw new Error(`Nothing with "${part}" reached ${sessionID}`)
  }
  const emit = (type: string, sessionID: string) => {
    sessions.get(sessionID).time.idle = Date.now()
    for (const listener of listeners) if (listener.types.includes(type)) listener.push({ id: `${projectID}-evt-${++ids}`, type, data: { sessionID } })
  }
  /** What a session has cost by now, as OpenCode tells it. */
  const used = (sessionID: string, cost: number) => {
    sessions.get(sessionID).cost = cost
    for (const listener of listeners) if (listener.types.includes("session.usage.updated")) listener.push({ id: `${projectID}-evt-${++ids}`, type: "session.usage.updated", data: { sessionID } })
  }
  const announce = (type: string, data: object) => {
    for (const listener of listeners) if (listener.types.includes(type)) listener.push({ id: `${projectID}-evt-${++ids}`, type, data })
  }
  /** What something else than the board puts into a session. A compaction takes it from the context; a restart, the event. */
  const inject = async (sessionID: string, message: { type: string; text?: string; metadata?: object }, { kept = true, announced = true } = {}) => {
    const { type, text, metadata } = message
    if (kept) record(sessionID, message)
    if (announced) announce("session.inbox.enqueued", { sessionID, inboxID: `inbox${++ids}`, item: { type, payload: { text, metadata } } })
    await sleep(30)
  }
  const task = async (id: string) => ((await storage.get(`tasks/${projectID}`)) as any[]).find((item) => item.id === id)

  /** A pull request with a commit of its own, which the stand-in serves as its head. */
  const request = (number: number, more: { author?: string; created?: string; from?: string; also?: string } = {}) => {
    git(root, "checkout", "-q", "-b", `topic-${number}`)
    if (more.also) commit(root, more.also)
    const sha = commit(root, `file${number}.ts`, "one\ntwo\nthree")
    const patch = git(root, "diff", "HEAD~1")
    git(root, "checkout", "-q", "-")
    forge.pull(number, `Change ${number}`, { head: sha, branch: `topic-${number}`, patch: `${patch}\n`, ...more })
    return sha
  }
  /** A further commit on the branch of a pull request, as a push. */
  const push = (number: number, content = "four") => {
    git(root, "checkout", "-q", `topic-${number}`)
    const sha = commit(root, `file${number}.ts`, content)
    git(root, "checkout", "-q", "-")
    forge.pulls.find((item) => item.number === number)!.head.sha = sha
    return sha
  }

  return { tool: (name: string) => tools.get(name), hooks, announce, inject, requests, used, interrupted, restart, forge, root, session, rpc, call, told, emit, task, request, push, prompts, storage, projectID, sessions, url: (path: string) => `http://${name}/me/app/${path}` }
}
