import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createGoalBranch, goalBranch, mergeStep, removeStepWorktree, removeThrowaway, repoTop, reviewRange, stepBranch, stepWorktree, throwaway, uncommitted } from "../src/goal-branches.ts"

const scratch = mkdtempSync(join(tmpdir(), "board-goal-git-"))
const before = process.env.XDG_DATA_HOME
beforeAll(() => void (process.env.XDG_DATA_HOME = join(scratch, "data")))
afterAll(() => {
  if (before === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = before
  rmSync(scratch, { recursive: true, force: true })
})

const git = (directory: string, ...args: string[]) => execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" }).trim()

const write = (directory: string, file: string, content: string) => writeFileSync(join(directory, file), content)
const commit = (directory: string, file: string, content: string) => {
  write(directory, file, content)
  git(directory, "add", "-A")
  git(directory, "commit", "-q", "-m", `write ${file}`)
}

let repos = 0
function repository() {
  const directory = join(scratch, `repo${++repos}`)
  mkdirSync(directory)
  git(directory, "init", "-q", "-b", "main")
  git(directory, "config", "user.name", "Test")
  git(directory, "config", "user.email", "test@example.com")
  git(directory, "config", "core.autocrlf", "false")
  commit(directory, "a.txt", "one\n")
  return directory
}

/** Everything of the user's checkout that a goal must leave alone. */
const checkout = (directory: string) => [git(directory, "rev-parse", "HEAD"), git(directory, "rev-parse", "main"), git(directory, "symbolic-ref", "HEAD"), git(directory, "status", "--porcelain")]

describe("goal branches", () => {
  test("finds a repository only where there is a commit", async () => {
    const directory = repository()
    expect(await repoTop(directory)).toBeTruthy()
    const bare = mkdtempSync(join(scratch, "plain-"))
    expect(await repoTop(bare)).toBeUndefined()
    git(bare, "init", "-q")
    expect(await repoTop(bare)).toBeUndefined()
  })

  test("gives each step a worktree from the goal's branch", async () => {
    const directory = repository()
    await createGoalBranch(directory, "g")
    const one = await stepWorktree(directory, "g", "one")
    const two = await stepWorktree(directory, "g", "two")
    expect([git(one.directory, "branch", "--show-current"), git(two.directory, "branch", "--show-current")]).toEqual([stepBranch("g", "one"), stepBranch("g", "two")])
    expect(one.directory).not.toBe(two.directory)
    expect(one.base).toBe(git(directory, "rev-parse", goalBranch("g")))
    // Asked again, a new agent gets what is there, work and all.
    write(one.directory, "half.txt", "half")
    const again = await stepWorktree(directory, "g", "one")
    expect(again.directory).toBe(one.directory)
    expect(await uncommitted(again.directory)).toEqual(["half.txt"])
  })

  test("merges passed steps into the goal's branch and leaves the user's checkout alone", async () => {
    const directory = repository()
    await createGoalBranch(directory, "g")
    write(directory, "draft.txt", "the user's own work")
    const untouched = checkout(directory)
    const one = await stepWorktree(directory, "g", "one")
    const two = await stepWorktree(directory, "g", "two")
    commit(one.directory, "one.txt", "1\n")
    commit(two.directory, "two.txt", "2\n")
    expect(await mergeStep(directory, "g", "one", "First")).toBeUndefined()
    expect(await mergeStep(directory, "g", "two", "Second")).toBeUndefined()
    expect(git(directory, "ls-tree", "--name-only", goalBranch("g")).split("\n")).toEqual(["a.txt", "one.txt", "two.txt"])
    expect(git(directory, "log", "--format=%s", "-1", goalBranch("g"))).toBe("Merge step two: Second")
    expect(checkout(directory)).toEqual(untouched)
    // Merged once, there is nothing more to do.
    const head = git(directory, "rev-parse", goalBranch("g"))
    expect(await mergeStep(directory, "g", "two", "Second")).toBeUndefined()
    expect(git(directory, "rev-parse", goalBranch("g"))).toBe(head)
  })

  test("reports what conflicts and changes nothing, until the worker has merged the goal's branch", async () => {
    const directory = repository()
    await createGoalBranch(directory, "g")
    const one = await stepWorktree(directory, "g", "one")
    const two = await stepWorktree(directory, "g", "two")
    commit(one.directory, "a.txt", "from one\n")
    commit(two.directory, "a.txt", "from two\n")
    await mergeStep(directory, "g", "one", "First")
    const head = git(directory, "rev-parse", goalBranch("g"))
    expect(await mergeStep(directory, "g", "two", "Second")).toEqual(["a.txt"])
    expect(git(directory, "rev-parse", goalBranch("g"))).toBe(head)

    expect(() => git(two.directory, "merge", goalBranch("g"))).toThrow()
    commit(two.directory, "a.txt", "from both\n")
    expect((await reviewRange(directory, "g", "two")).base).toBe(head)
    expect(await mergeStep(directory, "g", "two", "Second")).toBeUndefined()
    expect(git(directory, "show", `${goalBranch("g")}:a.txt`)).toBe("from both")
  })

  test("does not move the goal's branch under a folder that has it checked out", async () => {
    const directory = repository()
    await createGoalBranch(directory, "g")
    const one = await stepWorktree(directory, "g", "one")
    commit(one.directory, "one.txt", "1\n")
    git(directory, "checkout", "-q", goalBranch("g"))
    await expect(mergeStep(directory, "g", "one", "First")).rejects.toThrow("is checked out in")
  })

  test("removes a step's worktree only when it is clean and merged", async () => {
    const directory = repository()
    await createGoalBranch(directory, "g")
    const one = await stepWorktree(directory, "g", "one")
    commit(one.directory, "one.txt", "1\n")
    expect(await removeStepWorktree(directory, "g", "one", one.directory)).toBe(false)
    await mergeStep(directory, "g", "one", "First")
    write(one.directory, "notes.txt", "not committed")
    expect(await removeStepWorktree(directory, "g", "one", one.directory)).toBe(false)
    expect(readFileSync(join(one.directory, "notes.txt"), "utf8")).toBe("not committed")
    rmSync(join(one.directory, "notes.txt"))
    expect(await removeStepWorktree(directory, "g", "one", one.directory)).toBe(true)
    expect(existsSync(one.directory)).toBe(false)
    expect(git(directory, "branch", "--list", stepBranch("g", "one"))).toBe("")
    expect(git(directory, "show", `${goalBranch("g")}:one.txt`)).toBe("1")
  })

  test("removes a clean worktree of abandoned work and keeps its branch", async () => {
    const directory = repository()
    await createGoalBranch(directory, "g")
    const one = await stepWorktree(directory, "g", "one")
    commit(one.directory, "one.txt", "1\n")
    write(one.directory, "one.txt", "half")
    expect(await removeStepWorktree(directory, "g", "one", one.directory, { abandoned: true })).toBe(false)
    git(one.directory, "checkout", "--", "one.txt")
    expect(await removeStepWorktree(directory, "g", "one", one.directory, { abandoned: true })).toBe(true)
    expect(git(directory, "show", `${stepBranch("g", "one")}:one.txt`)).toBe("1")
  })

  test("gives a reviewer a throwaway copy, and moves it to the new work of the next round", async () => {
    const directory = repository()
    await createGoalBranch(directory, "g")
    const one = await stepWorktree(directory, "g", "one")
    commit(one.directory, "one.txt", "1\n")
    const copy = await throwaway(directory, "goal-g-one-review", stepBranch("g", "one"))
    expect(readFileSync(join(copy.directory, "one.txt"), "utf8")).toBe("1\n")
    write(copy.directory, "one.txt", "scribble")
    write(copy.directory, "junk.txt", "junk")
    commit(one.directory, "one.txt", "2\n")
    const next = await throwaway(directory, "goal-g-one-review", stepBranch("g", "one"))
    expect(next.directory).toBe(copy.directory)
    expect(readFileSync(join(next.directory, "one.txt"), "utf8")).toBe("2\n")
    expect(await uncommitted(next.directory)).toEqual([])
    await removeThrowaway(directory, next.directory)
    expect(existsSync(next.directory)).toBe(false)
  })

  test("makes a worktree deleted by hand again, and leaves the human's missing ones known", async () => {
    const directory = repository()
    const theirs = join(scratch, `theirs${repos}`)
    git(directory, "worktree", "add", "-q", "-b", "theirs", theirs)
    rmSync(theirs, { recursive: true, force: true })
    await createGoalBranch(directory, "g")
    const one = await stepWorktree(directory, "g", "one")
    commit(one.directory, "one.txt", "1\n")
    rmSync(one.directory, { recursive: true, force: true })
    const again = await stepWorktree(directory, "g", "one")
    expect(readFileSync(join(again.directory, "one.txt"), "utf8")).toBe("1\n")
    const copy = await throwaway(directory, "goal-g-one-review", stepBranch("g", "one"))
    await removeThrowaway(directory, copy.directory)
    expect(git(directory, "worktree", "list")).toContain("[theirs]")
    expect(git(directory, "worktree", "list")).not.toContain("goal-g-one-review")
  })

  test("puts a goal started in a subfolder into the same folder of the copy", async () => {
    const directory = repository()
    mkdirSync(join(directory, "sub"))
    commit(directory, "sub/s.txt", "s\n")
    await createGoalBranch(join(directory, "sub"), "g")
    const one = await stepWorktree(join(directory, "sub"), "g", "one")
    expect(existsSync(join(one.inside, "s.txt"))).toBe(true)
    expect(one.inside).not.toBe(one.directory)
  })
})
