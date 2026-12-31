/** @jsxImportSource @opentui/solid */
import { formatAnswer } from "./answer.js"
import { Activity } from "./Activity.js"
import { sameURL } from "../action-text.js"
import type { ActivityItem } from "../activity.js"
import { RGBA, TextAttributes } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack } from "solid-js"
import { emptySnapshot, shareStructure, type Snapshot } from "../board.js"
import { countsOf } from "../sync.js"
import { createAccounts } from "./accounts.js"
import { Restart } from "./Restart.js"
import { createReview, type ReviewEntry } from "./Review.js"
import { createItems } from "./Items.js"
import { fitStart } from "./fit.js"
import { readableLog } from "./log.js"
import { errorText as message } from "../refusal.js"
import type { ProjectChoice } from "./host.js"
import { projectAccountLabel } from "./project-accounts.js"
import { NO_ACCOUNT } from "./project-accounts.js"
import { buildRoadmap, outline, ROADMAP_PARTS, roadmapParts, treeLines, unfoldTo, type OutlineRow } from "../roadmap.js"
import { isActive, lastSeen } from "../agents.js"
import { workLine, workSections } from "../work.js"
import { markedName } from "../role-marks.js"
import { resumeLine, shownStops, type ResumeRow } from "../resume-text.js"
import { canArchive, deletionScope, TASK_STATUSES, taskTone, type Task, type TaskTone } from "../tasks.js"
import { compactSpend, spendParts, tokenCount, type Totals } from "../usage.js"
import { createSpend } from "./spend.js"
import { createTemplates } from "./Templates.js"
import type { BoardHost, NotificationState } from "./host.js"

type Tone = "success" | "warning" | "danger" | "accent" | "neutral"
type Tab = "prs" | "issues" | "questions" | "roadmap" | "agents" | "activity"

const TABS: { id: Tab; label: string; key: string }[] = [
  { id: "prs", label: "PRs", key: "1" },
  { id: "issues", label: "Issues", key: "2" },
  { id: "questions", label: "Questions", key: "3" },
  { id: "roadmap", label: "Roadmap", key: "4" },
  { id: "agents", label: "Agents", key: "5" },
  { id: "activity", label: "Activity", key: "6" },
]

const [now, setNow] = createSignal(Date.now())

const age = (at: number) => {
  const s = Math.max(0, Math.round((now() - at) / 1000))
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** What the project dialog resolves with when its Accounts action is picked. Not a path, so it cannot be a project. */
const ACCOUNTS = "\0accounts"

/** A task's status as one character, which its color completes. */
const GLYPHS: Record<Task["status"], string> = {
  waiting_human: "!",
  blocked: "✗",
  in_review: "●",
  ready: "✓",
  verifying: "●",
  working: "●",
  pending: "○",
  paused: "○",
  completed: "✓",
  cancelled: "✗",
}

/** What the Questions tab says about notifications, in each state. */
const NOTIFICATIONS: Record<NotificationState, string> = {
  off: "Notify me about new questions",
  on: "Notifications are on",
  blocked: "Notifications are blocked. Allow them for this site in your browser's settings.",
  insecure: "Notifications need https or localhost.",
  unsupported: "This browser cannot show notifications from this page.",
}

/** The board: PRs, questions, roadmap and the queue. It only talks to the program around it through `host`. */
export function Board(props: { host: BoardHost }) {
  const host = props.host
  const api = host.api
  const theme = host.theme
  // A phone has about 35 columns. Labels never wrap there: a label that does not fit ends in an ellipsis, and only prose wraps.
  const narrow = () => host.columns() < 70
  // On a touch screen a selected row looks like a hovered one, and nothing is hovered: it shows only once a key has moved it.
  const [keyed, setKeyed] = createSignal(false)
  const lit = (selected: boolean) => selected && (!host.touch() || keyed())
  const [snapshot, setSnapshot] = createSignal<Snapshot>(emptySnapshot)
  const snapTasks = createMemo(() => snapshot().tasks)
  const snapEntries = createMemo(() => snapshot().entries)
  const snapQuestions = createMemo(() => snapshot().questions)
  const snapStates = createMemo(() => snapshot().states)
  const snapAgents = createMemo(() => snapshot().agents)
  const workByTask = createMemo(() => new Map((snapshot().work ?? []).map((item) => [item.task, item])))
  const snapQueue = createMemo(() => snapshot().queue)
  const [tab, setTab] = createSignal<Tab>("prs")
  const [selectedTask, setSelectedTask] = createSignal<string | undefined>()
  /** The roadmap's rows that were folded or unfolded, by key, and the part of its progress bar it is cut down to. */
  const [toggled, setToggled] = createSignal<ReadonlySet<string>>(new Set<string>())
  const [part, setPart] = createSignal<TaskTone | undefined>()
  const [selectedPr, setSelectedPr] = createSignal<string | undefined>()
  const [feed, setFeed] = createSignal<ActivityItem[]>([])
  const [feedLimit, setFeedLimit] = createSignal(100)
  const [selectedItem, setSelectedItem] = createSignal<string | undefined>()

  const { spend, load: loadSpend, reset: resetSpend } = createSpend(api)
  let latest = 0
  let lastLoad = 0
  let inFlight = false
  let again = false
  let unsubscribe: (() => void) | undefined
  const subscribe = () => {
    unsubscribe?.()
    unsubscribe = api.onUpdated(load)
  }
  // A board nobody looks at does not ask the server for anything: the change is remembered and loaded when it is shown again.
  const hidden = () => host.visible?.() === false
  const load = () => {
    if (hidden()) return
    if (tab() === "agents" || tab() === "roadmap") loadSpend()
    // The repository's lists are read from the host only while one of them is on screen.
    if (tab() !== "questions" && tab() !== "activity") void items.load(tab() === "prs" || tab() === "issues")
    // One request at a time: what arrives while one is out is a single request after it, however many events came.
    if (inFlight) {
      again = true
      return
    }
    inFlight = true
    again = false
    lastLoad = Date.now()
    const ticket = ++latest
    if (tab() === "activity")
      void api
        .activity?.()
        .then((next) => {
          if (ticket !== latest) return
          // An item never changes, so the rows that are known keep their objects and are not drawn again.
          setFeed((previous) => {
            const known = new Map(previous.map((item) => [item.id, item]))
            const items = next.map((item) => known.get(item.id) ?? item)
            return items.length === previous.length && items.every((item, index) => item === previous[index]) ? previous : items
          })
        })
        // A server that does not keep a feed leaves the tab empty.
        .catch(() => undefined)
    // Only what the open tab shows is loaded (and what every tab shows); a tab that is opened loads its own part then.
    void api
      .list(tab())
      .then((next) => {
        if (ticket === latest) setSnapshot((previous) => shareStructure(previous, next))
      })
      .catch(() => {
        if (ticket === latest) subscribe()
      })
      .finally(() => {
        inFlight = false
        if (again) load()
      })
  }
  createEffect(
    on(
      () => host.directory(),
      () => {
        // The last board of this project, if the host kept one, is shown at once and replaced when the fresh one arrives.
        setSnapshot(api.cached?.(host.directory()) ?? emptySnapshot)
        setSelectedTask(undefined)
        setToggled(new Set<string>())
        setPart(undefined)
        setFeed([])
        resetSpend()
        items.reset()
        subscribe()
        // A request still out is for the project that was left: the new one gets its own.
        inFlight = false
        load()
      },
    ),
  )
  // A tab that is opened loads what it shows, at once. Only the parts the board does not already hold travel.
  createEffect(on(tab, () => load(), { defer: true }))
  createEffect(
    on(
      () => !hidden(),
      (shown) => {
        if (shown) load()
      },
      { defer: true },
    ),
  )
  onCleanup(() => unsubscribe?.())
  // The poll keeps fresh what no event announces: the load figures, and which agents are at work. Events make most loads
  // needless, and a quiet board (nothing queued, not on the Agents tab) is looked at less often.
  const quiet = () => tab() !== "agents" && snapQueue().jobs.length === 0
  const clock = setInterval(() => {
    if (Date.now() - lastLoad >= (quiet() ? 14_000 : 3000)) load()
  }, 5000)
  const ticker = setInterval(() => {
    if (!hidden()) setNow(Date.now())
  }, 1000)
  onCleanup(() => {
    clearInterval(clock)
    clearInterval(ticker)
  })

  const ramp = (urgency: number) => {
    const [from, to, at] =
      urgency < 0.5
        ? [theme.error, theme.warning, urgency / 0.5]
        : [theme.warning, theme.success, (urgency - 0.5) / 0.5]
    const mix = (a: number, b: number) => a + (b - a) * at
    return RGBA.fromValues(mix(from.r, to.r), mix(from.g, to.g), mix(from.b, to.b), 1)
  }
  const treeGray = RGBA.fromValues(0.5, 0.5, 0.5, 1)
  // OpenTUI's scrollbars are dark grey on dark by default; on a light page they need the theme's own.
  const scrollbar = () => (theme.scrollbar ? { trackOptions: { backgroundColor: theme.scrollbar.track, foregroundColor: theme.scrollbar.thumb } } : undefined)
  const color = (tone: Tone | "muted") => {
    if (tone === "muted" || tone === "neutral") return theme.text.muted
    if (tone === "success") return theme.success
    if (tone === "warning") return theme.warning
    if (tone === "accent") return theme.info
    return theme.error
  }

  const openSession = (sessionID: string | null, label: string, missing = "The agent must call board_pr_status once more.") => {
    if (!sessionID) {
      host.toast(`${label} has no session recorded. ${missing}`.trim(), "warning")
      return
    }
    if (host.navigation.isShowingSession(sessionID)) {
      host.toast(`${label} belongs to this session`)
      host.navigation.releaseFocus()
      return
    }
    try {
      if (host.navigation.openSession(sessionID)) host.navigation.releaseFocus()
      else host.toast("This view cannot open agent sessions", "warning")
    } catch (error) {
      host.toast(`Could not open the session: ${message(error)}`, "error")
    }
  }

  const revealTask = (id: string) => {
    setTab("roadmap")
    setPart(undefined)
    setToggled((now) => unfoldTo(snapTasks(), now, id))
    setSelectedTask(id)
    setTimeout(() => {
      const index = roadmapRows().findIndex((row) => row.key === id)
      if (index >= 0) (mainScroll as any)?.scrollTo?.(Math.max(0, roadmapLine(index) - 2))
    }, 50)
  }

  const deleteTask = async (task: Task) => {
    const { subtasks, prs } = deletionScope(snapTasks(), snapEntries(), task.id)
    const effects = [
      subtasks.length ? `${subtasks.length} subtask${subtasks.length === 1 ? "" : "s"}` : "",
      prs.length ? `${prs.length} PR${prs.length === 1 ? "" : "s"} on the board (${prs.map((e) => (e.pr ? `#${e.pr}` : "PR")).join(", ")})` : "",
    ].filter(Boolean)
    const choice = await host.dialogs.select<"cancel" | "delete">({
      title: `Delete "${task.title}"?`,
      options: [
        { title: "Cancel", value: "cancel" },
        {
          title: "Delete task",
          value: "delete",
          description: effects.length ? `also removes ${effects.join(" and ")}; the PRs stay open on their host` : "cannot be undone",
        },
      ],
    })
    if (choice !== "delete") return
    try {
      await api.deleteTask({ id: task.id })
      setSelectedTask(undefined)
      load()
      host.toast(`Deleted "${task.title}"`, "success")
    } catch (error) {
      host.toast(`Could not delete: ${message(error)}`, "error")
    }
  }

  const pickTask = async (task: Task) => {
    const prs = snapEntries().filter((e) => e.task === task.id)
    const used = spend()?.tasks[task.id]
    const archivable = canArchive(snapTasks(), task)
    const about = items.about((action) => action.taskID === task.id)
    const choice = await host.dialogs.select<string>({
      title: task.title,
      options: [
        ...(about ? [{ title: about.title, value: "about" }] : []),
        ...(workByTask().has(task.id) ? [{ title: toggled().has(`work:${task.id}`) ? "Hide progress" : "Show progress", value: "work" }] : []),
        { title: "Copy title", value: "copy" },
        { title: "Go to session", value: "session", disabled: !task.sessionID },
        ...(archivable ? [{ title: "Archive task", value: "archive" }] : []),
        { title: "Delete task", value: "delete" },
        ...prs.map((e, index) => ({
          title: prs.length === 1 ? "Open PR" : e.pr ? `Open PR #${e.pr}` : `Open PR ${index + 1}`,
          value: `pr:${e.url}`,
        })),
        // Short rows: a menu does not wrap one, and a phone is narrow.
        ...(used ? [compactSpend(used), spendParts(used).slice(0, 2).join(" · "), spendParts(used).slice(2, 4).join(" · ")].map((title, index) => ({ title, value: `usage:${index}`, disabled: true })) : []),
      ],
    })
    if (choice === "work") fold(`work:${task.id}`)
    else if (choice === "session") openSession(task.sessionID, "This task")
    else if (choice === "about") about!.open()
    else if (choice === "copy") {
      if (host.navigation.copy(task.title)) host.toast(`Copied "${task.title}"`, "success")
      else host.toast("Could not copy to the clipboard", "warning")
    } else if (choice === "delete") await deleteTask(task)
    else if (choice === "archive") {
      try {
        await api.archive({ id: task.id })
        setSelectedTask(undefined)
        load()
        host.toast(`Archived "${task.title}"`, "success")
      } catch (error) {
        host.toast(`Could not archive: ${message(error)}`, "error")
      }
    } else if (choice?.startsWith("pr:")) {
      const entry = prs.find((e) => `pr:${e.url}` === choice)
      if (entry) await pick(entry)
    }
  }

  const pick = async (entry: ReviewEntry) => {
    if (busy()) return
    setBusy(true)
    const opened = await review.open(entry).finally(() => setBusy(false))
    if (opened !== "unsupported") return
    // A server from before the review window: the menu it had.
    const owner = snapTasks().find((t) => t.id === entry.task)
    const choice = await host.dialogs.select<"browser" | "session" | "task">({
      title: `${entry.pr ? `#${entry.pr} ` : ""}${entry.title}`,
      options: [
        { title: "Open PR in browser", value: "browser" },
        { title: "Go to session", value: "session", disabled: !entry.sessionID },
        { title: "Reveal task", value: "task", disabled: !owner },
      ],
    })
    if (choice === "browser") host.navigation.openUrl(entry.url)
    if (choice === "session") openSession(entry.sessionID, entry.pr ? `PR #${entry.pr}` : "This PR")
    if (choice === "task") revealTask(entry.task)
  }

  /** A proposed wish stands first, in the words a yes would add. */
  const bodyOf = (q: { context: string; wish?: string }, empty: string) =>
    [q.wish && `Standing wish: ${q.wish}`, q.context.trim() || (q.wish ? "" : empty)].filter(Boolean).join("\n\n")

  const QuestionHeader = (props: { q: { question: string; context: string; wish?: string }; hint: string; flat?: boolean }) => {
    const body = bodyOf(props.q, "The agent gave no context.")
    const estimatedLines = body.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 70)), 0)
    return (
      <box flexDirection="column" flexShrink={0}>
        <box flexDirection="row" justifyContent="space-between" gap={2}>
          <text attributes={TextAttributes.BOLD} flexGrow={1} flexShrink={1} wrapMode="word" paddingRight={2} fg={theme.text.base}>
            {props.q.question}
          </text>
          <text flexShrink={0} paddingLeft={1} paddingRight={1} fg={color("muted")}>
            {props.hint}
          </text>
        </box>
        <Show
          when={!props.flat && estimatedLines > 12}
          fallback={
            <box marginTop={1} flexShrink={0}>
              <text wrapMode="word" fg={color("muted")}>
                {body}
              </text>
            </box>
          }
        >
          <scrollbox height={12} marginTop={1} flexShrink={0} scrollbarOptions={scrollbar()}>
            <text wrapMode="word" fg={color("muted")}>
              {body}
            </text>
          </scrollbox>
        </Show>
      </box>
    )
  }

  const askText = (q: Parameters<typeof QuestionHeader>[0]["q"], heading: string, placeholder: string, initial = "") =>
    new Promise<string | undefined>((resolve) => {
      let done = false
      const finish = (value: string | undefined) => {
        if (done) return
        done = true
        host.dialogs.clear()
        resolve(value?.trim() ? value.trim() : undefined)
      }
      let typed = initial
      setDialogKeys(undefined)
      host.dialogs.show(
        () => (
          <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
            <QuestionHeader q={q} hint="esc" />
            <box marginTop={1} flexShrink={0}>
              <text fg={theme.info}>{heading}</text>
            </box>
            <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1} flexShrink={0}>
              <input
                focused
                value={initial}
                maxLength={4000}
                textColor={theme.text.base}
                focusedTextColor={theme.text.base}
                placeholderColor={theme.text.muted}
                placeholder={placeholder}
                onInput={(value: string) => (typed = value)}
                onSubmit={(value: string) => finish(value ?? typed)}
              />
            </box>
          </box>
        ),
        () => finish(undefined),
        { size: "large" },
      )
    })

  const Markdown = host.Markdown

  const [busy, setBusy] = createSignal(false)
  const [selectedId, setSelectedId] = createSignal<string | undefined>()
  type DialogKeys = { up?: () => void; down?: () => void; enter?: () => void }
  const [dialogKeys, setDialogKeys] = createSignal<DialogKeys | undefined>()
  host.commands(() => [
    { id: "the-board.dialog.up", bind: "up", hidden: true, dialog: true, enabled: () => !!dialogKeys()?.up, run: () => void dialogKeys()?.up?.() },
    { id: "the-board.dialog.down", bind: "down", hidden: true, dialog: true, enabled: () => !!dialogKeys()?.down, run: () => void dialogKeys()?.down?.() },
    { id: "the-board.dialog.enter", bind: "return", hidden: true, dialog: true, enabled: () => !!dialogKeys()?.enter, run: () => void dialogKeys()?.enter?.() },
  ])
  // The accounts the board signs in to git hosts with, and which one this project uses on each host.
  const accountsScreen = createAccounts({ host, resetKeys: () => setDialogKeys(undefined) })
  const review = createReview({
    host,
    scrollbar,
    keyed,
    setKeyed,
    resetKeys: () => setDialogKeys(undefined),
    openSession: (entry) => openSession(entry.sessionID, entry.pr ? `PR #${entry.pr}` : "This PR"),
    revealTask: (entry) => revealTask(entry.task),
    hasTask: (entry) => snapTasks().some((t) => t.id === entry.task),
    merged: () => load(),
    work: () => items.review,
  })
  const items = createItems({
    host,
    scrollbar,
    lit,
    setKeyed,
    narrow,
    now,
    setDialogKeys,
    ask: (q, heading, placeholder) => askText(q, heading, placeholder),
    openSession: (sessionID, label) => openSession(sessionID, label, ""),
    revealTask,
    entries: snapEntries,
    openPull: (entry) => void pick(entry),
    signIn: () => void accountsScreen.switchAccount(account()),
    reveal: (id) => (mainScroll as any)?.scrollChildIntoView?.(id),
  })
  /** The tabs there are: a server without issues has no Issues tab. */
  const tabs = () => (items.unsupported() ? TABS.filter((item) => item.id !== "issues") : TABS)
  const askAgent = async (q: Parameters<typeof QuestionHeader>[0]["q"], id: string, text: string) => {
    type State = { status: "waiting" } | { status: "done"; reply: string } | { status: "error"; message: string }
    const [state, setState] = createSignal<State>({ status: "waiting" })
    let closed = false
    let close = () => {}
    const closedWindow = new Promise<void>((resolve) => {
      close = () => {
        if (closed) return
        closed = true
        setDialogKeys(undefined)
        host.dialogs.clear()
        resolve()
      }
    })

    setDialogKeys({ enter: () => void (state().status !== "waiting" && close()) })
    host.dialogs.show(
      () => {
        const replyText = () => {
          const current = state()
          return current.status === "done" ? current.reply : current.status === "error" ? current.message : ""
        }
        const long = () => replyText().split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 70)), 0) > 12
        return (
          <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
            <QuestionHeader q={q} hint="esc" />
            <box marginTop={1} flexShrink={0}>
              <text fg={theme.info}>You asked:</text>
            </box>
            <text wrapMode="word" fg={theme.text.base}>
              {text}
            </text>
            <box marginTop={1} flexShrink={0}>
              <text fg={theme.info}>{state().status === "error" ? "Failed:" : "The agent:"}</text>
            </box>
            <Show when={state().status !== "waiting"} fallback={<text fg={color("muted")}>Waiting for the agent</text>}>
              <Show
                when={long()}
                fallback={
                  <Show when={state().status === "error"} fallback={<Markdown content={replyText()} />}>
                    <text wrapMode="word" fg={color("danger")}>
                      {replyText()}
                    </text>
                  </Show>
                }
              >
                <scrollbox height={12} flexShrink={0} scrollbarOptions={scrollbar()}>
                  <Markdown content={replyText()} />
                </scrollbox>
              </Show>
            </Show>
          </box>
        )
      },
      () => close(),
      { size: "large" },
    )

    void api
      .btw({ id, text })
      .then(() => api.list())
      .then((fresh) => {
        const reply = fresh.questions.find((x) => x.id === id)?.thread.filter((m) => m.role === "assistant").at(-1)?.text
        setState({ status: "done", reply: reply ?? "The agent sent no reply." })
        if (closed) host.toast("The agent replied to your side question", "success")
        load()
      })
      .catch((error) => {
        setState({ status: "error", message: message(error) })
        if (closed) host.toast(`Asking the agent failed: ${message(error)}`, "error")
      })

    await closedWindow
  }

  const answerQuestion = async (id: string) => {
    if (busy()) return
    setBusy(true)
    try {
      await runAnswer(id)
    } finally {
      setBusy(false)
    }
  }

  const runAnswer = async (id: string) => {
    const find = () => snapQuestions().find((x) => x.id === id)
    const send = async (run: () => Promise<unknown>, done: string) => {
      try {
        await run()
        host.toast(done, "success")
        load()
      } catch (error) {
        host.toast(`Failed: ${message(error)}`, "error")
      }
    }

    // What is ticked in a question that takes several answers. Kept while the human writes text or asks something in between.
    const [picked, setPicked] = createSignal<ReadonlySet<number>>(new Set())
    const labels = (q: { options: { label: string }[] }) => q.options.filter((_, index) => picked().has(index)).map((option) => option.label)

    for (;;) {
      const q = find()
      if (!q || q.status !== "pending") {
        host.toast("That question is no longer waiting", "warning")
        return
      }
      const choice = await new Promise<string | undefined>((resolve) => {
        const items: { label: string; value: string; hint?: string; extra?: boolean; recommended?: boolean }[] = [
          ...q.options.map((option, index) => ({
            label: option.label,
            value: `option:${index}`,
            hint: option.description,
            recommended: option.recommended,
          })),
          ...(q.multiple ? [{ label: "Send selected", value: "send", extra: true }] : []),
          { label: q.multiple ? "Add your own text and send" : "Write your own answer", value: "custom", extra: true },
          { label: "Ask the agent about this", value: "btw", extra: true, hint: q.thinking ? "The agent is answering your last side question" : undefined },
        ]
        let done = false
        const finish = (value: string | undefined) => {
          if (done) return
          done = true
          setDialogKeys(undefined)
          host.dialogs.clear()
          resolve(value)
        }
        const [cursor, setCursor] = createSignal(Math.max(0, items.findIndex((item) => item.recommended)))
        const tint = (position: number) => (lit(cursor() === position) ? theme.selected.text : theme.text.base)
        const move = (delta: number) => (setKeyed(true), setCursor((i) => (i + delta + items.length) % items.length))
        const choose = (item: (typeof items)[number]) => {
          if (!q.multiple || item.extra) {
            if (item.value === "send" && picked().size === 0) return host.toast("Nothing is selected", "warning")
            return finish(item.value)
          }
          const index = Number(item.value.slice("option:".length))
          setPicked((old) => {
            const next = new Set(old)
            if (!next.delete(index)) next.add(index)
            return next
          })
        }
        const lead = (item: (typeof items)[number], index: number) =>
          item.extra ? " " : q.multiple ? ` ${picked().has(index) ? "[x]" : "[ ]"} ` : ` ${index + 1}. `
        let optionScroll: any

        setDialogKeys({ up: () => move(-1), down: () => move(1), enter: () => choose(items[cursor()]) })
        host.dialogs.show(
          () => {
            createEffect(() => {
              const position = cursor()
              queueMicrotask(() => optionScroll?.scrollChildIntoView?.(`question-option-${position}`))
            })
            const rows = (text: string, width: number) =>
              text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / width)), 0)
            const wanted =
              rows(q.question, 70) +
              1 +
              rows(bodyOf(q, "The agent gave no context."), 76) +
              1 +
              items.reduce(
                (n, item, index) =>
                  n + rows(item.label, 70) + (item.hint ? 1 + rows(item.hint, 76) + (index < items.length - 1 ? 1 : 0) : 0),
                0,
              )
            const height = Math.max(6, Math.min(wanted, host.rows() - 6))
            return (
              <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
                <scrollbox ref={(el: any) => (optionScroll = el)} height={height} flexShrink={0} scrollbarOptions={scrollbar()}>
                  <QuestionHeader q={q} hint="esc" flat />
                  <box flexShrink={0} marginTop={1} />
                  <For each={items}>
                    {(item, index) => (
                      <box
                        id={`question-option-${index()}`}
                        flexDirection="column"
                        marginBottom={item.hint && index() < items.length - 1 ? 1 : 0}
                        backgroundColor={lit(cursor() === index()) ? theme.selected.background : undefined}
                        onMouseUp={() => choose(item)}
                        onMouseMove={() => setCursor(index())}
                      >
                        <box flexDirection="row">
                          <text flexShrink={0} fg={tint(index())}>
                            {lead(item, index())}
                          </text>
                          <text flexGrow={1} flexShrink={1} wrapMode="word" fg={tint(index())}>
                            {`${item.label}${item.value === "send" ? ` (${picked().size})` : ""}${item.recommended ? " (Recommended)" : ""}`}
                          </text>
                        </box>
                        <Show when={item.hint}>
                          <box flexDirection="row" marginTop={1}>
                            <text flexShrink={0}>{" "}</text>
                            <text flexGrow={1} flexShrink={1} wrapMode="word" fg={color("muted")}>
                              {item.hint}
                            </text>
                          </box>
                        </Show>
                      </box>
                    )}
                  </For>
                </scrollbox>
              </box>
            )
          },
          () => finish(undefined),
          { size: "large", centered: true },
        )
      })
      if (choice === undefined) return

      if (choice.startsWith("option:")) {
        const option = q.options[Number(choice.slice("option:".length))]
        if (option) await send(() => api.answer({ id, answer: option.label }), "Answer sent to the agent.")
        return
      }
      if (choice === "send") {
        await send(() => api.answer({ id, answer: formatAnswer(labels(q)) }), "Answer sent to the agent.")
        return
      }
      if (choice === "custom") {
        const text = await askText(q, "Your answer:", "Type an answer")
        if (text) {
          await send(() => api.answer({ id, answer: formatAnswer(labels(q), text) }), "Answer sent to the agent.")
          return
        }
        continue
      }
      if (choice === "btw") {
        const text = await askText(q, "Ask the agent:", "Your side question")
        if (text) await askAgent(q, id, text)
        continue
      }
    }
  }

  /** A command's output, followed while it runs. The window stays open when the command ends. */
  const watchJob = async (job: { id: string; description: string; sessionID: string | undefined }) => {
    if (busy()) return
    setBusy(true)
    const [raw, setRaw] = createSignal("")
    const [log, setLog] = createSignal<{ state: string; exitCode: number | null; skipped: boolean } | undefined>()
    const [problem, setProblem] = createSignal<string | undefined>()
    let next: number | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let closed = false
    let scroll: any
    let done = () => {}
    const closing = new Promise<void>((resolve) => (done = resolve))
    const close = () => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      setDialogKeys(undefined)
      host.dialogs.clear()
      setBusy(false)
      done()
    }
    const read = async () => {
      let more = true
      try {
        const part = await api.jobLog({ id: job.id, offset: next })
        if (closed) return
        // The start that was left out is said once, by the first read.
        setLog((old) => ({ state: part.state, exitCode: part.exitCode, skipped: old?.skipped || part.skipped }))
        setProblem(undefined)
        // Only what can still be on screen is kept, so a command that prints for hours does not fill the memory.
        if (part.text) setRaw((old) => (old + part.text).slice(-256 * 1024))
        const caughtUp = part.next === next
        next = part.next
        more = part.state !== "finished" || !caughtUp
      } catch (error) {
        if (closed) return
        setProblem(message(error))
      }
      if (more) timer = setTimeout(() => void read(), 1000)
    }
    const cancel = async () => {
      try {
        await api.cancelJob({ id: job.id })
        host.toast(`Cancelled "${job.description}"`, "success")
        load()
      } catch (error) {
        host.toast(`Could not cancel: ${message(error)}`, "error")
      }
    }
    const status = () => {
      const now = log()
      if (!now) return "loading"
      if (now.state === "queued") return "waiting for its turn"
      if (now.state === "running") return "running"
      return now.exitCode === 0 ? "finished" : now.exitCode === null ? "stopped" : `failed (exit ${now.exitCode})`
    }
    setDialogKeys({ up: () => scroll?.scrollBy?.(-3), down: () => scroll?.scrollBy?.(3) })
    host.dialogs.show(
      () => (
        <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
          <box flexDirection="row" justifyContent="space-between" gap={2} flexShrink={0}>
            <text attributes={TextAttributes.BOLD} flexGrow={1} flexShrink={1} wrapMode="none" fg={theme.text.base}>
              {job.description}
            </text>
            <text flexShrink={0} fg={log()?.state === "finished" && log()?.exitCode !== 0 ? color("danger") : log()?.state === "running" ? color("success") : color("muted")}>
              {status()}
            </text>
          </box>
          <scrollbox ref={(el: any) => (scroll = el)} height={Math.max(6, host.rows() - 14)} marginTop={1} flexShrink={0} scrollbarOptions={scrollbar()} stickyScroll stickyStart="bottom">
            <Show when={log()?.skipped}>
              <text fg={color("muted")}>Earlier output is in the log file.</text>
            </Show>
            <text wrapMode="char" fg={raw() ? theme.text.base : color("muted")}>
              {raw() ? readableLog(raw()) : log() ? "No output yet." : ""}
            </text>
          </scrollbox>
          <Show when={problem()}>
            <text wrapMode="word" fg={color("danger")}>{problem()}</text>
          </Show>
          <box flexDirection="row" gap={3} marginTop={1} flexShrink={0}>
            <Show when={log() && log()?.state !== "finished"}>
              <text fg={color("danger")} onMouseUp={() => void cancel()}>Cancel command</text>
            </Show>
            <Show when={job.sessionID}>
              <text
                fg={theme.action}
                onMouseUp={() => {
                  close()
                  openSession(job.sessionID!, `"${job.description}" (${job.id})`, "")
                }}
              >
                Go to session
              </text>
            </Show>
            <text fg={color("muted")} onMouseUp={close}>Close  esc</text>
          </box>
        </box>
      ),
      close,
      { size: "large", centered: true },
    )
    void read()
    await closing
  }

  const run = async (work: () => Promise<unknown>, done: string, failed: string) => {
    try {
      await work()
      host.toast(done, "success")
      load()
    } catch (error) {
      host.toast(`${failed}: ${message(error)}`, "error")
    }
  }

  const resume = (row: ResumeRow, action: "now" | "stop") => run(() => api.resumeAgent({ sessionID: row.sessionID, action }), action === "now" ? "Continuing" : "Left stopped", "Could not do that")
  const [errorsShown, setErrorsShown] = createSignal<ReadonlySet<string>>(new Set())
  const toggleError = (sessionID: string) => setErrorsShown((shown) => new Set(shown.has(sessionID) ? [...shown].filter((id) => id !== sessionID) : [...shown, sessionID]))

  const pickAgent = async (agent: { sessionID: string; name: string; busy: boolean; resume?: ResumeRow[] }) => {
    const about = items.about((action) => action.sessionID === agent.sessionID)
    const stops = shownStops(agent)
    const of = (row: ResumeRow) => (row.subagent ? ` "${row.subagent}"` : "")
    const choice = await host.dialogs.select<string>({
      title: agent.name,
      options: [
        ...stops.flatMap((row) => [
          ...(row.state === "trying" ? [] : [{ title: `Try${of(row)} again now`, value: `now:${row.sessionID}` }]),
          ...(row.state === "stopped" ? [] : [{ title: `Stop trying${of(row)}`, value: `leave:${row.sessionID}` }]),
        ]),
        ...(about ? [{ title: about.title, value: "about" as const }] : []),
        { title: "Go to session", value: "session" },
        { title: "Send message", value: "message" },
        { title: "Stop agent", value: "stop", disabled: !agent.busy, description: agent.busy ? "ends its current turn; its queued commands go on" : "it is not working now" },
      ],
    })
    const picked = stops.find((row) => choice === `now:${row.sessionID}` || choice === `leave:${row.sessionID}`)
    if (picked) await resume(picked, choice!.startsWith("now:") ? "now" : "stop")
    if (choice === "about") about!.open()
    if (choice === "session") openSession(agent.sessionID, agent.name, "")
    if (choice === "message") {
      const text = await askText({ question: `Message ${agent.name}`, context: agent.busy ? "It reads the message during its current turn." : "It starts working on the message at once." }, "Your message:", "What should it do?")
      if (text) await run(() => api.messageAgent({ sessionID: agent.sessionID, text }), `Sent to ${agent.name}`, "Could not send")
    }
    if (choice === "stop") await run(() => api.stopAgent({ sessionID: agent.sessionID }), `Stopped ${agent.name}`, "Could not stop")
  }

  const templates = createTemplates({ host, ask: askText })
  const startAgent = async () => {
    const task = await templates.startTask(`It works in ${host.directory() ?? "this project's folder"}, in a session of its own.`)
    if (!task) return
    try {
      const { name } = await api.startAgent({ task })
      host.toast(`Started ${name}`, "success")
      setTab("agents")
      load()
    } catch (error) {
      host.toast(`Could not start: ${message(error)}`, "error")
    }
  }

  const notifications = host.notifications
  const canNotify = () => notifications?.state() === "on" || notifications?.state() === "off"
  const toggleNotifications = async () => {
    if (!notifications || !canNotify()) return
    const before = notifications.state()
    const state = await notifications.toggle()
    if (state !== before) host.toast(state === "off" ? "Notifications are off" : NOTIFICATIONS[state], state === "on" ? "success" : state === "off" ? "info" : "warning")
  }
  createEffect(() => notifications?.showing(tab()))
  // The question of a notification that was clicked opens as soon as it is loaded and no other question is open.
  const [opening, setOpening] = createSignal<string | undefined>()
  if (notifications)
    onCleanup(
      notifications.onOpened((question) => {
        if (question.directory && question.directory !== host.directory()) host.projects?.select(question.directory)
        setTab("questions")
        setSelectedId(question.id)
        setOpening(question.id)
        load()
      }),
    )
  createEffect(() => {
    const id = opening()
    if (!id || busy() || !snapQuestions().some((q) => q.id === id && q.status === "pending")) return
    setOpening(undefined)
    void untrack(() => answerQuestion(id))
  })

  const cycle = (delta: number) => {
    const order: Tab[] = tabs().map((t) => t.id)
    setTab((t) => order[(order.indexOf(t) + delta + order.length) % order.length])
  }
  const flip = () => cycle(1)
  const close = () => host.navigation.close()

  const pending = createMemo(() => snapQuestions().filter((q) => q.status === "pending"))
  const selectedIndex = createMemo(() => {
    const index = pending().findIndex((q) => q.id === selectedId())
    return index === -1 ? 0 : index
  })
  const moveSelection = (delta: number) => {
    const list = pending()
    if (list.length === 0) return
    setKeyed(true)
    setSelectedId(list[(selectedIndex() + delta + list.length) % list.length].id)
  }
  const onQuestions = () => tab() === "questions" && !busy() && pending().length > 0
  const onRoadmap = () => tab() === "roadmap" && !busy() && roadmapRows().length > 0
  const onPrs = () => tab() === "prs" && !busy() && prList().length > 0
  const onIssues = () => tab() === "issues" && !busy() && items.hasIssues()
  const roadmapIndex = () => {
    const index = roadmapRows().findIndex((row) => row.key === selectedTask())
    return index === -1 ? 0 : index
  }
  const moveRoadmap = (delta: number) => {
    const rows = roadmapRows()
    if (rows.length === 0) return
    const next = (roadmapIndex() + delta + rows.length) % rows.length
    setKeyed(true)
    setSelectedTask(rows[next].key)
    const scroll = mainScroll as any
    const top = scroll?.scrollTop ?? 0
    const height = scroll?.viewport?.height ?? 10
    const line = roadmapLine(next)
    if (line < top) scroll?.scrollTo?.(line)
    else if (line >= top + height - 1) scroll?.scrollTo?.(line - height + 2)
  }
  const startsArchive = (rows: { archived: boolean }[], i: number) => rows[i].archived && !rows[i - 1]?.archived
  const roadmapLine = (index: number) => {
    const rows = roadmapRows()
    let line = (roadmapHeader as any)?.height ?? 0
    for (let i = 0; i <= index && i < rows.length; i++) {
      const row = rows[i]
      if (startsArchive(rows, i)) line += i === 0 ? 2 : 3
      else if (startsGroup(rows, i)) line += 1
      if (i < index) line += narrow() && row.kind === "task" && spend()?.tasks[row.task.id] ? 2 : 1
    }
    return line
  }
  let roadmapHeader: unknown
  /** An empty line sets a task with others below it apart, and what follows them. */
  const startsGroup = (rows: RoadmapLine[], i: number) => {
    const row = rows[i]
    return i > 0 && row.depth === 0 && !startsArchive(rows, i) && (rows[i - 1].depth > 0 || (row.kind === "task" && !!row.progress && !row.folded))
  }
  const fold = (key: string) =>
    setToggled((now) => {
      const next = new Set(now)
      if (!next.delete(key)) next.add(key)
      return next
    })
  /** Folds or unfolds the selected row, when it is one that folds. */
  const foldSelected = () => {
    const row = roadmapRows()[roadmapIndex()]
    if (row && row.folded !== undefined) fold(row.key)
  }
  const nextPart = () => {
    const tones = [undefined, ...roadmapParts(snapTasks()).map((item) => item.tone)]
    setPart(tones[(tones.indexOf(shownPart()) + 1) % tones.length])
  }
  // The board's own, then those nobody on the board opened.
  const prList = (): ReviewEntry[] => [...groups().flatMap((group) => group.entries), ...items.others()]
  const prIndex = () => {
    const index = prList().findIndex((entry) => entry.url === selectedPr())
    return index === -1 ? 0 : index
  }
  const movePr = (delta: number) => {
    const list = prList()
    if (list.length === 0) return
    const next = (prIndex() + delta + list.length) % list.length
    setKeyed(true)
    setSelectedPr(list[next].url)
    queueMicrotask(() => (mainScroll as any)?.scrollChildIntoView?.(`pr-row-${next}`))
  }
  let mainScroll: { scrollBy: (delta: number) => void } | undefined

  host.commands(() => [
    {
      id: "the-board.answer",
      title: "Answer oldest question",
      palette: true,
      run: () => {
        const next = pending().toSorted((a, b) => a.askedAt - b.askedAt)[0]
        if (next) void answerQuestion(next.id)
        else host.toast("No agent is waiting for you")
      },
    },
    ...(host.projects ? [{ id: "the-board.project", title: "Switch project", bind: "p", palette: true, run: () => void chooseProject() }] : []),
    ...(host.signOut ? [{ id: "the-board.signout", title: "Sign out", bind: "shift+o", palette: true, run: () => host.signOut!() }] : []),
    { id: "the-board.account", title: "Switch account", bind: "a", palette: true, run: () => void accountsScreen.switchAccount(account()) },
    { id: "the-board.tab.prs", title: "Show PRs", bind: "1", run: () => void setTab("prs") },
    { id: "the-board.tab.issues", title: "Show issues", bind: "2", enabled: () => !items.unsupported(), run: () => void setTab("issues") },
    { id: "the-board.tab.questions", title: "Show questions", bind: "3", run: () => void setTab("questions") },
    { id: "the-board.issues.up", title: "Previous issue", bind: "up", hidden: true, enabled: onIssues, run: () => items.move(-1) },
    { id: "the-board.issues.down", title: "Next issue", bind: "down", hidden: true, enabled: onIssues, run: () => items.move(1) },
    { id: "the-board.issues.open", title: "Open selected issue", bind: "return", hidden: true, enabled: onIssues, run: () => items.openSelected() },
    { id: "the-board.issues.reload", title: "Read the issues again", bind: "r", hidden: true, enabled: () => tab() === "issues" && !busy(), run: () => items.refresh() },
    { id: "the-board.tab.next", title: "Next tab", bind: "tab", run: flip },
    { id: "the-board.tab.right", title: "Next tab", bind: "right", hidden: true, run: flip },
    { id: "the-board.tab.left", title: "Previous tab", bind: "left", hidden: true, run: () => cycle(-1) },
    { id: "the-board.tab.roadmap", title: "Show roadmap", bind: "4", run: () => void setTab("roadmap") },
    { id: "the-board.tab.agents", title: "Show agents", bind: "5", run: () => void setTab("agents") },
    { id: "the-board.tab.activity", title: "Show activity", bind: "6", run: () => void setTab("activity") },
    { id: "the-board.activity.up", title: "Previous activity", bind: "up", hidden: true, enabled: onActivity, run: () => void moveItem(-1) },
    { id: "the-board.activity.down", title: "Next activity", bind: "down", hidden: true, enabled: onActivity, run: () => void moveItem(1) },
    { id: "the-board.activity.open", title: "Open selected activity", bind: "return", hidden: true, enabled: onActivity, run: () => void (feed()[itemIndex()] && openItem(feed()[itemIndex()]!)) },
    { id: "the-board.agents.start", title: "Start agent", bind: "n", palette: true, enabled: () => !busy(), run: () => void startAgent() },
    { id: "the-board.agents.up", title: "Previous agent", bind: "up", hidden: true, enabled: onAgents, run: () => void moveAgent(-1) },
    { id: "the-board.agents.down", title: "Next agent", bind: "down", hidden: true, enabled: onAgents, run: () => void moveAgent(1) },
    { id: "the-board.agents.open", title: "Open selected agent", bind: "return", hidden: true, enabled: onAgents, run: () => void (agents()[agentIndex()] && pickAgent(agents()[agentIndex()])) },
    { id: "the-board.prs.up", title: "Previous PR", bind: "up", hidden: true, enabled: onPrs, run: () => void movePr(-1) },
    { id: "the-board.prs.down", title: "Next PR", bind: "down", hidden: true, enabled: onPrs, run: () => void movePr(1) },
    {
      id: "the-board.prs.open",
      title: "Open selected PR",
      bind: "return",
      hidden: true,
      enabled: onPrs,
      run: () => {
        const entry = prList()[prIndex()]
        if (entry) void pick(entry)
      },
    },
    { id: "the-board.roadmap.up", title: "Previous task", bind: "up", hidden: true, enabled: onRoadmap, run: () => void moveRoadmap(-1) },
    { id: "the-board.roadmap.down", title: "Next task", bind: "down", hidden: true, enabled: onRoadmap, run: () => void moveRoadmap(1) },
    {
      id: "the-board.roadmap.open",
      title: "Open selected task",
      bind: "return",
      hidden: true,
      enabled: onRoadmap,
      run: () => {
        const row = roadmapRows()[roadmapIndex()]
        if (row?.kind === "closed") fold(row.key)
        else if (row) void pickTask(row.task)
      },
    },
    { id: "the-board.roadmap.fold", title: "Fold or unfold task", bind: "space", hidden: true, enabled: onRoadmap, run: () => foldSelected() },
    { id: "the-board.roadmap.filter", title: "Show next kind of task", bind: "f", palette: true, enabled: onRoadmap, run: nextPart },
    { id: "the-board.question.up", title: "Previous question", bind: "up", hidden: true, enabled: onQuestions, run: () => void moveSelection(-1) },
    { id: "the-board.question.down", title: "Next question", bind: "down", hidden: true, enabled: onQuestions, run: () => void moveSelection(1) },
    {
      id: "the-board.question.open",
      title: "Open selected question",
      bind: "return",
      hidden: true,
      enabled: onQuestions,
      run: () => {
        const target = pending()[selectedIndex()]
        if (target) void answerQuestion(target.id)
      },
    },
    ...(notifications
      ? [{ id: "the-board.notifications", title: "Turn notifications on or off", bind: "b", palette: true, enabled: () => tab() === "questions" && !busy() && canNotify(), run: () => void toggleNotifications() }]
      : []),
    { id: "the-board.close", title: "Close board", bind: "escape", run: close },
  ])
  const groups = createMemo(() =>
    snapStates()
      .toSorted((a, b) => a.urgency - b.urgency)
      .map((state) => ({ state, entries: snapEntries().filter((e) => e.state === state.id) }))
      .filter((g) => g.entries.length > 0),
  )
  type RoadmapLine = OutlineRow & { prefix: string; archived: boolean }
  /** The chosen part, while it still has tasks. */
  const shownPart = createMemo(() => (roadmapParts(snapTasks()).some((item) => item.tone === part()) ? part() : undefined))
  const roadmapRows = createMemo((): RoadmapLine[] => {
    const rows = outline(snapTasks(), toggled(), shownPart())
    const lines = treeLines(rows)
    const archived = shownPart() ? [] : buildRoadmap(snapTasks()).filter((row) => row.archived)
    return [
      ...rows.map((row, index) => ({ ...row, prefix: lines[index]!, archived: false })),
      ...archived.map((row) => ({ kind: "task" as const, key: row.task.id, ...row })),
    ]
  })

  const agents = createMemo(() => snapAgents())
  const [selectedAgent, setSelectedAgent] = createSignal<string | undefined>()
  const agentIndex = () => {
    const index = agents().findIndex((a) => a.sessionID === selectedAgent())
    return index === -1 ? 0 : index
  }
  const moveAgent = (delta: number) => {
    const list = agents()
    if (list.length === 0) return
    const next = (agentIndex() + delta + list.length) % list.length
    setKeyed(true)
    setHoverItem(undefined)
    setSelectedAgent(list[next].sessionID)
    queueMicrotask(() => (mainScroll as any)?.scrollChildIntoView?.(`agent-row-${next}`))
  }
  // The row under the pointer inside an agent's PRs or Tasks box. Each row is hovered and clicked on its own, so the
  // agent's outline only lights up while the pointer is on the agent box itself.
  const [hoverItem, setHoverItem] = createSignal<string | undefined>()
  const stop = (event: { stopPropagation(): void }) => event.stopPropagation()
  const openAgentPr = (url: string, sessionID: string) => {
    const entry = snapEntries().find((e) => sameURL(e.url, url))
    if (entry) return void pick(entry)
    openSession(sessionID, "This PR")
  }
  const openAgentTask = (id: string, sessionID: string) => {
    const task = snapTasks().find((t) => t.id === id)
    if (task) return void pickTask(task)
    openSession(sessionID, "This task")
  }
  const onAgents = () => tab() === "agents" && !busy() && agents().length > 0

  const onActivity = () => tab() === "activity" && !busy() && feed().length > 0
  const itemIndex = () => {
    const index = feed().findIndex((item) => item.id === selectedItem())
    return index === -1 ? 0 : index
  }
  const moveItem = (delta: number) => {
    const count = Math.min(feed().length, feedLimit())
    if (count === 0) return
    const next = (itemIndex() + delta + count) % count
    setKeyed(true)
    setSelectedItem(feed()[next]!.id)
    queueMicrotask(() => (mainScroll as any)?.scrollChildIntoView?.(`activity-row-${next}`))
  }
  // An item opens what it is about, and the agent's session when that is gone from the board.
  const openItem = (item: ActivityItem) => {
    if (item.kind === "command" && item.job) {
      const known = [...snapQueue().jobs, ...snapQueue().recent].find((job) => job.id === item.job)
      return void watchJob({ id: item.job, description: known?.description ?? item.text, sessionID: item.session })
    }
    if (item.kind === "question" && pending().some((q) => q.id === item.question)) return void answerQuestion(item.question!)
    if (item.kind === "pr") {
      const entry = snapEntries().find((e) => sameURL(e.url, item.url))
      return entry ? void pick(entry) : host.navigation.openUrl(item.url!)
    }
    const task = item.kind === "task" ? snapTasks().find((t) => t.id === item.task) : undefined
    if (task) return void pickTask(task)
    const agent = item.kind === "agent" ? snapAgents().find((a) => a.sessionID === item.session) : undefined
    if (agent) return void pickAgent(agent)
    openSession(item.session ?? null, item.agent ?? "This item", "")
  }
  // One line where it fits, and on a narrow screen as many as its parts need.
  const SpendLines = (props: { label?: string; used: Totals }) => {
    const lines = () => {
      const parts = [...(props.label ? [props.label] : []), ...spendParts(props.used)]
      const width = Math.max(20, host.columns() - 8)
      return parts.reduce<string[]>((out, part) => {
        const last = out.at(-1)
        if (last !== undefined && last.length + 3 + part.length <= width) out[out.length - 1] = `${last} · ${part}`
        else out.push(part)
        return out
      }, [])
    }
    return (
      <box flexDirection="column" flexShrink={0}>
        <For each={lines()}>{(line) => <text wrapMode="none" fg={color("muted")}>{line}</text>}</For>
      </box>
    )
  }
  const ProjectSpend = () => (
    <Show when={spend() && tokenCount(spend()!.total) > 0}>
      <box flexDirection="column" flexShrink={0}>
        <SpendLines label="Project" used={spend()!.total} />
        <Show when={tab() === "roadmap" && tokenCount(spend()!.untied) > 0}>
          <text wrapMode="none" fg={color("muted")}>{`Not tied to a task  ${compactSpend(spend()!.untied)}`}</text>
        </Show>
      </box>
    </Show>
  )

  const Agents = () => (
    <box flexDirection="column" gap={1}>
      <ProjectSpend />
      <text flexShrink={0} fg={theme.action} onMouseUp={() => void startAgent()}>
        {host.touch() ? "Start agent" : "Start agent  n"}
      </text>
      <Show when={agents().length === 0}>
        <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1}>
          <text fg={color("muted")}>No agent is active.</text>
        </box>
      </Show>
      <For each={agents()}>
        {(agent, index) => {
          const selected = () => lit(agentIndex() === index())
          const seen = () => lastSeen(agent, now())
          return (
            <box
              id={`agent-row-${index()}`}
              border
              borderStyle="rounded"
              borderColor={selected() || agent.stuck || shownStops(agent).length ? color("warning") : isActive(agent) ? color("success") : theme.border}
              title={` ${clip(markedName(agent.name, agent.role), 16)} · ${seen()} `}
              flexDirection="column"
              paddingLeft={1}
              paddingRight={1}
              onMouseMove={() => {
                setHoverItem(undefined)
                setSelectedAgent(agent.sessionID)
              }}
              onMouseUp={() => void pickAgent(agent)}
            >
              <Show when={agent.stuck}>
                <text wrapMode="word" fg={color("warning")}>
                  {`Stuck: ${agent.stuck!.reason} · ${age(agent.stuck!.since)}`}
                </text>
              </Show>
              <For each={shownStops(agent)}>
                {(row) => {
                  const open = () => errorsShown().has(row.sessionID)
                  const Choice = (props: { label: string; run: () => void }) => (
                    <text
                      flexShrink={0}
                      fg={theme.action}
                      onMouseUp={(event: { stopPropagation(): void }) => {
                        stop(event)
                        props.run()
                      }}
                    >
                      {props.label}
                    </text>
                  )
                  return (
                    <box flexDirection="column">
                      <text wrapMode="word" fg={color("warning")}>
                        {resumeLine(row, now())}
                      </text>
                      <Show when={open()}>
                        <text wrapMode="word" fg={color("muted")}>
                          {row.error}
                        </text>
                      </Show>
                      <box flexDirection="row" gap={2}>
                        <Show when={row.state !== "trying"}>
                          <Choice label="Try now" run={() => void resume(row, "now")} />
                        </Show>
                        <Show when={row.state !== "stopped"}>
                          <Choice label="Stop trying" run={() => void resume(row, "stop")} />
                        </Show>
                        <Choice label={open() ? "Hide error" : "Show error"} run={() => toggleError(row.sessionID)} />
                      </box>
                    </box>
                  )
                }}
              </For>
              <Show when={spend()?.agents[agent.sessionID]}>
                <SpendLines used={spend()!.agents[agent.sessionID]!} />
              </Show>
              <Show when={agent.tasks.length === 0 && agent.prs.length === 0}>
                <text fg={color("muted")}>Nothing open.</text>
              </Show>
              <Show when={agent.prs.length > 0}>
                <box border borderStyle="rounded" borderColor={theme.border} bottomTitle={` PRs (${agent.prs.length}) `} flexDirection="column" paddingLeft={1} paddingRight={1}>
                  <For each={agent.prs}>
                    {(item) => {
                      const label = () => snapStates().find((s) => s.id === item.state)
                      const key = `pr:${item.url}`
                      const hot = () => hoverItem() === key && !host.touch()
                      return (
                        <box
                          flexDirection={narrow() ? "column" : "row"}
                          backgroundColor={hot() ? theme.selected.background : undefined}
                          onMouseMove={(event: { stopPropagation(): void }) => {
                            stop(event)
                            setSelectedAgent(agent.sessionID)
                            setHoverItem(key)
                          }}
                          onMouseOut={() => hoverItem() === key && setHoverItem(undefined)}
                          onMouseUp={(event: { stopPropagation(): void }) => {
                            stop(event)
                            openAgentPr(item.url, agent.sessionID)
                          }}
                        >
                          <text flexShrink={1} wrapMode="none" fg={hot() ? theme.selected.text : theme.text.base}>
                            {item.pr ? `#${item.pr} ` : ""}
                            {clip(item.title, narrow() ? Math.max(8, host.columns() - 10 - (item.pr ? String(item.pr).length + 2 : 0)) : 70)}
                          </text>
                          <text flexShrink={0} fg={ramp(label()?.urgency ?? 1)}>
                            {`${narrow() ? "" : " "}(${label()?.label ?? item.state})`}
                          </text>
                        </box>
                      )
                    }}
                  </For>
                </box>
              </Show>
              <Show when={agent.tasks.length > 0}>
                <box border borderStyle="rounded" borderColor={theme.border} bottomTitle={` Tasks (${agent.tasks.length}) `} flexDirection="column" paddingLeft={1} paddingRight={1}>
                  <For each={agent.tasks}>
                    {(item) => {
                      const status = () => TASK_STATUSES.find((s) => s.id === item.status)
                      const key = `task:${item.id}`
                      const hot = () => hoverItem() === key && !host.touch()
                      return (
                        <box
                          flexDirection={narrow() ? "column" : "row"}
                          backgroundColor={hot() ? theme.selected.background : undefined}
                          onMouseMove={(event: { stopPropagation(): void }) => {
                            stop(event)
                            setSelectedAgent(agent.sessionID)
                            setHoverItem(key)
                          }}
                          onMouseOut={() => hoverItem() === key && setHoverItem(undefined)}
                          onMouseUp={(event: { stopPropagation(): void }) => {
                            stop(event)
                            openAgentTask(item.id, agent.sessionID)
                          }}
                        >
                          <text flexShrink={1} wrapMode="none" fg={hot() ? theme.selected.text : theme.text.base}>
                            {clip(item.title, narrow() ? Math.max(8, host.columns() - 10) : 70)}
                          </text>
                          <text flexShrink={0} fg={color(taskTone(item.status))}>
                            {`${narrow() ? "" : " "}(${status()?.label ?? item.status})`}
                          </text>
                        </box>
                      )
                    }}
                  </For>
                </box>
              </Show>
            </box>
          )
        }}
      </For>
    </box>
  )
  const prsByTask = createMemo(() => {
    const byTask = new Map<string, string[]>()
    for (const entry of snapEntries()) byTask.set(entry.task, [...(byTask.get(entry.task) ?? []), entry.pr ? `#${entry.pr}` : "PR"])
    return byTask
  })
  const [roadmapWidth, setRoadmapWidth] = createSignal(0)
  const [prsWidth, setPrsWidth] = createSignal(0)
  // The numbers on the tabs. The server counts them when it sends only part of the board; otherwise they are counted here.
  const counts = createMemo(() => snapshot().counts ?? countsOf({ entries: snapEntries(), questions: snapQuestions(), tasks: snapTasks(), agents: snapAgents() }))
  const badge = (id: Tab) => (id === "issues" ? items.count() : id === "prs" ? counts().prs : id === "questions" ? counts().questions : id === "agents" ? counts().agents : id === "roadmap" ? counts().roadmap : 0)

  // The account this project signs in to its git host with: shown on the project bar, and switched with `a` or by tapping it.
  const account = () => snapshot().account ?? NO_ACCOUNT

  // The same tabs at every width, with the same padding: [  1 PRs (3)  ]. On a narrow screen they flow onto a second row as
  // whole tabs, so none is ever torn apart; the key hint, which would wrap, is left out.
  /**
   * The project bar: the project the board shows and the git account it signs in with, at the right. Tapping the path (or `p`) opens the
   * project switcher, tapping the account (or `a`) the account switcher. Only for a host that can switch project.
   */
  const ProjectBar = () => {
    // A folder with no git remote has no account of its own; the entry stays, and opens the full list of accounts.
    const accountLabel = () => projectAccountLabel({ directory: host.directory() ?? "", host: account().host, kind: account().kind, login: account().login, state: account().state }) ?? "no git remote"
    // The account sits next to the project, on the left; the two actions (switch project, switch account) and sign-out are at the right.
    // On a narrow screen the hints are left out.
    const projectHint = () => (narrow() ? "" : "p projects")
    const accountHint = () => (narrow() ? "" : "a account")
    // The path keeps its end when it is longer than what the account, the hints and sign-out leave.
    // On a narrow screen the account and sign-out take a second line, so the path keeps the whole first one.
    const room = () =>
      narrow()
        ? Math.max(8, host.columns() - 4 - "Project: ".length)
        : Math.max(
            8,
            host.columns() - 4 - "Project: ".length - 2 - 2 - projectHint().length - (accountLabel() ? "Account: ".length + accountLabel()!.length + 2 + accountHint().length : 0) - (host.signOut ? 16 : 0),
          )
    const switchAccount = (event: { stopPropagation(): void }) => {
      event.stopPropagation()
      void accountsScreen.switchAccount(account())
    }
    const Account = () => (
      <Show when={accountLabel()}>
        <box flexDirection="row" flexShrink={0} onMouseUp={switchAccount}>
          <text fg={theme.text.muted} wrapMode="none">Account: </text>
          <text fg={account().state === "none" ? color("warning") : theme.text.base} wrapMode="none">{accountLabel()}</text>
        </box>
      </Show>
    )
    const SignOut = () => (
      <Show when={host.signOut}>
        <box onMouseUp={(event: { stopPropagation(): void }) => {
          event.stopPropagation()
          host.signOut!()
        }}>
          <text fg={theme.text.muted} flexShrink={0}>{narrow() ? "  sign out" : "  shift+o sign out"}</text>
        </box>
      </Show>
    )
    return (
      <box flexDirection={narrow() ? "column" : "row"} flexShrink={0} paddingLeft={1} paddingRight={1} border={["bottom"]} borderStyle="single" borderColor={theme.border} onMouseUp={() => void chooseProject()}>
        <box flexDirection="row" flexShrink={0}>
          <text fg={theme.text.muted} flexShrink={0}>Project: </text>
          <text fg={theme.action} wrapMode="none" flexShrink={1}>{fitStart(host.directory() ?? "default", room())}</text>
        </box>
        <Show
          when={!narrow()}
          fallback={
            <box flexDirection="row" flexShrink={0}>
              <Account />
              <SignOut />
            </box>
          }
        >
          <box flexDirection="row" flexShrink={0} marginLeft={2}>
            <Account />
          </box>
          <box flexGrow={1} />
          <text fg={color("muted")} wrapMode="none" flexShrink={0}>{projectHint()}</text>
          <Show when={accountHint()}>
            <box flexShrink={0} onMouseUp={switchAccount}>
              <text fg={color("muted")} wrapMode="none">{"  " + accountHint()}</text>
            </box>
          </Show>
          <SignOut />
        </Show>
      </box>
    )
  }

  /**
   * The project switcher: every project with its account at the right, a search box, and the accounts screen on the footer. Picking one makes
   * the host show it.
   */
  const chooseProject = async () => {
    const projects = host.projects
    if (!projects) return
    let choices: ProjectChoice[]
    try {
      choices = await projects.list()
    } catch (error) {
      return host.toast(`Could not list projects: ${message(error)}`, "error")
    }
    if (choices.length === 0) return host.toast("The server lists no projects", "warning")
    const current = host.directory()
    // The account each project signs in to its host with. A server that cannot say leaves the rows as they were.
    const asides = new Map<string, string | undefined>()
    try {
      const answer = await api.projectAccounts({ projects: choices.map((choice) => ({ id: choice.id ?? "", directory: choice.directory })) })
      for (const row of answer.rows) asides.set(row.directory, projectAccountLabel(row))
    } catch {}
    const picked = await host.dialogs.select<string>({
      title: "Switch project",
      size: "large",
      placeholder: "Search",
      options: choices.map((choice) => ({
        title: choice.name,
        description: choice.directory,
        descriptionIsLabel: true,
        value: choice.directory,
        current: choice.directory === current,
        aside: asides.get(choice.directory),
      })),
      footer: [{ title: "accounts", bind: "tab", value: ACCOUNTS }],
    })
    if (picked === ACCOUNTS) return void accountsScreen.switchAccount(account())
    if (!picked || picked === current) return
    projects.select(picked)
  }


  const Tabs = () => {
    return (
      <box flexDirection="row" flexWrap={narrow() ? "wrap" : "no-wrap"} gap={narrow() ? 0 : 1} paddingLeft={1} border={["bottom"]} borderStyle="single" borderColor={theme.border} flexShrink={0}>
        <For each={tabs()}>
          {(item) => {
            const active = () => tab() === item.id
            const alert = () => item.id === "questions" && pending().length > 0
            const pad = "  "
            return (
              <box flexDirection="row" flexShrink={0} marginRight={narrow() ? 1 : 0} onMouseUp={() => setTab(item.id)}>
                <text fg={active() ? theme.action : color("muted")} wrapMode="none">
                  {`[${pad}${item.key} ${item.label}`}
                </text>
                <Show when={badge(item.id) > 0}>
                  <text fg={alert() ? color("warning") : color("muted")} wrapMode="none">{` (${badge(item.id)})`}</text>
                </Show>
                <Show when={item.id === "agents" && counts().stuck}>
                  <text fg={color("warning")} wrapMode="none">{` !${counts().stuck}`}</text>
                </Show>
                <text fg={active() ? theme.action : color("muted")} wrapMode="none">{`${pad}]`}</text>
              </box>
            )
          }}
        </For>
        <Show when={!narrow()}>
          <box flexGrow={1} />
          <box flexDirection="row" gap={2} paddingRight={1}>
            <text fg={color("muted")}>tab switch · esc close</text>
          </box>
        </Show>

      </box>
    )
  }

  const Prs = () => (
    <box flexDirection="column" gap={1}>
      <Show when={groups().length === 0 && items.others().length === 0}>
        <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1}>
          <text fg={color("muted")}>No active PR.</text>
        </box>
      </Show>
      <For each={groups()}>
        {(group) => (
          <box
            border
            borderStyle="rounded"
            borderColor={ramp(group.state.urgency)}
            title={` ${group.state.label} (${group.entries.length}) `}
            flexDirection="column"
            paddingLeft={1}
            paddingRight={1}
          >
            <For each={group.entries}>
              {(entry, index) => {
                const prefix = () => (entry.pr ? `#${entry.pr} ` : "")
                // "amber · 3m ago": the agent that owns the PR, then how long ago it last changed.
                const agoText = () => `${entry.agent ? `${entry.agent} · ` : ""}${age(entry.updatedAt)} ago`
                const titleMax = () => (prsWidth() > 0 ? Math.max(8, prsWidth() - prefix().length - agoText().length - 2) : 60)
                const selected = () => lit(prList()[prIndex()]?.url === entry.url)
                const fg = () => (selected() ? theme.selected.text : theme.text.base)
                return (
                  <box
                    id={`pr-row-${prList().findIndex((item) => item.url === entry.url)}`}
                    flexDirection="column"
                    onMouseMove={() => setSelectedPr(entry.url)}
                    onMouseUp={() => void pick(entry)}
                  >
                    <Show when={index() > 0}>
                      <box border={["top"]} borderStyle="single" borderColor={theme.border} />
                    </Show>
                    <box
                      ref={(el: any) => {
                        el.onSizeChange = () => el.width > 0 && setPrsWidth(el.width)
                        if (el.width > 0) setPrsWidth(el.width)
                      }}
                      flexDirection="row"
                      justifyContent="space-between"
                      gap={2}
                      backgroundColor={selected() ? theme.selected.background : undefined}
                    >
                      <text flexShrink={1} wrapMode="none" fg={fg()}>
                        {prefix()}
                        {clip(entry.title, titleMax())}
                      </text>
                      <text flexShrink={0} fg={selected() ? theme.selected.text : color("muted")}>
                        {agoText()}
                      </text>
                    </box>
                    <Show when={entry.note}>
                      <text wrapMode="word" fg={color("muted")}>
                        {entry.note}
                      </text>
                    </Show>
                    <items.EntryLine entry={entry} />
                  </box>
                )
              }}
            </For>
          </box>
        )}
      </For>
      <items.Others selected={lit(true) ? prList()[prIndex()]?.url : undefined} select={setSelectedPr} from={prList().length - items.others().length} />
    </box>
  )

  /** The bar with a part for each kind of status, and the counts, which cut the list down to one kind. */
  const RoadmapProgress = () => {
    const parts = createMemo(() => roadmapParts(snapTasks()))
    const total = () => parts().reduce((sum, item) => sum + item.count, 0)
    const done = () => parts().find((item) => item.tone === "success")?.count ?? 0
    const cells = createMemo(() => {
      const width = Math.max(parts().length, (roadmapWidth() || host.columns() - 4) - 1)
      let left = width
      let rest = total()
      return parts().map((item, index) => {
        // Every part keeps at least one cell, whatever its share.
        const size = Math.max(1, Math.min(left - (parts().length - 1 - index), Math.round((left * item.count) / rest)))
        left -= size
        rest -= item.count
        return { tone: item.tone, size }
      })
    })
    return (
      <Show when={total() > 0}>
        <box flexDirection="column" flexShrink={0} marginBottom={1}>
          <text fg={theme.text.base}>{`${done()} of ${total()} completed · ${Math.round((done() / total()) * 100)}%`}</text>
          <box flexDirection="row" flexShrink={0}>
            <For each={cells()}>{(cell) => <text flexShrink={0} wrapMode="none" fg={cell.tone === "muted" ? theme.border : color(cell.tone)}>{"━".repeat(cell.size)}</text>}</For>
          </box>
          <box flexDirection="row" flexWrap="wrap" columnGap={3} flexShrink={0}>
            <For each={ROADMAP_PARTS}>
              {(item) => {
                const count = () => parts().find((other) => other.tone === item.tone)?.count ?? 0
                return (
                  <Show when={count() > 0}>
                    <box flexDirection="row" flexShrink={0} onMouseUp={() => void setPart(shownPart() === item.tone ? undefined : item.tone)}>
                      <text flexShrink={0} fg={color(item.tone)}>
                        {"● "}
                      </text>
                      <text flexShrink={0} fg={shownPart() === item.tone ? theme.selected.text : theme.text.muted}>{`${item.label} ${count()}`}</text>
                    </box>
                  </Show>
                )
              }}
            </For>
            <Show when={!narrow() && !host.touch()}>
              <text flexShrink={0} fg={treeGray}>
                f filter · space fold
              </text>
            </Show>
          </box>
        </box>
      </Show>
    )
  }

  const RoadmapRow = (props: { row: RoadmapLine; index: number }) => {
    const row = props.row
    const task = row.kind === "task" ? row.task : undefined
    const selected = () => lit(roadmapIndex() === props.index)
    const closed = !task || row.archived || task.status === "completed" || task.status === "cancelled"
    const fg = () => (selected() ? theme.selected.text : row.archived ? treeGray : closed ? theme.text.muted : theme.text.base)
    const mark = row.folded === undefined ? "" : row.folded ? "▶ " : "▼ "
    // The character says it for the common ones; a word is for what is out of the ordinary.
    const word = !task || closed || task.status === "working" || task.status === "pending" ? "" : ` ${TASK_STATUSES.find((s) => s.id === task.status)?.label ?? task.status}`
    const progress = row.kind === "task" && row.progress && row.progress.total > 0 ? ` ${row.progress.done}/${row.progress.total}` : ""
    const about = () => {
      if (!task || row.archived) return ""
      const under = row.kind === "task" && row.under ? [clip(row.under, 24)] : []
      const parts = [...(prsByTask().get(task.id) ?? []), ...under, ...(task.agent && !closed ? [task.agent] : [])]
      return parts.length ? `  ${parts.join(" ")}` : ""
    }
    const spendText = () => {
      const used = task && spend()?.tasks[task.id]
      return used ? compactSpend(used) : ""
    }
    // What the task waits for or what runs for it, under its title.
    const work = () => (task && !row.archived ? workByTask().get(task.id) : undefined)
    const line = () => (work() ? workLine(work()!, now()) : undefined)
    const opened = () => !!task && toggled().has(`work:${task.id}`)
    const under = () => row.prefix.length + 2
    // At the end of the line, or on a narrow screen on a line of its own, so the title keeps its room.
    const besideText = () => (spendText() && !narrow() ? `  ${spendText()}` : "")
    const titleMax = () =>
      roadmapWidth() > 0 ? Math.max(8, roadmapWidth() - row.prefix.length - mark.length - 2 - progress.length - word.length - about().length - besideText().length) : 60
    const firstArchived = () => startsArchive(roadmapRows(), props.index)
    return (
      <box flexDirection="column">
        <Show when={firstArchived()}>
          <text flexShrink={0} wrapMode="none" fg={treeGray} marginTop={props.index > 0 ? 1 : 0} marginBottom={1}>
            {`─── Archived ${"─".repeat(Math.max(0, roadmapWidth() - 13))}`}
          </text>
        </Show>
        <box
          ref={(el: any) => {
            el.onSizeChange = () => el.width > 0 && setRoadmapWidth(el.width)
            if (el.width > 0) setRoadmapWidth(el.width)
          }}
          flexDirection="row"
          marginTop={startsGroup(roadmapRows(), props.index) ? 1 : 0}
          backgroundColor={selected() ? theme.selected.background : undefined}
          onMouseMove={() => setSelectedTask(row.key)}
          onMouseUp={() => (task ? void pickTask(task) : fold(row.key))}
        >
          <Show when={row.prefix}>
            <text flexShrink={0} fg={treeGray}>
              {row.prefix}
            </text>
          </Show>
          <Show when={mark}>
            <text
              flexShrink={0}
              fg={theme.text.muted}
              onMouseUp={(event: { stopPropagation(): void }) => {
                event.stopPropagation()
                fold(row.key)
              }}
            >
              {mark}
            </text>
          </Show>
          <Show when={task}>
            <text flexShrink={0} fg={row.archived ? treeGray : color(taskTone(task!.status))}>{`${GLYPHS[task!.status] ?? "○"} `}</text>
          </Show>
          <text flexShrink={1} wrapMode="none" fg={fg()}>
            {task ? clip(task.title, titleMax()) : row.kind === "closed" ? `${row.count} ${row.completed ? "completed" : "closed"}` : ""}
          </text>
          <Show when={progress}>
            <text flexShrink={0} fg={theme.text.muted}>
              {progress}
            </text>
          </Show>
          <Show when={word}>
            <text flexShrink={0} fg={color(taskTone(task!.status))}>
              {word}
            </text>
          </Show>
          <Show when={about()}>
            <text flexShrink={0} fg={treeGray}>
              {about()}
            </text>
          </Show>
          <Show when={besideText()}>
            <text flexShrink={0} fg={treeGray}>
              {besideText()}
            </text>
          </Show>
        </box>
        <Show when={line()}>
          <box flexDirection="row" onMouseUp={() => fold(`work:${task!.id}`)}>
            <text flexShrink={0}>{" ".repeat(under())}</text>
            <text flexShrink={1} wrapMode={opened() ? "word" : "none"} fg={line()!.alert ? color("warning") : theme.text.muted}>
              {opened() || roadmapWidth() === 0 ? line()!.text : clip(line()!.text, Math.max(8, roadmapWidth() - under()))}
            </text>
          </box>
        </Show>
        <Show when={opened() && work()}>
          <box flexDirection="column" paddingLeft={under()} marginBottom={1}>
            <For each={workSections(work()!, now())}>
              {(section) => (
                <box flexDirection="column">
                  <text fg={theme.text.base}>{section.heading}</text>
                  <For each={section.lines}>{(item) => <text fg={item.alert ? color("warning") : theme.text.muted}>{`  ${item.text}`}</text>}</For>
                </box>
              )}
            </For>
          </box>
        </Show>
        <Show when={narrow() && spendText()}>
          <text flexShrink={0} wrapMode="none" fg={treeGray}>
            {`${" ".repeat(row.prefix.length + 2)}${spendText()}`}
          </text>
        </Show>
      </box>
    )
  }

  const Roadmap = () => (
    <box flexDirection="column">
      <box ref={(el: any) => (roadmapHeader = el)} flexDirection="column" flexShrink={0}>
        <box flexDirection="column" flexShrink={0} marginBottom={spend() && tokenCount(spend()!.total) > 0 ? 1 : 0}>
          <ProjectSpend />
        </box>
        <RoadmapProgress />
      </box>
      <Show when={roadmapRows().length === 0}>
        <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1}>
          <text fg={color("muted")}>No active task.</text>
        </box>
      </Show>
      <For each={roadmapRows()}>{(row, index) => <RoadmapRow row={row} index={index()} />}</For>
    </box>
  )

  const Questions = () => (
    <box flexDirection="column" gap={1}>
      <Show when={notifications}>
        <box flexDirection="row" gap={2} paddingLeft={1} paddingRight={1} onMouseUp={() => void toggleNotifications()}>
          <text flexShrink={1} wrapMode="word" fg={notifications!.state() === "off" ? theme.action : color("muted")}>
            {NOTIFICATIONS[notifications!.state()]}
          </text>
          <Show when={canNotify() && (!narrow() || notifications!.state() === "on")}>
            <text flexShrink={0} wrapMode="none" fg={color("muted")}>
              {[narrow() ? "" : "b", notifications!.state() === "on" ? "turn off" : ""].filter(Boolean).join(" ")}
            </text>
          </Show>
        </box>
      </Show>
      <Show when={pending().length === 0}>
        <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1}>
          <text fg={color("muted")}>No agent is waiting for you.</text>
        </box>
      </Show>
      <For each={pending()}>
        {(q, index) => (
          <box
            border
            borderStyle="rounded"
            borderColor={lit(index() === selectedIndex()) ? color("warning") : color("muted")}
            title={narrow() ? ` ${age(q.askedAt)} ago ` : ` ${clip(q.question, 70)} · ${age(q.askedAt)} ago `}
            flexDirection="column"
            paddingLeft={1}
            paddingRight={1}
            onMouseMove={() => setSelectedId(q.id)}
            onMouseUp={() => void answerQuestion(q.id)}
          >
            <Show when={narrow()}>
              <text wrapMode="word" fg={theme.text.base} marginBottom={1}>{q.question}</text>
            </Show>
            <text wrapMode="word" fg={color("muted")}>{bodyOf(q, "No description.")}</text>
          </box>
        )}
      </For>
    </box>
  )

  const Queue = () => {
    const q = () => snapQueue()
    const [hovered, setHovered] = createSignal<string>()
    const hover = (id: string) => (hovered() === id && !host.touch() ? theme.selected.background : undefined)
    const open = (id: string, description: string, sessionID: string | undefined) => void watchJob({ id, description, sessionID })
    const running = () => q().jobs.filter((job) => job.state === "running").length
    // On a phone the row has no room to spare: the weight tag goes, and the description gets what is left after the mark, the
    // agent and the time, and ends in "…". Outside: page padding 2, border 2, box padding 2, gap 2, and the time's own padding 1.
    const tag = (weight: string) => (narrow() ? "" : `[${weight}] `)
    const room = (prefix: string, right: string) => (narrow() ? Math.max(4, host.columns() - 9 - prefix.length - right.length) : 60)
    // A command that runs has a filled arrow, one that waits for its turn an empty circle.
    const mark = (state: string) => (state === "running" ? "▶" : "○")
    const who = (agent: string | null | undefined) => (agent ? `${agent} · ` : "")
    return (
      <box
        border
        borderStyle="rounded"
        borderColor={q().jobs.length ? color("success") : theme.border}
        title={` Queue · ${running()} running · ${q().jobs.length - running()} waiting `}
        bottomTitle={` CPU ${q().cpuPercent}% · RAM ${q().memPercent}% `}
        bottomTitleAlignment="right"
        flexDirection="column"
        paddingLeft={1}
        paddingRight={1}
        flexShrink={0}
      >
        <Show when={q().error}>
          <text wrapMode="word" fg={color("danger")}>{q().error}</text>
        </Show>
        <scrollbox
          ref={(el: any) => queueMicrotask(() => el?.scrollTo?.(Infinity))}
          height={5}
          scrollbarOptions={scrollbar()}
          stickyScroll
          stickyStart="bottom"
          contentOptions={{ minHeight: "100%" }}
        >
          <box flexGrow={1} flexShrink={1} />
          <Show when={q().jobs.length === 0 && q().recent.length === 0}>
            <text fg={color("muted")}>Idle.</text>
          </Show>
          <For each={q().recent.toReversed()}>
            {(r) => {
              const failed = r.timedOut || r.cancelled || r.exitCode !== 0
              return (
                <box
                  flexDirection="row"
                  justifyContent="space-between"
                  gap={2}
                  backgroundColor={hover(r.id)}
                  onMouseMove={() => setHovered(r.id)}
                  onMouseOut={() => setHovered(undefined)}
                  onMouseUp={() => open(r.id, r.description, r.sessionID)}
                >
                  <text flexGrow={1} flexShrink={1} wrapMode="none" fg={failed ? color("danger") : color("success")}>
                    {failed ? "✗" : "✓"} {tag(r.weight)}{clip(r.description, room(`✓ ${tag(r.weight)}`, `${who(r.agent)}${age(r.finishedAt)} ago`))}
                    {r.overBudget ? ` · over budget (${r.peakMb} MB, wrong tier)` : ""}
                  </text>
                  <text flexShrink={0} paddingRight={1} fg={color("muted")}>
                    {who(r.agent)}
                    {age(r.finishedAt)} ago
                  </text>
                </box>
              )
            }}
          </For>
          <For each={q().jobs.toSorted((a, b) => Number(a.state === "running") - Number(b.state === "running"))}>
            {(job) => (
              <box
                flexDirection="row"
                justifyContent="space-between"
                gap={2}
                backgroundColor={hover(job.id)}
                onMouseMove={() => setHovered(job.id)}
                onMouseOut={() => setHovered(undefined)}
                onMouseUp={() => open(job.id, job.description, job.sessionID)}
              >
                <text flexGrow={1} flexShrink={1} wrapMode="none" fg={color("muted")}>
                  {mark(job.state)} {tag(job.weight)}{clip(job.description, room(`${mark(job.state)} ${tag(job.weight)}`, `${who(job.agent)}${age(job.startedAt ?? job.queuedAt)}`))}
                  {job.paused ? " (paused)" : job.restored ? " (resumed)" : ""}
                </text>
                <text flexShrink={0} paddingRight={1} fg={color("muted")}>
                  {who(job.agent)}
                  {age(job.startedAt ?? job.queuedAt)}
                </text>
              </box>
            )}
          </For>
        </scrollbox>
      </box>
    )
  }

  return (
    <box flexDirection="column" height="100%" padding={1}>
      <Show when={host.projects}>
        <ProjectBar />
      </Show>
      <Tabs />
      <scrollbox ref={(el: any) => (mainScroll = el)} flexGrow={1} flexShrink={1} scrollbarOptions={scrollbar()}>
        <Show
          when={tab() === "activity"}
          fallback={
            <Show
              when={tab() === "roadmap"}
              fallback={
                <Show
                  when={tab() === "prs"}
                  fallback={
                    <Show when={tab() === "issues"} fallback={<Show when={tab() === "agents"} fallback={<Questions />}><Agents /></Show>}>
                      <items.Issues />
                    </Show>
                  }
                >
                  <Prs />
                </Show>
              }
            >
              <Roadmap />
            </Show>
          }
        >
          <Activity
            items={feed()}
            limit={feedLimit()}
            narrow={narrow()}
            columns={host.columns()}
            theme={theme}
            age={age}
            selected={(index) => lit(itemIndex() === index)}
            onHover={(index) => setSelectedItem(feed()[index]?.id)}
            onPick={openItem}
            onMore={() => setFeedLimit((limit) => limit + 100)}
          />
        </Show>
      </scrollbox>
      <Restart host={host} state={snapQueue().restart} reload={load} />
      <Queue />
    </box>
  )
}
