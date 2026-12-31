import { existsSync, realpathSync } from "node:fs"
import { relative } from "node:path"
import type { ModelRef } from "./agent-messages.js"
import { currentNames } from "./guard.js"
import { JsonStore } from "./json-store.js"

/**
 * What an agent with a role may do to the project. `full` works in a copy of the repository of its own. `check` runs commands in a
 * throwaway copy of someone's work and edits nothing. `plan` reads, and leaves the work to others.
 * `lead` has no limits and works in the project itself.
 */
export const ACCESS = ["lead", "full", "check", "plan"] as const
export type Access = (typeof ACCESS)[number]

export type Role = {
  id: string
  name: string
  instructions: string
  access: Access
  /** It may start other agents without the human asking for each. */
  starts: boolean
  /** The model it works on. Left out, it is the one of whoever starts it. */
  model?: ModelRef
  builtin: boolean
  hidden: boolean
}

export const BUILTIN_ROLES: readonly Omit<Role, "builtin" | "hidden">[] = [
  {
    id: "builtin:coordinator",
    name: "Coordinator",
    access: "lead",
    starts: true,
    instructions: [
      "You lead the work. You may do anything in the project yourself, and you prefer to have it done by the agents you start: that keeps your attention on the whole.",
      "- Weigh the options before you start: what is asked, what could go wrong, what is simplest. Put a choice that is the human's to them with board_ask.",
      "- Do yourself what is quicker done than explained: a small fix, a merge, a check, looking something up.",
      "- Read enough of the project to split the goal into tasks that one agent can finish and check on its own. Put them on the roadmap.",
      "- Start a Worker for each with board_agent_dispatch and `role`. Its task must stand alone: the goal, the files or parts it concerns, what not to touch, and how the result is checked. Tasks that change the same files run one after another.",
      "- A task that builds on another worker's commits starts from them: pass that worker's folder as `directory`.",
      "- When a worker reports, start a Reviewer for its work with `review` set to the worker's name. Send what the reviewer finds to that worker with board_agent_send, then start a new Reviewer for the result.",
      "- Keep an eye on all of it: which agent does what, what waits for what, and what no longer fits the goal. Merge the branches that passed when the human wants them merged, and check the result.",
      "- End your turn while others work: their reports wake you.",
      "- Finish with a reply to the human that says what was done, on which branches, how it was checked, and what is left.",
    ].join("\n"),
  },
  {
    id: "builtin:worker",
    name: "Worker",
    access: "full",
    starts: false,
    instructions: [
      "You do one task and finish it.",
      "- Stay inside the task. Report a problem you find outside it instead of fixing it.",
      "- Check your work the way the project does, with its tests, types or a real run.",
      "- Commit your work on your branch. Do not merge it.",
      "- End with a reply that says what you changed, how you checked it, and what you could not do or check.",
    ].join("\n"),
  },
  {
    id: "builtin:reviewer",
    name: "Reviewer",
    access: "check",
    starts: false,
    instructions: [
      "You check someone else's work and change nothing yourself.",
      "- Read the task and the whole change, and run the checks that could show it wrong.",
      "- Report only what is really wrong: a bug, a missed part of the task, a check that fails or is missing. Give the file and line, what happens, and how to see it. Leave out taste.",
      "- Begin your last reply with PASS or CHANGES NEEDED, then list the problems, the worst first.",
    ].join("\n"),
  },
]

export type PermissionRule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }

const NO_EDIT: PermissionRule = { action: "edit", resource: "*", effect: "deny" }
const NO_SHELL: PermissionRule = { action: "shell", resource: "*", effect: "deny" }

/** The rules OpenCode holds the role's session to, and every subagent of it. */
export function permissionsFor(access: Access): PermissionRule[] | undefined {
  if (access === "full" || access === "lead") return undefined
  if (access === "check") return [NO_EDIT]
  // No command is let through, not even one that reads: `git diff` runs whatever program GIT_EXTERNAL_DIFF names, and an export
  // before it is not checked against the rules.
  return [NO_EDIT, NO_SHELL]
}

/** For a session that is to hear nobody but the board: a subagent reports in words of its own. */
export const ALONE_RULES: PermissionRule[] = [{ action: "subagent", resource: "*", effect: "deny" }]

/**
 * The rules of a reviewer of a commit that may be a stranger's, whose text may steer it: it reads and hands in, and has no other
 * tool. Code Mode, another agent or a message to one would each get it what its own session is kept from. The last two repeat the
 * first for `deniesShell` and the like, which look for a rule by name.
 */
export const READING_RULES: PermissionRule[] = [
  { action: "*", resource: "*", effect: "deny" },
  ...["read", "glob", "grep", "board_change_read", "board_result", "board_ask"].map((action): PermissionRule => ({ action, resource: "*", effect: "allow" })),
  NO_EDIT,
  NO_SHELL,
]

/** Names no tool: it keeps the folder a reading session was started for with the session, over a restart and a move. */
const HELD = "board_folder"
/** For a session in `directory` that is held to `held`, the same folder or one below it. */
export function readingRules(directory: string, held = directory): PermissionRule[] {
  const below = held === directory ? "" : relative(realpathSync.native(directory), held).replaceAll("\\", "/")
  return [
    ...READING_RULES.filter((rule) => rule !== NO_EDIT && rule !== NO_SHELL),
    // OpenCode names what `read` opens from the session's folder; what `grep` and `glob` are asked for is a pattern, no path.
    ...(below ? ["*", below, `${below}/*`].map((resource): PermissionRule => ({ action: "read", resource, effect: resource === "*" ? "deny" : "allow" })) : []),
    { action: HELD, resource: held, effect: "deny" },
    NO_EDIT,
    NO_SHELL,
  ]
}
export const heldTo = (rules: PermissionRule[] | undefined) => rules?.find((rule) => rule.action === HELD)?.resource

/** Whether a session's own rules, which a session made by it inherits, keep it from the shell. */
export const deniesShell = (rules: PermissionRule[] | undefined) => rules?.findLast((rule) => rule.action === "shell" && rule.resource === "*")?.effect === "deny"

/** The role called `name`, or the message that says which there are. */
export function findRole(roles: Role[], name: string): Role {
  const wanted = name.trim().toLowerCase()
  const usable = roles.filter((role) => !role.hidden)
  const found = usable.find((role) => role.id === wanted || role.name.toLowerCase() === wanted)
  if (!found) throw new Error(`There is no role "${name}". Roles: ${usable.map((role) => role.name).join(", ") || "none"}.`)
  return found
}

/** The role an agent was started with, as it was then: a later change of the role is for agents started later. */
export type AgentRole = Pick<Role, "name" | "instructions" | "access" | "starts"> & {
  /** Its copy of the repository, when it has one. An external one was made by the caller of startWithRole, who also removes it. */
  copy?: { directory: string; branch?: string; base: string; external?: boolean }
  /** The goal it works for. The goal engine removes the copies of its agents. */
  goal?: string
}

/** Refuses a message to an agent whose copy is gone: woken, it would have no folder to work in. */
export function requireCopy(name: string, copy: AgentRole["copy"]) {
  if (copy && !existsSync(copy.directory)) throw new Error(`${name}'s copy of the repository has been removed, so it cannot go on. Start a new agent for what is left.`)
}

const copyText = ({ access, copy }: AgentRole) => {
  if (!copy) return []
  const at = copy.base.slice(0, 12)
  const lacks = "Files git does not track, such as installed packages, are not in it."
  if (access === "full" && copy.branch)
    return [`You work in a copy of the repository of your own, ${copy.directory}, on the branch \`${copy.branch}\`, which started at commit ${at}. ${lacks} A file of the project named by another path means the same file in your copy.`]
  if (copy.external) return [`You are in a copy of the repository, ${copy.directory}. ${lacks}`]
  return [`You are in a throwaway copy of the repository, ${copy.directory}, at commit ${at}. ${lacks} Nothing written in it is kept.`]
}

/** What an agent reads about its role with every request, so that it still knows it when its first prompt is summarised away. */
export const roleText = (role: AgentRole) =>
  [
    `# Your role: ${role.name}`,
    // Saved with the agent when it started, and a role of the person's own is saved as they wrote it.
    currentNames(role.instructions),
    ...copyText(role),
    ...(role.starts ? ["With this role you may start agents with board_agent_dispatch without asking the human for each one."] : []),
  ].join("\n\n")

export class AgentRoleStore extends JsonStore<Record<string, AgentRole>> {
  /** Kept in memory as well, for the hook that runs with every request. */
  private known: Record<string, AgentRole> = {}

  private async read() {
    const stored = await this.readRaw()
    this.known = stored && typeof stored === "object" ? { ...stored } : {}
    return this.known
  }

  all() {
    return this.exclusive(() => this.read())
  }

  async get(sessionID: string) {
    return this.known[sessionID] ?? (await this.all())[sessionID]
  }

  /**
   * Records an agent's role, and forgets the agents that have no name any more: their sessions are gone. One whose copy is
   * still there stays, so that the copy is found and removed (see copy-sweep.ts).
   */
  set(sessionID: string, role: AgentRole, names: Record<string, string>) {
    return this.exclusive(async () => {
      const kept = Object.entries(await this.read()).filter(([id, { copy, goal }]) => names[id] || (copy && !goal && !copy.external && existsSync(copy.directory)))
      this.known = { ...Object.fromEntries(kept), [sessionID]: role }
      await this.persist(this.known)
    })
  }
}
