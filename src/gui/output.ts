import type { JobLog } from "../view/host.js"
import { readableLog } from "../view/log.js"
import type { Feed } from "./feed.js"

const OUTPUT = "output"
const READ_SEC = 1
/** Only what can still be on screen is kept, so a command that prints for hours does not fill the memory. */
const KEEP = 256 * 1024

export type OutputJob = { id: string; description: string; sessionID?: string }

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** A line with its words cut where they are too long for the window, which wraps between words only. */
const wrapped = (line: string) => line.replace(/\S{80}(?=\S)/g, "$&\n") || " "

const statusOf = (log: Omit<JobLog, "text" | "next"> | undefined): { text: string; tone?: "success" | "danger" } => {
  if (!log) return { text: "Loading" }
  if (log.state === "queued") return { text: "Waiting for its turn" }
  if (log.state === "running") return { text: "Running", tone: "success" }
  if (log.exitCode === 0) return { text: "Finished" }
  return { text: log.exitCode === null ? "Stopped" : `Failed (exit ${log.exitCode})`, tone: "danger" }
}

/** A command's output in a dialog, followed while the command runs. It stays open when the command ends. */
export function createOutput(ctx: WindowContext, ui: UiLibrary, act: { cancel(feed: Feed, job: OutputJob): Promise<void>; session(feed: Feed, job: OutputJob): void; closed(): void }) {
  const Dialog = ctx.GetService("Dialog")
  const System = ctx.GetService("System")
  const changed = ctx.CreateSignal()
  type Shown = { feed: Feed; job: OutputJob; raw: string; next?: number; log?: Omit<JobLog, "text" | "next">; problem?: string; follow: boolean; y: number }
  let shown: Shown | undefined

  const read = async (mine: Shown) => {
    let more = true
    try {
      const part = await mine.feed.run<JobLog>("jobLog", { id: mine.job.id, ...(mine.next === undefined ? {} : { offset: mine.next }) })
      if (shown !== mine) return
      // The start that was left out is said once, by the first read.
      mine.log = { state: part.state, exitCode: part.exitCode, skipped: mine.log?.skipped || part.skipped }
      mine.problem = undefined
      if (part.text) mine.raw = (mine.raw + part.text).slice(-KEEP)
      more = part.state !== "finished" || part.next !== mine.next
      mine.next = part.next
    } catch (error) {
      if (shown !== mine) return
      mine.problem = reason(error)
    }
    changed.Fire()
    if (more) task.delay(READ_SEC, () => void (shown === mine && read(mine)))
  }

  /** Scrolling up stops at what is being read, and the end follows the output again. */
  const scrolled = (mine: Shown, y: number, maxY: number) => {
    if (y >= maxY - 8) mine.follow = true
    else if (y < mine.y) mine.follow = false
    mine.y = y
  }

  const close = () => {
    shown = undefined
    Dialog.Close()
    act.closed()
  }

  ctx.AddDialog({
    id: OUTPUT,
    size: "large",
    onDismiss: () => {
      shown = undefined
      act.closed()
    },
    render: (view) => {
      changed.Version()
      if (!shown) return null
      const { feed, job, raw, log, problem } = shown
      const status = statusOf(log)
      const text = readableLog(raw).trimEnd()
      const lines = [...(log?.skipped ? ["Earlier output is in the log file."] : []), ...text.split("\n")]
      const mine = shown
      return ui.col({ w: "full", h: "full", minH: 0, gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.row({ w: "full", gap: 12, align: "center" }, [
          ui.text(job.description, { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", truncate: true, noWrap: true, grow: 1, shrink: true, minW: 0 }),
          ui.row({ gap: 6, align: "center" }, [
            status.tone ? ui.box({ w: 6, h: 6, radius: 3, fill: `status-${status.tone}` }) : null,
            ui.text(status.text, { size: 12, lineHeight: 16, color: "text-muted" }),
          ]),
        ]),
        ui.col({ key: `log:${job.id}`, w: "full", grow: 1, minH: 0, shrink: true, fill: "surface-1", border: "border-weak", radius: 8, clip: true }, [
          text
            ? ui.virtualList({
                key: "log-lines",
                w: "full",
                h: "full",
                grow: 1,
                minH: 0,
                count: lines.length,
                estimatedRowHeight: 18,
                version: `${job.id}|${shown.next}|${lines.length}`,
                scrollToIndex: shown.follow ? lines.length - 1 : undefined,
                onScroll: view.Handler((event) => scrolled(mine, event.y ?? 0, event.maxY ?? 0)),
                renderRow: (index) =>
                  ui.col({ w: "full", px: 12, pt: index === 0 ? 10 : 0, pb: index === lines.length - 1 ? 10 : 0 }, [
                    ui.text(wrapped(lines[index]!), { w: "full", mono: true, size: 12, lineHeight: 18, color: "text-base", wrap: true, selectable: true }),
                  ]),
              })
            : ui.box({ px: 12, py: 10 }, [ui.text(log ? "No output yet" : "", { size: 12, lineHeight: 18, color: "text-muted" })]),
        ]),
        problem ? ui.text(problem, { size: 12, lineHeight: 16, color: "status-danger", wrap: true }) : null,
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          log && log.state !== "finished" ? ui.button({ key: "output-cancel", text: "Cancel command", variant: "danger", onPress: view.Handler(() => void act.cancel(feed, job)) }) : null,
          text ? ui.button({ key: "output-copy", text: "Copy", variant: "ghost", onPress: view.Handler(() => System.CopyText(text)) }) : null,
          job.sessionID
            ? ui.button({
                key: "output-session",
                text: "Go to session",
                variant: "ghost",
                onPress: view.Handler(() => {
                  close()
                  act.session(feed, job)
                }),
              })
            : null,
          ui.button({ key: "output-close", text: "Close", variant: "neutral", onPress: view.Handler(close) }),
        ]),
      ])
    },
  })

  return (feed: Feed, job: OutputJob) => {
    shown = { feed, job, raw: "", follow: true, y: 0 }
    Dialog.Open(OUTPUT)
    void read(shown)
  }
}
