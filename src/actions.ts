import { homedir } from "node:os"
import { promptFor, type Brief } from "./action-prompt.js"
import { defused, findingText, HUMAN, KINDS, marker, message, patchLines, PRIORITIES, tally, withoutFolders, type Action, type ActionKind, type Finding } from "./action-text.js"
import { oneLine, type NewItem } from "./activity.js"
import { activity, RULE } from "./agents.js"
import { git } from "./copies.js"
import type { Stop } from "./dispatches.js"
import { conversations, prInfo } from "./forge.js"
import { issueRepo, type Repo } from "./forge/issues.js"
import { readFiles } from "./forge/review.js"
import { globalState, JsonStore } from "./json-store.js"
import { signed } from "./made-with.js"
import { findRole, type Role } from "./roles.js"
import { Serial } from "./serial.js"
import { atWork, launch, startsOf } from "./tools/agents.js"
import type { Services } from "./tools/context.js"

/**
 * Work on issues and pull requests: every start goes through `start`, whoever or whatever asks for it, the agent hands in
 * with `handIn`, and `post` puts the result on the host once.
 */

export type Book = {
  actions: Action[]
  /** By the pull request's or issue's URL. */
  findings: Record<string, Finding[]>
  /** What "Post the result" was last set to. */
  post: Partial<Record<ActionKind, boolean>>
}

const KEEP = 200
/** Fix rounds on one pull request that nobody at the board asked for. */
export const AUTO_FIX_ROUNDS = 2
/** A started agent has this long to begin its turn before the board takes it for stopped. */
const START_GRACE_MS = 2 * 60_000
const MAX_TEXT = 20_000

export class ActionStore extends JsonStore<Book> {
  private async load(): Promise<Book> {
    const stored = await this.readRaw()
    return { actions: stored?.actions ?? [], findings: stored?.findings ?? {}, post: stored?.post ?? {} }
  }

  read() {
    return this.exclusive(() => this.load())
  }

  change<R>(run: (book: Book) => R) {
    return this.exclusive(async () => {
      const book = await this.load()
      const result = run(book)
      await this.persist({ ...book, actions: book.actions.slice(-KEEP) })
      return result
    })
  }

  update(id: string, patch: Partial<Action>) {
    return this.change((book) => {
      const action = book.actions.find((item) => item.id === id)
      if (action) Object.assign(action, patch)
      return action
    })
  }
}

export type StartRequest = {
  kind: ActionKind
  number: number
  /** HUMAN, or what started it by itself. */
  by: string
  role?: string
  instruction?: string
  post?: boolean
  /** Start only while the pull request is at this commit. */
  head?: string
  /** A round of "Review and fix until clean", which counts its own rounds. */
  loop?: { round: number; of: number }
}

/** As many started agents are at work as may be. */
export class NoRoom extends Error {}
/** The pull request is at another commit than the start was for. */
export class Moved extends Error {}

export type HandIn = {
  summary?: unknown
  checked?: unknown
  findings?: { priority?: string; title?: string; body?: string; fix?: string; file?: string; line?: number }[]
  fixed?: string[]
  /** A fix: findings it holds to be wrong, and why. */
  rejected?: { id?: string; reason?: string }[]
  /** A review: findings called fixed that are not. */
  reopened?: string[]
  /** A review: rejected findings whose reason holds. */
  withdrawn?: string[]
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
  /** Whether posted text says what it was made with. */
  madeWith: () => boolean
  now?: () => number
}

export type Actions = ReturnType<typeof createActions>

const has = (directory: string, commit: string) => git(directory, "cat-file", "-e", `${commit}^{commit}`).then(() => true, () => false)

async function fetchCommit(directory: string, remote: string, ref: string, commit: string) {
  if (await has(directory, commit)) return
  await git(directory, "fetch", "--no-tags", remote, ref)
  if (!(await has(directory, commit))) throw new Error(`The commit ${commit.slice(0, 7)} could not be fetched from ${remote}.`)
}

export function createActions({ store, services, directory, waits, record, holding, madeWith, now = Date.now }: ActionDeps) {
  const { projectID, forge, options, queue, names, roles, agentRoles, sessionInfo, tasks, notify } = services
  const posting = globalState(`action-posts:${projectID}`, () => new Serial(2 * 60_000))
  const repository = () => issueRepo(forge, directory(), options.gitlabHosts)

  const entryOf = async (url: string) => (await services.store.list()).find((entry) => entry.url === url)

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
    await store.update(action.id, { state, finishedAt: now(), reason })
    if (state === "stopped") {
      await move(action, "blocked", reason)
      await record({ at: now(), agent: action.agent, kind: "agent", tone: "warning", text: `Did not finish: ${KINDS[action.kind].label} #${action.number ?? ""}. ${reason}`.slice(0, 200), session: action.sessionID })
    }
    notify()
  }

  /** Looks at a working action whose agent may be over. `stop` is how its turn ended, when that is known. */
  const settle = async (action: Action, stop?: Stop) => {
    const session = await sessionInfo(action.sessionID)
    if (!session || session.time?.archived) {
      if (action.kind === "implement" && action.pr) return finish(action, "done")
      return finish(action, "stopped", "Its session is gone.")
    }
    if (!stop && (now() - action.startedAt < START_GRACE_MS || activity(session.time, now()).busy)) return
    if (queue.willWake(action.sessionID) || (await waits(action.sessionID)) || (await asking(action.sessionID))) return
    if (action.kind === "implement") {
      const pr = action.pr ?? (await services.store.list()).find((entry) => entry.task === action.taskID)?.url
      if (pr) {
        await store.update(action.id, { pr })
        return finish(action, "done")
      }
    }
    const ended = !stop || stop.how === "finished" ? "It ended" : stop.how === "failed" ? "It failed" : "It was interrupted"
    const without = action.kind === "implement" ? "opening a pull request" : "handing in a result"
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

  const start = (request: StartRequest) =>
    startsOf(projectID).run(async () => {
      const { kind, number, by } = request
      const meta = KINDS[kind]
      if (!meta) throw new Error(`There is no action "${kind}".`)
      if (holding()) throw new Error("A restart waits, so nothing new starts now.")
      const on = kind === "implement" || kind === "investigate" ? ("issue" as const) : ("pr" as const)
      for (const action of (await store.read()).actions.filter((item) => item.state === "working")) await settle(action)
      const book = await store.read()
      const same = book.actions.find((item) => item.kind === kind && item.number === number && item.state === "working")
      if (same) throw new Error(`${same.agent} is already ${meta.doing} #${number}.`)
      const repo = await repository()
      const target = await repo.read(on, number)
      if (target.state !== "open") throw new Error(`#${number} is ${target.state}.`)
      if (request.head && target.head !== request.head) throw new Moved(`#${number} has new commits.`)
      const before = book.actions.filter((item) => item.kind === kind && item.url === target.url)
      if (by !== HUMAN) {
        if (kind === "fix" && !request.loop && before.length >= AUTO_FIX_ROUNDS) throw new Error(`#${number} had ${before.length} rounds of fixes. A person can start another.`)
        const working = await atWork(services)
        if (working.length >= services.maxAgents()) throw new NoRoom(`${working.length} started agents are at work, and ${services.maxAgents()} are allowed at once.`)
      }
      // The remembered choice is the button's: what starts by itself brings its own, and leaves it alone.
      const button = by === HUMAN
      const post = kind !== "implement" && (request.post ?? (button ? book.post[kind] : undefined) ?? false)
      const instruction = request.instruction?.trim() || undefined
      const entry = kind === "fix" ? await entryOf(target.url) : undefined
      let owner: { sessionID: string; agent: string } | undefined
      if (entry?.sessionID) {
        const session = await sessionInfo(entry.sessionID)
        const copy = (await agentRoles.get(entry.sessionID))?.copy
        if (session && !session.time?.archived && !session.parentID && (!copy || (await has(copy.directory, "HEAD"))))
          owner = { sessionID: entry.sessionID, agent: await names.assign(entry.sessionID, async () => true) }
      }
      const info = kind === "fix" ? await prInfo(forge, target.url) : undefined
      // A round nobody watches is given the findings, not what anyone may have written on the pull request.
      const threads = kind === "fix" && !request.loop ? await conversations(forge, target.url, false) : undefined
      const writer = await repo.canWrite(target)

      let agent = owner
      if (!agent) {
        const role = roleFor(kind, request.role)
        const from = directory()
        if (on === "pr") await fetchCommit(from, repo.remote, repo.headRef(number), target.head!)
        const started = await launch(services, { directory: from, role, ...(on === "pr" ? { at: target.head } : {}), ...(by === HUMAN ? {} : { by: `${RULE}${by}` }) })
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
        ...(instruction ? { instruction } : {}),
        post,
        sessionID: agent.sessionID,
        agent: agent.agent,
        taskID,
        startedAt: now(),
        state: "working",
        ...(target.head ? { head: target.head } : {}),
        ...(on === "pr" && target.base ? { base: target.base } : {}),
        round: before.length + 1,
        ...(request.loop ? { loop: request.loop } : {}),
      }
      await tasks.upsert(
        {
          id: taskID,
          title: `${meta.label} ${on === "pr" ? "PR" : "issue"} #${number}`,
          status: "working",
          note: oneLine(target.title, 160),
          ...(entry?.task && entry.task !== taskID && (await tasks.get(entry.task)) ? { parent: entry.task } : {}),
        },
        agent.sessionID,
      )
      await tasks.assign(taskID, agent.sessionID)
      await store.change((book) => {
        book.actions.push(action)
        if (button && request.post !== undefined && kind !== "implement") book.post[kind] = request.post
      })
      const brief: Brief = {
        action,
        target: request.loop && kind === "fix" ? { ...target, comments: [] } : target,
        owned: !!request.loop && !!owner,
        writer,
        findings: book.findings[target.url],
        failing: info?.checks.failing,
        conflicts: info?.mergeable === "CONFLICTING",
        threads,
        base: target.base,
        branch: target.branch,
        remote: repo.remote,
        fork: target.fork,
      }
      queue.deliver({ id: `action:${projectID}:${action.id}`, projectID, sessionID: agent.sessionID, text: promptFor(brief) })
      await record({ at: now(), agent: agent.agent, kind: "agent", text: `Started ${meta.doing} #${number}`, session: agent.sessionID })
      notify()
      return action
    })

  const compose = async (action: Action, repo?: Repo) => {
    const findings = (await store.read()).findings[action.url ?? ""] ?? []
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

  const post = (id: string, edited?: string) =>
    posting.run(async () => {
      const action = (await store.read()).actions.find((item) => item.id === id)
      if (!action?.result) throw new Error("There is no result to post.")
      if (action.posted) return action.posted.url
      if (action.on === "project" || action.number === undefined) throw new Error("There is no issue or pull request to post it on.")
      try {
        const repo = await repository()
        const on = action.on
        // A restart may have cut a post off after the host took it: its marker says so.
        let url = (await repo.said(on, action.number)).find((said) => said.body.includes(marker(id)))?.url
        if (url === undefined) {
          await store.update(id, { posting: true, problem: undefined })
          notify()
          const { findings, newer } = await compose(action, repo)
          const changed = edited !== undefined && edited.trim() !== message(action, findings, { newer }).trim()
          const whole = (body: string) => {
            const text = `${body.trim().replace(/@(?=claude)/gi, "@\u200b")}\n\n${marker(id)}`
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

  const handIn = async (sessionID: string, given: HandIn) => {
    const book = await store.read()
    const mine = book.actions.filter((item) => item.sessionID === sessionID && item.kind !== "implement")
    const action = mine.findLast((item) => !item.result)
    if (!action) throw new Error(mine.length ? "Your result is already handed in." : "The board did not ask you for a result: say it in your reply.")
    const folders = [(await agentRoles.get(sessionID))?.copy?.directory ?? "", directory(), (await sessionInfo(sessionID))?.directory ?? "", homedir()]
    const clean = (value: unknown, max = MAX_TEXT) => withoutFolders(defused(String(value ?? "")), folders).trim().slice(0, max)
    const summary = clean(given.summary)
    const checked = clean(given.checked)
    if (!summary) throw new Error("`summary` is empty.")
    if (!checked) throw new Error("`checked` is empty: say what you checked and what you could not.")
    if (action.kind === "review" && !Array.isArray(given.findings)) throw new Error("A review needs `findings`, empty when there is nothing to report.")
    const found = (given.findings ?? []).map((finding, index) => {
      const priority = PRIORITIES.find((item) => item === finding.priority)
      const title = oneLine(clean(finding.title, 200), 200)
      const body = clean(finding.body, 4000)
      if (!priority || !title || !body) throw new Error(`Finding ${index + 1} needs a priority (P0 to P3), a title and a body.`)
      const file = clean(finding.file, 400).replace(/^\.?\//, "").replaceAll("\\", "/")
      const fix = clean(finding.fix, 4000)
      return { priority, title, body, ...(fix ? { fix } : {}), ...(file ? { file } : {}), ...(Number.isInteger(finding.line) && finding.line! > 0 ? { line: finding.line } : {}) }
    })
    const rejections = (given.rejected ?? []).map((item) => {
      const reason = oneLine(clean(item.reason, 1000), 1000)
      if (!item.id || !reason) throw new Error("A rejected finding needs its id and the reason.")
      return { id: item.id, reason }
    })
    const model = (await sessionInfo(sessionID))?.model?.id
    const at = action.on === "pr" && action.kind === "fix" ? await repository().then((repo) => repo.head(action.number!)).catch(() => undefined) : action.head
    const done = await store.change((book) => {
      const key = action.url ?? action.id
      const all = (book.findings[key] ??= [])
      const find = (id: string | undefined, ...states: Finding["state"][]) => all.find((item) => item.id === id && states.includes(item.state))
      const fixing = action.kind === "fix"
      const fixed = (given.fixed ?? []).filter((id) => {
        const finding = find(id, "open", "rejected")
        if (finding) Object.assign(finding, { state: "fixed" as const, claimed: fixing ? now() : undefined, ...(at ? { fixedIn: at } : {}) })
        return !!finding
      })
      const rejected = fixing
        ? rejections.filter(({ id, reason }) => {
            const finding = find(id, "open")
            if (finding) Object.assign(finding, { reason, ...(finding.disputed ? {} : { state: "rejected" as const, disputed: true, claimed: now() }) })
            return finding?.state === "rejected"
          })
        : []
      if (action.kind === "review") {
        // What a fix said before this review started is judged by it: left unnamed, a fix holds and a rejection does not.
        const judged = all.filter((item) => item.claimed !== undefined && action.startedAt >= item.claimed)
        for (const id of given.withdrawn ?? []) Object.assign(find(id, "rejected") ?? {}, { state: "withdrawn" as const })
        for (const id of given.reopened ?? []) Object.assign(find(id, "fixed") ?? {}, { state: "open" as const, fixedIn: undefined })
        for (const finding of judged) {
          delete finding.claimed
          if (finding.state === "rejected") finding.state = "open"
        }
      }
      const added = found.map((finding, index): Finding => ({ id: `F${all.length + index + 1}`, ...finding, state: "open", round: action.round, ...(action.head ? { commit: action.head } : {}) }))
      all.push(...added)
      const stored = book.actions.find((item) => item.id === action.id)!
      Object.assign(stored, { result: { summary, checked, findings: added.map((f) => f.id), fixed, ...(rejected.length ? { rejected: rejected.map((r) => r.id!) } : {}) }, state: "done", finishedAt: now(), reason: undefined, model })
      return { action: stored, findings: all, added }
    })
    await move(done.action, "completed")
    await record({ at: now(), agent: action.agent, kind: "agent", text: `${KINDS[action.kind].label} #${action.number ?? ""} handed in${action.kind === "review" ? `: ${tally(done.added)}` : ""}`, session: sessionID })
    notify()

    // The agent that has the pull request gets the review once, from here: its watcher skips what the board's account writes.
    if (action.kind === "review" && action.url) {
      const owner = (await entryOf(action.url))?.sessionID
      if (owner && owner !== sessionID) {
        queue.deliver({ id: `result:${action.id}`, projectID, sessionID: owner, text: `# ${action.agent} reviewed PR #${action.number}\n\n${action.url}\n\n${message(done.action, done.findings)}` })
      }
    }
    if (!action.post) return "Handed in. The human reads it on the board."
    try {
      return `Handed in and posted: ${await post(action.id)}`
    } catch (error) {
      return `Handed in. ${error instanceof Error ? error.message : String(error)} The human can post it from the board.`
    }
  }

  return {
    start,
    handIn,
    post,
    preview,
    repository,

    /** What is still being worked on, as stored. */
    async working() {
      return (await store.read()).actions.filter((item) => item.state === "working")
    },

    /** The issue an agent was started to implement. */
    async closes(sessionID: string) {
      return (await store.read()).actions.findLast((item) => item.sessionID === sessionID && item.kind === "implement")?.number
    },

    async opened(url: string, task: string) {
      const action = (await store.read()).actions.findLast((item) => item.kind === "implement" && item.taskID === task)
      if (action && action.pr !== url) await store.update(action.id, { pr: url })
    },

    async stopped(stop: Stop) {
      for (const action of (await store.read()).actions.filter((item) => item.state === "working" && item.sessionID === stop.sessionID)) await settle(action, stop)
    },

    /** Everything the board shows of the actions, read from storage and the sessions, not from a host. */
    async views() {
      for (const action of (await store.read()).actions.filter((item) => item.state === "working")) await settle(action)
      const { actions, findings, post } = await store.read()
      return { actions: actions.toReversed(), findings, post }
    },
  }
}
