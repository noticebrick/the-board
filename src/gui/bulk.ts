import { holding, KINDS, otherPulls, rowButtons, type ActionKind } from "../action-text.js"
import { isActive, type AgentInfo } from "../agents.js"
import type { GoalView } from "../goals.js"
import { buildRoadmap, outline } from "../roadmap.js"
import { canArchive, TASK_STATUSES, type Task, type TaskTone } from "../tasks.js"
import type { Question } from "../questions.js"
import { shownStops } from "../resume-text.js"
import type { Draft } from "./compose.js"
import type { Extras } from "./extras.js"
import type { Feed } from "./feed.js"
import { count } from "./format.js"
import { entryTarget, issueTarget, pullOf, pullTarget, workFor, type Target } from "./items.js"
import type { MenuPlace, Menus } from "./menu.js"
import { answerOf, openQuestions, type Tab } from "./view.js"

/** What can be done with the picked rows. `amount`: how many of them it is for. */
export type BulkAction = { id: string; label: string; icon: IconName; amount: number; danger?: boolean }
export type SelectionState = {
  /** The tab has rows to pick. */
  offered: boolean
  /** The picked rows, or undefined while none are being picked. */
  keys?: ReadonlySet<string>
  /** Every row that can be picked is. */
  all?: boolean
  actions: BulkAction[]
  /** How far a change of several rows is. */
  sending?: { done: number; total: number }
}
export type SelectActions = {
  /** Starts picking, with this row if one is given. */
  start(key?: string): void
  toggle(key: string): void
  /** Picks every row, or none when all are. */
  all(): void
  stop(): void
  run(id: string, place: MenuPlace): void
  /** What did not fit beside the count. */
  more(ids: string[], place: MenuPlace): void
}

type Row =
  | { key: string; on: "question"; question: Question }
  | { key: string; on: "goal"; goal: GoalView }
  | { key: string; on: "task"; task: Task }
  | { key: string; on: "item"; target: Target }
  | { key: string; on: "agent"; agent: AgentInfo }
  | { key: string; on: "job"; job: { id: string; description: string; ended: boolean } }

type Work = Omit<BulkAction, "amount"> & { rows: Row[]; run(place: MenuPlace): Promise<void> }

type Host = {
  data(feed: Feed): Extras
  menus: Menus
  tab(feed: Feed): Tab
  /** What the roadmap shows now. */
  roadmap(): { toggled: ReadonlySet<string>; filter?: TaskTone; archived: boolean }
  /** The finished goals are listed. */
  goalsOver(feed: Feed): boolean
  /** The agents of every project are listed, which are not this board's to change. */
  everywhere(): boolean
  compose(draft: Draft): Promise<string | undefined>
  answered<T>(dialog: Promise<T>): Promise<T>
  reload(feed: Feed): Promise<void>
  changed(): void
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const statusItems = (current?: Task["status"]): MenuEntry[] => TASK_STATUSES.map((status) => ({ id: `status:${status.id}`, title: status.label, checked: status.id === current }))

/** The tasks a task can be put under: any but itself and what is below it. */
export const parentsFor = (all: Task[], moved: Task[]) => {
  const inside = new Set(moved.map((task) => task.id))
  for (const { task } of buildRoadmap(all)) if (task.parent && inside.has(task.parent)) inside.add(task.id)
  return all.filter((task) => !task.archived && !inside.has(task.id))
}

const over = (goal: GoalView) => goal.status === "done" || goal.status === "cancelled"

/** Picking several rows of a tab, and what is done to them together. */
export function createBulk(ctx: WindowContext, host: Host) {
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const System = ctx.GetService("System")
  let picking: { feed: Feed; tab: Tab; keys: ReadonlySet<string> } | undefined
  let sending: { done: number; total: number } | undefined

  const rowsOf = (feed: Feed): Row[] => {
    const snapshot = feed.snapshot()
    const { items, goals } = host.data(feed)
    const tab = host.tab(feed)
    if (tab === "questions") return openQuestions(snapshot).map((question) => ({ key: `question:${question.id}`, on: "question", question }))
    if (tab === "goals") return (goals ?? []).filter((goal) => !over(goal) || host.goalsOver(feed)).map((goal) => ({ key: `goal:${goal.id}`, on: "goal", goal }))
    if (tab === "roadmap") {
      const { toggled, filter, archived } = host.roadmap()
      const shown = outline(snapshot.tasks, toggled, filter).flatMap((row) => (row.kind === "task" ? [row.task] : []))
      const put = archived && !filter ? snapshot.tasks.filter((task) => task.archived) : []
      return [...shown, ...put].map((task) => ({ key: `task:${task.id}`, on: "task", task }))
    }
    if (tab === "prs")
      return [
        ...snapshot.entries.map((entry): Row => {
          const item = pullOf(items, entry)
          return { key: `pr:${entry.url}`, on: "item", target: item ? pullTarget(item, entry) : entryTarget(entry) }
        }),
        ...otherPulls(items, snapshot.entries).map((item): Row => ({ key: `other:${item.number}`, on: "item", target: pullTarget(item) })),
      ]
    if (tab === "issues") return (items?.issues ?? []).map((item) => ({ key: `issue:${item.number}`, on: "item", target: issueTarget(item) }))
    if (tab === "agents") return host.everywhere() ? [] : snapshot.agents.map((agent) => ({ key: `agent-row:${agent.sessionID}`, on: "agent", agent }))
    if (tab === "queue") return [...snapshot.queue.jobs.map((job) => ({ job, ended: false })), ...snapshot.queue.recent.map((job) => ({ job, ended: true }))].map(({ job, ended }) => ({ key: `job:${job.id}`, on: "job", job: { id: job.id, description: job.description, ended } }))
    return []
  }

  const current = (feed: Feed) => (picking?.feed === feed && picking.tab === host.tab(feed) ? picking : undefined)

  /** Does one thing to each row in turn. What fails stays picked, and says why. */
  const each = async <T extends Row>(feed: Feed, rows: T[], words: { done: string; one: string; many?: string; failed: string }, call: (row: T) => Promise<unknown>) => {
    if (sending || !rows.length) return
    sending = { done: 0, total: rows.length }
    host.changed()
    const failed: { key: string; why: string }[] = []
    for (const row of rows) {
      try {
        await call(row)
      } catch (error) {
        failed.push({ key: row.key, why: `${nameOf(row)}: ${reason(error)}` })
      }
      sending = { done: sending.done + 1, total: rows.length }
      host.changed()
    }
    const went = rows.length - failed.length
    if (failed.length) Toast.Error(went ? `${words.done} ${went} of ${count(rows.length, words.one, words.many)}` : words.failed, failed.slice(0, 3).map((item) => item.why).concat(failed.length > 3 ? [`${failed.length - 3} more`] : []).join("\n"))
    else Toast.Success(`${words.done} ${count(went, words.one, words.many)}`)
    picking = failed.length && picking?.feed === feed ? { ...picking, keys: new Set(failed.map((item) => item.key)) } : undefined
    await host.reload(feed)
    sending = undefined
    host.changed()
  }
  const nameOf = (row: Row) =>
    row.on === "item" ? `#${row.target.number}` : row.on === "task" ? row.task.title : row.on === "agent" ? row.agent.name : row.on === "job" ? row.job.description : row.on === "goal" ? row.goal.title : row.question.question
  const sure = (title: string, confirmLabel: string, body?: string, destructive = true) => host.answered(Dialog.ConfirmAsync({ title, body, confirmLabel, destructive }))

  const forQuestions = (feed: Feed, rows: Extract<Row, { on: "question" }>[]): Work[] => {
    const answer = (question: Question) => answerOf(question, undefined, "")
    const ready = rows.filter(({ question }) => answer(question) !== undefined)
    return [
      { id: "recommended", label: "Answer as recommended", icon: "circle-check", rows: ready, run: () => each(feed, ready, { done: "Answered", one: "question", failed: "Could not send the answers" }, ({ question }) => feed.run("answer", { id: question.id, answer: answer(question) })) },
      {
        id: "dismiss",
        label: "Dismiss",
        icon: "circle-x",
        danger: true,
        rows,
        run: async () => {
          if (await sure(`Dismiss ${count(rows.length, "question")}?`, "Dismiss", "The agents are told to decide without you.")) await each(feed, rows, { done: "Dismissed", one: "question", failed: "Could not dismiss the questions" }, ({ question }) => feed.run("dismiss", { id: question.id }))
        },
      },
    ]
  }

  const forGoals = (feed: Feed, rows: Extract<Row, { on: "goal" }>[]): Work[] => {
    const open = rows.filter(({ goal }) => !over(goal))
    const running = open.filter(({ goal }) => goal.status === "running" || goal.status === "planning")
    const paused = open.filter(({ goal }) => goal.status === "paused")
    const pause = (to: boolean) => ({ goal }: { goal: GoalView }) => feed.run("pauseGoal", { id: goal.id, paused: to })
    return [
      { id: "pause", label: "Pause", icon: "clock", rows: running, run: () => each(feed, running, { done: "Paused", one: "goal", failed: "Could not pause the goals" }, pause(true)) },
      { id: "resume", label: "Resume", icon: "refresh", rows: paused, run: () => each(feed, paused, { done: "Resumed", one: "goal", failed: "Could not resume the goals" }, pause(false)) },
      {
        id: "cancel",
        label: "Cancel goals",
        icon: "circle-x",
        danger: true,
        rows: open,
        run: async () => {
          if (await sure(`Cancel ${count(open.length, "goal")}?`, "Cancel goals", "The steps that are not done are dropped.")) await each(feed, open, { done: "Cancelled", one: "goal", failed: "Could not cancel the goals" }, ({ goal }) => feed.run("cancelGoal", { id: goal.id }))
        },
      },
    ]
  }

  const forTasks = (feed: Feed, rows: Extract<Row, { on: "task" }>[]): Work[] => {
    const all = feed.snapshot().tasks
    const parents = new Map(all.map((task) => [task.id, task.parent]))
    /** Without those that go along with a picked task above them. */
    const roots = (list: typeof rows) => {
      const ids = new Set(list.map(({ task }) => task.id))
      const under = (id: string | null | undefined): boolean => !!id && (ids.has(id) || under(parents.get(id)))
      return list.filter(({ task }) => !under(task.parent))
    }
    const open = rows.filter(({ task }) => !task.archived)
    const archivable = roots(rows.filter(({ task }) => canArchive(all, task)))
    const archived = roots(rows.filter(({ task }) => task.archived))
    const tops = roots(rows)
    return [
      {
        id: "status",
        label: "Set status",
        icon: "checklist",
        rows: open,
        run: async (place) => {
          const choice = await host.menus.open(place, { minWidth: 160, items: statusItems() })
          const status = TASK_STATUSES.find((item) => `status:${item.id}` === choice)
          if (status) await each(feed, open, { done: `Set to ${status.label}:`, one: "task", failed: "Could not change the tasks" }, ({ task }) => feed.run("saveTask", { id: task.id, status: status.id }))
        },
      },
      { id: "archive", label: "Archive", icon: "archive", rows: archivable, run: () => each(feed, archivable, { done: "Archived", one: "task", failed: "Could not archive the tasks" }, ({ task }) => feed.run("archive", { id: task.id })) },
      { id: "restore", label: "Restore", icon: "refresh", rows: archived, run: () => each(feed, archived, { done: "Restored", one: "task", failed: "Could not restore the tasks" }, ({ task }) => feed.run("unarchive", { id: task.id })) },
      {
        id: "move",
        label: "Move under",
        icon: "chevron-right",
        rows: open,
        run: async () => {
          const moved = roots(open)
          const options = [{ value: "", label: "Top level" }, ...parentsFor(all, moved.map(({ task }) => task)).map((task) => ({ value: task.id, label: task.title }))]
          const parent = await host.answered(Dialog.SelectAsync({ title: `Move ${count(moved.length, "task")} under`, options }))
          if (typeof parent === "string") await each(feed, moved, { done: "Moved", one: "task", failed: "Could not move the tasks" }, ({ task }) => feed.run("saveTask", { id: task.id, parent }))
        },
      },
      { id: "copy", label: "Copy titles", icon: "copy", rows, run: async () => copy(rows.map(({ task }) => task.title), "title") },
      {
        id: "delete",
        label: "Delete",
        icon: "trash",
        danger: true,
        rows,
        run: async () => {
          if (await sure(`Delete ${count(rows.length, "task")}?`, "Delete tasks", "Their subtasks go with them. PRs stay open on their host.")) await each(feed, tops, { done: "Deleted", one: "task", failed: "Could not delete the tasks" }, ({ task }) => feed.run("deleteTask", { id: task.id }))
        },
      },
    ]
  }

  const copy = (lines: string[], one: string) => {
    System.CopyText(lines.join("\n"))
    Toast.Success(`Copied ${count(lines.length, one)}`)
  }

  const forItems = (feed: Feed, rows: Extract<Row, { on: "item" }>[]): Work[] => {
    const { acts } = host.data(feed)
    const issues = rows[0]?.target.on === "issue"
    const one = issues ? "issue" : "PR"
    // Only what is open on the project's own repository is the board's to change.
    const ours = acts ? rows.filter(({ target }) => !!target.item) : []
    const start = (kind: ActionKind): Work => {
      const fit = ours.filter(({ target }) => {
        const { main, more } = rowButtons(target.on, workFor(acts, target.url), target.head, target.entry?.state)
        return main === kind || more.includes(kind)
      })
      return {
        id: kind,
        label: KINDS[kind].label,
        icon: kind === "investigate" ? "magnifying-glass" : kind === "review" ? "review" : "pencil-line",
        rows: fit,
        run: async () => {
          if (!(await sure(`${KINDS[kind].label} ${count(fit.length, one)}?`, KINDS[kind].label, `An agent starts on each ${one}.`, false))) return
          await each(feed, fit, { done: "Started on", one, failed: "Could not start the agents" }, ({ target }) => {
            const role = acts!.roles.find((item) => item.kind === kind)?.standard
            return feed.run("startAction", { kind, number: target.number, ...(role ? { role } : {}), ...(kind === "implement" ? {} : { post: acts!.post[kind] ?? false }) })
          })
        },
      }
    }
    const holds = issues ? [] : ours.filter(({ target }) => !!holding(acts, target.url).offer)
    const held = holds.filter(({ target }) => holding(acts, target.url).held)
    const free = holds.filter(({ target }) => !holding(acts, target.url).held)
    const hold = (to: boolean) => ({ target }: { target: Target }) => feed.run("holdPr", { url: target.url, held: to }, 60)
    const listed = rows.filter(({ target }) => !!target.entry)
    return [
      ...(issues ? [start("implement"), start("investigate")] : [start("review"), start("fix")]),
      {
        id: "comment",
        label: "Comment",
        icon: "comment",
        rows: ours,
        run: async () => {
          const body = await host.compose({ title: `Comment on ${count(ours.length, one)}`, placeholder: "Comment", label: "Comment", confirm: "Comment" })
          if (body) await each(feed, ours, { done: "Commented on", one, failed: "Could not comment" }, ({ target }) => feed.run("commentItem", { on: target.on, number: target.number, body }, 60))
        },
      },
      { id: "hold", label: "Hold", icon: "stop", rows: free, run: () => each(feed, free, { done: "On hold:", one, failed: "Could not hold the PRs" }, hold(true)) },
      { id: "release", label: "Release", icon: "circle-check", rows: held, run: () => each(feed, held, { done: "Released", one, failed: "Could not release the PRs" }, hold(false)) },
      { id: "copy", label: "Copy links", icon: "copy", rows, run: async () => copy(rows.map(({ target }) => target.url), "link") },
      {
        id: "remove",
        label: "Remove from board",
        icon: "trash",
        rows: listed,
        run: async () => {
          if (await sure(`Remove ${count(listed.length, one)} from the board?`, "Remove", "They stay open on their host.")) await each(feed, listed, { done: "Removed", one, failed: "Could not remove the PRs" }, ({ target }) => feed.run("remove", { url: target.url }))
        },
      },
      {
        id: "close",
        label: "Close",
        icon: "circle-x",
        danger: true,
        rows: ours,
        run: async () => {
          const typed = await host.answered(Dialog.PromptAsync({ title: `Close ${count(ours.length, one)}?`, body: "Add a comment to say why, or leave it empty.", placeholder: "Comment", confirmLabel: `Close ${count(ours.length, one)}` }))
          if (typeof typed !== "string") return
          const comment = typed.trim()
          await each(feed, ours, { done: "Closed", one, failed: `Could not close the ${one}s` }, ({ target }) => feed.run("closeItem", { on: target.on, number: target.number, ...(comment ? { comment } : {}) }, 60))
        },
      },
    ]
  }

  const forAgents = (feed: Feed, rows: Extract<Row, { on: "agent" }>[]): Work[] => {
    const busy = rows.filter(({ agent }) => agent.busy)
    const failed = rows.filter(({ agent }) => stoppedIn(agent).length)
    const quiet = rows.filter(({ agent }) => canPutAway(feed, agent))
    return [
      {
        id: "message",
        label: "Message",
        icon: "pencil-line",
        rows,
        run: async () => {
          const text = await host.compose({ title: `Message ${count(rows.length, "agent")}`, hint: "Each of them gets it. Those that are idle start working on it at once.", placeholder: "What should they do?", label: "Message", confirm: "Send" })
          if (text) await each(feed, rows, { done: "Sent to", one: "agent", failed: "Could not send the message" }, ({ agent }) => feed.run("messageAgent", { sessionID: agent.sessionID, text }))
        },
      },
      {
        id: "resume",
        label: "Try now",
        icon: "refresh",
        rows: failed,
        run: () =>
          each(feed, failed, { done: "Continuing", one: "agent", failed: "Could not continue the agents" }, async ({ agent }) => {
            for (const sessionID of stoppedIn(agent)) await feed.run("resumeAgent", { sessionID, action: "now" })
          }),
      },
      { id: "archive", label: "Archive", icon: "archive", rows: quiet, run: () => each(feed, quiet, { done: "Archived", one: "agent", failed: "Could not archive the agents" }, ({ agent }) => feed.run("archiveAgent", { sessionID: agent.sessionID })) },
      {
        id: "stop",
        label: "Stop",
        icon: "stop",
        danger: true,
        rows: busy,
        run: async () => {
          if (await sure(`Stop ${count(busy.length, "agent")}?`, "Stop agents", busy.map(({ agent }) => agent.name).join(", "))) await each(feed, busy, { done: "Stopped", one: "agent", failed: "Could not stop the agents" }, ({ agent }) => feed.run("stopAgent", { sessionID: agent.sessionID }))
        },
      },
    ]
  }

  const forJobs = (feed: Feed, rows: Extract<Row, { on: "job" }>[]): Work[] => {
    const ended = rows.filter(({ job }) => job.ended)
    const live = rows.filter(({ job }) => !job.ended)
    return [
      { id: "again", label: "Run again", icon: "refresh", rows: ended, run: () => each(feed, ended, { done: "Queued", one: "command", failed: "Could not run the commands again" }, ({ job }) => feed.run("rerunJob", { id: job.id })) },
      {
        id: "cancel",
        label: "Cancel commands",
        icon: "circle-x",
        danger: true,
        rows: live,
        run: async () => {
          if (await sure(`Cancel ${count(live.length, "command")}?`, "Cancel commands")) await each(feed, live, { done: "Cancelled", one: "command", failed: "Could not cancel the commands" }, ({ job }) => feed.run("cancelJob", { id: job.id }))
        },
      },
    ]
  }

  const workOf = (feed: Feed, rows: Row[]): Work[] => {
    const of = <K extends Row["on"]>(on: K) => rows.filter((row): row is Extract<Row, { on: K }> => row.on === on)
    if (!rows.length) return []
    const list = { question: () => forQuestions(feed, of("question")), goal: () => forGoals(feed, of("goal")), task: () => forTasks(feed, of("task")), item: () => forItems(feed, of("item")), agent: () => forAgents(feed, of("agent")), job: () => forJobs(feed, of("job")) }[rows[0]!.on]()
    return list.filter((work) => work.rows.length)
  }
  const picked = (feed: Feed) => {
    const mine = current(feed)
    return mine ? rowsOf(feed).filter((row) => mine.keys.has(row.key)) : []
  }
  const set = (feed: Feed, keys: Iterable<string>) => {
    if (sending) return
    picking = { feed, tab: host.tab(feed), keys: new Set(keys) }
    host.changed()
  }

  const actions = (feed: Feed): SelectActions => ({
    start: (key) => set(feed, key ? [key] : []),
    toggle(key) {
      const keys = new Set(current(feed)?.keys)
      if (!keys.delete(key)) keys.add(key)
      set(feed, keys)
    },
    all() {
      const rows = rowsOf(feed)
      set(feed, picked(feed).length === rows.length ? [] : rows.map((row) => row.key))
    },
    stop() {
      if (sending) return
      picking = undefined
      host.changed()
    },
    run: (id, place) => void workOf(feed, picked(feed)).find((work) => work.id === id)?.run(place),
    async more(ids, place) {
      const work = workOf(feed, picked(feed)).filter((item) => ids.includes(item.id))
      const calm = work.filter((item) => !item.danger)
      const harsh = work.filter((item) => item.danger)
      const entry = (item: Work): MenuEntry => ({ id: item.id, title: item.label, icon: item.icon, danger: item.danger, detail: String(item.rows.length) })
      const choice = await host.menus.open(place, { minWidth: 200, items: [...calm.map(entry), ...(calm.length && harsh.length ? [{ kind: "separator" as const }] : []), ...harsh.map(entry)] })
      await work.find((item) => item.id === choice)?.run(place)
    },
  })

  return {
    actions,
    state(feed: Feed): SelectionState {
      const rows = rowsOf(feed)
      const mine = current(feed)
      if (!mine) return { offered: rows.length > 0, actions: [] }
      const chosen = rows.filter((row) => mine.keys.has(row.key))
      return {
        offered: true,
        keys: new Set(chosen.map((row) => row.key)),
        all: rows.length > 0 && chosen.length === rows.length,
        actions: workOf(feed, chosen).map(({ id, label, icon, danger, rows: on }) => ({ id, label, icon, danger, amount: on.length })),
        sending,
      }
    },
  }
}

/** The agent and its subagents that an error stopped. */
export const stoppedIn = (agent: AgentInfo) => shownStops(agent).filter((row) => row.state === "stopped").map((row) => row.sessionID)
/** An agent that does nothing, waits for no answer and has no command left in the queue. */
export const canPutAway = (feed: Feed, agent: AgentInfo) => !isActive(agent) && !openQuestions(feed.snapshot()).some((question) => question.sessionID === agent.sessionID) && !feed.snapshot().queue.jobs.some((job) => job.sessionID === agent.sessionID)
