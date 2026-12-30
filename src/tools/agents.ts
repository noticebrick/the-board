import { existsSync } from "node:fs"
import { isAbsolute } from "node:path"
import { findAgent, formatDispatch, inheritModel, formatMessage, MAX_MESSAGE_CHARS, MessageLimiter, type ModelRef } from "../agent-messages.js"
import { formatStatus } from "../dispatches.js"
import { globalState } from "../json-store.js"
import { findSubagent, formatTeamMessage, listSubagents, workingSubagents } from "../subagents.js"
import { agentName, text, type Editor, type PluginContext, type Services } from "./context.js"

// Kept outside the registration, which OpenCode runs again whenever it rebuilds the tool list.
const limiters = (projectID: string) =>
  globalState(`message-limits:${projectID}`, () => ({ send: new MessageLimiter(), dispatch: new MessageLimiter(3, 10 * 60 * 1000) }))

export const requireFolder = (directory: string) => {
  if (!isAbsolute(directory) || !existsSync(directory)) throw new Error(`There is no folder "${directory}".`)
}

/** A new session in a folder of this project. In another project the agent is on another board, which never reports back here. */
export async function createSession(ctx: PluginContext, projectID: string, directory: string, model?: ModelRef) {
  requireFolder(directory)
  const created = (await ctx.session.create({ location: { directory }, ...(model ? { model } : {}) } as Parameters<typeof ctx.session.create>[0])) as { id?: string; projectID?: string }
  if (!created?.id) throw new Error("OpenCode did not return the new session.")
  if (created.projectID && created.projectID !== projectID) {
    await ctx.session.remove({ sessionID: created.id } as Parameters<typeof ctx.session.remove>[0]).catch(() => undefined)
    throw new Error(`"${directory}" belongs to another project: an agent there has to be started from that project.`)
  }
  return created.id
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
    return text(`Sent to ${who}. ${subagent ? "Go on with your work: an answer reaches you while you are still working, and your final reply goes to your main agent as always." : "It reads the message during its current turn."}`)
  }

  editor.add({
    name: "agent_send",
    options: { codemode: false },
    description: [
      "Send a message to another agent of this project, by its name (task_list shows the names, and your own). It returns at once:",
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
        to: { type: "string", description: "Name of the agent, as task_list shows it (for example Alma); \"main\" for a subagent's main agent; or the title or session ID of a working subagent." },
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
      const recipient = await sessionInfo(target).catch(() => undefined)
      if (!recipient) throw new Error(`${all[target]}'s session no longer exists.`)
      if (recipient.time?.archived) throw new Error(`${all[target]} is archived, and a message would wake it. It can be reached again once the human unarchives it.`)
      const wait = limiter.take(context.sessionID, target)
      if (wait > 0) throw new Error(`You have sent ${all[target]} several messages already. Wait for its answer; you can send again in ${wait}s.`)
      queue.deliver({ id: `agent:${context.sessionID}:${target}:${Date.now()}:${++counter}`, projectID, sessionID: target, text: formatMessage(from, message) })
      return text(`Sent to ${all[target]}. It arrives as a new prompt and ${all[target]} answers the same way: end your turn instead of waiting.`)
    },
  })
}

export function registerDispatchTool(editor: Editor, services: Services) {
  const { ctx, queue, projectID, names, dispatches, sessionInfo } = services
  // A started agent can start more: this keeps a mistake from becoming a flood.
  const limiter = limiters(projectID).dispatch
  let counter = 0

  editor.add({
    name: "agent_dispatch",
    options: { codemode: false },
    description: [
      "Start a new agent on this project with a task, and return its name at once. The new agent is a normal agent of its own: it gets a name,",
      "uses the same model as you,",
      "appears on the board, and works in its own session, in parallel with you. It starts from nothing, so write the task so it can be done with no other context.",
      "When it stops, the board sends you its last reply as a new prompt: end your turn instead of waiting for it. To look in on it before that, call agent_status.",
      "NEVER use this unless the human has explicitly asked you to start another agent, or your own task says to. Doing the work yourself, or with a subagent, is the default.",
      "Each new agent costs the human model quota and queue capacity. You may start a few agents in ten minutes, and no more.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: `What the new agent must do, written to stand alone. At most ${MAX_MESSAGE_CHARS} characters.` },
        directory: { type: "string", description: "Absolute directory the new agent works in. Defaults to your own session's directory." },
      },
      required: ["task"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { task: string; directory?: string }
      const task = (args.task ?? "").trim()
      if (!task) throw new Error("The task is empty.")
      if (task.length > MAX_MESSAGE_CHARS) throw new Error(`The task is ${task.length} characters; the limit is ${MAX_MESSAGE_CHARS}. Shorten it, or put the details in a file and name it.`)
      const from = await agentName(services, context.sessionID)
      if (!from) throw new Error("A subagent cannot start agents. Return what it found to the agent that started it.")
      const session = await sessionInfo(context.sessionID)
      const directory = args.directory?.trim() || session?.directory || ctx.location.directory
      if (!isAbsolute(directory)) throw new Error(`The directory must be absolute, got "${directory}".`)
      requireFolder(directory)
      const wait = limiter.take(context.sessionID, "dispatch")
      if (wait > 0) throw new Error(`You have started several agents already. Wait for them to report; you can start another in ${wait}s.`)
      // The new agent works on the model the dispatcher works on, variant included.
      const sessionID = await createSession(ctx, projectID, directory, inheritModel(session?.model))
      const name = await names.assign(sessionID, async () => true)
      await ctx.session.update({ sessionID, title: name }).catch(() => undefined)
      await dispatches.add(sessionID, context.sessionID, await names.all())
      queue.deliver({ id: `dispatch:${context.sessionID}:${sessionID}:${++counter}`, projectID, sessionID, text: formatDispatch(from, name, task) })
      return text(`Started ${name} in ${directory}. It begins at once, and its last reply arrives as a new prompt when it stops: end your turn instead of waiting.`)
    },
  })
}

export function registerStatusTool(editor: Editor, services: Services) {
  const { queue, projectID, names, questions, dispatches, agents, reply, owner, sessionInfo } = services

  editor.add({
    name: "agent_status",
    options: { codemode: false },
    description: [
      "Show what the agents of this project are doing: whether each one is working or when it was last active, who started it, its queued and running commands,",
      "its subagents at work, its open tasks and pull requests, and the questions it is waiting for the human to answer.",
      "Pass `agent` to see one agent, with its last reply.",
      "Use it to look in on agents you started with agent_dispatch, or before you message one. Do not poll it: an agent you started reports to you by itself when it stops.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        agent: { type: "string", description: "Name of one agent, as task_list shows it (for example Alma). Default: every agent that was active lately or has something open." },
      },
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const wanted = (input as { agent?: string }).agent?.trim()
      const all = await names.all()
      const target = wanted ? findAgent(all, wanted) : undefined
      if (wanted && !target) throw new Error(`No agent named "${wanted}". Agents: ${Object.values(all).toSorted().join(", ") || "none yet"}.`)
      const [infos, startedBy, asked] = await Promise.all([agents(), dispatches.all(), questions.list()])
      const { jobs } = queue.snapshot(projectID)
      const mine = (await owner(context.sessionID)).sessionID
      const status = async (sessionID: string) =>
        formatStatus(
          {
            name: all[sessionID],
            me: sessionID === mine,
            startedBy: all[startedBy[sessionID]],
            agent: infos.find((a) => a.sessionID === sessionID),
            jobs: jobs.filter((j) => j.sessionID === sessionID),
            subagents: (await workingSubagents(sessionID, sessionInfo)).map((s) => `${s.title} (${s.sessionID})${s.sessionID === context.sessionID ? " (you)" : ""}`),
            questions: asked.filter((q) => q.sessionID === sessionID && q.status === "pending").map((q) => q.question),
          },
          Date.now(),
        )
      if (!target) return text((await Promise.all(infos.map((a) => status(a.sessionID)))).join("\n\n") || "No agent was active lately or has anything open.")
      const said = await reply(target).catch(() => undefined)
      return text(`${await status(target)}\n\nLast reply:\n\n${said ?? "(none)"}`)
    },
  })
}
