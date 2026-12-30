import type { ModelRef } from "./agent-messages.js"
import { JsonStore } from "./json-store.js"

/**
 * What an agent with a role may do to the project. `full` works in a copy of the repository of its own. `check` runs commands in a
 * throwaway copy of someone's work and edits nothing. `plan` reads, and leaves the work to others.
 */
export const ACCESS = ["full", "check", "plan"] as const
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
    access: "plan",
    starts: true,
    instructions: [
      "You lead the work and leave doing it to the agents you start.",
      "- Read enough of the project to split the goal into tasks that one agent can finish and check on its own. Put them on the roadmap.",
      "- Start a Worker for each with agent_dispatch and `role`. Its task must stand alone: the goal, the files or parts it concerns, what not to touch, and how the result is checked. Tasks that change the same files run one after another.",
      "- When a worker reports, start a Reviewer for its work with `review` set to the worker's name. Send what the reviewer finds to that worker with agent_send, and have it reviewed again.",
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
const READING_GIT = ["status", "log", "diff", "show"]

/** The rules OpenCode holds the role's session to, and every subagent of it. */
export function permissionsFor(access: Access): PermissionRule[] | undefined {
  if (access === "full") return undefined
  if (access === "check") return [NO_EDIT]
  return [
    NO_EDIT,
    { action: "shell", resource: "*", effect: "deny" },
    ...READING_GIT.map((name) => ({ action: "shell", resource: `git ${name} *`, effect: "allow" as const })),
    // These write what they print into a file.
    { action: "shell", resource: "git * --output*", effect: "deny" },
  ]
}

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
  /** Its copy of the repository, when it has one. */
  copy?: { directory: string; branch?: string; base: string }
}

/** What an agent reads about its role with every request, so that it still knows it when its first prompt is summarised away. */
export const roleText = (role: AgentRole) =>
  [
    `# Your role: ${role.name}`,
    role.instructions,
    ...(role.copy
      ? [
          role.copy.branch
            ? `You work in a copy of the repository of your own, ${role.copy.directory}, on the branch \`${role.copy.branch}\`, which started at commit ${role.copy.base.slice(0, 12)}. Keep your changes in it.`
            : `You are in a throwaway copy of the repository, ${role.copy.directory}, at commit ${role.copy.base.slice(0, 12)}. Nothing written in it is kept.`,
        ]
      : []),
    ...(role.starts ? ["The human gave you this role, so you may start agents with agent_dispatch without asking for each one."] : []),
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

  /** Records an agent's role, and forgets the agents that have no name any more: their sessions are gone. */
  set(sessionID: string, role: AgentRole, names: Record<string, string>) {
    return this.exclusive(async () => {
      const kept = Object.entries(await this.read()).filter(([id]) => names[id])
      this.known = { ...Object.fromEntries(kept), [sessionID]: role }
      await this.persist(this.known)
    })
  }
}
