import { isActive, lastSeen } from "../agents.js"
import type { Snapshot } from "../board.js"
import type { Question } from "../questions.js"
import { buildRoadmap } from "../roadmap.js"
import type { Entry } from "../store.js"
import { countsOf, type Part } from "../sync.js"
import { TASK_STATUSES, type Task } from "../tasks.js"
import { formatAnswer } from "../view/answer.js"
import type { Feed } from "./feed.js"
import { age, ago, dots, outcome, stateVariant, taskVariant } from "./format.js"

export type Tab = "questions" | "roadmap" | "prs" | "agents" | "queue"
export const TABS: { id: Tab; label: string }[] = [
  { id: "questions", label: "Questions" },
  { id: "roadmap", label: "Roadmap" },
  { id: "prs", label: "PRs" },
  { id: "agents", label: "Agents" },
  { id: "queue", label: "Queue" },
]

/** The parts a tab cannot be drawn without. */
const NEEDS: Record<Tab, Part[]> = {
  questions: ["questions"],
  roadmap: ["tasks"],
  prs: ["entries", "states"],
  agents: ["agents", "states"],
  queue: ["jobs", "recent", "usage"],
}

/** What the panel shows besides the board itself. */
export type PanelState = {
  tab: Tab
  now: number
  /** The question that is open, or undefined for the oldest one. */
  openQuestion?: string
  /** The options picked for the open question, by index. Undefined until the user picks: the recommended ones then count. */
  picked?: number[]
  /** The side question field is shown. */
  asking: boolean
  /** The question an answer, a dismissal or a side question is being sent for. */
  sending?: string
  showArchived: boolean
  answer: Editor
  side: Editor
}

export type Actions = {
  tab(tab: Tab): void
  open(question: Question): void
  pick(question: Question, index: number): void
  toggleAsking(): void
  answer(question: Question): void
  ask(question: Question): void
  dismiss(question: Question): void
  session(sessionID: string | null | undefined, what: string): void
  browser(url: string): void
  taskMenu(task: Task, anchorKey: string): void
  prMenu(entry: Entry, anchorKey: string): void
  toggleArchived(): void
  retry(): void
}

/** The open questions, the one that has waited longest first. */
export const openQuestions = (snapshot: Snapshot) => snapshot.questions.filter((q) => q.status === "pending").sort((a, b) => a.askedAt - b.askedAt)

/** The question whose card is open: the chosen one while it waits, else the oldest. */
export const currentQuestion = (snapshot: Snapshot, chosen: string | undefined) => {
  const open = openQuestions(snapshot)
  return open.find((q) => q.id === chosen) ?? open[0]
}

/**
 * The options that show as picked, which are the ones the answer carries. Before the user picks, the recommended ones are; typing an
 * answer of one's own takes that suggestion away, and adds to options the user picked.
 */
export function pickedOptions(question: Question, picked: number[] | undefined, typed: string): number[] {
  if (picked) return picked.filter((index) => question.options[index])
  if (typed.trim()) return []
  const recommended = question.options.flatMap((option, index) => (option.recommended ? [index] : []))
  return question.multiple ? recommended : recommended.slice(0, 1)
}

/** What a press on an option makes of the picks: a checkbox turns on or off, a radio button takes the place of the other. */
export function togglePick(question: Question, picked: number[] | undefined, typed: string, index: number): number[] {
  const now = pickedOptions(question, picked, typed)
  if (now.includes(index)) return question.multiple || typed.trim() ? now.filter((item) => item !== index) : now
  return question.multiple ? [...now, index].sort((a, b) => a - b) : [index]
}

/** The answer the Send button sends, or undefined while there is none. */
export const answerOf = (question: Question, picked: number[] | undefined, typed: string): string | undefined =>
  formatAnswer(
    pickedOptions(question, picked, typed).map((index) => question.options[index]!.label),
    typed,
  ) || undefined

type Child = UiNode | null | undefined | false

export function drawPanel(ui: UiLibrary, view: View, props: { width: number }, feed: Feed, state: PanelState, act: Actions): UiNode {
  const { now } = state
  const snapshot = feed.snapshot()
  const narrow = props.width < 420
  const on = (run: () => void) => view.Handler(() => run())
  // The app keeps text on one line unless it is told to wrap.
  const text = (content: string, more: UiTextProps) => ui.text(content, more.noWrap ? more : { wrap: true, ...more })
  const muted = (content: string, more: UiTextProps = {}) => text(content, { size: 12, lineHeight: 17, color: "text-muted", ...more })
  const title = (content: string, more: UiTextProps = {}) => text(content, { size: 13, lineHeight: 18, weight: "medium", color: "text-strong", ...more })
  const heading = (text: string) => ui.text(text, { size: 12, weight: "medium", color: "text-muted", role: "heading" })
  const grown = { grow: 1, shrink: true, minW: 0 }
  const line = { ...grown, truncate: true, noWrap: true }
  const card = (key: string, children: Child[], more: UiFrameProps = {}) =>
    ui.frame({ key, direction: "col", w: "full", fill: "surface-1", border: "border-weak", borderWidth: 1, radius: 8, ...more }, children)
  const pressable = (label: string, run: () => void, menu = false): UiBoxProps => ({
    role: "button",
    label,
    focusable: true,
    hover: "surface-hover",
    press: "surface-press",
    menuTrigger: menu || undefined,
    onPress: on(run),
  })

  const message = (icon: IconName, head: string, body?: string, action?: UiNode) =>
    ui.col({ w: "full", grow: 1, center: true, gap: 8, px: 24, py: 48 }, [
      ui.icon(icon, { size: 24, color: "icon-weak" }),
      text(head, { size: 14, weight: "medium", color: "text-strong", textAlign: "center" }),
      body ? muted(body, { textAlign: "center", maxW: 320 }) : null,
      action,
    ])
  const retry = () => ui.button({ key: "retry", text: "Try again", size: "small", variant: "neutral", onPress: on(act.retry) })

  // Questions

  /** A round radio button or a square checkbox, as the option's row is what takes the press. */
  const mark = (square: boolean, on: boolean) =>
    ui.box({ w: 16, h: 16, mt: 1, center: true, radius: square ? 4 : 8, border: on ? "accent" : "border-strong", fill: on ? "accent" : undefined }, [
      on ? (square ? ui.icon("check-small", { size: 14, color: "icon-on-accent" }) : ui.box({ w: 6, h: 6, radius: 3, fill: "icon-on-accent" })) : null,
    ])

  const option = (question: Question, index: number, chosen: boolean, disabled: boolean) => {
    const item = question.options[index]!
    return ui.row(
      {
        key: `option:${question.id}:${index}`,
        w: "full",
        gap: 10,
        px: 10,
        py: 8,
        radius: 6,
        align: "start",
        border: chosen ? "accent" : "border-weak",
        disabled,
        ...pressable(item.label, () => act.pick(question, index)),
        role: question.multiple ? "checkbox" : "radio",
        selected: chosen,
      },
      [
        mark(!!question.multiple, chosen),
        ui.col({ ...grown, gap: 2 }, [
          ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
            title(item.label, { shrink: true, minW: 0 }),
            item.recommended ? ui.badge({ text: "Recommended", variant: "accent" }) : null,
          ]),
          item.description ? muted(item.description) : null,
        ]),
      ],
    )
  }

  const thread = (question: Question) =>
    ui.col(
      { key: `thread:${question.id}`, w: "full", gap: 8 },
      [
        ...question.thread.map((entry, index) =>
          ui.col({ key: `message:${index}`, w: "full", gap: 2 }, [
            heading(entry.role === "user" ? "You" : (question.agent ?? "The agent")),
            entry.role === "user" ? text(entry.text, { size: 13, lineHeight: 20, selectable: true }) : ui.markdown({ source: entry.text, size: "normal" }),
          ]),
        ),
        question.thinking ? ui.row({ gap: 8, align: "center" }, [ui.loader({ size: 14 }), muted(`${question.agent ?? "The agent"} is writing a reply`)]) : null,
      ],
    )

  const openCard = (question: Question) => {
    const sending = state.sending === question.id
    const chosen = pickedOptions(question, state.picked, state.answer.Text())
    const asking = state.asking || question.thread.length > 0 || question.thinking
    return card(
      `question:${question.id}`,
      [
        ui.row({ w: "full", gap: 8, align: "center" }, [
          ui.row(
            {
              key: `asker:${question.id}`,
              gap: 6,
              px: 6,
              py: 3,
              ml: -6,
              radius: 6,
              align: "center",
              shrink: true,
              minW: 0,
              ...pressable(`Go to ${question.agent ?? "the agent"}'s session`, () => act.session(question.sessionID, "This question")),
              help: "Go to session",
            },
            [ui.icon("speech-bubble", { size: 14, color: "icon-weak" }), ui.text(question.agent ?? "Agent", { size: 13, weight: "medium", truncate: true, noWrap: true })],
          ),
          ui.spacer({ grow: 1 }),
          muted(ago(question.askedAt, now), { color: "text-faint" }),
        ]),
        text(question.question, { w: "full", size: 15, lineHeight: 21, weight: "semibold", color: "text-strong", selectable: true, role: "heading" }),
        question.context.trim() ? ui.markdown({ source: question.context, size: "normal" }) : null,
        question.options.length
          ? ui.col({ w: "full", gap: 6, role: "group", label: question.multiple ? "Pick any number" : "Pick one" }, [
              question.multiple ? muted("Pick any number") : null,
              ...question.options.map((_, index) => option(question, index, chosen.includes(index), sending)),
            ])
          : null,
        ui.field({
          key: `answer:${question.id}`,
          w: "full",
          editor: state.answer,
          multiline: true,
          maxH: 160,
          placeholder: question.options.length ? "Add your own words" : "Write an answer",
          label: "Your own words",
          readOnly: sending,
          onSubmit: on(() => act.answer(question)),
        }),
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          ui.button({
            key: `send:${question.id}`,
            text: "Send answer",
            variant: "primary",
            size: "normal",
            loading: sending,
            disabled: answerOf(question, state.picked, state.answer.Text()) === undefined,
            onPress: on(() => act.answer(question)),
          }),
          asking ? null : ui.button({ key: `aside:${question.id}`, text: "Ask the agent", variant: "ghost", disabled: sending, onPress: on(act.toggleAsking) }),
          ui.spacer({ grow: 1 }),
          ui.button({ key: `dismiss:${question.id}`, text: "Dismiss", variant: "ghost-muted", disabled: sending, onPress: on(() => act.dismiss(question)) }),
        ]),
        asking
          ? ui.col({ key: `side:${question.id}`, w: "full", gap: 10 }, [
              ui.divider(),
              thread(question),
              ui.row({ w: "full", gap: 8, align: "end" }, [
                ui.field({
                  key: `side-field:${question.id}`,
                  ...grown,
                  editor: state.side,
                  placeholder: "Ask about this question",
                  label: "Side question",
                  readOnly: question.thinking,
                  onSubmit: on(() => act.ask(question)),
                }),
                ui.button({
                  key: `ask:${question.id}`,
                  text: "Ask",
                  variant: "neutral",
                  size: "normal",
                  disabled: question.thinking || !state.side.Text().trim(),
                  onPress: on(() => act.ask(question)),
                }),
              ]),
            ])
          : null,
      ],
      { pad: narrow ? 12 : 16, gap: 12 },
    )
  }

  const questions = () => {
    const open = openQuestions(snapshot)
    if (open.length === 0) return [message("circle-check", "No open questions", "Questions from your agents appear here.")]
    const current = currentQuestion(snapshot, state.openQuestion)
    return open.map((question) =>
      question === current
        ? openCard(question)
        : card(`question:${question.id}`, [
            ui.row({ w: "full", gap: 8, px: 12, py: 10, radius: 8, align: "center", ...pressable(question.question, () => act.open(question)) }, [
              ui.col({ ...grown, gap: 2 }, [title(question.question, { maxLines: 2 }), muted(dots(question.agent, ago(question.askedAt, now)))]),
              ui.icon("chevron-down", { size: 16, color: "icon-weak" }),
            ]),
          ]),
    )
  }

  // Roadmap

  const prsOf = (id: string) => snapshot.entries.filter((entry) => entry.task === id)
  const statusOf = (task: Pick<Task, "status">) => TASK_STATUSES.find((status) => status.id === task.status)?.label ?? task.status

  const taskRow = (task: Task, depth: number, archived: boolean) => {
    const key = `task:${task.id}`
    const prs = prsOf(task.id).map((entry) => (entry.pr ? `#${entry.pr}` : "PR"))
    return ui.row(
      { key, w: "full", gap: 8, py: 7, pr: 8, pl: 8 + Math.min(depth, narrow ? 4 : 8) * 14, radius: 6, align: "start", ...pressable(`${task.title}, ${statusOf(task)}`, () => act.taskMenu(task, key), true) },
      [
        ui.col({ ...grown, gap: 2 }, [
          title(task.title, { maxLines: 2, weight: depth === 0 ? "medium" : "regular", color: archived || task.status === "completed" ? "text-muted" : "text-strong" }),
          archived ? null : muted(dots(task.agent, prs.join(" "), task.note) || "No note", { maxLines: 2, color: "text-faint" }),
        ]),
        ui.badge({ text: statusOf(task), variant: taskVariant(task.status) }),
      ],
    )
  }

  const roadmap = () => {
    const all = buildRoadmap(snapshot.tasks)
    const active = all.filter((row) => !row.archived)
    const archived = all.filter((row) => row.archived)
    if (all.length === 0) return message("checklist", "No tasks", "Tasks appear here when your agents plan their work.")
    const rows = [...active, ...(state.showArchived ? archived : [])]
    const divider = archived.length ? active.length : -1
    return ui.virtualList({
      key: "roadmap",
      w: "full",
      h: "full",
      grow: 1,
      minH: 0,
      px: 8,
      py: 8,
      count: rows.length + (divider < 0 ? 0 : 1),
      estimatedRowHeight: 48,
      version: `${narrow}|${snapshot.entries.length}|${feed.loadedAt()}|${state.showArchived}`,
      rowKey: (index) => (index === divider ? "archived" : `task:${rows[index > divider && divider >= 0 ? index - 1 : index]!.task.id}`),
      renderRow: (index) => {
        if (index === divider)
          return ui.row({ key: "archived", w: "full", gap: 6, px: 8, py: 8, mt: 8, radius: 6, align: "center", ...pressable("Archived tasks", act.toggleArchived) }, [
            ui.icon(state.showArchived ? "chevron-down" : "chevron-right", { size: 16, color: "icon-weak" }),
            heading(`Archived (${archived.length})`),
          ])
        const row = rows[index > divider && divider >= 0 ? index - 1 : index]!
        return taskRow(row.task, row.depth, row.archived)
      },
    })
  }

  // PRs

  const stateOf = (id: string) => snapshot.states.find((item) => item.id === id)

  const prRow = (entry: Entry) => {
    const key = `pr:${entry.url}`
    return ui.row({ key, w: "full", gap: 8, px: 12, py: 8, radius: 6, align: "start", ...pressable(entry.title, () => act.prMenu(entry, key), true) }, [
      ui.col({ ...grown, gap: 2 }, [
        title(entry.title, { maxLines: 2 }),
        muted(dots(entry.pr ? `#${entry.pr}` : null, entry.agent, ago(entry.updatedAt, now)), { color: "text-faint" }),
        entry.note ? muted(entry.note, { maxLines: 3 }) : null,
      ]),
      ui.iconButton({ key: `browser:${entry.url}`, icon: "arrow-up-right", size: "small", label: "Open PR in browser", help: "Open PR in browser", onPress: on(() => act.browser(entry.url)) }),
    ])
  }

  const prs = () => {
    if (snapshot.entries.length === 0) return [message("branch", "No open PRs", "Pull requests your agents open appear here.")]
    return snapshot.states
      .slice()
      .sort((a, b) => a.urgency - b.urgency)
      .map((group) => ({ group, entries: snapshot.entries.filter((entry) => entry.state === group.id) }))
      .filter(({ entries }) => entries.length > 0)
      .map(({ group, entries }) =>
        ui.col({ key: `state:${group.id}`, w: "full", gap: 6 }, [
          ui.row({ gap: 8, align: "center", px: 4 }, [ui.badge({ text: group.label, variant: stateVariant(group.urgency) }), muted(String(entries.length), { color: "text-faint" })]),
          card(`prs:${group.id}`, entries.map(prRow), { py: 4 }),
        ]),
      )
  }

  // Agents

  const agents = () => {
    if (snapshot.agents.length === 0) return [message("brain", "No agents", "Agents that worked in the last day or have open work appear here.")]
    return snapshot.agents.map((agent) =>
      card(
        `agent:${agent.sessionID}`,
        [
          ui.row({ w: "full", gap: 8, px: 12, py: 8, radius: 6, align: "center", ...pressable(`${agent.name}, go to session`, () => act.session(agent.sessionID, agent.name)) }, [
            title(agent.name, { weight: "semibold" }),
            muted(lastSeen(agent, now), { ...line, color: isActive(agent) ? "status-success" : "text-faint" }),
            ui.icon("chevron-right", { size: 16, color: "icon-weak" }),
          ]),
          ...agent.tasks.map((item) => {
            const key = `agent:${agent.sessionID}:task:${item.id}`
            const task = snapshot.tasks.find((candidate) => candidate.id === item.id)
            return ui.row(
              { key, w: "full", gap: 8, px: 12, py: 6, radius: 6, align: "center", ...pressable(item.title, () => (task ? act.taskMenu(task, key) : act.session(agent.sessionID, agent.name)), !!task) },
              [ui.icon("checklist", { size: 14, color: "icon-weak" }), ui.text(item.title, { size: 13, ...line }), ui.badge({ text: statusOf(item), variant: taskVariant(item.status) })],
            )
          }),
          ...agent.prs.map((item) => {
            const key = `agent:${agent.sessionID}:pr:${item.url}`
            const entry = snapshot.entries.find((candidate) => candidate.url === item.url)
            const group = stateOf(item.state)
            return ui.row(
              { key, w: "full", gap: 8, px: 12, py: 6, radius: 6, align: "center", ...pressable(item.title, () => (entry ? act.prMenu(entry, key) : act.session(agent.sessionID, agent.name)), !!entry) },
              [
                ui.icon("branch", { size: 14, color: "icon-weak" }),
                ui.text(`${item.pr ? `#${item.pr} ` : ""}${item.title}`, { size: 13, ...line }),
                ui.badge({ text: group?.label ?? item.state, variant: stateVariant(group?.urgency ?? 1) }),
              ],
            )
          }),
        ],
        { py: 4 },
      ),
    )
  }

  // Queue

  const queue = () => {
    const { jobs, recent, cpuPercent, memPercent, used, capacity } = snapshot.queue
    const running = jobs.filter((job) => job.state === "running")
    const waiting = jobs.filter((job) => job.state !== "running")
    const row = (key: string, icon: UiNode, label: string, meta: string, sessionID: string | undefined) =>
      ui.row({ key, w: "full", gap: 10, px: 12, py: 7, radius: 6, align: "center", ...pressable(`${label}, ${meta}`, () => act.session(sessionID, `"${label}"`)) }, [
        icon,
        ui.col({ ...grown, gap: 1 }, [title(label, { weight: "regular", maxLines: 2 }), muted(meta, { color: "text-faint", maxLines: 2 })]),
      ])
    const section = (name: string, rows: UiNode[]) => (rows.length ? ui.col({ key: `queue:${name}`, w: "full", gap: 6 }, [ui.row({ px: 4 }, [heading(name)]), card(`queue-card:${name}`, rows, { py: 4 })]) : null)
    const meter = (name: string, percent: number) =>
      ui.col({ ...grown, gap: 4 }, [
        ui.row({ w: "full", justify: "between" }, [muted(name), muted(`${percent}%`, { tabular: true })]),
        ui.progressBar({ value: percent, max: 100, height: 4, tone: percent >= 90 ? "danger" : percent >= 75 ? "warning" : "accent", label: name }),
      ])
    return [
      card("load", [ui.row({ w: "full", gap: 16 }, [meter("CPU", cpuPercent), meter("Memory", memPercent)]), muted(`${used} of ${capacity} slots in use`)], { pad: 12, gap: 8 }),
      jobs.length || recent.length ? null : message("console", "No commands", "Commands your agents queue appear here."),
      section(
        "Running",
        running.map((job) =>
          row(`job:${job.id}`, ui.loader({ size: 16 }), job.description, dots(job.agent, job.weight, age(job.startedAt ?? job.queuedAt, now), job.paused && "paused", job.restored && "resumed"), job.sessionID),
        ),
      ),
      section(
        "Waiting",
        waiting.map((job) => row(`job:${job.id}`, ui.icon("clock", { size: 16, color: "icon-weak" }), job.description, dots(job.agent, job.weight, `queued ${ago(job.queuedAt, now)}`), job.sessionID)),
      ),
      section(
        "Finished",
        recent.map((job) => {
          const result = outcome(job)
          return row(
            `job:${job.id}`,
            ui.icon(result.ok ? "circle-check" : "circle-x", { size: 16, tone: result.ok ? "success" : "danger" }),
            job.description,
            dots(result.text, job.agent, job.weight, ago(job.finishedAt, now)),
            job.sessionID,
          )
        }),
      ),
    ]
  }

  // The panel

  const counts = snapshot.counts ?? countsOf(snapshot)
  const numbers: Record<Tab, number> = { questions: counts.questions, roadmap: counts.roadmap, prs: counts.prs, agents: counts.agents, queue: snapshot.queue.jobs.length }
  const tabs = ui.box({ w: "full", scrollX: true, px: narrow ? 4 : 8 }, [
    ui.tabs({
      key: "tabs",
      value: state.tab,
      variant: "underline",
      size: narrow ? "small" : "normal",
      items: TABS.map((item) => ({ id: item.id, label: item.label, badge: numbers[item.id] && (!narrow || item.id === "questions") ? String(numbers[item.id]) : undefined })),
      onChange: view.Handler((event) => act.tab((event.value as Tab) ?? "questions")),
    }),
  ])

  const root = (children: Child[]) => ui.col({ key: "the-board", w: "full", h: "full", minH: 0, fill: "bg-base" }, children)
  const status = feed.status()

  if (feed.loadedAt() === 0) {
    if (status === "missing")
      return root([message("extensions", "The board is not on this server", "Add opencode-the-board to the plugins of this server's opencode.jsonc to see its board here.", retry())])
    if (status === "offline") return root([message("circle-exclamation", "Disconnected", "The server does not answer. The board loads when it is back.", retry())])
    if (status === "error") return root([message("circle-exclamation", "The board did not load", feed.error(), retry())])
    return root([ui.col({ w: "full", grow: 1, center: true, gap: 10 }, [ui.loader({ size: 20 }), muted("Loading the board")])])
  }

  const banner =
    status === "ready"
      ? null
      : ui.row({ key: "stale", w: "full", gap: 8, px: 12, py: 8, align: "center", fill: "status-warning-bg", role: "status" }, [
          ui.icon("warning", { size: 16, tone: "warning" }),
          text(`${status === "offline" ? "Disconnected." : status === "missing" ? "The board plugin stopped." : "The board did not load."} This is the board from ${ago(feed.loadedAt(), now)}.`, { size: 12, ...grown }),
          retry(),
        ])

  const body = !NEEDS[state.tab].every((part) => feed.has(part))
    ? ui.col({ w: "full", grow: 1, center: true }, [ui.loader({ size: 20 })])
    : state.tab === "roadmap"
      ? ui.col({ key: "body:roadmap", w: "full", grow: 1, minH: 0 }, [roadmap()])
      : ui.col(
          { key: `body:${state.tab}`, w: "full", grow: 1, minH: 0, scrollY: true, pad: narrow ? 8 : 12, gap: 12 },
          state.tab === "questions" ? questions() : state.tab === "prs" ? prs() : state.tab === "agents" ? agents() : queue(),
        )

  return root([tabs, ui.divider(), banner, body])
}
