import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AskedStore, UNTAKEN_MS } from "../src/asked.ts"
import { CommandQueue, type Wake } from "../src/queue.ts"

const sleep = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms))
const until = async (ready: () => boolean, ms = 10_000) => {
  for (const start = Date.now(); !ready() && Date.now() - start < ms; ) await sleep(20)
  expect(ready()).toBe(true)
}

describe("a message of the human", () => {
  const running = { busy: 100 }
  const ended = (idle: number) => ({ busy: 100, idle })

  test("holds until the turn that took it has ended", () => {
    const asked = new AskedStore()
    expect(asked.since("s", running, 210)).toBeUndefined()
    asked.sent("s", "m1", 200)
    expect(asked.since("s", running, 210)).toBe(200)
    asked.sent("s", "m2", 300)
    expect(asked.since("s", running, 310)).toBe(200)
    asked.taken("s", "m1")
    asked.taken("s", "m2")
    expect(asked.since("s", ended(400), 410)).toBeUndefined()
    expect(asked.since("s", running, 420)).toBeUndefined()
  })

  test("still holds for the turn that is about to take it", () => {
    const asked = new AskedStore()
    asked.sent("s", "m1", 200)
    // Sent to an idle session, and after a turn that ended without taking it.
    expect(asked.since("s", { busy: 100, idle: 150 }, 210)).toBe(200)
    asked.ended("s")
    expect(asked.since("s", ended(220), 230)).toBe(200)
  })

  test("that no turn takes holds only for a while", () => {
    const asked = new AskedStore()
    asked.sent("s", "m1", 200)
    expect(asked.since("s", ended(300), 300 + UNTAKEN_MS - 1)).toBe(200)
    expect(asked.since("s", ended(300), 300 + UNTAKEN_MS)).toBeUndefined()
  })

  test("is over with the end of its turn, and nothing is held for a session that cannot be read", () => {
    const asked = new AskedStore()
    asked.sent("s", "m1", 200)
    asked.taken("s", "m1")
    expect(asked.ended("s")).toBe(true)
    expect(asked.ended("s")).toBe(false)
    asked.sent("s", "m2", 300)
    expect(asked.since("s", undefined, 310)).toBeUndefined()
    expect(asked.since("s", running, 320)).toBeUndefined()
  })
})

describe("the queue while the human waits for a reply", () => {
  const queues: CommandQueue[] = []
  afterEach(() => {
    for (const queue of queues.splice(0)) queue.dispose()
  })

  const open = (logDir = mkdtempSync(join(tmpdir(), "board-asked-"))) => {
    const queue = new CommandQueue({ logDir, batchMs: 20, minFreeMb: { light: 0, heavy: 0, watch: 0 } })
    queues.push(queue)
    const sent: string[] = []
    const human: { since?: number } = {}
    const wake: Wake = async (_session, text) => void sent.push(text)
    wake.waitingSince = async () => human.since
    queue.attach("p", wake)
    return { queue, sent, human, logDir }
  }
  const news = (queue: CommandQueue, id: string, over: { routine?: boolean; human?: boolean } = {}) => queue.deliver({ id, projectID: "p", sessionID: "ses_x", text: id, ...over })

  test("keeps routine news and sends the rest, then all of it together", async () => {
    const { queue, sent, human } = open()
    human.since = Date.now()
    news(queue, "one", { routine: true })
    news(queue, "urgent")
    news(queue, "two", { routine: true })
    await until(() => sent.length === 1)
    expect(sent).toEqual(["urgent"])
    await sleep(100)
    queue.retry()
    await sleep(100)
    expect(sent).toHaveLength(1)
    expect(queue.willWake("ses_x")).toBe(true)
    delete human.since
    queue.retry()
    await until(() => sent.length === 2)
    expect(sent[1]).toBe("one\n\n---\n\ntwo")
    expect(queue.willWake("ses_x")).toBe(false)
  })

  test("sends the human's own words ahead of what was waiting", async () => {
    const { queue, sent } = open()
    news(queue, "old", { routine: true })
    news(queue, "my question", { human: true })
    await until(() => sent.length === 1)
    expect(sent).toEqual(["my question"])
  })

  test("holds a command that went well, unless the turn started it", async () => {
    const { queue, sent, human } = open()
    const run = (command: string) => queue.runInBackground({ command, wrapped: command, description: command, weight: "light", cwd: tmpdir(), sessionID: "ses_x", projectID: "p" })
    run("echo earlier")
    await sleep(20)
    human.since = Date.now()
    run("echo wanted")
    run("echo broken; exit 3")
    await until(() => queue.snapshot("p").recent.length === 3)
    await until(() => sent.join().includes("echo wanted") && sent.join().includes("echo broken"))
    expect(sent.join()).not.toContain("echo earlier")
    delete human.since
    queue.retry()
    await until(() => sent.join().includes("echo earlier"))
  }, 30_000)

  test("keeps what it holds over a restart", async () => {
    const first = open()
    first.human.since = Date.now()
    news(first.queue, "kept", { routine: true })
    await sleep(100)
    first.queue.dispose()
    const second = open(first.logDir)
    await until(() => second.sent.length === 1)
    expect(second.sent).toEqual(["kept"])
    expect(first.sent).toEqual([])
  })
})
