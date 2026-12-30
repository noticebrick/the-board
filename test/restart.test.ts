import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CommandQueue } from "../src/queue.ts"
import { LIFT_MS, nextStep, RestartControl, restartMethod, serviceFile, SETTLE_MS, type Method, type RestartHost } from "../src/restart.ts"
import { mergeParts, splitSnapshot } from "../src/sync.ts"
import { emptySnapshot } from "../src/board.ts"

const until = async (done: () => boolean) => {
  for (const start = Date.now(); !done() && Date.now() - start < 15_000; ) await new Promise((r) => setTimeout(r, 25))
  expect(done()).toBe(true)
}
const dir = () => mkdtempSync(join(tmpdir(), "board-restart-"))

describe("nextStep", () => {
  const base = { restartingSince: null, auto: true, busy: 0, idleSince: 0 as number | null, now: SETTLE_MS }
  test("waits while something runs, then for the server to stay idle", () => {
    expect(nextStep({ ...base, busy: 1 })).toBe("wait")
    expect(nextStep({ ...base, idleSince: null })).toBe("settle")
    expect(nextStep({ ...base, now: SETTLE_MS - 1 })).toBe("settle")
  })
  test("restarts where it can, and says ready where it cannot", () => {
    expect(nextStep(base)).toBe("restart")
    expect(nextStep({ ...base, auto: false })).toBe("ready")
  })
  test("a restart that did not happen is lifted", () => {
    expect(nextStep({ ...base, restartingSince: 1000, now: 1000 + LIFT_MS - 1 })).toBe("wait")
    expect(nextStep({ ...base, restartingSince: 1000, now: 1000 + LIFT_MS })).toBe("lift")
  })
})

describe("restartMethod", () => {
  test("only the background service on Linux is restarted by the board", () => {
    expect(restartMethod({ platform: "linux", argv: [], file: "/s/service.json" })).toEqual({ auto: true, file: "/s/service.json" })
    expect(restartMethod({ platform: "win32", argv: [], file: "s" })).toEqual({ auto: false, how: "Run: opencode service restart" })
    expect(restartMethod({ platform: "linux", argv: ["serve"], file: undefined })).toMatchObject({ auto: false, how: "Stop opencode serve and start it again." })
    expect(restartMethod({ platform: "linux", argv: ["serve", "--stdio"], file: undefined })).toMatchObject({ how: "Close OpenCode and open it again." })
  })

  test("the desktop app's CLI is named by its path", () => {
    const execPath = "C:\\Users\\a b\\cli\\opencode-cli.exe"
    expect(restartMethod({ platform: "win32", argv: [], file: "s", execPath })).toEqual({ auto: false, how: `Run: & "${execPath}" service restart` })
    expect(restartMethod({ platform: "darwin", argv: [], file: "s", execPath: "/usr/bin/opencode" })).toEqual({ auto: false, how: "Run: opencode service restart" })
  })

  test("the service's registration is the one with this process id", () => {
    const state = dir()
    writeFileSync(join(state, "service.json"), JSON.stringify({ pid: 1 }))
    writeFileSync(join(state, "service-dev.json"), JSON.stringify({ pid: 2 }))
    expect(serviceFile(state, 2)).toBe(join(state, "service-dev.json"))
    expect(serviceFile(state, 3)).toBeUndefined()
    expect(serviceFile(join(state, "none"), 1)).toBeUndefined()
  })
})

describe("the queue on hold", () => {
  const run = (queue: CommandQueue, cwd: string, name: string) =>
    queue.runInBackground({ command: `touch ${name}`, wrapped: `touch ${name}`, description: name, weight: "light", cwd, sessionID: "s", projectID: "p" })

  test("starts nothing and sends nothing until it is released", async () => {
    const cwd = dir()
    const queue = new CommandQueue({ logDir: dir(), batchMs: 20 })
    const sent: string[] = []
    try {
      queue.attach("p", async (_, text) => void sent.push(text))
      queue.hold()
      run(queue, cwd, "one")
      queue.deliver({ id: "m", projectID: "p", sessionID: "s", text: "news" })
      await new Promise((r) => setTimeout(r, 200))
      expect(queue.snapshot("p").jobs[0]!.state).toBe("queued")
      expect(sent).toEqual([])
      queue.release()
      await until(() => existsSync(join(cwd, "one")) && sent.join().includes("news") && sent.join().includes("Queued Command"))
      expect(sent.join().split("news").length).toBe(2)
    } finally {
      queue.dispose()
    }
  }, 30_000)

  test("what was held goes on once in the next server, however long it waited", async () => {
    const cwd = dir()
    const logDir = dir()
    const first = new CommandQueue({ logDir, batchMs: 20, maxWaitSec: 3 })
    first.hold()
    run(first, cwd, "two")
    first.deliver({ id: "m", projectID: "p", sessionID: "s", text: "news" })
    await new Promise((r) => setTimeout(r, 3500))
    first.dispose()
    const next = new CommandQueue({ logDir, batchMs: 20, maxWaitSec: 3 })
    const sent: string[] = []
    try {
      next.attach("p", async (_, text) => void sent.push(text))
      await until(() => existsSync(join(cwd, "two")) && sent.join().includes("Queued Command Result"))
      expect(sent.join()).not.toContain("Dropped")
      expect(sent.join().split("news").length).toBe(2)
    } finally {
      next.dispose()
    }
  }, 30_000)
})

describe("RestartControl", () => {
  const setup = (method: Method = { auto: true, file: "f" }) => {
    const queue = new CommandQueue({ logDir: dir(), batchMs: 20 })
    const turns = new Map<string, () => void>()
    const launched: { directories: string[] }[] = []
    let now = 1_000_000
    let exit: (reason: string) => void = () => {}
    let changes = 0
    const control = new RestartControl({
      method: () => method,
      launch: (input) => (launched.push(input), new Promise<string>((resolve) => (exit = resolve))),
      now: () => now,
    })
    const host: RestartHost = {
      directory: "/a",
      queue,
      sessions: async () => [...turns.keys()].map((id) => ({ id, time: { busy: 2, idle: 1 } })),
      wait: (id) =>
        new Promise<void>((resolve) => {
          const end = turns.get(id)
          if (!end) return resolve()
          turns.set(id, () => (end(), resolve()))
        }),
      names: async () => ({ s1: "Alma" }),
      changed: () => void changes++,
    }
    control.attach(host)
    control.attach({ ...host, directory: "/b" })
    return {
      control,
      queue,
      launched,
      turns,
      start: (id: string) => turns.set(id, () => turns.delete(id)),
      stop: (id: string) => turns.get(id)!(),
      pass: (ms: number) => (now += ms),
      exit: (reason: string) => exit(reason),
      changes: () => changes,
      done: () => {
        if (control.state().phase !== "restarting") control.cancel()
        queue.dispose()
      },
    }
  }

  test("waits for turns by name, then restarts with every project folder", async () => {
    const t = setup()
    try {
      t.start("s1")
      await t.control.whenIdle()
      expect(t.control.state()).toMatchObject({ phase: "waiting", agents: ["Alma"], commands: [] })
      expect(t.changes()).toBeGreaterThan(0)
      t.stop("s1")
      await t.control.tick()
      expect(t.control.state().phase).toBe("waiting")
      t.pass(SETTLE_MS)
      await t.control.tick()
      expect(t.control.state().phase).toBe("restarting")
      expect(t.launched).toMatchObject([{ directories: ["/a", "/b"] }])
      expect(() => t.control.cancel()).toThrow("restarting")
    } finally {
      t.done()
    }
  })

  test("waits for work outside a turn", async () => {
    const t = setup()
    try {
      let finish = () => {}
      const work = t.control.during("Side question", () => new Promise<void>((resolve) => (finish = resolve)))
      await t.control.whenIdle()
      expect(t.control.state().commands).toEqual(["Side question"])
      finish()
      await work
    } finally {
      t.done()
    }
  })

  test("lifts the hold when the restart fails, and says why", async () => {
    const t = setup()
    try {
      await t.control.restartNow()
      t.exit("no such command")
      await until(() => t.control.state().phase === "off")
      expect(t.control.state().failed).toBe("no such command")
    } finally {
      t.done()
    }
  })

  test("lifts the hold when the process is still here after two minutes", async () => {
    const t = setup()
    try {
      await t.control.restartNow()
      t.pass(LIFT_MS)
      await t.control.tick()
      expect(t.control.state()).toMatchObject({ phase: "off", failed: "OpenCode did not restart." })
    } finally {
      t.done()
    }
  })

  test("without a way to restart it says ready, and waits again when an agent starts", async () => {
    const t = setup({ auto: false, how: "by hand" })
    try {
      await t.control.whenIdle()
      t.pass(SETTLE_MS)
      await t.control.tick()
      expect(t.control.state()).toMatchObject({ phase: "ready", auto: false, how: "by hand" })
      t.start("s1")
      await t.control.tick()
      expect(t.control.state().phase).toBe("waiting")
      await expect(t.control.restartNow()).rejects.toThrow("cannot restart")
      expect(t.launched).toEqual([])
    } finally {
      t.done()
    }
  })
})

test("the web board gets the restart with the load figures, and nothing from a server without it", () => {
  const restart = { phase: "waiting" as const, auto: true, agents: ["Alma"], commands: [] }
  const snapshot = { ...emptySnapshot, queue: { ...emptySnapshot.queue, restart } }
  expect(mergeParts(emptySnapshot, { usage: splitSnapshot(snapshot).usage }).queue.restart).toEqual(restart)
  expect("restart" in splitSnapshot(emptySnapshot).usage).toBe(false)
})
