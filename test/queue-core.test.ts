import { expect, spyOn, test } from "bun:test"
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { jailBase } from "../src/cgroup.ts"
import * as proc from "../src/proc.ts"
import { CommandQueue, queueSingleton, type QueueOptions } from "../src/queue.ts"
import { registerQueueTools } from "../src/tools/queue.ts"

const dir = () => mkdtempSync(join(tmpdir(), "board-core-"))
// A path as a command line takes it, on Windows too.
const sh = (path: string) => path.replaceAll("\\", "/")
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (done: () => boolean, ms = 15_000) => {
  for (const start = Date.now(); !done() && Date.now() - start < ms; ) await sleep(50)
  expect(done()).toBe(true)
}
const free = { minFreeMb: { light: 0, heavy: 0, watch: 0 } }
const open = (options: Partial<QueueOptions> = {}) => new CommandQueue({ logDir: dir(), batchMs: 50, ...free, ...options })
const input = (command: string, over: Record<string, unknown> = {}) => ({ command, wrapped: command, description: "Test job", weight: "light" as const, cwd: tmpdir(), sessionID: "ses_x", projectID: "p", ...over })
const states = (queue: CommandQueue) => queue.snapshot("p").jobs.map((j) => `${j.id}:${j.state}`)
const stateOf = (logDir: string) => JSON.parse(readFileSync(join(logDir, "state.json"), "utf8"))
const collect = (queue: CommandQueue) => {
  const sent: string[] = []
  queue.attach("p", async (_session, text) => void sent.push(text))
  return sent
}
const savedJob = (logDir: string, over: Record<string, unknown>) => ({ id: "q1", command: "true", wrapped: "true", description: "Saved job", weight: "light", cwd: tmpdir(), sessionID: "ses_x", projectID: "p", state: "running", queuedAt: Date.now(), startedAt: Date.now(), attempts: 1, restored: false, peakMb: 0, timeoutMs: 600_000, pid: 2 ** 22 + 12345, pidStart: "1", logFile: join(logDir, "1-q1.log"), exitFile: join(logDir, "1-q1.exit"), ...over })
const save = (logDir: string, jobs: unknown[], undelivered: unknown[] = []) => writeFileSync(join(logDir, "state.json"), JSON.stringify({ boot: proc.bootId(), counter: 1, jobs, recent: [], undelivered }))

test("a command that cannot be spawned fails like any other and does not stall the queue", async () => {
  const queue = open()
  const sent = collect(queue)
  const file = join(dir(), "a-file")
  writeFileSync(file, "")
  try {
    queue.runInBackground(input("true", { cwd: file }))
    queue.runInBackground(input("echo next"))
    await until(() => queue.snapshot("p").recent.length === 2)
    expect(queue.snapshot("p").recent.map((r) => [r.id, r.exitCode]).toSorted()).toEqual([["q1", 127], ["q2", 0]])
    await until(() => sent.join().includes("could not start"))
  } finally {
    queue.dispose()
  }
}, 30_000)

test("a waiting heavy job keeps its turn while watchers start", async () => {
  const queue = open({ capacity: 2, heavyCost: 2, starveSec: 2, budgetMb: { light: 100, heavy: 100, watch: 100 } })
  try {
    queue.runInBackground(input("sleep 30"))
    queue.runInBackground(input("sleep 30", { weight: "heavy" }))
    await sleep(1500)
    queue.runInBackground(input("sleep 30", { weight: "watch" }))
    await sleep(1000)
    queue.runInBackground(input("sleep 30"))
    expect(states(queue)).toEqual(["q1:running", "q2:queued", "q3:running", "q4:queued"])
  } finally {
    for (const job of queue.snapshot("p").jobs.toReversed()) queue.stop(job.id, "p")
    queue.dispose()
  }
}, 30_000)

test("a job that ends between the two looks of one tick is not run again", async () => {
  const logDir = dir()
  const marker = join(logDir, "ran-again")
  const job = savedJob(logDir, { command: `touch "${sh(marker)}"`, wrapped: `touch "${sh(marker)}"` })
  save(logDir, [job])
  const alive = spyOn(proc, "isAlive").mockImplementation((other) => {
    if (other.pid !== job.pid) return false
    writeFileSync(job.exitFile, "0\n")
    return false
  })
  const queue = open({ logDir })
  try {
    await until(() => queue.snapshot("p").recent.length === 1)
    expect(queue.snapshot("p").recent[0]).toMatchObject({ id: "q1", exitCode: 0 })
    expect(existsSync(marker)).toBe(false)
  } finally {
    queue.dispose()
    alive.mockRestore()
  }
}, 30_000)

// A full disk: the shell makes the exit file and cannot write to it, or cannot even make it.
for (const [left, exitFile] of [["an empty exit file", "1-q1.exit"], ["no room for an exit file", "gone/1-q1.exit"]] as const)
  test(`a command that left ${left} is not run again`, async () => {
    const logDir = dir()
    const marker = join(logDir, "ran-again")
    const command = `touch "${sh(marker)}"`
    const job = savedJob(logDir, { command, wrapped: command, exitFile: join(logDir, exitFile) })
    if (!exitFile.includes("/")) writeFileSync(job.exitFile, "")
    save(logDir, [job])
    const queue = open({ logDir })
    const sent = collect(queue)
    try {
      await until(() => sent.length === 1)
      expect(sent[0]).toContain("EXIT CODE UNKNOWN")
      expect(queue.snapshot("p").recent).toMatchObject([{ id: "q1", exitCode: null }])
      expect(queue.snapshot("p").jobs).toEqual([])
      expect(existsSync(marker)).toBe(false)
    } finally {
      queue.dispose()
    }
  }, 30_000)

test("a job queued again after its process vanished waits its full time again", async () => {
  const logDir = dir()
  const long = Date.now() - 2 * 60 * 60 * 1000
  save(logDir, [savedJob(logDir, { queuedAt: long, startedAt: long })])
  // No room to start it, so it has to wait.
  const queue = open({ logDir, minFreeMb: { light: 1e9 } })
  try {
    await sleep(2500)
    expect(states(queue)).toEqual(["q1:queued"])
  } finally {
    queue.dispose()
  }
}, 30_000)

test("a cancel is not forgotten when the server restarts right after it", async () => {
  const logDir = dir()
  const marker = join(logDir, "runs")
  const first = open({ logDir })
  first.runInBackground(input(`echo run >> "${sh(marker)}"; sleep 30`))
  await until(() => existsSync(marker))
  first.stop("q1", "p")
  first.dispose()
  await sleep(300)
  const next = open({ logDir })
  try {
    await until(() => next.snapshot("p").recent.length === 1)
    expect(next.snapshot("p").recent[0]).toMatchObject({ id: "q1", cancelled: true })
    expect(readFileSync(marker, "utf8")).toBe("run\n")
  } finally {
    next.dispose()
  }
}, 30_000)

test.skipIf(jailBase() === undefined)("cancel also ends a process that left the job's session", async () => {
  const queue = open()
  const file = join(dir(), "pid")
  const gone = (pid: number) => {
    const found = proc.readProc(pid)
    return !found || found.state === "Z"
  }
  let pid = 0
  try {
    queue.runInBackground(input(`setsid sleep 60 & echo $! > ${file}; sleep 60`))
    await until(() => existsSync(file) && readFileSync(file, "utf8").endsWith("\n"))
    pid = Number(readFileSync(file, "utf8"))
    await sleep(200)
    queue.stop("q1", "p")
    await until(() => gone(pid), 12_000)
  } finally {
    if (pid && !gone(pid)) process.kill(pid, "SIGKILL")
    queue.dispose()
  }
}, 30_000)

const singleton = Symbol.for("the-board.command-queue")
const replaced = (logDir: string) => {
  delete (globalThis as unknown as Record<symbol, unknown>)[singleton]
  const old = queueSingleton({ logDir, batchMs: 50, ...free })
  return {
    old,
    replace() {
      ;(old as unknown as { sourceId: string }).sourceId = "older code"
      return queueSingleton({ logDir, batchMs: 50, ...free })
    },
  }
}

test("an instance that still holds a replaced queue works with the new one", async () => {
  const logDir = dir()
  const { old, replace } = replaced(logDir)
  const sent = collect(old)
  const next = replace()
  try {
    expect(next).not.toBe(old)
    expect(next.runInBackground(input("sleep 30"))).toBe("q1")
    expect(old.runInBackground(input("sleep 30"))).toBe("q2")
    expect(stateOf(logDir).jobs.map((j: { id: string }) => j.id)).toEqual(["q1", "q2"])
    old.deliver({ id: "news", projectID: "p", sessionID: "ses_x", text: "from the old instance" })
    await until(() => sent.join().includes("from the old instance"), 5000)
  } finally {
    for (const id of ["q1", "q2"]) next.stop(id, "p")
    old.dispose()
    next.dispose()
    delete (globalThis as unknown as Record<symbol, unknown>)[singleton]
  }
}, 30_000)

test("a message on its way while the queue is replaced is sent once", async () => {
  const logDir = dir()
  const { old, replace } = replaced(logDir)
  const sent: string[] = []
  let arrive = () => {}
  old.attach("p", (_session, text) => new Promise<void>((resolve) => void (sent.push(text), (arrive = resolve))))
  old.deliver({ id: "m", projectID: "p", sessionID: "ses_x", text: "once" })
  await until(() => sent.length === 1)
  const next = replace()
  try {
    arrive()
    await sleep(100)
    next.retry()
    await sleep(100)
    expect(sent).toEqual(["once"])
    expect(stateOf(logDir).undelivered).toEqual([])
  } finally {
    old.dispose()
    next.dispose()
    delete (globalThis as unknown as Record<symbol, unknown>)[singleton]
  }
}, 30_000)

test("a message for a deleted session is dropped after a day, not retried for ever", async () => {
  const logDir = dir()
  const item = (id: string, sessionID: string, ago: number) => ({ id, projectID: "p", sessionID, text: id, at: Date.now() - ago })
  const day = 24 * 60 * 60 * 1000
  save(logDir, [], [item("old", "ses_deleted", 2 * day), item("new", "ses_also_deleted", 1000), item("other", "ses_broken", 2 * day)])
  const queue = open({ logDir })
  try {
    queue.attach("p", async (session) => {
      if (session === "ses_broken") throw new Error("the session is still in a tool call")
      throw Object.assign(new Error("Session not found"), { _tag: "SessionNotFoundError" })
    })
    await sleep(100)
    expect(stateOf(logDir).undelivered.map((u: { id: string }) => u.id).toSorted()).toEqual(["new", "other"])
  } finally {
    queue.dispose()
  }
}, 30_000)

test("a change to any file the queue runs on gives the code a new identity", async () => {
  const files = ["queue.ts", "format.ts", "proc.ts", "windows.ts", "schedule.ts", "advice.ts", "cgroup.ts"]
  const copy = () => {
    const to = join(dir(), "src")
    mkdirSync(to)
    for (const name of files) copyFileSync(new URL(`../src/${name}`, import.meta.url), join(to, name))
    return to
  }
  const idOf = async (src: string) => ((await import(join(src, "queue.ts"))) as typeof import("../src/queue.ts")).SOURCE_ID
  const original = await idOf(copy())
  for (const name of files.filter((n) => n !== "queue.ts")) {
    const changed = copy()
    appendFileSync(join(changed, name), "\n// changed\n")
    expect([name, (await idOf(changed)) !== original]).toEqual([name, true])
  }
})

test("a relative workdir is taken from the session's directory", async () => {
  const project = dir()
  const tools = new Map<string, { execute: (input: unknown, context: unknown) => Promise<unknown> }>()
  let cwd = ""
  registerQueueTools({ add: (tool: any) => void tools.set(tool.name, tool) } as any, {
    ctx: { location: { directory: project } },
    queue: { learnedWeight: () => undefined, runInBackground: (job: { cwd: string }) => ((cwd = job.cwd), "q1") },
    projectID: "p",
    envFile: undefined,
    owner: async (sessionID: string) => ({ sessionID }),
    sessionInfo: async () => undefined,
    agentRoles: { get: async () => undefined },
  } as any)
  const run = (workdir: string) => tools.get("board_run_queued")!.execute({ command: "true", description: "Test", weight: "light", workdir }, { sessionID: "ses_x" })
  await run("web")
  expect(cwd).toBe(join(project, "web"))
  await run("/somewhere/else")
  expect(cwd).toBe("/somewhere/else")
})

test("a saved queue that cannot be read is kept, not written over", async () => {
  const logDir = dir()
  const saved = '{"counter":7,"jobs":[{"id":"q7"'
  writeFileSync(join(logDir, "state.json"), saved)
  const queue = open({ logDir })
  try {
    queue.runInBackground(input("true"))
    expect(readFileSync(join(logDir, "state.json.damaged"), "utf8")).toBe(saved)
    expect(stateOf(logDir).jobs).toHaveLength(1)
  } finally {
    queue.dispose()
  }
})

test("a saved queue that cannot be moved aside is not written over", () => {
  const logDir = dir()
  const saved = '{"counter":7,"jobs":[{"id":"q7"'
  writeFileSync(join(logDir, "state.json"), saved)
  // A folder with something in it: a file cannot be renamed onto it.
  mkdirSync(join(logDir, "state.json.damaged", "in-the-way"), { recursive: true })
  const queue = open({ logDir, minFreeMb: { light: 1e9 } })
  try {
    queue.runInBackground(input("true"))
    expect(readFileSync(join(logDir, "state.json"), "utf8")).toBe(saved)
    expect(states(queue)).toEqual(["q1:queued"])
    rmSync(join(logDir, "state.json.damaged"), { recursive: true })
    queue.runInBackground(input("true"))
    expect(readFileSync(join(logDir, "state.json.damaged"), "utf8")).toBe(saved)
    expect(stateOf(logDir).jobs).toHaveLength(2)
  } finally {
    queue.dispose()
  }
})

test("a queue that cannot be saved goes on, says so, and saves once it can without sending anything twice", async () => {
  const logDir = dir()
  const marker = join(logDir, "go")
  const queue = open({ logDir })
  const sent = collect(queue)
  try {
    queue.runInBackground(input(`while [ ! -e "${sh(marker)}" ]; do sleep 0.1; done; echo finished-first`))
    queue.runInBackground(input("sleep 30", { timeoutSec: 2 }))
    // The state is written to this name first.
    mkdirSync(join(logDir, "state.json.tmp"))
    writeFileSync(marker, "")
    await until(() => sent.join().includes("finished-first") && sent.join().includes("(q2)"))
    queue.deliver({ id: "news", projectID: "p", sessionID: "ses_x", text: "told-meanwhile" })
    queue.runInBackground(input("echo queued-meanwhile"))
    await until(() => sent.join().includes("told-meanwhile") && sent.join().includes("(q3)"))
    expect(queue.snapshot("p").error).toContain("could not be saved")
    rmSync(join(logDir, "state.json.tmp"), { recursive: true })
    await until(() => queue.snapshot("p").error === undefined)
    expect(stateOf(logDir)).toMatchObject({ counter: 3, jobs: [], undelivered: [] })
    for (const part of ["(q1)", "(q2)", "told-meanwhile", "(q3)"]) expect([part, sent.join().split(part).length - 1]).toEqual([part, 1])
    queue.dispose()
    const next = open({ logDir })
    const again = collect(next)
    await sleep(1500)
    next.dispose()
    expect(again).toEqual([])
  } finally {
    queue.dispose()
  }
}, 40_000)

test("a job whose round fails does not take the round of the others with it", async () => {
  const queue = open()
  const sent = collect(queue)
  const read = proc.readExit
  const broken = spyOn(proc, "readExit").mockImplementation((file) => {
    if (file.endsWith("q1.exit")) throw new Error("the disk is gone")
    return read(file)
  })
  try {
    queue.runInBackground(input("sleep 30"))
    queue.runInBackground(input("echo second-job"))
    await until(() => sent.join().includes("second-job"))
    expect(queue.snapshot("p").error).toContain("the disk is gone")
    broken.mockRestore()
    await until(() => queue.snapshot("p").error === undefined)
  } finally {
    broken.mockRestore()
    queue.stop("q1", "p")
    queue.dispose()
  }
}, 30_000)

test("a queue replaced while it cannot be saved hands over what only it holds", async () => {
  const logDir = dir()
  const first = open({ logDir })
  mkdirSync(join(logDir, "state.json.tmp"))
  first.runInBackground(input("sleep 1; echo handed-over"))
  const next = open({ logDir })
  next.adopt(first)
  first.dispose()
  const sent = collect(next)
  try {
    expect(next.snapshot("p").jobs.map((job) => job.id)).toEqual(["q1"])
    rmSync(join(logDir, "state.json.tmp"), { recursive: true })
    await until(() => sent.join().includes("handed-over") && next.snapshot("p").error === undefined)
    expect(stateOf(logDir)).toMatchObject({ counter: 1, jobs: [], undelivered: [] })
  } finally {
    next.dispose()
  }
}, 30_000)
