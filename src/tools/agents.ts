import { existsSync } from "node:fs"
import { isAbsolute } from "node:path"
import { findAgent, formatDispatch, inheritModel, formatMessage, MAX_MESSAGE_CHARS, MessageLimiter, type ModelRef } from "../agent-messages.js"
import { activity, starterName } from "../agents.js"
import { createCopy, folderIn, headOf, isDirty, removeCopy, type Copy } from "../copies.js"
import { formatStatus } from "../dispatches.js"
import { globalState } from "../json-store.js"
import { dropOutsideLinks } from "../reading.js"
import { markedName } from "../role-marks.js"
import { deniesShell, findRole, permissionsFor, ALONE_RULES, readingRules, requireCopy, type AgentRole, type PermissionRule, type Role } from "../roles.js"
import { Serial } from "../serial.js"
import { findSubagent, formatTeamMessage, hasHelp, listSubagents, workingSubagents } from "../subagents.js"
import { agentName, text, type Editor, type PluginContext, type Services } from "./context.js"

// Kept outside the registration, which OpenCode runs again whenever it rebuilds the tool list.
const limiters = (projectID: string) =>
  globalState(`message-limits:${projectID}`, () => ({ send: new MessageLimiter(), dispatch: new MessageLimiter(3, 10 * 60 * 1000) }))

export const requireFolder = (directory: string) => {
  if (!isAbsolute(directory) || !existsSync(directory)) throw new Error(`There is no folder "${directory}".`)
}

/** A new session in a folder of this project. In another project the agent is on another board, which never reports back here. */
export async function createSession(ctx: PluginContext, projectID: string, directory: string, { model, access, rules, more, asked = directory }: { model?: ModelRef; access?: Role["access"]; rules?: PermissionRule[]; more?: PermissionRule[]; asked?: string } = {}) {
  requireFolder(directory)
  const own = rules ?? (access && permissionsFor(access))
  const permissions = more ? [...(own ?? []), ...more] : own
  const created = (await ctx.session.create({ location: { directory }, ...(model ? { model } : {}), ...(permissions ? { permissions } : {}) } as Parameters<typeof ctx.session.create>[0])) as { id?: string; projectID?: string }
  if (!created?.id) throw new Error("OpenCode did not return the new session.")
  if (created.projectID && created.projectID !== projectID) {
    await ctx.session.remove({ sessionID: created.id } as Parameters<typeof ctx.session.remove>[0]).catch(() => undefined)
    throw new Error(`"${asked}" belongs to another project: an agent there has to be started from that project.`)
  }
  return created.id
}

/**
 * Starting agents takes turns across a project's plugin instances: counting the ones at work, starting the next and recording it
 * with `dispatches.add` happen as one step, so that two starts at the same moment do not both take the last place.
 */
export const startsOf = (projectID: string) => globalState(`agent-starts:${projectID}`, () => new Serial(2 * 60_000))

/** The names of the started agents that are at work, or will be when a command, a subagent or a message of theirs reports. */
export async function atWork({ names, dispatches, queue, sessionInfo }: Pick<Services, "names" | "dispatches" | "queue" | "sessionInfo">) {
  const named = await names.all()
  const working = await Promise.all(
    Object.keys(await dispatches.all()).map(async (id) => {
      const info = named[id] ? await sessionInfo(id) : undefined
      if (!info) return undefined
      const busy = queue.willWake(id) || activity(info.time, Date.now()).busy || (await hasHelp(id, sessionInfo, (other) => queue.willWake(other)))
      return busy ? named[id] : undefined
    }),
  )
  return working.filter((name): name is string => !!name)
}

type Starting = Pick<Services, "ctx" | "projectID" | "names" | "agentRoles">

/**
 * Starts an agent with a role, in a copy of the repository when the role works in one: a new branch at the commit `directory` is on,
 * or for a role that only checks a copy without a branch. With `copy` the caller has made the copy and keeps it: the agent starts
 * in `directory`, a folder inside it. `goal` is the goal it works for. `reading` holds the session to reading and handing in, whatever its role may do.
 * The caller sends the first prompt.
 */
export async function startWithRole({ ctx, projectID, names, agentRoles }: Starting, input: { directory: string; role?: Role; model?: ModelRef; copy?: Copy; goal?: string; at?: string; reading?: boolean; held?: string; alone?: boolean }) {
  const { directory, role, goal, at, reading, held, alone } = input
  requireFolder(directory)
  const id = crypto.randomUUID().slice(0, 8)
  const made = !input.copy && role && (role.access === "full" || role.access === "check") ? await createCopy({ directory, name: id, at, ...(role.access === "full" ? { branch: `board/${id}` } : {}) }) : undefined
  let sessionID: string | undefined
  try {
    const missing = made !== undefined && (await isDirty(directory))
    const folder = made ? await folderIn(made, directory) : directory
    if (made && reading) dropOutsideLinks(made.directory)
    sessionID = await createSession(ctx, projectID, folder, { model: role?.model ?? input.model, access: role?.access, ...(reading ? { rules: readingRules(folder, held) } : alone ? { more: ALONE_RULES } : {}), asked: directory })
    const name = await names.assign(sessionID, async () => true)
    await ctx.session.update({ sessionID, title: markedName(name, role?.name) }).catch(() => undefined)
    const copy = input.copy ?? made
    if (role) {
      const given: AgentRole = {
        name: role.name,
        instructions: role.instructions,
        access: reading ? "plan" : role.access,
        starts: role.starts,
        ...(copy ? { copy: input.copy ? { ...copy, external: true } : copy } : {}),
        ...(goal ? { goal } : {}),
      }
      await agentRoles.set(sessionID, given, await names.all())
    }
    return { sessionID, name, directory: folder, copy, missing }
  } catch (error) {
    // Nothing has run yet: an agent without its role, or a copy nobody works in, would only be in the way.
    if (sessionID) await ctx.session.remove({ sessionID } as Parameters<typeof ctx.session.remove>[0]).catch(() => undefined)
    if (made) await removeCopy(made, { discard: true, branch: true }).catch(() => undefined)
    throw error
  }
}

/**
 * The one way the board starts an agent on its own account, for rules and for actions on issues and pull requests. With `by`
 * the agent counts against the limit and shows what started it; one a person started from the board does not.
 */
export async function launch(services: Starting & Pick<Services, "dispatches">, { by, ...input }: Parameters<typeof startWithRole>[1] & { by?: string }) {
  const started = await startWithRole(services, input)
  if (by) await services.dispatches.add(started.sessionID, by, await services.names.all(), { quiet: true })
  return started
}

export function registerAgentTools(editor: Editor, services: Services) {
  const { queue, projectID, names, sessionInfo, owner } = services
  const limiter = limiters(projectID).send
  let counter = 0

  /** Between a main agent and its subagents. Undefined when `to` names none of them. */
  const sendInTeam = async (sender: string, to: string, message: string) => {
    const { sessionID: main, subagent } = await owner(sender)
    const team = (await workingSubagents(main, sessionInfo)).filter((s) => s.sessionID !== sender)
    const toMain = !!subagent && (to.trim().toLowerCase() === "main" || findAgent(await names.all(), to) === main)
    const found = toMain ? undefined : findSubagent(team, to)
    if (found === "several") throw new Error(`Several subagents are called "${to}". Use the session ID: ${listSubagents(team)}.`)
    if (!toMain && !found) {
      if (!subagent) return undefined
      throw new Error(`A subagent can message its main agent (to: "main") and the other subagents at work for it: ${listSubagents(team) || "none now"}.`)
    }
    const target = found ? found.sessionID : main
    const wait = limiter.take(sender, target)
    if (wait > 0) throw new Error(`You have sent several messages there already. Go on with your work; you can send again in ${wait}s.`)
    queue.deliver({ id: `team:${sender}:${target}:${Date.now()}:${++counter}`, projectID, sessionID: target, text: formatTeamMessage(subagent ?? "main", message) })
    const who = found ? `subagent "${found.title}"` : "your main agent"
    return text(`Sent to ${who}\n${subagent ? "Go on with your work: an answer reaches you while you are still working, and your final reply goes to your main agent as always." : "It reads the message during its current turn."}`)
  }

  editor.add({
    name: "board_agent_send",
    options: { codemode: false },
    description: [
      "Send a message to another agent of this project, by its name (board_task_list shows the names, and your own). It returns at once:",
      "the message reaches the other agent as a new prompt, merged with whatever else wakes it, even after a server restart.",
      "The other agent answers the same way, so the answer arrives later as a new message: end your turn instead of waiting for it, and do not poll.",
      "Use it when you need something from another agent or have something it must know, for example a task of yours that depends on its work.",
      "Do not use it to report to the human (use board_ask) and do not send a message that needs no action.",
      "Write the message so the other agent can act on it with no other context: say what you need and what you already know.",
      "An agent that you message again and again is refused for a while: wait for its answer.",
      "Subagents use it too, while they work: a subagent writes to its main agent with `to: \"main\"`, and to another subagent of the same main agent by its title or session ID;",
      "a main agent reaches its own working subagents the same way.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        to: { type: "string", description: "Name of the agent, as board_task_list shows it (for example Alma); \"main\" for a subagent's main agent; or the title or session ID of a working subagent." },
        message: { type: "string", description: `What to tell it, at most ${MAX_MESSAGE_CHARS} characters.` },
      },
      required: ["to", "message"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { to: string; message: string }
      const message = (args.message ?? "").trim()
      if (!message) throw new Error("The message is empty.")
      if (message.length > MAX_MESSAGE_CHARS) throw new Error(`The message is ${message.length} characters; the limit is ${MAX_MESSAGE_CHARS}. Shorten it, or put the details in a file and name it.`)
      const from = await agentName(services, context.sessionID)
      const all = await names.all()
      const target = findAgent(all, args.to)
      if (!from || !target) {
        const sent = await sendInTeam(context.sessionID, args.to, message)
        if (sent) return sent
      }
      if (!from) throw new Error("This session has no name on the board.")
      if (!target) {
        const team = await workingSubagents(context.sessionID, sessionInfo)
        const others = Object.values(all).filter((name) => name !== from).toSorted()
        throw new Error(`No agent named "${args.to}". ${others.length ? `Agents: ${others.join(", ")}.` : "There is no other agent yet."}${team.length ? ` Your working subagents: ${listSubagents(team)}.` : ""}`)
      }
      if (target === context.sessionID) throw new Error("That is you. Send the message to another agent.")
      // A reviewer judges the change by itself: what it reviews is not argued with it.
      if (await services.reviewing?.(target)) throw new Error(`${all[target]} is reviewing and takes no messages until it has handed in.`)
      const recipient = await sessionInfo(target).catch(() => undefined)
      if (!recipient) throw new Error(`${all[target]}'s session no longer exists.`)
      if (recipient.time?.archived) throw new Error(`${all[target]} is archived, and a message would wake it. It can be reached again once the human unarchives it.`)
      requireCopy(all[target]!, (await services.agentRoles.all())[target]?.copy)
      const wait = limiter.take(context.sessionID, target)
      if (wait > 0) throw new Error(`You have sent ${all[target]} several messages already. Wait for its answer; you can send again in ${wait}s.`)
      queue.deliver({ id: `agent:${context.sessionID}:${target}:${Date.now()}:${++counter}`, projectID, sessionID: target, text: formatMessage(from, message), routine: true })
      return text(`Sent to ${all[target]}\nIt arrives as a new prompt and ${all[target]} answers the same way: end your turn instead of waiting.`)
    },
  })
}

export function registerDispatchTool(editor: Editor, services: Services) {
  const { ctx, queue, projectID, names, dispatches, roles, agentRoles, maxAgents, sessionInfo } = services
  // A started agent can start more: this keeps a mistake from becoming a flood.
  const limiter = limiters(projectID).dispatch
  let counter = 0

  /** Where the agent that checks `wanted`'s work starts, and what it is told about that work. */
  const reviewOf = async (wanted: string, role: Role | undefined, directory: string | undefined) => {
    const all = await names.all()
    const target = findAgent(all, wanted)
    if (!target) throw new Error(`No agent named "${wanted}".`)
    if (role?.access !== "check") throw new Error("`review` goes with a role that checks work, such as Reviewer.")
    if (directory?.trim()) throw new Error("Pass `review` or `directory`, not both.")
    const name = all[target]
    const work = (await agentRoles.all())[target]?.copy
    const session = await sessionInfo(target)
    if (work && !existsSync(work.directory)) throw new Error(`${name}'s copy of the repository has been removed.`)
    if (work?.branch && (await headOf(work.directory)) === work.base) throw new Error(`${name} has committed nothing on its branch yet, so there is nothing to check.`)
    const folder = session?.directory ?? work?.directory
    if (!folder) throw new Error(`${name}'s session no longer exists.`)
    return {
      name,
      directory: folder,
      about: (copy: Copy | undefined) => {
        if (!copy) return [`You check the work of ${name}, in ${folder}.`]
        const head = copy.base.slice(0, 12)
        return [`You check the work of ${name}: your copy is at its last commit, ${head}.${work ? ` Its own commits: git log ${work.base.slice(0, 12)}..${head}` : ""}`]
      },
    }
  }

  /** A file of roles that cannot be read is reported when a role is asked for, not here, where it would take every tool along. */
  const known = () => {
    try {
      return roles.list().filter((role) => !role.hidden)
    } catch {
      return []
    }
  }
  const does = { lead: "leads, and may do anything in the project itself", full: "edits, in its own copy", check: "runs checks and edits nothing", plan: "reads and plans" }

  editor.add({
    name: "board_agent_dispatch",
    options: { codemode: false },
    description: [
      "Start a new agent on this project with a task, and return its name at once. The new agent is a normal agent of its own: it gets a name,",
      "uses the same model as you,",
      "appears on the board, and works in its own session, in parallel with you. It starts from nothing, so write the task so it can be done with no other context.",
      "When it stops, the board sends you its last reply as a new prompt: end your turn instead of waiting for it. To look in on it before that, call board_agent_status.",
      "With `role` it gets that role's instructions and limits. A role that edits works in a copy of the repository of its own, on a new branch from the last commit of `directory`;",
      "a role that only checks gets a throwaway copy, and `review` names the agent whose work it checks.",
      "NEVER use this unless the human has explicitly asked you to start another agent, or your own role or task says to. Doing the work yourself, or with a subagent, is the default.",
      "Each new agent costs the human model quota and queue capacity, so only a few may be at work at once.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: `What the new agent must do, written to stand alone. At most ${MAX_MESSAGE_CHARS} characters.` },
        directory: { type: "string", description: "Absolute directory the new agent works in, or starts its copy from. Defaults to your own session's directory." },
        role: { type: "string", description: `Name of its role. ${known().map((role) => `${role.name}: ${does[role.access]}`).join("; ")}.` },
        review: { type: "string", description: "Name of the agent whose committed work the new one checks, with a role that checks, such as Reviewer. Its copy starts at that work. Leave out `directory`." },
      },
      required: ["task"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { task: string; directory?: string; role?: string; review?: string }
      const task = (args.task ?? "").trim()
      if (!task) throw new Error("The task is empty.")
      if (task.length > MAX_MESSAGE_CHARS) throw new Error(`The task is ${task.length} characters; the limit is ${MAX_MESSAGE_CHARS}. Shorten it, or put the details in a file and name it.`)
      const from = await agentName(services, context.sessionID)
      if (!from) throw new Error("A subagent cannot start agents. Return what it found to the agent that started it.")
      const mine = await agentRoles.get(context.sessionID)
      if (mine && !mine.starts) throw new Error(`As ${mine.name} you do not start agents. Say in your last reply what someone else has to do.`)
      const role = args.role?.trim() ? findRole(roles.list(), args.role) : undefined
      const review = args.review?.trim() ? await reviewOf(args.review, role, args.directory) : undefined
      const session = await sessionInfo(context.sessionID)
      // One without a role, or with one that leads, has no limits, so an agent that has them itself cannot start it.
      const held = deniesShell(session?.permissions)
      const limited = (!!mine && mine.access !== "lead") || held
      if (role?.access === "lead" && limited) throw new Error(`You have limits that ${role.name} does not have, so you cannot start one.`)
      if (!role && limited) throw new Error(`Pass \`role\`. Roles: ${known().map(({ name }) => name).join(", ")}.`)
      // Kept from commands, it gets none run by starting an agent either. A role that starts agents was made by a person for that.
      if (role && held && !mine?.starts && (role.access !== "plan" || role.starts))
        throw new Error(`This session may not run commands, so it cannot start a ${role.name}, which may run them or start an agent that does. Say in your last reply what someone else has to do.`)
      const directory = review?.directory ?? (args.directory?.trim() || session?.directory || ctx.location.directory)
      if (!isAbsolute(directory)) throw new Error(`The directory must be absolute, got "${directory}".`)
      requireFolder(directory)
      return startsOf(projectID).run(async () => {
        const working = await atWork(services)
        if (working.length >= maxAgents()) throw new Error(`${working.length} started agents are at work (${working.join(", ")}), and the human allows ${maxAgents()} at once. End your turn: the next report wakes you, and then there is room.`)
        // A role that starts agents was made for it, and the limit above holds it back.
        const wait = mine?.starts ? 0 : limiter.take(context.sessionID, "dispatch")
        if (wait > 0) throw new Error(`You have started several agents already. Wait for them to report; you can start another in ${wait}s.`)
        // The new agent works on the model the dispatcher works on, variant included, unless its role names one.
        const started = await startWithRole(services, { directory, role, model: inheritModel(session?.model) })
        const { sessionID, name, copy } = started
        await dispatches.add(sessionID, context.sessionID, await names.all())
        queue.deliver({ id: `dispatch:${context.sessionID}:${sessionID}:${++counter}`, projectID, sessionID, text: formatDispatch(from, name, task, { about: review?.about(copy), starts: role?.starts }) })
        const where = copy ? `${started.directory}${copy.branch ? ` on the branch ${copy.branch}` : ""}` : started.directory
        const notes = [
          ...(started.missing ? [`${review ? `${review.name}'s folder` : "The folder"} has changes that are not committed: they are not in the copy.`] : []),
          ...(role && (role.access === "full" || role.access === "check") && !copy
            ? [role.access === "full" ? "There is no git commit to copy, so it works in the folder itself: do not let two agents edit there at once." : "There is no git commit to copy, so it checks the folder itself."]
            : []),
        ]
        return text([`Started: ${name}${role ? `, ${role.name}` : ""}`, `It works in ${where}. It begins at once, and its last reply arrives as a new prompt when it stops: end your turn instead of waiting.`, ...notes].join("\n"))
      })
    },
  })
}

export function registerStatusTool(editor: Editor, services: Services) {
  const { queue, projectID, names, questions, dispatches, agentRoles, agents, reply, owner, sessionInfo } = services

  editor.add({
    name: "board_agent_status",
    options: { codemode: false },
    description: [
      "Show what the agents of this project are doing: whether each one is working or when it was last active, who started it, its queued and running commands,",
      "its subagents at work, its open tasks and pull requests, and the questions it is waiting for the human to answer.",
      "Pass `agent` to see one agent, with its last reply.",
      "Use it to look in on agents you started with board_agent_dispatch, or before you message one. Do not poll it: an agent you started reports to you by itself when it stops.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        agent: { type: "string", description: "Name of one agent, as board_task_list shows it (for example Alma). Default: every agent that was active lately or has something open." },
      },
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const wanted = (input as { agent?: string }).agent?.trim()
      const all = await names.all()
      const target = wanted ? findAgent(all, wanted) : undefined
      if (wanted && !target) throw new Error(`No agent named "${wanted}". Agents: ${Object.values(all).toSorted().join(", ") || "none yet"}.`)
      const [infos, startedBy, asked, given] = await Promise.all([agents(), dispatches.all(), questions.list(), agentRoles.all()])
      const { jobs } = queue.snapshot(projectID)
      const mine = (await owner(context.sessionID)).sessionID
      const status = async (sessionID: string) =>
        formatStatus(
          {
            name: all[sessionID],
            me: sessionID === mine,
            startedBy: starterName(all, startedBy[sessionID]),
            role: given[sessionID]?.name,
            agent: infos.find((a) => a.sessionID === sessionID),
            jobs: jobs.filter((j) => j.sessionID === sessionID),
            subagents: (await workingSubagents(sessionID, sessionInfo)).map((s) => `${s.title} (${s.sessionID})${s.sessionID === context.sessionID ? " (you)" : ""}`),
            questions: asked.filter((q) => q.sessionID === sessionID && q.status === "pending").map((q) => q.question),
          },
          Date.now(),
        )
      if (!target) {
        const all = await Promise.all(infos.map((a) => status(a.sessionID)))
        return text(all.length ? [`Agents: ${all.length}`, ...all].join("\n\n") : "Agents: none was active lately or has anything open")
      }
      const said = await reply(target).catch(() => undefined)
      return text(`${await status(target)}\n\nLast reply:\n\n${said ?? "(none)"}`)
    },
  })
}
