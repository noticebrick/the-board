import { lastSeen } from "../agents.js"
import type { ProjectAgent, ProjectBoard, Projects } from "../projects.js"
import { failureOfError, type Feed } from "./feed.js"
import { ago, count, dots } from "./format.js"
import { fitted, type Kit } from "./goals.js"

/** A server without the list is asked again this often: its plugin may have been updated. */
const MISSING_MS = 60_000

type Held = { data?: Projects; problem?: string; missing?: boolean }

/** `all`: the Agents tab shows every project of the server. */
export type ProjectsState = Held & { all: boolean }

export type ProjectsActions = {
  scope(all: boolean): void
  agent(project: ProjectBoard, agent: ProjectAgent): void
}

/** The agents of every project, kept per server: any of its boards answers with the same list. */
export function createProjects(now: () => number, onChange: () => void) {
  const held = new Map<string, Held & { hash?: string; asked: number; reading?: Promise<void> }>()
  const of = (server: string) => {
    let mine = held.get(server)
    if (!mine) held.set(server, (mine = { asked: -Infinity }))
    return mine
  }

  const read = async (feed: Feed) => {
    const mine = of(feed.server)
    if (mine.missing && now() - mine.asked < MISSING_MS) return
    mine.asked = now()
    const before = JSON.stringify([mine.hash, mine.problem, mine.missing])
    try {
      const answer = await feed.run<{ hash?: string; data?: Projects }>("projects", mine.hash ? { have: mine.hash } : {})
      mine.problem = undefined
      mine.missing = false
      if (answer.data) {
        mine.data = answer.data
        mine.hash = answer.hash
      }
    } catch (error) {
      const failure = failureOfError(error)
      if (failure === "no-method") {
        mine.missing = true
        mine.data = mine.hash = mine.problem = undefined
      } else if (failure === "error") mine.problem = (error as Error).message
    }
    if (JSON.stringify([mine.hash, mine.problem, mine.missing]) !== before) onChange()
  }

  return {
    of: (server: string): Held => of(server),
    /** One request at a time, so that an older answer cannot arrive last. */
    load: (feed: Feed) => {
      const mine = of(feed.server)
      return (mine.reading ??= read(feed).finally(() => (mine.reading = undefined)))
    },
  }
}

/** A server that is older, or has one project, gets no switch. */
const offered = (state: ProjectsState) => !state.missing && (state.data ? state.data.known > 1 : state.all)

export const showsAll = (state: ProjectsState) => state.all && offered(state)

const needsYou = (data: Projects | undefined) =>
  (data?.projects ?? []).flatMap((project) => project.agents.filter((agent) => agent.state === "waiting").map((agent) => ({ project, agent }))).sort((a, b) => (a.agent.since ?? 0) - (b.agent.since ?? 0))

export function drawScope(kit: Kit, view: View, state: ProjectsState, act: ProjectsActions): UiNode | null {
  if (!offered(state)) return null
  const waiting = needsYou(state.data).length
  return kit.ui.segmented({
    key: "scope-switch",
    showLabels: true,
    label: "Agents shown",
    value: state.all ? "all" : "this",
    items: [
      { id: "this", label: "This project" },
      { id: "all", label: waiting ? `All projects ${waiting}` : "All projects" },
    ],
    onChange: view.Handler((event) => act.scope(event.value === "all")),
  })
}

const stateWords = (state: ProjectAgent["state"]): [string, Color] =>
  state === "waiting" ? ["Needs you", "status-warning"] : state === "stuck" ? ["Looks stuck", "status-warning"] : state === "working" ? ["Working", "accent"] : ["Idle", "icon-weak"]

export function drawProjects(kit: Kit, state: ProjectsState, act: ProjectsActions, retry: () => void): UiNode[] {
  const { ui, now, on, title, muted, small, pressable, listRow, listHeading, message, chip, roleMark } = kit
  const fit = (content: string) => fitted(content, kit.narrow ? 28 : 40)
  const { data } = state
  if (!data)
    return [
      state.problem
        ? message("circle-exclamation", "The projects did not load", state.problem, ui.button({ key: "retry", text: "Try again", size: "small", variant: "neutral", onPress: on(retry) }))
        : ui.col({ w: "full", center: true, py: 48 }, [ui.loader({ size: 16 })]),
    ]

  const row = (project: ProjectBoard, agent: ProjectAgent, lines: (UiNode | null)[]) =>
    listRow(
      { key: `project-agent:${project.id}:${agent.sessionID}`, ...pressable(`${agent.name}, ${project.name}`, () => act.agent(project, agent)) },
      roleMark(agent.role),
      [title(agent.name, { weight: "medium", color: "text-strong" }), ...lines],
      [chip(`state:${project.id}:${agent.sessionID}`, ...stateWords(agent.state), {})],
    )

  const waiting = needsYou(data)
  const needs = waiting.length
    ? [
        listHeading("Needs you", waiting.length, { key: "needs-you" }, ui.box({ w: 6, h: 6, radius: 3, fill: "status-warning" })),
        ...waiting.map(({ project, agent }) =>
          row(project, agent, [
            agent.note ? muted(fit(agent.note), { maxLines: 3, color: "text-chrome" }) : null,
            small(dots(fit(project.name), agent.role, agent.since !== undefined && ago(agent.since, now))),
          ]),
        ),
      ]
    : []

  const summary = (project: ProjectBoard) => {
    const working = project.agents.filter((agent) => agent.state === "working").length
    return dots(
      working > 0 && `${working} working`,
      project.questions > 0 && count(project.questions, "question"),
      project.plans > 0 && `${count(project.plans, "plan")} to approve`,
      project.decisions > 0 && `${count(project.decisions, "goal")} to decide`,
    )
  }

  const group = (project: ProjectBoard) =>
    ui.col({ key: `project:${project.id}`, w: "full" }, [
      ui.frame({ key: `project-head:${project.id}`, w: "full", direction: "col", gap: 2, px: 16, pt: 14, pb: 6, role: "heading", label: project.name, help: project.directory }, [
        title(fit(project.name), { weight: "medium", color: "text-strong" }),
        summary(project) ? small(summary(project)) : null,
        project.error ? small(fit(`This board could not be read: ${project.error}`), { color: "status-danger", maxLines: 3 }) : null,
      ]),
      ...project.agents
        .filter((agent) => agent.state !== "waiting")
        .map((agent) => {
          const seen = agent.state === "working" ? "working now" : lastSeen({ busy: false, running: 0, lastActive: agent.lastActive ?? null }, now)
          return row(project, agent, [
            small(dots(agent.role, seen)),
            agent.work ? small(fit(agent.work), { maxLines: 2, color: "text-muted" }) : null,
            agent.state === "stuck" ? small(fit(`Looks stuck: ${agent.note}`), { maxLines: 3, color: "status-warning" }) : null,
          ])
        }),
    ])

  if (data.projects.length === 0) return [message("brain", "Nothing going on", "Agents at work in your projects appear here")]
  return [...needs, ...data.projects.map(group)]
}
