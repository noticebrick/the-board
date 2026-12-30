import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { globalState } from "./json-store.js"
import { readShared, replaceFile } from "./proc.js"
import { cleanWish, MAX_PROJECT_WISHES, MAX_WISHES, type Wish } from "./wishes.js"

/** `scope` names the one project a wish is for. */
type Saved = { id: string; text: string; scope?: string }
type File = { version: 1; wishes: Saved[] }

export const defaultWishesFile = () => join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "opencode", "the-board", "wishes.json")

/** One list for the whole machine. A project sees the wishes for every project and its own. */
export class WishStore {
  constructor(private file = defaultWishesFile()) {}

  private read(): File {
    let text: string
    try {
      text = readShared(this.file)
    } catch (error) {
      if ((error as { code?: string }).code !== "ENOENT") throw error
      return { version: 1, wishes: [] }
    }
    // A file that cannot be read is an error: writing over it would lose what is in it.
    const data = JSON.parse(text) as Partial<File>
    if (!Array.isArray(data?.wishes)) throw new Error(`${this.file} is not a list of wishes.`)
    return { version: 1, wishes: data.wishes.filter((w) => w && typeof w.id === "string" && typeof w.text === "string") }
  }

  private write(data: File) {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2))
    replaceFile(tmp, this.file)
  }

  list(scope: string): Wish[] {
    const { wishes } = this.read()
    return [...wishes.filter((w) => !w.scope), ...wishes.filter((w) => w.scope === scope)].map((w) => ({ id: w.id, text: w.text, project: !!w.scope }))
  }

  /** Adds a wish, or changes the one with `id`. Adding one that is there already changes nothing. */
  save(scope: string, input: { id?: string; text: string; project: boolean }): string {
    const text = cleanWish(input.text)
    const data = this.read()
    const at = input.id === undefined ? -1 : data.wishes.findIndex((w) => w.id === input.id)
    if (input.id !== undefined && at < 0) throw new Error("No such wish.")
    const target = input.project ? scope : undefined
    const others = data.wishes.filter((w) => w.id !== input.id && w.scope === target)
    const same = others.find((w) => w.text.toLowerCase() === text.toLowerCase())
    if (same && at < 0) return same.id
    const limit = input.project ? MAX_PROJECT_WISHES : MAX_WISHES
    if (others.length >= limit) throw new Error(`There are already ${limit} wishes ${input.project ? "for this project" : "for every project"}. Delete or merge one first.`)
    const wish: Saved = { id: input.id ?? randomUUID(), text, ...(target === undefined ? {} : { scope: target }) }
    if (at < 0) data.wishes.push(wish)
    else data.wishes[at] = wish
    this.write(data)
    return wish.id
  }

  /** Whether one more fits, for every project or for this one. */
  room(scope: string) {
    const list = this.list(scope)
    return list.filter((w) => !w.project).length < MAX_WISHES || list.filter((w) => w.project).length < MAX_PROJECT_WISHES
  }

  remove(id: string) {
    const data = this.read()
    if (!data.wishes.some((w) => w.id === id)) throw new Error("No such wish.")
    data.wishes = data.wishes.filter((w) => w.id !== id)
    this.write(data)
  }
}

export const wishStore = () => globalState("wish-store", () => new WishStore())
