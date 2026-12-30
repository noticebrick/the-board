import { execFile } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { replaceFile } from "./proc.js"

/**
 * What an update does to the plugin's clone, around a restart. It runs in the helper that outlives the server (see
 * restart-helper.ts), so it can check that the new server has the board and go back when it does not.
 */

export type Update = {
  /** The plugin's clone. */
  folder: string
  from: string
  to: string
  title: string
  /** Where what happened is kept, for the board to show. */
  result: string
}

/** What the board hands its restart helper. */
export type HelperInput = {
  file: string
  directories: string[]
  update?: Update
  /** What restarts the service instead of this server's own program. A dry run gives a stand-in. */
  command?: string[]
  /** How long the new server is asked for the board. A dry run is shorter. */
  load?: { attempts: number; waitMs: number }
}

export type Result = {
  at: number
  from: string
  to: string
  title: string
  /** `restarting` until the new server was asked for the board. */
  state: "restarting" | "updated" | "back" | "refused"
  reason?: string
}

export const gitIn = (folder: string, ...args: string[]) =>
  new Promise<{ ok: boolean; out: string }>((resolve) =>
    execFile("git", ["-C", folder, ...args], { timeout: 120_000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (error, stdout, stderr) =>
      resolve({ ok: !error, out: (error ? stderr || error.message : stdout).toString().trim() }),
    ),
  )

export function readResult(file: string): Result | undefined {
  try {
    const found = JSON.parse(readFileSync(file, "utf8")) as Result
    return typeof found?.to === "string" && typeof found.at === "number" ? found : undefined
  } catch {
    return undefined
  }
}

function writeResult(file: string, result: Result) {
  writeFileSync(`${file}.tmp`, JSON.stringify(result))
  replaceFile(`${file}.tmp`, file)
}

export type Server = {
  /** Replaces the server with a new one. False when it did not. */
  restart(): Promise<boolean>
  /** Asks the server for the board. Undefined when it answers, else what it said. */
  board(): Promise<string | undefined>
}

/** Why the clone cannot take the update, or undefined when it can: it still is where the check left it, and clean. */
async function refusal({ folder, from }: Update) {
  const head = await gitIn(folder, "rev-parse", "HEAD")
  if (!head.ok) return head.out
  if (head.out !== from) return "the plugin folder moved to another commit"
  const status = await gitIn(folder, "status", "--porcelain")
  if (!status.ok) return status.out
  return status.out ? "the plugin folder has local changes" : undefined
}

export async function applyUpdate(update: Update, server: Server, now = Date.now): Promise<Result["state"]> {
  const { folder, from, to, title, result } = update
  const record = (state: Result["state"], reason?: string) => (writeResult(result, { at: now(), from, to, title, state, ...(reason ? { reason } : {}) }), state)
  const no = await refusal(update)
  if (no) return record("refused", no)
  // Only the commit that was checked, and only forward.
  const merged = await gitIn(folder, "merge", "--ff-only", to)
  if (!merged.ok) return record("refused", merged.out)
  record("restarting")
  const restarted = await server.restart().catch(() => false)
  const answer = restarted ? await server.board().catch((error) => String(error)) : "OpenCode did not restart"
  if (answer === undefined) return record("updated")
  // `--keep` leaves alone anything that was changed in the folder meanwhile.
  const back = await gitIn(folder, "reset", "--keep", from)
  if (!back.ok) return record("back", `${answer}; going back failed: ${back.out}`)
  await server.restart().catch(() => false)
  const again = await server.board().catch((error) => String(error))
  return record("back", again === undefined ? answer : `${answer}; after going back: ${again}`)
}
