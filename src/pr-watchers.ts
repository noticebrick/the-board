import { globalState, JsonStore, type Storage } from "./json-store.js"
import { login, NotSignedInError, parsePr, pollPr, type Context as ForgeContext } from "./forge.js"
import type { PrRef } from "./github.js"
import { mayWrite } from "./forge/events.js"
import { describeEvents, next, type Poll, type Snapshot } from "./pr-watcher.js"
import { createOutsiders } from "./trust.js"
import type { Entry } from "./store.js"
import type { StateID } from "./states.js"

type SnapshotMap = Record<string, Snapshot>

export class SnapshotStore extends JsonStore<SnapshotMap> {
  constructor(storage: Storage, key: string) {
    super(storage, key)
  }

  get name() {
    return this.key
  }

  all() {
    return this.exclusive(async () => ({ ...((await this.readRaw()) ?? {}) }))
  }

  /** Writes one PR over what is stored now: another server may have written the others in the meantime. */
  put(url: string, snapshot: Snapshot | undefined) {
    return this.exclusive(async () => {
      const map = { ...((await this.readRaw()) ?? {}) }
      if (snapshot) map[url] = snapshot
      else delete map[url]
      await this.persist(map)
    })
  }
}

type SyncResult = { auto?: string }

export type WatcherDeps = {
  /** The accounts the PRs are read with. */
  forge: ForgeContext
  entries: () => Promise<Entry[]>
  snapshots: SnapshotStore
  /** Puts the message on its way to the session. The queue merges it with anything else waiting for that session. */
  deliver: (item: { id: string; sessionID: string; text: string; routine?: boolean }) => void
  /** Refreshes the board row of a PR, and removes it when it is merged or closed. `release` ends a waiting_human the host's state caused. */
  sync: (url: string, sessionID: string, opts?: { release?: boolean }) => Promise<SyncResult | undefined>
  /** Called when the board changed, so the UI refreshes. */
  notify: () => void
  poll?: (url: string) => Promise<Poll>
  /** The account the agents write with on the host of this PR. */
  me?: (ref: PrRef) => Promise<string>
  /** Whose words are information only (see trust.ts). */
  outsider?: ReturnType<typeof createOutsiders>
  intervalMs?: number
  now?: () => number
}

/**
 * One watcher for every pull request on the board. A PR is watched from the moment it is on the board until it is
 * merged or closed, and everything that happens to it is reported to the session that owns it.
 */
export class PrWatchers {
  private timer: ReturnType<typeof setInterval> | undefined
  private running = false
  private current: Promise<void> | undefined
  private failures = new Map<string, { count: number; next: number }>()
  /** When each PR is looked at next, and when something last happened to it: a quiet PR is polled less often. */
  private due = new Map<string, number>()
  private active = new Map<string, number>()
  /** Who was already told that a host's account no longer works. */
  private signedOut = new Set<string>()
  private stopped = false
  private outsider: ReturnType<typeof createOutsiders>

  constructor(private deps: WatcherDeps) {
    this.outsider = deps.outsider ?? createOutsiders({ mayWrite: (ref, login) => mayWrite(deps.forge, ref, login), request: () => "" })
  }

  // Every plugin instance of a project (the main folder and each worktree) starts watchers over the same PRs. Only the newest looks.
  private get started() {
    return globalState(`pr-watchers:${this.deps.snapshots.name}`, () => [] as PrWatchers[])
  }

  private get lead(): PrWatchers {
    return this.started.at(-1) ?? this
  }

  start() {
    const interval = this.deps.intervalMs ?? 30_000
    this.started.push(this)
    this.timer = setInterval(() => void this.tick(), interval)
    this.timer.unref?.()
    setTimeout(() => void this.tick(), 2_000).unref?.()
  }

  stop() {
    this.stopped = true
    const at = this.started.indexOf(this)
    if (at >= 0) this.started.splice(at, 1)
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  /** A PR that was just opened or pushed to is looked at soon, at the fast pace. */
  hurry(url: string) {
    this.lead.due.delete(url)
    this.lead.active.set(url, (this.deps.now ?? Date.now)())
  }

  /** Looks at every PR now instead of waiting for the next interval, for example right after one was opened. */
  kick() {
    return this.tick()
  }

  /** Looks at one PR now, after a tick that is already under way: for a change the board made itself, such as a merge. */
  async refresh(url: string): Promise<void> {
    const lead = this.lead
    await lead.current
    lead.failures.delete(url)
    lead.hurry(url)
    await lead.tick()
  }

  tick() {
    if (this.running || this.stopped || this.lead !== this) return Promise.resolve()
    this.current = this.look()
    return this.current
  }

  private async look() {
    this.running = true
    try {
      const entries = (await this.deps.entries()).filter((e) => e.sessionID)
      const urls = new Set(entries.map((e) => parsePr(e.url).url))
      for (const url of Object.keys(await this.deps.snapshots.all())) if (!urls.has(url)) await this.deps.snapshots.put(url, undefined)
      for (const entry of entries) {
        if (this.stopped || this.lead !== this) break
        await this.watch(entry, parsePr(entry.url).url)
      }
    } finally {
      this.running = false
    }
  }

  /**
   * How long until a PR is looked at again. GitHub allows 5000 queries an hour for the whole account and a poll costs
   * one, so a PR that has been quiet for a while is polled less often: 30s for 5 minutes after something happened,
   * 1 minute until 30 minutes, then 2 minutes.
   */
  private interval(url: string, now: number) {
    const base = this.deps.intervalMs ?? 30_000
    const quiet = now - (this.active.get(url) ?? now)
    return quiet < 5 * 60_000 ? base : quiet < 30 * 60_000 ? base * 2 : base * 4
  }

  /** A rebuilt board is told to every instance's UI. */
  private notify() {
    for (const watcher of this.started.length ? this.started : [this]) watcher.deps.notify()
  }

  /** Polls one PR, reports what is new and stores what was seen at once, so a restart does not send it again. */
  private async watch(entry: Entry, url: string) {
    const now = (this.deps.now ?? Date.now)()
    const failed = this.failures.get(url)
    if (failed && failed.next > now) return
    if ((this.due.get(url) ?? 0) > now) return
    // Read for each PR, not once for the round: another server may have reported it in the meantime.
    const previous = (await this.deps.snapshots.all())[url]
    const ref = parsePr(url)
    const signIn = `${ref.host}:${entry.sessionID}`
    let poll: Poll
    try {
      poll = await (this.deps.poll ?? ((u) => pollPr(this.deps.forge, parsePr(u))))(url)
    } catch (error) {
      const count = (failed?.count ?? 0) + 1
      this.failures.set(url, { count, next: now + Math.min(5 * 60_000, 30_000 * 2 ** Math.min(count, 4)) })
      // Retrying cannot fix an account, and silence looks like a PR where nothing happens.
      if (error instanceof NotSignedInError && !this.signedOut.has(signIn)) {
        this.signedOut.add(signIn)
        this.deps.deliver({
          id: `pr-signin:${signIn}`,
          sessionID: entry.sessionID!,
          text: `# PR #${ref.number} is not being watched\n\n${error.message}\n\nNothing that happens to the PRs on ${ref.host} is reported until then. Ask the human with board_ask.`,
        })
      }
      return
    }
    this.signedOut.delete(signIn)
    this.failures.delete(url)
    this.due.set(url, now + this.interval(url, now))
    // Asked every time (the login is cached per account): a failure, or another account, must not stick.
    const me = await (this.deps.me ?? ((r) => login(this.deps.forge, r)))(ref).catch(() => "")

    const result = next(previous, poll, me)
    if (poll.snapshot.state !== "OPEN") return this.end(entry, url, previous, poll, result)
    if (result.events.length > 0 || !previous) this.active.set(url, now)
    for (const event of result.events) if ("item" in event) event.item.outsider = await this.outsider(ref, event.item)
    // Failed CI is as urgent as a failed command; the rest can wait for a reply to the human.
    const routine = !result.events.some((e) => e.type === "ci" && e.failed.length > 0)
    if (result.events.length > 0) this.deps.deliver({ id: `pr:${url}:${now}`, sessionID: entry.sessionID!, text: describeEvents(poll.pr, result.events), routine })
    const snapshot = result.snapshot
    if (JSON.stringify(snapshot) !== JSON.stringify(previous)) await this.deps.snapshots.put(url, snapshot)

    // The board row follows what the host says (waiting for CI, fixing CI, ...).
    const moved = previous?.checks !== undefined && (previous.checks !== snapshot.checks || previous.title !== snapshot.title || previous.draft !== snapshot.draft)
    // The grace a new PR's first check gets runs out without any event.
    const waited = entry.state === "waiting_ci" && snapshot.checks !== "pending"
    if (result.events.length === 0 && !moved && !waited && !previous?.stale) return
    const release = previous?.checks === "approval" && snapshot.checks !== "approval"
    try {
      await this.deps.sync(url, entry.sessionID!, release ? { release } : undefined)
    } catch {
      await this.deps.snapshots.put(url, { ...snapshot, stale: true, ...(release ? { checks: "approval" } : {}) })
    }
    if (result.events.length > 0) this.notify()
  }

  /** Merged or closed. It is told once; the row is removed now, or at a later round when the host cannot be read. */
  private async end(entry: Entry, url: string, previous: Snapshot | undefined, poll: Poll, result: ReturnType<typeof next>) {
    const told = previous?.state === poll.snapshot.state
    let synced: SyncResult | undefined
    let removed = true
    try {
      synced = await this.deps.sync(url, entry.sessionID!)
    } catch {
      removed = false
    }
    const text = [told ? "" : describeEvents(poll.pr, result.events), synced?.auto ?? ""].filter(Boolean).join("\n\n")
    if (text) this.deps.deliver({ id: `pr:${url}:${told ? "done" : "end"}`, sessionID: entry.sessionID!, text, routine: true })
    await this.deps.snapshots.put(url, removed ? undefined : result.snapshot)
    this.notify()
  }
}

export type { StateID }
