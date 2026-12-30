import { existsSync } from "node:fs"
import { buildAgents, isActive, runningJobs, type AgentInfo, type SessionTimes } from "./agents.js"
import type { Goal } from "./goals.js"
import { globalState, type Storage } from "./json-store.js"
import { NameStore } from "./names.js"
import { QuestionStore } from "./questions.js"
import { stuckFlags } from "./recorder.js"
import { AgentLabelStore } from "./agent-labels.js"
import { AgentRoleStore } from "./roles.js"
import type { Stuck } from "./stuck.js"
import { BoardStore } from "./store.js"
import { workingSubagents } from "./subagents.js"
import { hashPart } from "./sync-server.js"
import { isClosed, TaskStore } from "./tasks.js"

/**
 * The agents of every project on the server. OpenCode keeps one storage per plugin, so a board is read straight from its keys:
 * only folders in use have a plugin instance to ask. Nothing of another project is written.
 */

export type AgentState = "waiting" | "stuck" | "working" | "resting"

export type ProjectAgent = {
  sessionID: string
  name: string
  role?: string
  state: AgentState
  /** What it works on: its first open task, else its first pull request. */
  work?: string
  /** What it needs from the human, or why it looks stuck. */
  note?: string
  /** Since when it has needed the human. */
  since?: number
  /** The open question it waits for. */
  question?: string
  /** The goal that waits for a plan approval or a decision. */
  goal?: string
  /** Left out while it works, so that the list is not new at every read. */
  lastActive?: number
  /** Its session's folder, when that is not the project's. */
  directory?: string
}

export type ProjectBoard = {
  id: string
  name: string
  directory: string
  agents: ProjectAgent[]
  questions: number
  plans: number
  decisions: number
  /** Why this board could not be read. */
  error?: string
}

/** `known` counts the projects the board has been used in, also the quiet ones that are not listed. */
export type Projects = { known: number; projects: ProjectBoard[] }

type Session = { id: string; projectID?: string; time?: SessionTimes; location?: { directory: string } }

export type ScanStorage = Storage & { scan(options: { prefix: string; after?: string }): Promise<{ entries: readonly { key: string; value: unknown }[]; next?: string }> }

export type ProjectSources = {
  storage: ScanStorage
  /** OpenCode's sessions of every project, the last changed first. */
  list(input: { limit: number; order?: "desc"; parentID?: null; cursor?: string }): Promise<{ data: Session[]; cursor?: { next?: string } }>
  /** Undefined for a session that is gone. */
  session(sessionID: string): Promise<Session | undefined>
  jobs(projectID: string): Parameters<typeof runningJobs>[0]
  helpers(sessionID: string): Promise<number>
  stuck(projectID: string): Record<string, Stuck>
  exists(directory: string): boolean
  now: number
}

/** A goal as the goal store keeps it, as far as this reads it. */
type StoredGoal = Goal & { limited?: boolean; asks?: Record<string, unknown>; sessions?: string[] }

const HOUR = 60 * 60_000
const PAGE = 200
const RANK: Record<AgentState, number> = { waiting: 0, stuck: 1, working: 2, resting: 3 }

/** The stored values of every project under one kind of key, by project. */
export async function everyProject(storage: ScanStorage, kind: string) {
  const prefix = `${kind}/`
  const found = new Map<string, unknown>()
  let after: string | undefined
  do {
    const page = await storage.scan({ prefix, ...(after ? { after } : {}) })
    for (const { key, value } of page.entries) found.set(key.slice(prefix.length), value)
    after = page.next
  } while (after)
  return found
}

/** Every session changed within a day, which is how long an agent with nothing open is listed. */
async function recentSessions({ list, now }: ProjectSources) {
  const found: Session[] = []
  let cursor: string | undefined
  for (let page = 0; page < 10; page++) {
    const answer = await list({ limit: PAGE, ...(cursor ? { cursor } : { order: "desc", parentID: null }) })
    found.push(...answer.data)
    cursor = answer.cursor?.next
    if (!cursor || answer.data.length < PAGE || (answer.data.at(-1)!.time?.updated ?? 0) < now - 24 * HOUR) break
  }
  return found
}

/** Each project's board writes down its own folder, which OpenCode tells only the plugin instance inside it. */
export async function rememberFolder(storage: Storage, projectID: string, directory: string) {
  if ((await storage.get(`folders/${projectID}`)) !== directory) await storage.set(`folders/${projectID}`, directory)
}

const goalsOf = async (storage: Storage, projectID: string) => {
  const stored = await storage.get(`goals/${projectID}`)
  return Array.isArray(stored) ? (stored as StoredGoal[]).filter((goal) => goal && typeof goal.id === "string" && Array.isArray(goal.steps)) : []
}

/** What a goal waits for the human to do, when it does. */
const owed = (goal: StoredGoal) => {
  if (goal.status === "done" || goal.status === "cancelled") return undefined
  if (goal.status === "awaiting_approval") return "plan" as const
  return (goal.status === "paused" && goal.limited) || goal.steps.some((step) => step.ask) ? ("decision" as const) : undefined
}

const workOf = (agent: AgentInfo | undefined) => {
  if (agent?.tasks[0]) return agent.tasks[0].title
  const pr = agent?.prs[0]
  return pr && `${pr.pr ? `#${pr.pr} ` : ""}${pr.title}`
}

type Want = Pick<ProjectAgent, "note" | "since" | "question" | "goal">

/** One project's row, or undefined when nothing is going on in it or its folder is gone. */
async function readProject(sources: ProjectSources, id: string, listed: Session[], recorded: string | undefined): Promise<Omit<ProjectBoard, "name"> | undefined> {
  const { storage, now } = sources
  const names = await new NameStore(storage, `names/${id}`).all()
  const [tasks, entries, asked, goals, roles, labels] = await Promise.all([
    new TaskStore(storage, `tasks/${id}`).list(),
    new BoardStore(storage, `board/${id}`).list(),
    new QuestionStore(storage, `questions/${id}`).list(),
    goalsOf(storage, id),
    new AgentRoleStore(storage, `agent-roles/${id}`).all(),
    new AgentLabelStore(storage, `agent-labels/${id}`).all(),
  ])
  const running = runningJobs(sources.jobs(id))
  const open = asked.filter((question) => question.status === "pending")
  const needy = goals.flatMap((goal) => {
    const what = owed(goal)
    return what ? [{ goal, what }] : []
  })

  // An agent with something open may not have changed for longer than the list goes back.
  const sessions = new Map(listed.map((session) => [session.id, session]))
  const owing = new Set([
    ...open.map((question) => question.sessionID),
    ...tasks.filter((task) => !task.archived && !isClosed(task)).map((task) => task.sessionID),
    ...entries.map((entry) => entry.sessionID),
    ...needy.flatMap(({ goal }) => [goal.coordinator, ...(goal.sessions ?? [])]),
    ...Object.keys(running),
  ])
  await Promise.all(
    [...owing].map(async (sessionID) => {
      if (!sessionID || !names[sessionID] || sessions.has(sessionID)) return
      const found = await sources.session(sessionID)
      if (found) sessions.set(sessionID, found)
    }),
  )

  const folder = recorded ?? [...sessions.values()].find((session) => !roles[session.id]?.copy)?.location?.directory
  if (!folder || !sources.exists(folder)) return undefined

  const helpers: Record<string, number> = {}
  await Promise.all([...sessions.keys()].filter((sessionID) => names[sessionID]).map(async (sessionID) => void (helpers[sessionID] = await sources.helpers(sessionID))))
  const built = buildAgents({
    names,
    tasks,
    entries,
    times: Object.fromEntries(Object.keys(names).map((sessionID) => [sessionID, sessions.get(sessionID)?.time ?? null])),
    running,
    helpers,
    roles: Object.fromEntries(Object.entries(roles).map(([sessionID, role]) => [sessionID, role.name])),
    now,
  })
  const agents = new Map(built.map((agent) => [agent.sessionID, agent]))
  // Archived and deleted sessions are left out, with what they asked.
  const present = (sessionID: string | null | undefined): sessionID is string => {
    if (!sessionID || !names[sessionID]) return false
    const session = sessions.get(sessionID)
    return agents.has(sessionID) || (!!session && !session.time?.archived)
  }

  const goalQuestions = new Set(goals.flatMap((goal) => Object.keys(goal.asks ?? {})))
  const questions = open.filter((question) => !goalQuestions.has(question.id) && present(question.sessionID)).sort((a, b) => a.askedAt - b.askedAt)
  const wants = new Map<string, Want>()
  const want = (sessionID: string | null | undefined, what: Want) => {
    if (present(sessionID) && !wants.has(sessionID)) wants.set(sessionID, what)
  }
  for (const question of questions) want(question.sessionID, { note: question.question, since: question.askedAt, question: question.id })
  for (const { goal, what } of needy)
    want([goal.coordinator, ...(goal.sessions ?? []).toReversed()].find(present), { note: `${what === "plan" ? "Plan to approve" : "Decide"}: ${goal.title}`, since: goal.updatedAt, goal: goal.id })
  for (const task of tasks) if (!task.archived && task.status === "waiting_human") want(task.sessionID, { note: task.title, since: task.updatedAt })
  for (const entry of entries) if (entry.state === "waiting_human") want(entry.sessionID, { note: entry.note || entry.title, since: entry.updatedAt })

  const flags = sources.stuck(id)
  let goingOn = questions.length > 0 || needy.length > 0
  const rows = [...new Set([...agents.keys(), ...wants.keys()])].map((sessionID): ProjectAgent => {
    const agent = agents.get(sessionID)
    const wanted = wants.get(sessionID)
    const flag = flags[sessionID]
    const atWork = !!agent && isActive(agent)
    const stuck = flag && !(flag.kind === "quiet" && atWork) ? flag : undefined
    const state: AgentState = wanted ? "waiting" : stuck ? "stuck" : atWork ? "working" : "resting"
    if (state !== "resting" || agent?.tasks.length || agent?.prs.length || now - (agent?.lastActive ?? 0) < HOUR) goingOn = true
    const work = workOf(agent)
    const role = roles[sessionID]?.name ?? labels[sessionID]
    const directory = sessions.get(sessionID)?.location?.directory
    return {
      sessionID,
      name: names[sessionID]!,
      ...(role ? { role } : {}),
      state,
      ...(work ? { work } : {}),
      ...(wanted ?? (stuck ? { note: stuck.reason } : {})),
      ...(!atWork && agent?.lastActive ? { lastActive: agent.lastActive } : {}),
      ...(directory && directory !== folder ? { directory } : {}),
    }
  })
  if (!goingOn) return undefined
  rows.sort((a, b) => RANK[a.state] - RANK[b.state] || (a.since ?? 0) - (b.since ?? 0) || (b.lastActive ?? 0) - (a.lastActive ?? 0) || a.name.localeCompare(b.name))
  return { id, directory: folder, agents: rows, questions: questions.length, plans: needy.filter((item) => item.what === "plan").length, decisions: needy.filter((item) => item.what === "decision").length }
}

/** The last part of each folder, with the one above it where two projects share it. */
function named(rows: Omit<ProjectBoard, "name">[]): ProjectBoard[] {
  const parts = rows.map((row) => row.directory.split(/[\\/]/).filter(Boolean))
  const last = parts.map((part) => part.at(-1) ?? "/")
  return rows
    .map((row, index) => ({ ...row, name: last.indexOf(last[index]!) === last.lastIndexOf(last[index]!) ? last[index]! : parts[index]!.slice(-2).join("/") }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.directory.localeCompare(b.directory))
}

export async function readProjects(sources: ProjectSources): Promise<Projects> {
  const [names, folders, sessions] = await Promise.all([everyProject(sources.storage, "names"), everyProject(sources.storage, "folders"), recentSessions(sources)])
  // Only a board that has named an agent has anything to list.
  const used = [...names].flatMap(([id, value]) => (value && typeof value === "object" && Object.keys(value).length ? [id] : []))
  const rows = await Promise.all(
    used.map(async (id) => {
      const listed = sessions.filter((session) => session.projectID === id)
      const folder = folders.get(id)
      const recorded = typeof folder === "string" ? folder : undefined
      try {
        return await readProject(sources, id, listed, recorded)
      } catch (error) {
        const directory = recorded ?? listed[0]?.location?.directory
        if (!directory || !sources.exists(directory)) return undefined
        return { id, directory, agents: [], questions: 0, plans: 0, decisions: 0, error: (error instanceof Error ? error.message : String(error)).slice(0, 200) }
      }
    }),
  )
  return { known: new Set([...used, ...folders.keys()]).size, projects: named(rows.filter((row) => !!row)) }
}

/** Every open board asks, so one read serves all of them for a few seconds, whichever plugin instance they reach. */
export function sharedRead(read: () => Promise<Projects>, now = Date.now(), ttlMs = 4000) {
  const held = globalState("projects", () => ({ at: 0, value: undefined as Promise<Projects> | undefined }))
  if (held.value && now - held.at < ttlMs) return held.value
  const value = read()
  held.at = now
  held.value = value
  value.catch(() => {
    if (held.value === value) held.value = undefined
  })
  return value
}

type ProjectsContext = {
  storage: ScanStorage
  session: {
    list(input: never): Promise<unknown>
    get(input: never): Promise<unknown>
  }
}

/** The `projects` method of the board, wired to the plugin instance that answers it. */
export function projectHandlers(ctx: ProjectsContext, queue: { history(projectID: string): { jobs: ReturnType<ProjectSources["jobs"]> } }) {
  const session = (sessionID: string) => (ctx.session.get({ sessionID } as never) as Promise<Session>).catch(() => undefined)
  const sources = (): ProjectSources => ({
    storage: ctx.storage,
    list: (input) => ctx.session.list(input as never) as ReturnType<ProjectSources["list"]>,
    session,
    jobs: (projectID) => queue.history(projectID).jobs,
    helpers: async (sessionID) => (await workingSubagents(sessionID, session)).length,
    stuck: stuckFlags,
    exists: existsSync,
    now: Date.now(),
  })
  return {
    projects: async (input: unknown) => {
      const data = await sharedRead(() => readProjects(sources()))
      const hash = hashPart(data)
      return (input as { have?: string }).have === hash ? { hash } : { hash, data }
    },
  }
}
