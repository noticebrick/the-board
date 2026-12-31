import { describe, expect, test } from "bun:test"
import { spawn, spawnSync } from "node:child_process"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { readProc } from "../src/proc.ts"
import { CommandQueue } from "../src/queue.ts"

const sleep = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms))

describe.skipIf(process.platform !== "linux")("what is read about processes", () => {
  test("the second signal leaves alone a process group that only has the job's old id", async () => {
    const folder = mkdtempSync(join(tmpdir(), "board-reap-"))
    const queue = new CommandQueue({ logDir: folder })
    const other = spawn("sleep", ["30"], { detached: true, stdio: "ignore" })
    const reap = (start: string) => (queue as unknown as { reap(pid: number, start: string): void }).reap(other.pid!, start)
    try {
      await sleep(100)
      reap("1")
      await sleep(200)
      expect(other.signalCode).toBeNull()
      reap(readProc(other.pid!)!.start)
      await sleep(200)
      expect(other.signalCode).toBe("SIGKILL")
    } finally {
      other.kill("SIGKILL")
      queue.dispose()
      rmSync(folder, { recursive: true, force: true })
    }
  })

  test("memory is counted in the machine's page size", () => {
    const folder = mkdtempSync(join(tmpdir(), "board-page-"))
    try {
      writeFileSync(join(folder, "getconf"), "#!/bin/sh\necho 65536\n")
      chmodSync(join(folder, "getconf"), 0o755)
      // A process of its own: the page size is read once. It leads its session, so it can measure itself.
      const code = `const { sessionUsage } = await import(${JSON.stringify(join(import.meta.dir, "../src/proc.ts"))}); console.log(sessionUsage(process.pid).mb, process.memoryUsage().rss / 1048576)`
      const run = spawnSync("setsid", ["-w", process.execPath, "-e", code], { encoding: "utf8", env: { ...process.env, PATH: `${folder}${delimiter}${process.env.PATH}` } })
      const [measured, real] = run.stdout.trim().split(" ").map(Number)
      expect(measured! / real!).toBeGreaterThan(8)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})
