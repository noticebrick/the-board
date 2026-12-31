import { resumeLine } from "../resume-text.js"
import { span, type Item } from "../work.js"
import { lacksMethod, type Feed } from "./feed.js"

// The pill above the composer of an agent's session: what it waits for while its chat looks finished. It asks the board
// only about sessions on screen, when the board says something changed or a turn ends, with the Board panel closed or not.

/** A composer not drawn for this long is not on screen. The pill is drawn again on every tick. */
const SEEN_MS = 12_000
const FORGET_MS = 10 * 60_000
/** Events that come in a burst are one request. */
const SOON_SEC = 0.3
/** A change in another folder rarely concerns the session, though it can, as with a worktree of its project. */
const LATER_SEC = 1.5
/** A board that cannot be read, as right after a restart, is soon asked again, and then now and then. */
const FIRST_RETRY_SEC = 1.5
const FIRST_RETRIES = 8
const RETRY_MS = 15_000
/** What keeps the label on one line of a phone. */
const NAME_CHARS = 24

const cut = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, chars - 1).trimEnd()}…` : text)
const named = (item: Item) => `${item.note === "paused" ? "paused " : ""}${item.name}`
const PLURAL: Partial<Record<Item["kind"], string>> = { command: "commands", subagent: "subagents", agent: "agents", goal: "steps", pr: "pull requests" }
const ICONS: Record<Item["kind"], IconName> = { question: "speech-bubble", resume: "clock", command: "console", subagent: "bubble-5", agent: "brain", goal: "checklist", pr: "branch" }

/** The pill's few words about what `agentWaits` found, whose first item matters most. */
export function pillLabel(items: Item[], now: number): { label: string; icon: IconName; tone: Tone } {
  const [first, ...rest] = items as [Item, ...Item[]]
  const questions = items.filter((item) => item.kind === "question").length
  if (questions) return { label: questions === 1 ? "Needs your answer" : `Needs ${questions} answers`, icon: ICONS.question, tone: "warning" }
  const more = rest.length ? ` +${rest.length}` : ""
  if (first.resume) return { label: `${resumeLine({ ...first.resume, subagent: undefined }, now)}${more}`, icon: ICONS.resume, tone: "warning" }
  const alike = rest.length > 0 && items.every((item) => item.kind === first.kind && !item.you)
  const times = (alike ? items : [first]).flatMap((item) => (item.since === undefined ? [] : [item.since]))
  const what = alike ? `${items.length} ${PLURAL[first.kind]}` : `${cut(named(first), NAME_CHARS)}${more}`
  return { label: `Waiting for ${what}${times.length ? ` · ${span(now - Math.min(...times))}` : ""}`, icon: ICONS[first.kind], tone: first.you ? "warning" : "accent" }
}

type RowActions = { open(item: Item): void; resume(sessionID: string, action: "now" | "stop"): void; board(): void }

/** Everything it waits for, one row each, and the way to the board. */
export function pillRows(items: Item[], now: number, act: RowActions): ComposerPillRow[] {
  const rows = items.flatMap((item, index): ComposerPillRow[] => {
    const id = `${item.kind}:${index}`
    const time = item.since === undefined ? undefined : span(now - item.since)
    const row = item.resume
    if (!row) {
      const detail = item.note === "queued" && time ? `queued · ${time}` : time
      return [{ id, label: cut(named(item), 60), icon: ICONS[item.kind], ...(item.you ? { tone: "warning" as const } : {}), ...(detail ? { detail } : {}), run: () => act.open(item) }]
    }
    const who = row.subagent ? { detail: cut(row.subagent, 24) } : {}
    return [
      { id, label: resumeLine({ ...row, subagent: undefined }, now), icon: ICONS.resume, tone: "warning", ...who, run: () => act.open(item) },
      ...(row.state === "waiting" ? [{ id: `${id}:now`, label: "Try now", icon: "refresh" as const, ...who, run: () => act.resume(row.sessionID, "now") }] : []),
      { id: `${id}:stop`, label: "Stop trying", icon: "stop", ...who, run: () => act.resume(row.sessionID, "stop") },
    ]
  })
  return [...rows, { id: "board", label: "Open board", icon: "checklist", run: () => act.board() }]
}

type One = {
  server: string
  sessionID: string
  directory: string
  items: Item[]
  /** Its own turn runs, as the board has it. */
  turn?: boolean
  /** As the app has it, which counts the subagents too: only a change of it says something. */
  busy: boolean
  seenAt: number
  askedAt: number
  /** It may have changed while nobody looked. */
  stale: boolean
  failures: number
  /** When the request that waits to be made goes out. */
  due?: number
  loading?: true
  again?: true
}

export function createPill(
  ctx: WindowContext,
  deps: { feed(server: string, directory: string): Feed; open(feed: Feed, item: Item): void; resume(feed: Feed, sessionID: string, action: "now" | "stop"): void; board(sessionID: string): void },
) {
  // An older OpenCode has no pills.
  if (typeof ctx.AddComposerPill !== "function") return undefined
  const Sessions = ctx.GetService("Sessions")
  const Servers = ctx.GetService("Servers")
  const System = ctx.GetService("System")
  const sessions = new Map<string, One>()
  /** The servers whose board is from before this. */
  const without = new Set<string>()

  const onScreen = (one: One) => System.Now() - one.seenAt < SEEN_MS || Sessions.Routed()?.id === one.sessionID

  const load = async (one: One) => {
    if (without.has(one.server)) return
    if (one.loading) return void (one.again = true)
    one.loading = true
    one.stale = false
    one.askedAt = System.Now()
    try {
      const { waits, turns } = await deps.feed(one.server, one.directory).run<{ waits?: Record<string, Item[]>; turns?: string[] }>("waits", { sessionIDs: [one.sessionID] })
      one.items = waits?.[one.sessionID] ?? []
      one.turn = !!turns?.includes(one.sessionID)
      one.failures = 0
    } catch (error) {
      if (lacksMethod(error)) {
        without.add(one.server)
        one.items = []
      } else if (++one.failures <= FIRST_RETRIES) task.delay(FIRST_RETRY_SEC, () => void (one.failures && load(one)))
      // What it waited for is not known any more, and its time must not count on.
      else one.items = []
    }
    delete one.loading
    pill.Refresh()
    if (one.again) {
      delete one.again
      void load(one)
    }
  }

  const soon = (one: One, seconds = SOON_SEC) => {
    const due = System.Now() + seconds * 1000
    if (one.due !== undefined && one.due <= due) return
    one.due = due
    task.delay(seconds, () => {
      // A sooner one took its place.
      if (one.due !== due) return
      delete one.due
      void load(one)
    })
  }

  /** A turn that begins or ends changes what the pill shows, and the app often knows of it before the board's event. */
  const turned = (one: One, busy: boolean) => {
    if (one.busy === busy) return
    one.busy = busy
    soon(one)
  }

  const pill = ctx.AddComposerPill({
    id: "waits",
    show: (props) => {
      // The composer of a session that is not made yet has no id.
      if (!props.sessionId) return null
      const session = Sessions.Get(props.sessionId)
      const server = session?.serverId ?? Servers.Current() ?? "local"
      const key = `${server}\0${props.sessionId}`
      const directory = session?.directory ?? props.directory
      let one = sessions.get(key)
      if (!one) sessions.set(key, (one = { server, sessionID: props.sessionId, directory, items: [], busy: !!session?.busy, seenAt: 0, askedAt: 0, stale: true, failures: 0 }))
      // A session can move to another folder, and its board is read there.
      if (one.directory !== directory) {
        one.directory = directory
        one.stale = true
      }
      one.seenAt = System.Now()
      turned(one, !!session?.busy)
      if (one.stale) {
        one.stale = false
        soon(one)
      }
      // While the agent has its turn the chat shows that it is not done: only a question for the human is added.
      const items = one.turn ? one.items.filter((item) => item.kind === "question") : one.items
      if (!items.length) return null
      const now = System.Now()
      const feed = deps.feed(one.server, one.directory)
      const label = pillLabel(items, now)
      const rows = pillRows(items, now, {
        open: (item) => deps.open(feed, item),
        resume: (sessionID, action) => deps.resume(feed, sessionID, action),
        board: () => deps.board(props.sessionId),
      })
      return { ...label, title: label.label, rows }
    },
  })

  Sessions.Changed?.Connect((session) => {
    const one = sessions.get(`${session.serverId}\0${session.id}`)
    if (one) turned(one, session.busy)
  })

  const changed = (server: string, directory?: string) => {
    for (const one of sessions.values()) {
      if (one.server !== server) continue
      if (onScreen(one)) soon(one, directory && directory !== one.directory ? LATER_SEC : SOON_SEC)
      else one.stale = true
    }
  }

  return {
    /** The server's board says something changed. */
    changed,
    /** The app has lost the server: what it waits for is not known, and the times must not count on. */
    lost(server: string) {
      for (const one of sessions.values()) if (one.server === server) one.items = []
      pill.Refresh()
    },
    /** The server is back: its board may be another version, and events were missed. */
    reconnected(server: string) {
      without.delete(server)
      changed(server)
    },
    /** Moves the times on, and forgets what has long left the screen. No request is made of a board that answers. */
    tick() {
      for (const [key, one] of sessions) {
        if (!onScreen(one)) {
          if (System.Now() - one.seenAt > FORGET_MS) sessions.delete(key)
        } else if (one.failures && System.Now() - one.askedAt >= RETRY_MS) void load(one)
      }
      if (sessions.size) pill.Refresh()
    },
  }
}
