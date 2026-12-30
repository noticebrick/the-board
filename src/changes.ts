/**
 * What an agent changed, before there is a pull request. An agent with a copy of its own: everything in the copy since the
 * commit it started from, read with git. An agent in a shared folder: what its editing tools recorded in its session and in
 * its subagents', because git there cannot tell its changes from anyone else's.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { git, gitOutput, type Copy } from "./copies.js"
import { cutPatch, MAX_FILES, MAX_PATCH_BYTES, type ReviewFile } from "./forge/review.js"
import { wholePatch } from "./patch.js"

export type ChangedFile = ReviewFile & { binary?: boolean }

export type Changes = {
  source: "copy" | "session"
  branch?: string
  base?: string
  files: ChangedFile[]
  /** Changed files that are not in `files`. */
  omitted: number
  /** What the list cannot show, or "". */
  note: string
}

/** A file's changes: one patch from git, or one for each time an editing tool wrote the file. */
export type ChangeDiff = { patches: string[]; cut: boolean; note: string }

const CUT = "The rest of this diff is left out (over 200 KB)"
const BINARY = "Binary file"
const missing = (path: string) => new Error(`${path} is not among the changed files.`)

/** Runs `read` with an index of its own, in which new files are marked to be added: the copy and its index stay as they are. */
async function withNewFiles<T>(directory: string, read: (run: (...args: string[]) => Promise<string>) => Promise<T>) {
  const own = mkdtempSync(join(tmpdir(), "the-board-index-"))
  try {
    const index = join(own, "index")
    const real = resolve(directory, await git(directory, "rev-parse", "--git-path", "index"))
    if (existsSync(real)) {
      copyFileSync(real, index)
      // git reads a file again when it is as new as the index, so the copy must not look newer than the original.
      const written = Math.floor(statSync(real).mtimeMs / 1000)
      utimesSync(index, written, written)
    }
    const env = { GIT_INDEX_FILE: index }
    const run = (...args: string[]) => gitOutput(directory, ["--literal-pathspecs", "-c", "core.quotePath=false", ...args], { env })
    // A folder with a repository of its own is listed with a slash at its end, and git does not add it.
    const added = (await run("ls-files", "--others", "--exclude-standard", "-z")).split("\0").filter((path) => path && !path.endsWith("/"))
    if (added.length) await gitOutput(directory, ["--literal-pathspecs", "add", "--intent-to-add", "--pathspec-from-file=-", "--pathspec-file-nul"], { env, input: added.join("\0") })
    return await read(run)
  } finally {
    rmSync(own, { recursive: true, force: true })
  }
}

const DIFF = ["diff", "-M", "--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short", "--src-prefix=a/", "--dst-prefix=b/"]

async function gitFiles(run: (...args: string[]) => Promise<string>, base: string): Promise<ChangedFile[]> {
  const counts = new Map<string, { additions: number; deletions: number; binary: boolean }>()
  const numbers = (await run(...DIFF, "--numstat", "-z", base, "--")).split("\0")
  for (let i = 0; i < numbers.length; i++) {
    const found = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(numbers[i]!)
    if (!found) continue
    // A rename has no path here: the old and the new one follow.
    const path = found[3] || numbers[(i += 2)]!
    counts.set(path, { additions: Number(found[1]) || 0, deletions: Number(found[2]) || 0, binary: found[1] === "-" })
  }
  const names = (await run(...DIFF, "--name-status", "-z", base, "--")).split("\0")
  const files: ChangedFile[] = []
  for (let i = 0; i + 1 < names.length; i++) {
    const kind = names[i]![0]
    const renamed = kind === "R"
    const oldPath = renamed ? names[++i]! : undefined
    const path = names[++i]!
    const { additions, deletions, binary } = counts.get(path) ?? { additions: 0, deletions: 0, binary: false }
    const status = renamed ? "renamed" : kind === "A" ? "added" : kind === "D" ? "removed" : "modified"
    files.push({ path, ...(oldPath ? { oldPath } : {}), status, additions, deletions, ...(binary ? { binary } : {}) })
  }
  return files
}

export const copyChanges = (copy: Pick<Copy, "directory" | "branch" | "base">): Promise<Changes> =>
  withNewFiles(copy.directory, async (run) => {
    const files = await gitFiles(run, copy.base)
    return { source: "copy", ...(copy.branch ? { branch: copy.branch } : {}), base: copy.base, files: files.slice(0, MAX_FILES), omitted: Math.max(0, files.length - MAX_FILES), note: "" }
  })

export const copyDiff = (copy: Pick<Copy, "directory" | "base">, path: string): Promise<ChangeDiff> =>
  withNewFiles(copy.directory, async (run) => {
    const file = (await gitFiles(run, copy.base)).find((item) => item.path === path)
    if (!file) throw missing(path)
    if (file.binary) return { patches: [], cut: false, note: BINARY }
    let whole: string
    try {
      whole = await run(...DIFF, copy.base, "--", ...(file.oldPath ? [file.oldPath] : []), file.path)
    } catch (error) {
      if (!/maxBuffer/i.test((error as Error).message)) throw error
      return { patches: [], cut: true, note: "The diff is too large to show" }
    }
    if (!/^@@ /m.test(whole)) return { patches: [], cut: false, note: file.status === "renamed" ? "Renamed without changes" : "No text changes" }
    const { patch, cut } = cutPatch(whole)
    return { patches: [patch], cut, note: cut ? CUT : "" }
  })

export type Sessions = {
  get: (input: { sessionID: string }) => Promise<unknown>
  context: (input: { sessionID: string }) => Promise<unknown>
  list: (input: { parentID: string; limit: number }) => Promise<unknown>
}

type Info = { id: string; parentID?: string; location?: { directory: string } }
type Recorded = { file?: unknown; patch?: unknown; status?: unknown; additions?: number; deletions?: number }
type Message = {
  type?: string
  status?: string
  time?: { created?: number }
  content?: { type?: string; name?: string; time?: { created?: number }; state?: { status?: string; metadata?: { files?: unknown } } }[]
}
type Edit = { at: number; path: string; status: string; patch: string; additions: number; deletions: number }

/** OpenCode's tools that write files and record what each call changed. */
const EDITING = new Set(["edit", "write", "patch"])
const MAX_SESSIONS = 100

const shown = (folder: string, file: string) => {
  const to = relative(folder, file)
  return to && to !== ".." && !to.startsWith(`..${sep}`) && !isAbsolute(to) ? to.replaceAll("\\", "/") : file
}

/** The edits of an agent's session and of its subagents', the oldest first, and what of them OpenCode no longer hands out. */
async function recordedEdits(sessions: Sessions, sessionID: string) {
  const main = (await sessions.get({ sessionID })) as Info
  const folder = main.location?.directory ?? ""
  const family: Info[] = [{ ...main, id: sessionID }]
  const edits: Edit[] = []
  let summarised = false
  for (let next = 0; next < family.length; next++) {
    const session = family[next]!
    const listed = (await sessions.list({ parentID: session.id, limit: MAX_SESSIONS })) as { data?: Info[] }
    for (const child of listed.data ?? [])
      if (child.parentID === session.id && family.length < MAX_SESSIONS && !family.some((known) => known.id === child.id)) family.push(child)
    for (const message of (await sessions.context({ sessionID: session.id })) as Message[]) {
      if (message.type === "compaction" && message.status !== "failed" && message.status !== "running") summarised = true
      if (message.type !== "assistant") continue
      for (const part of message.content ?? []) {
        const files = part.state?.metadata?.files
        if (part.type !== "tool" || !EDITING.has(part.name ?? "") || part.state?.status !== "completed" || !Array.isArray(files)) continue
        for (const { file, patch, status, additions, deletions } of files as Recorded[]) {
          if (typeof file !== "string" || typeof patch !== "string") continue
          const path = shown(folder, resolve(session.location?.directory ?? folder, file))
          edits.push({ at: part.time?.created ?? message.time?.created ?? 0, path, status: status === "added" ? "added" : status === "deleted" ? "removed" : "modified", patch, additions: additions ?? 0, deletions: deletions ?? 0 })
        }
      }
    }
  }
  return { edits: edits.sort((a, b) => a.at - b.at), summarised }
}

export async function sessionChanges(sessions: Sessions, sessionID: string): Promise<Changes> {
  const { edits, summarised } = await recordedEdits(sessions, sessionID)
  const found = new Map<string, ChangedFile>()
  for (const { path, status, additions, deletions } of edits) {
    const file = found.get(path)
    if (!file) found.set(path, { path, status: status as ChangedFile["status"], additions, deletions })
    else {
      file.status = status === "removed" ? "removed" : file.status === "added" ? "added" : "modified"
      file.additions += additions
      file.deletions += deletions
    }
  }
  const files = [...found.values()].sort((a, b) => a.path.localeCompare(b.path))
  const note = [
    "It shares its folder, so this lists what its editing tools changed. Changes made by shell commands are not listed.",
    ...(summarised ? ["Changes from before its session was last summarised are not listed."] : []),
  ].join(" ")
  return { source: "session", files: files.slice(0, MAX_FILES), omitted: Math.max(0, files.length - MAX_FILES), note }
}

export async function sessionDiff(sessions: Sessions, sessionID: string, path: string): Promise<ChangeDiff> {
  const edits = (await recordedEdits(sessions, sessionID)).edits.filter((edit) => edit.path === path)
  if (!edits.length) throw missing(path)
  const patches: string[] = []
  let room = MAX_PATCH_BYTES
  let cut = false
  // The newest first: they are closest to what the file holds now.
  for (const edit of edits.toReversed()) {
    const at = edit.patch.search(/^@@ /m)
    if (at < 0) continue
    const whole = wholePatch(edit, edit.patch.slice(at))
    const size = Buffer.byteLength(whole)
    if (size > room) {
      cut = true
      if (!patches.length) patches.push(cutPatch(whole, room).patch)
      break
    }
    room -= size
    patches.unshift(whole)
  }
  return { patches, cut, note: cut ? (patches.length < edits.length ? "Older changes are left out (over 200 KB)" : CUT) : patches.length ? "" : "No text changes" }
}
