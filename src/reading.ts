/**
 * What a session on READING_RULES may open. Its reviewer may be steered by a stranger's text, and what it hands in can be
 * posted. OpenCode's own rules check a path as it is written, so a link leads anywhere, and they know nothing of what a
 * folder holds. The board therefore looks at every call of such a session itself.
 */
import { readdirSync, readFileSync, readlinkSync, realpathSync, statSync, unlinkSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { TOKEN_FILE } from "./guard.js"
import type { PermissionRule } from "./roles.js"

/** Whether these are READING_RULES. OpenCode keeps them with the session, over a restart too. */
export const isReading = (rules: PermissionRule[] | undefined) =>
  !!rules?.some((rule) => rule.action === "*" && rule.resource === "*" && rule.effect === "deny") && rules.some((rule) => rule.action === "board_result" && rule.effect === "allow")

const TOOLS = ["read", "grep", "glob", "board_change_read", "board_result", "board_ask"]
export const FILE_TOOLS = ["read", "grep", "glob"]

/** Folders and files that hold credentials, wherever they are. */
const SECRET_FOLDER = /^(\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|AppData|Application Data|Keychains)$/i
const SECRET_FILE = /^(\.netrc|_netrc|\.git-credentials|\.npmrc|\.pypirc|\.env(\.(?!(example|sample|template|dist)$).+)?|\.credentials\.json|id_(rsa|dsa|ecdsa|ed25519)(_sk)?)$/i
/** Keys and passwords by their names. Source code called `secrets` is what a review has to read. */
const SECRET_NAME = /\.(pem|key|pfx|p12|kdbx|ppk|tfstate|tfstate\.backup)$|^(credentials.*\.json|\.pgpass|\.htpasswd|\.envrc)$|^secrets\.(?!(.*\.)?(ts|tsx|js|jsx|mjs|cjs|go|rs|java|kt|cs|swift|c|cpp|h)$)/i
const SECRET_PATH = /[\\/](opencode[\\/](auth\.json|opencode[^\\/]*\.db[^\\/]*)|\.codex[\\/]auth\.json|\.config[\\/]gcloud([\\/]|$))/i
/** In a home folder, or above one, whatever is hidden or an application's own is left alone, known or not. */
const PERSONAL = /^(\..*|AppData|Application Data|Library)$/i

/** OpenCode adds these of the folders down to a file that is read to the conversation, links followed. */
const INSTRUCTIONS = ["AGENTS.md", "CLAUDE.md"]
/** How much a search is looked through before it is taken to be too large to vouch for. */
const MOST = 100_000

type Folder = { path: string; home: boolean }

/** As Node has it: $HOME where there is one. Bun keeps the value it started with. In an object for the tests, as Windows has no such variable. */
export const user = { home: () => (process.platform !== "win32" && process.env.HOME) || homedir() }

const fold = (path: string) => (process.platform === "linux" ? path : path.toLowerCase())
const inside = (folder: string, path: string) => {
  const to = relative(fold(folder), fold(path))
  return to !== ".." && !to.startsWith(`..${sep}`) && !isAbsolute(to)
}
const real = (path: string) => {
  try {
    return realpathSync.native(path)
  } catch {
    return undefined
  }
}

/** Why a path with no link left in it is not opened, or undefined when it may be. */
function barred(path: string, folder: Folder) {
  if (!inside(folder.path, path)) return "leads outside your folder"
  const parts = relative(folder.path, path).split(sep).filter(Boolean)
  if (folder.home && parts.some((part) => PERSONAL.test(part))) return "is hidden or an application's own, in a home folder"
  // A repository's own files hold remote addresses with tokens in them, in more places than `config`.
  if (parts.some((part) => part.toLowerCase() === ".git")) return "is git's own"
  const name = parts.at(-1) ?? ""
  if (parts.some((part) => SECRET_FOLDER.test(part)) || SECRET_FILE.test(name) || SECRET_NAME.test(name) || SECRET_PATH.test(path) || TOKEN_FILE.test(path)) return "is a place for credentials"
}

/** Whether a folder holds all that is the person's: a whole drive, their home folder or one above it. */
export function tooWide(directory: string, home = user.home()) {
  const path = real(directory) ?? directory
  return dirname(path) === path || inside(path, real(home) ?? home)
}

/** The folder an audit reads where the project is too wide, as typed in the Audit form. */
export function auditFolder(typed: string | undefined, directory: string, home = user.home()) {
  const text = typed?.trim()
  if (!text) throw new Error("This project is your home folder or above it. Give a folder below it to audit.")
  const project = real(directory) ?? directory
  const found = real(resolve(project, text.replace(/^~(?=$|[\\/])/, home)))
  if (!found || !statSync(found).isDirectory()) throw new Error(`There is no folder "${text}".`)
  if (!inside(project, found) || tooWide(found, home)) throw new Error(`"${text}" is not a folder below ${project}, or it holds your home folder.`)
  const why = barred(found, { path: project, home: true })
  if (why) throw new Error(`"${text}" ${why}.`)
  return found
}

/** What a path argument can mean, with `..` taken before a link or after it. A string says why there is nothing to open. */
function targets(path: string, directory: string): string[] | string {
  if (path.startsWith("~")) return "starts with ~: give a path from your folder"
  // Looking such a path up would already reach out to the server it names.
  if (process.platform === "win32" && /^[\\/]{2}/.test(path)) return "is a network or device path"
  const found = [resolve(directory, path), isAbsolute(path) ? path : `${directory}${sep}${path}`].map(real)
  if (found.includes(undefined)) return "does not exist in your folder, or cannot be resolved"
  return [...new Set(found as string[])]
}

const braces = (pattern: string): string[] => {
  const group = pattern.match(/\{([^{}]*)\}/)
  if (!group) return [pattern]
  return group[1]!.split(",").flatMap((part) => braces(pattern.slice(0, group.index) + part + pattern.slice(group.index! + group[0].length)))
}

/** Whether a glob could name something outside the folder it is matched in. */
const climbs = (pattern: string) =>
  pattern.length > 200 || pattern.split("{").length > 5 || pattern.includes("\\") || braces(pattern).some((one) => one.includes("..") || /^!?([\\/~]|[A-Za-z]:)/.test(one))

/** The endings a grep is held to by an include such as `*.ts` or `*.{ts,tsx}`, or undefined for any other. */
const endings = (include: string | undefined) => {
  const match = include?.match(/^(?:\*\*\/)?\*\.(?:(\w+)|\{([\w,]+)\})$/)
  return match ? (match[1] ?? match[2]!).split(",").map((ending) => `.${ending.toLowerCase()}`) : undefined
}

/**
 * The first thing under `root` that a search must not go through. `hidden` says whether the search sees hidden names, and
 * `only` which endings of files it opens: a file it does not open is no matter, a folder or a link always is.
 */
async function blocker(root: string, folder: Folder, { hidden, only }: { hidden: boolean; only?: string[] }) {
  const folders = [root]
  let seen = 0
  for (let at = 0; at < folders.length; at++) {
    const entries = await readdir(folders[at]!, { withFileTypes: true }).catch(() => undefined)
    if (!entries) return `${relative(folder.path, folders[at]!) || "."}, which cannot be listed`
    for (const entry of entries) {
      if (++seen > MOST) return `more than ${MOST} files`
      // OpenCode's search leaves `.git` folders out itself. A `.git` file, as a copy has one, holds a path and no more.
      if ((!hidden && entry.name.startsWith(".")) || (entry.name === ".git" && !entry.isSymbolicLink())) continue
      const path = join(folders[at]!, entry.name)
      const name = relative(folder.path, path)
      if (entry.isSymbolicLink()) {
        // A link to nothing has nothing to give, unless it points out.
        const target = real(path) ?? resolve(folders[at]!, readlinkSync(path))
        const why = barred(target, folder)
        if (why) return `the link ${name}, which ${why}`
        continue
      }
      const why = barred(path, folder)
      if (entry.isDirectory()) {
        if (why) return `${name}, which ${why}`
        folders.push(path)
      } else if (why && (!only || only.some((ending) => entry.name.toLowerCase().endsWith(ending)))) return `${name}, which ${why}`
    }
  }
}

/** The instruction file that reading `path` would bring in and that may not be opened. */
function instructions(path: string, directory: string, folder: Folder) {
  for (let at = statSync(path).isDirectory() ? path : dirname(path); fold(at) !== fold(folder.path) && fold(at) !== fold(directory) && (inside(folder.path, at) || inside(directory, at)); at = dirname(at))
    for (const name of INSTRUCTIONS) {
      const found = real(join(at, name))
      const why = found && barred(found, folder)
      if (why) return `reading this brings in ${relative(folder.path, join(at, name))}, which ${why}`
    }
}

/**
 * Why a call of a reading session is refused, or undefined when it may run. `directory` is where the session is, which
 * its relative paths are taken from, and `held` the folder it was started for.
 */
export async function readingRefusal(tool: string, input: unknown, at: string | undefined, home = user.home(), held = at): Promise<string | undefined> {
  if (!TOOLS.includes(tool)) return `This session only reads: it has ${TOOLS.join(", ")}.`
  const { path, pattern, include, hidden, wish } = (input ?? {}) as Record<string, unknown>
  if (tool === "board_ask") return wish === undefined ? undefined : "A session that only reads proposes no standing wish: ask without `wish`."
  if (!FILE_TOOLS.includes(tool)) return
  const root = held && real(held)
  // Windows can give a folder by a short name (RUNNER~1), and what is found in it by the long one.
  const directory = at && (real(at) ?? at)
  // Where the folder is not the session's own, a relative path starts elsewhere, so the refusal names it.
  const refused = (why: string) => `This session only reads inside its own folder, and no credentials: ${why}.${root && directory && root !== directory ? ` Your folder is ${root}: give a full path inside it.` : ""}`
  if (!directory || !root) return refused("its folder cannot be resolved")
  const folder = { path: root, home: inside(root, real(home) ?? home) }
  if (path !== undefined && typeof path !== "string") return refused("`path` is not a path")
  if (tool === "read" && !path) return refused("`path` is missing")
  const glob = tool === "glob" ? pattern : include
  if (tool === "glob" && typeof glob !== "string") return refused("`pattern` is missing")
  if (glob !== undefined && (typeof glob !== "string" || climbs(glob))) return refused("a pattern names files below the folder searched, without .. or a leading /")
  const asked = path && isAbsolute(path) && inside(at!, resolve(path)) && !path.split(/[\\/]/).includes("..") ? join(directory, relative(at!, path)) : path || "."
  const found = targets(asked, directory)
  if (typeof found === "string") return refused(`${JSON.stringify(path)} ${found}`)
  for (const target of found) {
    const why = barred(target, folder)
    if (why) return refused(`${JSON.stringify(path ?? ".")} ${why}`)
    if (tool === "read") {
      const brought = instructions(target, directory, folder) ?? instructions(resolve(directory, asked), directory, folder)
      if (brought) return refused(brought)
    } else if (statSync(target).isDirectory()) {
      // A glob leaves hidden names out unless it is told otherwise or names one.
      const block = await blocker(target, folder, tool === "grep" ? { hidden: true, only: endings(glob as string | undefined) } : { hidden: hidden === true || /(^|[/{,])\./.test(glob as string) })
      if (block) return refused(`this search would go through ${block}. Give a narrower \`path\`${tool === "grep" ? ", or an `include` such as \"*.ts\" that leaves such files out" : ""}`)
    }
  }
}

/**
 * Puts what a reading session is told in place of what OpenCode put together, which holds the human's own: their global
 * and configured instruction files, their agent prompt and their references. Of instruction files only its folder's
 * stays, and OpenCode's notices of changed instructions go. The board adds its rules and the role after this.
 */
export function keepToFolder(request: { system: { type: "text"; text: string }[]; messages: { role: string; metadata?: Record<string, unknown> }[] }, held: string | undefined, directory = held) {
  const root = held && real(held)
  const open = (path: string) => {
    const found = root ? real(path) : undefined
    return found && !barred(found, { path: root!, home: false }) && statSync(found).isFile() ? found : undefined
  }
  let own: string | undefined
  // As OpenCode does: CLAUDE.md counts where there is no AGENTS.md.
  for (const name of root ? INSTRUCTIONS : []) {
    const found = open(join(root!, name))
    if (!found) continue
    own = `Instructions from: ${join(held!, name)}\n${readFileSync(found, "utf8")}`
    break
  }
  const where = held === directory ? `Working directory: ${held}` : `Your folder is ${held}. A relative path starts at ${directory}, so give full paths inside your folder.`
  const base = `You are a coding agent in OpenCode. This session reads code and reports on it.\n\n${where}\nPlatform: ${process.platform}`
  request.system.splice(0, request.system.length, { type: "text", text: [base, own].filter(Boolean).join("\n\n") })
  // With a file that is read, OpenCode brings in the instruction files of the folders above it, up to the session's.
  const brought = (message: (typeof request.messages)[number]) => (message.metadata?.instruction as { paths?: string[] } | undefined)?.paths
  request.messages.splice(0, request.messages.length, ...request.messages.filter((message) => message.role !== "system" && (brought(message) ?? []).every(open)))
}

/**
 * Removes the links of a copy made for a reading session that lead to what it may not open. OpenCode's own rules, which
 * are all that holds the session while the plugin is not loaded, let a link in the folder lead anywhere.
 */
export function dropOutsideLinks(copy: string) {
  const folder = { path: realpathSync.native(copy), home: false }
  const folders = [folder.path]
  for (let at = 0; at < folders.length; at++)
    for (const entry of readdirSync(folders[at]!, { withFileTypes: true })) {
      const path = join(folders[at]!, entry.name)
      if (entry.isDirectory() && entry.name !== ".git") folders.push(path)
      if (!entry.isSymbolicLink()) continue
      const target = real(path)
      if (!target || barred(target, folder)) unlinkSync(path)
    }
}
