import type { RGBA } from "@opentui/core"
import type { ProjectAccountRow } from "./project-accounts.js"
import type { PublicAccount as AccountRow } from "../forge/accounts.js"
import type { JSX } from "@opentui/solid"
import type { Snapshot } from "../board.js"
import type { ActivityItem } from "../activity.js"
import type { Template } from "../templates.js"
import type { Spend } from "../usage.js"
import type { FileDiff, MergeMethod, Review } from "../forge/review.js"
import type { ActionKind, ActionsView, HostItems } from "../action-text.js"
import type { Detail, On } from "../forge/issues.js"

/**
 * Everything the board view needs from the program that shows it. The view itself imports only @opentui/core,
 * @opentui/solid and solid-js, so the same code runs inside the OpenCode TUI (host: ./tui-host) and in a browser
 * tab on OpenTUI's wasm build (host: the web entry). Nothing here may mention OpenCode, Node or the DOM.
 */

export type JobLog = { text: string; next: number; skipped: boolean; state: "queued" | "running" | "finished"; exitCode: number | null; command?: string }

export type HostDetail = Detail & { writer?: boolean; failing?: string[]; conflicts?: boolean }

/** The calls the view makes to the board server. Mirrors the TheBoard RPC in ../rpc.ts. */
export interface BoardApi {
  /**
   * The board. `tab` says which tab is on screen: a source that can send less (the web board's) sends only what that tab reads
   * and what is common to all, and the rest of the snapshot is what it was. Leave it out, or ignore it, to get everything.
   */
  list(tab?: string): Promise<Snapshot>
  /** The last snapshot of a project (the current one when none is named), if one is kept: shown at once while `list` fetches the new one. */
  cached?(directory?: string): Snapshot | undefined
  remove(input: { url: string }): Promise<unknown>
  answer(input: { id: string; answer: string }): Promise<unknown>
  dismiss(input: { id: string }): Promise<unknown>
  archive(input: { id: string }): Promise<unknown>
  /** "Restart when idle", its cancel, and restarting at once. */
  restart(input: { action: "idle" | "cancel" | "now" }): Promise<unknown>
  /** "Update when idle". `current`: there was nothing newer. */
  update(): Promise<{ current: boolean }>
  deleteTask(input: { id: string }): Promise<unknown>
  btw(input: { id: string; text: string }): Promise<unknown>
  /** A command's output from `offset` on, or its last part. `next` is the offset to go on from. */
  jobLog(input: { id: string; offset?: number }): Promise<JobLog>
  cancelJob(input: { id: string }): Promise<unknown>
  /** The activity feed, newest first. */
  activity?(): Promise<ActivityItem[]>
  messageAgent(input: { sessionID: string; text: string }): Promise<unknown>
  stopAgent(input: { sessionID: string }): Promise<unknown>
  /** Continues an agent that an error stopped, or leaves it stopped. */
  resumeAgent(input: { sessionID: string; action: "now" | "stop" }): Promise<unknown>
  startAgent(input: { task: string; directory?: string }): Promise<{ sessionID: string; name: string }>
  /** The accounts the board signs in to git hosts with, as this project sees them. Never a token. */
  accounts(): Promise<{ accounts: AccountRow[] }>
  /** Adds an account: the host checks the token and says whose it is. A token that does not work is refused with the host's reason. */
  addAccount(input: { kind: AccountRow["kind"]; host: string; token: string; http?: boolean; sshHost?: string }): Promise<{ id: string; login: string }>
  setSshHost(input: { id: string; sshHost: string }): Promise<unknown>
  removeAccount(input: { id: string }): Promise<unknown>
  setDefaultAccount(input: { id: string }): Promise<unknown>
  /** This project uses the account on its host. An empty `id` and a `host` go back to the host's default. */
  pinAccount(input: { id: string; host?: string }): Promise<unknown>
  /** Whether an installed gh or glab is signed in to the host, so its login can be imported. */
  importable(input: { kind: AccountRow["kind"]; host: string }): Promise<{ available: boolean }>
  importAccount(input: { kind: AccountRow["kind"]; host: string; http?: boolean }): Promise<{ id: string; login: string }>
  /** For each project, the account it signs in to its git host with, shown at the right of its row in the project switcher. Never a token. */
  projectAccounts(input: { projects: { id: string; directory: string }[] }): Promise<{ rows: ProjectAccountRow[] }>
  /** What agents and tasks used; `data` is left out when `have` is the current version. Left out by a source without usage. */
  spend?(input: { have?: string }): Promise<{ hash: string; data?: Spend }>
  /** The saved tasks that start an agent. Left out by a source without them. */
  templates?(): Promise<{ templates: Template[] }>
  saveTemplate?(input: { id?: string; name: string; task: string }): Promise<{ id: string }>
  removeTemplate?(input: { id: string }): Promise<unknown>
  hideTemplate?(input: { id: string; hidden: boolean }): Promise<unknown>
  /** A PR's checks, files and whether it can be merged, read from its host when asked. */
  prReview(input: { url: string }): Promise<Review>
  prDiff(input: { url: string; path: string; head: string }): Promise<FileDiff>
  /** A person's merge. `sha` is the head the person was looking at. */
  mergePr(input: { url: string; sha: string; method: MergeMethod }): Promise<unknown>
  /** Work on issues and pull requests (see ../issue-rpc.ts). Left out by a source without it. */
  actions?(): Promise<ActionsView>
  hostItems?(input: { fresh?: boolean }): Promise<HostItems>
  hostItem?(input: { on: On; number: number }): Promise<HostDetail>
  startAction?(input: { kind: ActionKind; number?: number; role?: string; instruction?: string; post?: boolean; budget?: number; finding?: string; folder?: string }): Promise<{ id: string; agent: string; sessionID: string }>
  createIssues?(input: { ids: string[]; publicOK?: boolean }): Promise<{ created: { id: string; number: number; url: string }[]; ask?: string[]; problem?: string }>
  dismissFinding?(input: { id: string; reason?: string; reopen?: boolean; fixed?: boolean }): Promise<unknown>
  commentItem?(input: { on: On; number: number; body: string }): Promise<unknown>
  closeItem?(input: { on: On; number: number; comment?: string }): Promise<unknown>
  /** Keeps the board from merging a pull request by itself, or lets it again. */
  holdPr?(input: { url: string; held: boolean }): Promise<unknown>
  /** Lets the board's merge of this commit do without a check that has not reported. */
  skipCheck?(input: { url: string; check: string }): Promise<unknown>
  resultText?(input: { id: string }): Promise<{ text: string }>
  postResult?(input: { id: string; text?: string }): Promise<unknown>
  /** Calls `listener` when the server says the board changed. Returns the unsubscribe function. */
  onUpdated(listener: () => void): () => void
}

/** Semantic colors the view uses, as RGBA values. The TUI host maps its theme; the web host ships a default. */
export interface BoardTheme {
  text: { base: RGBA; muted: RGBA }
  /** A selected row of the board. In OpenCode's default theme the text turns orange and the background stays transparent. */
  selected: { text: RGBA; background: RGBA }
  /** The scrollbars. Leave it out to keep OpenTUI's own dark ones, which suit a dark page only. */
  scrollbar?: { track: RGBA; thumb: RGBA }
  action: RGBA
  info: RGBA
  success: RGBA
  warning: RGBA
  error: RGBA
  border: RGBA
}

/** What a host needs to draw its own dialogs and toasts. The TUI has none of it: OpenCode draws them. */
export interface DialogTheme {
  /** The page behind everything. */
  background: RGBA
  /** Dialog panel (`base`) and toast (`high`) backgrounds. */
  raised: { base: RGBA; high: RGBA }
  /** The focused row of a dialog list: dark text on the accent color. */
  focused: { text: RGBA; background: RGBA }
}

export type ToastVariant = "success" | "warning" | "error" | "info"

/**
 * An action on the footer row of a select dialog, with the key that runs it, like "connect provider" under OpenCode's model
 * list. Picking it resolves the dialog with its `value`. A binding is a key like "tab": a plain letter would go into the search box.
 */
export interface SelectFooter<T> {
  title: string
  bind: string
  value: T
}

export interface SelectOption<T> {
  title: string
  value: T
  disabled?: boolean
  /** Muted text after the title. */
  description?: string
  /**
   * The description is a label that must stay on one line, such as a path. On a narrow screen it goes under the title and
   * loses its start (…/projects/app) when it does not fit, where prose would wrap.
   */
  descriptionIsLabel?: boolean
  /** Marks the option that is in effect now with a small square in the margin, as OpenCode does. */
  current?: boolean
  /** Muted text at the right end of the row (the account a project signs in with, for example). Searchable. */
  aside?: string
  /** A heading the row is listed under, like "Connected accounts" in OpenCode's own account list. Rows of one category must be next to each other; rows without one come first. */
  category?: string
}

export interface DialogOptions {
  size?: "medium" | "large"
  centered?: boolean
}

export interface BoardDialogs {
  /** A list the user picks one entry from. Resolves undefined when dismissed. */
  select<T extends string>(input: {
    title: string
    options: SelectOption<T>[]
    size?: "medium" | "large"
    footer?: SelectFooter<T>[]
    /** When set the dialog has a search box with this placeholder, and the list narrows to the rows that match what is typed. */
    placeholder?: string
  }): Promise<T | undefined>
  /** Shows custom content. `onClose` runs when the host dismisses it (Escape, clicking outside). */
  show(render: () => JSX.Element, onClose: () => void, options?: DialogOptions): void
  clear(): void
}

/** One keyboard command. `bind` uses OpenTUI key names: "1", "tab", "up", "return", "escape", "q". */
export interface BoardCommand {
  id: string
  title?: string
  bind?: string
  /** Offer it in the host's command palette, when it has one. */
  palette?: boolean
  /** Keep it out of help and palette listings. */
  hidden?: boolean
  enabled?: () => boolean
  /** True for the keys of a dialog the view shows itself. While any dialog is open, a host runs only these. */
  dialog?: boolean
  run: () => void
}

/** What a host can do besides drawing. Everything here is optional behavior the view works without. */
export interface BoardNavigation {
  /** Opens the agent session a task or PR belongs to. Resolves false when the host has no sessions. */
  openSession(sessionID: string): boolean
  /** Opens a link in the user's browser. */
  openUrl(url: string): void
  /** Copies text to the user's clipboard. Resolves false when it could not. */
  copy(text: string): boolean
  /** Gives keyboard focus back to the main view after leaving the board. */
  releaseFocus(): void
  /** Called by the "close" command. The TUI hides its side panel; the web page ignores it. */
  close(): void
  /** True when the host is already showing the given session, so "go to the session" has nothing to do. */
  isShowingSession(sessionID: string): boolean
}

/** A project the board can show. */
export interface ProjectChoice {
  /** OpenCode's id for the project, the key its pinned accounts are kept under. */
  id?: string
  directory: string
  name: string
}

/**
 * Switching between projects. A host that has it gets a project bar on top of the board: the project's path, `p` to switch, and
 * the git account the project signs in with. The board shows one project at a time, chosen here and not by the session being viewed.
 */
export interface BoardProjects {
  /** The projects to choose from, newest first. */
  list(): Promise<ProjectChoice[]>
  /** Shows another project: the host points the board's calls at it, and `directory()` changes. */
  select(directory: string): void
}

/** A question a notification was clicked for. `directory` is the project it belongs to. */
export type OpenedQuestion = { id: string; directory?: string }

/** `blocked`: the user or the browser refused. `insecure`: the page is on plain http. `unsupported`: the browser has no notifications. */
export type NotificationState = "off" | "on" | "blocked" | "insecure" | "unsupported"

/** Notifications for new questions, for a host that shows its own. The TUI has none. */
export interface BoardNotifications {
  /** Reactive. */
  state(): NotificationState
  /** Turns them on or off, and asks the browser for permission when it has to: call it from a click or a key. Resolves with the new state. */
  toggle(): Promise<NotificationState>
  /** The view says which tab is on screen: a question the user is looking at is not told about. */
  showing(tab: string): void
  /** Calls `listener` with the question of a notification that was clicked. Returns the unsubscribe function. */
  onOpened(listener: (question: OpenedQuestion) => void): () => void
}

export interface BoardHost {
  api: BoardApi
  theme: BoardTheme
  dialogs: BoardDialogs
  navigation: BoardNavigation
  toast(message: string, variant?: ToastVariant): void
  /** Registers commands for as long as the calling component lives. */
  commands(factory: () => BoardCommand[]): void
  /** The directory the board shows, or undefined for the host's default. A change reloads the board. */
  directory(): string | undefined
  /** Signs the user out. When given, the project bar shows a "sign out" link. */
  signOut?: () => void
  /** Present when the board can switch project. Left out, the board shows one fixed project and has no project bar. */
  projects?: BoardProjects
  /** Terminal height in rows; the view sizes its dialogs from it. */
  rows(): number
  /** Width in columns of the area the board is drawn in, reactive. The view switches to its narrow layout below 70. */
  columns(): number
  /**
   * The main pointer is a finger. Nothing hovers then, so the view draws no selected row (the first one, or the one last
   * touched) until a key moves the selection.
   */
  touch(): boolean
  /** Whether the board is on screen. Reactive. While it is not, the view neither polls nor reloads. Leave it out when it always is. */
  visible?(): boolean
  /**
   * True when what is typed here travels over a connection anyone on the network could read (a web page on plain http that is not
   * on this machine). The accounts screen warns before it asks for a token. Leave it out when the connection is private, as the TUI's is.
   */
  insecure?(): boolean
  /** Present when the host can tell the user about new questions. */
  notifications?: BoardNotifications
  /** Renders markdown. A host without syntax highlighting shows the text as it is. */
  Markdown(props: { content: string; streaming?: boolean }): JSX.Element
}
