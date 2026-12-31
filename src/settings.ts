import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { globalState } from "./json-store.js"
import { replaceFile } from "./proc.js"

/** What a person set on the board itself, for the whole machine. It wins over the same option in opencode.jsonc. */
export type Settings = {
  capacity?: number
  stuckMinutes?: number
  /** How many agents started by other agents may be at work at once in one project. */
  maxAgents?: number
  /** The comment on a new PR. An empty text posts none. */
  reviewRequest?: string
  /** "Say it was made with OpenCode and The Board" under what agents write on a git host. On unless it is false. */
  madeWith?: boolean
  /** A new version of the board is loaded by itself once the server is idle. Off unless set. */
  autoUpdate?: boolean
  /** An agent that a passing provider error stopped is continued by the board. Off unless set. */
  autoResume?: boolean
}

/** The settings as the board uses them now, with where they come from already worked out. */
export type SettingsInUse = Required<Settings> & { heavyCost: number }

const RANGES = { capacity: [1, 64], stuckMinutes: [1, 1440], maxAgents: [1, 20] } as const
export const MAX_AGENTS = 3

export const defaultSettingsFile = () => join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "opencode", "the-board", "settings.json")

const valid = (name: keyof typeof RANGES, value: unknown): value is number => Number.isInteger(value) && (value as number) >= RANGES[name][0] && (value as number) <= RANGES[name][1]

export class SettingsStore {
  constructor(private file = defaultSettingsFile()) {}

  private read(): Record<string, unknown> {
    let text: string
    try {
      text = readFileSync(this.file, "utf8")
    } catch (error) {
      if ((error as { code?: string }).code !== "ENOENT") throw error
      return {}
    }
    const data = JSON.parse(text) as unknown
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(`${this.file} does not hold settings.`)
    return data as Record<string, unknown>
  }

  /** The saved settings that make sense. A file that cannot be read counts as none, so the board still starts. */
  get(): Settings {
    let data: Record<string, unknown>
    try {
      data = this.read()
    } catch {
      return {}
    }
    return {
      ...(valid("capacity", data.capacity) ? { capacity: data.capacity } : {}),
      ...(valid("stuckMinutes", data.stuckMinutes) ? { stuckMinutes: data.stuckMinutes } : {}),
      ...(valid("maxAgents", data.maxAgents) ? { maxAgents: data.maxAgents } : {}),
      ...(typeof data.reviewRequest === "string" ? { reviewRequest: data.reviewRequest } : {}),
      ...(typeof data.madeWith === "boolean" ? { madeWith: data.madeWith } : {}),
      ...(typeof data.autoUpdate === "boolean" ? { autoUpdate: data.autoUpdate } : {}),
      ...(typeof data.autoResume === "boolean" ? { autoResume: data.autoResume } : {}),
    }
  }

  save(change: Settings) {
    for (const name of ["capacity", "stuckMinutes", "maxAgents"] as const)
      if (change[name] !== undefined && !valid(name, change[name])) throw new Error(`${name} must be a whole number from ${RANGES[name][0]} to ${RANGES[name][1]}.`)
    const next = { ...this.read(), ...change, ...(change.reviewRequest === undefined ? {} : { reviewRequest: change.reviewRequest.trim() }) }
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(next, null, 2))
    replaceFile(tmp, this.file)
  }
}

export const settingsStore = () => globalState("settings-store", () => new SettingsStore())
