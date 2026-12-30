import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import type { ModelRef } from "./agent-messages.js"
import { globalState } from "./json-store.js"
import { readShared, replaceFile } from "./proc.js"
import { ACCESS, BUILTIN_ROLES, type Access, type Role } from "./roles.js"

type Saved = Omit<Role, "builtin" | "hidden">
/** The roles a person made, one list for the whole machine, and which built-in ones are hidden. */
type File = { version: 1; roles: Saved[]; hidden: string[] }

export const defaultRolesFile = () => join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "opencode", "the-board", "roles.json")

export type RoleInput = { id?: string; name: string; instructions: string; access: Access; starts: boolean; model?: ModelRef }

export class RoleStore {
  constructor(private file = defaultRolesFile()) {}

  private read(): File {
    let text: string
    try {
      text = readShared(this.file)
    } catch (error) {
      if ((error as { code?: string }).code !== "ENOENT") throw error
      return { version: 1, roles: [], hidden: [] }
    }
    // A file that cannot be read is an error: writing over it would lose what is in it.
    const data = JSON.parse(text) as Partial<File>
    if (!Array.isArray(data?.roles)) throw new Error(`${this.file} is not a list of roles.`)
    return {
      version: 1,
      roles: data.roles.filter((r) => r && typeof r.id === "string" && typeof r.name === "string" && typeof r.instructions === "string" && ACCESS.includes(r.access)),
      hidden: Array.isArray(data.hidden) ? data.hidden : [],
    }
  }

  private write(data: File) {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2))
    replaceFile(tmp, this.file)
  }

  list(): Role[] {
    const data = this.read()
    return [
      ...BUILTIN_ROLES.map((r) => ({ ...r, builtin: true, hidden: data.hidden.includes(r.id) })),
      ...data.roles.map((r) => ({ id: r.id, name: r.name, instructions: r.instructions, access: r.access, starts: r.starts === true, ...(r.model ? { model: r.model } : {}), builtin: false, hidden: false })),
    ]
  }

  /** Adds a role, or changes the one with `id`. */
  save(input: RoleInput): string {
    const name = input.name.trim()
    const instructions = input.instructions.trim()
    if (!name) throw new Error("The role has no name.")
    if (!instructions) throw new Error("The role has no instructions.")
    if (!ACCESS.includes(input.access)) throw new Error(`Unknown access "${input.access}".`)
    // Agents ask for a role by its name.
    if (this.list().some((r) => r.id !== input.id && r.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a role called "${name}".`)
    const data = this.read()
    const role: Saved = { id: input.id ?? randomUUID(), name, instructions, access: input.access, starts: input.starts === true, ...(input.model ? { model: input.model } : {}) }
    if (!input.id) data.roles.push(role)
    else {
      const at = data.roles.findIndex((r) => r.id === input.id)
      if (at < 0) throw new Error("No such role.")
      data.roles[at] = role
    }
    this.write(data)
    return role.id
  }

  remove(id: string) {
    const data = this.read()
    if (!data.roles.some((r) => r.id === id)) throw new Error("No such role.")
    data.roles = data.roles.filter((r) => r.id !== id)
    this.write(data)
  }

  /** Hides a built-in role, or shows it again. */
  hide(id: string, hidden: boolean) {
    if (!BUILTIN_ROLES.some((r) => r.id === id)) throw new Error("Only a built-in role can be hidden.")
    const data = this.read()
    data.hidden = data.hidden.filter((item) => item !== id)
    if (hidden) data.hidden.push(id)
    this.write(data)
  }
}

export const roleStore = () => globalState("role-store", () => new RoleStore())
