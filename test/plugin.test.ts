import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DispatchStore } from "../src/dispatches.ts"
import plugin from "../src/index.ts"
import { NameStore } from "../src/names.ts"

// The real setup against a stand-in for OpenCode that keeps what matters of it: storage returns copies, a plugin instance
// belongs to one folder and hears only the events of sessions there, a refused tool call gets no execute.after, and the
// tool registry replays its transforms.

const logDir = mkdtempSync(join(tmpdir(), "board-plugin-"))
const sleep = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms))
const until = async (ready: () => boolean, ms = 5_000) => {
  for (const start = Date.now(); !ready() && Date.now() - start < ms; ) await sleep(20)
}

type Session = {
  id: string
  projectID: string
  parentID?: string
  title?: string
  location: { directory: string }
  time: { created: number; updated: number; busy?: number; idle?: number; archived?: number }
}

const notFound = (sessionID: string) => Object.assign(new Error(`Session not found: ${sessionID}`), { _tag: "SessionNotFoundError" })

const disposals: (() => unknown)[] = []
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose()
})

let worlds = 0

function world() {
  const projectID = `proj-${++worlds}-${Date.now()}`
  const root = mkdtempSync(join(tmpdir(), "board-root-"))
  const data = new Map<string, string>()
  const storage = {
    get: async (key: string) => (data.has(key) ? JSON.parse(data.get(key)!) : undefined),
    set: async (key: string, value: unknown) => void data.set(key, JSON.stringify(value)),
  }
  const sessions = new Map<string, Session>()
  const prompts: { sessionID: string; text: string }[] = []
  const generated: string[] = []
  const projects = new Map<string, string>()
  const listeners: { directory: string; types: string[]; push: (event: unknown) => void }[] = []
  let count = 0

  /** A session whose turn is running, or has ended with `ended`. */
  const session = (name: string, extra: Partial<Session> & { ended?: boolean; directory?: string } = {}) => {
    const { ended, directory, time, ...rest } = extra
    const id = `${projectID}-${name}`
    sessions.set(id, { id, projectID, location: { directory: directory ?? root }, time: { created: 1, updated: Date.now(), busy: 1000, ...(ended ? { idle: 2000 } : {}), ...time }, ...rest })
    return id
  }

  const emit = (type: string, data: Record<string, unknown>) => {
    const event = { id: `${projectID}-evt-${++count}`, type, data }
    const directory = sessions.get(data.sessionID as string)?.location.directory
    for (const listener of listeners) if (listener.types.includes(type) && (!directory || listener.directory === directory)) listener.push(event)
  }

  async function boot(directory = root) {
    const hooks = new Map<string, ((event: any) => unknown)[]>()
    const hook = async (name: string, callback: (event: any) => unknown) => {
      hooks.set(name, [...(hooks.get(name) ?? []), callback])
      return { dispose: async () => {} }
    }
    const tools = new Map<string, any>()
    const transforms: ((editor: any) => void)[] = []
    const replay = () => {
      tools.clear()
      for (const transform of transforms) transform({ add: (tool: any) => tools.set(tool.name, tool) })
    }
    let handlers: Record<string, (input: unknown, context: unknown) => Promise<any>> = {}
    const ctx = {
      location: { directory, project: { id: projectID, canonical: root } },
      options: { web: false, nix: false, logDir, batchMs: 20 },
      storage,
      rpc: {
        register: async (_: unknown, given: typeof handlers) => {
          handlers = given
          return { events: { emit: async () => {} }, dispose: async () => {} }
        },
      },
      event: {
        subscribe: ({ types, signal }: { types: string[]; signal: AbortSignal }) => {
          const queue: unknown[] = []
          let wake = () => {}
          listeners.push({ directory, types, push: (event) => (queue.push(event), wake()) })
          signal.addEventListener("abort", () => wake(), { once: true })
          return (async function* () {
            while (!signal.aborted) {
              if (queue.length) yield queue.shift()
              else await new Promise<void>((resolve) => (wake = resolve))
            }
          })()
        },
      },
      tool: {
        hook,
        transform: async (transform: (editor: any) => void) => {
          transforms.push(transform)
          replay()
        },
      },
      shell: { hook: (name: string, callback: (event: any) => unknown) => hook(`shell.${name}`, callback) },
      session: {
        hook: (name: string, callback: (event: any) => unknown) => hook(`session.${name}`, callback),
        get: async ({ sessionID }: { sessionID: string }) => {
          const found = sessions.get(sessionID)
          if (!found) throw notFound(sessionID)
          return structuredClone(found)
        },
        list: async () => ({ data: [...sessions.values()] }),
        create: async ({ location }: { location: { directory: string } }) => {
          const id = session(`new${++count}`, { directory: location.directory, projectID: projects.get(location.directory) ?? projectID, time: { created: 1, updated: 1, busy: undefined } })
          return structuredClone(sessions.get(id)!)
        },
        remove: async ({ sessionID }: { sessionID: string }) => void sessions.delete(sessionID),
        update: async ({ sessionID, title }: { sessionID: string; title: string }) => {
          const found = sessions.get(sessionID)
          if (found) found.title = title
        },
        prompt: async ({ sessionID, text }: { sessionID: string; text: string }) => {
          if (!sessions.has(sessionID)) throw notFound(sessionID)
          prompts.push({ sessionID, text })
        },
        context: async () => [],
        generate: async ({ prompt }: { prompt: string }) => {
          generated.push(prompt)
          return { text: `reply ${generated.length}` }
        },
        interrupt: async () => {},
        wait: async () => {},
      },
    }
    const cleanup = (await plugin.setup(ctx as never)) as () => void
    disposals.push(cleanup)
    return {
      tools,
      replay,
      rpc: (name: string, input: unknown = {}) =>
        handlers[name]!(input, {
          error: (_: string, message: string) => {
            throw new Error(message)
          },
        }),
      call: async (tool: string, sessionID: string, input: unknown) => (await tools.get(tool).execute(input, { sessionID })).content as string,
      /** As OpenCode runs a call: the hooks in order, and a refused call ends there. */
      before: async (id: string, sessionID: string, tool: string, input: unknown) => {
        for (const callback of hooks.get("execute.before") ?? []) await callback({ id, sessionID, tool, input })
      },
      after: async (id: string, sessionID: string) => {
        for (const callback of hooks.get("execute.after") ?? []) await callback({ id, sessionID })
      },
      /** A session's first model request, which is when the board learns about a subagent. */
      request: async (sessionID: string) => {
        for (const callback of hooks.get("session.context") ?? []) await callback({ sessionID, system: [] })
        await sleep(50)
      },
    }
  }

  const to = (sessionID: string) => prompts.filter((p) => p.sessionID === sessionID).map((p) => p.text)
  return { projectID, root, storage, sessions, session, projects, prompts, generated, emit, boot, to }
}

describe("a side question", () => {
  test("carries what was said before it, the agent's last reply included", async () => {
    const w = world()
    const alma = w.session("alma")
    const board = await w.boot()
    await board.call("board_ask", alma, { question: "Which one?", context: "", options: [{ label: "A", recommended: true }] })
    const [question] = (await board.rpc("list")).questions
    await board.rpc("btw", { id: question.id, text: "first side question" })
    await board.rpc("btw", { id: question.id, text: "second side question" })
    expect(w.generated[1]).toContain("Human: first side question\nYou: reply 1\n")
    expect(w.generated[1]).not.toContain("Human: second side question")
  })
})

// The report waits 2 s after the stop.
const SETTLED = 2_500

describe("the report of a started agent", () => {
  const started = async () => {
    const w = world()
    const boss = w.session("boss")
    const board = await w.boot()
    await board.call("agent_dispatch", boss, { task: "Do the thing" })
    const kid = [...w.sessions.keys()].find((id) => id !== boss)!
    w.sessions.get(kid)!.time = { created: 1, updated: Date.now(), busy: 1000, idle: 2000 }
    const reports = () => w.to(boss).filter((text) => /^# \w+ (Stopped|Failed|Was)/.test(text))
    return { w, board, boss, kid, reports }
  }

  test("arrives once when it stops, also with the worktree of the project open", async () => {
    const { w, kid, reports } = await started()
    await w.boot(mkdtempSync(join(tmpdir(), "board-worktree-")))
    w.emit("session.execution.succeeded", { sessionID: kid })
    await sleep(SETTLED)
    expect(reports()).toHaveLength(1)
  }, 10_000)

  test("waits while a subagent of it is still at work", async () => {
    const { w, board, kid, reports } = await started()
    const sub = w.session("sub", { parentID: kid, title: "Read the docs" })
    await board.request(sub)
    w.emit("session.execution.succeeded", { sessionID: kid })
    await sleep(SETTLED)
    expect(reports()).toEqual([])
    // Its notice wakes the agent, which then stops for good.
    w.sessions.get(sub)!.time.idle = 2000
    w.emit("session.execution.succeeded", { sessionID: kid })
    await sleep(SETTLED)
    expect(reports()).toHaveLength(1)
  }, 15_000)

  test("waits while an agent it started is still at work", async () => {
    const { w, board, kid, reports } = await started()
    await board.call("agent_dispatch", kid, { task: "Do a part of it" })
    const grandchild = [...w.sessions.keys()].at(-1)!
    w.sessions.get(grandchild)!.time = { created: 1, updated: Date.now(), busy: Date.now() }
    w.emit("session.execution.succeeded", { sessionID: kid })
    await sleep(SETTLED)
    expect(reports()).toEqual([])
    w.sessions.get(grandchild)!.time.idle = Date.now()
    w.emit("session.execution.succeeded", { sessionID: kid })
    await sleep(SETTLED)
    expect(reports()).toHaveLength(1)
  }, 15_000)

  test("says so when its session was deleted before it finished", async () => {
    const { w, boss, kid } = await started()
    // OpenCode interrupts a session, then deletes it.
    w.emit("session.execution.interrupted", { sessionID: kid, reason: "user" })
    w.sessions.delete(kid)
    await sleep(SETTLED)
    expect(w.to(boss).join("\n")).toContain("Was Deleted")
  }, 10_000)
})

describe("agent_dispatch", () => {
  test("keeps its limit when OpenCode builds the tool list again", async () => {
    const w = world()
    const boss = w.session("boss")
    const board = await w.boot()
    for (let i = 0; i < 3; i++) await board.call("agent_dispatch", boss, { task: "Do the thing" })
    // Delivered, and in the stand-in no turn follows: nothing is at work, so only the ten-minute limit holds.
    await until(() => w.prompts.length === 3)
    await sleep(50)
    board.replay()
    await expect(board.call("agent_dispatch", boss, { task: "One more" })).rejects.toThrow("several agents already")
  })

  test("starts the new agent in the caller's own folder unless told otherwise", async () => {
    const w = world()
    const tree = mkdtempSync(join(tmpdir(), "board-worktree-"))
    const boss = w.session("boss", { directory: tree })
    const board = await w.boot()
    expect(await board.call("agent_dispatch", boss, { task: "Do the thing" })).toContain(` in ${tree}.`)
  })

  test("refuses a folder that is not there", async () => {
    const w = world()
    const boss = w.session("boss")
    const board = await w.boot()
    await expect(board.call("agent_dispatch", boss, { task: "Do the thing", directory: join(w.root, "nowhere") })).rejects.toThrow("no folder")
    expect(w.sessions.size).toBe(1)
  })

  test("refuses a folder of another project, whose stop it would never hear of", async () => {
    const w = world()
    const boss = w.session("boss")
    const board = await w.boot()
    const elsewhere = mkdtempSync(join(tmpdir(), "board-other-"))
    w.projects.set(elsewhere, "another")
    await expect(board.call("agent_dispatch", boss, { task: "Do the thing", directory: elsewhere })).rejects.toThrow("another project")
    await expect(board.rpc("startAgent", { task: "Do the thing", directory: elsewhere })).rejects.toThrow("another project")
    expect(w.sessions.size).toBe(1)
  })
})

describe("how many started agents are at work", () => {
  /** Puts a session's agent on the board as one that `by` started, the way the goal engine does: without reports. */
  const quietly = async (w: ReturnType<typeof world>, board: Awaited<ReturnType<ReturnType<typeof world>["boot"]>>, child: string, by: string) => {
    await board.request(child)
    await board.request(by)
    const names = await new NameStore(w.storage, `names/${w.projectID}`).all()
    await new DispatchStore(w.storage, `dispatches/${w.projectID}`).add(child, by, names, { quiet: true })
  }

  test("is limited, also for starts made at the same moment", async () => {
    const w = world()
    const boss = w.session("boss")
    const board = await w.boot()
    const starts = await Promise.allSettled([1, 2, 3, 4, 5].map(() => board.call("agent_dispatch", boss, { task: "Do the thing" })))
    expect(starts.filter((s) => s.status === "fulfilled")).toHaveLength(3)
    expect(String((starts[4] as PromiseRejectedResult).reason)).toContain("the human allows 3 at once")
    expect(w.sessions.size).toBe(4)
  })

  test("counts a quiet start, and one that only its subagent works for", async () => {
    const w = world()
    const boss = w.session("boss")
    const board = await w.boot()
    const busy = w.session("busy", { time: { created: 1, updated: Date.now(), busy: Date.now() } })
    const helped = w.session("helped", { ended: true })
    const sub = w.session("sub", { parentID: helped, title: "Read", time: { created: 1, updated: Date.now(), busy: Date.now() } })
    for (const child of [busy, helped]) await quietly(w, board, child, boss)
    await board.request(sub)
    await board.call("agent_dispatch", boss, { task: "Do the thing" })
    await expect(board.call("agent_dispatch", boss, { task: "Do the thing" })).rejects.toThrow("3 started agents are at work")
  })

  test("a quiet start shows who started it and sends it no report", async () => {
    const w = world()
    const boss = w.session("boss")
    const board = await w.boot()
    const kid = w.session("kid", { ended: true })
    await quietly(w, board, kid, boss)
    w.emit("session.execution.succeeded", { sessionID: kid })
    await sleep(SETTLED)
    expect(w.to(boss)).toEqual([])
    const [bossName, kidName] = [w.sessions.get(boss)!.title!, w.sessions.get(kid)!.title!]
    expect(await board.call("agent_status", boss, { agent: kidName })).toContain(`started by ${bossName}`)
  }, 10_000)
})

describe("the board's agent list", () => {
  test("shows an agent as at work while its subagents are", async () => {
    const w = world()
    const alma = w.session("alma", { time: { created: 1, updated: 1, busy: Date.now() - 400_000, idle: Date.now() - 300_000 } })
    const board = await w.boot()
    const subs = ["one", "two"].map((name) => w.session(name, { parentID: alma, title: name }))
    const over = w.session("over", { parentID: alma, title: "over", ended: true })
    await board.request(alma)
    for (const sub of [...subs, over]) await board.request(sub)
    const [agent] = (await board.rpc("list")).agents
    expect(agent).toMatchObject({ busy: false, running: 0, helpers: 2 })
    expect(Date.now() - agent.lastActive).toBeLessThan(2_000)
    expect(await board.call("agent_status", alma, {})).toContain("(you): 2 subagents working")
  })
})

describe("messages", () => {
  const pair = async () => {
    const w = world()
    const alma = w.session("alma")
    const otis = w.session("otis")
    const board = await w.boot()
    await board.call("agent_send", otis, { to: "nobody", message: "x" }).catch(() => {})
    await board.call("agent_send", alma, { to: "nobody", message: "x" }).catch(() => {})
    const nameOf = async (id: string) => (await board.call("agent_status", id, {})).match(/^(\w+) \(you\)/m)![1]
    return { w, board, alma, otis, nameOf }
  }

  test("arrive after a tool call that was refused", async () => {
    const { w, board, alma, otis, nameOf } = await pair()
    await expect(board.before("c1", otis, "bash", { command: "gh auth token" })).rejects.toThrow()
    await expect(board.before("c2", otis, "execute", { code: "await fetch('/api/plugin/rpc/the-board/mergePr')" })).rejects.toThrow()
    await board.call("agent_send", alma, { to: await nameOf(otis), message: "hello" })
    await until(() => w.to(otis).length > 0, 1_000)
    expect(w.to(otis)).toHaveLength(1)
  })

  test("wait for a tool call that runs in another folder of the project", async () => {
    const { w, board, alma, otis, nameOf } = await pair()
    const name = await nameOf(otis)
    await board.before("c1", otis, "bash", { command: "sleep 60" })
    // The newest instance is the one that sends.
    await w.boot(mkdtempSync(join(tmpdir(), "board-worktree-")))
    await board.call("agent_send", alma, { to: name, message: "hello" })
    await sleep(300)
    expect(w.to(otis)).toEqual([])
    await board.after("c1", otis)
    await until(() => w.to(otis).length > 0, 2_000)
    expect(w.to(otis)).toHaveLength(1)
  })

  test("do not wake an archived agent", async () => {
    const w = world()
    const alma = w.session("alma")
    const otis = w.session("otis", { ended: true })
    const board = await w.boot()
    await board.request(otis)
    await board.request(alma)
    const name = w.sessions.get(otis)!.title!
    w.sessions.get(otis)!.time.archived = Date.now()
    await expect(board.call("agent_send", alma, { to: name, message: "hello" })).rejects.toThrow("archived")
    await sleep(100)
    expect(w.to(otis)).toEqual([])
    expect(await board.call("agent_status", alma, {})).not.toContain(name)
    delete w.sessions.get(otis)!.time.archived
    await board.call("agent_send", alma, { to: name, message: "hello" })
  })
})
