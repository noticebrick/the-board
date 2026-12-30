import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { globalState } from "./json-store.js"
import { replaceFile } from "./proc.js"
import { BUILTIN_TEMPLATES, type Template } from "./templates.js"

/** The templates a person saved, one list for the whole machine, and which built-in ones are hidden. */
type File = { version: 1; templates: { id: string; name: string; task: string }[]; hidden: string[] }

export const defaultTemplatesFile = () => join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "opencode", "the-board", "templates.json")

export class TemplateStore {
  constructor(private file = defaultTemplatesFile()) {}

  private read(): File {
    let text: string
    try {
      text = readFileSync(this.file, "utf8")
    } catch (error) {
      if ((error as { code?: string }).code !== "ENOENT") throw error
      return { version: 1, templates: [], hidden: [] }
    }
    // A file that cannot be read is an error: writing over it would lose what is in it.
    const data = JSON.parse(text) as Partial<File>
    if (!Array.isArray(data?.templates)) throw new Error(`${this.file} is not a list of templates.`)
    return {
      version: 1,
      templates: data.templates.filter((t) => t && typeof t.id === "string" && typeof t.name === "string" && typeof t.task === "string"),
      hidden: Array.isArray(data.hidden) ? data.hidden : [],
    }
  }

  private write(data: File) {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2))
    replaceFile(tmp, this.file)
  }

  list(): Template[] {
    const data = this.read()
    return [
      ...BUILTIN_TEMPLATES.map((t) => ({ ...t, builtin: true, hidden: data.hidden.includes(t.id) })),
      ...data.templates.map((t) => ({ ...t, builtin: false, hidden: false })),
    ]
  }

  /** Adds a template, or changes the one with `id`. */
  save(input: { id?: string; name: string; task: string }): string {
    const name = input.name.trim()
    const task = input.task.trim()
    if (!name) throw new Error("The template has no name.")
    if (!task) throw new Error("The template has no task.")
    const data = this.read()
    if (!input.id) {
      const id = randomUUID()
      data.templates.push({ id, name, task })
      this.write(data)
      return id
    }
    const existing = data.templates.find((t) => t.id === input.id)
    if (!existing) throw new Error("No such template.")
    existing.name = name
    existing.task = task
    this.write(data)
    return existing.id
  }

  remove(id: string) {
    const data = this.read()
    if (!data.templates.some((t) => t.id === id)) throw new Error("No such template.")
    data.templates = data.templates.filter((t) => t.id !== id)
    this.write(data)
  }

  /** Hides a built-in template, or shows it again. */
  hide(id: string, hidden: boolean) {
    if (!BUILTIN_TEMPLATES.some((t) => t.id === id)) throw new Error("Only a built-in template can be hidden.")
    const data = this.read()
    data.hidden = data.hidden.filter((item) => item !== id)
    if (hidden) data.hidden.push(id)
    this.write(data)
  }
}

export const templateStore = () => globalState("template-store", () => new TemplateStore())
