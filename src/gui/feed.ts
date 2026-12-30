import { emptySnapshot, shareStructure, type Snapshot } from "../board.js"
import { mergeParts, type Part, type Parts } from "../sync.js"

/** What the app's `Server.RpcAsync` resolves with. */
export type Reply = { ok: boolean; status: number; json?: any; text: string; error?: string }
export type Call = (method: string, input: object, timeoutSec?: number) => Promise<Reply>

/** offline: nothing answered. missing: the server answers, but has no board plugin. error: the board answered with a failure. */
export type FeedStatus = "loading" | "ready" | "offline" | "missing" | "error"

export type Feed = {
  readonly server: string
  readonly directory: string
  status(): FeedStatus
  /** Why the last load failed, for the `error` status. */
  error(): string
  snapshot(): Snapshot
  /** Whether a part was loaded at least once: a tab whose parts were not is still loading, not empty. */
  has(part: Part): boolean
  /** When the board was last read, in milliseconds. 0 before the first time. */
  loadedAt(): number
  /** Loads the given parts. One request is out at a time; what is asked for meanwhile is one request after it. */
  refresh(parts: Part[]): Promise<void>
  /** Runs one of the board's methods, and throws the reason when it fails. */
  run<T = unknown>(method: string, input: object, timeoutSec?: number): Promise<T>
}

const outputOf = (reply: Reply) => (reply.json && typeof reply.json === "object" && "output" in reply.json ? reply.json.output : reply.json)

const errorOf = (reply: Reply) => {
  const body = reply.json as { message?: unknown; error?: { message?: unknown }; data?: { message?: unknown } } | undefined
  const said = body?.message ?? body?.error?.message ?? body?.data?.message
  return String(said || reply.error || reply.text || `The server answered ${reply.status}`).slice(0, 200)
}

const NO_METHOD = /method_not_found|Unknown RPC method/i

/** What a failed reply says about the server. */
export function failureOf(reply: Reply): "offline" | "missing" | "no-method" | "error" {
  if (reply.status === 0) return "offline"
  const text = `${reply.text ?? ""} ${reply.error ?? ""}`
  if (NO_METHOD.test(text)) return "no-method"
  // OpenCode answers 400 `rpc.unavailable` for an RPC no plugin has registered, and an older server without RPC has no such route.
  if (reply.status === 404 || /rpc\.unavailable|RPC is unavailable/i.test(text)) return "missing"
  return "error"
}

/** The kind of failure behind an error that `run` threw. */
export const failureOfError = (error: unknown) => (error as { failure?: ReturnType<typeof failureOf> }).failure ?? "error"

/** Whether `run` failed because the server's board is older and has no such method. */
export const lacksMethod = (error: unknown) => failureOfError(error) === "no-method"

/** The board of one project on one server: loaded in pieces by hash with `sync`, as the web board does. */
export function createFeed(input: {
  server: string
  directory: string
  call: Call
  now?: () => number
  onChange: () => void
}): Feed {
  const now = input.now ?? Date.now
  let snapshot: Snapshot = emptySnapshot
  let status: FeedStatus = "loading"
  let error = ""
  let loadedAt = 0
  const hashes: Partial<Record<Part, string>> = {}
  let running: Promise<void> | undefined
  let queued: Set<Part> | undefined
  // A server with an older plugin has no `sync`, and is asked for the whole board.
  let whole = false

  const fail = (reply: Reply) => {
    const kind = failureOf(reply)
    const next: FeedStatus = kind === "no-method" ? "error" : kind
    const text = errorOf(reply)
    if (next === status && text === error) return
    status = next
    error = text
    input.onChange()
  }

  const accept = (next: Snapshot) => {
    const shared = shareStructure(snapshot, next)
    const same = status === "ready" && (Object.keys(shared) as (keyof Snapshot)[]).every((key) => shared[key] === snapshot[key])
    loadedAt = now()
    status = "ready"
    error = ""
    snapshot = shared
    if (!same) input.onChange()
  }

  const load = async (want: Part[]) => {
    if (!whole) {
      const have: Record<string, string> = {}
      for (const part of want) if (hashes[part]) have[part] = hashes[part]!
      const reply = await input.call("sync", { have, want })
      if (reply.ok) {
        const changed = (outputOf(reply)?.changed ?? {}) as Partial<Record<Part, { hash: string; data: unknown }>>
        const parts: Record<string, unknown> = {}
        for (const name of Object.keys(changed) as Part[]) {
          const piece = changed[name]
          if (!piece) continue
          parts[name] = piece.data
          hashes[name] = piece.hash
        }
        return accept(mergeParts(snapshot, parts as Partial<Parts>))
      }
      if (failureOf(reply) !== "no-method") return fail(reply)
      whole = true
    }
    const reply = await input.call("list", {})
    if (!reply.ok) return fail(reply)
    accept(outputOf(reply) as Snapshot)
  }

  const refresh = (parts: Part[]): Promise<void> => {
    if (running) {
      queued = new Set([...(queued ?? []), ...parts])
      return running
    }
    running = (async () => {
      let want: Part[] | undefined = parts
      while (want) {
        try {
          await load(want)
        } catch (reason) {
          fail({ ok: false, status: -1, text: reason instanceof Error ? reason.message : String(reason) })
        }
        want = queued ? [...queued] : undefined
        queued = undefined
      }
    })().finally(() => {
      running = undefined
    })
    return running
  }

  return {
    server: input.server,
    directory: input.directory,
    status: () => status,
    error: () => error,
    snapshot: () => snapshot,
    has: (part) => (whole ? loadedAt > 0 : hashes[part] !== undefined),
    loadedAt: () => loadedAt,
    refresh,
    async run(method, args, timeoutSec) {
      const reply = await input.call(method, args, timeoutSec)
      if (!reply.ok) throw Object.assign(new Error(reply.status === 0 ? "The server did not answer" : errorOf(reply)), { failure: failureOf(reply) })
      return outputOf(reply)
    },
  }
}
