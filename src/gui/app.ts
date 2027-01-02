import { markedName } from "../role-marks.js"
import type { ActivityItem } from "../activity.js"
import type { ProjectAgent, ProjectBoard } from "../projects.js"
import type { Question } from "../questions.js"
import { tabParts, type Part } from "../sync.js"
import type { Merged } from "../automation-text.js"
import { canArchive, deletionScope, isClosed, type Task, type TaskTone } from "../tasks.js"
import type { AgentInfo } from "../agents.js"
import { blanksOf, fillBlanks, type Template } from "../templates.js"
import type { Role } from "../roles.js"
import { sameURL, type Action } from "../action-text.js"
import type { Entry } from "../store.js"
import { canPutAway, createBulk, parentsFor, statusItems, stoppedIn } from "./bulk.js"
import { createChanges } from "./changes.js"
import { createCompose, type Choice } from "./compose.js"
import { createExtras } from "./extras.js"
import { createFeed, type Feed } from "./feed.js"
import { count } from "./format.js"
import { createGoals } from "./goals.js"
import { createAudit } from "./audit.js"
import { createItems, entryTarget, pullOf, pullTarget, workFor, type Target } from "./items.js"
import { claim, createMergeWatch, createQuestionWatch, howToTell, questionTitle } from "./notify.js"
import { createMenus, type MenuPlace } from "./menu.js"
import { createOutput, type OutputJob } from "./output.js"
import { createPill } from "./pill.js"
import type { Item } from "../work.js"
import { createProjects, showsAll } from "./projects.js"
import { createReview } from "./review.js"
import { addRoleHeader, createRoleBadges } from "./role-icons.js"
import { ACCESS_WORDS, addSettings, SETTINGS } from "./settings.js"
import { answerOf, currentQuestion, drawPanel, openQuestions, TABS, togglePick, type Actions, type PanelState, type Tab } from "./view.js"

const PANEL = "board"
/** The board in a window of its own, for the screens that have no session and so no panel. */
const WINDOW = "board-window"
const WINDOW_WIDTH = { wide: 900, narrow: 360 }
const EVENT = "rpc.the-board.updated"
/** What is loaded of a board that is not on screen: enough for the count in the titlebar and for notifications. */
const WATCHED: Part[] = ["questions", "counts"]
const TICK_MS = 5000
/** How often a board on screen is read again when no event says it changed: the load figures and who is at work. */
const POLL_BUSY_MS = 5000
const POLL_QUIET_MS = 14_000
/** How often the session's board is tried again while it cannot be read: a server's plugins start after the server does. */
const RETRY_MS = 15_000
/** A project that was just opened has its plugins a moment later: its board is first tried again this often, this many times. */
const FIRST_RETRY_SEC = 1.5
const FIRST_RETRIES = 8
/** Events that come in a burst are one load. */
const SHOWN_WAIT_SEC = 0.3
const WATCHED_WAIT_SEC = 2
/** A side question waits for the agent's model, so it gets the longest time the app allows. */
const SIDE_QUESTION_SEC = 300

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The window half of the plugin: the Board panel, its command and titlebar button, and the notifications for new questions. */
export function setup(ctx: WindowContext, ui: UiLibrary) {
  const App = ctx.GetService("App")
  const Server = ctx.GetService("Server")
  const Servers = ctx.GetService("Servers")
  const Sessions = ctx.GetService("Sessions")
  const Tabs = ctx.GetService("Tabs")
  const Layout = ctx.GetService("Layout")
  const Dialog = ctx.GetService("Dialog")
  const Menu = ctx.GetService("Menu")
  const Toast = ctx.GetService("Toast")
  const Notifications = ctx.GetService("Notifications")
  const System = ctx.GetService("System")
  const Store = ctx.GetService("Store")

  const changed = ctx.CreateSignal()
  const answer = ctx.CreateEditor()
  const side = ctx.CreateEditor()
  const savedTab = Store.Value<string>("tab", "questions")
  /** Whether the Agents tab shows every project of the server. */
  const allProjects = Store.Value<boolean>("allProjects", false)
  // The questions a window has told the human about, shared by all windows so that only one does.
  const told = Store.Value<string[]>("told", [])
  const notify = Store.Value<boolean>("notify", true)
  const watch = createQuestionWatch(System.Now())
  const merges = createMergeWatch(System.Now())

  /** The settings are shown in place of the tab. */
  let inSettings = false
  const showTab = (next: Tab) => {
    inSettings = false
    savedTab.Set(next)
  }
  const tab = (): Tab => (TABS.some((item) => item.id === savedTab.Get()) ? (savedTab.Get() as Tab) : "questions")
  let focused = true
  let openQuestion: string | undefined
  /** The question the fields, the picks and `asking` belong to. */
  let held: string | undefined
  let picked: number[] | undefined
  let asking = false
  let sending: string | undefined
  let showArchived = false
  let toggled: ReadonlySet<string> = new Set()
  let filter: TaskTone | undefined
  /** What was typed for a question that is not open now. */
  const drafts = new Map<string, { answer: string; side: string; picked?: number[] }>()

  // The boards

  const feeds = new Map<string, Feed>()
  const lastLoad = new Map<Feed, number>()
  const waiting = new Set<Feed>()
  /** The board on screen, and when it was last drawn. A panel that is hidden is not drawn, so its time grows old. */
  let shown: { feed: Feed; at: number } | undefined
  let asked = ""

  const menus = createMenus({ open: (spec) => Menu.OpenAsync(spec), now: () => System.Now(), narrow: () => Layout.Narrow(), redraw: () => changed.Fire() })
  const extras = createExtras(() => System.Now(), () => changed.Fire())
  const projects = createProjects(() => System.Now(), () => changed.Fire())
  const isShown = (feed: Feed) => shown?.feed === feed && System.Now() - shown.at < TICK_MS * 2.5
  /** The tab on a board: a server without goals shows the questions in their place. */
  const tabOf = (feed: Feed): Tab => (tab() === "goals" && extras.of(feed).noGoals ? "questions" : tab() === "issues" && extras.of(feed).noIssues ? "prs" : tab())
  // The goals come on their own, and the queue needs nothing of its own either.
  const partsFor = (feed: Feed): Part[] => (isShown(feed) ? tabParts(tab() === "queue" || tab() === "goals" ? "questions" : tab()) : WATCHED)

  const feedFor = (server: string, directory: string): Feed => {
    const key = `${server}\0${directory}`
    const known = feeds.get(key)
    if (known) return known
    const feed = createFeed({
      server,
      directory,
      now: () => System.Now(),
      call: (method, input, timeout) => Server.RpcAsync("the-board", method, input, { server, directory, ...(timeout ? { timeout } : {}) }),
      onChange: () => {
        if (feed.status() === "ready" && feed.has("questions"))
          for (const question of watch.take(server, directory, feed.snapshot().questions)) tell(feed, question)
        for (const item of merges.take(server, feed.snapshot().counts?.merged ?? [])) tellMerged(feed, item)
        if (shown?.feed === feed) hold()
        changed.Fire()
      },
    })
    feeds.set(key, feed)
    return feed
  }

  const early = new Map<Feed, number>()
  const load = async (feed: Feed) => {
    lastLoad.set(feed, System.Now())
    if (isShown(feed)) void extras.load(feed, tab())
    if (isShown(feed) && tab() === "agents") void projects.load(feed)
    await feed.refresh(partsFor(feed))
    const tries = early.get(feed) ?? 0
    if (feed.loadedAt() > 0 || tries >= FIRST_RETRIES) return
    early.set(feed, tries + 1)
    task.delay(FIRST_RETRY_SEC, () => {
      if (feed.loadedAt() === 0) void load(feed)
    })
  }

  /** Loads a board soon, once for all the events of the meantime. */
  const loadSoon = (feed: Feed) => {
    extras.changed(feed)
    if (waiting.has(feed)) return
    waiting.add(feed)
    task.delay(isShown(feed) ? SHOWN_WAIT_SEC : WATCHED_WAIT_SEC, () => {
      waiting.delete(feed)
      void load(feed)
    })
  }

  const routedFeed = () => {
    const session = Sessions.Routed()
    return session ? feedFor(session.serverId, session.directory) : undefined
  }

  /** The board to show on this screen: the session's, else the chosen project's, else the one seen last. */
  const nearFeed = () => {
    const routed = routedFeed()
    if (routed) return routed
    const route = App.Route()
    const server = route.server ?? Servers.Current()
    if (server && route.directory) return feedFor(server, route.directory)
    if (shown) return shown.feed
    const session = [...Sessions.Open(), ...Sessions.List()].find((item) => item?.directory)
    return session ? feedFor(session.serverId, session.directory) : [...feeds.values()][0]
  }

  // The board's window

  let windowed = false
  const openWindow = () => {
    windowed = true
    Dialog.Open(WINDOW)
  }
  const leaveWindow = () => {
    if (!windowed) return
    windowed = false
    Dialog.Close()
  }
  /** The app shows one dialog of a plugin at a time, so the board's window comes back when the one opened from it closes. */
  const back = () => {
    if (!windowed) return
    task.delay(0.1, () => {
      if (windowed && !Dialog.AnyOpen()) Dialog.Open(WINDOW)
    })
  }
  const answered = async <T>(dialog: Promise<T>) => {
    const result = await dialog
    back()
    return result
  }
  const toggle = () => {
    if (Sessions.Routed()) Layout.TogglePanel(PANEL)
    else if (windowed) leaveWindow()
    else openWindow()
  }

  /** Follows the projects of the open tabs. Any other project is followed from its first event on. */
  const follow = () => {
    const sessions = [Sessions.Routed(), ...Sessions.Open()]
    for (const session of sessions) {
      if (!session?.directory) continue
      const feed = feedFor(session.serverId, session.directory)
      if (feed.loadedAt() === 0 && !lastLoad.has(feed)) void load(feed)
    }
    const near = nearFeed()
    if (near && near.loadedAt() === 0 && !lastLoad.has(near)) void load(near)
    titlebar.Refresh()
  }

  // Notifications

  const looking = (id: string) => focused && !!shown && isShown(shown.feed) && tabOf(shown.feed) === "questions" && openQuestions(shown.feed.snapshot()).some((question) => question.id === id)

  const reveal = (feed: Feed, question: Pick<Question, "id" | "sessionID">) => {
    choose(question.id)
    showTab("questions")
    leaveWindow()
    Tabs.Open({ server: feed.server, sessionId: question.sessionID })
    Layout.OpenPanel(PANEL, { sessionId: question.sessionID })
    changed.Fire()
  }

  // The window in front goes first. The others wait a little longer and find the question claimed, also when the human is looking at it.
  const tell = (feed: Feed, question: Question) => {
    if (!notify.Get()) return
    task.delay(focused ? 1 : 2.5, () => {
      if (!openQuestions(feed.snapshot()).some((open) => open.id === question.id)) return
      const key = `${feed.server}:${question.id}`
      const claims = claim(told.Get(), key)
      if (!claims) return
      told.Set(claims)
      const how = howToTell({ focused, showingQuestions: looking(question.id) })
      if (how === "nothing") return
      if (how === "toast")
        Toast.Show({
          title: questionTitle(question),
          description: question.question,
          icon: "speech-bubble",
          duration: 10,
          actions: [{ label: "Open question", run: () => reveal(feed, question) }],
        })
      // The app shows it only while none of its windows is in front.
      Notifications.Notify({
        id: `question:${key}`,
        title: questionTitle(question),
        body: question.question,
        server: feed.server,
        sessionId: question.sessionID,
        sound: true,
        onClick: () => reveal(feed, question),
      })
    })
  }

  const tellMerged = (feed: Feed, item: Merged) => {
    if (!notify.Get()) return
    task.delay(focused ? 1 : 2.5, () => {
      const claims = claim(told.Get(), `${feed.server}:merged:${item.id}`)
      if (!claims) return
      told.Set(claims)
      const title = `The board merged PR #${item.number}`
      if (focused) Toast.Show({ title, description: item.title, icon: "branch", duration: 10, actions: [{ label: "Open PR", run: () => openUrl(item.url) }] })
      Notifications.Notify({ id: `merged:${feed.server}:${item.id}`, title, body: item.title, server: feed.server, sound: true, onClick: () => openUrl(item.url) })
    })
  }

  // Actions

  const heldBy = (feed: Feed) => {
    const current = currentQuestion(feed.snapshot(), openQuestion)
    return current && `${feed.server}:${current.id}`
  }

  /** Puts away what was typed and picked when another question is open now, also when its turn came because the last one was settled. */
  const hold = () => {
    const next = shown && heldBy(shown.feed)
    if (next === held) return
    if (held) drafts.set(held, { answer: answer.Text(), side: side.Text(), picked })
    held = next
    const draft = next === undefined ? undefined : drafts.get(next)
    picked = draft?.picked
    asking = !!draft?.side
    answer.SetText(draft?.answer ?? "")
    side.SetText(draft?.side ?? "")
  }

  const choose = (id: string) => {
    openQuestion = id
    hold()
  }

  /** The question is settled: what was typed for it goes. The next one may be open already, with a draft of its own. */
  const settle = (feed: Feed, id: string) => {
    const key = `${feed.server}:${id}`
    drafts.delete(key)
    if (openQuestion === id) openQuestion = undefined
    if (held !== key) return
    picked = undefined
    asking = false
    answer.SetText("")
    side.SetText("")
  }

  const send = async (feed: Feed, question: Question, method: "answer" | "dismiss", input: object, done: string) => {
    if (sending) return
    sending = question.id
    changed.Fire()
    try {
      await feed.run(method, input)
      settle(feed, question.id)
      Toast.Success(done)
    } catch (error) {
      Toast.Error(method === "answer" ? "Could not send the answer" : "Could not dismiss the question", reason(error))
    } finally {
      await load(feed)
      sending = undefined
      changed.Fire()
    }
  }

  const act = async (feed: Feed, method: string, input: object, done: string, failed: string) => {
    try {
      await feed.run(method, input)
      Toast.Success(done)
    } catch (error) {
      Toast.Error(failed, reason(error))
    }
    await load(feed)
  }

  const openSession = (feed: Feed, sessionID: string | null | undefined, what: string) => {
    if (!sessionID) return void Toast.Info(`${what} has no session`)
    leaveWindow()
    if (!Tabs.Open({ server: feed.server, sessionId: sessionID })) Toast.Error("Could not open the session")
  }

  /** An agent from the list of all projects: its session, with what it asks of the human open on that project's board. */
  const openAgent = (server: string, project: ProjectBoard, agent: ProjectAgent) => {
    const feed = feedFor(server, Sessions.Get(agent.sessionID)?.directory ?? agent.directory ?? project.directory)
    if (agent.question) return reveal(feed, { id: agent.question, sessionID: agent.sessionID })
    openSession(feed, agent.sessionID, agent.name)
    if (!agent.goal) return
    goals.actions(feed).show(agent.goal)
    showTab("goals")
    Layout.OpenPanel(PANEL, { sessionId: agent.sessionID })
    changed.Fire()
  }

  const openUrl = (url: string) => {
    if (/^https?:\/\//.test(url)) System.OpenExternal(url)
  }

  const deleteTask = async (feed: Feed, item: Task) => {
    const { subtasks, prs } = deletionScope(feed.snapshot().tasks, feed.snapshot().entries, item.id)
    const also = [subtasks.length ? count(subtasks.length, "subtask") : "", prs.length ? `${count(prs.length, "PR")} on the board` : ""].filter(Boolean).join(" and ")
    const sure = await answered(Dialog.ConfirmAsync({
      title: `Delete "${item.title}"?`,
      body: also ? `This also removes ${also}.${prs.length ? " The PRs stay open on their host." : ""}` : "This removes the task from the roadmap.",
      confirmLabel: "Delete task",
      destructive: true,
    }))
    if (sure) await act(feed, "deleteTask", { id: item.id }, `Deleted "${item.title}"`, "Could not delete the task")
  }

  /** The issue or pull request the board started work on, from its task or its agent. */
  const aboutItem = (action: Action) =>
    action.on === "project"
      ? { id: "about", title: "Open audit", icon: "magnifying-glass" as IconName }
      : { id: "about", title: `Open ${action.on === "issue" ? "issue" : "PR"} #${action.number}`, icon: (action.on === "issue" ? "info" : "branch") as IconName }
  const openAbout = (feed: Feed, action: Action) => {
    if (action.on === "project") return audit.open(feed)
    if (!action.url || action.number === undefined) return
    const target: Target = { on: action.on, number: action.number, url: action.url, title: action.title }
    if (target.on === "issue") items.openIssue(feed, target)
    else openPull(feed, target)
  }

  /** Opens or closes what folds: the subtasks of a task, the closed ones, or the progress of a task. */
  const toggleFold = (key: string) => {
    const next = new Set(toggled)
    if (!next.delete(key)) next.add(key)
    toggled = next
    changed.Fire()
  }

  const taskMenu = async (feed: Feed, item: Task, place: MenuPlace) => {
    const { tasks, entries } = feed.snapshot()
    const prs = entries.filter((entry) => entry.task === item.id)
    const worked = extras.of(feed).acts?.actions.filter((action) => action.taskID === item.id) ?? []
    const about = worked[0]
    const detailed = !!item.note || !!extras.of(feed).spend?.tasks[item.id] || feed.snapshot().work?.some((entry) => entry.task === item.id)
    const save = (input: Partial<Pick<Task, "title" | "note" | "status" | "parent">>, done: string) => act(feed, "saveTask", { id: item.id, ...input }, done, "Could not change the task")
    const choice = await menus.open(place, {
      minWidth: 200,
      items: [
        ...(detailed && tab() === "roadmap" ? [{ id: "work", title: toggled.has(`work:${item.id}`) ? "Hide details" : "Show details", icon: "checklist" as const }] : []),
        { id: "session", title: "Go to session", icon: "speech-bubble", enabled: !!item.sessionID },
        ...(about ? [aboutItem(about)] : []),
        ...prs.map((entry, index) => ({ id: `pr:${index}`, title: entry.pr ? `Review PR #${entry.pr}` : "Review PR", icon: "branch" as const })),
        ...(!item.archived && !isClosed(item) && !item.sessionID ? [{ id: "agent", title: "Start agent on it", icon: "brain" as const }] : []),
        { kind: "separator" as const },
        ...(item.archived ? [] : [{ id: "status", title: "Set status", icon: "circle-check" as const }]),
        { id: "rename", title: "Rename", icon: "pencil-line" },
        { id: "note", title: item.note ? "Edit note" : "Add note", icon: "comment" },
        ...(item.archived ? [] : [{ id: "sub", title: "Add subtask", icon: "plus-small" as const }, { id: "move", title: "Move under", icon: "chevron-right" as const }]),
        { id: "copy", title: "Copy title", icon: "copy" },
        ...(tab() === "roadmap" ? [{ id: "select", title: "Select", icon: "check" as const }] : []),
        { kind: "separator" as const },
        ...(item.archived ? [{ id: "restore", title: "Restore task", icon: "refresh" as const }] : []),
        ...(canArchive(tasks, item) ? [{ id: "archive", title: "Archive task", icon: "archive" as const }] : []),
        { id: "delete", title: "Delete task", icon: "trash", danger: true },
      ],
    })
    if (choice === "work") toggleFold(`work:${item.id}`)
    else if (choice === "session") openSession(feed, item.sessionID, "This task")
    else if (choice === "about") openAbout(feed, about!)
    else if (choice === "copy") System.CopyText(item.title)
    else if (choice === "archive") await act(feed, "archive", { id: item.id }, `Archived "${item.title}"`, "Could not archive the task")
    else if (choice === "delete") await deleteTask(feed, item)
    else if (choice === "restore") await act(feed, "unarchive", { id: item.id }, `Restored "${item.title}"`, "Could not restore the task")
    else if (choice === "select") bulk.actions(feed).start(`task:${item.id}`)
    else if (choice === "sub") await newTask(feed, item)
    else if (choice === "agent") await startAgent(feed, `Work on the roadmap task "${item.title}" (id ${item.id}): keep its status right on the board.${item.note ? `\n\n${item.note}` : ""}`)
    else if (choice === "rename") {
      const title = await answered(Dialog.PromptAsync({ title: "Rename task", initial: item.title, confirmLabel: "Rename" }))
      if (title?.trim() && title.trim() !== item.title) await save({ title: title.trim() }, "Task renamed")
    } else if (choice === "note") {
      const note = await compose({ title: `Note on "${item.title}"`, placeholder: "Note", label: "Note", initial: item.note, confirm: "Save", empty: true })
      if (note !== undefined && note !== item.note) await save({ note }, "Note saved")
    } else if (choice === "move") {
      const options = [{ value: "", label: "Top level" }, ...parentsFor(tasks, [item]).map((task) => ({ value: task.id, label: task.title }))]
      const parent = await answered(Dialog.SelectAsync({ title: `Move "${item.title}" under`, options }))
      if (typeof parent === "string" && parent !== (item.parent ?? "")) await save({ parent }, "Task moved")
    } else if (choice === "status") {
      const picked = await menus.open(place, { minWidth: 160, items: statusItems(item.status) })
      const status = statusItems().find((entry) => entry.id === picked)
      if (status && picked !== `status:${item.status}`) await save({ status: picked!.slice(7) as Task["status"] }, `"${item.title}" is now ${status.title}`)
    }
    else if (choice?.startsWith("pr:")) review(feed, prs[Number(choice.slice(3))]!)
  }

  const newTask = async (feed: Feed, parent?: Task) => {
    const title = await answered(Dialog.PromptAsync({ title: parent ? `New task under "${parent.title}"` : "New task", placeholder: "What has to be done", confirmLabel: "Add task" }))
    if (title?.trim()) await act(feed, "saveTask", { title: title.trim(), ...(parent ? { parent: parent.id } : {}) }, "Task added", "Could not add the task")
  }

  // Agents and commands

  const goals = createGoals(ctx, ui, {
    changed: () => changed.Fire(),
    reload: async (feed) => void (await Promise.all([extras.goals(feed), load(feed)])),
    answered,
    closed: back,
    view: (feed, url) => {
      const entry = feed.snapshot().entries.find((candidate) => sameURL(candidate.url, url))
      return entry ? review(feed, entry) : openUrl(url)
    },
    menus,
    select: (feed, key) => bulk.actions(feed).start(key),
  })
  const compose = createCompose(ctx, ui, back)
  const changes = createChanges(ctx, ui, { sent: (feed) => void load(feed), closed: back })
  const output = createOutput(ctx, ui, {
    cancel: (feed, job) => act(feed, "cancelJob", { id: job.id }, `Cancelled "${job.description}"`, "Could not cancel the command"),
    session: (feed, job) => openSession(feed, job.sessionID, "This command"),
    closed: back,
  })

  const jobMenu = async (feed: Feed, job: OutputJob, ended: boolean, place: MenuPlace) => {
    const choice = await menus.open(place, {
      minWidth: 200,
      items: [
        { id: "output", title: "View output", icon: "console" },
        { id: "session", title: "Go to session", icon: "speech-bubble", enabled: !!job.sessionID },
        { id: "copy", title: "Copy command", icon: "copy" },
        { id: "select", title: "Select", icon: "check" },
        { kind: "separator" },
        ended ? { id: "again", title: "Run again", icon: "refresh" } : { id: "cancel", title: "Cancel command", icon: "circle-x", danger: true },
      ],
    })
    if (choice === "output") output(feed, job)
    else if (choice === "session") openSession(feed, job.sessionID, "This command")
    else if (choice === "select") bulk.actions(feed).start(`job:${job.id}`)
    else if (choice === "again") await act(feed, "rerunJob", { id: job.id }, `Queued "${job.description}" again`, "Could not run the command again")
    else if (choice === "cancel") await act(feed, "cancelJob", { id: job.id }, `Cancelled "${job.description}"`, "Could not cancel the command")
    else if (choice === "copy") {
      const command = await feed.run<{ command?: string }>("jobLog", { id: job.id }).then((log) => log.command, () => undefined)
      if (command) System.CopyText(command)
      else Toast.Info("The command is no longer kept")
    }
  }

  /** Puts a role's symbol and name on an agent that was started without one. */
  const label = async (feed: Feed, agent: AgentInfo) => {
    const roles = await feed.run<{ roles: Role[] }>("roles", {}).then((result) => result.roles.filter((role) => !role.hidden)).catch(() => [])
    const options = [{ value: "", label: "No role" }, ...roles.map((role) => ({ value: role.id, label: markedName(role.name, role.name) }))]
    const picked = await answered(Dialog.SelectAsync({ title: `Show ${agent.name} as`, options }))
    if (typeof picked !== "string") return
    const role = roles.find((item) => item.id === picked)
    await act(feed, "labelAgent", { sessionID: agent.sessionID, ...(role ? { role: role.id } : {}) }, `${markedName(agent.name, role?.name)} is shown ${role ? `as ${role.name}` : "without a role"}`, "Could not change how the agent is shown")
  }

  const agentMenu = async (feed: Feed, agent: AgentInfo, place: MenuPlace) => {
    const about = extras.of(feed).acts?.actions.find((action) => action.sessionID === agent.sessionID)
    const choice = await menus.open(place, {
      minWidth: 200,
      items: [
        { id: "session", title: "Go to session", icon: "speech-bubble" },
        ...(about ? [aboutItem(about)] : []),
        { id: "message", title: "Send message", icon: "pencil-line" },
        { id: "changes", title: "View changes", icon: "review" },
        ...(!agent.role || agent.shownAs ? [{ id: "label", title: "Show as", icon: "brain" as const }] : []),
        ...(stoppedIn(agent).length ? [{ id: "resume", title: "Try now", icon: "refresh" as const }] : []),
        ...(tab() === "agents" ? [{ id: "select", title: "Select", icon: "check" as const }] : []),
        { kind: "separator" as const },
        { id: "archive", title: "Archive agent", icon: "archive", enabled: canPutAway(feed, agent) },
        { id: "stop", title: "Stop agent", icon: "stop", danger: true, enabled: agent.busy },
      ],
    })
    if (choice === "session") openSession(feed, agent.sessionID, agent.name)
    else if (choice === "about") openAbout(feed, about!)
    else if (choice === "changes") changes(feed, agent)
    else if (choice === "label") await label(feed, agent)
    else if (choice === "select") bulk.actions(feed).start(`agent-row:${agent.sessionID}`)
    else if (choice === "resume") for (const sessionID of stoppedIn(agent)) await act(feed, "resumeAgent", { sessionID, action: "now" }, "Continuing", "Could not do that")
    else if (choice === "archive") await act(feed, "archiveAgent", { sessionID: agent.sessionID }, `Archived ${agent.name}`, "Could not archive the agent")
    else if (choice === "stop") await act(feed, "stopAgent", { sessionID: agent.sessionID }, `Stopped ${agent.name}`, "Could not stop the agent")
    else if (choice === "message") {
      const text = await compose({
        title: `Message ${agent.name}`,
        hint: agent.busy ? "It reads the message during its current turn." : "It starts working on the message at once.",
        placeholder: "What should it do?",
        label: "Message",
        confirm: "Send",
      })
      if (text) await act(feed, "messageAgent", { sessionID: agent.sessionID, text }, `Sent to ${agent.name}`, "Could not send the message")
    }
  }

  /** The folder a new agent starts in, and the role it can be given. An older server has no roles, and then none is offered. */
  const roleChoice = async (feed: Feed): Promise<{ folder: string; choice?: Choice }> => {
    const { roles, folder } = await feed
      .run<{ roles: Role[]; folder?: string }>("roles", {})
      .then((result) => ({ roles: result.roles.filter((role) => !role.hidden), folder: result.folder ?? feed.directory }))
      .catch(() => ({ roles: [], folder: feed.directory }))
    if (!roles.length) return { folder }
    // A role that runs commands gets a copy of the folder, so the folder is only where it starts.
    const copied = `It starts from ${folder}, in a session of its own.`
    const choice: Choice = {
      label: "Role",
      value: "",
      options: [{ value: "", label: "No role" }, ...roles.map((role) => ({ value: role.id, label: role.name, note: ACCESS_WORDS[role.access], hint: role.access === "plan" || role.access === "lead" ? undefined : copied }))],
    }
    return { folder, choice }
  }

  /** `about`: the task to start with, in place of a template. */
  const startAgent = async (feed: Feed, about?: string) => {
    // An older server has no templates: the task is then written from nothing.
    const templates = about ? [] : await feed.run<{ templates: Template[] }>("templates", {}).then(
      (result) => result.templates.filter((template) => !template.hidden),
      () => [],
    )
    const { folder, choice } = await roleChoice(feed)
    const picked = templates.length
      ? await answered(Dialog.SelectAsync({ title: "Start agent", options: [{ value: "", label: "Write a task" }, ...templates.map((template) => ({ value: template.id, label: template.name, group: "Templates" }))] }))
      : ""
    if (typeof picked !== "string") return
    const template = templates.find((item) => item.id === picked)
    const values: Record<string, string> = {}
    for (const blank of blanksOf(template?.task ?? "")) {
      const value = await answered(Dialog.PromptAsync({ title: template!.name, body: blank, placeholder: blank, confirmLabel: "Continue" }))
      if (typeof value !== "string") return
      if (value.trim()) values[blank] = value.trim()
    }
    const text = await compose({
      title: template?.name ?? "Start agent",
      hint: `It works in ${folder}, in a session of its own.`,
      placeholder: "What should the agent do?",
      label: "Task",
      initial: template ? fillBlanks(template.task, values) : (about ?? ""),
      confirm: "Start agent",
      choice,
    })
    if (!text) return
    try {
      const { name } = await feed.run<{ name: string }>("startAgent", { task: text, ...(choice?.value ? { role: choice.value } : {}) })
      Toast.Success(`Started ${name}`)
    } catch (error) {
      Toast.Error("Could not start the agent", reason(error))
    }
    await load(feed)
  }

  const restart = async (feed: Feed, action: "idle" | "cancel" | "now") => {
    if (action === "now") {
      const agents = feed.snapshot().queue.restart?.agents ?? []
      const sure = await answered(Dialog.ConfirmAsync({ title: "Restart now?", body: agents.length ? `This cuts off ${agents.join(", ")}.` : "OpenCode restarts at once.", confirmLabel: "Restart now", destructive: true }))
      if (!sure) return
    }
    try {
      await feed.run("restart", { action })
    } catch (error) {
      Toast.Error(action === "cancel" ? "Could not cancel the restart" : "Could not restart", reason(error))
    }
    await load(feed)
  }

  const update = async (feed: Feed) => {
    try {
      const { current } = await feed.run<{ current: boolean }>("update", {})
      if (current) Toast.Success("The board is up to date")
    } catch (error) {
      Toast.Error("Could not update the board", reason(error))
    }
    await load(feed)
  }

  // Issues and pull requests

  const seen = (feed: Feed) => {
    shown = { feed, at: System.Now() }
  }
  const signIn = () => {
    leaveWindow()
    Layout.OpenSettings(SETTINGS)
  }
  const items = createItems(ctx, ui, {
    data: (feed) => extras.of(feed),
    version: () => changed.Version(),
    seen,
    reload: async (feed, fresh) => void (await Promise.all([extras.lists(feed, fresh), load(feed)])),
    compose: (draft) => compose(draft),
    menus,
    session: (feed, sessionID, agent) => openSession(feed, sessionID, agent),
    browser: openUrl,
    task: (feed) => {
      leaveWindow()
      showTab("roadmap")
      Layout.OpenPanel(PANEL)
      changed.Fire()
      void load(feed)
    },
    pull: (feed, target) => openPull(feed, target),
    goal: (feed, text) => goals.actions(feed).start(text),
    audit: (feed) => audit.open(feed),
    signIn,
    closed: back,
    rowMenu: (feed, target, key) => {
      const { entry } = target
      const task = entry?.task ? feed.snapshot().tasks.find((candidate) => candidate.id === entry.task) : undefined
      return [
        { id: "browser", title: "Open in browser", icon: "arrow-up-right", run: () => openUrl(target.url) },
        { id: "link", title: "Copy link", icon: "copy", run: () => System.CopyText(target.url) },
        ...(entry?.sessionID ? [{ id: "session", title: `Go to ${entry.agent ?? "session"}`, icon: "speech-bubble" as const, run: () => openSession(feed, entry.sessionID, "This PR") }] : []),
        ...(task ? [{ id: "task", title: "Actions for its task", icon: "checklist" as const, run: () => void taskMenu(feed, task, key) }] : []),
        ...(entry ? [{ id: "remove", title: "Remove from board", icon: "trash" as const, run: () => void removePull(feed, entry) }] : []),
        { id: "select", title: "Select", icon: "check", run: () => bulk.actions(feed).start(key) },
      ]
    },
  })
  const removePull = async (feed: Feed, entry: Entry) => {
    const sure = await answered(Dialog.ConfirmAsync({ title: `Remove "${entry.title}" from the board?`, body: "The PR stays open on its host.", confirmLabel: "Remove" }))
    if (sure) await act(feed, "remove", { url: entry.url }, `Removed "${entry.title}"`, "Could not remove the PR")
  }
  const bulk = createBulk(ctx, {
    data: (feed) => extras.of(feed),
    menus,
    tab: tabOf,
    roadmap: () => ({ toggled, filter, archived: showArchived }),
    goalsOver: (feed) => goals.state(feed).showOver,
    everywhere: () => showsAll({ ...projects.of(shown?.feed.server ?? ""), all: allProjects.Get() }),
    compose,
    answered,
    reload: async (feed) => void (await Promise.all([extras.lists(feed, true), extras.goals(feed), load(feed)])),
    changed: () => changed.Fire(),
  })
  const audit = createAudit(ctx, ui, {
    data: (feed) => extras.of(feed),
    version: () => changed.Version() + items.version(),
    seen,
    reload: async (feed) => void (await Promise.all([extras.lists(feed), load(feed)])),
    start: (feed, finding, back) => items.startProject(feed, finding, back),
    issue: (feed, target) => items.openIssue(feed, { on: "issue", ...target }),
    pull: (feed, target) => openPull(feed, { on: "pr", ...target }),
    session: (feed, sessionID, agent) => openSession(feed, sessionID, agent),
    task: (feed) => {
      leaveWindow()
      showTab("roadmap")
      Layout.OpenPanel(PANEL)
      changed.Fire()
      void load(feed)
    },
    closed: back,
  })

  /** The pull request of a row or of the repository, which the review window shows either way. */
  const openPull = (feed: Feed, target: Target) => {
    const entry = feed.snapshot().entries.find((candidate) => sameURL(candidate.url, target.url))
    if (entry) return review(feed, entry)
    review(feed, { url: target.url, pr: target.number, task: "", title: target.title, state: "working", note: "", sessionID: null, updatedAt: 0 }, true)
  }

  /** The window's pull request, when it is one of the repository's and the board can act on it. */
  const offered = (feed: Feed, entry: Entry) => {
    const item = pullOf(extras.of(feed).items, entry)
    return item && pullTarget(item, entry)
  }

  const review = createReview(
    ctx,
    ui,
    {
      session: (feed, entry) => openSession(feed, entry.sessionID, "This PR"),
      browser: openUrl,
      merged: (feed) => void load(feed),
      closed: back,
      seen,
    },
    {
      work: (view, { feed, entry, back, leave }) => items.work(view, { feed, target: offered(feed, entry) ?? entryTarget(entry), back, leave }),
      conversation: (feed, entry) => {
        const target = offered(feed, entry)
        return target ? items.conversation(feed, target) : []
      },
      buttons: (view, { feed, entry, back, leave }, state, also) => {
        const target = offered(feed, entry)
        return target ? items.buttons(view, { feed, target, back, leave }, state, also) : []
      },
      load: (feed, entry) =>
        void extras.lists(feed).then(() => {
          const target = offered(feed, entry)
          if (target) void items.read(feed, target)
        }),
      standing: (feed, entry) => {
        const work = workFor(extras.of(feed).acts, entry.url)
        return { reviewed: work.actions.some((action) => action.kind === "review" && !!action.result), flagged: work.open.length > 0 }
      },
      version: items.version,
    },
  )

  /** Opens what an item is about, and the agent's session when that is gone from the board. */
  const openItem = (feed: Feed, item: ActivityItem, place: MenuPlace) => {
    const { tasks, entries, agents, queue } = feed.snapshot()
    if (item.kind === "command" && item.job) {
      const known = [...queue.jobs, ...queue.recent].find((job) => job.id === item.job)
      return output(feed, { id: item.job, description: known?.description ?? item.text, sessionID: item.session })
    }
    if (item.kind === "question" && openQuestions(feed.snapshot()).some((question) => question.id === item.question)) {
      choose(item.question!)
      return actionsFor(feed).tab("questions")
    }
    if (item.kind === "pr" && item.url) {
      const entry = entries.find((candidate) => sameURL(candidate.url, item.url))
      return entry ? review(feed, entry) : openUrl(item.url)
    }
    const about = item.kind === "task" ? tasks.find((candidate) => candidate.id === item.task) : undefined
    if (about) return void taskMenu(feed, about, place)
    const agent = item.kind === "agent" ? agents.find((candidate) => candidate.sessionID === item.session) : undefined
    if (agent) return void agentMenu(feed, agent, place)
    openSession(feed, item.session, item.agent ?? "This item")
  }

  const actionsFor = (feed: Feed): Actions => ({
    tab(next) {
      showTab(next)
      changed.Fire()
      void load(feed)
    },
    open(question) {
      choose(question.id)
      changed.Fire()
    },
    pick(question, index) {
      picked = togglePick(question, picked, answer.Text(), index)
      changed.Fire()
    },
    toggleAsking() {
      asking = true
      changed.Fire()
      side.Focus()
    },
    answer(question) {
      const text = answerOf(question, picked, answer.Text())
      if (text !== undefined) void send(feed, question, "answer", { id: question.id, answer: text }, "Answer sent")
    },
    async ask(question) {
      const text = side.Text().trim()
      if (!text || question.thinking) return
      side.SetText("")
      try {
        await feed.run("btw", { id: question.id, text }, SIDE_QUESTION_SEC)
      } catch (error) {
        await load(feed)
        // The agent may still be writing: its reply then arrives with an event.
        if (!feed.snapshot().questions.find((item) => item.id === question.id)?.thinking) Toast.Error("Could not ask the agent", reason(error))
      }
      await load(feed)
    },
    async dismiss(question) {
      const sure = await answered(Dialog.ConfirmAsync({
        title: "Dismiss this question?",
        body: `${question.agent ?? "The agent"} is told to decide without you.`,
        confirmLabel: "Dismiss",
      }))
      if (sure) await send(feed, question, "dismiss", { id: question.id }, "Question dismissed")
    },
    session: (sessionID, what) => openSession(feed, sessionID, what),
    browser: openUrl,
    taskMenu: (item, place) => void taskMenu(feed, item, place),
    review: (entry) => review(feed, entry),
    items: items.rows(feed),
    toggleArchived() {
      showArchived = !showArchived
      changed.Fire()
    },
    fold: toggleFold,
    filter(tone) {
      filter = tone
      changed.Fire()
    },
    retry: () => void load(feed),
    settings() {
      inSettings = !inSettings
      changed.Fire()
    },
    output: (job) => output(feed, job),
    jobMenu: (job, ended, place) => void jobMenu(feed, job, ended, place),
    select: bulk.actions(feed),
    newTask: () => void newTask(feed),
    agentMenu: (agent, place) => void agentMenu(feed, agent, place),
    startAgent: () => void startAgent(feed),
    resume: (sessionID, action) => void act(feed, "resumeAgent", { sessionID, action }, action === "now" ? "Continuing" : "Left stopped", "Could not do that"),
    restart: (action) => void restart(feed, action),
    update: () => void update(feed),
    item: (item, place) => openItem(feed, item, place),
    goals: goals.actions(feed),
    projects: {
      scope(all) {
        allProjects.Set(all)
        changed.Fire()
      },
      agent: (project, agent) => openAgent(feed.server, project, agent),
    },
  })

  // The composer pill

  /** Goes to what a row of the composer pill is about. */
  const openWaiting = (feed: Feed, item: Item) => {
    if (item.kind === "question") return reveal(feed, { id: item.question!, sessionID: item.sessionID! })
    if (item.kind === "command") return output(feed, { id: item.job!, description: item.name, sessionID: item.sessionID })
    if (item.kind === "pr") {
      if (!item.pr) return openUrl(item.url!)
      // The review window reads the row's task and agent from the board, which may not have been loaded yet.
      return void feed.refresh(["entries", "tasks"]).then(() => openPull(feed, { on: "pr", number: item.pr!, url: item.url!, title: item.name }))
    }
    if (item.sessionID) return openSession(feed, item.sessionID, item.name)
    showTab("goals")
    Layout.OpenPanel(PANEL)
    changed.Fire()
  }
  const pill = createPill(ctx, {
    feed: feedFor,
    open: openWaiting,
    resume: (feed, sessionID, action) => actionsFor(feed).resume(sessionID, action),
    board: (sessionId) => Layout.OpenPanel(PANEL, { sessionId }),
  })

  // Enter sends, as in the app's question prompt, and Shift+Enter starts a new line. The field keeps the focus when the next question opens,
  // so a second Enter must not send that one's recommended answer: only what the human typed or picked goes.
  answer.KeyPressed.Connect((key) => {
    if (key === "Shift+Enter") return answer.Insert("\n")
    const question = shown && currentQuestion(shown.feed.snapshot(), openQuestion)
    if (key === "Enter" && question && (picked || answer.Text().trim())) actionsFor(shown!.feed).answer(question)
  })

  // What the plugin adds to the app

  const drawBoard = (view: View, props: { width: number }, feed: Feed) => {
    shown = { feed, at: System.Now() }
    const want = `${feed.server}\0${feed.directory}\0${tab()}`
    if (asked !== want) {
      asked = want
      task.defer(() => void load(feed))
    }
    const mine = heldBy(feed) === held
    if (!mine)
      task.defer(() => {
        hold()
        changed.Fire()
      })
    const version = [mine, inSettings && settings.version(), changed.Version(), savedTab.Version(), answer.Version(), side.Version(), goals.version(feed), props.width, feed.server, feed.directory].join("|")
    return view.Memo("board", version, () => {
      const state: PanelState = { tab: tabOf(feed), now: System.Now(), openQuestion, picked: mine ? picked : undefined, asking: mine && asking, sending, showArchived, toggled, filter, extras: extras.of(feed), goals: goals.state(feed), projects: { ...projects.of(feed.server), all: allProjects.Get() }, menus, answer, side, selection: bulk.state(feed), settings: inSettings ? settings.draw(view) : undefined }
      return drawPanel(ui, view, props, feed, state, actionsFor(feed))
    })
  }

  ctx.AddDialog({
    id: WINDOW,
    title: "Board",
    size: "x-large",
    onDismiss: () => {
      windowed = false
    },
    render: (view) => {
      const feed = nearFeed()
      return feed ? ui.col({ w: "full", h: "full", minH: 0 }, [drawBoard(view, { width: Layout.Narrow() ? WINDOW_WIDTH.narrow : WINDOW_WIDTH.wide }, feed)]) : null
    },
  })

  ctx.AddPanel({
    id: PANEL,
    title: "Board",
    description: "Questions, goals, roadmap, PRs, agents, queue and activity",
    icon: "checklist",
    tabTitle: (sessionId) => {
      const session = Sessions.Get(sessionId)
      const open = session ? openQuestions(feedFor(session.serverId, session.directory).snapshot()).length : 0
      return open ? `Board ${open}` : "Board"
    },
    mobile: { title: "Board", order: 50, kind: "menu", icon: "checklist" },
    render: (view, props) => {
      const session = Sessions.Get(props.sessionId)
      const feed = feedFor(session?.serverId ?? Servers.Current() ?? "local", session?.directory ?? props.directory)
      return drawBoard(view, props, feed)
    },
  })

  ctx.AddCommand({
    id: "open",
    title: "Toggle board",
    description: "Questions, goals, roadmap, PRs, agents, queue and activity",
    keywords: "questions goals roadmap tasks pull requests agents queue activity usage",
    group: "Board",
    slash: { name: "board" },
    run: toggle,
  })

  ctx.AddCommand({
    id: "questions",
    title: "Answer oldest question",
    group: "Board",
    run: () => {
      const feed = nearFeed()
      const oldest = feed && openQuestions(feed.snapshot())[0]
      if (!oldest) return void Toast.Info("No open questions")
      choose(oldest.id)
      showTab("questions")
      if (Sessions.Routed()) Layout.OpenPanel(PANEL)
      else openWindow()
      changed.Fire()
    },
  })

  const titlebar = ctx.AddTitlebarItem({
    id: "board",
    alwaysInTitlebar: true,
    show: () => {
      const feed = nearFeed()
      if (!feed || feed.status() === "missing") return null
      const open = openQuestions(feed.snapshot()).length
      return {
        icon: "checklist",
        label: open ? `Board ${open}` : "Board",
        title: open ? `Board, ${count(open, "open question")}` : "Board",
        pressed: Sessions.Routed() ? Layout.PanelState(PANEL) === "visible" : windowed,
      }
    },
    run: () => {
      const feed = nearFeed()
      if (feed && openQuestions(feed.snapshot()).length && Layout.PanelState(PANEL) !== "visible") showTab("questions")
      toggle()
    },
  })

  ctx.AddCommand({
    id: "settings",
    title: "Board settings",
    description: "Git accounts, notifications, agent roles and task templates",
    keywords: "account token github gitlab gitea forgejo notifications templates roles",
    group: "Board",
    run: () => Layout.OpenSettings(SETTINGS),
  })

  // Settings are not in a session: they show the project that was on screen last.
  const settings = addSettings(ctx, ui, {
    notify,
    feed: nearFeed,
    session: openSession,
  })

  // What keeps the boards current

  // In OpenCode Web, and in the app for a plugin of a remote server, a plugin hears only the server it came from and is refused the others.
  const updates = () => {
    try {
      return Server.OnEvent(EVENT, { server: "*" })
    } catch {
      return Server.OnEvent(EVENT)
    }
  }
  updates().Connect((event) => {
    const server = event.server ?? event.serverId
    pill?.changed(server, event.directory)
    if (event.directory) loadSoon(feedFor(server, event.directory))
    // The folders of one project (its worktrees) share a board, but an event names only one of them.
    const routed = routedFeed()
    if (routed?.server === server) loadSoon(routed)
    if (shown && isShown(shown.feed) && shown.feed.server === server) loadSoon(shown.feed)
  })

  // Events are not repeated, so a server that comes back is asked what was missed.
  const ready = new Map<string, boolean>()
  const reconnect = () => {
    for (const info of Servers.List()) {
      const up = info.state === "ready"
      if (up && ready.get(info.key) === false) {
        for (const feed of feeds.values()) if (feed.server === info.key) loadSoon(feed)
        pill?.reconnected(info.key)
      } else if (!up && ready.get(info.key)) pill?.lost(info.key)
      ready.set(info.key, up)
    }
  }
  Servers.Changed.Connect(reconnect)
  Server.Connected.Connect((up) => {
    const current = Servers.Current()
    if (up) for (const feed of feeds.values()) if (feed.server === current) loadSoon(feed)
    if (current) pill?.[up ? "reconnected" : "lost"](current)
  })
  Sessions.RoutedChanged.Connect(follow)
  App.RouteChanged.Connect(follow)
  Tabs.Changed.Connect(follow)
  ctx.FocusChanged.Connect((now) => {
    focused = now
  })

  setInterval(() => {
    pill?.tick()
    badges()
    const near = nearFeed()
    if (near && near.status() !== "ready" && !isShown(near) && System.Now() - (lastLoad.get(near) ?? 0) >= RETRY_MS) void load(near)
    if (!shown || !isShown(shown.feed)) return
    const { feed } = shown
    const busy = tab() === "agents" || tabOf(feed) === "goals" || feed.status() !== "ready" || feed.snapshot().queue.jobs.length > 0
    if (System.Now() - (lastLoad.get(feed) ?? 0) >= (busy ? POLL_BUSY_MS : POLL_QUIET_MS) - 500) void load(feed)
    // The times on screen move on. This also draws the panel again, which is how a hidden one is noticed.
    changed.Fire()
  }, TICK_MS)

  const badges = createRoleBadges(Sessions)
  const header = addRoleHeader(ctx, ui)
  Sessions.Changed?.Connect(() => {
    badges()
    header?.Refresh()
  })

  reconnect()
  task.defer(follow)
  task.defer(badges)
}
