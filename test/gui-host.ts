import { emptySnapshot, type Snapshot } from "../src/board.js"
import type { Question } from "../src/questions.js"
import { splitSnapshot, type Part } from "../src/sync.js"

/** A stand-in for OpenCode Desktop's plugin host: `ui.*` returns plain objects, and the services record what is asked of them. */

export type Node = { type: string; props: Record<string, any>; children: Node[]; text?: string }

const NO_CHILDREN = new Set(["text", "icon", "rich", "shimmer"])
/** The app stops drawing a panel that gives these to anything but a frame, an option or a listbox. */
const FRAME_ONLY = ["borderSides", "focusGroup", "direction", "stickyTop"]
const FRAMES = new Set(["frame", "option", "listbox"])

const checked = (type: string, props: any) => {
  const wrong = FRAMES.has(type) ? undefined : FRAME_ONLY.find((name) => props?.[name] !== undefined)
  if (wrong) throw new Error(`unknown prop \`${wrong}\` on ui.${type}`)
  return props ?? {}
}

export const fakeUi: any = new Proxy(
  {},
  {
    get: (_, type: string) =>
      type === "virtualList"
        ? (props: any) => ({ type, props, children: Array.from({ length: props.count }, (_, index) => props.renderRow(index)) })
        : (first: any, second?: any) =>
            NO_CHILDREN.has(type)
              ? { type, props: second ?? {}, children: [], text: String(first) }
              : { type, props: checked(type, first), children: (Array.isArray(second) ? second : second ? [second] : []).filter(Boolean) },
  },
)

export const walk = (node: Node): Node[] => [node, ...node.children.flatMap(walk)]
export const words = (node: Node): string =>
  walk(node)
    .flatMap((item) => [item.text, item.props.text, item.props.source, item.props.placeholder, item.props.title, item.props.description, ...(item.props.items ?? []).flatMap((tab: any) => [tab.label, tab.badge])])
    .filter(Boolean)
    .join("\n")
export const byKey = (node: Node, key: string) => walk(node).find((item) => item.props.key === key)

export const fakeView: any = { dark: true, reducedMotion: false, Memo: (_key: string, _version: unknown, build: () => unknown) => build(), Handler: (run: unknown) => run }

function signal() {
  const listeners = new Set<(...args: any[]) => void>()
  let version = 0
  return {
    Connect: (run: (...args: any[]) => void) => (listeners.add(run), { Connected: true, Disconnect: () => listeners.delete(run) }),
    Fire: (...args: any[]) => {
      version++
      listeners.forEach((run) => run(...args))
    },
    Version: () => version,
  }
}

function editor() {
  let text = ""
  let version = 0
  return { Text: () => text, SetText: (next: string) => ((text = next), version++), Version: () => version, Insert: (more: string) => ((text += more), version++), Focus() {}, Blur() {}, KeyPressed: signal() }
}

export const question = (over: Partial<Question> = {}): Question => ({
  id: "q1",
  sessionID: "ses_alma",
  agent: "Alma",
  branch: null,
  question: "Which database?",
  context: "The tests need one.",
  options: [{ label: "SQLite", description: "No server." }, { label: "Postgres", recommended: true }],
  status: "pending",
  answer: null,
  askedAt: 1000,
  answeredAt: null,
  thinking: false,
  delivered: false,
  thread: [],
  ...over,
})

/** The board plugin of one server: keeps a snapshot per folder and answers `sync` by hash, as the real one does. */
export function fakeServer() {
  const boards = new Map<string, Snapshot>()
  const calls: { method: string; input: any; server?: string; directory?: string }[] = []
  let failure: any
  /** What a method answers, by its name. */
  const outputs: Record<string, unknown> = {}
  /** What a method is refused with, by its name. */
  const refusals: Record<string, unknown> = {}
  /** The methods an older board does not have. */
  const unknown = new Set<string>()
  return {
    boards,
    outputs,
    refusals,
    unknown,
    calls,
    fail: (reply: any) => (failure = reply),
    async rpc(method: string, input: any, options: { server?: string; directory?: string }) {
      calls.push({ method, input, ...options })
      if (failure) return failure
      if (refusals[method]) return refusals[method]
      if (unknown.has(method)) {
        const body = { _tag: "RpcError", type: "rpc.method_not_found", message: `Unknown RPC method: the-board.${method}` }
        return { ok: false, status: 400, text: JSON.stringify(body), json: body }
      }
      const snapshot = boards.get(options.directory ?? "") ?? emptySnapshot
      if (method !== "sync") return { ok: true, status: 200, text: "", json: { output: outputs[method] ?? {} } }
      const parts = splitSnapshot(snapshot) as Record<string, unknown>
      const changed: Record<string, unknown> = {}
      for (const name of input.want as Part[]) {
        const hash = String(Bun.hash(JSON.stringify(parts[name])))
        if (input.have[name] !== hash) changed[name] = { hash, data: parts[name] }
      }
      return { ok: true, status: 200, text: "", json: { output: { changed } } }
    },
  }
}

/** `remote`: the plugin came from the server it shows, as in OpenCode Web, and may not reach another. */
export function fakeHost(server = fakeServer(), remote = false) {
  const clock = { now: 1_000_000 }
  const timers: { at: number; run: () => unknown; every?: number }[] = []
  const done = { toasts: [] as any[], notified: [] as any[], opened: [] as any[], panels: [] as any[], urls: [] as string[], copied: [] as string[], menus: [] as any[], confirms: [] as any[], prompts: [] as any[], dialogs: [] as any[], settings: [] as any[] }
  const reply = { menu: null as string | null, confirm: true, select: null as string | null, prompt: null as string | null }
  /** The app's model catalog. */
  const models: { providerId: string; modelId: string; name: string; providerName?: string }[] = []
  const sessions = [{ id: "ses_alma", serverId: "local", directory: "/app" }] as any[]
  let routed: any = sessions[0]
  const events = signal()
  const focus = signal()
  const changedServers = signal()
  const connected = signal()
  const routedChanged = signal()
  const sessionChanged = signal()
  let dialog: string | undefined
  const values = new Map<string, any>()
  const servers = [{ key: "local", state: "ready" }] as any[]
  const added = { panel: undefined as any, titlebar: undefined as any, settings: undefined as any, dialog: undefined as any, dialogs: new Map<string, any>(), commands: new Map<string, any>(), pill: undefined as any }
  const toast = (variant: string) => (title: string, description?: string) => void done.toasts.push({ variant, title, description })
  const services: Record<string, any> = {
    Server: { RpcAsync: (_id: string, method: string, input: any, options: any) => server.rpc(method, input, options), OnEvent: (_name: string, options?: any) => {
        if (remote && options?.server === "*") throw new Error("Remote plugin cannot subscribe to events from another server")
        return events
      }, Connected: connected },
    App: { Route: () => (routed ? { kind: "session", server: routed.serverId, sessionId: routed.id, directory: routed.directory } : { kind: "home" }), RouteChanged: signal() },
    Servers: { Current: () => "local", List: () => servers, Changed: changedServers },
    Sessions: { Get: (id: string) => sessions.find((item) => item.id === id) ?? null, Routed: () => routed, Open: () => sessions, List: () => sessions, Changed: sessionChanged, RoutedChanged: routedChanged },
    Tabs: { Open: (spec: any) => (done.opened.push(spec), "tab"), Changed: signal() },
    Layout: { OpenPanel: (id: string, options?: any) => done.panels.push({ id, ...options }), TogglePanel: (id: string) => done.panels.push({ id, toggle: true }), PanelState: () => "closed", Narrow: () => false, OpenSettings: (id?: string) => done.settings.push(id) },
    Dialog: {
      ConfirmAsync: async (spec: any) => (done.confirms.push(spec), reply.confirm),
      SelectAsync: async (spec: any) => (done.prompts.push(spec), reply.select),
      PromptAsync: async (spec: any) => (done.prompts.push(spec), reply.prompt),
      Open: (id: string) => ((dialog = id), done.dialogs.push(id)),
      Close: () => ((dialog = undefined), done.dialogs.push(null)),
      IsOpen: (id: string) => dialog === id,
      AnyOpen: () => dialog !== undefined,
    },
    Menu: { OpenAsync: async (spec: any) => (done.menus.push(spec), reply.menu) },
    Toast: { Show: (spec: any) => done.toasts.push(spec), Info: toast("default"), Success: toast("success"), Error: toast("error") },
    Diff: { FromPatch: (patch: string) => ({ patch }) },
    Models: { List: () => models },
    Notifications: { Notify: (spec: any) => done.notified.push(spec) },
    System: { Now: () => clock.now, OpenExternal: (url: string) => done.urls.push(url), CopyText: (text: string) => done.copied.push(text) },
    Store: {
      Value: (name: string, initial: any) => {
        let version = 0
        return { Get: () => values.get(name) ?? initial, Set: (next: any) => (values.set(name, next), version++), Version: () => version }
      },
    },
  }
  const ctx: any = {
    GetService: (name: string) => services[name],
    CreateSignal: signal,
    CreateEditor: editor,
    FocusChanged: focus,
    AddPanel: (spec: any) => (added.panel = spec),
    AddSettingsPage: (spec: any) => (added.settings = spec),
    AddDialog: (spec: any) => (added.dialogs.set(spec.id, spec), spec.id === "template" && (added.dialog = spec)),
    AddCommand: (spec: any) => added.commands.set(spec.id, spec),
    AddTitlebarItem: (spec: any) => ((added.titlebar = spec), { Refresh() {}, Withdraw() {} }),
    AddComposerPill: (spec: any) => ((added.pill = spec), { Refresh() {}, Withdraw() {} }),
  }
  const later = (seconds: number, run: () => unknown) => timers.push({ at: clock.now + seconds * 1000, run })
  const globals = { task: { delay: later, defer: (run: () => unknown) => later(0, run), wait: (seconds = 0) => new Promise<void>((resolve) => later(seconds, resolve)) }, setInterval: (run: () => unknown, ms: number) => timers.push({ at: clock.now + ms, run, every: ms }) }
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve()
  }
  return {
    ctx,
    server,
    done,
    reply,
    models,
    added,
    servers,
    sessions,
    values,
    clock,
    /** Runs `setup` with the host's globals in place. */
    start(setup: (ctx: any, ui: any) => void) {
      Object.assign(globalThis, { task: globals.task })
      const real = globalThis.setInterval
      globalThis.setInterval = globals.setInterval as any
      try {
        setup(ctx, fakeUi)
      } finally {
        globalThis.setInterval = real
      }
    },
    /** Lets time pass, running what is due on the way. */
    async pass(ms: number) {
      const end = clock.now + ms
      for (;;) {
        await settle()
        const due = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        clock.now = Math.max(clock.now, due.at)
        if (due.every) due.at += due.every
        else timers.splice(timers.indexOf(due), 1)
        due.run()
      }
      clock.now = end
      await settle()
    },
    draw: (props: any = {}): Node => added.panel.render(fakeView, { sessionId: "ses_alma", directory: "/app", active: true, placement: "side", width: 480, height: 800, ...props }),
    event: (directory: string, key = "local") => events.Fire({ type: "rpc.the-board.updated", data: {}, serverId: key, server: key, directory }),
    focus: (on: boolean) => focus.Fire(on),
    route: (session: any) => ((routed = session), routedChanged.Fire(session)),
    serversChanged: () => changedServers.Fire(),
    /** The event connection of the plugin's server goes up or down. */
    connected: (up: boolean) => connected.Fire(up),
    /** A turn of a session begins or ends. */
    busy: (id: string, busy: boolean) => {
      const session = sessions.find((item) => item.id === id)
      session.busy = busy
      sessionChanged.Fire(session)
    },
    /** What the composer of a session draws. */
    pill: (id = "ses_alma") => added.pill.show({ sessionId: id, directory: "/app" }),
  }
}
