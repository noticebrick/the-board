import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import { askedStore } from "./asked.js"
import { projectEnvFile, queueSingleton, type Wake } from "./queue.js"
import { ToolTracker } from "./busy.js"
import { ASKS_MESSAGE, asksBoard, CHECKOUT_MESSAGE, checksOut, RAW_ISSUE_MESSAGE, RAW_PR_MESSAGE, TOKEN_MESSAGE, personsCall, rawIssueCommand, rawPrCommand, readsToken, refusalFor, renamedTool } from "./guard.js"
import { changesHandlers } from "./changes-handlers.js"
import { panelHandlers } from "./panel-handlers.js"
import type { Sessions } from "./changes.js"
import { merged, reviewHandlers } from "./review-handlers.js"
import { ruleSource } from "./forge/events.js"
import { RuleEngine } from "./rule-engine.js"
import { ruleHandlers } from "./rule-handlers.js"
import { ruleStarter } from "./rule-start.js"
import { RuleStore } from "./rule-store.js"
import { projectHandlers, rememberFolder } from "./projects.js"
import { wakeProjects } from "./wake-projects.js"
import { createSyncPr } from "./tools/sync.js"
import { PrWatchers, SnapshotStore } from "./pr-watchers.js"
import { registerAskTool } from "./tools/ask.js"
import { atWork, registerAgentTools, registerDispatchTool, registerStatusTool, startWithRole } from "./tools/agents.js"
import { globalState } from "./json-store.js"
import { registerPrTools } from "./tools/pr.js"
import { registerQueueTools } from "./tools/queue.js"
import { registerTaskTools } from "./tools/tasks.js"
import { MAX_AGENTS, settingsStore, type Settings } from "./settings.js"
import { AgentRoleStore, findRole, heldTo, requireCopy, roleText } from "./roles.js"
import { roleStore, type RoleInput } from "./role-store.js"
import { QUIET_MS } from "./stuck.js"
import { REVIEW_REQUEST } from "./tools/watcher.js"
import { ownerOf, type BoardOptions, type Services } from "./tools/context.js"
import { NameStore } from "./names.js"
import { QuestionStore, wakeText, type Question } from "./questions.js"
import { agentWaits, taskWork, type Helper, type Item, type Sign } from "./work.js"
import { TheBoard } from "./rpc.js"
import { restartControl } from "./restart.js"
import { resumeControl } from "./resume.js"
import type { ModelError } from "./resume-error.js"
import { refusing } from "./refusal.js"
import { hasHelp, rememberSubagent, signSubagent, workingSubagents } from "./subagents.js"
import { STATES } from "./states.js"
import { BoardStore, type Entry } from "./store.js"
import { activity, buildAgents, isActive, runningJobs, turnEnded, type AgentInfo, type SessionTimes } from "./agents.js"
import { DispatchStore, firstSight, formatStop, lastReply, readStop, type Stop } from "./dispatches.js"
import { diffParts, hashPart } from "./sync-server.js"
import { ActivityLog } from "./activity.js"
import { createRecorder } from "./recorder.js"
import { splitSnapshot } from "./sync.js"
import { TaskStore, deletionScope, normalizeTaskId, roadmapReminder, staleTasks, type Task } from "./tasks.js"
import { installBoardRoute } from "./web/serve-hook.js"
import { accountStoreSingleton } from "./forge/accounts.js"
import { addAccount, commentOnPr, detectHost, gitOrigin } from "./forge.js"
import { mayWrite } from "./forge/events.js"
import { createOutsiders } from "./trust.js"
import type { Kind } from "./forge/http.js"
import { family } from "./forge/instance.js"
import { accountOfProject, accountsForProjects, cachedOrigins } from "./forge/project-accounts.js"
import { isAbsolute, join } from "node:path"
import { updater, withUpdate } from "./update.js"
import { startFolder } from "./copies.js"
import { markedName } from "./role-marks.js"
import { AgentLabelStore } from "./agent-labels.js"
import { describeMessage } from "./board-message.js"
import { endCut } from "./server-start.js"
import { existsSync } from "node:fs"
import { templateStore } from "./template-store.js"
import { GoalStore } from "./goal-store.js"
import { createGoalRunner, type GoalDeps } from "./goal-runner.js"
import { createGoalCommands } from "./goal-commands.js"
import { goalPr } from "./goal-pr.js"
import { registerGoalTools } from "./tools/goals.js"
import type { GoalDecision, GoalKind } from "./goals.js"
import { sweepCopies } from "./copy-sweep.js"
import { wishStore } from "./wish-store.js"
import { WISH_EVERYWHERE, WISH_HERE, wishText } from "./wishes.js"
import { Serial } from "./serial.js"
import { trackUsage } from "./usage-tracker.js"
import { ActionStore, createActions, type Actions } from "./actions.js"
import { sameURL } from "./action-text.js"
import { FILE_TOOLS, isReading, keepToFolder, readingRefusal } from "./reading.js"
import type { Heard } from "./outside.js"
import { Automation, AutomationStore } from "./automation.js"
import type { PullSettings } from "./automation-text.js"
import { issueHandlers } from "./issue-handlers.js"
import { writing } from "./made-with.js"
import { registerIssueTools } from "./tools/issues.js"
import type { Editor } from "./tools/context.js"

// The board's rules live in AGENTS.md, the same file an agent reads in the repository. OpenCode
// loads a project's AGENTS.md by itself, so the context hook below injects ours only when the
// request does not already carry it; that keeps the rules in the cached system prefix once.
const AGENTS_MARKER = "<!-- the-board:instructions -->"
const AGENTS = readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8")

const notFound = (error: unknown) =>
  /not.?found/i.test(`${(error as { _tag?: string })?._tag ?? ""} ${(error as { name?: string })?.name ?? ""} ${error instanceof Error ? error.message : ""}`)

export default Plugin.define({
  id: "the-board",
  async setup(ctx) {
    const options = ctx.options as BoardOptions
    const projectID = ctx.location.project.id
    const settings = settingsStore()
    const queue = queueSingleton({ ...options, ...(settings.get().capacity === undefined ? {} : { capacity: settings.get().capacity }) })
    const stuckMinutes = () => settings.get().stuckMinutes ?? options.stuckMinutes ?? QUIET_MS / 60_000
    const maxAgents = () => settings.get().maxAgents ?? options.maxAgents ?? MAX_AGENTS
    const reviewRequest = () => (settings.get().reviewRequest ?? (options.reviewRequest === undefined ? REVIEW_REQUEST : options.reviewRequest || "")).trim()
    const madeWith = () => settings.get().madeWith !== false
    const restart = restartControl()
    // Continues agents that a provider error stopped (see resume.ts).
    const resume = resumeControl()
    await resume.open(ctx.storage)
    const accounts = accountStoreSingleton()
    // A PR is read and written as an account of its host: the one this project was pinned to, else the host's default.
    const forge = { accounts, projectID }
    // New versions of the board itself: one look for the whole server, at the clone this plugin runs from.
    const update = updater({
      folder: fileURLToPath(new URL("..", import.meta.url)),
      resultFile: join(queue.options.logDir, "update.json"),
      auto: () => settings.get().autoUpdate === true,
      restart,
    })
    const store = new BoardStore(ctx.storage, `board/${projectID}`)
    const questions = new QuestionStore(ctx.storage, `questions/${projectID}`)
    const tasks = new TaskStore(ctx.storage, `tasks/${projectID}`)
    const names = new NameStore(ctx.storage, `names/${projectID}`)
    const dispatches = new DispatchStore(ctx.storage, `dispatches/${projectID}`)
    const agentRoles = new AgentRoleStore(ctx.storage, `agent-roles/${projectID}`)
    await agentRoles.all()
    const agentLabels = new AgentLabelStore(ctx.storage, `agent-labels/${projectID}`)
    const roleShown = async (sessionID: string) => (await agentRoles.get(sessionID))?.name ?? (await agentLabels.all())[sessionID]
    const roles = roleStore()
    void rememberFolder(ctx.storage, projectID, ctx.location.project.canonical).catch(() => undefined)
    const envFile = options.nix === false ? undefined : projectEnvFile(ctx.location.project.canonical, options.nixEnvDir)

    // OpenCode keeps a session's folder under `location`.
    const sessionInfo = async (sessionID: string) => {
      const info = (await ctx.session.get({ sessionID }).catch(() => undefined)) as (NonNullable<Awaited<ReturnType<Services["sessionInfo"]>>> & { location?: { directory: string } }) | undefined
      return info && { ...info, ...(info.time ? { time: endCut(info.time) } : {}), directory: info.location?.directory }
    }

    // A session that only reads is held to its folder, and told nothing of the human's, see reading.ts. Both are
    // registered first, so that they stand while the rest of setup runs, and the board's own words come after the second.
    const guarding = await ctx.tool.hook("execute.before", async (event) => {
      const info = await sessionInfo(event.sessionID)
      const refusal = !info
        ? FILE_TOOLS.includes(event.tool) ? "The board could not check what this session may read. Try again." : undefined
        : isReading(info.permissions) ? await readingRefusal(event.tool, event.input, info.directory, undefined, heldTo(info.permissions)) : undefined
      if (refusal) throw new Error(refusal)
    })
    // A hook that throws sends no request.
    // Sessions seen not to be reading ones: one failed lookup does not stop them.
    const ordinary = new Set<string>()
    const hold = async (request: Parameters<typeof keepToFolder>[0] & { sessionID: string }) => {
      const info = (await sessionInfo(request.sessionID)) ?? (await sessionInfo(request.sessionID))
      if (!info) {
        if (ordinary.has(request.sessionID)) return
        throw new Error("The board could not check what this session may be told. Try again.")
      }
      if (!isReading(info.permissions)) return void ordinary.add(request.sessionID)
      ordinary.delete(request.sessionID)
      keepToFolder(request, heldTo(info.permissions) ?? info.directory, info.directory)
    }
    const holding = await Promise.all([
      ctx.session.hook("context", hold),
      ctx.session.hook("compaction", hold),
      ctx.session.hook("generate", hold),
      ctx.session.hook("title", hold),
    ])

    // When each named session last did something. The board asks every 5 seconds, so a short cache keeps it to one
    // lookup per session per few seconds however many boards are open.
    const timesCache = new Map<string, { at: number; value: SessionTimes | null | undefined }>()
    const sessionTimes = async (sessionID: string) => {
      const cached = timesCache.get(sessionID)
      if (cached && Date.now() - cached.at < 4_000) return cached.value
      let value: SessionTimes | null | undefined
      try {
        value = endCut(((await ctx.session.get({ sessionID })) as { time?: SessionTimes }).time ?? {})
      } catch (error) {
        value = notFound(error) ? null : undefined
      }
      timesCache.set(sessionID, { at: Date.now(), value })
      return value
    }

    // Each folder's git remote is read at most once a minute: the project switcher asks about every project each time it opens.
    const originOf = cachedOrigins(gitOrigin)

    const agentsOf = async (named: Record<string, string>, allTasks: Task[], entries: Entry[], jobs: Parameters<typeof runningJobs>[0]) => {
      const times: Record<string, SessionTimes | null | undefined> = {}
      const helpers: Record<string, number> = {}
      // Subagents' times come from the same cache. One that cannot be read is not counted as working.
      const cached = async (id: string) => {
        const time = await sessionTimes(id)
        return time ? { time } : undefined
      }
      await Promise.all(
        Object.keys(named).map(async (id) => {
          times[id] = await sessionTimes(id)
          helpers[id] = (await workingSubagents(id, cached)).length
        }),
      )
      const given = Object.fromEntries(Object.entries(await agentRoles.all()).map(([id, role]) => [id, role.name]))
      return buildAgents({ names: named, tasks: allTasks, entries, times, running: runningJobs(jobs), helpers, roles: given, labels: await agentLabels.all(), startedBy: await dispatches.all(), resume: resume.view(projectID), now: Date.now() })
    }
    const agents = async () => agentsOf(await names.all(), await tasks.list(), await store.list(), queue.snapshot(projectID).jobs)
    const reply = async (sessionID: string, since?: number) => lastReply(await ctx.session.context({ sessionID }), since)

    // The activity feed and the stuck flags. They are for the human: the recorder sends nothing to an agent.
    let changed = () => {}
    let pokeGoals = () => {}
    const activityLog = new ActivityLog(ctx.storage, `activity/${projectID}`)
    const recorder = createRecorder({
      flagsMoved: () => pokeGoals(),
      projectID,
      log: activityLog,
      read: async () => {
        const [named, allTasks, entries, asked, startedBy] = await Promise.all([names.all(), tasks.list(), store.list(), questions.list(), dispatches.all()])
        const { jobs, recent } = queue.history(projectID)
        return { names: named, tasks: allTasks, entries, questions: asked, startedBy, jobs, recent, agents: await agentsOf(named, allTasks, entries, jobs) }
      },
      willWake: (sessionID) => queue.willWake(sessionID) || resume.holds(sessionID),
      hasHelp: (sessionID) => hasHelp(sessionID, sessionInfo, (id) => queue.willWake(id)),
      sessionTimes,
      changed: () => changed(),
      quietMs: () => stuckMinutes() * 60_000,
    })

    // What each unfinished task waits for and what runs for it.
    const workOf = async (named: Record<string, string>, allTasks: Task[], entries: Entry[], asked: Question[], found: AgentInfo[]) => {
      const turns: Record<string, Sign> = {}
      const helpers: Record<string, Helper[]> = {}
      const cached = async (id: string) => {
        const time = await sessionTimes(id)
        return time ? { time } : undefined
      }
      await Promise.all(
        found.filter(isActive).map(async ({ sessionID, busy }) => {
          if (busy) {
            const time = await sessionTimes(sessionID)
            const seen = Math.max(recorder.signed(sessionID) ?? 0, time?.updated ?? 0)
            turns[sessionID] = { since: time?.busy, ...(seen ? { seen } : {}) }
          }
          helpers[sessionID] = await workingSubagents(sessionID, cached)
        }),
      )
      const [reporting, plans, items, started] = await Promise.all([dispatches.reporting(), goalDeps.goals.list(), recorder.list(), actions?.working()])
      const { jobs } = queue.snapshot(projectID)
      const { recent } = queue.history(projectID)
      return taskWork({ tasks: allTasks, entries, questions: asked, jobs, recent, agents: found, names: named, turns, helpers, reporting, goals: plans, activity: items, actions: started })
    }

    const board = async () => {
      const named = await names.all()
      const [allTasks, entries] = await Promise.all([tasks.list(), store.list()])
      const queueSnapshot = queue.snapshot(projectID)
      const asked = await questions.list()
      const found = (await agentsOf(named, allTasks, entries, queueSnapshot.jobs)).map(recorder.mark)
      const automatic = (await automation?.recent()) ?? []
      return {
        ...(automatic.length ? { merged: automatic } : {}),
        states: STATES.map((s) => ({ ...s })),
        entries: entries.map((e) => ({ ...e, agent: (e.sessionID && named[e.sessionID]) || null })),
        tasks: allTasks.map((t) => ({ ...t, agent: t.archived ? null : (t.sessionID && named[t.sessionID]) || null })),
        questions: asked,
        agents: found,
        work: await workOf(named, allTasks, entries, asked, found),
        account: await accountOfProject({ accounts, projectID, directory: ctx.location.directory, originOf, gitlabHosts: options.gitlabHosts, detect: detectHost }),
        queue: {
          ...queueSnapshot,
          restart: withUpdate(restart.state(), update.state()),
          jobs: queueSnapshot.jobs.map((j) => ({ ...j, agent: named[j.sessionID] || null })),
          recent: queueSnapshot.recent.map((r) => ({ ...r, agent: (r.sessionID && named[r.sessionID]) || null })),
        },
      }
    }

    // What the pill above a chat lists: what each of these sessions waits for. Only what concerns them is looked up.
    // The last sessions a pill asked about: a turn of one that begins or ends is a change to tell the windows.
    const pilled = new Set<string>()
    const waitsOf = async (sessionIDs: string[]) => {
      const [named, allTasks, entries, asked, reporting, started] = await Promise.all([names.all(), tasks.list(), store.list(), questions.list(), dispatches.reporting(), actions?.working()])
      const { jobs } = queue.snapshot(projectID)
      const resumes = resume.view(projectID)
      const found: Record<string, Item[]> = {}
      // Their own turns. The app counts a session as busy while its subagents are.
      const inTurn: string[] = []
      for (const sessionID of sessionIDs) {
        const info = await sessionInfo(sessionID)
        if (!info) continue
        pilled.delete(sessionID)
        pilled.add(sessionID)
        if (pilled.size > 100) pilled.delete(pilled.values().next().value!)
        if (activity(info.time, Date.now()).busy) inTurn.push(sessionID)
        const { sessionID: main, subagent } = await ownerOf(sessionInfo, sessionID)
        if (!named[main]) continue
        let subagents = await workingSubagents(main, sessionInfo)
        if (subagent) {
          const own = await Promise.all(subagents.map(async (other) => (await sessionInfo(other.sessionID))?.parentID === sessionID))
          subagents = subagents.filter((_, index) => own[index])
        }
        const children = Object.fromEntries(Object.entries(reporting).flatMap(([child, by]) => (by === sessionID && named[child] ? [[child, named[child]]] : [])))
        const turns = Object.fromEntries(await Promise.all(Object.keys(children).map(async (child) => [child, { since: (await sessionTimes(child))?.busy }] as const)))
        found[sessionID] = agentWaits(
          {
            entries,
            questions: asked,
            jobs,
            agents: await agentsOf(children, allTasks, entries, jobs),
            names: named,
            reporting,
            turns,
            actions: started,
            subagents,
            resume: resumes[main] ?? [],
            member: subagent ? undefined : await goalDeps.goals.memberOf(sessionID),
          },
          sessionID,
          !!subagent,
        )
      }
      return { waits: found, turns: inTurn.filter((id) => found[id]) }
    }

    // The human's words to an agent. While a restart waits they are held in the queue like everything else.
    const prompt = async (sessionID: string, text: string) => {
      if (restart.holding) return queue.deliver({ id: `human:${sessionID}:${Date.now()}`, projectID, sessionID, text, human: true })
      await ctx.session.prompt({ sessionID, text, delivery: "steer", resume: true })
    }

    const agentOf = async (sessionID: string) => {
      const name = (await names.all())[sessionID]
      if (!name) throw new Error("That session is not an agent of this project.")
      return name
    }

    const usage = trackUsage({ ctx, projectID, tasks, sessionInfo, named: async () => Object.keys(await names.all()) })
    const templates = templateStore()
    // Every folder without git is in the one "global" project, so there a rule belongs to its folder.
    const folder = projectID === "global" ? ctx.location.directory : ctx.location.project.canonical
    const ruleScope = projectID === "global" ? `${projectID}:${folder}` : projectID
    const startsIn = () => startFolder(ctx.location.directory, ctx.location.project.canonical)
    let actions: Actions | undefined
    let automation: Automation | undefined
    const reviewing = async (sessionID: string) => !!(await actions?.working())?.some((action) => action.sessionID === sessionID && action.kind === "review")
    const automationStore = new AutomationStore(ctx.storage, `automation/${ruleScope}`)
    const actionStore = new ActionStore(ctx.storage, `actions/${ruleScope}`)
    const readHost = () => ruleSource(forge, folder, options.gitlabHosts)
    // The human's standing wishes, and which of them are "this project's" here.
    const wishes = wishStore()
    const wishScope = ruleScope

    const registration = await ctx.rpc.register(TheBoard, refusing({
      spend: (input) => usage.answer((input as { have?: string }).have),
      settings: async () => ({ ...queue.limits, stuckMinutes: stuckMinutes(), maxAgents: maxAgents(), reviewRequest: reviewRequest(), madeWith: madeWith(), autoUpdate: settings.get().autoUpdate === true, autoResume: settings.get().autoResume === true }),
      saveSettings: async (input) => {
        const change = input as Settings
        settings.save(change)
        if (change.capacity !== undefined) queue.configure({ capacity: change.capacity })
        if (change.autoUpdate !== undefined) update.poke()
        recorder.poke()
        pokeGoals()
        return {}
      },
      update: async () => update.whenIdle(),
      templates: async () => ({ templates: templates.list() }),
      saveTemplate: async (input) => ({ id: templates.save(input as { id?: string; name: string; task: string }) }),
      removeTemplate: async (input) => {
        templates.remove((input as { id: string }).id)
        return {}
      },
      hideTemplate: async (input) => {
        const { id, hidden } = input as { id: string; hidden: boolean }
        templates.hide(id, hidden)
        return {}
      },
      wishes: async () => ({ wishes: wishes.list(wishScope) }),
      saveWish: async (input) => ({ id: wishes.save(wishScope, input as { id?: string; text: string; project: boolean }) }),
      removeWish: async (input) => {
        wishes.remove((input as { id: string }).id)
        return {}
      },
      roles: async () => ({ roles: roles.list(), folder: startsIn() }),
      saveRole: async (input) => ({ id: roles.save(input as RoleInput) }),
      removeRole: async (input) => {
        roles.remove((input as { id: string }).id)
        return {}
      },
      hideRole: async (input) => {
        const { id, hidden } = input as { id: string; hidden: boolean }
        roles.hide(id, hidden)
        return {}
      },
      ...reviewHandlers({ forge, entries: () => store.list(), repository: () => actions!.repository(), board: () => ({ watchers: prWatchers, syncPr }), notify: () => notify() }),
      ...issueHandlers({ actions: () => actions!, forge, roles: () => roles.list(), rows: () => automation!.rows(), notify: () => notify() }),
      automation: async () => automation!.view(),
      saveAutomation: async (input) => {
        await automation!.save(input as Partial<PullSettings>)
        return {}
      },
      holdPr: async (input) => {
        const { url, held } = input as { url: string; held: boolean }
        await automation!.hold(url, held)
        return {}
      },
      skipCheck: async (input) => {
        const { url, check } = input as { url: string; check: string }
        await automation!.skip(url, check)
        return {}
      },
      waitForCheck: async (input) => {
        const { base, check } = input as { base: string; check: string }
        await automation!.waitFor(base, check)
        return {}
      },
      goals: async () => ({ goals: await goals.views() }),
      startGoal: (input) => goals.start({ ...(input as { text: string; title?: string; budget?: number; kind?: GoalKind }), directory: startsIn() }),
      approveGoal: async (input) => {
        await goals.approve((input as { id: string }).id)
        return {}
      },
      changeGoal: async (input) => {
        const { id, text } = input as { id: string; text: string }
        await goals.change(id, text)
        return {}
      },
      pauseGoal: async (input) => {
        const { id, paused } = input as { id: string; paused: boolean }
        await goals.pause(id, paused)
        return {}
      },
      limitGoal: async (input) => {
        const { id, budget } = input as { id: string; budget?: number }
        await goals.limit(id, budget)
        return {}
      },
      cancelGoal: async (input) => {
        await goals.cancel((input as { id: string }).id)
        return {}
      },
      openGoalPr: async (input) => ({ url: await openGoalPr((input as { id: string }).id) }),
      decideStep: async (input) => {
        const { id, step, decision } = input as { id: string; step: string; decision: GoalDecision }
        await goals.decide(id, step, decision)
        return {}
      },
      ...ruleHandlers({
        engine: () => ruleEngine,
        source: readHost,
        folder,
        roles: () => roles.list(),
        session: sessionInfo,
        willWake: (sessionID) => queue.willWake(sessionID),
        asking: async (sessionID) => (await questions.list()).some((q) => q.sessionID === sessionID && q.status === "pending"),
        reply: (sessionID) => reply(sessionID),
      }),
      ...projectHandlers(ctx, queue),
      list: () => board(),
      waits: async (input) => waitsOf((input as { sessionIDs: string[] }).sessionIDs),
      activity: async (input) => {
        const items = await recorder.list()
        const hash = hashPart(items)
        return (input as { have?: string }).have === hash ? { hash } : { hash, items }
      },
      // Only what the caller asked for and does not already hold, so a reload that changes nothing sends almost nothing.
      sync: async (input) => {
        const { have, want } = input as { have: Record<string, string>; want: string[] }
        return diffParts(splitSnapshot(await board()), have ?? {}, want ?? [])
      },
      remove: async (input) => {
        await store.remove((input as { url: string }).url)
        notify()
        return {}
      },
      answer: async (input) => {
        const { id, answer } = input as { id: string; answer: string }
        // The human's yes to a proposed wish adds it. One that no longer fits fails here, and the question stays open.
        const question = await questions.get(id)
        const wished = question?.status === "pending" && !!question.wish && (answer === WISH_HERE || answer === WISH_EVERYWHERE)
        if (wished) wishes.save(wishScope, { text: question.wish!, project: answer === WISH_HERE })
        const closed = await questions.close(id, { status: "answered", answer, wished })
        notify()
        if (closed) await deliver(closed.question.id)
        return {}
      },
      clear: async () => {
        const counts = { questions: await questions.clear(), prs: await store.clear(), tasks: await tasks.clear() }
        notify()
        return counts
      },
      jobLog: async (input) => {
        const { id, offset } = input as { id: string; offset?: number }
        const log = queue.log(id, projectID, offset)
        if (!log) throw new Error(`The queue no longer knows the command "${id}".`)
        return log
      },
      cancelJob: async (input) => {
        const { id } = input as { id: string }
        if (queue.stop(id, projectID) === "unknown") throw new Error(`The command "${id}" is no longer queued or running.`)
        notify()
        return {}
      },
      ...changesHandlers({ agentOf, agentRoles, sessions: ctx.session as unknown as Sessions, prompt }),
      ...panelHandlers({
        projectID,
        queue,
        tasks,
        names: () => names.all(),
        agentOf,
        agentRoles,
        sessionInfo,
        archiveSession: (sessionID) => ctx.session.update({ sessionID, archived: true }),
        inToolCall: (sessionID) => inToolCall(sessionID),
        reviewing: (sessionID) => reviewing(sessionID),
        record: (item) => activityLog.record(item),
        notify: () => notify(),
        forget: (sessionID) => void timesCache.delete(sessionID),
      }),
      messageAgent: async (input) => {
        const { sessionID, text } = input as { sessionID: string; text: string }
        const name = await agentOf(sessionID)
        if (!text.trim()) throw new Error("The message is empty.")
        requireCopy(name, (await agentRoles.all())[sessionID]?.copy)
        await prompt(sessionID, text.trim())
        return {}
      },
      restart: async (input) => {
        const { action } = input as { action: "idle" | "cancel" | "now" }
        if (action === "idle") await restart.whenIdle()
        else if (action === "now") await restart.restartNow()
        else {
          restart.cancel()
          update.cancel()
        }
        notify()
        return {}
      },
      labelAgent: async (input) => {
        const { sessionID, role } = input as { sessionID: string; role?: string }
        const name = await agentOf(sessionID)
        const given = await agentRoles.get(sessionID)
        if (given) throw new Error(`${name} was started as ${given.name}.`)
        await agentLabels.set(sessionID, role ? findRole(roles.list(), role).name : undefined, await names.all())
        await ctx.session.update({ sessionID, title: markedName(name, await roleShown(sessionID)) })
        notify()
        return {}
      },
      resumeAgent: async (input) => {
        const { sessionID, action } = input as { sessionID: string; action: "now" | "stop" }
        await resume.act(projectID, sessionID, action)
        notify()
        return {}
      },
      stopAgent: async (input) => {
        const { sessionID } = input as { sessionID: string }
        await agentOf(sessionID)
        await ctx.session.interrupt({ sessionID })
        // OpenCode reports no stop for a turn that had already failed.
        await resume.interrupted(sessionID, "user")
        timesCache.delete(sessionID)
        notify()
        return {}
      },
      startAgent: async (input) => {
        const { task, directory, role } = input as { task: string; directory?: string; role?: string }
        if (!task.trim()) throw new Error("The task is empty.")
        const { sessionID, name } = await startWithRole({ ctx, projectID, names, agentRoles }, { directory: directory?.trim() || startsIn(), role: role ? findRole(roles.list(), role) : undefined })
        await prompt(sessionID, task.trim())
        notify()
        return { sessionID, name }
      },
      archive: async (input) => {
        await tasks.archive((input as { id: string }).id)
        notify()
        return {}
      },
      // The human's delete: unlike board_task_remove it also takes active tasks, their subtasks and their PR rows. The PRs
      // stay open on GitHub; only the board forgets them, and their watchers stop.
      deleteTask: async (input) => {
        const id = normalizeTaskId((input as { id: string }).id)
        const { prs } = deletionScope(await tasks.list(), await store.list(), id)
        for (const entry of prs) await store.remove(entry.url)
        if (!(await tasks.remove(id, { force: true }))) throw new Error(`unknown task "${id}"`)
        notify()
        return {}
      },
      accounts: async () => ({ accounts: accounts.list(projectID) }),
      addAccount: async (input) => {
        // The host says who the token belongs to, or refuses it: a token that does not work is never saved.
        return addAccount(accounts, input as { kind: Kind; host: string; token: string; http?: boolean; sshHost?: string })
      },
      projectAccounts: async (input) => {
        const { projects } = input as { projects: { id: string; directory: string }[] }
        // Only folders that exist are asked about: git runs in them, and nothing else is read.
        const known = projects.filter((p) => isAbsolute(p.directory) && existsSync(p.directory)).slice(0, 200)
        return { rows: await accountsForProjects({ accounts, projects: known, originOf, gitlabHosts: options.gitlabHosts, detect: detectHost }) }
      },
      setSshHost: async (input) => {
        const { id, sshHost } = input as { id: string; sshHost: string }
        accounts.setSshHost(id, sshHost)
        return {}
      },
      removeAccount: async (input) => {
        accounts.remove((input as { id: string }).id)
        return {}
      },
      setDefaultAccount: async (input) => {
        accounts.setDefault((input as { id: string }).id)
        return {}
      },
      pinAccount: async (input) => {
        const { id, host } = input as { id: string; host?: string }
        accounts.pin(projectID, id || null, host)
        return {}
      },
      importable: async (input) => {
        const { kind, host } = input as { kind: Kind; host: string }
        return { available: !!(await accounts.importable(host.trim().toLowerCase(), kind)) }
      },
      importAccount: async (input) => {
        const { kind, host, http } = input as { kind: Kind; host: string; http?: boolean }
        if (family(kind) === "gitea") throw new Error("Importing a login is for GitHub and GitLab: paste a token.")
        const clean = host.trim().toLowerCase()
        const token = await accounts.importable(clean, kind)
        if (!token) throw new Error(`There is no gh or glab login for ${clean} to import.`)
        return addAccount(accounts, { kind, host: clean, token, http })
      },
      dismiss: async (input) => {
        const closed = await questions.close((input as { id: string }).id, { status: "dismissed" })
        notify()
        if (closed) await deliver(closed.question.id)
        return {}
      },
      btw: async (input) => {
        const { id, text: ask } = input as { id: string; text: string }
        // The question with the new message at its end. Storage hands out copies, so one read before would not have it.
        const question = await questions.addMessage(id, { role: "user", text: ask, at: Date.now() })
        if (!question) return {}
        await questions.setThinking(id, true)
        notify()
        const history = question.thread
          .slice(0, -1)
          .map((m) => `${m.role === "user" ? "Human" : "You"}: ${m.text}`)
          .join("\n")
        const prompt = [
          "You asked the human the question below and are waiting for their answer.",
          "The human asks a side question about it. Answer it briefly and concretely, and do not change any files.",
          "",
          `Your question: ${question.question}`,
          question.options.length ? `Options: ${question.options.map((o) => o.label).join(" | ")}` : "",
          `Context you gave: ${question.context || "(none)"}`,
          history ? `\nSide conversation so far:\n${history}` : "",
          `\nHuman's side question: ${ask}`,
        ]
          .filter(Boolean)
          .join("\n")
        try {
          const reply = await restart.during("Side question", () => ctx.session.generate({ sessionID: question.subagent?.sessionID ?? question.sessionID, prompt }))
          await questions.addMessage(id, { role: "assistant", text: reply.text, at: Date.now() })
        } catch (error) {
          await questions.addMessage(id, {
            role: "assistant",
            text: `Could not ask the agent: ${error instanceof Error ? error.message : String(error)}`,
            at: Date.now(),
          })
        } finally {
          await questions.setThinking(id, false)
          notify()
        }
        return {}
      },
    }))
    changed = () => void registration.events.emit("updated", {})
    const notify = () => {
      changed()
      recorder.poke()
    }
    queue.listeners.add(notify)

    const goalDeps: GoalDeps = {
      ctx,
      projectID,
      queue,
      questions,
      tasks,
      names,
      dispatches,
      roles,
      agentRoles,
      maxAgents,
      sessionInfo,
      reply,
      notify,
      owner: (sessionID) => ownerOf(sessionInfo, sessionID),
      goals: new GoalStore(ctx.storage, `goals/${projectID}`),
      spend: async () => (await usage.answer(undefined)).data!.agents,
      flagged: (sessionID) => !!recorder.mark({ sessionID, name: "", busy: false, running: 0, lastActive: null, tasks: [], prs: [] }).stuck,
      resuming: (sessionID) => resume.holds(sessionID),
      holding: () => restart.holding,
      quietMs: () => stuckMinutes() * 60_000,
    }
    const goalRunner = createGoalRunner(goalDeps, { tickMs: options.goalTickMs, settleMs: options.goalSettleMs })
    const goals = createGoalCommands(goalDeps, goalRunner)
    const openGoalPr = goalPr({
      projectID,
      goals: goalDeps.goals,
      forge,
      gitlabHosts: options.gitlabHosts,
      madeWith,
      add: async (url, goal) => {
        await syncPr(url, goal.coordinator!, { task: goal.taskID })
        await tasks.setStatus(goal.taskID!, "in_review", ["completed", "ready"])
        const request = reviewRequest()
        // The pull request is open either way: a request that fails is asked again by hand.
        if (request) await commentOnPr(forge, url, request, true).catch(() => undefined)
        prWatchers.hurry(url)
        notify()
      },
    })
    pokeGoals = goalRunner.poke
    const wakeSoon = setTimeout(() => void wakeProjects({ storage: ctx.storage, own: projectID, busy: queue.projects() }).catch(() => undefined), 5_000)
    wakeSoon.unref?.()
    const leaveRestart = restart.attach({
      directory: ctx.location.directory,
      queue,
      sessions: async () => ((await ctx.session.list({ limit: 200, order: "desc" })) as unknown as { data: { id: string; title?: string; time?: SessionTimes }[] }).data,
      wait: (sessionID) => ctx.session.wait({ sessionID } as Parameters<typeof ctx.session.wait>[0]),
      names: () => names.all(),
      changed: notify,
    })
    const leaveUpdate = update.attach({ forge, gitlabHosts: options.gitlabHosts, changed: notify })
    // An account added, removed or refused refreshes every open board of this project.
    const stopAccounts = accounts.onChange(notify)

    // Shared by the project's plugin instances: each hears the tool calls of its own folder, and any of them may send.
    const tracker = globalState(`tool-calls:${projectID}`, () => new ToolTracker())
    const inToolCall = (sessionID: string) => tracker.busy(sessionID)
    // The hook runs for a name no tool has as well, without `info`: only then is an old name of the board's meant.
    const refusalOf = (event: { tool: string; input: unknown; info?: unknown }) => (event.info ? undefined : renamedTool(event.tool)) ?? refusalFor(event.tool, event.input, ctx.location.directory)
    const toolTracking = await Promise.all([
      ctx.tool.hook("execute.before", (event) => {
        void ownerOf(sessionInfo, event.sessionID)
          .then(({ sessionID, subagent }) => {
            recorder.sign(sessionID)
            if (!subagent) return
            rememberSubagent({ ...subagent, main: sessionID })
            signSubagent(subagent.sessionID)
          })
          .catch(() => undefined)
        // A refused call gets no execute.after.
        if (refusalOf(event)) return
        tracker.begin(event.id, event.sessionID, event.tool)
      }),
      ctx.tool.hook("execute.after", (event) => {
        tracker.end(event.id)
        if (inToolCall(event.sessionID)) return
        setTimeout(() => {
          if (inToolCall(event.sessionID)) return
          queue.retry()
          void redeliver()
        }, 500).unref?.()
      }),
    ]).catch(() => [])

    // An answer goes through the queue's batching, so it is one prompt with any command results that finish with it.
    // Answers that went out, or were acted on, and are not yet stored as delivered.
    const out = globalState(`answers-out:${projectID}`, () => new Set<string>())
    const markOut = async (id: string) => {
      out.add(id)
      await questions.markDelivered(id)
      out.delete(id)
      notify()
    }
    const deliver = async (id: string) => {
      const question = await questions.get(id)
      if (!question || question.delivered) return
      if (out.has(id)) return markOut(id)
      if (await resume.question(question.id, question.status === "answered" ? question.answer! : undefined)) return markOut(id)
      // The answer to a goal's question, or to one about fix rounds, is the board's to act on.
      const fixes = await automationStore.answered(question)
      if (fixes) automation?.kick()
      if (fixes || (await goals.answered(question))) return markOut(id)
      queue.deliverLater({
        id: `question:${question.id}`,
        projectID,
        sessionID: question.sessionID,
        text: wakeText(question),
        done: () => markOut(id),
      })
    }
    // What fails stays undelivered, and the next round tries it again.
    const failed = (error: unknown) => console.error("the-board: an answer could not be delivered:", error instanceof Error ? error.message : error)
    const redeliver = async () => {
      const waiting = await questions.undelivered().catch((error) => (failed(error), []))
      for (const question of waiting) await deliver(question.id).catch(failed)
    }
    void redeliver()
    const retry = setInterval(() => void redeliver(), 30_000)
    retry.unref?.()

    // Reminders ride on a wake-up: the agent is about to start a turn anyway, so one prompt carries the news and what
    // it should do about the roadmap. A task is raised again only after another stale period.
    const STALE_TASK_MS = 4 * 60 * 60 * 1000
    const reminded = new Map<string, number>()
    const reminders = async (sessionID: string) => {
      const now = Date.now()
      // The board keeps the tasks of goals itself.
      const kept = new Set((await goalDeps.goals.list()).flatMap((goal) => goal.steps.map((step) => step.taskID)))
      const stale = staleTasks(await tasks.list(), sessionID, now, STALE_TASK_MS).filter((t) => !kept.has(t.id) && now - (reminded.get(t.id) ?? 0) > STALE_TASK_MS)
      return { text: roadmapReminder(stale, now), mark: () => stale.forEach((t) => reminded.set(t.id, now)) }
    }

    // While the human waits for a reply in a session, only what cannot wait goes there (see asked.ts).
    const asked = askedStore()
    const waitingSince = async (sessionID: string) => asked.since(sessionID, (await sessionInfo(sessionID))?.time)

    const wake: Wake = async (sessionID, message, about) => {
      // A quiet note starts no turn, so a running tool call is no reason to wait with it.
      const quiet = about?.quiet === true
      if (quiet && (await sessionInfo(sessionID))?.time?.archived) return
      if (!quiet && inToolCall(sessionID)) {
        // A tool call whose end event never came (the turn was interrupted, or the tool failed in a way that skipped the hook) would keep a
        // session unreachable for ten minutes. OpenCode knows better: when it says the turn has ended, no tool is running.
        const time = ((await ctx.session.get({ sessionID }).catch(() => undefined)) as { time?: SessionTimes } | undefined)?.time
        if (!turnEnded(time) || tracker.clear(sessionID) === 0) throw new Error("the session is still in a tool call")
      }
      // A reminder about the roadmap is routine news too.
      const none = { text: undefined, mark: () => {} }
      const reminder = !quiet && (await waitingSince(sessionID)) === undefined ? await reminders(sessionID).catch(() => none) : none
      const news = {
        sessionID,
        // The output of a queued command is in here.
        text: accounts.redact(reminder.text ? `${message}\n\n---\n\n${reminder.text}` : message),
        metadata: { source: "the-board", kind: "wake", ...(about?.human ? { human: true } : {}) },
        delivery: "steer" as const,
        resume: !quiet,
      }
      // Before it arrives: a review counts only what is noted here.
      if (about?.own) await actionStore.sending(sessionID, news.text)
      // Synthetic, so that the chat does not show it as words of the human. An older OpenCode only takes prompts.
      // The chat opens the text only of what it takes for a background command; of anything else it shows the description alone,
      // which is enough for an answer that fits in it.
      const { label, failed, whole } = describeMessage(news.text)
      const look = whole ? {} : { source: "shell", from: "the-board", ...(failed ? { state: "error" } : {}) }
      if (typeof ctx.session.synthetic === "function") await ctx.session.synthetic({ ...news, description: label, metadata: { ...news.metadata, ...look } })
      else await ctx.session.prompt(news)
      reminder.mark()
    }
    wake.waitingSince = waitingSince
    const detach = queue.attach(projectID, wake)

    // The human's messages: they resume paused commands, and hold routine news until their turn has ended.
    const userActive = new AbortController()
    void (async () => {
      try {
        const types = ["session.inbox.enqueued", "session.inbox.delivered", "session.inbox.cancelled", "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted", "session.shell.started", "session.skill.activated", "session.instructions.updated", "session.archived", "session.deleted"] as const
        for await (const event of ctx.event.subscribe({ types: [...types], signal: userActive.signal })) {
          const { sessionID, inboxID, item, delta } = (event as { data: { sessionID: string; inboxID: string; delta?: Record<string, unknown>; item?: { type?: string; payload?: { text?: string; metadata?: { source?: unknown; human?: unknown } } } } }).data
          // What reaches a reviewer is weighed as it arrives: a compaction would take it from the context before the result is in.
          const heard = (message: Heard) => void actions?.heard(sessionID, message).catch(() => undefined)
          if (event.type === "session.shell.started") heard({ type: "shell" })
          else if (event.type === "session.skill.activated") heard({ type: "skill" })
          else if (event.type === "session.instructions.updated") heard({ type: "system", metadata: { instructionSources: Object.keys(delta ?? {}) } })
          else if (event.type === "session.inbox.enqueued") {
            if (item?.type === "user" || item?.type === "synthetic") heard({ type: item.type, ...item.payload })
            const own = item?.payload?.metadata?.source === "the-board"
            if (item?.type === "user" && !own) queue.activity()
            // The board's own messages are synthetic, or marked as the board's; `human` marks the human's words it held for a restart.
            if ((item?.type === "user" && !own) || item?.payload?.metadata?.human === true) {
              asked.sent(sessionID, inboxID)
              void resume.wrote(sessionID).catch(() => undefined)
            }
          } else if (event.type === "session.inbox.delivered" || event.type === "session.inbox.cancelled") asked.taken(sessionID, inboxID)
          else if (event.type === "session.archived" || event.type === "session.deleted") void resume.gone(sessionID).catch(() => undefined)
          else if (asked.ended(sessionID)) queue.retry()
        }
      } catch {}
    })()

    // An agent that waits for its subagents, or for an agent it started, has not stopped: what they report wakes it.
    const waitsForOthers = async (sessionID: string) => {
      if (resume.holds(sessionID) || (await hasHelp(sessionID, sessionInfo, (id) => queue.willWake(id)))) return true
      for (const [child, by] of Object.entries(await dispatches.reporting()))
        if (by === sessionID && (queue.willWake(child) || resume.holds(child) || activity((await sessionInfo(child))?.time, Date.now()).busy)) return true
      return false
    }

    // The copies agents worked in are removed when they are over. One project's instances share the turn.
    const sweeping = globalState(`copy-sweep:${projectID}`, () => new Serial(10 * 60_000))
    const sweep = () =>
      void sweeping
        .run(() =>
          sweepCopies({
            agentRoles,
            names: () => names.all(),
            session: async (sessionID) => {
              try {
                const info = (await ctx.session.get({ sessionID })) as { time?: SessionTimes; location?: { directory: string } }
                return { time: info.time, directory: info.location?.directory }
              } catch (error) {
                return notFound(error) ? null : undefined
              }
            },
            waiting: async (sessionID) =>
              queue.willWake(sessionID) ||
              (await waitsForOthers(sessionID)) ||
              (await questions.list()).some((q) => q.sessionID === sessionID && q.status === "pending") ||
              (await store.list()).some((entry) => entry.sessionID === sessionID),
            jobFolders: () => queue.snapshot(projectID).jobs.map((job) => job.cwd),
          }),
        )
        .catch(() => undefined)
    const sweepSoon = setTimeout(sweep, 60_000)
    const sweeper = setInterval(sweep, 10 * 60_000)
    sweepSoon.unref?.()
    sweeper.unref?.()

    // An agent that another agent started reports to it by itself when it stops. The wait lets a message that is on its way start
    // the next turn first, and an agent whose own command is still to finish has not stopped: its result wakes it.
    const STOP_SETTLE_MS = 2_000
    const reportStop = async (stop: Stop) => {
      const by = (await dispatches.reporting())[stop.sessionID]
      if (!by || !firstSight(stop.id)) return
      await new Promise<void>((resolve) => void setTimeout(resolve, STOP_SETTLE_MS).unref?.())
      // null: the session was deleted, which interrupts it first. Nothing else will ever tell the one that started it.
      const session = (await ctx.session.get({ sessionID: stop.sessionID }).catch((error) => (notFound(error) ? null : undefined))) as { time?: SessionTimes } | null | undefined
      const deleted = session === null
      if (!deleted && !turnEnded(session?.time)) return
      if (!deleted && stop.how === "finished" && (queue.willWake(stop.sessionID) || (await waitsForOthers(stop.sessionID)))) return
      const name = (await names.all())[stop.sessionID]
      if (!name || !(await sessionInfo(by))) return
      queue.deliver({
        id: `stop:${stop.id}`,
        projectID,
        sessionID: by,
        routine: !deleted && stop.how === "finished",
        text: formatStop({
          name,
          stop,
          deleted,
          reply: await reply(stop.sessionID, session?.time?.busy).catch(() => undefined),
          agent: (await agents()).find((a) => a.sessionID === stop.sessionID),
          questions: (await questions.list()).filter((q) => q.sessionID === stop.sessionID && q.status === "pending").map((q) => q.question),
        }),
      })
    }
    // An agent working on an issue or pull request that ends its turn without what it was started for is shown as such.
    const actionStopped = async (stop: Stop) => {
      await new Promise<void>((resolve) => void setTimeout(resolve, STOP_SETTLE_MS).unref?.())
      const session = (await ctx.session.get({ sessionID: stop.sessionID }).catch(() => undefined)) as { time?: SessionTimes } | undefined
      if (session && !turnEnded(session.time)) return
      await actions?.stopped(stop)
    }
    // What is told of a stop. A failed turn that the board continues has not stopped yet.
    const stoppedFor = (stop: Stop, reason?: string) => {
      void reportStop(stop).catch(() => undefined)
      void goalRunner.stopped(stop, reason).catch(() => undefined)
      void actionStopped(stop).catch(() => undefined)
    }
    const leaveResume = await resume.attach({
      projectID,
      directory: ctx.location.directory,
      storage: ctx.storage,
      enabled: () => settings.get().autoResume === true,
      holding: () => restart.holding,
      standby: () => queue.standby,
      session: async (sessionID) => {
        try {
          const info = (await ctx.session.get({ sessionID })) as { time?: SessionTimes; outcome?: string }
          return { time: endCut(info.time ?? {}), outcome: info.outcome }
        } catch (error) {
          return notFound(error) ? null : undefined
        }
      },
      who: async (sessionID) => {
        const info = await sessionInfo(sessionID)
        if (!info) return undefined
        const { sessionID: root, subagent } = await ownerOf(sessionInfo, sessionID)
        const agent = (await names.all())[root]
        if (!agent) return undefined
        return subagent ? { agent, root, subagent: subagent.title, parent: info.parentID! } : { agent, root }
      },
      model: async (sessionID) => {
        const model = (await sessionInfo(sessionID))?.model
        return model && { provider: model.providerID, model: model.id }
      },
      listed: async (provider, model) => {
        const found = await ctx.model.list().catch(() => undefined)
        return !!found?.data.some((item) => item.providerID === provider && item.id === model && item.enabled !== false)
      },
      may: async (sessionID, root) => {
        const member = await goalDeps.goals.memberOf(root)
        if (member) {
          if (member.role === "former" || member.goal.status === "done" || member.goal.status === "cancelled") return "drop"
          if (member.goal.status === "paused") return "wait"
        }
        // Also when a command or a subagent of it wakes it later.
        if (await actions?.spent(root)) return "spent"
        if (!(await dispatches.all())[sessionID]) return "go"
        return (await atWork(goalDeps)).length >= maxAgents() ? "wait" : "go"
      },
      send: async (sessionID, text, quiet) => {
        if (!quiet) return wake(sessionID, text, { own: true, human: false })
        const note = accounts.redact(text)
        await actionStore.sending(sessionID, note)
        if (typeof ctx.session.synthetic === "function")
          await ctx.session.synthetic({ sessionID, text: note, description: describeMessage(note).label, metadata: { source: "the-board", kind: "wake" }, delivery: "steer", resume: false })
      },
      record: async (sessionID, agent, text, tone) => {
        await activityLog.record({ at: Date.now(), agent, kind: "agent", text: accounts.redact(text).slice(0, 200), ...(tone ? { tone } : {}), session: sessionID })
        notify()
      },
      ask: async (sessionID, question, context, options) => {
        const asked = await questions.ask({ sessionID, agent: (await names.all())[sessionID] ?? null, branch: null, question, context: accounts.redact(context), options })
        notify()
        return asked.id
      },
      close: async (id) => {
        await questions.close(id, { status: "dismissed" })
        await questions.markDelivered(id)
        notify()
      },
      left: (stop) => stoppedFor(stop),
      changed: notify,
    })
    const modelAsked = await ctx.session.hook("context", (event) => {
      if (event.model) resume.request(event.sessionID, event.model.providerID, event.model.id)
    })
    // A subagent or a started agent that begins or ends a turn changes what another session waits for, and a session
    // with a pill shows other things during its own turn.
    const concernsOthers = async (sessionID: string) => {
      const { sessionID: main, subagent } = await ownerOf(sessionInfo, sessionID)
      // Known from its first turn on, not only from its first tool call.
      if (subagent) rememberSubagent({ ...subagent, main })
      if (subagent || pilled.has(sessionID) || (await dispatches.reporting())[sessionID]) changed()
    }
    void (async () => {
      try {
        const types = ["session.execution.started", "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted", "session.step.ended"] as const
        for await (const event of ctx.event.subscribe({ types: [...types], signal: userActive.signal })) {
          const { sessionID, reason, error } = (event as { data: { sessionID: string; reason?: string; error?: ModelError } }).data
          const { created } = event as { created?: number }
          if (event.type === "session.execution.started") {
            restart.turnStarted(sessionID)
            void resume.started(sessionID).catch(() => undefined)
          }
          if (event.type === "session.step.ended") void resume.answered(sessionID, created).catch(() => undefined)
          const stop = readStop(event)
          if (stop || event.type === "session.execution.started") void concernsOthers(sessionID).catch(() => undefined)
          if (!stop) continue
          if (stop.how === "finished") void resume.answered(sessionID, created).catch(() => undefined)
          if (stop.how === "interrupted") void resume.interrupted(sessionID, reason).catch(() => undefined)
          const taken = stop.how === "failed" && error ? resume.failed(projectID, stop, error).catch(() => false) : Promise.resolve(false)
          void taken.then((taken) => {
            if (taken) return
            void recorder.stopped(stop).catch(() => undefined)
            stoppedFor(stop, reason)
          })
        }
      } catch {}
    })()

    const ended = (url: string, how: "MERGED" | "CLOSED") => {
      recorder.prEnded(url, how)
      if (how === "CLOSED") void actions?.closed(url).catch(() => undefined)
    }
    const syncPr = createSyncPr({ store, tasks, notify, forge, ended, opened: async (url, task) => actions?.opened(url, task) })
    // Every PR on the board is watched until it is merged or closed (see pr-watchers.ts). What happens to it is delivered
    // through the queue, which merges everything for one session into one prompt.
    const snapshots = new SnapshotStore(ctx.storage, `pr-snapshots/${projectID}`)
    const outsider = createOutsiders({ mayWrite: (ref, login) => mayWrite(forge, ref, login), request: reviewRequest })
    const prWatchers = new PrWatchers({
      forge,
      entries: () => store.list(),
      snapshots,
      deliver: (item) => queue.deliver({ ...item, projectID }),
      sync: (url, sessionID, opts) => syncPr(url, sessionID, { ...opts, optional: true }),
      notify,
      outsider,
    })
    // Jobs of the old design, restored from the queue's state file: the PR watcher has taken over, so they just stop.
    queue.stopTagged(projectID, (tag) => tag.kind === "pr-watch")
    prWatchers.start()

    const rawGuards = await Promise.all([
      ctx.tool.hook("execute.before", (event) => {
        const refusal = refusalOf(event)
        if (!refusal) return
        // A refused call gets no execute.after.
        tracker.end(event.id)
        throw new Error(refusal)
      }),
      // A saved token that a tool reads all the same, such as a search of the folders above its file, does not reach the model.
      ctx.tool.hook("execute.after", (event) => {
        if (event.status === "completed") event.result = accounts.redact(event.result)
      }),
      ctx.shell.hook("create.before", (event) => {
        if (checksOut(event.command)) throw new Error(CHECKOUT_MESSAGE)
        if (asksBoard(event.command)) throw new Error(ASKS_MESSAGE)
        if (rawPrCommand(event.command)) throw new Error(RAW_PR_MESSAGE)
        if (rawIssueCommand(event.command)) throw new Error(RAW_ISSUE_MESSAGE)
        if (readsToken(event.command)) throw new Error(TOKEN_MESSAGE)
        const persons = personsCall(event.command)
        if (persons) throw new Error(persons)
      }),
    ])

    const within = <T,>(ms: number, work: Promise<T>) =>
      Promise.race([work, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms).unref?.())])

    // The roadmap is never injected into the request. It used to be, and every change to it cost a
    // full prompt-cache rewrite of the whole conversation (see token-burn). The agent calls
    // board_task_list when it needs the roadmap instead.
    //
    // The rules are injected from AGENTS.md, unless OpenCode already loaded that file as a project
    // instruction (which it does when the project is this plugin's own repository).
    const rules =
      options.context === false
        ? undefined
        : await ctx.session.hook("context", (event) => {
            if (event.system.some((part) => part.text.includes(AGENTS_MARKER))) return
            event.system.push({ type: "text", text: AGENTS })
          })

    // The human's standing wishes, for every agent and subagent. Read with every request, so a change reaches running ones.
    const wishRules = await ctx.session.hook("context", (event) => {
      try {
        const text = wishText(wishes.list(wishScope))
        if (text) event.system.push({ type: "text", text })
      } catch {
        // A list that cannot be read is reported on the board's settings page, not by failing every request.
      }
    })

    // With every request, and not in the first prompt, so that a summary of a long session does not lose it.
    const roleRules = await ctx.session.hook("context", async (event) => {
      const role = await agentRoles.get(event.sessionID)
      if (role) event.system.push({ type: "text", text: roleText(role) })
    })

    const sessionExists = async (sessionID: string) => {
      try {
        await ctx.session.get({ sessionID })
        return true
      } catch (error) {
        return !notFound(error)
      }
    }
    const titleOf = async (sessionID: string) => markedName(await names.assign(sessionID, sessionExists), await roleShown(sessionID))
    const named = new Set<string>()
    const naming = await ctx.session
      .hook("context", (event) => {
        if (named.has(event.sessionID)) return
        named.add(event.sessionID)
        void (async () => {
          const info = (await sessionInfo(event.sessionID)) as { title?: string; parentID?: string } | undefined
          if (!info) return
          if (info.parentID) {
            const { sessionID: main, subagent } = await ownerOf(sessionInfo, event.sessionID)
            if (subagent) rememberSubagent({ ...subagent, main })
            return
          }
          const title = await titleOf(event.sessionID)
          if (info.title !== title) await ctx.session.update({ sessionID: event.sessionID, title })
        })().catch(() => named.delete(event.sessionID))
      })
      .catch(() => undefined)

    const keepName = await ctx.session
      .hook("title", async (event) => {
        try {
          const title = await within(2000, (async () => {
            const info = (await sessionInfo(event.sessionID)) as { parentID?: string } | undefined
            if (!info || info.parentID) return undefined
            return titleOf(event.sessionID)
          })())
          if (title) event.result = title
        } catch {}
      })
      .catch(() => undefined)

    const services: Services = { ctx, forge, outsider, options, reviewRequest, projectID, queue, store, questions, tasks, names, dispatches, roles, agentRoles, maxAgents, agents, reply, envFile, notify, owner: (sessionID) => ownerOf(sessionInfo, sessionID), sessionInfo, wishes, wishScope, reviewing }
    actions = createActions({
      store: actionStore,
      services,
      directory: startsIn,
      waits: waitsForOthers,
      record: (item) => activityLog.record(item),
      holding: () => restart.holding,
      halt: (sessionID) => resume.gone(sessionID),
      madeWith,
      spend: async (sessionID) => (await usage.answer(undefined)).data!.agents[sessionID]?.cost ?? 0,
    })
    automation = new Automation(
      {
        store: automationStore,
        actions: () => actions!,
        forge,
        entries: () => store.list(),
        ask: async (sessionID, question, context, choices) => {
          const waiting = (await questions.list()).find((item) => item.status === "pending" && item.sessionID === sessionID && item.question === question)
          if (waiting) return waiting.id
          const asked = await questions.ask({ sessionID, agent: (await names.all())[sessionID] ?? null, branch: null, question, context, options: choices })
          notify()
          return asked.id
        },
        full: async () => (await atWork(services)).length >= maxAgents(),
        holding: () => restart.holding,
        standby: () => queue.standby,
        record: (item) => activityLog.record(item),
        changed: notify,
        merged: async (url) => {
          const entry = (await store.list()).find((item) => sameURL(item.url, url))
          if (entry) await merged(entry, { entries: () => store.list(), board: () => ({ watchers: prWatchers, syncPr }) })
        },
        settleMs: options.autoSettleMs,
        pollMs: options.autoPollMs,
      },
      ruleScope,
    )
    automation.start()
    const limits = setInterval(() => void actions?.watch().catch(() => undefined), options.auditTickMs ?? 20_000)
    limits.unref?.()
    // What an agent's tool call writes on a git host says what it was made with.
    const signing = (editor: Editor) =>
      ({
        add: (tool: Parameters<Editor["add"]>[0]) =>
          editor.add({
            ...tool,
            execute: (input: unknown, context: { sessionID: string }) =>
              writing.run(
                {
                  on: madeWith,
                  model: async () => (await sessionInfo(context.sessionID))?.model?.id,
                  closes: async () => actions?.closes((await services.owner(context.sessionID)).sessionID),
                },
                () => (tool as { execute: (input: unknown, context: unknown) => unknown }).execute(input, context),
              ),
          } as Parameters<Editor["add"]>[0]),
      }) as Editor
    await ctx.tool.transform((given) => {
      const editor = signing(given)
      registerIssueTools(editor, services, actions!)
      registerTaskTools(editor, services)
      registerPrTools(editor, services, syncPr, prWatchers)
      registerAskTool(editor, services)
      registerQueueTools(editor, services)
      registerAgentTools(editor, services)
      registerDispatchTool(editor, services)
      registerStatusTool(editor, services)
      registerGoalTools(editor, services, goals)
    })
    // What a restart or a missed event left behind is picked up now.
    goalRunner.poke()

    // Rules start agents on new issues, failing CI and at set times. They are the human's: agents get no tool for them.
    const ruleBook = new RuleStore(ctx.storage, `rules/${ruleScope}`)
    const ruleEngine = new RuleEngine(
      {
        store: ruleBook,
        source: readHost,
        start: ruleStarter(services, { store: ruleBook, directory: folder, holding: () => restart.holding, record: (item) => activityLog.record(item), act: (request) => actions!.start(request) }),
        note: (text) => activityLog.record({ at: Date.now(), agent: null, kind: "agent", tone: "warning", text: text.slice(0, 200) }),
        pin: async (on, number) => {
          const item = await (await actions!.repository()).read(on, number)
          return { ...(item.head ? { head: item.head } : {}), ...(item.updatedAt ? { updated: item.updatedAt } : {}) }
        },
        standby: () => queue.standby,
        changed: notify,
      },
      ruleScope,
    )
    ruleEngine.start()

    // The web board, on the port this server already listens on (see web/serve-hook.ts). `web: false` turns it off.
    const boardRoute = options.web === false ? undefined : installBoardRoute({ dir: fileURLToPath(new URL("../web/", import.meta.url)) })

    return () => {
      boardRoute?.dispose()
      clearInterval(retry)
      clearTimeout(wakeSoon)
      clearTimeout(sweepSoon)
      clearInterval(sweeper)
      clearInterval(limits)
      prWatchers.stop()
      goalRunner.dispose()
      ruleEngine.stop()
      automation.stop()
      recorder.dispose()
      usage.stop()
      userActive.abort()
      void guarding.dispose()
      for (const guard of rawGuards) void guard.dispose()
      for (const hook of holding) void hook.dispose()
      void rules?.dispose()
      void roleRules.dispose()
      void wishRules.dispose()
      for (const hook of toolTracking) void hook.dispose()
      void naming?.dispose()
      void keepName?.dispose()
      void modelAsked.dispose()
      queue.listeners.delete(notify)
      leaveResume()
      leaveRestart()
      leaveUpdate()
      stopAccounts()
      detach()
      void registration.dispose()
    }
  },
})
