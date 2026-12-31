import { auditLine, auditOf, findingNotes, findingState, numberIn, publicQuestion, type Action, type Audit, type Finding } from "../action-text.js"
import type { Extras } from "./extras.js"
import type { Feed } from "./feed.js"
import { fileParts } from "./files.js"
import { age, count } from "./format.js"
import { fitted } from "./goals.js"
import { statusRow } from "./items.js"

const DIALOG = "audit"

type Host = {
  data(feed: Feed): Extras
  version(): number
  seen(feed: Feed): void
  reload(feed: Feed): Promise<void>
  /** The dialog that starts an audit, or the fix of a finding. */
  start(feed: Feed, finding: Finding | undefined, back: () => void): void
  issue(feed: Feed, target: { number: number; url: string; title: string }): void
  pull(feed: Feed, target: { number: number; url: string; title: string }): void
  session(feed: Feed, sessionID: string, agent: string): void
  task(feed: Feed): void
  closed(): void
}

/** The window of the codebase audit: its runs, what it found, and what a person does with each finding. */
export function createAudit(ctx: WindowContext, ui: UiLibrary, host: Host) {
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const System = ctx.GetService("System")
  const changed = ctx.CreateSignal()
  const { muted, heading, card } = fileParts(ui)
  const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))
  const money = (value: number) => `$${value.toFixed(2)}`

  let shown: { feed: Feed } | undefined
  /** Findings picked to make issues of. */
  const picked = new Set<string>()
  /** What was folded or unfolded against what is shown by itself. */
  const toggled = new Set<string>()
  let creating = false

  const toggle = (set: Set<string>, key: string) => {
    if (!set.delete(key)) set.add(key)
    changed.Fire()
  }

  const open = (feed: Feed) => {
    if (shown?.feed !== feed) picked.clear()
    shown = { feed }
    Dialog.Open(DIALOG)
    void host.reload(feed)
  }

  const close = () => {
    shown = undefined
    Dialog.Close()
  }

  const createIssues = async (feed: Feed, ids: string[], back: () => void) => {
    if (creating) return
    creating = true
    changed.Fire()
    type Made = { created: { number: number }[]; ask?: string[]; problem?: string }
    try {
      let made = await feed.run<Made>("createIssues", { ids }, 120)
      if (made.ask) {
        const sure = await Dialog.ConfirmAsync({ title: "Create a public issue?", body: publicQuestion(made.ask), confirmLabel: "Create public issue" })
        back()
        if (!sure) made = { created: [] }
        else made = await feed.run<Made>("createIssues", { ids, publicOK: true }, 120)
      }
      if (made.created.length) Toast.Success(made.created.length === 1 ? `Created issue #${made.created[0]!.number}` : `Created ${made.created.length} issues`)
      if (made.problem) Toast.Error("Could not create every issue", made.problem)
      else if (made.created.length) picked.clear()
    } catch (error) {
      Toast.Error("Could not create the issue", reason(error))
    }
    creating = false
    changed.Fire()
    await host.reload(feed)
  }

  const change = async (feed: Feed, input: object, done: string, failed: string) => {
    try {
      await feed.run("dismissFinding", input)
      Toast.Success(done)
    } catch (error) {
      Toast.Error(failed, reason(error))
    }
    await host.reload(feed)
  }

  const dismiss = async (feed: Feed, finding: Finding, back: () => void) => {
    const typed = await Dialog.PromptAsync({ title: `Dismiss ${finding.id}?`, body: "Later audits leave it out. Say why.", placeholder: "Reason", confirmLabel: "Dismiss" })
    back()
    if (typed?.trim()) await change(feed, { id: finding.id, reason: typed.trim() }, `Dismissed ${finding.id}`, `Could not dismiss ${finding.id}`)
  }

  const markFixed = (feed: Feed, id: string) => change(feed, { id, fixed: true }, `Marked ${id} as fixed`, `Could not mark ${id} as fixed`)
  const reopen = (feed: Feed, id: string) => change(feed, { id, reopen: true }, `Reopened ${id}`, `Could not reopen ${id}`)

  type Where = { feed: Feed; audit: Audit; back(): void; leave(): void }

  const on = (view: View, run: () => void) => view.Handler(() => run())
  const link = (view: View, key: string, text: string, run: () => void, variant: ButtonVariant = "ghost") => ui.button({ key, text, size: "small", variant, onPress: on(view, run) })

  /** The buttons that lead from an action to its agent, task and pull request. */
  const ways = (view: View, { feed, leave }: Where, action: Action) => [
    link(view, `session:${action.id}`, `Go to ${action.agent}`, () => (leave(), host.session(feed, action.sessionID, action.agent))),
    action.taskID ? link(view, `task:${action.id}`, "Open task", () => (leave(), host.task(feed))) : null,
    action.pr ? link(view, `pr:${action.id}`, `Open PR #${numberIn(action.pr)}`, () => (leave(), host.pull(feed, { number: numberIn(action.pr!)!, url: action.pr!, title: action.title }))) : null,
  ]

  const run = (view: View, where: Where, action: Action) => {
    const result = action.result
    const unfolded = !!result && (action.id === where.audit.handedIn?.id) !== toggled.has(action.id)
    const fold = unfolded ? "Hide summary" : "Show summary"
    return card(`run:${action.id}`, [
      ui.col({ w: "full", gap: 8, px: 12, py: 10 }, [
        statusRow(
          ui,
          action,
          where.audit.all,
          13,
          ui.row({ gap: 4, align: "center" }, [
            muted(age(action.finishedAt ?? action.startedAt, System.Now()), { wrap: false }),
            result ? ui.iconButton({ key: `summary:${action.id}`, icon: unfolded ? "chevron-down" : "chevron-right", variant: "ghost-muted", size: "small", label: fold, help: fold, onPress: on(view, () => toggle(toggled, action.id)) }) : null,
          ]),
        ),
        action.spent !== undefined && action.budget !== undefined ? muted(`${money(action.spent)} of ${money(action.budget)} used`) : null,
        action.instruction ? muted(fitted(`Instruction: ${action.instruction}`, 36)) : null,
        ...(unfolded ? [ui.markdown({ source: result.summary, size: "normal" }), muted("Checked"), ui.markdown({ source: result.checked, size: "normal" })] : []),
        ui.frame({ w: "full", direction: "row", wrap: true, gap: 4, align: "center" }, ways(view, where, action)),
      ]),
    ])
  }

  const finding = (view: View, where: Where, item: Finding) => {
    const { feed, audit, back, leave } = where
    const open = item.state === "open"
    const idle = audit.fix(item.id)?.state !== "working"
    const unfolded = toggled.has(`finding:${item.id}`)
    const fix = audit.fix(item.id)
    const head = `${item.id} · ${item.priority}`
    const place = item.file && (item.line ? `${item.file}:${item.line}` : item.file)
    return card(`finding:${item.id}`, [
      ui.col({ w: "full", gap: 6, px: 12, py: 10 }, [
        ui.row({ w: "full", gap: 8, align: "center" }, [
          open && !item.issue ? ui.checkbox({ key: `pick:${item.id}`, text: head, checked: picked.has(item.id), onChange: on(view, () => toggle(picked, item.id)) }) : muted(head, { wrap: false }),
          item.security ? ui.badge({ text: "security", variant: "subtle" }) : null,
          open ? null : muted(findingState(item)),
        ]),
        ui.text(fitted(item.title, 34), { size: 13, lineHeight: 18, weight: "medium", color: open ? "text-strong" : "text-muted", wrap: true, selectable: true }),
        place ? muted(fitted(place, 34), { selectable: true }) : null,
        item.dismissed ? muted(fitted(`Dismissed: ${item.dismissed}`, 34)) : null,
        ...findingNotes(item).map((note) => muted(fitted(note, 34), { selectable: true })),
        ...(unfolded ? [ui.markdown({ source: item.body, size: "normal" }), item.fix ? ui.markdown({ source: `Suggested fix: ${item.fix}`, size: "normal" }) : null] : []),
        fix ? statusRow(ui, fix, audit.all, 11) : null,
        ui.frame({ w: "full", direction: "row", wrap: true, gap: 4, align: "center" }, [
          link(view, `details:${item.id}`, unfolded ? "Hide details" : "Details", () => toggle(toggled, `finding:${item.id}`)),
          item.issue
            ? link(view, `issue:${item.id}`, `Open issue #${item.issue.number}`, () => (leave(), host.issue(feed, { ...item.issue!, title: item.title })))
            : open
              ? link(view, `create:${item.id}`, "Create issue", () => void createIssues(feed, [item.id], back), "neutral")
              : null,
          open && idle ? link(view, `fix:${item.id}`, "Fix", () => host.start(feed, item, back), "neutral") : null,
          (open && idle) || item.claimed ? link(view, `fixed:${item.id}`, "Mark as fixed", () => void markFixed(feed, item.id)) : null,
          open && idle ? link(view, `dismiss:${item.id}`, "Dismiss", () => void dismiss(feed, item, back)) : null,
          item.state === "dismissed" || item.state === "fixed" ? link(view, `reopen:${item.id}`, "Reopen", () => void reopen(feed, item.id)) : null,
          ...(fix ? ways(view, where, fix) : []),
        ]),
      ]),
    ])
  }

  ctx.AddDialog({
    id: DIALOG,
    size: "x-large",
    onDismiss: () => {
      shown = undefined
      host.closed()
    },
    render: (view) => {
      changed.Version()
      host.version()
      const mine = shown
      if (!mine) return null
      const { feed } = mine
      host.seen(feed)
      const acts = host.data(feed).acts
      const audit = auditOf(acts?.actions ?? [], acts?.findings ?? {})
      const where: Where = {
        feed,
        audit,
        back: () => {
          if (shown === mine) Dialog.Open(DIALOG)
        },
        leave: close,
      }
      const runs = [...new Set([audit.latest, audit.handedIn])].filter((action) => action !== undefined)
      const chosen = audit.open.filter((item) => picked.has(item.id) && !item.issue)
      const older = toggled.has("closed")
      return ui.col({ w: "full", h: "full", minH: 0, gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.col({ w: "full", gap: 4 }, [
          ui.text("Codebase audit", { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading" }),
          muted(auditLine(audit)),
        ]),
        ui.col({ key: "audit-scroll", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true, gap: 12 }, [
          acts ? null : ui.row({ w: "full", justify: "center", py: 16 }, [ui.loader({ size: 16 })]),
          ...runs.map((action) => run(view, where, action)),
          audit.open.length ? heading(count(audit.open.length, "open finding")) : audit.handedIn ? muted("No open findings.") : null,
          ...audit.open.map((item) => finding(view, where, item)),
          audit.claimed.length ? heading(`${audit.claimed.length} fixed, not checked yet`) : null,
          ...audit.claimed.map((item) => finding(view, where, item)),
          audit.closed.length ? ui.row({ w: "full" }, [link(view, "closed-findings", `${older ? "Hide" : "Show"} ${audit.closed.length} fixed or dismissed`, () => toggle(toggled, "closed"))]) : null,
          ...(older ? audit.closed.map((item) => finding(view, where, item)) : []),
        ]),
        ui.frame({ w: "full", direction: "row", wrap: true, gap: 8, justify: "end", align: "center" }, [
          ui.button({ key: "audit-close", text: "Close", variant: "neutral", onPress: on(view, () => (close(), host.closed())) }),
          chosen.length ? ui.button({ key: "audit-issues", text: `Create ${count(chosen.length, "issue")}`, variant: "neutral", loading: creating, onPress: on(view, () => void createIssues(feed, chosen.map((item) => item.id), where.back)) }) : null,
          acts && !audit.working ? ui.button({ key: "audit-start", text: audit.latest ? "Audit again" : "Audit", variant: "primary", onPress: on(view, () => host.start(feed, undefined, where.back)) }) : null,
        ]),
      ])
    },
  })

  return { open }
}
