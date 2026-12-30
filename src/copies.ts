import { execFile } from "node:child_process"
import { mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)

export const git = async (directory: string, ...args: string[]) => {
  try {
    return (await run("git", ["-C", directory, ...args], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 })).stdout.trim()
  } catch (error) {
    const said = (error as { stderr?: string }).stderr?.trim()
    throw new Error(`git ${args[0]} failed: ${said || (error instanceof Error ? error.message : String(error))}`)
  }
}

export type Copy = { directory: string; branch?: string; base: string }

/** Where the copies of a project are kept: outside the project, so that its tools do not find the files twice. */
export const copiesDir = (project: string) => join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "opencode", "the-board", "copies", basename(project).replace(/[^\w.-]+/g, "-") || "project")

/** The commit a folder is on, or undefined where there is no repository with one. */
export const headOf = (directory: string) => git(directory, "rev-parse", "--verify", "HEAD").catch(() => undefined)

/**
 * A git worktree of the repository `directory` is in, at the commit it is on. With `branch` it gets a new branch to work on;
 * without, it is on no branch, for work nobody keeps. Undefined outside a repository.
 */
export async function createCopy(input: { directory: string; name: string; branch?: string; under?: string }): Promise<Copy | undefined> {
  const base = await headOf(input.directory)
  if (!base) return undefined
  const top = await git(input.directory, "rev-parse", "--show-toplevel")
  const directory = join(input.under ?? copiesDir(top), input.name)
  mkdirSync(dirname(directory), { recursive: true })
  await git(input.directory, "worktree", "add", ...(input.branch ? ["-b", input.branch] : ["--detach"]), directory, base)
  return { directory, ...(input.branch ? { branch: input.branch } : {}), base }
}

/** Whether a folder has changes that are not committed. A copy starts from the last commit, so these are not in it. */
export const isDirty = async (directory: string) => (await git(directory, "status", "--porcelain")) !== ""
