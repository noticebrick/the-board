import { spawn } from "node:child_process"
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { activity, type SessionTimes } from "./agents.js"
import type { HelperInput, Update } from "./apply-update.js"
import { globalState } from "./json-store.js"
import type { CommandQueue } from "./queue.js"
import type { UpdateState } from "./update.js"

/**
 * "Restart when idle": the queue starts nothing and sends no message until no agent is in a turn and no command runs, then
 * OpenCode is restarted. One server runs every project, so there is one of these per process. The hold is in memory: a
 * restarted server starts without it.
 */

/** How long the server must stay idle: a turn that ends is often followed by the next one at once. */
export const SETTLE_MS = 3000
/** Longer before an update, which nobody may be watching for. */
export const UPDATE_SETTLE_MS = 20_000
/** A restart that has not replaced this process by now did not happen. */
export const LIFT_MS = 120_000

export type Method = { auto: true; file: string } | { auto: false; how: string }

export type RestartState = {
  phase: "off" | "waiting" | "ready" | "restarting"
  /** The board restarts OpenCode itself. False where the human has to. */
  auto: boolean
  agents: string[]
  commands: string[]
  /** How the human restarts, where the board cannot. */
  how?: string
  /** Why the last restart did not happen. */
  failed?: string
  /** The version the restart updates the board to. */
  target?: { commit: string; title: string }
  /** New versions of the board (see update.ts). */
  update?: UpdateState
}

export const stateDir = (env: NodeJS.ProcessEnv = process.env) => join(env.XDG_STATE_HOME ?? join(env.HOME ?? homedir(), ".local", "state"), "opencode")

/** The registration file of the background service that this process is. */
export function serviceFile(dir: string, pid: number) {
  try {
    for (const name of readdirSync(dir)) {
      if (!/^service(-[\w.-]+)?\.json$/.test(name)) continue
      try {
        if (JSON.parse(readFileSync(join(dir, name), "utf8")).pid === pid) return join(dir, name)
      } catch {}
    }
  } catch {}
  return undefined
}

/**
 * How this server can be restarted. Only the background service (`opencode service`, which the desktop app uses too) has
 * something that starts it again, and only on Linux has that been seen to work from inside the server.
 */
export function restartMethod(input: { platform: string; argv: string[]; file: string | undefined; execPath?: string }): Method {
  if (input.file) {
    if (input.platform === "linux") return { auto: true, file: input.file }
    // The desktop app's copy of the CLI is not on PATH.
    const own = input.execPath && /(^|[\\/])opencode-cli(\.exe)?$/.test(input.execPath) ? `"${input.execPath}"` : undefined
    const cli = own ? (input.platform === "win32" ? `& ${own}` : own) : "opencode"
    return { auto: false, how: `Run: ${cli} service restart` }
  }
  if (input.argv.includes("--stdio")) return { auto: false, how: "Close OpenCode and open it again." }
  return { auto: false, how: "Stop opencode serve and start it again." }
}

/**
 * How an update restarts this server. It runs the restart from a process of its own, as a person would from a terminal,
 * so it works for the background service on Windows too.
 */
export function updateMethod(input: { platform: string; file: string | undefined }): Method {
  if (input.file && (input.platform === "linux" || input.platform === "win32")) return { auto: true, file: input.file }
  return { auto: false, how: "The board can restart only OpenCode's background service on Linux and Windows: update it by hand." }
}

export type Step = "wait" | "settle" | "restart" | "ready" | "lift"

/** What to do next with a hold. */
export function nextStep(input: {
  restartingSince: number | null
  auto: boolean
  /** How many things still run: turns, commands, messages on their way. */
  busy: number
  /** Since when nothing runs, or null while something does. */
  idleSince: number | null
  now: number
  /** How long it must have been idle. */
  settleMs?: number
}): Step {
  if (input.restartingSince !== null) return input.now - input.restartingSince >= LIFT_MS ? "lift" : "wait"
  if (input.busy > 0) return "wait"
  if (input.idleSince === null || input.now - input.idleSince < (input.settleMs ?? SETTLE_MS)) return "settle"
  return input.auto ? "restart" : "ready"
}

/** What a plugin instance lends: one per project folder. */
export type RestartHost = {
  directory: string
  queue: CommandQueue
  sessions(): Promise<{ id: string; title?: string; time?: SessionTimes }[]>
  /** Resolves once nothing runs in the session. */
  wait(sessionID: string): Promise<unknown>
  names(): Promise<Record<string, string>>
  changed(): void
}

/** Starts the helper that restarts the service, detached so that it outlives this server. Resolves when it ends. */
export function launchHelper({ logDir, ...input }: HelperInput & { logDir: string }) {
  mkdirSync(logDir, { recursive: true })
  const log = openSync(join(logDir, "restart.log"), "a")
  try {
    const child = spawn(process.execPath, [fileURLToPath(new URL("./restart-helper.ts", import.meta.url)), JSON.stringify(input)], {
      detached: true,
      windowsHide: true,
      stdio: ["ignore", log, log],
      // OpenCode is a Bun executable: this makes it run the script as Bun would.
      env: { ...process.env, BUN_BE_BUN: "1" },
    })
    child.unref()
    return new Promise<string>((resolve) => {
      child.once("error", (error) => resolve(error.message))
      child.once("exit", (code) => resolve(`the restart command ended (exit ${code}), see ${join(logDir, "restart.log")}`))
    })
  } finally {
    closeSync(log)
  }
}

type Wait = { done: boolean; failed: boolean }

type Deps = {
  method?: () => Method
  updateMethod?: () => Method
  launch?: typeof launchHelper
  now?: () => number
}

export class RestartControl {
  private hosts: RestartHost[] = []
  /** Every project folder that loaded the plugin, to load it again in the restarted server. */
  private directories = new Set<string>()
  /** Sessions that were seen to start a turn. */
  private started = new Set<string>()
  private waits = new Map<string, Wait>()
  private work = new Map<symbol, string>()
  private phase: RestartState["phase"] = "off"
  private method: Method = { auto: false, how: "" }
  private waiting = { agents: [] as string[], commands: [] as string[] }
  private failed: string | undefined
  private idleSince: number | null = null
  private restartingSince: number | null = null
  /** Counts the holds, so an answer that belongs to a cancelled one is ignored. */
  private round = 0
  private ticking = false
  private timer: ReturnType<typeof setInterval> | undefined
  private told = ""
  /** The update the restart applies. */
  private update: Update | undefined
  /** An update that waits for the server to be idle by itself: nothing is held until it is. */
  private quiet: Update | undefined

  constructor(private deps: Deps = {}) {}

  private now() {
    return (this.deps.now ?? Date.now)()
  }

  private queue() {
    return this.hosts.at(-1)?.queue
  }

  attach(host: RestartHost) {
    this.hosts.push(host)
    this.directories.add(host.directory)
    if (this.phase !== "off") host.queue.hold()
    return () => {
      this.hosts = this.hosts.filter((other) => other !== host)
    }
  }

  turnStarted(sessionID: string) {
    this.started.add(sessionID)
    // A turn too short to be seen by a tick still ends the quiet time an automatic update counts.
    if (this.phase === "off") this.idleSince = null
  }

  get holding() {
    return this.phase !== "off"
  }

  /** Counts work outside a turn and the queue, such as a side question, as something to wait for. */
  async during<T>(label: string, run: () => Promise<T>) {
    const key = Symbol()
    this.work.set(key, label)
    try {
      return await run()
    } finally {
      this.work.delete(key)
    }
  }

  state(): RestartState {
    return {
      phase: this.phase,
      auto: this.method.auto,
      agents: this.waiting.agents,
      commands: this.waiting.commands,
      ...(this.phase !== "off" && !this.method.auto ? { how: this.method.how } : {}),
      ...(this.failed ? { failed: this.failed } : {}),
      ...(this.update ? { target: { commit: this.update.to.slice(0, 7), title: this.update.title } } : {}),
    }
  }

  private readMethod(update = this.update) {
    if (update) return this.deps.updateMethod?.() ?? updateMethod({ platform: process.platform, file: serviceFile(stateDir(), process.pid) })
    return this.deps.method?.() ?? restartMethod({ platform: process.platform, argv: process.argv, file: serviceFile(stateDir(), process.pid), execPath: process.execPath })
  }

  /** With an update, the restart moves the plugin's clone to it first. */
  async whenIdle(update?: Update) {
    if (this.phase === "restarting") return
    if (update) {
      const method = this.readMethod(update)
      if (!method.auto) throw new Error(method.how)
      this.quiet = undefined
      this.update = update
    }
    if (this.phase === "off") this.begin()
    // A restart that was already waiting takes the update with it.
    else if (update) this.method = this.readMethod()
    this.idleSince = null
    await this.tick()
  }

  /** The automatic update: it takes the first time the server stays idle, and holds nothing back until then. */
  whenQuiet(update: Update) {
    if (this.phase !== "off" || !this.readMethod(update).auto) return
    if (this.quiet?.to !== update.to) this.idleSince = null
    this.quiet = update
    this.startTimer()
  }

  dropQuiet() {
    this.quiet = undefined
    if (this.phase === "off") this.stopTimer()
  }

  private startTimer() {
    this.timer ??= setInterval(() => void this.tick(), 1000)
    this.timer.unref?.()
  }

  private stopTimer() {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  private begin() {
    this.round++
    this.method = this.readMethod()
    this.phase = "waiting"
    this.failed = undefined
    this.idleSince = null
    this.restartingSince = null
    this.waiting = { agents: [], commands: [] }
    this.queue()?.hold()
    this.startTimer()
    this.publish()
  }

  cancel() {
    if (this.phase === "restarting") throw new Error("OpenCode is restarting.")
    this.end()
  }

  async restartNow() {
    if (this.phase === "restarting") return
    if (!this.readMethod().auto) throw new Error("The board cannot restart this server.")
    if (this.phase === "off") this.begin()
    this.restart()
  }

  private end(failed?: string) {
    this.round++
    this.phase = "off"
    this.failed = failed
    this.restartingSince = null
    this.waiting = { agents: [], commands: [] }
    this.update = undefined
    this.idleSince = null
    // An automatic update goes on waiting for its turn.
    if (!this.quiet) this.stopTimer()
    this.queue()?.release()
    this.publish()
  }

  private restart() {
    const method = this.method
    const queue = this.queue()
    if (!method.auto || !queue) return
    const round = this.round
    this.phase = "restarting"
    this.restartingSince = this.now()
    this.publish()
    const failed = (reason: string) => {
      if (this.round === round) this.end(reason)
    }
    try {
      void (this.deps.launch ?? launchHelper)({ file: method.file, directories: [...this.directories], logDir: queue.options.logDir, ...(this.update ? { update: this.update } : {}) }).then(failed)
    } catch (error) {
      failed(error instanceof Error ? error.message : String(error))
    }
  }

  // The sessions in a turn, in any project. A turn is found by its start event or by the session's own times, and
  // `wait` says whether it still runs: the times of a turn that a crash cut off never say it ended.
  private async busySessions(host: RestartHost) {
    const listed = await host.sessions()
    const known = new Map(listed.map((session) => [session.id, session]))
    const candidates = new Set(this.started)
    for (const session of listed) if (session.time?.busy !== undefined && session.time.busy > (session.time.idle ?? 0)) candidates.add(session.id)
    const busy: { id: string; title?: string }[] = []
    await Promise.all(
      [...candidates].map(async (id) => {
        let entry = this.waits.get(id)
        if (!entry || entry.done) {
          const next: Wait = { done: false, failed: false }
          entry = next
          this.waits.set(id, next)
          const answered = host.wait(id).then(
            () => void (next.done = true),
            (error) => {
              next.failed = !/not.?found/i.test(`${(error as { _tag?: string })?._tag ?? ""} ${error instanceof Error ? error.message : ""}`)
              next.done = true
            },
          )
          await Promise.race([answered, new Promise((resolve) => setTimeout(resolve, 200))])
        }
        const running = !entry.done || (entry.failed && (this.started.has(id) || activity(known.get(id)?.time, this.now()).busy))
        if (running) busy.push({ id, title: known.get(id)?.title })
        else this.started.delete(id)
      }),
    )
    return busy
  }

  /** What still runs: the sessions in a turn, the commands a restart waits for and a message on its way. */
  private async running(host: RestartHost) {
    const [sessions, named] = await Promise.all([this.busySessions(host), Promise.all(this.hosts.map((h) => h.names().catch(() => ({}))))])
    const names: Record<string, string> = Object.assign({}, ...named)
    const commands = [...host.queue.blocking().map((job) => job.description), ...this.work.values()]
    return { agents: sessions.map((s) => names[s.id] ?? s.title ?? s.id).toSorted(), commands, busy: sessions.length + commands.length + (host.queue.sending ? 1 : 0) }
  }

  /** An automatic update starts its restart once the server has been idle long enough. Until then nothing changes. */
  private async watchQuiet(host: RestartHost) {
    const { busy } = await this.running(host)
    const target = this.quiet
    if (!target || this.phase !== "off") return
    const now = this.now()
    this.idleSince = busy > 0 ? null : (this.idleSince ?? now)
    if (nextStep({ restartingSince: null, auto: true, busy, idleSince: this.idleSince, now, settleMs: UPDATE_SETTLE_MS }) !== "restart") return
    this.quiet = undefined
    this.update = target
    this.begin()
    this.restart()
  }

  async tick() {
    if ((this.phase === "off" && !this.quiet) || this.ticking) return
    const host = this.hosts.at(-1)
    if (this.phase === "restarting") {
      if (nextStep({ restartingSince: this.restartingSince, auto: true, busy: 0, idleSince: null, now: this.now() }) === "lift") this.end("OpenCode did not restart.")
      return
    }
    if (!host) return
    this.ticking = true
    const round = this.round
    try {
      if (this.phase === "off") return await this.watchQuiet(host)
      host.queue.hold()
      const { agents, commands, busy } = await this.running(host)
      if (round !== this.round || this.phase === ("restarting" as RestartState["phase"])) return
      this.waiting = { agents, commands }
      const now = this.now()
      this.idleSince = busy > 0 ? null : (this.idleSince ?? now)
      const step = nextStep({ restartingSince: null, auto: this.method.auto, busy, idleSince: this.idleSince, now, settleMs: this.update ? UPDATE_SETTLE_MS : SETTLE_MS })
      if (step === "restart") this.restart()
      else if (step === "ready") this.phase = "ready"
      else if (step === "wait") this.phase = "waiting"
      this.publish()
    } catch {
      // A server that cannot list its sessions is not known to be idle: the next tick asks again.
      this.idleSince = null
    } finally {
      this.ticking = false
    }
  }

  private publish() {
    const next = JSON.stringify(this.state())
    if (next === this.told) return
    this.told = next
    for (const host of this.hosts) host.changed()
  }
}

export const restartControl = () => globalState("restart", () => new RestartControl())
