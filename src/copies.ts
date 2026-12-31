import { execFile } from "node:child_process"
import { existsSync, mkdirSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)

const verbOf = (args: string[]) => args.find((arg) => !arg.startsWith("-") && !arg.includes("="))
const NETWORK = new Set(["clone", "fetch", "ls-remote", "pull", "push"])
/** How long a command that talks to a host may take. */
export const timeLimit = (args: string[]) => (NETWORK.has(verbOf(args) ?? "") ? 120_000 : undefined)

/** What git prints, untouched. `input` goes to its standard input. */
export const gitOutput = async (directory: string, args: string[], { env, input, timeoutMs = timeLimit(args) }: { env?: Record<string, string>; input?: string; timeoutMs?: number } = {}) => {
  try {
    // In English, so that what git says can be told apart.
    const running = run("git", ["-C", directory, ...args], { env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", ...env }, timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
    if (input !== undefined) running.child.stdin?.end(input)
    return (await running).stdout
  } catch (error) {
    // Cut off for its size, git has said no more than a warning about line endings.
    const cut = (error as { code?: unknown }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
    const said = cut ? undefined : (error as { stderr?: string }).stderr?.trim()
    const why = !cut && timeoutMs && (error as { killed?: boolean }).killed ? `no answer in ${timeoutMs / 1000} seconds` : said || (error instanceof Error ? error.message : String(error))
    throw new Error(`git ${verbOf(args)} failed: ${why}`)
  }
}

export const git = async (directory: string, ...args: string[]) => (await gitOutput(directory, args)).trim()

export type Copy = { directory: string; branch?: string; base: string }

/** Where the copies of a project are kept: outside the project, so that its tools do not find the files twice. */
export const copiesDir = (project: string) => join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "opencode", "the-board", "copies", basename(project).replace(/[^\w.-]+/g, "-") || "project")

/** Where work the human starts from `directory` begins: in the project's main folder when `directory` is an agent's copy. */
export function startFolder(directory: string, main: string) {
  const copies = dirname(copiesDir(main))
  if (!existsSync(copies) || !existsSync(directory)) return directory
  const inside = relative(realpathSync.native(copies), realpathSync.native(directory))
  return inside && !/^\.\.([\\/]|$)/.test(inside) && !isAbsolute(inside) ? main : directory
}

/** The commit a folder is on, or undefined where there is no repository with one. */
export const headOf = (directory: string) =>
  git(directory, "rev-parse", "--verify", "HEAD").catch((error: Error) => {
    // No repository, no commit yet, or no git. A repository git refuses to read is an error: an agent must not edit it in place instead.
    if (/not a git repository|Needed a single revision|ENOENT/i.test(error.message)) return undefined
    throw error
  })

/** The git folder that the repository and all its worktrees share. */
const sharedGitDir = async (directory: string) => resolve(directory, await git(directory, "rev-parse", "--git-common-dir"))

/**
 * A git worktree of the repository `directory` is in, at the commit it is on. With `branch` it gets a new branch to work on;
 * without, it is on no branch, for work nobody keeps. Undefined outside a repository.
 */
export async function createCopy(input: { directory: string; name: string; branch?: string; under?: string; at?: string }): Promise<Copy | undefined> {
  const base = input.at ?? (await headOf(input.directory))
  if (!base) return undefined
  // Named after the repository's own folder, also when `directory` is in another worktree of it.
  const shared = await sharedGitDir(input.directory)
  const directory = join(input.under ?? copiesDir(basename(shared) === ".git" ? dirname(shared) : shared), input.name)
  mkdirSync(dirname(directory), { recursive: true })
  await git(input.directory, "worktree", "add", ...(input.branch ? ["-b", input.branch] : ["--detach"]), directory, base)
  return { directory, ...(input.branch ? { branch: input.branch } : {}), base }
}

/** The folder of a copy that matches `directory` in the original, or the copy's root where its commit has no such folder. */
export async function folderIn(copy: Copy, directory: string) {
  const folder = resolve(copy.directory, await git(directory, "rev-parse", "--show-prefix"))
  return existsSync(folder) ? folder : copy.directory
}

/** Whether a folder has changes that are not committed. A copy starts from the last commit, so these are not in it. */
export const isDirty = async (directory: string) => (await git(directory, "status", "--porcelain")) !== ""

/** Whether a commit is also on a branch other than `own`: then removing a copy and its branch loses nothing. */
export async function isMerged(directory: string, commit: string, own?: string) {
  const branches = await git(directory, "for-each-ref", `--contains=${commit}`, "--format=%(refname)", "refs/heads")
  return branches.split("\n").some((branch) => branch !== "" && branch !== `refs/heads/${own}`)
}

/** Removes a copy, and with `branch` its branch too. Without `discard`, git keeps a copy with changes that are not committed. */
export async function removeCopy(copy: Pick<Copy, "directory" | "branch">, { discard = false, branch = false } = {}) {
  const shared = await sharedGitDir(copy.directory)
  await git(shared, "worktree", "remove", ...(discard ? ["--force"] : []), copy.directory)
  if (branch && copy.branch) await git(shared, "branch", "-D", copy.branch)
}
