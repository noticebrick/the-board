import { describeAdvice } from "./advice.js"
import type { JobResult } from "./queue.js"

export function fence(content: string, lang = "") {
  const longest = Math.max(2, ...(content.match(/`+/g) ?? []).map((run) => run.length))
  const ticks = "`".repeat(longest + 1)
  return `${ticks}${lang}\n${content}\n${ticks}`
}

function describeResult(r: JobResult) {
  const status = r.overBudget
    ? "KILLED (over memory budget)"
    : r.timedOut
    ? "TIMED OUT"
    : r.cancelled
      ? "CANCELLED"
      : r.outputLimit
        ? "KILLED (output limit)"
        : r.unsaved
          ? "EXIT CODE UNKNOWN (the exit code could not be saved, for example on a full disk; the command may have run to the end and is not run again, so check what it did)"
        : r.lost
          ? "LOST (the process vanished, for example after a host reboot)"
          : r.exitCode === 0
            ? "OK"
            : `FAILED (exit ${r.exitCode})`
  const tier = r.overBudget
    ? [
        r.hardLimitMb
          ? `WRONG TIER: this command allocated memory faster than the queue could poll and hit the hard limit of ${r.hardLimitMb} MB (budget ${r.budgetMb} MB for "${r.weight}"), so the kernel killed it with everything it started.`
          : `WRONG TIER: this command used ${r.peakMb} MB, over the "${r.weight}" budget of ${r.budgetMb} MB, so the queue killed it.`,
        r.weight === "heavy"
          ? "Do not run it again as is. Split it up, reduce its parallelism (for example cargo -j2), or ask the human to raise the budget."
          : `It is not a ${r.weight} command. Run it again with a heavier weight.`,
      ]
    : []
  const advice = describeAdvice(r.advice, r.weight, r.budgetMb)
  const stats = `${status} after ${Math.round(r.ranMs / 1000)}s (queued ${Math.round(r.waitedMs / 1000)}s, peak ${r.peakMb} MB)${r.restored ? ", survived a server restart" : ""}`
  return { tier, stats, advice }
}

/** A message about something a subagent started, for the main agent that reads it. The line goes under the heading. */
export function forSubagent(text: string, title: string | undefined) {
  if (!title) return text
  const line = `Your subagent "${title}" started this, and what arrives for it comes to you. If it still needs this, continue that subagent and pass it on; else handle it yourself.`
  const end = text.indexOf("\n\n")
  return end < 0 ? `${text}\n\n${line}` : `${text.slice(0, end)}\n\n${line}${text.slice(end)}`
}

/** The line for a command the human queued again from the board. */
export const ranAgain = (job: { repeats?: string }) => (job.repeats ? [`The human ran ${job.repeats} again from the board.`] : [])

export function formatWake(
  job: { id: string; description: string; command: string; repeats?: string },
  r: JobResult,
) {
  const { tier, stats, advice } = describeResult(r)
  return [
    "# Queued Command Result",
    `Your board_run_queued command "${job.description}" (${job.id}) has finished.`,
    ...ranAgain(job),
    fence(job.command, "sh"),
    "## Status",
    ...tier.map((line) => `> ${line}`),
    stats,
    ...(advice.length ? ["## Weight For Next Time", ...advice] : []),
    `Full log: \`${r.logFile}\``,
    "## Command Output",
    fence(r.tail),
    "Continue from here; do not run the command again.",
  ].join("\n\n")
}
