import { turnEnded, type SessionTimes } from "./agents.js"
import type { Stop } from "./dispatches.js"
import { globalState, JsonStore, type Storage } from "./json-store.js"
import { judge, type ModelError, type Verdict } from "./resume-error.js"
import { until, type ResumeRow } from "./resume-text.js"
import { Serial } from "./serial.js"

// A turn that a passing provider error stopped is continued by the board. A provider's state cannot be asked for without a
// paid request, so the board waits, longer each time, and lets one agent per provider try. The others of that provider go
// on once it gets an answer. One server runs every project, so there is one of these per process.

/** The pauses between tries. After the last one the human is asked. */
export const PAUSES = [1, 2, 4, 8, ...Array<number>(11).fill(15)].map((minutes) => minutes * 60_000)
export const GIVE_UP_MS = 6 * 60 * 60_000
export const TICK_MS = 5000
/** A message that started no turn after this long did not arrive. */
export const LOST_MS = 2 * 60_000
/** A session that was continued this often within `GIVE_UP_MS` fails for a reason of its own. */
export const MOST_RESUMES = PAUSES.length
/** A session that this many shutdowns in a row cut off, with no answer in between, may be what restarts OpenCode. */
export const MOST_CUTS = 3
const STOPPED_KEEP_MS = 7 * 24 * 60 * 60_000

export const TRY_AGAIN = "Try again now"
export const LEAVE = "Leave it stopped"

/** Why a session is not to be continued at all, as `may` has it. */
const NEVER = { drop: "Its goal has moved on.", spent: "It is past its spending limit." }

export type ResumeSession = { time?: SessionTimes; outcome?: string }

/** Who a session is: an agent of the board, or a subagent of one. `root` is the agent's session. */
export type Who = { agent: string; root: string; subagent?: string; parent?: string }

/** What a plugin instance lends: one per project folder. */
export type ResumeHost = {
  projectID: string
  directory: string
  storage: Storage
  enabled(): boolean
  /** A restart waits: nothing is sent. */
  holding(): boolean
  /** Another server runs the board's queue, and acts for it. */
  standby(): boolean
  /** Null for a session that is gone, undefined when OpenCode could not be asked. */
  session(sessionID: string): Promise<ResumeSession | null | undefined>
  /** Undefined for a session that is no agent of this project and no subagent of one. */
  who(sessionID: string): Promise<Who | undefined>
  model(sessionID: string): Promise<{ provider: string; model: string } | undefined>
  /** Whether OpenCode lists the model. */
  listed(provider: string, model: string): Promise<boolean>
  /** Whether it may be continued now: its goal, its spending limit, and the limit on agents at work. */
  may(sessionID: string, root: string): Promise<"go" | "wait" | keyof typeof NEVER>
  /** A message of the board. A quiet one starts no turn. */
  send(sessionID: string, text: string, quiet: boolean): Promise<void>
  record(sessionID: string, agent: string, text: string, tone?: "warning"): Promise<void>
  ask(sessionID: string, question: string, context: string, options: { label: string; recommended?: boolean }[]): Promise<string>
  close(questionID: string): Promise<void>
  /** The board will not continue it: whoever waits to hear of its stop is told now. */
  left(stop: Stop): void
  changed(): void
}

type Entry = Who & {
  projectID: string
  directory: string
  sessionID: string
  provider: string
  model: string
  /** What it waits for with others: the provider, or one model of it that the provider says it does not have. */
  key: string
  error: ModelError
  state: ResumeRow["state"]
  stopID: string
  failedAt: number
  /** When the usage limit that stopped it ends. */
  limit?: number
  /** A try of its own failed: its next one is no sooner than this, though others get answers. */
  after?: number
  /** How many shutdowns in a row cut off a try of its, since it last got an answer. */
  cuts?: number
  why?: string
  /** The board gave up, or the human told it to: a next failure is not taken on. */
  final?: true
  sentAt?: number
  question?: string
}

/** A provider that did not answer. `began` is when the board noticed, and `since` what `GIVE_UP_MS` counts from. */
type Outage = { began: number; since: number; next: number; tries: number }

type State = {
  entries: Record<string, Entry>
  outages: Record<string, Outage>
  /** When each session was continued. */
  resumes: Record<string, number[]>
  /** The questions about what was given up, by id, with the project. */
  questions: Record<string, string>
}

const empty = (): State => ({ entries: {}, outages: {}, resumes: {}, questions: {} })

export const RESUME_KEY = "resume"

class ResumeStore extends JsonStore<State> {
  async read() {
    return { ...empty(), ...(await this.exclusive(() => this.readRaw())) }
  }

  save(state: State) {
    return this.exclusive(() => this.persist(structuredClone(state)))
  }
}

const cut = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, chars - 1)}…` : text)
const oneLine = (text: string, chars = 300) => cut(text.replace(/\s+/g, " ").trim(), chars)
const named = (entry: Who) => (entry.subagent ? `Subagent "${entry.subagent}" of ${entry.agent}` : entry.agent)
const logged = (entry: Who, text: string) => (entry.subagent ? `Subagent "${entry.subagent}": ${text.charAt(0).toLowerCase()}${text.slice(1)}` : text)
const stopOf = (entry: Entry): Stop => ({ id: entry.stopID, sessionID: entry.sessionID, how: "failed", detail: entry.error.message })
const resumable = (entry: Entry | undefined) => !!entry && entry.state !== "stopped"

const childNote = (subagent: string, sessionID: string, error: ModelError) =>
  [
    "# Subagent Stopped",
    `A provider error stopped your subagent "${subagent}" (${sessionID}): ${oneLine(error.message)}`,
    "The board continues it by itself once the provider answers again, and its result arrives as usual. Leave its work to it, and go on with what does not need it.",
  ].join("\n\n")

const leftNote = (subagent: string, sessionID: string, why: string) =>
  [
    "# Subagent Not Continued",
    `The board does not continue your subagent "${subagent}" (${sessionID}). ${why}`,
    "Continue it with the subagent tool and that sessionID, or go on without it.",
  ].join("\n\n")

function resumeMessage(entry: Entry, children: Entry[]) {
  const names = (list: Entry[]) => list.map((child) => `"${child.subagent}"`).join(", ")
  const going = children.filter(resumable)
  const stopped = children.filter((child) => !resumable(child))
  return [
    entry.limit ? "# Usage Limit" : "# Provider Error",
    `A ${entry.limit ? "usage limit" : "provider error"} stopped your turn: ${oneLine(entry.error.message)}`,
    `${entry.limit ? "The limit has reset." : "The provider may be back now."} Check what is already done before you go on, so that nothing is done twice.`,
    ...(going.length ? [`The board continues your subagent ${names(going)} by itself, and each result arrives on its own. Leave that work to it.`] : []),
    ...(stopped.length ? [`The board does not continue your subagent ${names(stopped)}.`] : []),
  ].join("\n\n")
}

type Deps = { now?: () => number; random?: () => number }

export class ResumeControl {
  private hosts: ResumeHost[] = []
  private state = empty()
  private loading: Promise<void> | undefined
  private turn = new Serial(2 * 60_000)
  private timer: ReturnType<typeof setInterval> | undefined
  /** Sessions whose failure is being looked at: they count as waiting from the moment it arrives. */
  private judging = new Set<string>()
  /** What was said to each stop: several plugin instances can hear one. */
  private seen = new Map<string, Promise<boolean>>()
  /** When the activity feed last said that a session stopped. */
  private said = new Map<string, number>()
  /** The model each session asked last, and when. */
  private asked = new Map<string, { provider: string; model: string; at: number }>()
  private saved = ""
  private behind = false

  constructor(private deps: Deps = {}) {}

  private now() {
    return (this.deps.now ?? Date.now)()
  }

  private pause(tries: number) {
    return PAUSES[Math.min(tries, PAUSES.length - 1)]! * (0.8 + 0.4 * (this.deps.random ?? Math.random)())
  }

  private host(projectID: string) {
    return this.hosts.findLast((host) => host.projectID === projectID)
  }

  private store() {
    return new ResumeStore(this.hosts.at(-1)!.storage, RESUME_KEY)
  }

  private async load(storage: Storage) {
    this.state = await new ResumeStore(storage, RESUME_KEY).read()
    this.saved = JSON.stringify(this.state)
  }

  /** Reads what was waiting before a restart, once. `holds` and `question` know nothing before. */
  open(storage: Storage) {
    return (this.loading ??= this.load(storage).catch((error) => {
      this.loading = undefined
      console.error("the-board: what waits to be continued could not be read:", error instanceof Error ? error.message : error)
    }))
  }

  async attach(host: ResumeHost) {
    this.hosts.push(host)
    await this.open(host.storage)
    this.timer ??= setInterval(() => void this.tick().catch(() => undefined), TICK_MS)
    this.timer.unref?.()
    return () => {
      this.hosts = this.hosts.filter((other) => other !== host)
      if (this.hosts.length) return
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  /** One change at a time, saved before the next. */
  private change<T>(work: () => Promise<T>): Promise<T> {
    return this.turn.run(async () => {
      try {
        return await work()
      } finally {
        await this.save()
      }
    })
  }

  private async save() {
    const next = JSON.stringify(this.state)
    if (next === this.saved || !this.hosts.length) return
    await this.store().save(this.state)
    this.saved = next
    for (const host of new Map(this.hosts.map((host) => [host.projectID, host])).values()) host.changed()
  }

  /** True while the board means to continue the session or a subagent of it, or waits for the human about that. */
  holds(sessionID: string) {
    if (this.judging.has(sessionID)) return true
    return Object.values(this.state.entries).some((entry) => (entry.sessionID === sessionID || entry.root === sessionID || entry.parent === sessionID) && (resumable(entry) || !!entry.question))
  }

  /** A request to a model is about to go out. */
  request(sessionID: string, provider: string, model: string) {
    this.asked.delete(sessionID)
    this.asked.set(sessionID, { provider, model, at: this.now() })
    if (this.asked.size > 500) this.asked.delete(this.asked.keys().next().value!)
  }

  private children(sessionID: string) {
    return Object.values(this.state.entries).filter((entry) => entry.parent === sessionID)
  }

  private drop(sessionID: string) {
    delete this.state.entries[sessionID]
  }

  private outage(key: string) {
    const now = this.now()
    return (this.state.outages[key] ??= { began: now, since: now, next: now, tries: 0 })
  }

  /** The provider answered: whoever waits for it may go on. */
  private back(key: string) {
    delete this.state.outages[key]
  }

  /** The one that tried got its answer: those whose own tries failed go on too. */
  private through(key: string) {
    this.back(key)
    for (const entry of Object.values(this.state.entries)) if (entry.key === key) delete entry.after
  }

  private notBefore(entry: Entry) {
    return Math.max(entry.limit ?? 0, entry.after ?? 0)
  }

  /** Tells the main agent about a subagent. It gets a turn for it only when `wake` and it is not waiting itself. */
  private async tell(entry: Entry, why: string, wake: boolean) {
    if (!entry.parent) return
    const quiet = !wake || resumable(this.state.entries[entry.parent])
    await this.host(entry.projectID)?.send(entry.parent, leftNote(entry.subagent!, entry.sessionID, why), quiet).catch(() => undefined)
  }

  private async stopFor(host: ResumeHost, entry: Entry, why: string, { wake = false, final = false } = {}) {
    entry.state = "stopped"
    entry.why = why
    if (final) entry.final = true
    await host.record(entry.sessionID, entry.agent, logged(entry, `Not continued: ${why}`), "warning")
    await this.tell(entry, why, wake)
    host.left(stopOf(entry))
  }

  /** A turn failed. True when the board takes it on, and nobody else needs to act on the stop. */
  failed(projectID: string, stop: Stop, error: ModelError): Promise<boolean> {
    const heard = this.seen.get(`${projectID}:${stop.id}`)
    if (heard) return heard
    const { sessionID } = stop
    const host = this.host(projectID)
    if (!host || !host.enabled() || host.standby()) return Promise.resolve(false)
    this.judging.add(sessionID)
    const now = this.now()
    const first = judge(error, now)
    // Not in the line of changes: the note has to be in the main agent's session before the step that the failure wakes.
    const announced = (async () => {
      const who = await host.who(sessionID)
      if (!who) return undefined
      const old = this.state.entries[sessionID]
      const told = !!who.parent && first.resume !== "no" && !old?.final && !resumable(old)
      if (told) await host.send(who.parent!, childNote(who.subagent!, sessionID, error), true).catch(() => undefined)
      return { who, told }
    })()
    announced.catch(() => undefined)
    const taken = this.change(async () => {
      const about = await announced
      if (!about) return false
      const { who, told } = about
      const old = this.state.entries[sessionID]
      if (old?.final) {
        old.error = error
        return false
      }
      this.drop(sessionID)
      const note = async (why: string) => {
        if (who.parent && (told || resumable(old))) await host.send(who.parent, leftNote(who.subagent!, sessionID, why), true).catch(() => undefined)
      }
      const may = await host.may(sessionID, who.root)
      if (may === "drop" || may === "spent") {
        await host.record(sessionID, who.agent, logged(who, `Not continued: ${NEVER[may]}`), "warning")
        await note(NEVER[may])
        return false
      }
      // OpenCode's own "model unavailable" names the model, and no request went out for it.
      const [, provider, model] = /^Model unavailable: ([^/\s]+)\/(\S+?)\.?$/m.exec(error.message) ?? []
      const used = provider ? { provider, model: model! } : (this.asked.get(sessionID) ?? (await host.model(sessionID)) ?? { provider: old?.provider ?? "unknown", model: old?.model ?? "" })
      let verdict: Verdict = first
      const listed = verdict.resume === "listed"
      if (listed) verdict = (await host.listed(used.provider, used.model)) ? { resume: "soon" } : { resume: "no", why: "OpenCode no longer lists the model." }
      const key = listed ? `${used.provider}/${used.model}` : used.provider
      const entry: Entry = { ...who, projectID, directory: host.directory, sessionID, provider: used.provider, model: used.model, key, error, state: "waiting", stopID: stop.id, failedAt: now, ...(old?.cuts ? { cuts: old.cuts } : {}) }
      this.state.entries[sessionID] = entry
      const tried = old?.state === "trying"
      if (verdict.resume === "no") {
        // The provider answered this one, so it is up.
        if (tried && error.status !== undefined) this.back(old.key)
        entry.state = "stopped"
        entry.why = verdict.why
        await host.record(sessionID, entry.agent, logged(entry, `Not continued: ${verdict.why}`), "warning")
        await note(verdict.why)
        return false
      }
      const at = verdict.resume === "after" ? verdict.at : undefined
      if (at !== undefined) entry.limit = at
      if (tried) entry.after = now + this.pause(this.resumed(sessionID))
      let outage = this.state.outages[key]
      if (!outage) outage = this.state.outages[key] = { began: now, since: at ?? now, next: at ?? now + this.pause(0), tries: 0 }
      else {
        if (tried) {
          outage.tries++
          outage.next = now + this.pause(outage.tries)
        }
        if (at !== undefined) {
          outage.since = Math.max(outage.since, at)
          outage.next = Math.max(outage.next, at)
        }
      }
      // Said once per outage: a session that something else wakes meanwhile fails for the same reason.
      if (!resumable(old) && !((this.said.get(sessionID) ?? 0) >= outage.began)) {
        this.said.set(sessionID, now)
        await host.record(sessionID, entry.agent, logged(entry, `Stopped on a ${at ? "usage limit" : "provider error"}, trying again ${until(at ?? outage.next, now)}: ${oneLine(error.message, 100)}`), "warning")
      }
      if (outage.tries >= PAUSES.length || (tried && now - outage.since >= GIVE_UP_MS)) await this.giveUp(key)
      else if (this.resumed(sessionID) >= MOST_RESUMES) await this.stopFor(host, entry, `It failed again after ${MOST_RESUMES} tries.`, { final: true })
      try {
        await this.save()
      } catch (error) {
        // Unsaved, its stop is told like any other, so it is not to be continued later.
        this.drop(sessionID)
        await note("The board could not save that it waits.")
        throw error
      }
      return true
    }).finally(() => this.judging.delete(sessionID))
    this.seen.set(`${projectID}:${stop.id}`, taken)
    if (this.seen.size > 500) this.seen.delete(this.seen.keys().next().value!)
    return taken
  }

  private resumed(sessionID: string) {
    const recent = (this.state.resumes[sessionID] ?? []).filter((at) => this.now() - at < GIVE_UP_MS)
    if (recent.length) this.state.resumes[sessionID] = recent
    else delete this.state.resumes[sessionID]
    return recent.length
  }

  private known(sessionID: string) {
    return this.judging.has(sessionID) || !!this.state.entries[sessionID]
  }

  /** A turn began. One the board did not start means the agent works again. */
  started(sessionID: string) {
    if (!this.known(sessionID)) return Promise.resolve()
    return this.change(async () => {
      const entry = this.state.entries[sessionID]
      if (entry && entry.state !== "trying" && !entry.final) this.drop(sessionID)
    })
  }

  /** A step of a turn got its answer, or the whole turn ended well, at `at`. */
  answered(sessionID: string, at = this.now()) {
    const used = this.asked.get(sessionID)
    // The next step's request can be out before the board hears of this answer, which says nothing about that one.
    const keys = used && used.at <= at ? [used.provider, `${used.provider}/${used.model}`].filter((key) => this.state.outages[key] && used.at > this.state.outages[key].began) : []
    if (!this.known(sessionID) && !keys.length) return Promise.resolve()
    return this.change(async () => {
      const entry = this.state.entries[sessionID]
      if (entry) {
        this.drop(sessionID)
        if (entry.state === "trying") this.through(entry.key)
      }
      for (const key of keys) this.back(key)
    })
  }

  /** `reason` is why OpenCode cut the turn off. */
  interrupted(sessionID: string, reason?: string) {
    return this.change(async () => {
      const entry = this.state.entries[sessionID]
      if (reason !== "user") {
        if (entry?.state !== "trying") return
        const now = this.now()
        Object.assign(entry, { state: "waiting", failedAt: now })
        if (reason !== "inactivity") {
          // A shutdown took the try with it, so it is not counted. But its own work may be what shuts OpenCode down.
          this.state.resumes[sessionID]?.pop()
          entry.cuts = (entry.cuts ?? 0) + 1
          entry.after = now + this.pause(entry.cuts - 1)
          return
        }
        // A turn that did nothing until it was cut off failed.
        const outage = this.outage(entry.key)
        outage.tries++
        outage.next = now + this.pause(outage.tries)
        entry.after = now + this.pause(this.resumed(sessionID))
        if (outage.tries >= PAUSES.length) await this.giveUp(entry.key)
        return
      }
      this.drop(sessionID)
      // Also the subagents of its subagents.
      const under = Object.values(this.state.entries).filter((other) => other.parent === sessionID || other.root === sessionID)
      for (const child of under) this.drop(child.sessionID)
      for (const child of under) if (resumable(child)) await this.tell(child, "The human stopped you.", false)
    })
  }

  /** The human wrote to the session: what happens next is theirs. */
  wrote(sessionID: string) {
    if (!this.known(sessionID)) return Promise.resolve()
    return this.change(async () => this.drop(sessionID))
  }

  /** Archived or deleted, with its subagents. */
  gone(sessionID: string) {
    const its = (entry: Entry) => entry.sessionID === sessionID || entry.root === sessionID || entry.parent === sessionID
    if (!this.judging.has(sessionID) && !Object.values(this.state.entries).some(its)) return Promise.resolve()
    return this.change(async () => {
      for (const entry of Object.values(this.state.entries).filter(its)) this.drop(entry.sessionID)
    })
  }

  private async giveUp(key: string) {
    const all = Object.values(this.state.entries).filter((entry) => entry.key === key && resumable(entry) && this.host(entry.projectID))
    if (!all.length) return
    const { tries, since } = this.outage(key)
    const minutes = Math.round((this.now() - since) / 60_000)
    this.back(key)
    const why = `Gave up after ${tries} ${tries === 1 ? "try" : "tries"} in ${minutes < 90 ? `${Math.max(1, minutes)} min` : `${Math.round(minutes / 60)} h`}.`
    for (const entry of all) await this.stopFor(this.host(entry.projectID)!, entry, why, { final: true })
    // One question per project, so that the board's notification reaches the human.
    for (const projectID of new Set(all.map((entry) => entry.projectID))) {
      const mine = all.filter((entry) => entry.projectID === projectID)
      const names = mine.map(named)
      const title = names.length === 1 ? `Still stopped: ${cut(names[0]!, 50)}` : `Still stopped: ${names.length} agents after an error`
      const context = `${names.length > 1 ? `${names.join(", ")}: ` : ""}${oneLine(mine[0]!.error.message, 200).replace(/\.?$/, ".")} ${why}`
      const id = await this.host(projectID)!.ask(mine[0]!.root, title, context, [{ label: TRY_AGAIN, recommended: true }, { label: LEAVE }])
      this.state.questions[id] = projectID
      for (const entry of mine) entry.question = id
    }
  }

  /**
   * The human's answer to a question the board asked here, `undefined` for a dismissal. False when the answer is for the
   * agent to read: any other question, or words of the human's own.
   */
  async question(id: string, answer: string | undefined) {
    if (!this.state.questions[id]) return false
    await this.change(async () => {
      delete this.state.questions[id]
      for (const entry of Object.values(this.state.entries).filter((entry) => entry.question === id)) {
        delete entry.question
        if (answer === TRY_AGAIN) this.again(entry)
        else if (answer === LEAVE) await this.tell(entry, "The human left it stopped.", true)
      }
    })
    return answer === undefined || answer === TRY_AGAIN || answer === LEAVE
  }

  private again(entry: Entry) {
    const now = this.now()
    Object.assign(entry, { state: "waiting", failedAt: now })
    delete entry.why
    delete entry.final
    delete entry.after
    delete entry.cuts
    delete entry.question
    delete this.state.resumes[entry.sessionID]
    this.state.outages[entry.key] = { began: now, since: now, next: now, tries: 0 }
  }

  /** The human's buttons on an agent's row. */
  act(projectID: string, sessionID: string, action: "now" | "stop") {
    return this.change(async () => {
      const entry = this.state.entries[sessionID]
      const host = this.host(projectID)
      if (!entry || !host || entry.projectID !== projectID) throw new Error("The board is not waiting to continue that session.")
      if (action === "stop") {
        if (entry.state === "stopped") return
        return this.stopFor(host, entry, "You stopped it.", { wake: true, final: true })
      }
      if (entry.state === "trying") return
      if (host.holding()) throw new Error("OpenCode is waiting to restart.")
      const session = await host.session(sessionID)
      if (!session || !turnEnded(session.time)) return this.drop(sessionID)
      if (entry.state === "stopped") this.again(entry)
      await this.send(host, entry)
    })
  }

  private async send(host: ResumeHost, entry: Entry) {
    const now = this.now()
    entry.state = "trying"
    entry.sentAt = now
    this.state.resumes[entry.sessionID] = [...(this.state.resumes[entry.sessionID] ?? []), now]
    // Before it goes: a restart in between must not send it again.
    await this.save()
    try {
      await host.send(entry.sessionID, resumeMessage(entry, this.children(entry.sessionID)), false)
    } catch (error) {
      entry.state = "waiting"
      this.outage(entry.key).next = now + 60_000
      return console.error("the-board: an agent could not be continued:", error instanceof Error ? error.message : error)
    }
    await host.record(entry.sessionID, entry.agent, logged(entry, `Continued after a ${entry.limit ? "usage limit" : "provider error"}`))
  }

  /** Whether a waiting session may be continued now. */
  private async check(host: ResumeHost, entry: Entry) {
    const session = await host.session(entry.sessionID)
    const root = entry.root === entry.sessionID ? session : await host.session(entry.root)
    if (session === undefined || root === undefined) return false
    // Gone, put away, at work, or it has had a turn since.
    if (session === null || root === null || session.time?.archived || root.time?.archived || !turnEnded(session.time) || (session.time?.busy ?? 0) > entry.failedAt) {
      this.drop(entry.sessionID)
      return false
    }
    const may = await host.may(entry.sessionID, entry.root)
    if (may === "drop" || may === "spent") {
      this.drop(entry.sessionID)
      await host.record(entry.sessionID, entry.agent, logged(entry, `Not continued: ${NEVER[may]}`), "warning")
      // A subagent's main agent is past the same limit: it is told without a turn.
      await this.tell(entry, NEVER[may], may !== "spent")
    }
    if (may !== "go") return false
    if (entry.key !== entry.provider && !(await host.listed(entry.provider, entry.model))) {
      await this.stopFor(host, entry, "OpenCode no longer lists the model.", { wake: true })
      return false
    }
    return true
  }

  /** A message that started nothing, or a turn whose end the board did not hear. */
  private async settle(host: ResumeHost, entry: Entry) {
    const session = await host.session(entry.sessionID)
    if (session === undefined) return
    if (session === null) return this.drop(entry.sessionID)
    if (!turnEnded(session.time)) return
    const now = this.now()
    if ((session.time?.busy ?? 0) >= entry.sentAt! && session.outcome === "succeeded") {
      this.drop(entry.sessionID)
      return this.through(entry.key)
    }
    Object.assign(entry, { state: "waiting", failedAt: now })
    const outage = this.outage(entry.key)
    outage.tries++
    outage.next = now + this.pause(outage.tries)
  }

  tick() {
    if (this.hosts.at(-1)?.standby()) {
      this.behind = true
      return Promise.resolve()
    }
    if (!this.behind && !Object.keys(this.state.entries).length && !Object.keys(this.state.questions).length) return Promise.resolve()
    return this.change(async () => {
      // Another server ran until now, and what it saved counts.
      if (this.behind) await this.load(this.hosts.at(-1)!.storage)
      this.behind = false
      const now = this.now()
      for (const entry of Object.values(this.state.entries)) {
        const host = this.host(entry.projectID)
        if (host && !host.enabled()) {
          this.drop(entry.sessionID)
          if (resumable(entry) || entry.question) host.left(stopOf(entry))
        } else if (entry.state === "stopped") {
          if (!entry.question && now - entry.failedAt > STOPPED_KEEP_MS) this.drop(entry.sessionID)
        } else if (host && entry.state === "trying" && now - entry.sentAt! >= LOST_MS) await this.settle(host, entry)
      }
      const waiting = (key?: string) => Object.values(this.state.entries).filter((entry) => entry.state === "waiting" && (key === undefined || entry.key === key))
      for (const key of new Set(waiting().map((entry) => entry.key))) {
        const outage = this.state.outages[key]
        if (outage && outage.tries > 0 && now - outage.since >= GIVE_UP_MS) {
          await this.giveUp(key)
          continue
        }
        if (outage && (now < outage.next || Object.values(this.state.entries).some((entry) => entry.key === key && entry.state === "trying"))) continue
        for (const entry of this.order(waiting(key))) {
          const host = this.host(entry.projectID)
          if (!host || !host.enabled() || host.holding() || this.notBefore(entry) > now || !(await this.check(host, entry))) continue
          if (this.resumed(entry.sessionID) >= MOST_RESUMES) {
            await this.stopFor(host, entry, `It failed again after ${MOST_RESUMES} tries.`, { wake: true, final: true })
            continue
          }
          if ((entry.cuts ?? 0) >= MOST_CUTS) {
            await this.stopFor(host, entry, `OpenCode was shut down ${MOST_CUTS} times in a row while it was being continued.`, { wake: true, final: true })
            continue
          }
          await this.send(host, entry)
          break
        }
      }
      for (const [key, outage] of Object.entries(this.state.outages)) if (now - outage.next > 60 * 60_000 && !Object.values(this.state.entries).some((entry) => entry.key === key)) this.back(key)
      for (const [id, projectID] of Object.entries(this.state.questions)) {
        const host = this.host(projectID)
        if (!host || Object.values(this.state.entries).some((entry) => entry.question === id)) continue
        await host.close(id)
        delete this.state.questions[id]
      }
    })
  }

  /** Who tries first: an agent before its own subagents, then the one that was tried least, then the oldest. */
  private order(entries: Entry[]) {
    const below = (entry: Entry) => Number(!!entry.parent && entries.some((other) => other.sessionID === entry.parent))
    const tries = (entry: Entry) => (this.state.resumes[entry.sessionID] ?? []).length
    return entries.toSorted((a, b) => below(a) - below(b) || tries(a) - tries(b) || a.failedAt - b.failedAt)
  }

  /** What the board of a project shows, by the agent whose row it belongs to. */
  view(projectID: string) {
    const now = this.now()
    const entries = Object.values(this.state.entries)
    const rows: Record<string, ResumeRow[]> = {}
    for (const entry of entries.filter((entry) => entry.projectID === projectID).toSorted((a, b) => Number(!!a.parent) - Number(!!b.parent) || a.failedAt - b.failedAt)) {
      const outage = this.state.outages[entry.key]
      const same = entries.filter((other) => other.key === entry.key)
      const next = this.order(same.filter((other) => other.state === "waiting"))[0] === entry && !same.some((other) => other.state === "trying")
      const own = this.notBefore(entry)
      const at = entry.state !== "waiting" ? undefined : own > now ? Math.max(own, outage?.next ?? 0) : !outage ? now : next ? outage.next : undefined
      ;(rows[entry.root] ??= []).push({
        sessionID: entry.sessionID,
        ...(entry.subagent ? { subagent: entry.subagent } : {}),
        state: entry.state,
        ...(at === undefined ? {} : { at }),
        ...(entry.limit ? { limit: true as const } : {}),
        error: entry.error.message,
        ...(entry.why ? { why: entry.why } : {}),
      })
    }
    return rows
  }
}

export const resumeControl = () => globalState("resume", () => new ResumeControl())
