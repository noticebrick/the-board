import { execFile } from "node:child_process"
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { copiesDir, git, gitOutput, headOf, type Copy } from "./copies.js"

// git cannot hold both `goal/x` and `goal/x/y`, so the steps of a goal have branches beside its own.
export const goalBranch = (goal: string) => `goal/${goal}`
export const stepBranch = (goal: string, step: string) => `goal-step/${goal}/${step}`

/** A worktree of a goal: its top folder is `directory`, and `inside` is the folder in it that the goal was started in. */
export type Tree = Copy & { inside: string }

/** The top folder of the repository `directory` is in, or undefined where there is none with a commit. */
export const repoTop = async (directory: string) => ((await headOf(directory)) ? git(directory, "rev-parse", "--show-toplevel") : undefined)

const commitOf = (directory: string, ref: string) => git(directory, "rev-parse", "--verify", `${ref}^{commit}`)

const exists = (directory: string, branch: string) =>
  commitOf(directory, `refs/heads/${branch}`).then(
    () => true,
    () => false,
  )

const contains = (directory: string, branch: string, commit: string) =>
  git(directory, "merge-base", "--is-ancestor", commit, branch).then(
    () => true,
    () => false,
  )

/** Makes the goal's branch at the commit `directory` is on. One that is there stays where it is. */
export async function createGoalBranch(directory: string, goal: string) {
  const branch = goalBranch(goal)
  if (!(await exists(directory, branch))) await git(directory, "branch", branch, "HEAD")
  return branch
}

/** The full name of a path, also of one that is gone: Windows may know the folders above it by a short name such as RUNNER~1. */
const real = (path: string): string => (existsSync(path) ? realpathSync.native(path) : dirname(path) === path ? path : join(real(dirname(path)), basename(path)))

const same = (a: string, b: string) => real(a).toLowerCase() === real(b).toLowerCase()

async function worktrees(directory: string) {
  const list = await git(directory, "worktree", "list", "--porcelain")
  return list.split(/\n\n+/).flatMap((block) => {
    const path = /^worktree (.+)$/m.exec(block)?.[1]
    return path ? [{ path, branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] }] : []
  })
}

/** Forgets one worktree whose folder was deleted by hand. `git worktree prune` would forget the human's missing ones too. */
const forget = async (directory: string, path: string) => {
  // By the name git has for it, which it cannot match to another once the folder is gone.
  const known = (await worktrees(directory)).find((tree) => same(tree.path, path))
  return git(directory, "worktree", "remove", "--force", known?.path ?? path)
}

async function place(directory: string, name: string) {
  const top = await git(directory, "rev-parse", "--show-toplevel")
  const prefix = await git(directory, "rev-parse", "--show-prefix")
  const path = join(copiesDir(top), name)
  mkdirSync(copiesDir(top), { recursive: true })
  if (!existsSync(path) && (await worktrees(directory)).some((tree) => same(tree.path, path))) await forget(directory, path)
  return { path, at: (base: string, branch?: string): Tree => ({ directory: path, ...(branch ? { branch } : {}), base, inside: prefix && existsSync(join(path, prefix)) ? join(path, prefix) : path }) }
}

/**
 * The worktree a step is worked on in, on a branch of its own from the goal's branch. One that is there is used again, so a
 * new agent goes on where the last one stopped.
 */
export async function stepWorktree(directory: string, goal: string, step: string) {
  const branch = stepBranch(goal, step)
  const target = await place(directory, `goal-${goal}-${step}`)
  const held = (await worktrees(directory)).find((tree) => tree.branch === branch)
  if (held && !same(held.path, target.path)) throw new Error(`The branch ${branch} is checked out in ${held.path}. Switch that folder to another branch.`)
  if (!held) {
    const fresh = !(await exists(directory, branch))
    await git(directory, "worktree", "add", ...(fresh ? ["-b", branch, target.path, goalBranch(goal)] : [target.path, branch]))
  }
  return target.at(await git(directory, "merge-base", branch, goalBranch(goal)), branch)
}

/**
 * A throwaway copy of `ref` that is on no branch, for work nobody keeps. An earlier one of the same name is moved to where
 * `ref` is now.
 */
export async function throwaway(directory: string, name: string, ref: string) {
  const target = await place(directory, name)
  const commit = await commitOf(directory, ref)
  if ((await worktrees(directory)).some((tree) => same(tree.path, target.path))) {
    await git(target.path, "checkout", "--force", "--detach", commit)
    await git(target.path, "clean", "-fd")
  } else await git(directory, "worktree", "add", "--detach", target.path, commit)
  return target.at(commit)
}

/** What a review of the step looks at: the commits its branch adds to the goal's. */
export const reviewRange = async (directory: string, goal: string, step: string) => ({
  base: await git(directory, "merge-base", goalBranch(goal), stepBranch(goal, step)),
  head: await commitOf(directory, stepBranch(goal, step)),
})

/** The files changed in `folder` since its branch left the goal's, named from that folder. */
export const changedFiles = async (folder: string, goal: string) =>
  (await gitOutput(folder, ["diff", "--name-only", "--no-renames", "--relative", "-z", `${goalBranch(goal)}...HEAD`])).split("\0").filter(Boolean)

/** What is not committed in a worktree, as git lists it. */
export async function uncommitted(tree: string) {
  const status = await git(tree, "status", "--porcelain")
  return status ? status.split("\n").map((line) => line.trim().replace(/^\S+\s+/, "")) : []
}

/** `merge-tree` exits 1 when the two conflict, and says what on its output. */
const mergeTree = (directory: string, into: string, from: string) =>
  new Promise<{ tree: string; conflicts: string[] }>((resolve, reject) => {
    execFile("git", ["-C", directory, "merge-tree", "--write-tree", "--name-only", "--no-messages", into, from], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && error.code !== 1) return reject(new Error(`git merge-tree failed: ${stderr.trim() || error.message}`))
      const [tree = "", ...files] = stdout.trim().split("\n")
      resolve({ tree, conflicts: error ? [...new Set(files.filter(Boolean))] : [] })
    })
  })

/**
 * Merges a step's branch into the goal's branch without a checkout, so the folder the human works in stays as it is.
 * Returns the files that conflict, and then nothing has changed.
 */
export async function mergeStep(directory: string, goal: string, step: string, title: string): Promise<string[] | undefined> {
  const into = goalBranch(goal)
  const from = stepBranch(goal, step)
  if (await contains(directory, into, from)) return undefined
  const holder = (await worktrees(directory)).find((tree) => tree.branch === into)
  if (holder) throw new Error(`The branch ${into} is checked out in ${holder.path}. Switch that folder to another branch.`)
  const [ours, theirs] = [await commitOf(directory, into), await commitOf(directory, from)]
  const merged = await mergeTree(directory, ours, theirs)
  if (merged.conflicts.length) return merged.conflicts
  const commit = await git(directory, "commit-tree", merged.tree, "-p", ours, "-p", theirs, "-m", `Merge step ${step}: ${title}`)
  // Fails when the branch has moved since it was read, and the merge is made again.
  await git(directory, "update-ref", `refs/heads/${into}`, commit, ours)
  return undefined
}

/**
 * Removes a step's worktree when everything in it is committed and on the goal's branch, and then the step's branch too.
 * With `abandoned` the work need not be merged: it stays on the step's branch. False when the worktree stays.
 */
export async function removeStepWorktree(directory: string, goal: string, step: string, tree: string, { abandoned = false } = {}) {
  const branch = stepBranch(goal, step)
  const merged = await contains(directory, goalBranch(goal), branch)
  const dropBranch = async () => {
    if (merged) await git(directory, "branch", "-D", branch).catch(() => undefined)
    return true
  }
  if (!existsSync(tree)) {
    await forget(directory, tree).catch(() => undefined)
    return dropBranch()
  }
  if (!abandoned && !merged) return false
  if ((await uncommitted(tree)).length) return false
  // git refuses a worktree with changes of its own accord, and one whose files are in use stays too.
  return git(directory, "worktree", "remove", tree).then(dropBranch, () => false)
}

export async function removeThrowaway(directory: string, tree: string) {
  await forget(directory, tree).catch(async () => {
    rmSync(tree, { recursive: true, force: true })
    await forget(directory, tree).catch(() => undefined)
  })
}
