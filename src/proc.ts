import { execFileSync } from "node:child_process"
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { cpus, freemem, totalmem } from "node:os"
import { processStart, WINDOWS, windowsBootId } from "./windows.js"

const TAIL_BYTES = 20_000
const TAIL_LINES = 120

export function freeMemoryMb() {
  try {
    const line = readFileSync("/proc/meminfo", "utf8")
      .split("\n")
      .find((l) => l.startsWith("MemAvailable:"))
    return line ? Math.floor(Number(line.split(/\s+/)[1]) / 1024) : Infinity
  } catch {
    return Math.floor(freemem() / 1048576)
  }
}

/** The machine's RAM in MB, or undefined where it cannot be read. */
export function totalMemoryMb() {
  try {
    const line = readFileSync("/proc/meminfo", "utf8")
      .split("\n")
      .find((l) => l.startsWith("MemTotal:"))
    const mb = line ? Math.floor(Number(line.split(/\s+/)[1]) / 1024) : 0
    return mb > 0 ? mb : undefined
  } catch {
    return Math.floor(totalmem() / 1048576) || undefined
  }
}

function cpuTimes() {
  try {
    const parts = readFileSync("/proc/stat", "utf8").split("\n")[0].trim().split(/\s+/).slice(1, 9).map(Number)
    return { total: parts.reduce((a, b) => a + b, 0), idle: parts[3] + (parts[4] ?? 0) }
  } catch {
    const times = cpus().map((cpu) => cpu.times)
    return { total: times.reduce((sum, t) => sum + t.user + t.nice + t.sys + t.idle + t.irq, 0), idle: times.reduce((sum, t) => sum + t.idle, 0) }
  }
}

let cpuSample = { idle: 0, total: 0, at: 0, pct: 0 }

export function systemUsage() {
  let memPercent = 0
  try {
    const info = readFileSync("/proc/meminfo", "utf8")
    const field = (name: string) => Number(info.match(new RegExp(`^${name}:\\s+(\\d+)`, "m"))?.[1] ?? 0)
    const total = field("MemTotal")
    if (total > 0) memPercent = Math.round((100 * (total - field("MemAvailable"))) / total)
  } catch {
    memPercent = Math.round(100 * (1 - freemem() / totalmem()))
  }
  try {
    const { total, idle } = cpuTimes()
    const now = Date.now()
    if (now - cpuSample.at >= 1000) {
      const pct = cpuSample.at && total > cpuSample.total ? Math.round(100 * (1 - (idle - cpuSample.idle) / (total - cpuSample.total))) : 0
      cpuSample = { idle, total, at: now, pct: Math.max(0, Math.min(100, pct)) }
    }
  } catch {}
  return { memPercent, cpuPercent: cpuSample.pct }
}

export function readProc(pid: number): { state: string; start: string } | undefined {
  if (WINDOWS) {
    const start = processStart(pid)
    return start === undefined ? undefined : { state: "R", start }
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
    return { state: rest[0], start: rest[19] }
  } catch {
    return undefined
  }
}

export function bootId() {
  if (WINDOWS) return windowsBootId()
  try {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
  } catch {
    return ""
  }
}

export function isAlive(job: { pid: number | null; pidStart: string | null }) {
  if (job.pid === null) return false
  const proc = readProc(job.pid)
  if (!proc || proc.state === "Z") return false
  return !job.pidStart || proc.start === job.pidStart
}

/** The KB in a page of memory: 4 on most machines, 16 or 64 on some ARM ones. */
let pageKb: number | undefined
const readPageKb = () => {
  try {
    return Number(execFileSync("getconf", ["PAGESIZE"], { encoding: "utf8" })) / 1024 || 4
  } catch {
    return 4
  }
}

export function sessionUsage(sid: number) {
  let kb = 0
  const pids: number[] = []
  const page = (pageKb ??= readPageKb())
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8")
      const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
      if (Number(rest[3]) !== sid || rest[0] === "Z") continue
      kb += Number(rest[21]) * page
      pids.push(Number(name))
    } catch {}
  }
  return { mb: Math.round(kb / 1024), pids }
}

/**
 * Puts a finished temporary file in place of `file`. Windows refuses that for a moment while another process, such as a
 * second server or a virus scanner, has the file open.
 */
export function replaceFile(tmp: string, file: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      return renameSync(tmp, file)
    } catch (error) {
      if (!WINDOWS || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error
      if (attempt < 5) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
        continue
      }
      // Last resort: write into the file that is there, not a new one. It is not assumed to keep the file's access list: a caller that
      // needs a particular one (the accounts file) sets it again afterwards.
      if (!existsSync(file)) throw error
      writeFileSync(file, readFileSync(tmp))
      return rmSync(tmp, { force: true })
    }
  }
}

/** Reads a file that Windows may refuse for a moment, for the reason replaceFile has. */
export function readShared(file: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      return readFileSync(file, "utf8")
    } catch (error) {
      if (!WINDOWS || attempt >= 50 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
}

export function readExit(file: string) {
  try {
    const code = Number.parseInt(readFileSync(file, "utf8").trim(), 10)
    return Number.isNaN(code) ? undefined : code
  } catch {
    return undefined
  }
}

/** Whether a new file with something in it can be made next to this one. */
export function canWriteBeside(file: string) {
  const probe = `${file}.room`
  try {
    writeFileSync(probe, "0")
    return true
  } catch {
    return false
  } finally {
    try {
      rmSync(probe, { force: true })
    } catch {}
  }
}

const CHECK_MARK = /^--- check at \d{2}:\d{2}:\d{2} ---$/

export function lastCheck(tail: string) {
  const lines = tail.split("\n")
  const at = lines.findLastIndex((line) => CHECK_MARK.test(line))
  return at === -1 ? tail : lines.slice(at + 1).join("\n").trim()
}

const LOG_CHUNK = 64 * 1024

/**
 * A part of a log that may still be growing: from `offset` on, or its last part without one. `next` is where to go on.
 * A character that is only half written is left for the next read. `skipped` says there is text before this part that
 * was not asked for, or that a file that was replaced starts again.
 */
export function readLog(file: string, offset?: number, chunk = LOG_CHUNK): { text: string; next: number; skipped: boolean } {
  let fd: number
  try {
    fd = openSync(file, "r")
  } catch {
    return { text: "", next: 0, skipped: false }
  }
  try {
    const size = fstatSync(fd).size
    const known = offset !== undefined && offset >= 0 && offset <= size
    let from = known ? Math.floor(offset) : Math.max(0, size - chunk)
    const buffer = Buffer.alloc(Math.min(chunk, size - from))
    let end = readSync(fd, buffer, 0, buffer.length, from)
    // Not at a character's start: the tail began in the middle of one.
    let start = 0
    if (!known) while (start < Math.min(3, end) && (buffer[start]! & 0xc0) === 0x80) start++
    let lead = end - 1
    while (lead >= Math.max(0, end - 3) && (buffer[lead]! & 0xc0) === 0x80) lead--
    if (lead >= 0) {
      const byte = buffer[lead]!
      const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1
      if (lead + length > end && length > 1) end = lead
    }
    return { text: buffer.toString("utf8", start, Math.max(start, end)), next: from + end, skipped: !known && from > 0 }
  } finally {
    closeSync(fd)
  }
}

export function readTail(file: string) {
  try {
    const fd = openSync(file, "r")
    try {
      const size = fstatSync(fd).size
      const length = Math.min(size, TAIL_BYTES)
      const buffer = Buffer.alloc(length)
      readSync(fd, buffer, 0, length, size - length)
      return buffer.toString("utf8").split("\n").slice(-TAIL_LINES).join("\n")
    } finally {
      closeSync(fd)
    }
  } catch {
    return ""
  }
}

