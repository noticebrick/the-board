import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { applyUpdate, readResult, type Update } from "../src/apply-update.ts"
import { CommandQueue } from "../src/queue.ts"
import { RestartControl, updateMethod, UPDATE_SETTLE_MS, type RestartHost } from "../src/restart.ts"
import { CHECK_MS, checkClone, checksOf, lastOf, NO_CHECKS_MS, Updater, type Checks, type Found } from "../src/update.ts"
import { updateWords } from "../src/update-words.ts"
import { commit, git, repository } from "./repository.ts"

const dir = () => mkdtempSync(join(tmpdir(), "board-update-"))

/** A clone that follows `main` of a repository, and that repository. */
const clone = () => {
  const origin = repository()
  const folder = join(dir(), "plugin")
  git(dirname(folder), "clone", "-q", origin, folder)
  return { origin, folder, head: () => git(folder, "rev-parse", "HEAD") }
}

describe("looking for a new version", () => {
  test("finds the newer commit of the branch the clone follows", async () => {
    const { origin, folder, head } = clone()
    expect(await checkClone(folder)).toEqual({ state: "current" })
    commit(origin, "one")
    const to = commit(origin, ".github/workflows/ci.yml")
    expect(await checkClone(folder)).toEqual({ state: "new", from: head(), to, title: ".github/workflows/ci.yml", behind: 2, remote: expect.any(String), ciFiles: true })
    // Looking changes nothing in the folder.
    expect(head()).not.toBe(to)
  })

  test("leaves a clone with changes or commits of its own to the human", async () => {
    const { origin, folder } = clone()
    commit(origin, "one")
    writeFileSync(join(folder, "scratch"), "x")
    expect(await checkClone(folder)).toEqual({ state: "blocked", reason: "The plugin folder has local changes: update it by hand." })
    commit(folder, "mine")
    expect(await checkClone(folder)).toEqual({ state: "blocked", reason: "The plugin folder has commits of its own: update it by hand." })
  })

  test("does not touch a repository the plugin only sits in", async () => {
    const { folder } = clone()
    commit(folder, "node_modules-like/plugin/file")
    expect(await checkClone(join(folder, "node_modules-like", "plugin"))).toEqual({ state: "none" })
    expect(await checkClone(dir())).toEqual({ state: "none" })
  })
})

describe("applying an update", () => {
  const setup = () => {
    const c = clone()
    const from = c.head()
    const to = commit(c.origin, "version", "two")
    git(c.folder, "fetch", "-q", "origin")
    const update: Update = { folder: c.folder, from, to, title: "feat: two", result: join(dir(), "update.json") }
    return { ...c, from, to, update }
  }
  const server = (answers: (string | undefined)[], restarts: boolean[] = []) => {
    let restarted = 0
    return { restarted: () => restarted, restart: async () => restarts[restarted++] ?? true, board: async () => answers.shift() }
  }

  test("moves the clone forward, restarts and asks for the board", async () => {
    const s = setup()
    const it = server([undefined])
    expect(await applyUpdate(s.update, it)).toBe("updated")
    expect([s.head(), it.restarted()]).toEqual([s.to, 1])
    expect(readResult(s.update.result)).toMatchObject({ state: "updated", to: s.to })
  })

  test("goes back when the board does not answer, and restarts again", async () => {
    const s = setup()
    const it = server(["no board", undefined])
    expect(await applyUpdate(s.update, it)).toBe("back")
    expect([s.head(), it.restarted()]).toEqual([s.from, 2])
    expect(readResult(s.update.result)).toMatchObject({ state: "back", reason: "no board" })
  })

  test("goes back when OpenCode did not restart", async () => {
    const s = setup()
    expect(await applyUpdate(s.update, server([undefined], [false]))).toBe("back")
    expect(s.head()).toBe(s.from)
    expect(readResult(s.update.result)!.reason).toBe("OpenCode did not restart")
  })

  test("restarts nothing over local changes", async () => {
    const s = setup()
    writeFileSync(join(s.folder, "scratch"), "x")
    const it = server([])
    expect(await applyUpdate(s.update, it)).toBe("refused")
    expect([s.head(), it.restarted()]).toEqual([s.from, 0])
  })

  // The helper as the board starts it, against a stand-in for OpenCode: a server whose board answers unless the version
  // it started with says "broken". This is also the dry run on Windows.
  const stand = async (version: string) => {
    const s = clone()
    const from = commit(s.origin, "version", "one")
    git(s.folder, "pull", "-q")
    const to = commit(s.origin, "version", version)
    git(s.folder, "fetch", "-q", "origin")
    const work = dir()
    const service = join(work, "service.json")
    const standIn = join(work, "server.ts")
    const restart = join(work, "restart.ts")
    writeFileSync(standIn, `import { readFileSync, writeFileSync } from "node:fs"
const [service, folder] = process.argv.slice(2)
const version = readFileSync(folder + "/version", "utf8")
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => (version === "broken" ? new Response("no board", { status: 400 }) : new Response("{}")) })
writeFileSync(service, JSON.stringify({ pid: process.pid, url: "http://127.0.0.1:" + server.port }))
`)
    writeFileSync(restart, `import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
const [service, standIn, folder] = process.argv.slice(2)
const pid = () => { try { return JSON.parse(readFileSync(service, "utf8")).pid } catch {} }
const old = pid()
if (old) process.kill(old)
spawn(process.execPath, [standIn, service, folder], { detached: true, stdio: "ignore", windowsHide: true }).unref()
for (let i = 0; i < 200 && pid() === old; i++) await Bun.sleep(50)
`)
    const command = [process.execPath, restart, service, standIn, s.folder]
    Bun.spawnSync(command)
    const first = JSON.parse(readFileSync(service, "utf8")).pid as number
    const result = join(work, "update.json")
    const input = { file: service, directories: [work, join(work, "gone")], command, load: { attempts: 2, waitMs: 50 }, update: { folder: s.folder, from, to, title: "feat: two", result } }
    const helper = spawn(process.execPath, [fileURLToPath(new URL("../src/restart-helper.ts", import.meta.url)), JSON.stringify(input)], { stdio: "pipe" })
    let output = ""
    helper.stdout.on("data", (data) => (output += data))
    helper.stderr.on("data", (data) => (output += data))
    const code = await new Promise<number | null>((resolve) => helper.once("exit", resolve))
    const last = JSON.parse(readFileSync(service, "utf8")).pid as number
    process.kill(last)
    return { ...s, from, to, code, output, first, last, result: readResult(result)! }
  }

  test("by the helper, against a stand-in server", async () => {
    const run = await stand("two")
    expect([run.code, run.result.state, run.head()]).toEqual([0, "updated", run.to])
    expect(run.last).not.toBe(run.first)
  }, 60_000)

  test("by the helper, back again from a version without a board", async () => {
    const run = await stand("broken")
    expect([run.code, run.result.state, run.head()]).toEqual([1, "back", run.from])
    expect(run.result.reason).toBe("the board did not answer")
    expect(run.output).toContain("400 no board")
  }, 60_000)
})

describe("the checks of a commit", () => {
  const forge = (answers: Record<string, unknown>, token: string | undefined = "t") => ({
    projectID: "p",
    accounts: { instances: () => [{ kind: "github" as const, host: "github.com" }], resolve: () => (token ? { id: "a", token, kind: "github", http: false } : undefined), reject: () => {}, redact: <T>(value: T) => value } as never,
    fetch: (async (url: string) => {
      const found = Object.entries(answers).find(([part]) => String(url).includes(part))
      return new Response(JSON.stringify(found?.[1] ?? {}), { status: found ? 200 : 500 })
    }) as unknown as typeof fetch,
  })
  const of = (runs: object[], statuses: object[] = []) => checksOf(forge({ "check-runs": { check_runs: runs }, "/status": { statuses } }), "https://github.com/a/b.git", "abc")

  test("pass when every one did, and are unknown without an account", async () => {
    const done = { status: "completed", conclusion: "success" }
    expect(await of([done, { status: "completed", conclusion: "skipped" }])).toBe("passed")
    expect(await of([done, { status: "completed", conclusion: "failure" }])).toBe("failed")
    expect(await of([done, { status: "in_progress" }])).toBe("pending")
    expect(await of([], [{ state: "failure" }])).toBe("failed")
    expect(await of([])).toBe("none")
    expect(await checksOf(forge({}, ""), "https://github.com/a/b.git", "abc")).toBe("unknown")
    expect(await checksOf(forge({}), "C:/repos/b", "abc")).toBe("unknown")
    await expect(checksOf(forge({}), "git@github.com:a/b.git", "abc")).rejects.toThrow()
  })
})

describe("the updater", () => {
  const found: Found = { state: "new", from: "1111111aaa", to: "2222222bbb", title: "feat: two", behind: 1, remote: "r", ciFiles: true }
  const setup = (over: { auto?: boolean; checks?: Checks; found?: Found } = {}) => {
    let now = 1_000_000_000
    const calls: string[] = []
    const settings = { auto: over.auto ?? false, checks: over.checks ?? ("passed" as Checks) }
    const resultFile = join(dir(), "update.json")
    const updater = new Updater({
      folder: "/p",
      resultFile,
      auto: () => settings.auto,
      restart: {
        holding: false,
        whenIdle: async (u?: Update) => void calls.push(`idle ${u!.to}`),
        whenQuiet: (u: Update) => void calls.push(`quiet ${u.to}`),
        dropQuiet: () => void calls.push("drop"),
      },
      check: async () => over.found ?? found,
      checks: async () => settings.checks,
      now: () => now,
    })
    updater.attach({ forge: {} as never, changed: () => {} })
    return { updater, calls, settings, resultFile, pass: (ms: number) => (now += ms) }
  }

  test("does nothing by itself unless the setting is on", async () => {
    const off = setup()
    await off.updater.check()
    expect(off.calls).toEqual(["drop"])
    expect(off.updater.state()).toEqual({ version: { commit: "2222222", title: "feat: two", behind: 1, checks: "passed" } })
    const on = setup({ auto: true })
    await on.updater.check()
    expect(on.calls).toEqual(["quiet 2222222bbb"])
  })

  test("takes only a version whose checks passed, where the host tells", async () => {
    for (const [checks, call] of [["pending", "drop"], ["failed", "drop"], ["unknown", "quiet 2222222bbb"]] as const) {
      const t = setup({ auto: true, checks })
      await t.updater.check()
      expect([checks, t.calls]).toEqual([checks, [call]])
    }
    const none = setup({ auto: true, checks: "none" })
    await none.updater.check()
    expect(none.updater.state()!.version!.checks).toBe("pending")
    none.pass(NO_CHECKS_MS)
    await none.updater.check()
    expect(none.calls).toEqual(["drop", "quiet 2222222bbb"])
  })

  test("on the button, updates once, after the checks pass", async () => {
    const t = setup({ checks: "pending" })
    expect(await t.updater.whenIdle()).toEqual({ current: false })
    expect(t.updater.state()!.wanted).toBe(true)
    expect(updateWords(t.updater.state()!)).toBe("Updates once its checks pass and OpenCode is idle")
    t.settings.checks = "passed"
    t.pass(CHECK_MS)
    await t.updater.tick()
    expect(t.calls.filter((call) => call.startsWith("idle"))).toEqual(["idle 2222222bbb"])
    expect(t.updater.state()!.wanted).toBeUndefined()
  })

  test("on the button, says why there is nothing to do", async () => {
    expect(await setup({ found: { state: "current" } }).updater.whenIdle()).toEqual({ current: true })
    await expect(setup({ checks: "failed" }).updater.whenIdle()).rejects.toThrow("The checks of 2222222 failed.")
    await expect(setup({ found: { state: "blocked", reason: "local changes" } }).updater.whenIdle()).rejects.toThrow("local changes")
  })

  test("does not try a version again by itself that did not work, and says what happened", async () => {
    const t = setup({ auto: true })
    writeFileSync(t.resultFile, JSON.stringify({ at: 1_000_000_000, from: "1111111aaa", to: "2222222bbb", title: "feat: two", state: "back", reason: "the board did not answer" }))
    await t.updater.check()
    expect(t.calls).toEqual(["drop"])
    expect(t.updater.state()!.last).toEqual({ at: 1_000_000_000, text: "Went back to 1111111 from 2222222: the board did not answer", failed: true })
    await t.updater.whenIdle()
    expect(t.calls).toContain("idle 2222222bbb")
  })

  test("says that a look failed only where it updates by itself", async () => {
    for (const auto of [false, true]) {
      const t = setup({ auto, found: { state: "current" } })
      const failing = new Updater({ ...(t.updater as any).deps, check: async () => Promise.reject(new Error("offline")) })
      failing.attach({ forge: {} as never, changed: () => {} })
      await failing.check()
      expect(failing.state()?.blocked).toBe(auto ? "Could not look for a new version: offline" : undefined)
      await expect(failing.whenIdle()).rejects.toThrow("offline")
    }
  })

  test("drops a press of the button once the checks failed", async () => {
    const t = setup({ checks: "pending" })
    await t.updater.whenIdle()
    t.settings.checks = "failed"
    await t.updater.check()
    expect(t.updater.state()!.wanted).toBeUndefined()
  })

  test("shows the last update for a day", () => {
    const result = { at: 1000, from: "a", to: "bbbbbbbbbb", title: "feat: two", state: "updated" as const }
    expect(lastOf(result, 2000)!.text).toBe("Updated to bbbbbbb: feat: two")
    expect(lastOf(result, 1000 + 25 * 60 * 60_000)).toBeUndefined()
    expect(lastOf({ ...result, state: "restarting" }, 2000)).toBeUndefined()
    expect(lastOf({ ...result, state: "restarting" }, 1000 + 10 * 60_000)!.failed).toBe(true)
  })
})

describe("the restart that updates", () => {
  const update: Update = { folder: "/p", from: "1111111aaa", to: "2222222bbb", title: "feat: two", result: "/r" }
  const setup = () => {
    const queue = new CommandQueue({ logDir: dir(), batchMs: 20 })
    const turns = new Set<string>()
    const launched: { update?: Update }[] = []
    let now = 1_000_000
    const control = new RestartControl({ updateMethod: () => ({ auto: true, file: "f" }), method: () => ({ auto: false, how: "by hand" }), launch: (input) => (launched.push(input), new Promise<string>(() => {})), now: () => now })
    const host: RestartHost = {
      directory: "/a",
      queue,
      sessions: async () => [...turns].map((id) => ({ id, time: { busy: 2, idle: 1 } })),
      wait: (id) => (turns.has(id) ? new Promise(() => {}) : Promise.resolve()),
      names: async () => ({ s1: "Alma" }),
      changed: () => {},
    }
    control.attach(host)
    return { control, queue, turns, launched, pass: async (ms: number) => ((now += ms), await control.tick()) }
  }

  test("by itself, holds nothing back and takes the first 20 s without a turn", async () => {
    const t = setup()
    try {
      t.turns.add("s1")
      t.control.whenQuiet(update)
      await t.pass(0)
      await t.pass(UPDATE_SETTLE_MS * 2)
      expect([t.control.holding, t.launched.length]).toEqual([false, 0])
      t.turns.clear()
      // The wait on the session that just ended answers on the next tick.
      await t.pass(0)
      await t.pass(1000)
      await t.pass(UPDATE_SETTLE_MS - 2000)
      expect([t.control.holding, t.launched.length]).toEqual([false, 0])
      await t.pass(5000)
      expect(t.control.state()).toMatchObject({ phase: "restarting", target: { commit: "2222222", title: "feat: two" } })
      expect(t.launched[0]!.update).toEqual(update)
    } finally {
      t.control.dropQuiet()
      t.queue.dispose()
    }
  })

  test("on the button, holds as a restart does, and can be cancelled", async () => {
    const t = setup()
    try {
      await t.control.whenIdle(update)
      expect([t.control.holding, t.control.state().phase]).toEqual([true, "waiting"])
      await t.pass(UPDATE_SETTLE_MS - 1)
      expect(t.launched).toHaveLength(0)
      t.control.cancel()
      expect(t.control.state()).not.toHaveProperty("target")
      await t.control.whenIdle(update)
      await t.pass(UPDATE_SETTLE_MS)
      expect(t.launched[0]!.update).toEqual(update)
    } finally {
      t.queue.dispose()
    }
  })

  test("counts the quiet time again after a turn too short to be seen", async () => {
    const t = setup()
    try {
      t.control.whenQuiet(update)
      await t.pass(0)
      await t.pass(UPDATE_SETTLE_MS - 1000)
      t.control.turnStarted("gone")
      await t.pass(2000)
      expect(t.launched).toHaveLength(0)
      await t.pass(UPDATE_SETTLE_MS)
      expect(t.launched).toHaveLength(1)
    } finally {
      t.control.dropQuiet()
      t.queue.dispose()
    }
  })

  test("by itself, still waits after another restart was cancelled", async () => {
    const t = setup()
    try {
      t.control.whenQuiet(update)
      await t.control.whenIdle()
      t.control.cancel()
      await t.pass(0)
      await t.pass(UPDATE_SETTLE_MS)
      expect(t.launched[0]!.update).toEqual(update)
    } finally {
      t.control.dropQuiet()
      t.queue.dispose()
    }
  })

  test("is the background service on Linux and Windows", () => {
    expect(updateMethod({ platform: "win32", file: "s" })).toEqual({ auto: true, file: "s" })
    expect(updateMethod({ platform: "linux", file: "s" })).toEqual({ auto: true, file: "s" })
    expect(updateMethod({ platform: "linux", file: undefined })).toMatchObject({ auto: false })
    expect(updateMethod({ platform: "darwin", file: "s" })).toMatchObject({ auto: false })
  })
})
