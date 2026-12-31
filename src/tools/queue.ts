import { isAbsolute, resolve } from "node:path"
import { weightNote } from "../advice.js"
import { loopScript, quote, type Weight } from "../queue.js"
import { deniesShell } from "../roles.js"
import { WINDOWS } from "../windows.js"
import { requireCapital, text, type Editor, type Services } from "./context.js"

export function registerQueueTools(editor: Editor, { agentRoles, ctx, queue, projectID, envFile, owner, sessionInfo }: Services) {
  editor.add({
    name: "board_run_queued",
    options: { codemode: false },
    description: [
      "Run a shell command through the host's command queue. Use it, never the shell tool, for tests, builds and any command that takes more than a few seconds or much memory.",
      "It returns a job id at once. The exit code and the end of the output arrive later as a new message, also after a server restart: do not poll or run it again.",
      "Stop a job you no longer need, or that a newer one replaces, with board_queue_cancel.",
      "Processes that never end (dev servers, `tail -f`) do not belong here: use the shell tool's background option.",
      'To wait for something (a file, a service), use weight "watch" and `intervalSec` with a single check as the command, not a loop. Watchers take no queue capacity.',
      "A command that needs more memory than its weight allows is killed with WRONG TIER: run it again as heavy. Heavy commands run one at a time and make others wait.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        command: { type: "string", description: WINDOWS ? "Shell command, run with bash -c in Git Bash. Write paths with forward slashes, such as C:/Users/me, and start PowerShell yourself with pwsh -Command." : "Shell command, run with bash -c." },
        description: {
          type: "string",
          description: "Label on the board: 2 to 5 words, at most 40 characters, starting with a capital letter.",
        },
        weight: {
          enum: ["light", "heavy", "watch"],
          description:
            '"light" for most commands, "heavy" for builds, full test runs and emulators, "watch" for watchers. A result ends with "Weight For Next Time": it is measured, so use it when you run that command again.',
        },
        workdir: { type: "string", description: "Directory to run in. Defaults to this session's directory." },
        timeoutSec: { type: "number", description: "Kill after this many seconds. Capped by the queue." },
        intervalSec: {
          type: "number",
          description:
            "Makes this a watcher: the command is run again every this many seconds until it exits 0. Exit 1 means not yet; any other code is an error and stops it. At least 1.",
        },
      },
      required: ["command", "description", "weight"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as {
        command: string
        description: string
        weight: Weight
        workdir?: string
        timeoutSec?: number
        intervalSec?: number
      }
      requireCapital("description", args.description)
      const session = await sessionInfo(context.sessionID)
      const { sessionID, subagent } = await owner(context.sessionID)
      const role = await agentRoles.get(sessionID)
      if (role?.access === "plan") throw new Error(`As ${role.name} you do not run commands. Give it to an agent you start.`)
      if (deniesShell(session?.permissions)) throw new Error("This session may not run commands.")
      const base = session?.directory ?? ctx.location.directory
      // A relative folder would otherwise be resolved against the server's own.
      const cwd = args.workdir === undefined ? base : isAbsolute(args.workdir) ? args.workdir : resolve(base, args.workdir)
      const script = args.intervalSec === undefined ? args.command : loopScript(args.command, args.intervalSec)
      const wrapped = envFile ? `nix-shell --extra-experimental-features flakes ${quote(envFile)} --run ${quote(script)}` : script
      const job = {
        command: args.command,
        wrapped,
        description: args.description,
        weight: args.weight,
        cwd,
        sessionID,
        subagent: subagent?.title,
        projectID,
        timeoutSec: args.timeoutSec,
      }
      // An earlier run of this exact command may have shown that it fits another weight. The agent hears it now, while it is still
      // choosing weights for this command, rather than only in a result it may not read again.
      const note = weightNote(args.weight, queue.learnedWeight(projectID, args.command, cwd))
      const id = queue.runInBackground(job)
      const long = args.description.length > 40 ? `\n(note: the description is ${args.description.length} characters; next time keep it to at most 40, 2 to 5 words.)` : ""
      if (subagent)
        return text(
          `Queued: ${args.description} (${id})\nYou are a subagent, so the result goes to the main agent, not to you. End your turn when the rest of your work is done, and name ${id} and what depends on it in your reply. If you need the result yourself, cancel it with board_queue_cancel ${id} and run the command with the shell tool.` + long + (note ? `\n${note}` : ""),
        )
      return text(
        `Queued: ${args.description} (${id})\nThe session is not blocked: keep working on anything that does not depend on it, then end your turn; the result arrives as a new message when it finishes. Do not run it again or poll for it. It keeps running until it exits or times out, so if something replaces it, cancel it with board_queue_cancel ${id}.` + long + (note ? `\n${note}` : ""),
      )
    },
  })

  editor.add({
    name: "board_queue_cancel",
    options: { codemode: false },
    description:
      "Cancel a command in the queue by its id (for example q14, shown by board_queue_status and returned by board_run_queued). A waiting job is removed; a running one is killed. Use it to stop a job or watcher you no longer need.",
    input: {
      type: "object",
      properties: { id: { type: "string", description: "Id of the queued command, such as q14." } },
      required: ["id"],
      additionalProperties: false,
    },
    execute: async (input) => {
      const id = (input as { id: string }).id.trim()
      const outcome = queue.stop(id, projectID)
      if (outcome === "unknown") return text(`Nothing cancelled: no queued or running command "${id}" in this project.`)
      return text(outcome === "dropped" ? `Cancelled: ${id}, it had not started` : `Cancelling: ${id}\nIt is running, and reports as cancelled.`)
    },
  })

  editor.add({
    name: "board_queue_status",
    options: { codemode: false },
    description:
      "Show running and waiting jobs in the command queue, with how long each has run and how long until its timeout, the last finished jobs, and the host's free memory. Pass `mine: true` to list only the jobs you started, for example to find watchers you left running.",
    input: {
      type: "object",
      properties: {
        mine: { type: "boolean", description: "Only list the jobs started by this session. Default false: every job in the project." },
      },
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const mine = (input as { mine?: boolean }).mine === true
      const s = queue.snapshot(projectID)
      const d = queue.details(projectID, mine ? (await owner(context.sessionID)).sessionID : undefined)
      const span = (sec: number) => (sec < 90 ? `${sec}s` : sec < 5400 ? `${Math.round(sec / 60)}m` : `${Math.round(sec / 3600)}h`)
      const jobs = d.jobs.map(
        (j) =>
          `${j.id} [${j.state}/${j.weight}] ${j.description} (${j.cwd}) ${j.paused ? "PAUSED (no user action for a while; resumes on the next one)" : j.state === "queued" ? "waiting" : "running"} ${span(j.elapsedSec)}${j.timeoutLeftSec === null || j.paused ? "" : j.pausable ? `, pauses in ${span(j.timeoutLeftSec)} without user action` : `, times out in ${span(j.timeoutLeftSec)}`}`,
      )
      const recent = d.recent.map(
        (r) => `${r.id} ${r.timedOut ? "timed out" : r.cancelled ? "cancelled" : r.exitCode === 0 ? "ok" : `failed (exit ${r.exitCode})`} ${r.description}, ${span(r.agoSec)} ago`,
      )
      return text(
        [
          `Queue: load ${s.used}/${s.capacity}, CPU ${s.cpuPercent}%, RAM ${s.memPercent}% (${s.freeMemoryMb} MB free)`,
          mine ? "Showing only the jobs of this session." : "",
          ...(jobs.length ? jobs : ["No queued or running jobs."]),
          ...(recent.length ? ["Recently finished:", ...recent] : []),
        ]
          .filter(Boolean)
          .join("\n"),
      )
    },
  })
}
