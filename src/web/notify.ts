import { createSignal } from "solid-js"
import type { Merged } from "../automation-text.js"
import type { Question } from "../questions.js"
import type { BoardNotifications, NotificationState, OpenedQuestion } from "../view/host.js"

/** The user's choice, and the questions a tab has told about. Shared by every tab of this origin. */
const CHOICE_KEY = "the-board.notify"
const TOLD_KEY = "the-board.notified"
const TOLD_MAX = 100
/** Updates arrive in bursts; the questions are read at most this often. */
const READ_EVERY_MS = 2000
/** No event says that a worktree of the project asked something, so the questions are also read on a timer. */
const POLL_MS = 30_000
/** A tab nobody looks at waits, so the tab where the question is already on screen settles it first. */
const YIELD_MS = 1500

export type Note = { title: string; body: string; tag: string; question: OpenedQuestion }

/** What the notifier needs from the browser. The real one is board-notify.ts, next to the page. */
export interface NotifyEnv {
  /** Browsers show notifications for https pages and localhost only. */
  secure: boolean
  /** What the browser allows, or undefined when it has no notifications. */
  permission(): "default" | "granted" | "denied" | undefined
  requestPermission(): Promise<unknown>
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">
  /** The page is on screen and has the keyboard focus. */
  focused(): boolean
  /** Runs `run` in one tab at a time. */
  exclusive<T>(run: () => T): Promise<T>
  /** Shows a notification. `opened` runs when it is clicked. Rejects when the browser cannot show one. */
  show(note: Note, opened: () => void): Promise<void>
  /** Calls `listener` when the choice or the permission may have changed outside this tab. */
  onChange(listener: () => void): () => void
}

export function notifyState(input: { secure: boolean; permission: ReturnType<NotifyEnv["permission"]>; chosen: boolean }): NotificationState {
  if (!input.secure) return "insecure"
  if (input.permission === undefined) return "unsupported"
  if (input.permission === "denied") return "blocked"
  return input.chosen && input.permission === "granted" ? "on" : "off"
}

/** The questions that came up since the project was last read. The first read of a project only learns what is already open. */
export function createQuestionLog() {
  const seen = new Map<string, Set<string>>()
  return {
    take(directory: string, questions: Question[]): Question[] {
      const open = questions.filter((question) => question.status === "pending")
      const known = seen.get(directory)
      seen.set(directory, new Set([...(known ?? []), ...open.map(keyOf)]))
      return known ? open.filter((question) => !known.has(keyOf(question))).sort((a, b) => a.askedAt - b.askedAt) : []
    },
    clear: () => seen.clear(),
  }
}

export const keyOf = (question: Pick<Question, "id" | "askedAt">) => `${question.id}:${question.askedAt}`

/** Takes a question for this tab. False when another tab has it. */
export function claim(storage: NotifyEnv["storage"], key: string): boolean {
  let told: string[] = []
  try {
    const stored = JSON.parse(storage.getItem(TOLD_KEY) ?? "[]")
    if (Array.isArray(stored)) told = stored
  } catch {}
  if (told.includes(key)) return false
  storage.setItem(TOLD_KEY, JSON.stringify([...told, key].slice(-TOLD_MAX)))
  return true
}

export interface NotifierOptions {
  env: NotifyEnv
  /** Reads the questions and the board's own merges of the project on screen, also while the page is hidden. */
  read(): Promise<{ directory: string; questions: Question[]; merged?: Merged[] }>
  onUpdated(listener: () => void): () => void
  /** A question the page was opened for, from a notification whose tab was closed. */
  initial?: OpenedQuestion
}

/** Tells about new questions and the board's own merges of the project on screen while the user has notifications on. */
export function createNotifier(options: NotifierOptions): BoardNotifications & { dispose(): void } {
  const { env } = options
  const chosen = () => env.storage.getItem(CHOICE_KEY) === "on"
  let failed = false
  const current = (): NotificationState => (failed ? "unsupported" : notifyState({ secure: env.secure, permission: env.permission(), chosen: chosen() }))
  const [state, setState] = createSignal(current())
  const log = createQuestionLog()
  const listeners = new Set<(question: OpenedQuestion) => void>()
  let waiting = options.initial
  let tab = ""
  let open = new Set<string>()

  const opened = (question: OpenedQuestion) => {
    if (listeners.size === 0) waiting = question
    listeners.forEach((listener) => listener(question))
  }
  const looking = () => tab === "questions" && env.focused()

  const tell = async (directory: string, question: Question) => {
    if (!looking()) await new Promise((resolve) => setTimeout(resolve, YIELD_MS))
    const key = keyOf(question)
    if (state() !== "on" || !open.has(key)) return
    if (!(await env.exclusive(() => claim(env.storage, key))) || looking()) return
    const target = { id: question.id, directory }
    try {
      await env.show({ title: `${question.agent ?? "An agent"} has a question`, body: question.question, tag: `the-board:${key}`, question: target }, () => opened(target))
    } catch {
      failed = true
      update()
    }
  }

  const toldMerge = async (directory: string, item: Merged) => {
    const key = `merged:${item.id}`
    if (state() !== "on" || !(await env.exclusive(() => claim(env.storage, key)))) return
    try {
      await env.show({ title: `The board merged PR #${item.number}`, body: item.title, tag: `the-board:${key}`, question: { id: "", directory } }, () => {})
    } catch {
      failed = true
      update()
    }
  }

  /** Merges before this were not asked to be told about. */
  let since = Date.now()
  let reading = false
  let again = false
  let lastRead = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const read = async () => {
    timer = undefined
    if (reading) return void (again = true)
    reading = true
    lastRead = Date.now()
    try {
      const { directory, questions, merged } = await options.read()
      if (stop) {
        open = new Set(questions.filter((question) => question.status === "pending").map(keyOf))
        for (const question of log.take(directory, questions)) void tell(directory, question)
        for (const item of merged ?? []) if (item.at >= since) void toldMerge(directory, item)
      }
    } catch {
      // The next event or the timer reads again.
    } finally {
      reading = false
      if (again) {
        again = false
        soon()
      }
    }
  }
  const soon = () => {
    if (!stop || timer) return
    timer = setTimeout(() => void read(), Math.max(0, lastRead + READ_EVERY_MS - Date.now()))
  }

  let stop: (() => void) | undefined
  const start = () => {
    // What was asked while notifications were off is not new.
    log.clear()
    since = Date.now()
    const unsubscribe = options.onUpdated(soon)
    const poll = setInterval(soon, POLL_MS)
    stop = () => {
      unsubscribe()
      clearInterval(poll)
      if (timer) clearTimeout(timer)
      timer = undefined
    }
    void read()
  }
  const update = () => {
    const next = current()
    setState(next)
    if (next === "on" && !stop) start()
    else if (next !== "on" && stop) {
      stop()
      stop = undefined
    }
  }
  const unwatch = env.onChange(update)
  update()

  return {
    state,
    async toggle() {
      if (state() === "on") env.storage.removeItem(CHOICE_KEY)
      else if (state() === "off") {
        if (env.permission() !== "granted") await env.requestPermission()
        if (env.permission() === "granted") env.storage.setItem(CHOICE_KEY, "on")
      }
      update()
      return state()
    },
    showing(next) {
      tab = next
    },
    onOpened(listener) {
      listeners.add(listener)
      if (waiting) listener(waiting)
      waiting = undefined
      return () => void listeners.delete(listener)
    },
    dispose() {
      unwatch()
      stop?.()
      stop = undefined
    },
  }
}

/** The question named in the address a notification opens (see web/sw.js). */
export function questionFromHash(hash: string): OpenedQuestion | undefined {
  const values = new URLSearchParams(hash.replace(/^#/, ""))
  const id = values.get("question")
  return id ? { id, directory: values.get("directory") ?? undefined } : undefined
}
