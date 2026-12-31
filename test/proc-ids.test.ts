import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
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
})
