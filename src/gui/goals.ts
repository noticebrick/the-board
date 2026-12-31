import { parseLimit } from "../action-text.js"
import { issueOfGoal } from "../action-text.js"
import { awaitsCause, type GoalDecision, type GoalKind, type GoalStatus, type GoalStep, type GoalView, type StepState, type TheoryVerdict } from "../goals.js"
import type { Task } from "../tasks.js"
import { noTotals, spendWords } from "../usage.js"
import type { Extras } from "./extras.js"
import type { Feed } from "./feed.js"
import { ago, count, dots, taskTone } from "./format.js"
import type { MenuPlace, Menus } from "./menu.js"

/** The dialog a goal is started in. */
const START = "goal"

const isOver = (goal: GoalView) => goal.status === "done" || goal.status === "cancelled"
const limitReached = (goal: GoalView) => goal.status === "paused" && goal.budget !== undefined && goal.spent >= goal.budget

export const needsHuman = (goal: GoalView) => !isOver(goal) && (goal.status === "awaiting_approval" || limitReached(goal) || goal.steps.some((step) => step.ask))

export { parseLimit }

/** How a goal or a step looks: its word, and the task status whose glyph and color it takes. */
type Look = { label: string; like: Task["status"] }
const NEEDS_YOU: Look = { label: "Needs you", like: "waiting_human" }
const GOAL_LOOKS: Record<GoalStatus, Look> = {
  planning: { label: "Planning", like: "working" },
  awaiting_approval: NEEDS_YOU,
  running: { label: "Running", like: "working" },
  paused: { label: "Paused", like: "paused" },
  done: { label: "Done", like: "completed" },
  cancelled: { label: "Cancelled", like: "cancelled" },
}
const STEP_LOOKS: Record<StepState, Look> = {
  waiting: { label: "Waiting", like: "pending" },
  ready: { label: "Ready", like: "pending" },
  working: { label: "Working", like: "working" },
  reviewing: { label: "In review", like: "in_review" },
  done: { label: "Done", like: "completed" },
  failed: { label: "Failed", like: "blocked" },
  blocked: { label: "Blocked", like: "blocked" },
  cancelled: { label: "Cancelled", like: "cancelled" },
}

const VERDICT_LOOKS: Record<TheoryVerdict, Look> = {
  holds: { label: "Holds", like: "completed" },
  ruled_out: { label: "Ruled out", like: "cancelled" },
  unclear: { label: "Unclear", like: "paused" },
}
const theoryLook = (step: GoalStep): Look => {
  if (step.verdict) return VERDICT_LOOKS[step.verdict]
  if (step.state === "working") return { label: "Investigating", like: "working" }
  if (step.state === "reviewing") return { label: "Being challenged", like: "in_review" }
  return step.state === "done" ? { label: "Not challenged", like: "paused" } : STEP_LOOKS[step.state]
}

/** The kinds of goal, as the start dialog offers them. */
const KINDS: { kind?: GoalKind; name: string; does: string; ask: string }[] = [
  { name: "Goal", does: "A plan of steps, worked through once you approve it.", ask: "What should be done?" },
  { kind: "bug", name: "Find a bug", does: "Rival theories of its cause, each investigated and then challenged.", ask: "What goes wrong, and when?" },
  { kind: "split", name: "One big change", does: "One recipe and many small parts at once, then a check of the whole.", ask: "What should change?" },
]

const kindName = (kind: GoalKind) => KINDS.find((item) => item.kind === kind)!.name

const dollars = (amount: number) => `$${amount.toFixed(2)}`
const spentOf = (goal: GoalView) => spendWords({ ...noTotals(), cost: goal.spent, unpriced: goal.unpriced ? 1 : 0 }).cost
const costOf = (goal: GoalView) => {
  const spent = spentOf(goal)
  if (goal.budget === undefined) return spent
  return goal.unpriced && goal.spent === 0 ? `${spent}, limit ${dollars(goal.budget)}` : `${spent} of ${dollars(goal.budget)}`
}
const doneOf = (steps: GoalStep[]) => steps.filter((step) => step.state === "done").length
/** The parts of a split that count: a dropped one is no part of the whole. */
const partsOf = (goal: GoalView) => goal.steps.filter((step) => step.files && step.state !== "cancelled")

const progressOf = (goal: GoalView) => {
  if (!goal.steps.length) return "No plan yet"
  if (goal.kind === "split") return `${doneOf(partsOf(goal))} of ${count(partsOf(goal).length, "part")} done`
  if (goal.kind === "bug" && goal.conclusion) {
    const fix = goal.steps.filter((step) => !step.theory)
    return dots(goal.conclusion.theory ? "Cause found" : "No theory survived", fix.length > 0 && `${doneOf(fix)} of ${count(fix.length, "fix step")}`)
  }
  if (goal.kind === "bug") {
    const theories = goal.steps.filter((step) => step.theory)
    return `${theories.filter((step) => step.state === "done" || step.state === "cancelled").length} of ${count(theories.length, "theory", "theories")} checked`
  }
  return `${doneOf(goal.steps)} of ${count(goal.steps.length, "step")}`
}

export type GoalsState = {
  /** The goal that is open. Without one the list shows. */
  open?: string
  showOver: boolean
  /** The finished parts of a split are shown. */
  showParts?: boolean
  /** The briefs of the parts are shown while their plan waits. */
  showBriefs?: boolean
  /** The goal something is being sent for. */
  sending?: string
  /** What to change about the open goal's plan. */
  change?: Editor
}

export type GoalActions = {
  show(id: string | undefined): void
  toggleOver(): void
  toggleParts(): void
  toggleBriefs(): void
  /** `initial`: what the field starts with. */
  start(initial?: string): void
  approve(goal: GoalView): void
  change(goal: GoalView): void
  pause(goal: GoalView, paused: boolean): void
  cancel(goal: GoalView): void
  limit(goal: GoalView): void
  decide(goal: GoalView, step: GoalStep, decision: GoalDecision): void
  openPr(goal: GoalView): void
  viewPr(url: string): void
  menu(goal: GoalView, place: MenuPlace): void
}

type Host = {
  changed(): void
  /** Reads the goals and the board again. */
  reload(feed: Feed): Promise<void>
  answered<T>(dialog: Promise<T>): Promise<T>
  /** A dialog of this module has closed. */
  closed(): void
  /** Shows the pull request at this address. */
  view(feed: Feed, url: string): void
  menus: Menus
  /** Starts picking rows of the tab, with this one. */
  select(feed: Feed, key: string): void
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))
/** Text wraps between words only, so a long path or address is cut where it would leave the screen. */
export const fitted = (content: string, most: number) => content.replace(new RegExp(`\\S{${most}}(?=\\S)`, "g"), "$&\n")

/** What a person does on the Goals tab, and what of it is only on this screen. */
export function createGoals(ctx: WindowContext, ui: UiLibrary, host: Host) {
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const open = new Map<Feed, string>()
  /** One field per goal, so that what was typed for a plan stays with it. */
  const fields = new Map<string, Editor>()
  const text = ctx.CreateEditor()
  const limit = ctx.CreateEditor()
  let showOver = false
  let showParts = false
  let showBriefs = false
  let sending: string | undefined
  let starting: Feed | undefined
  let startFolder = ""
  let saving = false
  let kind: GoalKind | undefined
  const picked = ctx.CreateSignal()

  const keyOf = (feed: Feed, id: string) => `${feed.server}\0${feed.directory}\0${id}`

  const run = async (feed: Feed, id: string, method: string, input: object, done: string, failed: string) => {
    if (sending) return false
    sending = id
    host.changed()
    let sent = false
    try {
      await feed.run(method, input)
      sent = true
      Toast.Success(done)
    } catch (error) {
      Toast.Error(failed, reason(error))
    }
    await host.reload(feed)
    sending = undefined
    host.changed()
    return sent
  }

  const change = async (feed: Feed, id: string) => {
    const field = fields.get(keyOf(feed, id))
    const what = field?.Text().trim()
    if (what && (await run(feed, id, "changeGoal", { id, text: what }, "Sent to the Coordinator", "Could not send the changes"))) field!.SetText("")
  }

  const fieldFor = (feed: Feed, id: string) => {
    const key = keyOf(feed, id)
    if (fields.has(key)) return
    const field = ctx.CreateEditor()
    fields.set(key, field)
    field.KeyPressed.Connect((pressed) => {
      if (pressed === "Shift+Enter") return field.Insert("\n")
      if (pressed === "Enter") void change(feed, id)
    })
  }

  const actions = (feed: Feed): GoalActions => ({
    show(id) {
      showParts = showBriefs = false
      if (id === undefined) open.delete(feed)
      else {
        open.set(feed, id)
        fieldFor(feed, id)
      }
      host.changed()
    },
    toggleOver() {
      showOver = !showOver
      host.changed()
    },
    toggleParts() {
      showParts = !showParts
      host.changed()
    },
    toggleBriefs() {
      showBriefs = !showBriefs
      host.changed()
    },
    start(initial = "") {
      starting = feed
      startFolder = feed.directory
      // From the board of an agent's copy a goal starts in the project itself, which only the server knows.
      void feed.run<{ folder?: string }>("roles", {}).then(
        ({ folder }) => {
          if (!folder || starting !== feed) return
          startFolder = folder
          picked.Fire()
        },
        () => undefined,
      )
      kind = undefined
      text.SetText(initial)
      limit.SetText("")
      Dialog.Open(START)
    },
    approve: (goal) => void run(feed, goal.id, "approveGoal", { id: goal.id }, "Plan approved", "Could not approve the plan"),
    change: (goal) => void change(feed, goal.id),
    async menu(goal, place) {
      const done = isOver(goal)
      const choice = await host.menus.open(place, {
        minWidth: 200,
        items: [
          { id: "open", title: "Open goal", icon: "task" },
          { id: "copy", title: "Copy text", icon: "copy" },
          { id: "select", title: "Select", icon: "check" },
          ...(done
            ? []
            : [
                { kind: "separator" as const },
                ...(goal.status === "awaiting_approval" ? [] : [goal.status === "paused" ? { id: "resume", title: "Resume goal", icon: "refresh" as const } : { id: "pause", title: "Pause goal", icon: "clock" as const }]),
                { id: "limit", title: "Change limit", icon: "pencil-line" as const },
                { id: "cancel", title: "Cancel goal", icon: "circle-x" as const, danger: true },
              ]),
        ],
      })
      if (choice === "open") this.show(goal.id)
      else if (choice === "copy") ctx.GetService("System").CopyText(goal.text)
      else if (choice === "select") host.select(feed, `goal:${goal.id}`)
      else if (choice === "pause" || choice === "resume") this.pause(goal, choice === "pause")
      else if (choice === "limit") this.limit(goal)
      else if (choice === "cancel") this.cancel(goal)
    },
    openPr: (goal) => void run(feed, goal.id, "openGoalPr", { id: goal.id }, "Pull request opened", "Could not open the pull request"),
    viewPr: (url) => host.view(feed, url),
    pause: (goal, paused) =>
      void run(feed, goal.id, "pauseGoal", { id: goal.id, paused }, paused ? "Goal paused" : "Goal resumed", paused ? "Could not pause the goal" : "Could not resume the goal"),
    async cancel(goal) {
      const sure = await host.answered(
        Dialog.ConfirmAsync({ title: `Cancel "${goal.title}"?`, body: "The steps that are not done are dropped.", confirmLabel: "Cancel goal", cancelLabel: "Keep goal", destructive: true }),
      )
      if (sure) await run(feed, goal.id, "cancelGoal", { id: goal.id }, `Cancelled "${goal.title}"`, "Could not cancel the goal")
    },
    async limit(goal) {
      const typed = await host.answered(
        Dialog.PromptAsync({
          title: "Spending limit",
          body: "In US dollars, over every agent of the goal. Leave it empty for no limit.",
          initial: goal.budget === undefined ? "" : String(goal.budget),
          placeholder: "No limit",
          confirmLabel: "Save",
        }),
      )
      if (typeof typed !== "string") return
      const budget = parseLimit(typed)
      if (Number.isNaN(budget)) return void Toast.Error("Could not change the limit", `"${typed.trim()}" is not an amount in dollars`)
      await run(feed, goal.id, "limitGoal", { id: goal.id, ...(budget === undefined ? {} : { budget }) }, "Limit saved", "Could not change the limit")
    },
    async decide(goal, step, decision) {
      if (decision === "stop") {
        const sure = await host.answered(
          Dialog.ConfirmAsync({ title: `Stop "${step.title}"?`, body: "The board stops working on this step.", confirmLabel: "Stop step", destructive: true }),
        )
        if (!sure) return
      }
      const done = { accept: "Step accepted", again: "One more round", stop: "Step stopped" }[decision]
      await run(feed, goal.id, "decideStep", { id: goal.id, step: step.id, decision }, done, "Could not send the decision")
    },
  })

  const submit = async () => {
    const feed = starting
    const budget = parseLimit(limit.Text())
    if (!feed || saving || !text.Text().trim() || Number.isNaN(budget)) return
    saving = true
    host.changed()
    try {
      const { name } = await feed.run<{ name: string }>("startGoal", { text: text.Text().trim(), ...(budget === undefined ? {} : { budget }), ...(kind ? { kind } : {}) })
      Toast.Success(`Started ${name}`)
      if (starting === feed) {
        starting = undefined
        Dialog.Close()
        host.closed()
      }
    } catch (error) {
      Toast.Error("Could not start the goal", reason(error))
    }
    saving = false
    host.changed()
    await host.reload(feed)
  }

  const dismiss = () => {
    if (!starting) return
    starting = undefined
    host.closed()
  }

  ctx.AddDialog({
    id: START,
    onDismiss: dismiss,
    render: (view) => {
      if (!starting) return null
      picked.Version()
      const budget = parseLimit(limit.Text())
      return ui.col({ w: "full", gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.col({ w: "full", gap: 4 }, [
          ui.text("Start goal", { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading" }),
          ui.text(`A Coordinator plans it in ${fitted(startFolder, 32)}. Work starts when you approve the plan.`, { size: 13, lineHeight: 18, color: "text-muted", wrap: true }),
        ]),
        ui.col(
          { w: "full", gap: 6, role: "group", label: "Kind" },
          // The description is a text of its own: the one of a radio does not wrap, and a phone cuts it off.
          KINDS.map((item) =>
            ui.col({ key: `goal-kind-row:${item.kind ?? "steps"}`, w: "full" }, [
              ui.radio({
                key: `goal-kind:${item.kind ?? "steps"}`,
                text: item.name,
                checked: kind === item.kind,
                onChange: view.Handler(() => {
                  kind = item.kind
                  picked.Fire()
                }),
              }),
              ui.row({ w: "full", pl: 24 }, [ui.text(item.does, { size: 13, lineHeight: 18, color: "text-muted", wrap: true, grow: 1, minW: 0 })]),
            ]),
          ),
        ),
        ui.field({ key: "goal-text", w: "full", minH: 140, maxH: 320, editor: text, multiline: true, placeholder: KINDS.find((item) => item.kind === kind)!.ask, label: "Goal", onSubmit: view.Handler(() => void submit()) }),
        ui.col({ w: "full", gap: 4 }, [
          ui.text("Spending limit in dollars", { size: 12, lineHeight: 16, color: "text-muted" }),
          ui.field({ key: "goal-limit", w: 160, editor: limit, placeholder: "No limit", label: "Spending limit in dollars", invalid: Number.isNaN(budget), onSubmit: view.Handler(() => void submit()) }),
        ]),
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({
            key: "goal-cancel",
            text: "Cancel",
            variant: "ghost",
            onPress: view.Handler(() => {
              dismiss()
              Dialog.Close()
            }),
          }),
          ui.button({ key: "goal-start", text: "Start goal", variant: "primary", loading: saving, disabled: !text.Text().trim() || Number.isNaN(budget), onPress: view.Handler(() => void submit()) }),
        ]),
      ])
    },
  })

  return {
    actions,
    state: (feed: Feed): GoalsState => {
      const id = open.get(feed)
      return { open: id, showOver, showParts, showBriefs, sending, change: id === undefined ? undefined : fields.get(keyOf(feed, id)) }
    },
    /** What changes without a signal: the text of the field on screen. */
    version: (feed: Feed) => fields.get(keyOf(feed, open.get(feed) ?? ""))?.Version(),
  }
}

type Child = UiNode | null | undefined | false

/** The panel's own building blocks, which the tab is drawn with. */
export type Kit = {
  ui: UiLibrary
  narrow: boolean
  now: number
  on(run: () => void): UiHandler
  text(content: string, more: UiTextProps): UiNode
  title(content: string, more?: UiTextProps): UiNode
  muted(content: string, more?: UiTextProps): UiNode
  small(content: string, more?: UiTextProps): UiNode
  pressable(label: string, run: () => void): UiBoxProps
  strip(props: UiFrameProps, children: Child[]): UiNode
  chip(key: string, label: string, fill: Color, press: UiFrameProps, current?: boolean): UiNode
  roleMark(role: string | undefined): UiNode
  listRow(props: UiFrameProps & { key: string }, lead: Child, lines: Child[], end?: Child[]): UiNode
  listHeading(name: string, amount: number, more?: UiFrameProps, lead?: Child, end?: Child): UiNode
  message(name: IconName, head: string, body?: string, action?: UiNode): UiNode
  inputBar(field: UiNode, button: UiNode): UiNode
  glyph(task: Pick<Task, "status">): UiNode
  /** While rows are being picked: a press picks the row, and a box takes the place of its icon. */
  pick(key: string, label: string): { props: UiFrameProps; mark: UiNode } | undefined
  /** The button at the end of a row that opens its menu. `beside`: it stands beside other buttons. */
  dotsButton(key: string, label: string, open: (place: MenuPlace) => void, beside?: boolean): UiNode
  context(key: string, open: (place: MenuPlace) => void): UiFrameProps
}

export function drawGoals(
  kit: Kit,
  data: Pick<Extras, "goals" | "goalsProblem">,
  state: GoalsState,
  act: GoalActions & { session(sessionID: string, what: string): void; retry(): void },
): UiNode {
  const { ui, on, now, text, title, muted, small, pressable, strip, listRow, listHeading, message, glyph } = kit
  const fit = (content: string) => fitted(content, kit.narrow ? 28 : 40)

  const body = (key: string, children: Child[]) => ui.col({ key: `body:goals:${key}`, w: "full", grow: 1, minH: 0, scrollY: true }, children)
  const word = (look: Look) => {
    const tone = taskTone(look.like)
    return ui.text(look.label, { size: 11, lineHeight: 16, color: tone === undefined ? "text-muted" : tone === "accent" ? "accent" : `status-${tone}` })
  }
  const lookOf = (goal: GoalView): Look => {
    if (needsHuman(goal)) return NEEDS_YOU
    return goal.status === "planning" && awaitsCause(goal) ? { label: "Concluding", like: "working" } : GOAL_LOOKS[goal.status]
  }
  const buttons = (children: Child[]) => ui.frame({ w: "full", direction: "row", wrap: true, gap: 8 }, children)
  const button = (key: string, name: string, variant: ButtonVariant, disabled: boolean, run: () => void) => ui.button({ key, text: name, size: "small", variant, disabled, onPress: on(run) })
  const start = () => ui.button({ key: "start-goal", text: "Start goal", icon: "plus-small", size: "small", variant: "neutral", onPress: on(act.start) })

  const goalRow = (goal: GoalView) => {
    const look = lookOf(goal)
    const key = `goal:${goal.id}`
    const pick = kit.pick(key, goal.title)
    const menu = (place: MenuPlace) => act.menu(goal, place)
    return listRow(
      { key, ...(pick?.props ?? { ...pressable(`${goal.title}, ${look.label}`, () => act.show(goal.id)), ...kit.context(key, menu) }) },
      pick?.mark ?? glyph({ status: look.like }),
      [title(fit(goal.title), { maxLines: 3 }), small(dots(goal.kind && kindName(goal.kind), progressOf(goal), costOf(goal)), { color: "text-muted", tabular: true })],
      [word(look), pick ? null : kit.dotsButton(key, goal.title, menu)],
    )
  }

  const list = (goals: GoalView[]) => {
    const current = goals.filter((goal) => !isOver(goal)).sort((a, b) => Number(needsHuman(b)) - Number(needsHuman(a)) || b.createdAt - a.createdAt)
    const over = goals.filter(isOver).sort((a, b) => b.updatedAt - a.updatedAt)
    return body("", [
      strip({ key: "goals-head", direction: "row", gap: 8, px: 16, py: 8, align: "center", justify: "between" }, [muted(current.length ? count(current.length, "open goal") : "No open goals"), start()]),
      ...current.map(goalRow),
      over.length
        ? listHeading("Finished", over.length, { key: "goals-over", ...pressable(`Finished, ${over.length}`, act.toggleOver) }, null, ui.icon(state.showOver ? "chevron-down" : "chevron-right", { size: 14, color: "icon-weak" }))
        : null,
      ...(state.showOver ? over.map(goalRow) : []),
    ])
  }

  const detail = (goal: GoalView) => {
    const sending = state.sending !== undefined
    const approval = goal.status === "awaiting_approval"
    const name = (sessionID: string) => goal.names[sessionID] ?? "Agent"
    const cancel = () => button("goal-cancel-run", "Cancel goal", "danger", sending, () => act.cancel(goal))

    const asks = (step: GoalStep) => !!step.ask && !isOver(goal)
    const lookFor = (step: GoalStep) => (asks(step) ? NEEDS_YOU : STEP_LOOKS[step.state])
    const waits = (step: GoalStep) => {
      const on = ["waiting", "ready", "blocked"].includes(step.state) ? goal.steps.filter((other) => step.after.includes(other.id) && other.state !== "done") : []
      if (!on.length) return null
      // The check of a split waits for every part, which is no list to read.
      const names = goal.kind === "split" && on.length > 3 ? `${on.length} parts` : fit(on.map((other) => other.title).join(", "))
      return small(`Waits for ${names}`, { color: "text-muted" })
    }
    const row = (step: GoalStep, look: Look, lines: Child[]) => {
      const session = step.state === "reviewing" ? (step.reviewer ?? step.worker) : (step.worker ?? step.reviewer)
      return listRow(
        { key: `step:${step.id}`, ...(session ? pressable(`${step.title}, ${look.label}`, () => act.session(session, name(session))) : {}) },
        glyph({ status: look.like }),
        [
          title(fit(step.title)),
          ...lines,
          step.reason && step.state !== "done" ? muted(fit(step.reason), { selectable: true, color: step.state === "failed" || step.state === "blocked" ? "status-danger" : "text-muted" }) : null,
        ],
        [word(look)],
      )
    }

    const stepRow = (step: GoalStep) =>
      row(step, lookFor(step), [
        small(
          dots(
            step.role,
            step.worker && name(step.worker),
            step.reviewer && `reviewed by ${name(step.reviewer)}`,
            !step.review && "not reviewed",
            step.rounds > 0 && count(step.rounds, "review round"),
          ),
        ),
        waits(step),
        // The plan is approved by what its agents are told to do.
        approval ? muted(fit(step.brief), { selectable: true }) : null,
        step.result ? muted(fit(step.result), { selectable: true }) : null,
      ])

    const theoryRow = (step: GoalStep) =>
      row(step, asks(step) ? NEEDS_YOU : theoryLook(step), [
        step.worker ? small(dots(name(step.worker), step.reviewer && `challenged by ${name(step.reviewer)}`)) : null,
        approval && step.state === "waiting" ? muted(fit(step.brief), { selectable: true }) : null,
        step.result ? muted(fit(`Investigator: ${step.result}`), { selectable: true, maxLines: 6 }) : null,
        step.challenge ? muted(fit(`Challenger: ${step.challenge}`), { selectable: true, maxLines: 6 }) : null,
      ])

    // A part in short: its files say what it is, and the recipe how.
    const partRow = (step: GoalStep) =>
      row(step, lookFor(step), [
        small(fit(step.files!.join(", ")), { maxLines: 2 }),
        step.worker ? small(dots(name(step.worker), step.reviewer && `reviewed by ${name(step.reviewer)}`, step.rounds > 0 && count(step.rounds, "review round"))) : null,
        waits(step),
        approval && state.showBriefs ? muted(fit(step.brief), { selectable: true }) : null,
      ])

    const decision = (step: GoalStep) =>
      strip({ key: `decide:${step.id}`, direction: "col", gap: 8, px: 16, py: 10, fill: "surface-1", role: "group", label: `Decide about ${step.title}` }, [
        title(fit(step.ask!), { selectable: true }),
        buttons([
          button(`accept:${step.id}`, "Accept", "primary", sending, () => act.decide(goal, step, "accept")),
          button(`again:${step.id}`, "One more round", "neutral", sending, () => act.decide(goal, step, "again")),
          button(`stop:${step.id}`, "Stop", "danger", sending, () => act.decide(goal, step, "stop")),
        ]),
      ])

    const rows = (steps: GoalStep[], draw: (step: GoalStep) => UiNode) => steps.flatMap((step) => [draw(step), asks(step) ? decision(step) : null])
    const noPlan = () => (goal.steps.length ? null : strip({ key: "no-plan", direction: "row", px: 16, py: 11 }, [muted("No plan yet")]))
    const section = (key: string, head: string, content: string) =>
      strip({ key, direction: "col", gap: 6, px: 16, py: 12 }, [
        title(fit(head), { weight: "medium", color: "text-strong" }),
        muted(fit(content), { color: "text-base", selectable: true }),
      ])

    const theories = goal.steps.filter((step) => step.theory)
    const conclusion = () => {
      if (!goal.conclusion) return null
      const cause = theories.find((step) => step.id === goal.conclusion!.theory)
      return section("cause", cause ? `Cause: ${cause.title}` : "No theory survived", goal.conclusion.text)
    }

    const bug = () => {
      const fix = goal.steps.filter((step) => !step.theory)
      return [
        listHeading("Theories", theories.length),
        noPlan(),
        ...rows(theories, theoryRow),
        fix.length ? listHeading("Fix", fix.length) : null,
        ...rows(fix, stepRow),
      ]
    }

    const split = () => {
      const parts = goal.steps.filter((step) => step.files)
      const total = partsOf(goal).length
      const rank = (step: GoalStep) => (asks(step) || step.state === "failed" || step.state === "blocked" ? 0 : step.state === "working" || step.state === "reviewing" ? 1 : 2)
      const finished = parts.filter((step) => step.state === "done" || step.state === "cancelled")
      const open = parts.filter((step) => !finished.includes(step)).sort((a, b) => rank(a) - rank(b))
      const check = goal.steps.filter((step) => !step.files)
      const recipe = goal.recipe ? section("recipe", "Recipe for every part", goal.recipe) : null
      return [
        approval ? recipe : null,
        listHeading("Parts", total),
        noPlan(),
        approval || !total
          ? null
          : strip({ key: "progress", direction: "col", gap: 8, px: 16, py: 12 }, [
              title(progressOf(goal), { tabular: true }),
              ui.progressBar({ w: "full", value: doneOf(parts), max: total, height: 6, tone: "accent", label: "Parts done" }),
            ]),
        ...rows(open, partRow),
        finished.length
          ? listHeading("Finished", finished.length, { key: "parts-done", ...pressable(`Finished parts, ${finished.length}`, act.toggleParts) }, null, ui.icon(state.showParts ? "chevron-down" : "chevron-right", { size: 14, color: "icon-weak" }))
          : null,
        ...(state.showParts ? rows(finished, partRow) : []),
        check.length ? strip({ key: "check-head", direction: "row", px: 16, py: 8, role: "heading" }, [small("Then, over all of it", { color: "text-muted" })]) : null,
        ...rows(check, stepRow),
        approval ? null : recipe,
      ]
    }

    const look = lookOf(goal)
    const kind = goal.kind && kindName(goal.kind)
    return body(goal.id, [
      strip({ key: "goal-nav", direction: "row", px: 8, py: 4 }, [
        ui.button({ key: "goal-back", text: "All goals", icon: "arrow-left", size: "small", variant: "ghost-muted", onPress: on(() => act.show(undefined)) }),
      ]),
      strip({ key: "goal-head", direction: "col", gap: 8, px: 16, py: 12 }, [
        text(fit(goal.title), { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", selectable: true }),
        ui.row({ gap: 6, align: "center" }, [glyph({ status: look.like }), word(look), kind ? small(kind, { color: "text-muted" }) : null]),
        goal.reason ? muted(fit(goal.reason), { selectable: true }) : null,
        isOver(goal) || approval
          ? null
          : buttons([
              goal.status === "paused"
                ? button("goal-resume", "Resume", "neutral", sending, () => act.pause(goal, false))
                : button("goal-pause", "Pause", "neutral", sending, () => act.pause(goal, true)),
              cancel(),
            ]),
      ]),
      approval
        ? strip({ key: "approval", direction: "col", gap: 8, px: 16, py: 12 }, [
            title(goal.conclusion ? "The fix waits for your approval" : "The plan waits for your approval", { weight: "medium", color: "text-strong" }),
            buttons([
              button("goal-approve", "Approve", "primary", sending, () => act.approve(goal)),
              cancel(),
              goal.kind === "split" ? button("goal-briefs", state.showBriefs ? "Hide briefs" : "Show briefs", "ghost-muted", false, act.toggleBriefs) : null,
            ]),
            state.change
              ? kit.inputBar(
                  ui.field({
                    key: `change:${goal.id}`,
                    grow: 1,
                    shrink: true,
                    minW: 0,
                    mt: 2,
                    mb: 6,
                    variant: "bare",
                    editor: state.change,
                    multiline: true,
                    maxH: 160,
                    placeholder: "What should change?",
                    label: "What should change in the plan",
                    readOnly: sending,
                    keys: ["Enter", "Shift+Enter"],
                    onSubmit: on(() => act.change(goal)),
                  }),
                  button("goal-change", "Ask for changes", "neutral", sending || !state.change.Text().trim(), () => act.change(goal)),
                )
              : null,
          ])
        : null,
      conclusion(),
      strip({ key: "about", direction: "col", gap: 6, px: 16, py: 12 }, [
        text(fit(goal.text), { size: 13, lineHeight: 20, color: "text-base", selectable: true }),
        goal.coordinator
          ? ui.row({ key: "coordinator", radius: 6, px: 6, py: 4, ml: -6, ...pressable(`Go to ${name(goal.coordinator)}'s session`, () => act.session(goal.coordinator!, name(goal.coordinator!))), help: "Go to session" }, [
              muted(`Led by ${name(goal.coordinator)}`),
            ])
          : null,
        // A bug hunt merges nothing until there is a fix.
        goal.branch && (goal.kind !== "bug" || goal.steps.some((step) => !step.theory)) ? small(`Branch ${fit(goal.branch)}`, { selectable: true }) : null,
        goal.pr
          ? buttons([button("goal-pr-view", "View PR", "neutral", false, () => act.viewPr(goal.pr!))])
          : goal.status === "done" && goal.branch && issueOfGoal(goal.text) && goal.steps.some((step) => !step.theory && step.state === "done")
            ? buttons([button("goal-pr", "Open PR", "primary", sending, () => act.openPr(goal))])
            : null,
      ]),
      strip({ key: "cost", direction: "col", gap: 8, px: 16, py: 12 }, [
        ui.row({ w: "full", gap: 8, align: "center" }, [
          ui.col({ grow: 1, shrink: true, minW: 0 }, [title(goal.budget === undefined ? `${spentOf(goal)} spent, no limit` : costOf(goal), { tabular: true })]),
          isOver(goal) ? null : button("goal-limit-change", "Change limit", "neutral", sending, () => act.limit(goal)),
        ]),
        goal.budget === undefined
          ? null
          : ui.progressBar({
              w: "full",
              value: Math.min(goal.spent, goal.budget),
              max: goal.budget,
              height: 6,
              tone: goal.spent >= goal.budget ? "danger" : goal.spent >= goal.budget * 0.8 ? "warning" : "accent",
              label: "Spending limit used",
            }),
        goal.unpriced ? small("Part of the work ran on a model without a known price.", { color: "text-muted" }) : null,
      ]),
      ...(goal.kind === "bug" ? bug() : goal.kind === "split" ? split() : [listHeading("Steps", goal.steps.length), noPlan(), ...rows(goal.steps, stepRow)]),
      goal.notes.length ? listHeading("Notes", goal.notes.length) : null,
      ...goal.notes.map((note) =>
        strip({ key: `note:${note.id}`, direction: "col", gap: 4, px: 16, py: 10 }, [
          muted(fit(note.text), { color: "text-base", selectable: true }),
          small(dots(note.agent && (goal.names[note.agent] ?? note.agent), ago(note.at, now))),
        ]),
      ),
    ])
  }

  const { goals, goalsProblem } = data
  if (!goals)
    return body("", [
      goalsProblem
        ? message("circle-exclamation", "The goals did not load", goalsProblem, ui.button({ key: "retry", text: "Try again", size: "small", variant: "neutral", onPress: on(act.retry) }))
        : ui.col({ w: "full", grow: 1, center: true, py: 48 }, [ui.loader({ size: 16 })]),
    ])
  const opened = goals.find((goal) => goal.id === state.open)
  if (opened) return detail(opened)
  if (goals.length) return list(goals)
  return body("", [message("task", "No goals yet", "A goal is split into steps that your agents work through once you approve the plan.", start())])
}
