import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { copiesDir, createCopy, folderIn, headOf, isDirty, isMerged, removeCopy } from "../src/copies.ts"
import { sweepCopies, REST_MS, type Sweep } from "../src/copy-sweep.ts"
import { AgentRoleStore, type Access, type AgentRole } from "../src/roles.ts"
import { commit, git, repository } from "./repository.ts"

const under = () => mkdtempSync(join(tmpdir(), "board-copies-"))
const branches = (repo: string) => git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n")

describe("a copy of a repository", () => {
  test("starts on a new branch at the commit the folder is on", async () => {
    const repo = repository()
    const copy = (await createCopy({ directory: repo, name: "one", branch: "board/one", under: under() }))!
    expect(copy).toMatchObject({ branch: "board/one", base: git(repo, "rev-parse", "HEAD") })
    expect(existsSync(join(copy.directory, "src/a.txt"))).toBe(true)
    expect(git(copy.directory, "branch", "--show-current")).toBe("board/one")
  })

  test("is on no branch when none is asked for, and leaves uncommitted changes behind", async () => {
    const repo = repository()
    writeFileSync(join(repo, "new.txt"), "x")
    const copy = (await createCopy({ directory: repo, name: "look", under: under() }))!
    expect(git(copy.directory, "branch", "--show-current")).toBe("")
    expect(existsSync(join(copy.directory, "new.txt"))).toBe(false)
    expect(await isDirty(repo)).toBe(true)
  })

  test("of a worktree starts at that worktree's commit and is kept under the repository's name", async () => {
    const repo = repository()
    const first = (await createCopy({ directory: repo, name: "one", branch: "board/one", under: under() }))!
    const work = commit(first.directory, "work.txt")
    const data = under()
    const before = process.env.XDG_DATA_HOME
    process.env.XDG_DATA_HOME = data
    try {
      const second = (await createCopy({ directory: first.directory, name: "two" }))!
      expect(second).toEqual({ directory: join(copiesDir(repo), "two"), base: work })
      expect(basename(copiesDir(repo))).toBe("app")
    } finally {
      if (before === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = before
    }
  })

  test("is not made where there is no repository or no commit", async () => {
    const plain = under()
    expect(await createCopy({ directory: plain, name: "x", under: under() })).toBeUndefined()
    git(plain, "init", "-q")
    expect(await headOf(plain)).toBeUndefined()
  })

  test("is an error for a repository that git will not read", async () => {
    const repo = repository()
    writeFileSync(join(repo, ".git", "config"), "[core\n")
    await expect(createCopy({ directory: repo, name: "x", under: under() })).rejects.toThrow("git rev-parse failed")
  })

  test("has the same subfolder as the original, when the commit has it", async () => {
    const repo = repository()
    const copy = (await createCopy({ directory: join(repo, "src"), name: "sub", under: under() }))!
    expect(await folderIn(copy, join(repo, "src"))).toBe(join(copy.directory, "src"))
    expect(await folderIn(copy, repo)).toBe(copy.directory)
    mkdirSync(join(repo, "scratch"))
    expect(await folderIn(copy, join(repo, "scratch"))).toBe(copy.directory)
  })

  test("is removed with its branch, and git keeps one with uncommitted changes unless they are discarded", async () => {
    const repo = repository()
    const copy = (await createCopy({ directory: repo, name: "one", branch: "board/one", under: under() }))!
    writeFileSync(join(copy.directory, "new.txt"), "x")
    await expect(removeCopy(copy)).rejects.toThrow("git worktree failed")
    expect(existsSync(copy.directory)).toBe(true)
    await removeCopy(copy, { discard: true, branch: true })
    expect(existsSync(copy.directory)).toBe(false)
    expect(branches(repo)).toEqual(["main"])
  })

  test("counts as merged only on a branch other than its own", async () => {
    const repo = repository()
    const copy = (await createCopy({ directory: repo, name: "one", branch: "board/one", under: under() }))!
    const work = commit(copy.directory, "work.txt")
    expect(await isMerged(repo, work, "board/one")).toBe(false)
    git(repo, "branch", "board/two", work)
    expect(await isMerged(repo, work, "board/one")).toBe(true)
  })
})

describe("removing the copies of agents", () => {
  const NOW = 100 * REST_MS
  const LONG_AGO = { busy: NOW - REST_MS - 2000, idle: NOW - REST_MS - 1 }
  const JUST_NOW = { busy: NOW - 2000, idle: NOW - 1000 }

  async function setup(access: Access = "full", extra: Partial<AgentRole> = {}) {
    const repo = repository()
    const copy = (await createCopy({ directory: repo, name: "one", ...(access === "full" ? { branch: "board/one" } : {}), under: under() }))!
    const data = new Map<string, unknown>()
    const agentRoles = new AgentRoleStore({ get: async (key) => data.get(key), set: async (key, value) => void data.set(key, value) }, `agent-roles/${copy.directory}`)
    await agentRoles.set("kid", { name: "R", instructions: "i", access, starts: false, copy, ...extra }, { kid: "Alma" })
    const sessions: Record<string, { time: object; directory?: string } | null | undefined> = { kid: { time: LONG_AGO, directory: copy.directory } }
    const names: Record<string, string> = { kid: "Alma" }
    let waiting = false
    let jobs: string[] = []
    const sweep = () =>
      sweepCopies({ agentRoles, names: async () => names, session: async (id) => sessions[id] as never, waiting: async () => waiting, jobFolders: () => jobs, now: NOW } satisfies Sweep)
    return {
      repo,
      copy,
      sessions,
      names,
      sweep,
      wait: (value: boolean) => (waiting = value),
      run: (folders: string[]) => (jobs = folders),
      there: async () => (await sweep(), existsSync(copy.directory)),
    }
  }
  const merge = (repo: string) => git(repo, "merge", "-q", "--no-ff", "-m", "merge", "board/one")

  test("a checker's goes once it has rested a day, whatever is in it", async () => {
    const s = await setup("check")
    writeFileSync(join(s.copy.directory, "notes.txt"), "x")
    s.sessions.kid = { time: JUST_NOW }
    expect(await s.there()).toBe(true)
    s.sessions.kid = { time: LONG_AGO }
    expect(await s.there()).toBe(false)
  })

  test("goes at once when the agent is archived or deleted", async () => {
    const archived = await setup("check")
    archived.sessions.kid = { time: { ...JUST_NOW, archived: NOW } }
    expect(await archived.there()).toBe(false)
    const deleted = await setup("check")
    deleted.sessions.kid = null
    expect(await deleted.there()).toBe(false)
  })

  test("stays while the agent is busy, something will wake it, or OpenCode cannot be asked", async () => {
    const s = await setup("check")
    s.sessions.kid = { time: { busy: NOW - 10, updated: NOW - 10, archived: NOW } }
    expect(await s.there()).toBe(true)
    s.sessions.kid = { time: LONG_AGO }
    s.wait(true)
    expect(await s.there()).toBe(true)
    s.wait(false)
    s.sessions.kid = undefined
    expect(await s.there()).toBe(true)
  })

  test("stays while a command runs in it or another agent works in it", async () => {
    const s = await setup("check")
    s.run([join(s.copy.directory, "src")])
    expect(await s.there()).toBe(true)
    s.run([])
    s.names.other = "Otis"
    s.sessions.other = { time: JUST_NOW, directory: join(s.copy.directory, "src") }
    expect(await s.there()).toBe(true)
    s.sessions.other = { time: LONG_AGO, directory: s.copy.directory }
    expect(await s.there()).toBe(false)
  })

  test("a worker's goes, with its branch, only when committed and merged", async () => {
    const s = await setup()
    s.sessions.kid = null
    commit(s.copy.directory, "work.txt")
    expect(await s.there()).toBe(true)
    merge(s.repo)
    writeFileSync(join(s.copy.directory, "loose.txt"), "x")
    expect(await s.there()).toBe(true)
    git(s.copy.directory, "clean", "-qf")
    expect(await s.there()).toBe(false)
    expect(branches(s.repo)).toEqual(["main"])
  })

  test("a worker's stays with commits only on its own branch, or on none", async () => {
    const s = await setup()
    commit(s.copy.directory, "work.txt")
    expect(await s.there()).toBe(true)
    git(s.copy.directory, "checkout", "-q", "--detach")
    commit(s.copy.directory, "more.txt")
    merge(s.repo)
    expect(await s.there()).toBe(true)
  })

  test("a worker's counts as merged on any other branch", async () => {
    const s = await setup()
    const work = commit(s.copy.directory, "work.txt")
    git(s.repo, "branch", "board/next", work)
    expect(await s.there()).toBe(false)
    expect(branches(s.repo).toSorted()).toEqual(["board/next", "main"])
  })

  test("a worker that has committed nothing keeps its copy until it is archived or deleted", async () => {
    const s = await setup()
    expect(await s.there()).toBe(true)
    s.sessions.kid = { time: { ...LONG_AGO, archived: NOW } }
    expect(await s.there()).toBe(false)
  })

  test("leaves the copy of a goal's agent alone, merged and deleted or not", async () => {
    for (const access of ["full", "check"] as const) {
      const s = await setup(access, { goal: "g1" })
      s.sessions.kid = null
      expect(await s.there()).toBe(true)
    }
  })

  test("leaves a copy that whoever made it keeps", async () => {
    const made = await setup()
    const s = await setup("full", { copy: { ...made.copy, external: true } })
    s.sessions.kid = null
    await s.sweep()
    expect(existsSync(made.copy.directory)).toBe(true)
  })
})
