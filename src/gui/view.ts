import { sameURL } from "../action-text.js"
import type { ActivityItem } from "../activity.js"
import { isActive, lastSeen, type AgentInfo } from "../agents.js"
import { resumeLine, shownStops, type ResumeRow } from "../resume-text.js"
import { markedName } from "../role-marks.js"
import type { Snapshot } from "../board.js"
import type { Question } from "../questions.js"
import { buildRoadmap, outline, roadmapParts, type OutlineRow } from "../roadmap.js"
import type { Entry } from "../store.js"
import { countsOf, type Part } from "../sync.js"
import { isClosed, TASK_STATUSES, type Task, type TaskTone } from "../tasks.js"
import { workLine, workSections } from "../work.js"
import { updateWords } from "../update-words.js"
import { spendParts, spendWords, tokenCount, type Totals } from "../usage.js"
import { formatAnswer } from "../view/answer.js"
import type { Extras } from "./extras.js"
import type { Feed } from "./feed.js"
import { drawGoals, needsHuman, type GoalActions, type GoalsState, type Kit } from "./goals.js"
import { spotKey, type MenuPlace, type Menus } from "./menu.js"
import { drawIssues, drawOtherPulls, entryTarget, itemRow, pullOf, pullTarget, type RowActions } from "./items.js"
import type { OutputJob } from "./output.js"
import { drawProjects, drawScope, showsAll, type ProjectsActions, type ProjectsState } from "./projects.js"
import { age, ago, dots, outcome, stateTone, taskTone } from "./format.js"

export type Tab = "questions" | "goals" | "roadmap" | "prs" | "issues" | "agents" | "queue" | "activity"
export const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: "questions", label: "Questions", icon: "speech-bubble" },
  { id: "goals", label: "Goals", icon: "task" },
  { id: "roadmap", label: "Roadmap", icon: "checklist" },
  { id: "prs", label: "PRs", icon: "branch" },
  { id: "issues", label: "Issues", icon: "info" },
  { id: "agents", label: "Agents", icon: "brain" },
  { id: "queue", label: "Queue", icon: "console" },
  { id: "activity", label: "Activity", icon: "clock" },
]

/** The parts a tab cannot be drawn without. */
const NEEDS: Record<Tab, Part[]> = {
  questions: ["questions"],
  goals: [],
  roadmap: ["tasks"],
  prs: ["entries", "states"],
  issues: [],
  agents: ["agents", "states"],
  queue: ["jobs", "recent", "usage"],
  activity: [],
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
  /** The rows of the roadmap that were folded or unfolded, by key. */
  toggled: ReadonlySet<string>
  /** The part of the progress bar the roadmap is cut down to. */
  filter?: TaskTone
  /** What the agents used and did, and the goals. */
  extras: Extras
  goals: GoalsState
  menus: Menus
  projects: ProjectsState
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
  taskMenu(task: Task, place: MenuPlace): void
  review(entry: Entry): void
  items: RowActions
  toggleArchived(): void
  fold(key: string): void
  filter(tone: TaskTone | undefined): void
  retry(): void
  settings(): void
  output(job: OutputJob): void
  agentMenu(agent: AgentInfo, place: MenuPlace): void
  /** Continues an agent or subagent that an error stopped, or leaves it stopped. */
  resume(sessionID: string, action: "now" | "stop"): void
  startAgent(): void
  restart(action: "idle" | "cancel" | "now"): void
  /** "Update when idle". */
  update(): void
  /** Opens what an item of the activity feed is about. */
  item(item: ActivityItem, place: MenuPlace): void
  goals: GoalActions
  projects: ProjectsActions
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
  // The app's text sizes: 13 for what a row is about, 12 under an option, 11 under a row's title.
  const title = (content: string, more: UiTextProps = {}) => text(content, { size: 13, lineHeight: 16, color: "text-chrome", ...more })
  const muted = (content: string, more: UiTextProps = {}) => text(content, { size: 12, lineHeight: 16, color: "text-muted", ...more })
  const small = (content: string, more: UiTextProps = {}) => text(content, { size: 11, lineHeight: 14, color: "text-faint", ...more })
  const grown = { grow: 1, shrink: true, minW: 0 }
  const pressable = (label: string, run: () => void): UiBoxProps => ({
    role: "button",
    label,
    focusable: true,
    hover: "surface-hover",
    press: "surface-press",
    onPress: on(run),
  })
  /** A row that opens a menu, where it was pressed. */
  const opensMenu = (key: string, label: string, open: (place: MenuPlace) => void): UiFrameProps & { key: string } => ({
    key,
    ...pressable(label, () => open(key)),
    menuTrigger: true,
    onHover: view.Handler((event) => void (event.entered && state.menus.hover())),
    onContextMenu: view.Handler(({ x, y }) => open(x === undefined || y === undefined ? key : { x, y })),
    onDrag: state.menus.mouse() ? view.Handler(({ phase, x, y }) => void (phase === "down" && x !== undefined && y !== undefined && state.menus.down({ key, x, y }))) : undefined,
  })
  const spot = state.menus.spot()
  /** What the menu of the row hangs on. */
  const menuMark = (key: string | undefined) => (spot && spot.key === key ? ui.box({ key: spotKey(spot), pin: { left: spot.x, top: spot.y }, w: 1, h: 1 }) : null)
  const menuVersion = `${state.menus.mouse()}|${spot && spotKey(spot)}`
  /** A strip across the panel with a hairline under it. */
  const strip = (props: UiFrameProps, children: Child[]) => ui.frame({ w: "full", border: "border-weak", borderSides: [0, 0, 0.5, 0], ...props }, children)

  const dot = (tone: Tone, more: UiBoxProps = {}) => ui.box({ w: 6, h: 6, radius: 3, fill: tone === "accent" ? "accent" : `status-${tone}`, ...more })

  /** A row's icon, with the small dot the app puts on its corner. */
  const mark = (icon: UiNode, tone?: Tone) => ui.box({ w: 16, h: 16 }, [icon, tone ? dot(tone, { pin: { right: -2, top: -1 }, outline: "bg-base" }) : null])
  const icon = (name: IconName) => ui.icon(name, { size: 16, color: "icon-weak" })

  /** A row of a list, as the app's Automations: an icon, a title, quiet lines under it, and what stands at its end. */
  const listRow = (props: UiFrameProps & { key: string }, lead: Child, lines: Child[], end: Child[] = []) =>
    strip({ direction: "row", gap: 8, px: 16, py: 11, align: "start", ...props }, [lead, ui.col({ ...grown, gap: 4 }, lines), ...end, menuMark(props.key)])

  /** The heading of a part of a list, with its count. */
  const listHeading = (name: string, amount: number, more: UiFrameProps = {}, lead?: Child, end?: Child) =>
    strip({ direction: "row", gap: 6, px: 16, py: 8, align: "center", role: "heading", label: `${name}, ${amount}`, ...more }, [
      lead,
      ui.text(name, { size: 12, lineHeight: 16, weight: 500, color: "text-muted" }),
      ui.text(String(amount), { size: 11, lineHeight: 14, color: "text-faint" }),
      end,
    ])

  const status = (label: string, tone?: Tone) => ui.row({ gap: 6, align: "center", mt: 1 }, [tone ? dot(tone) : null, ui.text(label, { size: 11, lineHeight: 14, color: "text-muted" })])

  const message = (name: IconName, head: string, body?: string, action?: UiNode) =>
    ui.col({ w: "full", grow: 1, center: true, px: 24, py: 48 }, [
      icon(name),
      text(head, { size: 13, lineHeight: 20, weight: "medium", color: "text-strong", textAlign: "center", mt: 8, role: "heading" }),
      body ? text(body, { size: 13, lineHeight: 20, color: "text-muted", textAlign: "center", maxW: 400, mt: 4 }) : null,
      action ? ui.box({ mt: 16 }, [action]) : null,
    ])
  const retry = () => ui.button({ key: "retry", text: "Try again", size: "small", variant: "neutral", onPress: on(act.retry) })

  // Questions: the app's own question prompt, with what the board adds to it

  const card = (key: string, children: Child[], more: UiFrameProps = {}) => ui.frame({ key, direction: "col", w: "full", fill: "bg-base", radius: 10, shadow: "raised", ...more }, children)

  const option = (question: Question, index: number, chosen: boolean, disabled: boolean) => {
    const item = question.options[index]!
    return ui.option(
      {
        key: `option:${question.id}:${index}`,
        direction: "row",
        w: "full",
        gap: 10,
        px: 10,
        py: 7,
        radius: 6,
        align: "center",
        label: item.label,
        focusable: true,
        disabled,
        selected: chosen,
        // A ticked box says it already. One choice of several is shown as the app shows it in its lists: a fill and a check.
        fill: chosen && !question.multiple ? "surface-selected" : undefined,
        hover: "surface-hover",
        press: "surface-press",
        onPress: on(() => act.pick(question, index)),
      },
      [
        question.multiple ? ui.checkbox({ text: "", checked: chosen, presentation: true, surface: "layer-1" }) : null,
        ui.col({ ...grown, gap: 2 }, [
          text(item.recommended ? `${item.label} (Recommended)` : item.label, { size: 13, lineHeight: 20, color: "text-strong" }),
          item.description ? muted(item.description) : null,
        ]),
        chosen && !question.multiple ? ui.icon("check", { size: 16, color: "icon-base" }) : null,
      ],
    )
  }

  const thread = (question: Question) =>
    ui.col(
      { key: `thread:${question.id}`, w: "full", gap: 12 },
      [
        ...question.thread.map((entry, index) =>
          ui.col({ key: `message:${index}`, w: "full", gap: 4 }, [
            muted(entry.role === "user" ? "You" : (question.agent ?? "The agent")),
            entry.role === "user" ? text(entry.text, { size: 13, lineHeight: 20, color: "text-strong", selectable: true }) : ui.markdown({ source: entry.text, size: "normal" }),
          ]),
        ),
        question.thinking ? ui.row({ gap: 8, align: "center" }, [ui.loader({ size: 14 }), muted(`${question.agent ?? "The agent"} is writing a reply`)]) : null,
      ],
    )

  /** The bar a text is typed in, with its button, as under the app's question prompt. */
  const inputBar = (field: UiNode, button: UiNode) => ui.row({ w: "full", minH: 44, gap: 8, pl: 16, pr: 8, py: 8, radius: 10, fill: "surface-1", shadow: "raised", align: "end" }, [field, button])

  const openCard = (question: Question) => {
    const sending = state.sending === question.id
    const chosen = pickedOptions(question, state.picked, state.answer.Text())
    const asking = state.asking || question.thread.length > 0 || question.thinking
    return ui.col({ key: `question:${question.id}`, w: "full", gap: 8 }, [
      card(
        `card:${question.id}`,
        [
          ui.row({ w: "full", gap: 8, pl: 10, pr: 4, align: "start" }, [
            text(question.question, { ...grown, size: 13, lineHeight: 16, weight: "medium", color: "text-strong", selectable: true, role: "heading", my: 8 }),
            ui.iconButton({ key: `dismiss:${question.id}`, icon: "close", variant: "ghost-muted", label: "Dismiss", help: "Dismiss", mt: 2, disabled: sending, onPress: on(() => act.dismiss(question)) }),
          ]),
          ui.row({ w: "full", gap: 8, pl: 10, pr: 4, align: "center" }, [
            ui.row(
              {
                key: `asker:${question.id}`,
                px: 6,
                py: 4,
                ml: -6,
                radius: 6,
                shrink: true,
                minW: 0,
                ...pressable(`Go to ${question.agent ?? "the agent"}'s session`, () => act.session(question.sessionID, "This question")),
                help: "Go to session",
              },
              [muted(dots(question.agent ?? "Agent", ago(question.askedAt, now)), { truncate: true, noWrap: true })],
            ),
            ui.spacer({ grow: 1 }),
            asking ? null : ui.button({ key: `aside:${question.id}`, text: "Ask the agent", variant: "ghost-muted", size: "normal", disabled: sending, onPress: on(act.toggleAsking) }),
          ]),
          // As plain text: the human says yes to exactly these words.
          question.wish ? ui.col({ w: "full", gap: 2, px: 10, pt: 4, pb: 4 }, [muted("Standing wish"), text(question.wish, { size: 13, lineHeight: 18, color: "text-strong", selectable: true })]) : null,
          question.context.trim() ? ui.box({ w: "full", px: 10, pt: 4, pb: 8 }, [ui.markdown({ source: question.context, size: "normal" })]) : null,
          question.options.length
            ? ui.listbox(
                { key: `options:${question.id}`, w: "full", gap: 1, focusGroup: true, label: question.multiple ? `${question.question} Pick any number.` : question.question },
                question.options.map((_, index) => option(question, index, chosen.includes(index), sending)),
              )
            : null,
        ],
        { pad: 6 },
      ),
      inputBar(
        ui.field({
          key: `answer:${question.id}`,
          ...grown,
          mt: 2,
          mb: 6,
          variant: "bare",
          editor: state.answer,
          multiline: true,
          maxH: 160,
          placeholder: "Type your answer…",
          label: "Your answer",
          readOnly: sending,
          keys: ["Enter", "Shift+Enter"],
          onSubmit: on(() => act.answer(question)),
        }),
        ui.button({
          key: `send:${question.id}`,
          text: "Send",
          variant: "primary",
          size: "normal",
          loading: sending,
          disabled: answerOf(question, state.picked, state.answer.Text()) === undefined,
          onPress: on(() => act.answer(question)),
        }),
      ),
      asking
        ? ui.col({ key: `side:${question.id}`, w: "full", gap: 12, pt: 8 }, [
            question.thread.length || question.thinking ? ui.box({ w: "full", px: 16 }, [thread(question)]) : null,
            inputBar(
              ui.field({
                key: `side-field:${question.id}`,
                ...grown,
                mt: 2,
                mb: 6,
                variant: "bare",
                editor: state.side,
                placeholder: "Ask about this question…",
                label: "Side question",
                readOnly: question.thinking,
                onSubmit: on(() => act.ask(question)),
              }),
              ui.button({ key: `ask:${question.id}`, text: "Ask", variant: "neutral", size: "normal", disabled: question.thinking || !state.side.Text().trim(), onPress: on(() => act.ask(question)) }),
            ),
          ])
        : null,
    ])
  }

  const questions = () => {
    const open = openQuestions(snapshot)
    if (open.length === 0) return [message("circle-check", "No open questions", "Questions from your agents appear here")]
    const current = currentQuestion(snapshot, state.openQuestion)
    return open.map((question) =>
      question === current
        ? openCard(question)
        : card(
            `question:${question.id}`,
            [
              ui.row({ w: "full", gap: 8, px: 10, py: 8, radius: 6, align: "center", ...pressable(question.question, () => act.open(question)) }, [
                ui.col({ ...grown, gap: 4 }, [title(question.question, { maxLines: 2, weight: "medium", color: "text-strong" }), muted(dots(question.agent, ago(question.askedAt, now)))]),
                icon("chevron-down"),
              ]),
            ],
            { pad: 6 },
          ),
    )
  }

  // Usage

  const { spend } = state.extras
  const spent = (used: Totals) => dots(spendWords(used).tokens, spendWords(used).cost)
  /** What the whole project used, over the tab that splits it up. */
  const usage = (more?: string) =>
    spend && tokenCount(spend.total) > 0
      ? strip({ key: "usage", direction: "row", gap: 12, px: 16, py: 12, align: "center", help: spendParts(spend.total).join("\n") }, [
          ui.col({ ...grown, gap: 4 }, [title("Usage", { weight: "medium", color: "text-strong" }), small(dots(spendWords(spend.total).tokens, more), { color: "text-muted" })]),
          title(spendWords(spend.total).cost, { weight: "medium", tabular: true, noWrap: true }),
        ])
      : null

  // Roadmap

  const prsOf = (id: string) => snapshot.entries.filter((entry) => entry.task === id)
  const statusOf = (task: Pick<Task, "status">) => TASK_STATUSES.find((status) => status.id === task.status)?.label ?? task.status

  /** A task's status as a shape and a color, so a list can be read without its words. */
  const glyph = (task: Pick<Task, "status">) => {
    const tone = taskTone(task.status)
    const color: Color = tone === undefined ? "icon-weak" : tone === "accent" ? "accent" : `status-${tone}`
    const named: Partial<Record<Task["status"], IconName>> = {
      waiting_human: "circle-exclamation",
      blocked: "circle-ban-sign",
      in_review: "eye",
      ready: "circle-check",
      verifying: "flask",
      completed: "circle-check",
      cancelled: "circle-x",
      paused: "clock",
    }
    const icon = named[task.status]
    if (icon) return ui.icon(icon, { size: 16, color })
    // Not started is an empty ring, and being worked on a filled one.
    return ui.box({ w: 16, h: 16, pad: 2 }, [
      ui.frame({ w: 12, h: 12, radius: 6, border: color, align: "center", justify: "center" }, [task.status === "working" ? dot("accent") : null]),
    ])
  }

  const indent = (depth: number) => 8 + Math.min(depth, narrow ? 3 : 8) * (narrow ? 12 : 16)

  /** The roadmap's rows stand close together, with a hairline only where the next top-level task starts. */
  const roadmapRow = (props: UiFrameProps & { key: string }, last: boolean, fold: Child, children: Child[]) =>
    ui.frame({ w: "full", direction: "row", gap: 8, pr: 16, py: 7, align: "start", ...(last ? { border: "border-weak", borderSides: [0, 0, 0.5, 0] } : {}), ...props }, [ui.box({ w: 16, h: 16 }, [fold]), ...children, menuMark(props.key)])

  const foldButton = (key: string, folded: boolean, name: string) =>
    ui.box({ key: `fold:${key}`, w: 16, h: 16, radius: 4, ...pressable(folded ? `Show tasks of ${name}` : `Hide tasks of ${name}`, () => act.fold(key)) }, [
      ui.icon(folded ? "chevron-right" : "chevron-down", { size: 16, color: "icon-weak" }),
    ])

  const meterOf = ({ done, total }: { done: number; total: number }) =>
    total === 0
      ? null
      : ui.row({ gap: 8, align: "center", h: 16 }, [
          narrow ? null : ui.progressBar({ w: 56, value: done, max: total, height: 4, tone: done === total ? "success" : "accent", label: "Completed" }),
          ui.text(`${done}/${total}`, { size: 11, lineHeight: 14, color: "text-muted", tabular: true }),
        ])

  const taskRow = (row: Extract<OutlineRow, { kind: "task" }>, last: boolean) => {
    const { task } = row
    const key = `task:${task.id}`
    const prs = prsOf(task.id).map((entry) => (entry.pr ? `#${entry.pr}` : "PR"))
    const closed = isClosed(task) || task.archived
    const urgent = task.status === "waiting_human" || task.status === "blocked"
    // A subtask names its agent only when it is not the one of the task above it.
    const above = row.depth > 0 ? snapshot.tasks.find((other) => other.id === task.parent)?.agent : undefined
    const about = closed ? "" : dots(row.under, task.agent === above ? undefined : task.agent, prs.join(" "), task.note)
    const used = spend?.tasks[task.id]
    const work = snapshot.work?.find((item) => item.task === task.id)
    const line = work && workLine(work, now)
    const opened = state.toggled.has(`work:${task.id}`)
    // The icon says it for the common ones; a word is for what is out of the ordinary.
    const worded = !closed && task.status !== "pending" && task.status !== "working"
    const tone = taskTone(task.status)
    return roadmapRow(
      { pl: indent(row.depth), help: task.note || undefined, ...opensMenu(key, `${task.title}, ${statusOf(task)}`, (place) => act.taskMenu(task, place)) },
      last,
      row.folded === undefined ? null : foldButton(task.id, row.folded, task.title),
      [
        glyph(task),
        ui.col({ ...grown, gap: 3 }, [
          title(task.title, { maxLines: 2, weight: row.depth === 0 && !closed ? "medium" : undefined, color: closed ? "text-muted" : "text-chrome" }),
          about ? small(about, urgent ? { maxLines: 3, color: "text-muted" } : { truncate: true, noWrap: true }) : null,
          line
            ? ui.box({ key: `work:${task.id}`, w: "full", radius: 4, ...pressable(`${opened ? "Hide" : "Show"} progress: ${line.text}`, () => act.fold(`work:${task.id}`)) }, [
                small(line.text, { ...(opened ? { maxLines: 4 } : { truncate: true, noWrap: true }), color: line.alert ? "status-warning" : "text-muted" }),
              ])
            : null,
          work && opened
            ? ui.col(
                { key: `progress:${task.id}`, w: "full", gap: 8, pt: 4, pb: 2 },
                workSections(work, now).map((section) =>
                  ui.col({ key: section.heading, w: "full", gap: 2 }, [
                    small(section.heading, { weight: 500, color: "text-muted" }),
                    ...section.lines.map((item) => small(item.text, { maxLines: 4, color: item.alert ? "status-warning" : "text-muted" })),
                  ]),
                ),
              )
            : null,
          used ? small(spent(used), { tabular: true, help: spendParts(used).join("\n") }) : null,
        ]),
        worded ? ui.text(statusOf(task), { size: 11, lineHeight: 16, color: tone === undefined ? "text-muted" : tone === "accent" ? "accent" : `status-${tone}` }) : null,
        row.progress ? meterOf(row.progress) : null,
      ],
    )
  }

  const closedRow = (row: Extract<OutlineRow, { kind: "closed" }>, last: boolean) =>
    roadmapRow(
      { key: row.key, pl: indent(row.depth), ...pressable(`${row.count} ${row.completed ? "completed" : "closed"}`, () => act.fold(row.key)) },
      last,
      ui.icon(row.folded ? "chevron-right" : "chevron-down", { size: 16, color: "icon-weak" }),
      [muted(`${row.count} ${row.completed ? "completed" : "closed"}`)],
    )

  /** How far the project is: a bar with a part for each kind of status, and the counts, which cut the list down to one kind. */
  const progress = () => {
    const parts = roadmapParts(snapshot.tasks)
    const total = parts.reduce((sum, part) => sum + part.count, 0)
    if (total === 0) return null
    const done = parts.find((part) => part.tone === "success")?.count ?? 0
    const fill = (tone: TaskTone): Color => (tone === "accent" ? "accent" : tone === "muted" ? "surface-press" : `status-${tone}`)
    return strip({ key: "progress", direction: "col", gap: 10, pt: 14, pb: 8 }, [
      ui.row({ w: "full", px: 16, justify: "between", align: "center" }, [
        title(`${done} of ${total} completed`, { weight: "medium", color: "text-strong" }),
        title(`${Math.round((done / total) * 100)}%`, { weight: "medium", tabular: true }),
      ]),
      ui.box({ w: "full", px: 16 }, [
        ui.row(
          { w: "full", h: 8, gap: 2, role: "img", label: parts.map((part) => `${part.count} ${part.label.toLowerCase()}`).join(", ") },
          parts.map((part) => ui.box({ key: `part:${part.tone}`, h: 8, minW: 4, grow: part.count, radius: 2, fill: fill(part.tone) })),
        ),
      ]),
      ui.box({ w: "full", px: 8 }, [
        ui.frame(
          { w: "full", direction: "row", wrap: true, gap: 2, role: "group", label: "Show only", focusGroup: true },
          parts.map((part) => {
            const current = state.filter === part.tone
            return ui.frame(
              {
                key: `filter:${part.tone}`,
                direction: "row",
                gap: 6,
                h: 24,
                px: 8,
                radius: 6,
                align: "center",
                fill: current ? "surface-selected" : undefined,
                selected: current,
                ...pressable(`${part.label}, ${part.count}`, () => act.filter(current ? undefined : part.tone)),
              },
              [
                ui.box({ w: 6, h: 6, radius: 3, fill: part.tone === "muted" ? "icon-weak" : fill(part.tone) }),
                ui.text(part.label, { size: 12, lineHeight: 16, color: current ? "text-strong" : "text-muted" }),
                ui.text(String(part.count), { size: 12, lineHeight: 16, color: current ? "text-strong" : "text-faint", tabular: true }),
              ],
            )
          }),
        ),
      ]),
    ])
  }

  const roadmap = () => {
    if (snapshot.tasks.length === 0) return message("checklist", "No tasks yet", "Tasks appear here when your agents plan their work")
    const filter = roadmapParts(snapshot.tasks).some((part) => part.tone === state.filter) ? state.filter : undefined
    const active = outline(snapshot.tasks, state.toggled, filter)
    const archived = filter ? [] : buildRoadmap(snapshot.tasks).flatMap((row): OutlineRow[] => (row.archived ? [{ kind: "task", key: row.task.id, task: row.task, depth: row.depth }] : []))
    const rows = [...active, ...(state.showArchived ? archived : [])]
    const divider = archived.length ? active.length : -1
    return ui.virtualList({
      key: "roadmap",
      w: "full",
      h: "full",
      grow: 1,
      minH: 0,
      count: rows.length + (divider < 0 ? 0 : 1),
      estimatedRowHeight: 44,
      version: `${menuVersion}|${narrow}|${JSON.stringify(spend?.tasks)}|${snapshot.entries.length}|${feed.loadedAt()}|${state.showArchived}|${filter}|${[...state.toggled].join()}`,
      // The list gives each row this key in place of the row's own, and a menu finds its row by it.
      rowKey: (index) => {
        if (index === divider) return "archived"
        const row = rows[index > divider && divider >= 0 ? index - 1 : index]!
        return row.kind === "task" ? `task:${row.task.id}` : row.key
      },
      renderRow: (index) => {
        if (index === divider)
          return listHeading(
            "Archived",
            archived.length,
            { key: "archived", ...pressable(`Archived, ${archived.length}`, act.toggleArchived) },
            null,
            ui.icon(state.showArchived ? "chevron-down" : "chevron-right", { size: 14, color: "icon-weak" }),
          )
        const at = index > divider && divider >= 0 ? index - 1 : index
        const row = rows[at]!
        const last = !rows[at + 1] || rows[at + 1]!.depth === 0
        return row.kind === "closed" ? closedRow(row, last) : taskRow(row, last)
      },
    })
  }

  // PRs

  const stateOf = (id: string) => snapshot.states.find((item) => item.id === id)

  const context = (key: string, open: (place: MenuPlace) => void): UiFrameProps => ({
    onContextMenu: view.Handler(({ x, y }) => open(x === undefined || y === undefined ? key : { x, y })),
  })

  const prRow = (entry: Entry) => {
    const item = pullOf(state.extras.items, entry)
    return itemRow(
      { ...kit, context },
      state.extras.acts,
      item ? pullTarget(item, entry) : entryTarget(entry),
      `pr:${entry.url}`,
      [
        title(entry.title, { maxLines: 2 }),
        small(dots(entry.pr ? `#${entry.pr}` : null, entry.agent, ago(entry.updatedAt, now))),
        entry.note ? small(entry.note, { maxLines: 3, color: "text-muted" }) : null,
      ],
      { ...act.items, open: () => act.review(entry) },
      !!item,
    )
  }

  const prs = () => {
    const others = drawOtherPulls({ ...kit, context }, state.extras, snapshot.entries, act.items)
    if (snapshot.entries.length === 0) return [others ?? message("branch", "No open PRs", "Pull requests your agents open appear here")]
    const own = snapshot.states
      .slice()
      .sort((a, b) => a.urgency - b.urgency)
      .map((group) => ({ group, entries: snapshot.entries.filter((entry) => entry.state === group.id) }))
      .filter(({ entries }) => entries.length > 0)
      .map(({ group, entries }) => {
        const tone = stateTone(group.urgency)
        return ui.col({ key: `state:${group.id}`, w: "full" }, [listHeading(group.label, entries.length, {}, tone ? dot(tone) : null), ...entries.map(prRow)])
      })
    return [...own, others]
  }

  // Agents

  const agents = () => {
    const scope = drawScope(kit, view, state.projects, act.projects)
    if (showsAll(state.projects)) return [scope, ...drawProjects(kit, state.projects, act.projects, (tone) => mark(icon("brain"), tone), act.retry)]
    const button = ui.button({ key: "start-agent", text: "Start agent", icon: "plus-small", size: "small", variant: "neutral", onPress: on(() => act.startAgent()) })
    if (snapshot.agents.length === 0) return [scope, message("brain", "No agents yet", "Agents that worked in the last day or have open work appear here", button)]
    const working = snapshot.agents.filter((agent) => isActive(agent)).length
    const start = strip({ key: "agents-head", direction: "row", gap: 8, px: 16, py: 8, align: "center", justify: "between" }, [muted(`${working} of ${snapshot.agents.length} working`), button])
    /** Its role and who started it, for an agent that has either. */
    const origin = ({ role, startedBy }: AgentInfo) => {
      const line = dots(role, startedBy && `${role ? "started" : "Started"} by ${startedBy}`)
      return line ? small(line, { maxLines: 2 }) : null
    }
    /** An agent's part of what the project used. */
    const share = (used: Totals) => {
      const all = tokenCount(spend!.total)
      return ui.col({ key: "share", w: narrow ? 96 : 152, gap: 6, mt: 1, help: spendParts(used).join("\n") }, [
        ui.row({ w: "full", justify: narrow ? "end" : "between", gap: 8 }, [
          narrow ? null : ui.text(spendWords(used).tokens, { size: 11, lineHeight: 14, color: "text-muted", tabular: true }),
          ui.text(spendWords(used).cost, { size: 11, lineHeight: 14, color: "text-muted", tabular: true }),
        ]),
        ui.progressBar({ w: "full", value: tokenCount(used), max: Math.max(1, all), height: 4, tone: "neutral", label: "Part of the project's tokens" }),
      ])
    }
    /** What an error stopped, the agent or a subagent: what the board does about it, and the ways to change that. */
    const stopRow = (row: ResumeRow) => {
      const open = state.toggled.has(`error:${row.sessionID}`)
      const choose = (key: string, label: string, variant: ButtonVariant, run: () => void) => ui.button({ key: `${key}:${row.sessionID}`, text: label, size: "small", variant, onPress: on(run) })
      return strip({ key: `resume:${row.sessionID}`, direction: "col", gap: 6, pl: 40, pr: 16, py: 8 }, [
        muted(resumeLine(row, now), { color: "status-warning" }),
        open ? small(row.error, { color: "text-muted", selectable: true }) : null,
        ui.frame({ w: "full", direction: "row", wrap: true, gap: 4, align: "center" }, [
          row.state === "trying" ? null : choose("resume-now", "Try now", "neutral", () => act.resume(row.sessionID, "now")),
          row.state === "stopped" ? null : choose("resume-stop", "Stop trying", "ghost", () => act.resume(row.sessionID, "stop")),
          choose("resume-error", open ? "Hide error" : "Show error", "ghost", () => act.fold(`error:${row.sessionID}`)),
        ]),
      ])
    }
    return [scope, start, usage(), ...snapshot.agents.map((agent) =>
      ui.col({ key: `agent:${agent.sessionID}`, w: "full" }, [
        listRow(
          opensMenu(`agent-row:${agent.sessionID}`, agent.name, (place) => act.agentMenu(agent, place)),
          mark(icon("brain"), agent.stuck || shownStops(agent).length ? "warning" : isActive(agent) ? "success" : undefined),
          [
            title(markedName(agent.name, agent.role), { weight: "medium" }),
            origin(agent),
            small(lastSeen(agent, now)),
            agent.stuck ? small(`Looks stuck: ${agent.stuck.reason}`, { maxLines: 3, color: "status-warning" }) : null,
          ],
          [spend?.agents[agent.sessionID] ? share(spend.agents[agent.sessionID]!) : null],
        ),
        ...shownStops(agent).map(stopRow),
        ...agent.tasks.map((item) => {
          const key = `agent:${agent.sessionID}:task:${item.id}`
          const task = snapshot.tasks.find((candidate) => candidate.id === item.id)
          return listRow(
            { pl: 40, py: 8, ...(task ? opensMenu(key, item.title, (place) => act.taskMenu(task, place)) : { key, ...pressable(item.title, () => act.session(agent.sessionID, agent.name)) }) },
            icon("checklist"),
            [title(item.title, { maxLines: 2 })],
            [status(statusOf(item), taskTone(item.status))],
          )
        }),
        ...agent.prs.map((item) => {
          const key = `agent:${agent.sessionID}:pr:${item.url}`
          const entry = snapshot.entries.find((candidate) => sameURL(candidate.url, item.url))
          const group = stateOf(item.state)
          return listRow(
            { key, pl: 40, py: 8, ...pressable(item.title, () => (entry ? act.review(entry) : act.session(agent.sessionID, agent.name))) },
            icon("branch"),
            [title(`${item.pr ? `#${item.pr} ` : ""}${item.title}`, { maxLines: 2 })],
            [status(group?.label ?? item.state, stateTone(group?.urgency ?? 1))],
          )
        }),
      ]),
    )]
  }

  // Queue

  const queue = () => {
    const { jobs, recent, cpuPercent, memPercent, used, capacity, error } = snapshot.queue
    const running = jobs.filter((job) => job.state === "running")
    const waiting = jobs.filter((job) => job.state !== "running")
    const row = (key: string, lead: UiNode, label: string, meta: string, sessionID: string | undefined) =>
      listRow({ key, ...pressable(`${label}, ${meta}`, () => act.output({ id: key.slice(4), description: label, sessionID })) }, lead, [title(label, { maxLines: 2 }), small(meta, { maxLines: 2 })])
    const section = (name: string, rows: UiNode[]) => (rows.length ? ui.col({ key: `queue:${name}`, w: "full" }, [listHeading(name, rows.length), ...rows]) : null)
    const meter = (name: string, percent: number) =>
      ui.col({ ...grown, gap: 12 }, [
        ui.row({ w: "full", justify: "between" }, [title(name, { weight: "medium" }), title(`${percent}%`, { weight: "medium", tabular: true })]),
        ui.progressBar({ value: percent, max: 100, height: 8, tone: percent >= 90 ? "danger" : percent >= 75 ? "warning" : "neutral", label: name }),
      ])
    const { restart: hold } = snapshot.queue
    const link = (key: string, name: string, action: "idle" | "cancel" | "now", variant: ButtonVariant = "neutral") =>
      ui.button({ key, text: name, size: "small", variant, onPress: on(() => act.restart(action)) })
    /** "Restart when idle", and while it waits, what for. */
    const restart = () => {
      if (!hold) return null
      if (hold.phase === "off")
        return strip({ key: "restart", direction: "row", gap: 12, px: 16, py: 10, align: "center" }, [
          ui.col({ ...grown, gap: 2 }, [
            title("Restart OpenCode"),
            hold.failed ? small(`Not restarted: ${hold.failed}`, { color: "status-danger" }) : small("Waits until agents and commands are done", { color: "text-muted" }),
          ]),
          link("restart-idle", "Restart when idle", "idle"),
        ])
      const names = (label: string, list: string[]) => (list.length ? muted(`${label}: ${list.join(", ")}`) : null)
      const { target } = hold
      const heading = hold.phase === "ready" ? "Ready to restart" : target ? (hold.phase === "restarting" ? "Updating the board" : "Waiting to update") : hold.phase === "restarting" ? "Restarting OpenCode" : "Waiting to restart"
      return strip({ key: "restart", direction: "col", gap: 6, px: 16, py: 12, role: "status" }, [
        ui.row({ w: "full", gap: 8, align: "center" }, [
          hold.phase === "ready" ? dot("warning") : ui.loader({ size: 14 }),
          title(heading, { weight: "medium", ...grown }),
          hold.phase === "waiting" && hold.auto ? link("restart-now", target ? "Update now" : "Restart now", "now", "ghost") : null,
          hold.phase === "restarting" ? null : link("restart-cancel", "Cancel", "cancel"),
        ]),
        target ? muted(`${target.commit} · ${target.title}`) : null,
        names("Agents", hold.agents),
        names("Commands", hold.commands),
        hold.how ? text(hold.how, { size: 12, lineHeight: 16, color: "text-chrome", selectable: true }) : null,
        small(hold.phase === "restarting" ? "Held work goes on after it" : "New commands and messages are held"),
      ])
    }
    /** A newer version of the board, with "Update when idle", and what the last update came to. */
    const newVersion = () => {
      const update = hold?.update
      // While it waits to update, the restart below says so.
      if (!update || hold.target) return null
      const { version, last, blocked } = update
      const words = version && updateWords(update)
      if (!words && !last && !blocked) return null
      return strip({ key: "update", direction: "row", gap: 12, px: 16, py: 10, align: "center" }, [
        ui.col({ ...grown, gap: 2 }, [
          version ? title("New version of the board") : null,
          version ? small(`${version.commit} · ${version.title}`, { maxLines: 2, color: "text-muted" }) : null,
          words ? small(words, { maxLines: 2, color: version!.checks === "failed" ? "status-danger" : "text-muted" }) : null,
          blocked ? small(blocked, { maxLines: 4, color: "status-warning" }) : null,
          last ? small(`${last.text} · ${ago(last.at, now)}`, { maxLines: 4, color: last.failed ? "status-danger" : "text-muted" }) : null,
        ]),
        version && hold.phase === "off" && !update.wanted && version.checks !== "failed" ? ui.button({ key: "update-idle", text: "Update when idle", size: "small", variant: "neutral", onPress: on(() => act.update()) }) : null,
        update.wanted ? link("update-cancel", "Cancel", "cancel") : null,
      ])
    }
    return [
      strip({ key: "load", direction: "col", gap: 12, px: 16, py: 16 }, [
        ui.row({ w: "full", gap: 24 }, [meter("CPU", cpuPercent), meter("Memory", memPercent)]),
        title(`${used} of ${capacity} slots in use`, { color: "text-muted" }),
        error ? small(error, { color: "status-danger" }) : null,
      ]),
      newVersion(),
      restart(),
      jobs.length || recent.length ? null : message("console", "No commands yet", "Commands your agents queue appear here"),
      section(
        "Running",
        running.map((job) =>
          row(`job:${job.id}`, ui.loader({ size: 16 }), job.description, dots(job.agent, job.weight, age(job.startedAt ?? job.queuedAt, now), job.paused && "paused", job.restored && "resumed"), job.sessionID),
        ),
      ),
      section(
        "Waiting",
        waiting.map((job) => row(`job:${job.id}`, icon("clock"), job.description, dots(job.agent, job.weight, `queued ${ago(job.queuedAt, now)}`), job.sessionID)),
      ),
      section(
        "Finished",
        recent.map((job) => {
          const result = outcome(job)
          return row(`job:${job.id}`, mark(icon("console"), result.ok ? undefined : "danger"), job.description, dots(result.text, job.agent, job.weight, ago(job.finishedAt, now)), job.sessionID)
        }),
      ),
    ]
  }

  // Activity

  const KINDS: Record<ActivityItem["kind"], IconName> = { task: "checklist", pr: "branch", command: "console", question: "speech-bubble", agent: "brain" }

  const activity = () => {
    const { activity: items, problem } = state.extras
    if (!items) return problem ? message("circle-exclamation", "The activity did not load", problem, retry()) : ui.col({ w: "full", grow: 1, center: true }, [ui.loader({ size: 16 })])
    if (items.length === 0) return message("clock", "No activity yet", "What your agents do appears here")
    const spanOf = (at: number) => (now - at < 3_600_000 ? "Last hour" : now - at < 86_400_000 ? "Last 24 hours" : "Earlier")
    const rows: (ActivityItem | { span: string; count: number })[] = []
    for (const span of ["Last hour", "Last 24 hours", "Earlier"]) {
      const inside = items.filter((item) => spanOf(item.at) === span)
      if (inside.length) rows.push({ span, count: inside.length }, ...inside)
    }
    return ui.virtualList({
      key: "activity",
      w: "full",
      h: "full",
      grow: 1,
      minH: 0,
      count: rows.length,
      estimatedRowHeight: 57,
      version: `${menuVersion}|${narrow}|${items[0]!.id}|${rows.length}|${Math.floor(now / 30_000)}|${feed.loadedAt()}`,
      rowKey: (index) => {
        const row = rows[index]!
        return "span" in row ? row.span : `activity:${row.id}`
      },
      renderRow: (index) => {
        const row = rows[index]!
        if ("span" in row) return listHeading(row.span, row.count)
        const key = `activity:${row.id}`
        return listRow(row.kind === "task" || row.kind === "agent" ? opensMenu(key, row.text, (place) => act.item(row, place)) : { key, ...pressable(row.text, () => act.item(row, key)) }, mark(icon(KINDS[row.kind]), row.tone), [
          title(row.text, { maxLines: 2 }),
          small(dots(row.agent, ago(row.at, now))),
        ])
      },
    })
  }

  // Goals

  /** The panel's building blocks, for the parts that are drawn in files of their own. */
  const kit: Kit = { ui, narrow, now, on, text, title, muted, small, pressable, strip, listRow, listHeading, message, inputBar, glyph }
  const goals = () => drawGoals(kit, state.extras, state.goals, { ...act.goals, session: act.session, retry: act.retry })

  // The panel

  const counts = snapshot.counts ?? countsOf(snapshot)
  const numbers: Record<Tab, number> = {
    questions: counts.questions,
    goals: state.extras.goals?.filter(needsHuman).length ?? 0,
    roadmap: counts.roadmap,
    prs: counts.prs,
    issues: state.extras.items?.issues.length ?? 0,
    agents: counts.agents,
    queue: snapshot.queue.jobs.length,
    activity: 0,
  }
  // A server without goals has no tab for them.
  const offered = TABS.filter((item) => (item.id !== "goals" || state.tab === "goals" || !!state.extras.goals || !!state.extras.goalsProblem) && (item.id !== "issues" || !state.extras.noIssues))
  // As the tabs of the app's Settings pages: `ui.tabs` draws a track around them, which the app does not.
  const tabs = ui.box({ ...grown, scrollX: true, pl: narrow ? 8 : 12, py: 8 }, [
    ui.frame(
      { key: "tabs", direction: "row", gap: narrow ? 2 : 6, role: "group", label: "Board", focusGroup: true },
      offered.map((item) => {
        const current = item.id === state.tab
        // All the names do not fit a narrow panel: the open tab keeps its name.
        const iconOnly = narrow && !current
        // What waits for the human shows its count there too.
        const amount = numbers[item.id] && (!narrow || item.id === "questions" || item.id === "goals") ? String(numbers[item.id]) : ""
        return ui.frame(
          {
            key: `tab-${item.id}`,
            direction: "row",
            h: 24,
            // The border takes a point of the width on each side.
            px: (narrow ? 8 : 10) - (current ? 1 : 0),
            gap: 4,
            help: iconOnly ? item.label : undefined,
            radius: 6,
            align: "center",
            role: "tab",
            label: numbers[item.id] ? `${item.label}, ${numbers[item.id]}` : item.label,
            focusable: true,
            selected: current,
            border: current ? "border-weak" : undefined,
            hover: current ? undefined : "surface-hover",
            onPress: on(() => act.tab(item.id)),
          },
          [
            iconOnly ? ui.icon(item.icon, { size: 16, color: "icon-base" }) : null,
            iconOnly && !amount ? null : ui.text(iconOnly ? amount : [item.label, amount].filter(Boolean).join(" "), { size: 13, lineHeight: 16, color: current ? "text-strong" : "text-muted" }),
          ],
        )
      }),
    ),
  ])

  const root = (children: Child[]) => ui.col({ key: "the-board", w: "full", h: "full", minH: 0, fill: "bg-base" }, children)
  const loaded = feed.status()

  if (feed.loadedAt() === 0) {
    if (loaded === "missing")
      return root([message("extensions", "The board is not on this server", "Add opencode-the-board to the plugins of this server's opencode.jsonc to see its board here", retry())])
    if (loaded === "offline") return root([message("circle-exclamation", "Can't reach this server", "The board loads when the server is back", retry())])
    if (loaded === "error") return root([message("circle-exclamation", "The board did not load", feed.error(), retry())])
    return root([ui.col({ w: "full", grow: 1, center: true, gap: 10 }, [ui.loader({ size: 16 }), title("Loading the board…", { color: "text-muted" })])])
  }

  const banner =
    loaded === "ready"
      ? null
      : strip({ key: "stale", direction: "row", gap: 8, px: 16, py: 8, align: "center", role: "status" }, [
          dot("warning"),
          text(`${loaded === "offline" ? "Can't reach this server" : loaded === "missing" ? "The board plugin stopped" : "The board did not load"} · showing the board from ${ago(feed.loadedAt(), now)}`, { size: 12, lineHeight: 16, color: "text-muted", ...grown }),
          retry(),
        ])

  const body = !NEEDS[state.tab].every((part) => feed.has(part))
    ? ui.col({ w: "full", grow: 1, center: true }, [ui.loader({ size: 16 })])
    : state.tab === "roadmap"
      ? ui.col({ key: "body:roadmap", w: "full", grow: 1, minH: 0 }, [progress(), usage(spend && tokenCount(spend.untied) > 0 ? `${spendWords(spend.untied).tokens} not tied to a task` : undefined), roadmap()])
      : state.tab === "activity"
        ? ui.col({ key: "body:activity", w: "full", grow: 1, minH: 0 }, [activity()])
        : state.tab === "goals"
        ? goals()
        : state.tab === "issues"
        ? drawIssues({ ...kit, context }, state.extras, act.items)
        : ui.col(
          { key: `body:${state.tab}`, w: "full", grow: 1, minH: 0, scrollY: true, ...(state.tab === "questions" ? { pad: narrow ? 8 : 12, gap: 8 } : {}) },
          state.tab === "questions" ? questions() : state.tab === "prs" ? prs() : state.tab === "agents" ? agents() : queue(),
        )

  const header = ui.row({ w: "full", align: "center", gap: 4, pr: narrow ? 8 : 12 }, [
    tabs,
    ui.iconButton({ key: "settings", icon: "settings-gear", variant: "ghost-muted", size: "small", label: "Board settings", help: "Board settings", onPress: on(() => act.settings()) }),
  ])

  return root([header, ui.divider(), banner, body])
}
