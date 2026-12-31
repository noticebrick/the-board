import { homedir } from "node:os"
import { AUDIT_ONLY, auditPrompt, findingPrompt, promptFor, READ_ONLY, type Brief } from "./action-prompt.js"
import { digest, fromOutside, type Heard } from "./outside.js"
import { at, AUDIT, auditOf, counted, defused, elsewhere, headMarker, findingsOf, findingText, HUMAN, issueText, KINDS, LOOP, marker, message, numberIn, patchLines, PRIORITIES, reopenFinding, REVIEWS, sameFinding, sameURL, outcome, VERDICTS, withoutFolders, type Action, type ActionKind, type Finding } from "./action-text.js"
import { oneLine, type NewItem } from "./activity.js"
import { activity, RULE } from "./agents.js"
import { git, gitOutput, headOf } from "./copies.js"
import { diskConfigs, loadedChanges } from "./loaded.js"
import type { Stop } from "./dispatches.js"
import { login, parsePr, prInfo } from "./forge.js"
import { issueRepo, type Repo } from "./forge/issues.js"
import { readDiff, readFiles } from "./forge/review.js"
import { globalState, JsonStore } from "./json-store.js"
import { signed } from "./made-with.js"
import { auditFolder, tooWide } from "./reading.js"
import { findRole, type Role } from "./roles.js"
import { NOTICE, quoted } from "./rules.js"
import { Serial } from "./serial.js"
import type { Entry } from "./store.js"
import { atWork, launch, startsOf } from "./tools/agents.js"
import { doEach } from "./tools/many.js"
import type { Services } from "./tools/context.js"

/**
 * Work on issues, pull requests and the whole codebase: every start goes through `start`, whoever or whatever asks for it, the
 * agent hands in with `handIn`, and `post` and `createIssues` put what it found on the host once.
 */

export type Book = {
  actions: Action[]
  /** By the pull request's or issue's URL, and those of audits under AUDIT. */
  findings: Record<string, Finding[]>
  /** What "Post the result" was last set to. */
  post: Partial<Record<ActionKind, boolean>>
  /** By session of a review: the digests of what the board sent it. */
  sent: Record<string, string[]>
}

const KEEP = 200
/** Fix rounds on one pull request that nobody at the board asked for. */
export const AUTO_FIX_ROUNDS = 2
/** A started agent has this long to begin its turn before the board takes it for stopped. */
const START_GRACE_MS = 2 * 60_000
/** How long it is remembered whether an audit needs a folder named. */
const FOLDER_MS = 30_000
const MAX_TEXT = 20_000
/** An issue made before a restart is looked for this far back before it, for a host whose clock is behind. */
const CLOCK_MS = 10 * 60_000
/** An audit past this many times its limit is interrupted: it was told to hand in at the limit. */
const OVER_LIMIT = 1.5

const dollars = (value: number) => `$${value.toFixed(2)}`
/** What an action is about, after "Started reviewing". */
const about = (action: Pick<Action, "kind" | "number" | "finding">) => action.finding ?? (action.kind === "audit" ? "the codebase" : `#${action.number}`)
/** The work ends in a pull request, not in a result handed in. */
const opens = (action: Action) => action.kind === "implement" || !!action.finding
/** What one board_change_read gives. */
const READ_LINES = 1_990
/** With the line limit, this keeps an answer below what OpenCode cuts the middle out of. */
const READ_BYTES = 45_000

export class ActionStore extends JsonStore<Book> {
  private async load(): Promise<Book> {
    const stored = await this.readRaw()
    return { actions: stored?.actions ?? [], findings: stored?.findings ?? {}, post: stored?.post ?? {}, sent: stored?.sent ?? {} }
  }

  read() {
    return this.exclusive(() => this.load())
  }

  change<R>(run: (book: Book) => R) {
    return this.exclusive(async () => {
      const book = await this.load()
      const result = run(book)
      const actions = book.actions.slice(-KEEP)
      const sent = Object.fromEntries(Object.entries(book.sent).filter(([sessionID]) => actions.some((action) => action.sessionID === sessionID)))
      await this.persist({ ...book, actions, sent })
      return result
    })
  }

  private async reviewOf(sessionID: string) {
    const book = await this.read()
    const action = book.actions.findLast((item) => item.sessionID === sessionID && item.kind === "review" && item.state === "working")
    return action && { action, sent: book.sent[sessionID] ?? [] }
  }

  /** Notes what the board is about to send to a session, so that it is told apart from what others put there. */
  async sending(sessionID: string, text: string) {
    if (await this.reviewOf(sessionID)) await this.change((book) => void (book.sent[sessionID] = [...(book.sent[sessionID] ?? []), digest(text)]))
  }

  /** Marks the review under way in a session when this did not come from the board. True when it newly did. */
  async heard(sessionID: string, message: Heard, directory: () => Promise<string>) {
    const found = await this.reviewOf(sessionID)
    if (!found || found.action.outside || !(await fromOutside(message, found.sent, await directory()))) return false
    await this.update(found.action.id, { outside: true })
    return true
  }

  update(id: string, patch: Partial<Action>) {
    return this.change((book) => {
      const action = book.actions.find((item) => item.id === id)
      if (action) Object.assign(action, patch)
      return action
    })
  }
}

/** Nothing can start now, but it can later: `full` when nothing else can either. */
export class Later extends Error {
  constructor(
    message: string,
    readonly full = false,
  ) {
    super(message)
  }
}

export type StartRequest = {
  kind: ActionKind
  /** Left out for an audit and the fix of one of its findings. */
  number?: number
  /** HUMAN, or what started it by itself. */
  by: string
  /** Who asked for it with a label or a comment on the host. */
  asker?: string
  role?: string
  instruction?: string
  post?: boolean
  /** Start only while the pull request is at this commit. */
  head?: string
  /** Start only while the issue or pull request was last changed then. */
  updated?: number
  /** The spending limit of an audit, in dollars. */
  budget?: number
  /** The finding of an audit to fix. */
  finding?: string
  /** The folder an audit reads, where the project is too wide to read whole. */
  folder?: string
  /** A round of "Review and fix until clean", which counts its own rounds. */
  loop?: { round: number; of: number }
}

/** As many started agents are at work as may be. */
export class NoRoom extends Later {}
/** The pull request is at another commit than the start was for. */
export class Moved extends Error {}

export type HandIn = {
  summary?: unknown
  checked?: unknown
  findings?: { priority?: string; title?: string; body?: string; fix?: string; file?: string; line?: number; security?: boolean }[]
  fixed?: string[]
  /** A fix: findings it holds to be wrong, and why. */
  rejected?: { id?: string; reason?: string }[]
  /** A review: findings called fixed that are not. */
  reopened?: string[]
  /** A review: rejected findings whose reason holds. */
  withdrawn?: string[]
  verdict?: string
}

export type ActionDeps = {
  store: ActionStore
  services: Pick<Services, "ctx" | "projectID" | "forge" | "options" | "queue" | "names" | "agentRoles" | "roles" | "dispatches" | "sessionInfo" | "maxAgents" | "tasks" | "store" | "questions" | "notify">
  /** The folder whose repository the issues are of, and that agents start from. */
  directory: () => string
  /** Whether a session waits for agents or subagents of its own. */
  waits: (sessionID: string) => Promise<boolean>
  record: (item: NewItem) => unknown
  holding: () => boolean
  /** Nothing is to continue the session, or a subagent of it. */
  halt: (sessionID: string) => Promise<void>
  /** Whether posted text says what it was made with. */
  madeWith: () => boolean
  /** What a session and its subagents have cost, in dollars. */
  spend?: (sessionID: string) => Promise<number>
  now?: () => number
}

export type Actions = ReturnType<typeof createActions>

export const few = (paths: string[]) => `${paths.slice(0, 3).join(", ")}${paths.length > 3 ? ` and ${paths.length - 3} more` : ""}`

/**
 * The agent that has a pull request: the one that opened it, or the one tracking one the board's account wrote. Any agent can
 * put a stranger's pull request on the board by looking at it, which gives it no part in its fixes and reviews.
 */
export const ownerIn = (entry: Entry | undefined, ours: boolean) => (entry && (ours || entry.opened) ? (entry.sessionID ?? undefined) : undefined)

const has = (directory: string, commit: string) => git(directory, "cat-file", "-e", `${commit}^{commit}`).then(() => true, () => false)

async function fetchCommit(directory: string, remote: string, ref: string, commit: string) {
  if (await has(directory, commit)) return
  await git(directory, "fetch", "--no-tags", remote, ref)
  if (!(await has(directory, commit))) throw new Error(`The commit ${commit.slice(0, 7)} could not be fetched from ${remote}.`)
}

export function createActions({ store, services, directory, waits, record, holding, halt, madeWith, spend = async () => 0, now = Date.now }: ActionDeps) {
  const { projectID, forge, options, queue, names, roles, agentRoles, sessionInfo, tasks, notify } = services
  const posting = globalState(`action-posts:${projectID}`, () => new Serial(2 * 60_000))
  const repository = () => issueRepo(forge, directory(), options.gitlabHosts)

  const looked = new Map<string, string[]>()

  /** The files of a pull request's commit that would be loaded or run, see loaded.ts. `ci` counts CI definitions too. */
  const loaded = async (repo: Repo, pull: { number: number; head: string; base?: string }, ci: boolean) => {
    const from = directory()
    const configs = await diskConfigs(from)
    const key = `${pull.head} ${pull.base} ${ci} ${digest(JSON.stringify(configs))}`
    const known = looked.get(key)
    if (known) return known
    await fetchCommit(from, repo.remote, repo.headRef(pull.number), pull.head)
    const tips = [await repo.branch()]
    if (pull.base && pull.base !== tips[0]!.name) tips.push(await repo.branch(pull.base))
    for (const tip of tips) await fetchCommit(from, repo.remote, `refs/heads/${tip.name}`, tip.sha)
    const files = await loadedChanges(from, tips.map((tip) => tip.sha), pull.head, ci, configs)
    looked.set(key, files)
    if (looked.size > 50) looked.delete(looked.keys().next().value!)
    return files
  }

  /** Why the board pushes nothing to this branch of the repository, or undefined when it may. */
  const barred = async (repo: Repo, branch: string) => {
    if (branch === (await repo.branch()).name) return `its branch ${branch} is the default branch`
    return (await repo.branch(branch)).protected ? `its branch ${branch} is protected` : undefined
  }

  const folderOf = (sessionID: string) => async () => (await sessionInfo(sessionID))?.directory ?? directory()

  const entryOf = async (url: string) => (await services.store.list()).find((entry) => sameURL(entry.url, url))

  const byBoard = (url: string, author: string) => login(forge, parsePr(url)).then((name) => name.toLowerCase() === author.toLowerCase(), () => false)

  const asking = async (sessionID: string) => (await services.questions.list()).some((q) => q.sessionID === sessionID && q.status === "pending")

  const move = async (action: Action, status: "working" | "completed" | "blocked", note?: string) => {
    if (!action.taskID) return
    const task = await tasks.get(action.taskID)
    if (!task || task.status === "completed" || task.status === "cancelled") return
    // A task with an open pull request is in review until that is merged.
    if (status === "completed" && task.status === "in_review") return
    await tasks.upsert({ id: task.id, title: task.title, status, ...(note ? { note } : {}) }, action.sessionID)
  }

  const finish = async (action: Action, state: "done" | "stopped", reason?: string) => {
    const copy = state === "done" && action.finding ? (await agentRoles.get(action.sessionID))?.copy?.directory : undefined
    const last = copy ? await headOf(copy).catch(() => undefined) : undefined
    await store.change((book) => {
      const stored = book.actions.find((item) => item.id === action.id)
      if (!stored) return
      Object.assign(stored, { state, finishedAt: now(), reason })
      // The pull request of an audit finding's fix is its report that it is fixed, when its agent made none. It is written
      // with the end of the action, so that the two are never seen apart.
      const finding = state === "done" && stored.pr ? book.findings[AUDIT]?.find((item) => item.id === stored.finding) : undefined
      if (finding?.state === "open") claim(finding, stored.agent, stored.sessionID, last && last !== stored.head ? `commit ${last.slice(0, 7)}` : `PR #${numberIn(stored.pr!)}`)
    })
    if (state === "stopped") {
      await move(action, "blocked", reason)
      await record({ at: now(), agent: action.agent, kind: "agent", tone: "warning", text: `Did not finish: ${KINDS[action.kind].label} ${about(action)}. ${reason}`.slice(0, 200), session: action.sessionID })
    }
    notify()
  }

  const claim = (finding: Finding, by: string, session: string, how: string) => Object.assign(finding, { state: "fixed" as const, claimed: now(), report: { by, session, how } })

  /** Looks at a working action whose agent may be over. `stop` is how its turn ended, when that is known. */
  const settle = async (action: Action, stop?: Stop) => {
    const session = await sessionInfo(action.sessionID)
    if (!session || session.time?.archived) {
      if (opens(action) && action.pr) return finish(action, "done")
      return finish(action, "stopped", "Its session is gone.")
    }
    if (!stop && (now() - action.startedAt < START_GRACE_MS || activity(session.time, now()).busy)) return
    if (queue.willWake(action.sessionID) || (await waits(action.sessionID)) || (await asking(action.sessionID))) return
    if (opens(action)) {
      const pr = action.pr ?? (await services.store.list()).find((entry) => entry.task === action.taskID)?.url
      if (pr) {
        await store.update(action.id, { pr })
        return finish(action, "done")
      }
    }
    const ended = !stop || stop.how === "finished" ? "It ended" : stop.how === "failed" ? "It failed" : "It was interrupted"
    const without = opens(action) ? "opening a pull request" : "handing in a result"
    return finish(action, "stopped", `${ended} without ${without}${stop?.detail ? `: ${oneLine(stop.detail, 200)}` : "."}`)
  }

  const roleFor = (kind: ActionKind, wanted: string | undefined): Role => {
    const meta = KINDS[kind]
    const usable = roles.list().filter((role) => !role.hidden && meta.access.includes(role.access))
    const role = wanted ? findRole(roles.list(), wanted) : (usable.find((item) => item.id === meta.role) ?? usable[0])
    if (!role) throw new Error(`There is no role that can ${meta.label.toLowerCase()}.`)
    if (!meta.access.includes(role.access)) throw new Error(`${role.name} cannot ${meta.label.toLowerCase()}: pick ${usable.map((item) => item.name).join(" or ")}.`)
    return role
  }

  /** What started by itself waits for one of the places for started agents; what a person starts does not. */
  const room = async (by: string) => {
    if (by === HUMAN) return
    const working = await atWork(services)
    if (working.length >= services.maxAgents()) throw new NoRoom(`${working.length} started agents are at work, and ${services.maxAgents()} are allowed at once.`, true)
  }

  const startAgent = (role: Role, from: string, by: string, at?: string, reading?: boolean, alone?: boolean, held?: string) => launch(services, { directory: from, role, ...(reading ? { reading, held } : {}), ...(alone ? { alone } : {}), ...(at ? { at } : {}), ...(by === HUMAN ? {} : { by: `${RULE}${by}` }) })

  /** Puts the started action on the roadmap and in the book, and sends its agent the first prompt. */
  const begin = async (action: Action, task: { title: string; note: string; parent?: string }, text: string, also?: (book: Book) => void) => {
    await tasks.upsert({ id: action.taskID!, ...task, status: "working" }, action.sessionID)
    await tasks.assign(action.taskID!, action.sessionID)
    await store.change((book) => {
      book.actions.push(action)
      also?.(book)
    })
    queue.deliver({ id: `action:${projectID}:${action.id}`, projectID, sessionID: action.sessionID, text, own: true })
    await record({ at: now(), agent: action.agent, kind: "agent", text: `Started ${KINDS[action.kind].doing} ${about(action)}${action.asker ? `, asked by ${action.asker}` : ""}`, session: action.sessionID })
    notify()
    return action
  }

  /** An audit of the whole codebase, or the fix of one of its findings. */
  const onProject = async (request: StartRequest) => {
    const { kind, by, budget, finding: id } = request
    const meta = KINDS[kind]
    const book = await store.read()
    const earlier = book.findings[AUDIT] ?? []
    const finding = id ? earlier.find((item) => item.id === id) : undefined
    if (id && (!finding || kind !== "fix")) throw new Error(`There is no finding ${id} to fix.`)
    if (finding && finding.state !== "open") throw new Error(`${id} is ${finding.state}.`)
    if (!finding && kind !== "audit") throw new Error(`${meta.label} needs the number of an issue or pull request.`)
    const same = book.actions.find((item) => item.on === "project" && item.kind === kind && item.finding === id && item.state === "working")
    if (same) throw new Later(`${same.agent} is already ${meta.doing} ${id ?? "the codebase"}.`)
    if (budget !== undefined && !(Number.isFinite(budget) && budget > 0)) throw new Error("The spending limit is a number of dollars above 0.")
    // Without git there is no copy, and a fix would change the project's own files with no branch to review or undo.
    if (finding && !(await headOf(directory()))) throw new Error("The project is not in git, so the board has no copy to fix in. Put it under git and commit, then press Fix again.")
    await room(by)

    // Without git the audit is in the person's own folder, which may be their home folder: it only reads there.
    const reading = !finding && !(await headOf(directory()))
    const folder = reading && tooWide(directory()) ? auditFolder(request.folder, directory()) : undefined
    // A session in another folder would be of another project, so a repository there is audited from its own board.
    if (folder && (await headOf(folder))) throw new Error(`"${folder}" is in a git repository. Open the board there and press Audit: it reads a copy of the commit and has a shell.`)
    const role = roleFor(kind, request.role)
    const started = await startAgent(reading ? { ...role, instructions: AUDIT_ONLY, starts: false } : role, directory(), by, undefined, reading, undefined, folder)
    const instruction = request.instruction?.trim() || undefined
    const action: Action = {
      id: crypto.randomUUID().slice(0, 8),
      kind,
      on: "project",
      title: finding?.title ?? "Codebase audit",
      by,
      ...(instruction ? { instruction } : {}),
      post: false,
      ...(folder ? { folder } : {}),
      ...(finding ? { finding: finding.id } : budget === undefined ? {} : { budget }),
      sessionID: started.sessionID,
      agent: started.name,
      taskID: finding ? `fix-audit-${finding.id.toLowerCase()}` : "codebase-audit",
      startedAt: now(),
      state: "working",
      ...(started.copy ? { head: started.copy.base } : {}),
      round: book.actions.filter((item) => item.kind === "audit").length + (finding ? 0 : 1),
    }
    return begin(
      action,
      { title: finding ? `Fix audit finding ${finding.id}` : "Codebase audit", note: oneLine(finding?.title ?? folder ?? "", 160) },
      finding ? findingPrompt(action, finding) : auditPrompt(action, earlier),
    )
  }

  const start = (request: StartRequest): Promise<Action> =>
    startsOf(projectID).run(async () => {
      const { kind, by, asker } = request
      const meta = KINDS[kind]
      if (!meta) throw new Error(`There is no action "${kind}".`)
      if (holding()) throw new Later("A restart waits, so nothing new starts now.", true)
      for (const action of (await store.read()).actions.filter((item) => item.state === "working")) await settle(action)
      if (kind === "audit" || request.finding) return onProject(request)
      const number = request.number
      if (number === undefined) throw new Error(`${meta.label} needs the number of an issue or pull request.`)
      const on = kind === "implement" || kind === "investigate" ? ("issue" as const) : ("pr" as const)
      const book = await store.read()
      const same = book.actions.find((item) => item.kind === kind && item.number === number && item.state === "working")
      if (same) throw new Later(`${same.agent} is already ${meta.doing} #${number}.`)
      const repo = await repository()
      const target = await repo.read(on, number)
      if (target.state !== "open") throw new Error(`#${number} is ${target.state}.`)
      if (request.head && target.head !== request.head) throw new Moved(`#${number} has new commits.`)
      if (request.updated !== undefined && target.updatedAt !== request.updated) throw new Moved(`#${number} changed after ${asker} asked. Ask again.`)
      const before = book.actions.filter((item) => item.kind === kind && sameURL(item.url, target.url))
      if (by !== HUMAN && !asker && !request.loop && kind === "fix" && before.length >= AUTO_FIX_ROUNDS) throw new Error(`#${number} had ${before.length} rounds of fixes. A person can start another.`)
      await room(by)
      // The remembered choice is the button's: what starts by itself brings its own, and leaves it alone.
      const button = by === HUMAN
      const post = kind !== "implement" && (request.post ?? (button ? book.post[kind] : undefined) ?? false)
      const instruction = request.instruction?.trim() || undefined
      const ours = on === "pr" && (await byBoard(target.url, target.author))
      const entry = kind === "fix" ? await entryOf(target.url) : undefined
      let owner: { sessionID: string; agent: string } | undefined
      const theirs = ownerIn(entry, ours)
      if (theirs) {
        const session = await sessionInfo(theirs)
        const copy = (await agentRoles.get(theirs))?.copy
        if (session && !session.time?.archived && !session.parentID && (!copy || (await has(copy.directory, "HEAD"))))
          owner = { sessionID: theirs, agent: await names.assign(theirs, async () => true) }
      }
      // Only a commit on a branch of this repository was put there by someone who may write to it. When the host does not say so,
      // the commit is a stranger's.
      const foreign = on === "pr" && (!!target.fork || !target.branch || !target.head || !(await repo.holds(target.branch, target.head).catch(() => false)))
      if (!owner && foreign && kind === "fix") throw new Error(`#${number} is not on a branch of this repository, so its author has to fix it. Review it, and post the review.`)
      if (on === "pr" && kind === "fix") {
        const why = !target.fork && target.branch ? await barred(repo, target.branch) : undefined
        if (why) throw new Error(`The board pushes no fix to #${number}: ${why}.`)
        // A fix runs in a folder with the commit checked out. Only a person's press on the board's own pull request takes it as it is.
        const files = button && ours ? [] : await loaded(repo, { number, head: target.head!, base: target.base }, false)
        if (files.length)
          throw new Error(`#${number} changes files that are loaded or run from a folder (${few(files)}), so the board starts no fix of it. ${ours ? "Press Fix on the board to start one." : "Review it and fix it yourself."}`)
      }
      const info = kind === "fix" ? await prInfo(forge, target.url) : undefined
      if (kind === "fix" && !instruction && !info!.checks.failing.length && info!.mergeable !== "CONFLICTING" && !findingsOf(book.findings, target.url).some((finding) => finding.state === "open"))
        throw new Error(`The board knows nothing to fix on #${number}: no open finding, failed check or conflict. Say in the instruction what to change.`)
      const writer = await repo.canWrite(target).catch(() => undefined)
      // A reviewer gets the commit checked out only when a person pressed for it and the board's own account wrote it.
      const readOnly = kind === "review" && !(button && ours && !foreign)

      // The folder's own `origin/<base>` can be old, so a reviewer with a checkout is given the commit the base is at.
      const tip = kind === "review" && !readOnly && target.base ? await repo.branch(target.base) : undefined
      if (tip) await fetchCommit(directory(), repo.remote, `refs/heads/${tip.name}`, tip.sha)

      let agent = owner
      let change: Brief["change"]
      let omitted: number | undefined
      if (!agent) {
        let role = roleFor(kind, request.role)
        const from = directory()
        if (on === "pr") await fetchCommit(from, repo.remote, repo.headRef(number), target.head!)
        if (readOnly) {
          const read = await readFiles(forge, target.url)
          if (read.head !== target.head) throw new Error(`#${number} was pushed to just now. Start the review again.`)
          change = read.files
          omitted = read.omitted
          role = { ...role, instructions: READ_ONLY, starts: false }
        }
        // OpenCode runs the plugins and MCP servers that the files of a session's folder name, before any model is asked. So a
        // reviewer that only reads gets a copy of the project without the commit, reads it as text, and has no tool that could
        // check it out.
        // A subagent's report would arrive as words that are not the board's, and another agent can write to the subagent.
        const started = await startAgent(role, from, by, on === "pr" && !foreign && !readOnly ? target.head : undefined, readOnly, kind === "review")
        agent = { sessionID: started.sessionID, agent: started.name }
      }

      const taskID = `${kind}-${on}-${number}`
      const action: Action = {
        id: crypto.randomUUID().slice(0, 8),
        kind,
        on,
        number,
        url: target.url,
        title: target.title,
        by,
        ...(asker ? { asker } : {}),
        ...(instruction ? { instruction } : {}),
        post,
        sessionID: agent.sessionID,
        agent: agent.agent,
        taskID,
        startedAt: now(),
        state: "working",
        ...(target.head ? { head: target.head } : {}),
        ...(on === "pr" && target.base ? { base: target.base } : {}),
        ...(ours ? { ours } : {}),
        ...(readOnly ? { foreign: true } : {}),
        round: before.length + 1,
        ...(request.loop ? { loop: request.loop } : {}),
      }
      const brief: Brief = {
        action,
        // Anyone can comment. A fixer changes and pushes code, and a review nobody pressed for can lead to a merge: neither is
        // given what others wrote on the pull request.
        target: kind === "fix" || (on === "pr" && !button) ? { ...target, comments: [] } : target,
        owned: !!request.loop && !!owner,
        writer,
        findings: findingsOf(book.findings, target.url),
        failing: info?.checks.failing,
        conflicts: info?.mergeable === "CONFLICTING",
        base: target.base,
        baseSha: tip?.sha,
        branch: target.branch,
        remote: repo.remote,
        fork: foreign,
        reading: readOnly,
        change,
        omitted,
      }
      const parent = entry?.task && entry.task !== taskID && (await tasks.get(entry.task)) ? { parent: entry.task } : {}
      return begin(action, { title: `${meta.label} ${on === "pr" ? "PR" : "issue"} #${number}`, note: oneLine(target.title, 160), ...parent }, promptFor(brief), (book) => {
        if (button && request.post !== undefined && kind !== "implement") book.post[kind] = request.post
      })
    })

  const compose = async (action: Action, repo?: Repo) => {
    const findings = findingsOf((await store.read()).findings, action.url)
    const current = repo && action.on === "pr" ? await repo.head(action.number!) : undefined
    const newer = !!current && !!action.head && current !== action.head
    return { findings, newer }
  }

  /** The text "Post review" shows to be edited. */
  const preview = async (id: string) => {
    const action = (await store.read()).actions.find((item) => item.id === id)
    if (!action?.result) throw new Error("There is no result to post.")
    const { findings, newer } = await compose(action, action.url ? await repository() : undefined)
    return message(action, findings, { newer })
  }

  const post = (id: string, edited?: string, unlessElsewhere = false) =>
    posting.run(async () => {
      const action = (await store.read()).actions.find((item) => item.id === id)
      if (!action?.result) throw new Error("There is no result to post.")
      if (action.posted) return action.posted.url
      if (action.on === "project" || action.number === undefined) throw new Error("There is no issue or pull request to post it on.")
      try {
        const repo = await repository()
        const on = action.on
        // A restart may have cut a post off after the host took it: its marker says so.
        const said = await repo.said(on, action.number)
        let url = said.find((item) => item.body.includes(marker(id)))?.url
        if (url === undefined && unlessElsewhere && action.head && elsewhere(said, action.head, (await store.read()).actions)) throw new Error("Another board has posted a review of this commit.")
        if (url === undefined) {
          await store.update(id, { posting: true, problem: undefined })
          notify()
          const { findings, newer } = await compose(action, repo)
          const changed = edited !== undefined && edited.trim() !== message(action, findings, { newer }).trim()
          const whole = (body: string) => {
            const text = `${body.trim().replace(/@(?=claude)/gi, "@\u200b")}\n\n${marker(id)}${action.kind === "review" && action.head ? `\n${headMarker(action.head)}` : ""}`
            return madeWith() ? signed(text, action.model) : text
          }
          if (action.kind === "review" && on === "pr") {
            const placed: (Finding & { file: string; line: number })[] = []
            if (!changed && !newer) {
              const changes = await readFiles(forge, action.url!).catch(() => undefined)
              for (const finding of findings.filter((f) => action.result!.findings.includes(f.id))) {
                const file = changes?.files.find((item) => item.path === finding.file)
                if (file && finding.line && patchLines(file.patch).has(finding.line)) placed.push(finding as Finding & { file: string; line: number })
              }
            }
            const body = changed ? edited! : message(action, findings, { newer, onLines: new Set(placed.map((f) => f.id)) })
            const lines = placed.map((f) => ({ path: f.file, line: f.line, body: findingText(f), marker: `<!-- the-board:finding:${id}:${f.id} -->` }))
            url = await repo.review(action.number, action.head!, whole(body), lines)
          } else url = await repo.comment(on, action.number, whole(changed ? edited! : message(action, findings, { newer })))
        }
        await store.update(id, { posting: false, problem: undefined, posted: { at: now(), url } })
        notify()
        return url
      } catch (error) {
        await store.update(id, { posting: false, problem: oneLine(`Could not post it: ${error instanceof Error ? error.message : String(error)}`, 300) })
        notify()
        throw error
      }
    })

  const setFinding = (id: string, change: (finding: Finding) => void) =>
    store.change((book) => {
      const finding = book.findings[AUDIT]?.find((item) => item.id === id)
      if (!finding) throw new Error(`There is no finding ${id}.`)
      change(finding)
    })

  /** Makes an issue of each finding, never two of one. A security finding in a public repository needs `publicOK`. */
  const createIssues = (ids: string[], publicOK = false) =>
    posting.run(async () => {
      const book = await store.read()
      const wanted = ids
        .map((id) => {
          const finding = book.findings[AUDIT]?.find((item) => item.id === id)
          if (!finding) throw new Error(`There is no finding ${id}.`)
          return finding
        })
        .filter((finding) => !finding.issue && finding.state !== "dismissed")
      const created: { id: string; number: number; url: string }[] = []
      if (!wanted.length) return { created }
      const repo = await repository()
      const secret = wanted.filter((finding) => finding.security).map((finding) => finding.id)
      if (secret.length && !publicOK && (await repo.isPublic())) return { created, ask: secret }
      for (const finding of wanted) {
        try {
          const mark = `<!-- the-board:audit:${finding.audit}:${finding.id} -->`
          // A restart may have cut one off after the host took it.
          let made = finding.creating ? await repo.made(mark, finding.creating - CLOCK_MS) : undefined
          if (!made) {
            await setFinding(finding.id, (item) => (item.creating = now()))
            const text = `${issueText(finding)}\n\n${mark}`
            made = await repo.create(finding.title, madeWith() ? signed(text, book.actions.find((action) => action.id === finding.audit)?.model) : text)
          }
          const { number, url } = made
          await setFinding(finding.id, (item) => {
            item.issue = { number, url }
            delete item.creating
          })
          created.push({ id: finding.id, number, url })
          notify()
        } catch (error) {
          return { created, problem: oneLine(`Could not create the issue of ${finding.id}: ${error instanceof Error ? error.message : String(error)}`, 300) }
        }
      }
      return { created }
    })

  /** What a person decides about a finding: dismissed, fixed, or open again. */
  const dismiss = async (id: string, reason: string | undefined, reopen = false, fixed = false) => {
    const why = reason?.trim().slice(0, 500)
    if (!reopen && !fixed && !why) throw new Error("Say why it is dismissed.")
    await setFinding(id, (finding) => {
      const fits = reopen ? finding.state === "dismissed" || finding.state === "fixed" : finding.state === "open" || (fixed && !!finding.claimed)
      if (!fits) throw new Error(`${id} is ${finding.state}.`)
      if (reopen) {
        reopenFinding(finding)
        delete finding.dismissed
      } else if (fixed) {
        finding.state = "fixed"
        finding.checkedBy = HUMAN
        delete finding.claimed
      } else Object.assign(finding, { state: "dismissed" as const, dismissed: why })
    })
    notify()
  }

  /** At the limit an audit is told to hand in what it has, and one that goes well past it is stopped. */
  const watch = async () => {
    for (const action of (await store.read()).actions.filter((item) => item.state === "working" && item.budget !== undefined)) {
      const limit = action.budget!
      const spent = await spend(action.sessionID)
      if (spent >= limit * OVER_LIMIT) {
        await finish(action, "stopped", `The spending limit of ${dollars(limit)} was reached: ${dollars(spent)} used.`)
        // A try that waits after a provider error would take it past the limit.
        await halt(action.sessionID).catch(() => undefined)
        await services.ctx.session.interrupt({ sessionID: action.sessionID }).catch(() => undefined)
      } else if (spent >= limit && !action.limited) {
        await store.update(action.id, { limited: true })
        queue.deliver({ id: `limit:${projectID}:${action.id}`, projectID, sessionID: action.sessionID, text: `The spending limit of ${dollars(limit)} for this audit is reached. Hand in with board_result now what you have found, and say in \`checked\` what you did not cover.` })
        notify()
      }
    }
  }

  /** What an agent writes, as the board keeps and may post it: no account's token, no ping and no folder of this machine. */
  const cleaner = async (sessionID: string) => {
    const folders = [(await agentRoles.get(sessionID))?.copy?.directory ?? "", directory(), (await sessionInfo(sessionID))?.directory ?? "", homedir()]
    return (value: unknown, max = MAX_TEXT) => withoutFolders(defused(forge.accounts.redact(String(value ?? ""))), folders, homedir()).trim().slice(0, max)
  }

  /** The findings of audits in full, as far as OpenCode passes an answer on whole, and what is not checked yet. */
  const listed = (findings: Finding[]) => {
    const { open, claimed } = auditOf([], { [AUDIT]: findings })
    let bytes = 0
    const texts = open.map((finding) => {
      const full = quoted(findingText(finding))
      bytes += Buffer.byteLength(full)
      return bytes > READ_BYTES ? quoted(findingText({ ...finding, body: "Call again once those above are reported.", fix: undefined })) : full
    })
    return [
      `Findings: ${open.length || "none"} open`,
      ...texts,
      ...(claimed.length ? [`Fixed, not checked yet:\n${claimed.map((finding) => `- ${finding.id} ${finding.priority} ${finding.title}${at(finding)} (${finding.report?.by}: ${finding.report?.how})`).join("\n")}`] : []),
    ].join("\n\n")
  }

  /**
   * What any agent says about the findings of audits. That it fixed one is a claim, which a Reviewer or an audit's agent
   * checks: neither that one's own, and nobody dismisses or takes one back this way. Without either, the findings as they are.
   */
  const report = async (sessionID: string, given: { fixed?: { id?: string; how?: string }[]; confirm?: string[] }) => {
    const all = [...(given.fixed ?? []).map((item) => ({ id: item.id ?? "", how: item.how ?? "" })), ...(given.confirm ?? []).map((id) => ({ id, how: undefined }))]
    if (!all.length) return listed((await store.read()).findings[AUDIT] ?? [])
    const clean = await cleaner(sessionID)
    const checker = (await agentRoles.get(sessionID))?.access === "check" || (await store.read()).actions.some((action) => action.sessionID === sessionID && action.kind === "audit")
    const agent = (await names.all())[sessionID] ?? (await names.assign(sessionID, async () => true))
    const reported: string[] = []
    const confirmed: string[] = []
    const fits = (finding: Finding, open: boolean) => {
      if (!open) throw new Error(`${finding.id} is ${finding.state === "fixed" ? "already fixed" : finding.state}.`)
    }
    const fixed = async (id: string, given: string) => {
      const how = oneLine(clean(given, 500), 500)
      if (!id || !how) throw new Error("A fixed finding needs its id and the commit or a sentence on how.")
      await setFinding(id, (finding) => {
        fits(finding, finding.state === "open")
        claim(finding, agent, sessionID, how)
      })
      reported.push(id)
      return `Reported ${id} fixed, not checked yet`
    }
    const confirm = async (id: string) => {
      if (!checker) throw new Error("Only a Reviewer or an audit agent confirms a finding. Report what you fixed in `fixed`.")
      await setFinding(id, (finding) => {
        fits(finding, finding.state === "open" || !!finding.claimed)
        if (finding.report?.session === sessionID) throw new Error(`You reported ${id} yourself, so someone else checks it.`)
        finding.state = "fixed"
        finding.checkedBy = agent
        delete finding.claimed
      })
      confirmed.push(id)
      return `Confirmed ${id} fixed`
    }
    return doEach(all, ({ id, how }) => (how === undefined ? confirm(id) : fixed(id, how)), ({ id }) => id || "a finding").finally(async () => {
      if (!reported.length && !confirmed.length) return
      const done = [...(reported.length ? [`Reported fixed: ${reported.join(", ")}`] : []), ...(confirmed.length ? [`Confirmed fixed: ${confirmed.join(", ")}`] : [])]
      await record({ at: now(), agent, kind: "agent", text: `Audit findings. ${done.join(". ")}`.slice(0, 200), session: sessionID })
      notify()
    })
  }

  const handIn = async (sessionID: string, given: HandIn) => {
    const book = await store.read()
    const mine = book.actions.filter((item) => item.sessionID === sessionID && !opens(item))
    const action = mine.findLast((item) => !item.result)
    if (!action) throw new Error(mine.length ? "Your result is already handed in." : "The board did not ask you for a result: say it in your reply.")
    const clean = await cleaner(sessionID)
    const summary = clean(given.summary)
    const checked = clean(given.checked)
    if (!summary) throw new Error("`summary` is empty.")
    if (!checked) throw new Error("`checked` is empty: say what you checked and what you could not.")
    if ((action.kind === "review" || action.kind === "audit") && !Array.isArray(given.findings)) throw new Error(`${action.kind === "review" ? "A review" : "An audit"} needs \`findings\`, empty when there is nothing to report.`)
    const found = (given.findings ?? []).map((finding, index) => {
      const priority = PRIORITIES.find((item) => item === finding.priority)
      const title = oneLine(clean(finding.title, 200), 200)
      const body = clean(finding.body, 4000)
      if (!priority || !title || !body) throw new Error(`Finding ${index + 1} needs a priority (P0 to P3), a title and a body.`)
      const file = clean(finding.file, 400).replace(/^\.?\//, "").replaceAll("\\", "/")
      const fix = clean(finding.fix, 4000)
      return { priority, title, body, ...(fix ? { fix } : {}), ...(file ? { file } : {}), ...(Number.isInteger(finding.line) && finding.line! > 0 ? { line: finding.line } : {}), ...(finding.security === true ? { security: true } : {}) }
    })
    const rejections = (given.rejected ?? []).map((item) => {
      const reason = oneLine(clean(item.reason, 1000), 1000)
      if (!item.id || !reason) throw new Error("A rejected finding needs its id and the reason.")
      return { id: item.id, reason }
    })
    const model = (await sessionInfo(sessionID))?.model?.id
    const at = action.on === "pr" && action.kind === "fix" ? await repository().then((repo) => repo.head(action.number!)).catch(() => undefined) : action.head
    // All that reached the reviewer and is still in its context. What a compaction took from it was seen as it arrived.
    if (action.kind === "review") for (const message of (await services.ctx.session.context({ sessionID })) as Heard[]) await store.heard(sessionID, message, folderOf(sessionID))
    const done = await store.change((book) => {
      const stored = book.actions.find((item) => item.id === action.id)!
      // Only these reviews settle what earlier ones found.
      const settles = action.kind === "review" && counted(stored) && !stored.outside
      const audit = action.kind === "audit"
      const key = audit ? AUDIT : (Object.keys(book.findings).find((key) => sameURL(key, action.url)) ?? action.url ?? action.id)
      const all = (book.findings[key] ??= [])
      const find = (id: string | undefined, ...states: Finding["state"][]) => all.find((item) => item.id === id && states.includes(item.state))
      const fixing = action.kind === "fix"
      // Nothing is fixed at a commit that has not moved since the finding.
      const fixed = (given.fixed ?? []).filter((id) => {
        const finding = find(id, "open", "rejected", "fixed")
        if (!finding || (finding.state === "fixed" && !finding.claimed)) return false
        if (action.kind === "review" && (!settles || finding.commit === action.head)) return false
        if (fixing && action.head && at === action.head) return false
        Object.assign(finding, { state: "fixed" as const, ...(fixing ? { claimed: now() } : {}), ...(at ? { fixedIn: at } : {}) })
        // An audit that no longer finds it has checked it, unless its own agent is the one that said so.
        if (audit && finding.report?.session !== sessionID) {
          delete finding.claimed
          finding.checkedBy = stored.agent
        }
        return true
      })
      const rejected = fixing
        ? rejections.filter(({ id, reason }) => {
            const finding = find(id, "open")
            if (finding) Object.assign(finding, { reason, ...(finding.disputed ? {} : { state: "rejected" as const, disputed: true, claimed: now() }) })
            return finding?.state === "rejected"
          })
        : []
      if (settles) {
        // What a fix said before this review started is judged by it: left unnamed, neither a fix nor a rejection holds.
        const judged = all.filter((item) => item.claimed !== undefined && action.startedAt >= item.claimed)
        for (const id of given.withdrawn ?? []) Object.assign(find(id, "rejected") ?? {}, { state: "withdrawn" as const })
        for (const id of given.reopened ?? []) Object.assign(find(id, "fixed") ?? {}, { state: "open" as const, fixedIn: undefined })
        for (const finding of judged) {
          delete finding.claimed
          if (finding.state === "rejected" || (finding.state === "fixed" && !fixed.includes(finding.id))) Object.assign(finding, { state: "open" as const, fixedIn: undefined })
        }
      }
      const added: Finding[] = []
      for (const finding of found) {
        const known = audit ? all.find((item) => sameFinding(item, finding)) : undefined
        if (known) {
          // What an earlier audit reported stays that finding, also a dismissed one. One that was fixed is back.
          if (known.state === "fixed") reopenFinding(known)
          if (finding.line) known.line = finding.line
          continue
        }
        const made: Finding = { id: `F${all.length + 1}`, ...finding, state: "open", round: action.round, ...(action.head ? { commit: action.head } : {}), ...(audit ? { audit: action.id } : {}) }
        all.push(made)
        added.push(made)
      }
      Object.assign(stored, { result: { summary, checked, findings: added.map((f) => f.id), fixed, ...(rejected.length ? { rejected: rejected.map((r) => r.id!) } : {}), ...(action.kind === "review" ? { verdict: VERDICTS.find((item) => item === given.verdict) ?? "changes" } : {}) }, state: "done", finishedAt: now(), reason: undefined, model })
      return { action: stored, findings: all, added }
    })
    await move(done.action, "completed")
    const name = action.kind === "audit" ? "Audit" : `${KINDS[action.kind].label} #${action.number}`
    await record({ at: now(), agent: action.agent, kind: "agent", text: `${name} handed in${action.kind === "review" || action.kind === "audit" ? `: ${outcome(done.added, given.verdict)}` : ""}`, session: sessionID })
    notify()

    // The agent that has the pull request gets the review once, from here: its watcher skips what the board's account writes.
    // A review that started by itself goes to nobody: an agent would fix and push, and that would be reviewed again without end.
    // Its findings reach the agent in a fix round, which is counted.
    if (action.kind === "review" && action.url && action.by !== REVIEWS && action.by !== LOOP) {
      const owner = ownerIn(await entryOf(action.url), !!action.ours)
      if (owner && owner !== sessionID) {
        queue.deliver({ id: `result:${action.id}`, projectID, sessionID: owner, text: `# ${action.agent} reviewed PR #${action.number}\n\n${action.url}\n\n${message(done.action, done.findings)}` })
      }
    }
    if (!action.post) return "Handed in. The human reads it on the board."
    try {
      return `Handed in and posted: ${await post(action.id, undefined, action.by === REVIEWS || action.by === LOOP)}`
    } catch (error) {
      return `Handed in. ${error instanceof Error ? error.message : String(error)} The human can post it from the board.`
    }
  }

  /**
   * A file of the change a read-only reviewer was started on, or the diff of one, as quoted text. The commit is the one of
   * its review, and git prints the file as stored, without filters.
   */
  const readChange = async (sessionID: string, { path, diff, from = 1 }: { path: string; diff?: boolean; from?: number }) => {
    const action = (await store.read()).actions.findLast((item) => item.sessionID === sessionID && item.foreign)
    if (!action?.url || !/^[0-9a-f]{40,64}$/i.test(action.head ?? "")) throw new Error("The board gave you no change to read this way: read files with your other tools.")
    if (!path || path.includes("\0") || /^\/|(^|\/)\.\.?(\/|$)/.test(path)) throw new Error("`path` is a file's path from the repository's root, such as src/app.ts.")
    const name = JSON.stringify(path)
    let found: string
    if (diff) {
      const file = await readDiff(forge, action.url, path, action.head!)
      found = file.patch || file.note
    } else found = await gitOutput(directory(), ["cat-file", "blob", `${action.head}:${path}`])
    if (found.includes("\0")) return `${name} is a binary file.`
    const lines = found.split("\n")
    const first = Math.max(1, Math.floor(from))
    let last = first - 1
    for (let rows = 0, bytes = 0; last < lines.length; last++) {
      const line = quoted(lines[last]!)
      rows += line.split("\n").length
      bytes += Buffer.byteLength(line) + 1
      if ((rows > READ_LINES || bytes > READ_BYTES) && last >= first) break
    }
    // Only a single line can be over a limit by itself.
    const text = quoted(lines.slice(first - 1, last).join("\n"))
    const whole = text.split("\n").length <= READ_LINES && Buffer.byteLength(text) <= READ_BYTES
    return [
      `${diff ? "The diff of " : ""}${name} at ${action.head!.slice(0, 12)}, lines ${first} to ${last} of ${lines.length}. ${NOTICE}`,
      whole ? text : `${Buffer.from(text.split("\n").slice(0, READ_LINES).join("\n")).subarray(0, READ_BYTES).toString()} (line cut)`,
      ...(last < lines.length ? [`For more, pass from: ${last + 1}.`] : []),
    ].join("\n\n")
  }

  // Every load of the board asks, and the answer for a project that wide takes a git process.
  let folder: { of: string; at: number; asks: Promise<boolean> } | undefined

  return {
    /** Something arrived in a session, as OpenCode announces it. */
    async heard(sessionID: string, message: Heard) {
      if (await store.heard(sessionID, message, folderOf(sessionID))) notify()
    },
    loaded,
    barred,
    start,
    handIn,
    report,
    post,
    preview,
    repository,
    createIssues,
    dismiss,
    watch,
    readChange,

    /** Whether an audit needs a folder named: the project is too wide, and no repository an audit would copy. */
    async asksFolder() {
      const of = directory()
      if (!tooWide(of)) return false
      // A repository that git refuses to read must not fail the board with it.
      if (folder?.of !== of || now() - folder.at >= FOLDER_MS) folder = { of, at: now(), asks: headOf(of).then((head) => !head, () => false) }
      return folder.asks
    },

    /** What is still being worked on, as stored. */
    async working() {
      return (await store.read()).actions.filter((item) => item.state === "working")
    },

    /**
     * Whether the session is that of an audit which used up its spending limit and no longer works on it, whatever ended
     * it. Any other stop leaves the agent the person's to go on with, and the board's to continue.
     */
    async spent(sessionID: string) {
      const action = (await store.read()).actions.findLast((item) => item.sessionID === sessionID)
      // One that still works is told to hand in at the limit, and `watch` stops it well past that.
      if (action?.budget === undefined || action.state === "working") return false
      return !!action.limited || (await spend(sessionID)) >= action.budget
    },

    /** The issue an agent was started to implement. */
    async closes(sessionID: string) {
      const { actions, findings } = await store.read()
      const action = actions.findLast((item) => item.sessionID === sessionID && opens(item))
      return action?.finding ? findings[AUDIT]?.find((item) => item.id === action.finding)?.issue?.number : action?.number
    },

    async opened(url: string, task: string) {
      const action = (await store.read()).actions.findLast((item) => opens(item) && item.taskID === task)
      if (action && action.pr !== url) await store.update(action.id, { pr: url })
    },

    /** A pull request was closed without being merged: the finding it was to fix is not fixed. */
    async closed(url: string) {
      await store.change((book) => {
        for (const action of book.actions.filter((item) => opens(item) && item.pr && sameURL(item.pr, url))) {
          const finding = book.findings[AUDIT]?.find((item) => item.id === action.finding)
          // Only its own agent's word, which nobody has checked, rests on this pull request.
          if (finding?.claimed && finding.state === "fixed" && finding.report?.session === action.sessionID) reopenFinding(finding)
          // It is not what its agent was started for any more.
          if (action.state === "working") delete action.pr
        }
      })
      notify()
    },

    async stopped(stop: Stop) {
      for (const action of (await store.read()).actions.filter((item) => item.state === "working" && item.sessionID === stop.sessionID)) await settle(action, stop)
    },

    /** Everything the board shows of the actions, read from storage and the sessions, not from a host. */
    async views() {
      for (const action of (await store.read()).actions.filter((item) => item.state === "working")) await settle(action)
      const { actions, findings, post } = await store.read()
      const shown = await Promise.all(actions.toReversed().map(async (action) => (action.state === "working" && action.budget !== undefined ? { ...action, spent: await spend(action.sessionID) } : action)))
      return { actions: shown, findings, post }
    },
  }
}
