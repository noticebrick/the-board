import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DispatchStore } from "../src/dispatches.ts"
import plugin from "../src/index.ts"
import { NameStore } from "../src/names.ts"
import { TheBoard } from "../src/rpc.ts"
import { commit, git } from "./repository.ts"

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
  permissions?: unknown
  time: { created: number; updated: number; busy?: number; idle?: number; archived?: number }
}

const notFound = (sessionID: string) => Object.assign(new Error(`Session not found: ${sessionID}`), { _tag: "SessionNotFoundError" })

const disposals: (() => unknown)[] = []
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose()
})

let worlds = 0

function world(id?: string) {
  const projectID = id ?? `proj-${++worlds}-${Date.now()}`
  const root = mkdtempSync(join(tmpdir(), "board-root-"))
  const data = new Map<string, string>()
  const storage = {
    get: async (key: string) => (data.has(key) ? JSON.parse(data.get(key)!) : undefined),
    set: async (key: string, value: unknown) => void data.set(key, JSON.stringify(value)),
  }
  const sessions = new Map<string, Session>()
  const prompts: { sessionID: string; text: string; description?: string }[] = []
  const generated: string[] = []
  const projects = new Map<string, string>()
  /** What each session.create was given. */
  const created: { sessionID: string; location: { directory: string }; model?: unknown; permissions?: unknown }[] = []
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
        create: async (input: { location: { directory: string }; model?: unknown; permissions?: unknown }) => {
          const { directory } = input.location
          const id = session(`new${++count}`, { directory, projectID: projects.get(directory) ?? projects.get("*") ?? projectID, time: { created: 1, updated: 1, busy: undefined } })
          created.push({ sessionID: id, ...input })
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
        synthetic: async ({ sessionID, text, description }: { sessionID: string; text: string; description: string }) => {
          if (!sessions.has(sessionID)) throw notFound(sessionID)
          prompts.push({ sessionID, text, description })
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
      before: async (id: string, sessionID: string, tool: string, input: unknown, info?: object) => {
        for (const callback of hooks.get("execute.before") ?? []) await callback({ id, sessionID, tool, input, info })
      },
      after: async (id: string, sessionID: string) => {
        for (const callback of hooks.get("execute.after") ?? []) await callback({ id, sessionID })
      },
      /** A command OpenCode is about to start, however it was asked for. */
      shell: async (command: string) => {
        for (const callback of hooks.get("shell.create.before") ?? []) await callback({ command, cwd: directory, env: {} })
      },
      /** A session's first model request, which is when the board learns about a subagent. Returns the system prompt. */
      request: async (sessionID: string) => {
        const system: { type: string; text: string }[] = []
        for (const callback of hooks.get("session.context") ?? []) await callback({ sessionID, system })
        await sleep(50)
        return system.map((part) => part.text).join("\n\n")
      },
    }
  }

  const to = (sessionID: string) => prompts.filter((p) => p.sessionID === sessionID).map((p) => p.text)
  return { projectID, root, storage, sessions, session, projects, created, prompts, generated, emit, boot, to }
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

describe("the board's tools", () => {
  test("all start with board_, and a call of an old name is answered with the new one", async () => {
    const w = world()
    const alma = w.session("alma")
    const board = await w.boot()
    const names = [...board.tools.keys()]
    expect(names).toHaveLength(32)
    for (const name of names) {
      expect(name).toStartWith("board_")
      const old = name.slice("board_".length)
      // Some never had another name.
      if (name !== "board_ask" && name !== "board_result" && name !== "board_change_read" && name !== "board_findings" && !name.startsWith("board_issue_")) await expect(board.before(`call-${old}`, alma, old, {})).rejects.toThrow(`${old} is now ${name}: call that.`)
    }
    // A tool of that name that OpenCode does have is another plugin's.
    await board.before("call-theirs", alma, "task_list", {}, { name: "task_list" })
    await board.after("call-theirs", alma)
  })

  test("several tasks are updated in one call, a parent before its subtasks", async () => {
    const w = world()
    const alma = w.session("alma")
    const board = await w.boot()
    const said = await board.call("board_task_update", alma, {
      tasks: [
        { id: "app", title: "Build the app", status: "working" },
        { id: "login", title: "Login page", status: "pending", parent: "app" },
        { id: "lost", title: "Lost task", status: "pending", parent: "nowhere" },
      ],
    })
    expect(said).toContain("New task: Build the app, Working")
    expect(said).toContain('New task: Login page, Pending, under "app"')
    expect(said).toContain("FAILED, Lost task: ")
    expect(said).toContain("1 of 3 failed: repeat only those.")
    expect(await board.call("board_task_list", alma, {})).toContain("Roadmap: 2 tasks")
    await expect(board.call("board_task_update", alma, { tasks: [{ id: "new", title: "Fine", status: "working" }, { id: "low", title: "lower case", status: "working" }] })).rejects.toThrow("capital letter")
    await expect(board.call("board_task_update", alma, { id: "app", tasks: [{ id: "app", title: "App", status: "working" }] })).rejects.toThrow("not both")
    await expect(board.call("board_task_update", alma, { id: "app" })).rejects.toThrow("needs `id`, `title` and `status`")
    expect(await board.call("board_task_list", alma, {})).toContain("Roadmap: 2 tasks")
  })

  test("say first what was done", async () => {
    const w = world()
    const alma = w.session("alma")
    const board = await w.boot()
    const first = async (tool: string, input: unknown) => (await board.call(tool, alma, input)).split("\n")[0]
    const task = { id: "roles", title: "Agent roles", status: "verifying" }
    expect(await first("board_task_update", task)).toBe("New task: Agent roles, Testing")
    expect(await first("board_task_update", task)).toBe("Task: Agent roles, Testing")
    expect(await first("board_task_list", {})).toBe("Roadmap: 1 task")
    expect(await first("board_task_remove", { id: "nothing" })).toStartWith("Nothing removed:")
    expect(await first("board_ask", { question: "Which database?", context: "", options: [{ label: "A", recommended: true }] })).toBe("Asked: Which database?")
    expect(await first("board_run_queued", { command: "true", description: "Run the tests", weight: "light" })).toMatch(/^Queued: Run the tests \(q\d+\)$/)
    expect(await first("board_queue_status", {})).toStartWith("Queue: load ")
    expect(await first("board_queue_cancel", { id: "q999" })).toStartWith("Nothing cancelled:")
    expect(await first("board_agent_dispatch", { task: "Do the thing" })).toMatch(/^Started: \w+$/)
    const kid = [...w.sessions.keys()].find((id) => id !== alma)!
    expect(await first("board_agent_send", { to: w.sessions.get(kid)!.title!, message: "hello" })).toMatch(/^Sent to \w+$/)
    expect(await first("board_agent_status", {})).toMatch(/^Agents: \d+$/)
  })
})

// The report waits 2 s after the stop.
const SETTLED = 2_500

describe("the report of a started agent", () => {
  const started = async () => {
    const w = world()
    const boss = w.session("boss")
    const board = await w.boot()
    await board.call("board_agent_dispatch", boss, { task: "Do the thing" })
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
    await board.call("board_agent_dispatch", kid, { task: "Do a part of it" })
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

describe("board_agent_dispatch", () => {
  test("keeps its limit when OpenCode builds the tool list again", async () => {
    const w = world()
    const boss = w.session("boss")
    const board = await w.boot()
    for (let i = 0; i < 3; i++) await board.call("board_agent_dispatch", boss, { task: "Do the thing" })
    // Delivered, and in the stand-in no turn follows: nothing is at work, so only the ten-minute limit holds.
    await until(() => w.prompts.length === 3)
    await sleep(50)
    board.replay()
    await expect(board.call("board_agent_dispatch", boss, { task: "One more" })).rejects.toThrow("several agents already")
  })

  test("starts the new agent in the caller's own folder unless told otherwise", async () => {
    const w = world()
    const tree = mkdtempSync(join(tmpdir(), "board-worktree-"))
    const boss = w.session("boss", { directory: tree })
    const board = await w.boot()
    expect(await board.call("board_agent_dispatch", boss, { task: "Do the thing" })).toContain(` in ${tree}.`)
  })

  test("refuses a folder that is not there", async () => {
    const w = world()
    const boss = w.session("boss")
    const board = await w.boot()
    await expect(board.call("board_agent_dispatch", boss, { task: "Do the thing", directory: join(w.root, "nowhere") })).rejects.toThrow("no folder")
    expect(w.sessions.size).toBe(1)
  })

  test("refuses a folder of another project, whose stop it would never hear of", async () => {
    const w = world()
    const boss = w.session("boss")
    const board = await w.boot()
    const elsewhere = mkdtempSync(join(tmpdir(), "board-other-"))
    w.projects.set(elsewhere, "another")
    await expect(board.call("board_agent_dispatch", boss, { task: "Do the thing", directory: elsewhere })).rejects.toThrow("another project")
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
    const starts = await Promise.allSettled([1, 2, 3, 4, 5].map(() => board.call("board_agent_dispatch", boss, { task: "Do the thing" })))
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
    await board.call("board_agent_dispatch", boss, { task: "Do the thing" })
    await expect(board.call("board_agent_dispatch", boss, { task: "Do the thing" })).rejects.toThrow("3 started agents are at work")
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
    expect(await board.call("board_agent_status", boss, { agent: kidName })).toContain(`started by ${bossName}`)
  }, 10_000)
})

describe("an agent with a role", () => {
  // Copies go to a folder of the test's own.
  let before: string | undefined
  beforeAll(() => {
    before = process.env.XDG_DATA_HOME
    process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), "board-data-"))
  })
  afterAll(() => {
    if (before === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = before
  })

  /** A project that is a repository, with an agent in it. */
  const project = async () => {
    const w = world()
    git(w.root, "init", "-q", "-b", "main")
    commit(w.root, "src/a.txt")
    const boss = w.session("boss")
    const board = await w.boot()
    const start = async (by: string, input: object) => {
      const said = await board.call("board_agent_dispatch", by, { task: "Do the thing", ...input })
      const { sessionID, location, permissions, model } = w.created.at(-1)!
      return { said, sessionID, directory: location.directory, permissions, model, name: w.sessions.get(sessionID)!.title!.replace(/^[^\w] /, "") }
    }
    return { w, board, boss, start }
  }
  const branches = (repo: string) => git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n")

  test("works in its own copy on a new branch, and is told so with every request", async () => {
    const { w, board, boss, start } = await project()
    const worker = await start(boss, { role: "worker", directory: join(w.root, "src") })
    expect(worker.said).toMatch(/^Started: \w+, Worker\n/)
    expect(worker.directory).not.toStartWith(w.root)
    expect(worker.directory).toEndWith(join("", "src"))
    expect(git(worker.directory, "branch", "--show-current")).toStartWith("board/")
    expect(worker.permissions).toBeUndefined()
    for (let i = 0; i < 2; i++) {
      const system = await board.request(worker.sessionID)
      expect(system).toContain("# Your role: Worker")
      expect(system).toContain("on the branch `board/")
    }
    expect(await board.request(boss)).not.toContain("# Your role")
    w.sessions.get(worker.sessionID)!.time = { created: 1, updated: Date.now(), busy: Date.now() }
    const agent = (await board.rpc("list")).agents.find((a: { sessionID: string }) => a.sessionID === worker.sessionID)
    expect(agent).toMatchObject({ role: "Worker", startedBy: w.sessions.get(boss)!.title })
    expect(w.sessions.get(worker.sessionID)!.title).toBe(`■ ${worker.name}`)
    await expect(board.rpc("labelAgent", { sessionID: worker.sessionID, role: "Coordinator" })).rejects.toThrow("was started as Worker")
    const plain = w.sessions.get(boss)!.title!
    const shown = async () => (await board.rpc("list")).agents.find((a: any) => a.sessionID === boss)
    await board.rpc("labelAgent", { sessionID: boss, role: "Coordinator" })
    expect(w.sessions.get(boss)!.title).toBe(`◆ ${plain}`)
    expect(await shown()).toMatchObject({ name: plain, role: "Coordinator", shownAs: true })
    await board.rpc("labelAgent", { sessionID: boss })
    expect(w.sessions.get(boss)!.title).toBe(plain)
    expect((await shown()).role).toBeUndefined()
    expect(await board.call("board_agent_status", boss, { agent: worker.name })).toContain(`${worker.name}, Worker: `)
  })

  test("reports when it stops, from the folder of its copy", async () => {
    const { w, boss, start } = await project()
    const worker = await start(boss, { role: "Worker" })
    // OpenCode loads the plugin for the copy's folder, and only that instance hears its events.
    await w.boot(worker.directory)
    w.sessions.get(worker.sessionID)!.time = { created: 1, updated: Date.now(), busy: 1000, idle: 2000 }
    w.emit("session.execution.succeeded", { sessionID: worker.sessionID })
    await sleep(SETTLED)
    expect(w.to(boss).join("\n")).toContain(`# ${worker.name} Stopped`)
  }, 10_000)

  test("that only checks gets a throwaway copy of the work it reviews, and may not edit", async () => {
    const { w, board, boss, start } = await project()
    const worker = await start(boss, { role: "Worker" })
    await expect(start(boss, { role: "Reviewer", review: worker.name })).rejects.toThrow("committed nothing")
    const work = commit(worker.directory, "work.txt")
    const reviewer = await start(boss, { role: "Reviewer", review: worker.name })
    expect(reviewer.directory).not.toBe(worker.directory)
    expect(git(reviewer.directory, "rev-parse", "HEAD")).toBe(work)
    expect(git(reviewer.directory, "branch", "--show-current")).toBe("")
    expect(reviewer.permissions).toEqual([{ action: "edit", resource: "*", effect: "deny" }])
    await until(() => w.to(reviewer.sessionID).length > 0)
    expect(w.to(reviewer.sessionID)[0]).toContain(`Its own commits: git log ${git(w.root, "rev-parse", "HEAD").slice(0, 12)}..${work.slice(0, 12)}`)
    expect(await board.request(reviewer.sessionID)).toContain("throwaway copy")
  })

  test("is refused a review that would not check the named work", async () => {
    const { board, boss, start } = await project()
    const worker = await start(boss, { role: "Worker" })
    commit(worker.directory, "work.txt")
    await expect(start(boss, { review: worker.name })).rejects.toThrow("a role that checks")
    await expect(start(boss, { role: "Reviewer", review: worker.name, directory: worker.directory })).rejects.toThrow("not both")
    await expect(start(boss, { role: "Reviewer", review: "Nobody" })).rejects.toThrow("No agent named")
    await expect(start(boss, { role: "Painter" })).rejects.toThrow("Roles: Coordinator, Worker, Reviewer")
    rmSync(worker.directory, { recursive: true, force: true })
    await expect(start(boss, { role: "Reviewer", review: worker.name })).rejects.toThrow("has been removed")
    await expect(board.call("board_agent_send", boss, { to: worker.name, message: "hello" })).rejects.toThrow("has been removed")
  })

  test("that leads starts agents without the rate limit, runs no commands, and others start none", async () => {
    const { w, board, boss, start } = await project()
    const free = await start(boss, { role: "Coordinator" })
    expect([free.directory, free.permissions]).toEqual([w.root, undefined])
    await board.call("board_run_queued", free.sessionID, { command: "true", description: "Test", weight: "light" })
    w.sessions.delete(free.sessionID)
    await board.rpc("saveRole", { name: `Planner ${w.projectID}`, instructions: "Plan.", access: "plan", starts: true })
    const lead = await start(boss, { role: `Planner ${w.projectID}` })
    expect(lead.directory).toBe(w.root)
    expect(lead.permissions).toContainEqual({ action: "shell", resource: "*", effect: "deny" })
    await until(() => w.to(lead.sessionID).length > 0)
    expect(w.to(lead.sessionID)[0]).not.toContain("Do not start other agents")
    await sleep(50)
    const run = { command: "true", description: "Test", weight: "light" }
    await expect(board.call("board_run_queued", lead.sessionID, run)).rejects.toThrow("you do not run commands")
    const sub = w.session("sub", { parentID: lead.sessionID, title: "Read" })
    await expect(board.call("board_run_queued", sub, run)).rejects.toThrow("As Planner")
    // A session it made itself is no subagent, but has its rules.
    const own = w.session("own", { permissions: lead.permissions })
    await expect(board.call("board_run_queued", own, run)).rejects.toThrow("may not run commands")
    for (const limited of [lead.sessionID, own]) await expect(board.call("board_agent_dispatch", limited, { task: "Edit it here" })).rejects.toThrow("Pass `role`. Roles: Coordinator, Worker, Reviewer")
    await expect(board.call("board_agent_dispatch", lead.sessionID, { task: "Edit it here", role: "Coordinator" })).rejects.toThrow("so you cannot start one")
    await expect(board.call("board_agent_dispatch", sub, { task: "x" })).rejects.toThrow("A subagent cannot start agents")
    // Kept from commands and without a role that starts agents: nothing that may run them, nor one that starts more.
    await board.rpc("saveRole", { name: `Reader ${w.projectID}`, instructions: "Read.", access: "plan", starts: false })
    for (const role of ["Worker", "Reviewer", `Planner ${w.projectID}`]) await expect(board.call("board_agent_dispatch", own, { task: "Run it", role })).rejects.toThrow("may not run commands, so it cannot start")
    const reader = await start(own, { role: `Reader ${w.projectID}` })
    expect(reader.permissions).toContainEqual({ action: "shell", resource: "*", effect: "deny" })
    w.sessions.delete(reader.sessionID)

    for (let i = 0; i < 5; i++) {
      const worker = await start(lead.sessionID, { role: "Worker" })
      await until(() => w.to(worker.sessionID).length > 0)
      await sleep(50)
    }
    const worker = w.created.at(-1)!.sessionID
    await expect(board.call("board_agent_dispatch", worker, { task: "x" })).rejects.toThrow("As Worker you do not start agents")
  })

  test("leaves no copy and no branch behind when it cannot be started", async () => {
    const { w, board, boss } = await project()
    w.projects.set("*", "another")
    await expect(board.call("board_agent_dispatch", boss, { task: "Do the thing", role: "Worker" })).rejects.toThrow(`"${w.root}" belongs to another project`)
    expect(w.sessions.size).toBe(1)
    expect(git(w.root, "worktree", "list").split("\n")).toHaveLength(1)
    expect(branches(w.root)).toEqual(["main"])
  })

  test("works in the folder itself where there is no repository", async () => {
    const w = world()
    const boss = w.session("boss")
    const board = await w.boot()
    const said = await board.call("board_agent_dispatch", boss, { task: "Do the thing", role: "Worker" })
    expect(w.created[0].location.directory).toBe(w.root)
    expect(said).toContain("works in the folder itself")
  })

  test("can be started by the human, with the role's own model", async () => {
    const { w, board } = await project()
    const { id } = await board.rpc("saveRole", { name: `Scribe ${w.projectID}`, instructions: "Write.", access: "check", starts: false, model: { id: "m", providerID: "p" } })
    try {
      expect((await board.rpc("roles")).roles.map((r: { id: string }) => r.id)).toContain(id)
      const { sessionID } = await board.rpc("startAgent", { task: "Do the thing", role: `Scribe ${w.projectID}` })
      expect(w.created.at(-1)).toMatchObject({ sessionID, model: { id: "m", providerID: "p" }, permissions: [{ action: "edit", resource: "*", effect: "deny" }] })
      await board.rpc("hideRole", { id: "builtin:worker", hidden: true })
      await expect(board.rpc("startAgent", { task: "Do the thing", role: "Worker" })).rejects.toThrow("no role")
    } finally {
      await board.rpc("hideRole", { id: "builtin:worker", hidden: false })
      await board.rpc("removeRole", { id })
    }
  })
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
    expect(await board.call("board_agent_status", alma, {})).toContain("(you): 2 subagents working")
  })
})

describe("what a task is waiting for", () => {
  test("is worked out from the agent's turn, its subagents and its questions, without asking it", async () => {
    const w = world()
    const alma = w.session("alma", { time: { created: 1, updated: Date.now(), busy: Date.now() } })
    const board = await w.boot()
    await board.request(alma)
    await board.call("board_task_update", alma, { id: "parser", title: "Parser", status: "working" })
    const sub = w.session("sub", { parentID: alma, title: "Read the docs", time: { created: 1, updated: Date.now(), busy: Date.now() } })
    await board.before("call_1", sub, "read", {})
    await sleep(50)
    const running = (await board.rpc("list")).work[0]
    expect(running).toMatchObject({ task: "parser", waits: [] })
    expect(running.now.map((r: { text: string }) => r.text)).toEqual([expect.stringMatching(/ is working$/), 'Subagent "Read the docs"'])
    expect(Date.now() - running.now[1].seen).toBeLessThan(5_000)

    await board.call("board_task_update", alma, { id: "parser", title: "Parser", status: "waiting_human", waitsFor: "the licence" })
    await board.call("board_ask", alma, { question: "Which one?", context: "", options: [{ label: "A", recommended: true }] })
    const listed = await board.rpc("list")
    expect(listed.work[0].waits[0]).toMatchObject({ text: "Waiting for your answer: Which one?", you: true })
    expect(listed.tasks[0]).toMatchObject({ waitsFor: "the licence", statusAt: expect.any(Number) })
    // OpenCode refuses an answer with a field its schema does not name.
    const unnamed = (schema: any, value: any, path: string): string[] => {
      if (schema.type === "array") return value.flatMap((item: unknown, i: number) => unnamed(schema.items, item, `${path}[${i}]`))
      if (schema.type !== "object") return []
      return Object.entries(value).flatMap(([key, item]) => (item === undefined ? [] : schema.properties[key] ? unnamed(schema.properties[key], item, `${path}.${key}`) : [`${path}.${key}`]))
    }
    const { work, tasks } = (TheBoard.methods.list.output as any).properties
    expect([...unnamed(work, listed.work, "work"), ...unnamed(tasks, listed.tasks, "tasks")]).toEqual([])
  })
})

/** OpenCode refuses an answer with a field its schema does not name, or without one it requires. */
const fits = (schema: any, value: any) => {
  if (schema.enum) expect(schema.enum).toContain(value)
  else if ("const" in schema) expect(value).toBe(schema.const)
  else if (schema.type === "array") for (const item of value) fits(schema.items, item)
  else if (schema.type !== "object") expect(typeof value).toBe(schema.type)
  else {
    expect(Object.keys(value)).toEqual(expect.arrayContaining(schema.required ?? []))
    for (const [key, item] of Object.entries(value)) {
      const field = schema.properties?.[key] ?? schema.additionalProperties
      expect([key, !!field]).toEqual([key, true])
      fits(field, item)
    }
  }
}

describe("what a session waits for", () => {
  test("is its commands, subagents and questions, in its own session and in a subagent's", async () => {
    const w = world()
    const alma = w.session("alma", { ended: true })
    const board = await w.boot()
    await board.request(alma)
    await board.call("board_run_queued", alma, { command: "sleep 5", description: "Test everything", weight: "light" })
    const sub = w.session("sub", { parentID: alma, title: "Read the docs", time: { created: 1, updated: Date.now(), busy: Date.now() } })
    // Known by its turn alone, before it calls any tool.
    w.emit("session.execution.started", { sessionID: sub })
    await board.call("board_ask", sub, { question: "Which one?", context: "", options: [{ label: "A", recommended: true }] })
    await sleep(100)
    const answer = await board.rpc("waits", { sessionIDs: [alma, sub, "gone"] })
    expect(answer.waits[alma].map((item: any) => [item.kind, item.name])).toEqual([["question", "Which one?"], ["command", "Test everything"], ["subagent", "Read the docs"]])
    expect(answer.waits[sub].map((item: any) => item.kind)).toEqual(["question"])
    expect(Object.keys(answer.waits)).toEqual([alma, sub])
    fits(TheBoard.methods.waits.output, JSON.parse(JSON.stringify(answer)))
    // Whose own turn runs, which the app cannot tell from a session with a subagent at work.
    expect(answer.turns).toEqual([sub])
    await board.rpc("cancelJob", { id: answer.waits[alma][1].job })
  })
})

describe("a rule that starts agents", () => {
  const nightly = { name: "Nightly", trigger: { type: "hours", hours: 24 }, role: "builtin:coordinator", task: "Tidy up", perDay: 5, anyone: false }

  test("is run from the board, and its agent and result show there", async () => {
    const w = world()
    const board = await w.boot()
    await expect(board.rpc("saveRule", { ...nightly, role: "builtin:nobody" })).rejects.toThrow("Pick a role.")
    const { id } = await board.rpc("saveRule", nightly)
    expect(await board.rpc("runRule", { id })).toMatchObject({ status: "started" })
    const [{ sessionID }] = w.created as [{ sessionID: string }]
    await until(() => w.to(sessionID).length > 0)
    expect(w.to(sessionID)[0]).toContain('Started by the rule "Nightly"')
    // Its turn ran and ended.
    w.sessions.get(sessionID)!.time = { created: Date.now(), updated: Date.now(), busy: Date.now() - 1000, idle: Date.now() }
    expect((await board.rpc("list")).agents[0]).toMatchObject({ sessionID, startedBy: "Nightly" })
    expect((await board.rpc("activity")).items.map((item: { text: string }) => item.text)).toContain('Started by the rule "Nightly": Run now')
    const listed = await board.rpc("rules")
    fits(TheBoard.methods.rules.output, listed)
    fits(TheBoard.methods.saveRule.input, { id, ...nightly })
    const { rules, folder } = listed
    expect(folder).toBe(w.root)
    expect(rules[0]).toMatchObject({ id, name: "Nightly", roleName: "Coordinator", enabled: true, waiting: 0, spent: false, last: { status: "started", sessionID, state: "done", text: "Run now" } })
    expect(rules[0].next).toBeGreaterThan(Date.now())
    await board.rpc("setRule", { id, enabled: false })
    expect((await board.rpc("rules")).rules[0]).toMatchObject({ enabled: false })
    await board.rpc("removeRule", { id })
    expect((await board.rpc("rules")).rules).toEqual([])
  }, 10_000)

  test("belongs to its folder where folders share a project", async () => {
    const w = world("global")
    const here = await w.boot()
    await here.rpc("saveRule", nightly)
    const other = await w.boot(mkdtempSync(join(tmpdir(), "board-other-")))
    expect((await other.rpc("rules")).rules).toEqual([])
    expect((await here.rpc("rules")).rules).toHaveLength(1)
  })

  test("is not an agent's to make or run", async () => {
    const w = world()
    const alma = w.session("alma")
    const board = await w.boot()
    expect([...board.tools.keys()].filter((name) => /rule/i.test(name))).toEqual([])
    const command = "curl -X POST http://127.0.0.1:4096/api/rpc/the-board/saveRule -d '{}'"
    await expect(board.before("c1", alma, "bash", { command })).rejects.toThrow("Only a person makes")
    await expect(board.before("c2", alma, "execute", { code: "await fetch('/api/plugin/rpc/the-board/runRule')" })).rejects.toThrow("Only a person makes")
    await expect(board.shell(command)).rejects.toThrow("Only a person makes")
  })
})

describe("messages", () => {
  const pair = async () => {
    const w = world()
    const alma = w.session("alma")
    const otis = w.session("otis")
    const board = await w.boot()
    await board.call("board_agent_send", otis, { to: "nobody", message: "x" }).catch(() => {})
    await board.call("board_agent_send", alma, { to: "nobody", message: "x" }).catch(() => {})
    const nameOf = async (id: string) => (await board.call("board_agent_status", id, {})).match(/^(\w+) \(you\)/m)![1]
    return { w, board, alma, otis, nameOf }
  }

  test("arrive after a tool call that was refused", async () => {
    const { w, board, alma, otis, nameOf } = await pair()
    await expect(board.before("c1", otis, "bash", { command: "gh auth token" })).rejects.toThrow()
    await expect(board.before("c2", otis, "execute", { code: "await fetch('/api/plugin/rpc/the-board/mergePr')" })).rejects.toThrow()
    await board.call("board_agent_send", alma, { to: await nameOf(otis), message: "hello" })
    await until(() => w.to(otis).length > 0, 1_000)
    expect(w.to(otis)).toHaveLength(1)
  })

  test("wait for a tool call that runs in another folder of the project", async () => {
    const { w, board, alma, otis, nameOf } = await pair()
    const name = await nameOf(otis)
    await board.before("c1", otis, "bash", { command: "sleep 60" })
    // The newest instance is the one that sends.
    await w.boot(mkdtempSync(join(tmpdir(), "board-worktree-")))
    await board.call("board_agent_send", alma, { to: name, message: "hello" })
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
    await expect(board.call("board_agent_send", alma, { to: name, message: "hello" })).rejects.toThrow("archived")
    await sleep(100)
    expect(w.to(otis)).toEqual([])
    expect(await board.call("board_agent_status", alma, {})).not.toContain(name)
    delete w.sessions.get(otis)!.time.archived
    await board.call("board_agent_send", alma, { to: name, message: "hello" })
  })
})

describe("news while the human waits for a reply", () => {
  const sent = (w: ReturnType<typeof world>, sessionID: string) => w.to(sessionID).join("\n\n")
  const human = (w: ReturnType<typeof world>, sessionID: string, inboxID: string) => w.emit("session.inbox.enqueued", { sessionID, inboxID, item: { type: "user", payload: { text: "How far are you?" } } })

  test("waits until the turn has ended, while the answer to a question goes at once", async () => {
    const w = world()
    const alma = w.session("alma")
    const bea = w.session("bea")
    const board = await w.boot()
    await board.request(alma)
    await board.request(bea)
    const name = w.sessions.get(alma)!.title!
    await board.call("board_ask", alma, { question: "Which one?", context: "", options: [{ label: "A", recommended: true }] })
    human(w, alma, "m1")
    await sleep(50)
    w.emit("session.inbox.delivered", { sessionID: alma, inboxID: "m1" })
    await board.call("board_agent_send", bea, { to: name, message: "The docs are ready." })
    await sleep(200)
    expect(sent(w, alma)).toBe("")
    const [question] = (await board.rpc("list")).questions
    await board.rpc("answer", { id: question.id, answer: "A" })
    await until(() => w.to(alma).length === 1)
    expect(sent(w, alma)).toContain("# Question Answered")
    expect(sent(w, alma)).not.toContain("The docs are ready.")
    w.sessions.get(alma)!.time.idle = Date.now()
    w.emit("session.execution.succeeded", { sessionID: alma })
    await until(() => sent(w, alma).includes("The docs are ready."))
    expect(sent(w, alma)).toContain("The docs are ready.")
  })

  test("is not held for the board's own messages", async () => {
    const w = world()
    const alma = w.session("alma")
    const bea = w.session("bea")
    const board = await w.boot()
    await board.request(alma)
    await board.request(bea)
    w.emit("session.inbox.enqueued", { sessionID: alma, inboxID: "m1", item: { type: "synthetic", payload: { text: "news", metadata: { source: "the-board" } } } })
    await sleep(50)
    await board.call("board_agent_send", bea, { to: w.sessions.get(alma)!.title!, message: "The docs are ready." })
    await until(() => sent(w, alma).includes("The docs are ready."))
    expect(sent(w, alma)).toContain("The docs are ready.")
  })
})

describe("standing wishes", () => {
  let before: string | undefined
  beforeAll(() => {
    before = process.env.XDG_DATA_HOME
    process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), "board-data-"))
  })
  afterAll(() => {
    if (before === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = before
    // The store is one for the process and keeps the folder it began with.
    delete (globalThis as unknown as Record<symbol, unknown>)[Symbol.for("the-board.wish-store")]
  })

  test("reach every agent and subagent, and an agent's proposal is added only by the human's yes", async () => {
    delete (globalThis as unknown as Record<symbol, unknown>)[Symbol.for("the-board.wish-store")]
    const w = world()
    const alma = w.session("alma")
    const sub = w.session("sub", { parentID: alma, title: "Look around" })
    const board = await w.boot()
    expect(await board.request(alma)).not.toContain("standing wishes")
    await board.rpc("saveWish", { text: "Work in parallel", project: false })
    for (const session of [alma, sub]) expect(await board.request(session)).toContain("- Work in parallel")

    const propose = async (wish: string, answer: string) => {
      await board.call("board_ask", alma, { question: "Keep this?", context: "You said it twice.", wish })
      const question = (await board.rpc("list")).questions.find((q: { wish?: string; status: string }) => q.wish === wish && q.status === "pending")
      expect(question.options.map((o: { label: string }) => o.label)).toEqual(["Add for this project", "Add for every project", "No"])
      await board.rpc("answer", { id: question.id, answer })
    }
    await propose("Test it yourself", "No")
    await propose("Ask less", "Add for every project, but shorter")
    expect((await board.rpc("wishes")).wishes.map((wish: { text: string }) => wish.text)).toEqual(["Work in parallel"])
    await propose("Keep answers short", "Add for this project")
    expect((await board.rpc("wishes")).wishes.map((wish: { text: string; project: boolean }) => [wish.text, wish.project])).toEqual([["Work in parallel", false], ["Keep answers short", true]])
    expect(await board.request(alma)).toContain("- Keep answers short")

    const [first] = (await board.rpc("wishes")).wishes
    await board.rpc("removeWish", { id: first.id })
    expect(await board.request(alma)).not.toContain("Work in parallel")
  })

  test("a proposal the list has no room for stays open", async () => {
    const w = world()
    const alma = w.session("alma")
    const board = await w.boot()
    await board.call("board_ask", alma, { question: "Keep this?", context: "", wish: "One too many" })
    const [question] = (await board.rpc("list")).questions
    for (let i = 0; i < 5; i++) await board.rpc("saveWish", { text: `Wish ${i}`, project: true })
    await expect(board.rpc("answer", { id: question.id, answer: "Add for this project" })).rejects.toThrow("already 5 wishes")
    expect((await board.rpc("list")).questions[0].status).toBe("pending")
  })
})

describe("comments on an agent's changes", () => {
  const comments = [{ file: "src/a.txt", line: 1, quote: "new", text: "Name it." }]

  /** A repository with a Worker in its copy, whose turn has ended. */
  const started = async () => {
    const w = world()
    git(w.root, "init", "-q", "-b", "main")
    commit(w.root, "src/a.txt")
    const board = await w.boot()
    const { sessionID } = await board.rpc("startAgent", { task: "Do the thing", role: "Worker" })
    const directory = w.created.at(-1)!.location.directory
    w.sessions.get(sessionID)!.time = { created: 1, updated: Date.now(), busy: 1000, idle: 2000 }
    w.prompts.length = 0
    return { w, board, sessionID, directory }
  }

  let before: string | undefined
  beforeAll(() => {
    before = process.env.XDG_DATA_HOME
    process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), "board-data-"))
  })
  afterAll(() => {
    if (before === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = before
  })

  test("reads the copy's changes, and sends the comments to the agent as one message", async () => {
    const { w, board, sessionID, directory } = await started()
    writeFileSync(join(directory, "src", "new.txt"), "new\n")
    expect((await board.rpc("agentChanges", { sessionID })).files).toEqual([{ path: "src/new.txt", status: "added", additions: 1, deletions: 0 }])
    expect((await board.rpc("agentDiff", { sessionID, path: "src/new.txt" })).patches[0]).toContain("+new")
    await board.rpc("commentAgent", { sessionID, comments: [...comments, { file: "src/new.txt", text: "Remove it." }] })
    expect(w.to(sessionID)).toHaveLength(1)
    // The human wrote these, so they stand in the chat as theirs.
    expect(w.prompts.at(-1)!.description).toBeUndefined()
    expect(w.to(sessionID)[0]).toContain("## src/a.txt, line 1\n\n    new\n\nName it.\n\n## src/new.txt\n\nRemove it.")
  })

  test("an agent started from the board of a copy begins in the project itself", async () => {
    const { w, directory } = await started()
    const copy = await w.boot(directory)
    expect((await copy.rpc("roles", {})).folder).toBe(w.root)
    await copy.rpc("startAgent", { task: "Do another thing" })
    expect(w.created.at(-1)!.location.directory).toBe(w.root)
    // A worktree the human made is where they want the work.
    const own = join(mkdtempSync(join(tmpdir(), "board-own-")), "tree")
    git(w.root, "worktree", "add", "-q", "-b", "mine", own)
    expect((await (await w.boot(own)).rpc("roles", {})).folder).toBe(own)
  })

  test("is refused for an archived agent, and for a session that is no agent", async () => {
    const { w, board, sessionID } = await started()
    w.sessions.get(sessionID)!.time.archived = Date.now()
    await expect(board.rpc("commentAgent", { sessionID, comments })).rejects.toThrow("is archived")
    await expect(board.rpc("commentAgent", { sessionID: "ses_nobody", comments })).rejects.toThrow("not an agent")
    await expect(board.rpc("agentChanges", { sessionID: "ses_nobody" })).rejects.toThrow("not an agent")
    expect(w.prompts).toEqual([])
  })

  test("is refused when the copy is gone, as the panel's message is", async () => {
    const { w, board, sessionID, directory } = await started()
    rmSync(directory, { recursive: true, force: true })
    await expect(board.rpc("commentAgent", { sessionID, comments })).rejects.toThrow("has been removed")
    await expect(board.rpc("messageAgent", { sessionID, text: "Go on" })).rejects.toThrow("has been removed")
    await expect(board.rpc("agentChanges", { sessionID })).rejects.toThrow("its changes cannot be read")
    expect(w.prompts).toEqual([])
  })

  test("lists what an agent in a shared folder recorded", async () => {
    const w = world()
    const alma = w.session("alma")
    const board = await w.boot()
    await board.request(alma)
    expect(await board.rpc("agentChanges", { sessionID: alma })).toMatchObject({ source: "session", files: [] })
  })
})

describe("resuming after a provider error", () => {
  const failed = (sessionID: string) => ({ sessionID, error: { type: "provider.internal", message: "Upstream failed: error code: 1033", status: 530 } })
  const row = async (board: any, sessionID: string) => (await board.rpc("list")).agents.find((agent: { sessionID: string }) => agent.sessionID === sessionID)

  test("ends when the human stops the agent, though OpenCode reports no stop for a turn that had failed", async () => {
    const w = world()
    const alma = w.session("alma", { ended: true })
    const board = await w.boot()
    await board.request(alma)
    await board.rpc("saveSettings", { autoResume: true })
    try {
      w.emit("session.execution.failed", failed(alma))
      for (let i = 0; i < 100 && !(await row(board, alma))?.resume; i++) await sleep(30)
      expect((await row(board, alma)).resume).toMatchObject([{ state: "waiting" }])
      await board.rpc("stopAgent", { sessionID: alma })
      expect((await row(board, alma))?.resume).toBeUndefined()
    } finally {
      await board.rpc("saveSettings", { autoResume: false })
    }
  }, 30_000)

  test("continues an agent and its subagent, and reports a started one only when the board leaves it", async () => {
    const w = world()
    const boss = w.session("boss", { ended: true })
    const board = await w.boot()
    await board.request(boss)
    await board.rpc("saveSettings", { autoResume: true })
    try {
      await board.call("board_agent_dispatch", boss, { task: "Do the thing" })
      const kid = [...w.sessions.keys()].at(-1)!
      w.sessions.get(kid)!.time = { created: 1, updated: Date.now(), busy: 1000, idle: 2000 }
      const sub = w.session("sub", { parentID: boss, title: "Search the code", ended: true })

      w.emit("session.execution.failed", failed(sub))
      await until(() => w.to(boss).some((text) => text.includes("# Subagent Stopped")))
      expect(w.to(boss).join("\n")).toContain('"Search the code"')

      w.emit("session.execution.failed", failed(kid))
      await sleep(2500)
      expect(w.to(boss).join("\n")).not.toContain(" Failed")
      expect((await row(board, kid)).resume).toMatchObject([{ sessionID: kid, state: "waiting", error: "Upstream failed: error code: 1033" }])
      expect((await row(board, boss)).resume).toMatchObject([{ sessionID: sub, subagent: "Search the code" }])

      await board.rpc("resumeAgent", { sessionID: sub, action: "now" })
      expect(w.to(sub).join("\n")).toContain("# Provider Error")
      await board.rpc("resumeAgent", { sessionID: kid, action: "stop" })
      await until(() => w.to(boss).some((text) => text.includes(" Failed")), 8_000)
      expect(w.to(boss).join("\n")).toContain("error code: 1033")
      expect((await row(board, kid)).resume).toMatchObject([{ state: "stopped", why: "You stopped it." }])

      w.emit("session.execution.succeeded", { sessionID: sub })
      await sleep(100)
      expect((await row(board, boss))?.resume).toBeUndefined()
    } finally {
      await board.rpc("saveSettings", { autoResume: false })
    }
  }, 30_000)
})