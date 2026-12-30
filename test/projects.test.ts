import { describe, expect, test } from "bun:test"
import { projectHandlers, readProjects, rememberFolder, sharedRead, type ProjectAgent, type ProjectBoard, type ProjectSources } from "../src/projects.js"
import { TheBoard } from "../src/rpc.js"

const NOW = 1_800_000_000_000
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

type Session = { id: string; projectID: string; time: { created: number; updated: number; busy?: number; idle?: number; archived?: number }; location: { directory: string } }

/** The plugin's storage: one for every project, scanned a page at a time. */
function memory(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial))
  const written: string[] = []
  return {
    data,
    written,
    get: async (key: string) => structuredClone(data.get(key)),
    set: async (key: string, value: unknown) => void (written.push(key), data.set(key, structuredClone(value))),
    scan: async ({ prefix, after }: { prefix: string; after?: string }) => {
      const keys = [...data.keys()].filter((key) => key.startsWith(prefix) && (!after || key > after)).sort()
      const entries = keys.slice(0, 2).map((key) => ({ key, value: structuredClone(data.get(key)) }))
      return { entries, ...(keys.length > 2 ? { next: entries.at(-1)!.key } : {}) }
    },
  }
}

/** A session that ended its turn this long ago. */
const session = (projectID: string, id: string, ago = 5 * MINUTE, over: Partial<Session["time"]> = {}): Session => ({
  id,
  projectID,
  time: { created: NOW - 40 * DAY, updated: NOW - ago, busy: NOW - ago - 1000, idle: NOW - ago, ...over },
  location: { directory: `/work/${projectID}` },
})
const working = (projectID: string, id: string) => session(projectID, id, 0, { busy: NOW - 1000, idle: NOW - 10_000, updated: NOW })
const task = (id: string, sessionID: string, status = "working", over: object = {}) => ({ id, title: `Task ${id}`, status, parent: null, note: "", sessionID, archived: false, createdAt: 1, updatedAt: NOW - HOUR, ...over })
const question = (id: string, sessionID: string, over: object = {}) => ({ id, sessionID, agent: null, branch: null, question: `Question ${id}?`, context: "", options: [], status: "pending", answer: null, askedAt: NOW - MINUTE, answeredAt: null, thread: [], delivered: false, ...over })
const goal = (over: object = {}) => ({ id: "g1", title: "Parse config", text: "", status: "running", coordinator: "ses_lead", steps: [], notes: [], createdAt: 1, updatedAt: NOW - 2 * MINUTE, asks: {}, sessions: ["ses_lead"], ...over })

/** `board` is what one project has stored, by the kind of key. */
const board = (id: string, stored: Record<string, unknown>) => Object.fromEntries(Object.entries(stored).map(([kind, value]) => [`${kind}/${id}`, value]))

function server(stored: Record<string, unknown>, sessions: Session[], over: Partial<ProjectSources> = {}) {
  const storage = memory(stored)
  const asked: string[] = []
  const listed = sessions.toSorted((a, b) => b.time.updated - a.time.updated)
  const sources: ProjectSources = {
    storage,
    list: async ({ limit, cursor }) => {
      const from = Number(cursor ?? 0)
      return { data: listed.slice(from, from + limit), cursor: { next: String(from + limit) } }
    },
    session: async (id) => (asked.push(id), sessions.find((item) => item.id === id)),
    jobs: () => [],
    helpers: async () => 0,
    stuck: () => ({}),
    exists: () => true,
    now: NOW,
    ...over,
  }
  return { storage, sources, asked, read: () => readProjects(sources) }
}

const rows = (project: ProjectBoard) => project.agents.map(({ name, state, work, note }) => [name, state, work, note])
const agentOf = (project: ProjectBoard, name: string): ProjectAgent => project.agents.find((agent) => agent.name === name)!

describe("the agents of every project", () => {
  test("lists each project with its agents, their roles, states and work", async () => {
    const { read } = server(
      {
        ...board("app", {
          names: { ses_a: "Alma", ses_b: "Bram", ses_c: "Cleo", ses_d: "Dara" },
          folders: "/work/app",
          tasks: [task("t1", "ses_a"), task("t2", "ses_b"), task("t3", "ses_c")],
          questions: [question("q1", "ses_a")],
          "agent-roles": { ses_b: { name: "Worker" } },
        }),
        ...board("site", { names: { ses_e: "Enzo" }, folders: "/work/site", board: { entries: [{ url: "https://github.com/o/r/pull/7", pr: 7, task: "x", title: "Fix the menu", state: "waiting_review", note: "", sessionID: "ses_e", updatedAt: 1 }] } }),
      },
      [session("app", "ses_a"), working("app", "ses_b"), session("app", "ses_c"), session("app", "ses_d", 2 * HOUR), session("site", "ses_e")],
      { stuck: (id) => (id === "app" ? { ses_c: { kind: "quiet", reason: "Quiet with unfinished work", since: NOW - HOUR, key: "k" } } : {}) },
    )
    const answer = await read()
    expect(answer.known).toBe(2)
    expect(answer.projects.map((project) => [project.name, project.directory, project.questions])).toEqual([
      ["app", "/work/app", 1],
      ["site", "/work/site", 0],
    ])
    const [app, site] = answer.projects
    expect(rows(app!)).toEqual([
      ["Alma", "waiting", "Task t1", "Question q1?"],
      ["Cleo", "stuck", "Task t3", "Quiet with unfinished work"],
      ["Bram", "working", "Task t2", undefined],
      ["Dara", "resting", undefined, undefined],
    ])
    expect(agentOf(app!, "Alma")).toMatchObject({ question: "q1", since: NOW - MINUTE, lastActive: NOW - 5 * MINUTE })
    expect(agentOf(app!, "Bram")).toMatchObject({ role: "Worker" })
    // An agent at work has no time of its own, so that the list stays the same from one read to the next.
    expect(agentOf(app!, "Bram").lastActive).toBeUndefined()
    expect(rows(site!)).toEqual([["Enzo", "resting", "#7 Fix the menu", undefined]])
  })

  test("leaves out archived sessions, gone folders and projects with nothing going on", async () => {
    const { read } = server(
      {
        ...board("app", { names: { ses_a: "Alma", ses_old: "Otto" }, folders: "/work/app", tasks: [task("t1", "ses_a"), task("t2", "ses_old")], questions: [question("q1", "ses_old"), question("q2", "ses_deleted")] }),
        ...board("quiet", { names: { ses_q: "Quinn" }, folders: "/work/quiet" }),
        ...board("gone", { names: { ses_g: "Greta" }, folders: "/work/gone", tasks: [task("t1", "ses_g")] }),
        ...board("empty", { names: {}, folders: "/work/empty" }),
      },
      [session("app", "ses_a"), session("app", "ses_old", 5 * MINUTE, { archived: NOW }), session("quiet", "ses_q", 3 * HOUR), session("gone", "ses_g")],
      { exists: (directory) => directory !== "/work/gone" },
    )
    const answer = await read()
    expect(answer.known).toBe(4)
    expect(answer.projects.map((project) => [project.name, project.questions, project.agents.map((agent) => agent.name)])).toEqual([["app", 0, ["Alma"]]])
  })

  test("asks for a session the list no longer reaches only when its agent has something open", async () => {
    const { read, asked } = server(
      board("app", { names: { ses_a: "Alma", ses_b: "Bram", ses_c: "Cleo" }, tasks: [task("t1", "ses_b", "pending"), task("t2", "ses_c", "completed")], questions: [question("q1", "ses_a")] }),
      [session("app", "ses_a", 3 * DAY), session("app", "ses_b", 4 * DAY), session("app", "ses_c", 4 * DAY)],
      { list: async () => ({ data: [] }) },
    )
    const [app] = (await read()).projects
    expect(asked.toSorted()).toEqual(["ses_a", "ses_b"])
    expect(app!.directory).toBe("/work/app")
    expect(app!.agents.map((agent) => [agent.name, agent.state])).toEqual([
      ["Alma", "waiting"],
      ["Bram", "resting"],
    ])
  })

  test("reads the sessions page by page back to a day ago", async () => {
    const names = Object.fromEntries(Array.from({ length: 450 }, (_, i) => [`ses_${i}`, `Agent ${i}`]))
    const sessions = Array.from({ length: 450 }, (_, i) => session("app", `ses_${i}`, i < 300 ? MINUTE + i : 2 * DAY + i))
    const cursors: (string | undefined)[] = []
    const made = server(board("app", { names }), sessions)
    const list = made.sources.list
    made.sources.list = (input) => (cursors.push(input.cursor), list(input))
    const [app] = (await made.read()).projects
    expect(cursors).toEqual([undefined, "200"])
    expect(app!.agents).toHaveLength(300)
  })

  test("one project that cannot be read does not empty the list", async () => {
    const { read } = server(
      {
        ...board("app", { names: { ses_a: "Alma" }, folders: "/work/app", tasks: [task("t1", "ses_a")] }),
        ...board("broken", { names: { ses_b: "Bram" }, folders: "/work/broken", questions: { not: "a list" } }),
      },
      [session("app", "ses_a"), session("broken", "ses_b")],
    )
    const answer = await read()
    expect(answer.projects.map((project) => [project.name, project.agents.length, !!project.error])).toEqual([
      ["app", 1, false],
      ["broken", 0, true],
    ])
  })

  test("a goal that waits for a plan approval or a decision is its coordinator's to ask", async () => {
    const goals = [goal({ status: "awaiting_approval", asks: { q1: { what: "plan", version: 1 } } }), goal({ id: "g2", title: "Old", status: "done", steps: [{ ask: "Accept?" }] })]
    const decide = [goal({ coordinator: "ses_gone", sessions: ["ses_gone", "ses_w"], steps: [{ ask: "Three reviews asked for changes." }] }), goal({ id: "g2", status: "paused", limited: true, coordinator: "ses_lead2" })]
    const { read } = server(
      {
        ...board("app", { names: { ses_lead: "Cora" }, goals, questions: [question("q1", "ses_lead")] }),
        ...board("site", { names: { ses_w: "Wren", ses_lead2: "Lior" }, goals: decide }),
      },
      [session("app", "ses_lead"), session("site", "ses_w"), session("site", "ses_lead2")],
    )
    const [app, site] = (await read()).projects
    expect([app!.questions, app!.plans, app!.decisions]).toEqual([0, 1, 0])
    expect(app!.agents).toMatchObject([{ name: "Cora", state: "waiting", goal: "g1", note: "Plan to approve: Parse config" }])
    expect(app!.agents[0]!.question).toBeUndefined()
    expect([site!.plans, site!.decisions]).toEqual([0, 2])
    expect(site!.agents.map((agent) => [agent.name, agent.goal])).toEqual([
      ["Lior", "g2"],
      ["Wren", "g1"],
    ])
  })

  test("a task or a PR that waits for the human needs them too", async () => {
    const { read } = server(
      board("app", {
        names: { ses_a: "Alma", ses_b: "Bram" },
        tasks: [task("t1", "ses_a", "waiting_human")],
        board: { entries: [{ url: "https://github.com/o/r/pull/7", pr: 7, task: "x", title: "Fix the menu", state: "waiting_human", note: "Needs a token", sessionID: "ses_b", updatedAt: NOW }] },
      }),
      [session("app", "ses_a"), session("app", "ses_b")],
    )
    const [app] = (await read()).projects
    expect(app!.agents.map((agent) => [agent.name, agent.state, agent.note])).toEqual([
      ["Alma", "waiting", "Task t1"],
      ["Bram", "waiting", "Needs a token"],
    ])
  })

  test("a running command and a subagent are work, and a quiet flag yields to them", async () => {
    const { read } = server(
      board("app", { names: { ses_a: "Alma", ses_b: "Bram" }, tasks: [task("t1", "ses_a"), task("t2", "ses_b")] }),
      [session("app", "ses_a"), session("app", "ses_b")],
      {
        jobs: () => [{ sessionID: "ses_a", state: "running", weight: "light" }],
        helpers: async (id) => (id === "ses_b" ? 1 : 0),
        stuck: () => ({ ses_a: { kind: "quiet", reason: "Quiet", since: 1, key: "k" } }),
      },
    )
    const [app] = (await read()).projects
    expect(app!.agents.map((agent) => agent.state)).toEqual(["working", "working"])
  })

  test("two projects with one folder name are told apart", async () => {
    const { read } = server(
      {
        ...board("one", { names: { ses_a: "Alma" }, folders: "/home/x/app" }),
        ...board("two", { names: { ses_b: "Bram" }, folders: "C:\\work\\app" }),
      },
      [session("one", "ses_a"), session("two", "ses_b")],
    )
    expect((await read()).projects.map((project) => project.name)).toEqual(["work/app", "x/app"])
  })

  test("reading writes nothing", async () => {
    const { read, storage } = server(board("app", { names: { ses_a: "Alma" }, tasks: [task("t1", "ses_a")], questions: [question("q1", "ses_a")] }), [session("app", "ses_a")])
    await read()
    expect(storage.written).toEqual([])
  })

  test("a board writes its own folder down once", async () => {
    const storage = memory()
    await rememberFolder(storage, "app", "/work/app")
    await rememberFolder(storage, "app", "/work/app")
    expect(storage.written).toEqual(["folders/app"])
    expect(storage.data.get("folders/app")).toBe("/work/app")
  })

  test("one read serves every board for a few seconds, and a failed one is not kept", async () => {
    let reads = 0
    const answer = async () => ({ known: ++reads, projects: [] })
    expect((await sharedRead(answer, 10_000)).known).toBe(1)
    expect((await sharedRead(answer, 12_000)).known).toBe(1)
    expect((await sharedRead(answer, 15_000)).known).toBe(2)
    await expect(sharedRead(async () => Promise.reject(new Error("no storage")), 20_000)).rejects.toThrow("no storage")
    expect((await sharedRead(answer, 20_001)).known).toBe(3)
  })

  test("the call sends the list once, then only its hash while nothing changes", async () => {
    const storage = memory(board("app", { names: { ses_a: "Alma" }, folders: import.meta.dir, tasks: [task("t1", "ses_a")], questions: [question("q1", "ses_a")] }))
    const now = Date.now()
    const row = { id: "ses_a", projectID: "app", time: { created: now, updated: now, busy: now - 2000, idle: now - 1000 }, location: { directory: import.meta.dir } }
    const { projects } = projectHandlers({ storage, session: { list: async () => ({ data: [row] }), get: async () => row } }, { history: () => ({ jobs: [] }) })
    const first = await projects({})
    expect(first.data!.projects[0]!.agents[0]).toMatchObject({ name: "Alma", state: "waiting" })
    expect(await projects({ have: first.hash })).toEqual({ hash: first.hash })

    // The strict schema names everything that is sent.
    const schema = (TheBoard.methods.projects.output as any).properties.data.properties.projects.items
    const known = (value: object, properties: object) => Object.keys(value).filter((key) => !(key in properties))
    for (const project of first.data!.projects) {
      expect(known(project, schema.properties)).toEqual([])
      for (const agent of project.agents) expect(known(agent, schema.properties.agents.items.properties)).toEqual([])
    }
  })
})
