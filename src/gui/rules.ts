import { ASK_KINDS, ASK_LABELS, ASK_ON, KINDS, type AskKind } from "../action-text.js"
import type { Role } from "../roles.js"
import type { RuleInput, Run, Trigger } from "../rules.js"
import { lacksMethod, type Feed } from "./feed.js"
import { age, ago, dots } from "./format.js"
import { parseLimit } from "./goals.js"

/**
 * Two sections of the Board settings page, and the dialog of one rule: "Labels and comments", which is the one rule that
 * starts work when asked on the host, and "Start agents on events", which holds the others.
 */

export type RuleRow = Required<Omit<RuleInput, "audit" | "budget">> & Pick<RuleInput, "audit" | "budget"> & {
  enabled: boolean
  roleName: string
  next?: number
  waiting: number
  spent: boolean
  problem?: string
  passed?: string
  last?: Pick<Run, "id" | "at" | "status" | "text" | "url" | "reason" | "agent" | "sessionID"> & { state?: "working" | "asking" | "done" | "gone"; result?: string }
}

type Loaded = { rules: RuleRow[]; folder: string; repository?: string }
type Draft = { id?: string; type: Trigger["type"]; days: number[]; hours: number; role: string; perDay: number; anyone: boolean; post: boolean; audit: boolean }

const RULE_DIALOG = "rule"
/** Monday first, by `Date.getDay`. */
const WEEK: [number, string][] = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [0, "Sun"]]
const EVENTS: [Trigger["type"], string][] = [["issue", "A new issue"], ["ci", "CI fails on a branch"], ["daily", "A time of day"], ["hours", "Every few hours"]]
const ASKED_NAME = "Label or comment"
const HINTS: Record<Trigger["type"], string> = {
  issue: "{title}, {number} and {url} stand for the issue. Its text is added below the task.",
  ci: "{branch}, {check}, {title} and {url} stand for the failure.",
  asked: "",
  daily: "",
  hours: "",
}
const ANYONE = "Strangers can then start this agent and write text it reads."

export const whenWords = (trigger: Trigger) => {
  if (trigger.type === "issue") return trigger.label ? `New issue labelled ${trigger.label}` : "New issue"
  if (trigger.type === "ci") return `CI fails on ${trigger.branch ?? "the default branch"}`
  if (trigger.type === "asked") return "A label or a /board comment"
  if (trigger.type === "hours") return trigger.hours === 1 ? "Every hour" : `Every ${trigger.hours} hours`
  const days = WEEK.filter(([day]) => trigger.days.includes(day)).map(([, name]) => name)
  return `${days.length ? days.join(", ") : "Every day"} at ${trigger.time}`
}

const lastWords = (rule: RuleRow) => {
  const run = rule.last!
  if (run.status === "failed") return `Not started: ${run.reason}`
  if (run.status === "waiting") return rule.spent ? "Waiting for tomorrow" : "Waiting for room"
  if (run.status === "starting") return "Starting"
  if (run.state === "working") return `${run.agent} is working`
  if (run.state === "asking") return `${run.agent} is waiting for your answer`
  if (run.state === "gone") return `${run.agent}'s session is deleted`
  return run.result ? `${run.agent}: ${run.result}` : `${run.agent} finished`
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function createRuleSettings(
  ctx: WindowContext,
  ui: UiLibrary,
  input: {
    feed: () => Feed | undefined
    changed: () => void
    version: () => number
    reload: (feed: Feed) => Promise<void>
    open: (feed: Feed, sessionID: string, agent: string) => void
    roles: () => Role[]
  },
) {
  const Dialog = ctx.GetService("Dialog")
  const Menu = ctx.GetService("Menu")
  const Toast = ctx.GetService("Toast")
  const System = ctx.GetService("System")

  const name = ctx.CreateEditor()
  const label = ctx.CreateEditor()
  const branch = ctx.CreateEditor()
  const time = ctx.CreateEditor()
  const text = ctx.CreateEditor()
  const people = ctx.CreateEditor()
  const limit = ctx.CreateEditor()
  const labels = { implement: ctx.CreateEditor(), investigate: ctx.CreateEditor(), review: ctx.CreateEditor(), fix: ctx.CreateEditor() }

  /** Left out by a server whose board has no rules. */
  let loaded: Loaded | undefined
  let failed = ""
  let draft: Draft = { type: "issue", days: [], hours: 24, role: "", perDay: 5, anyone: false, post: true, audit: false }
  let saving = false

  const usable = () => input.roles().filter((role) => !role.hidden)

  const load = async (feed: Feed) => {
    const rules = await feed.run<Loaded>("rules", {}).then(
      (result) => result,
      (error) => (lacksMethod(error) ? undefined : reason(error)),
    )
    if (input.feed() !== feed) return
    loaded = typeof rules === "object" && Array.isArray(rules.rules) ? rules : undefined
    failed = typeof rules === "string" ? rules : ""
    input.changed()
  }

  const reset = () => {
    loaded = undefined
    failed = ""
  }

  const act = async (feed: Feed, method: string, args: object, done: string, problem: string) => {
    try {
      await feed.run(method, args)
      Toast.Success(done)
    } catch (error) {
      Toast.Error(problem, reason(error))
    }
    await input.reload(feed)
  }

  const run = async (feed: Feed, rule: RuleRow, again?: string) => {
    try {
      const made = await feed.run<{ status: Run["status"]; agent?: string; reason?: string }>("runRule", { id: rule.id, ...(again ? { run: again } : {}) })
      if (made.status === "failed") Toast.Error("Could not start the agent", made.reason)
      else Toast.Success(made.status === "waiting" ? "Waiting for room" : made.agent ? `Started ${made.agent}` : "Starting")
    } catch (error) {
      Toast.Error("Could not run the rule", reason(error))
    }
    await input.reload(feed)
  }

  const edit = (rule?: RuleRow) => {
    const trigger = rule?.trigger
    draft = {
      id: rule?.id,
      type: trigger?.type ?? "issue",
      days: trigger?.type === "daily" ? [...trigger.days] : [],
      hours: trigger?.type === "hours" ? trigger.hours : 24,
      role: rule?.role ?? (usable().find((role) => role.name === "Worker") ?? usable()[0])?.id ?? "",
      perDay: rule?.perDay ?? 5,
      anyone: rule?.anyone ?? false,
      post: trigger?.type === "asked" ? trigger.post : true,
      audit: rule?.audit ?? false,
    }
    limit.SetText(rule?.budget === undefined ? "" : String(rule.budget))
    people.SetText(trigger?.type === "asked" ? trigger.people.join(", ") : "")
    for (const kind of ASK_KINDS) labels[kind].SetText(trigger?.type === "asked" ? trigger.labels[kind] : ASK_LABELS[kind])
    name.SetText(rule?.name ?? "")
    label.SetText(trigger?.type === "issue" ? (trigger.label ?? "") : "")
    branch.SetText(trigger?.type === "ci" ? (trigger.branch ?? "") : "")
    time.SetText(trigger?.type === "daily" ? trigger.time : "09:00")
    text.SetText(rule?.task ?? "")
    Dialog.Open(RULE_DIALOG)
  }

  const trigger = (): Trigger => {
    if (draft.type === "issue") return { type: "issue", ...(label.Text().trim() ? { label: label.Text().trim() } : {}) }
    if (draft.type === "ci") return { type: "ci", ...(branch.Text().trim() ? { branch: branch.Text().trim() } : {}) }
    if (draft.type === "daily") return { type: "daily", time: time.Text().trim(), days: draft.days }
    if (draft.type === "hours") return { type: "hours", hours: draft.hours }
    return {
      type: "asked",
      labels: Object.fromEntries(ASK_KINDS.map((kind) => [kind, labels[kind].Text().trim()])) as Record<AskKind, string>,
      people: people.Text().split(/[\s,]+/).filter(Boolean),
      post: draft.post,
    }
  }

  const asked = () => draft.type === "asked"
  const scheduled = () => draft.type === "daily" || draft.type === "hours"
  const auditing = () => draft.audit && scheduled()
  const ready = () =>
    !!name.Text().trim() &&
    (asked() || (auditing() ? !Number.isNaN(parseLimit(limit.Text())) : !!text.Text().trim() && !!draft.role)) &&
    (draft.type !== "daily" || /^([01]?\d|2[0-3]):[0-5]\d$/.test(time.Text().trim()))

  const save = async () => {
    const feed = input.feed()
    if (!feed || saving || !ready()) return
    saving = true
    input.changed()
    try {
      const budget = auditing() ? parseLimit(limit.Text()) : undefined
      await feed.run("saveRule", {
        ...(draft.id ? { id: draft.id } : {}),
        name: name.Text().trim(),
        trigger: trigger(),
        role: asked() || auditing() ? "" : draft.role,
        task: asked() ? "" : text.Text().trim(),
        perDay: draft.perDay,
        anyone: draft.type === "issue" && draft.anyone,
        ...(auditing() ? { audit: true, ...(budget === undefined ? {} : { budget }) } : {}),
      })
      Toast.Success("Rule saved")
      Dialog.Close()
    } catch (error) {
      Toast.Error("Could not save the rule", reason(error))
    }
    saving = false
    await input.reload(feed)
  }

  const change = (next: Partial<Draft>) => {
    Object.assign(draft, next)
    input.changed()
  }

  const titled = (heading: string, control: UiNode) => ui.col({ w: "full", gap: 6 }, [ui.text(heading, { size: 12, lineHeight: 16, color: "text-muted" }), control])

  const choice = (key: string, heading: string, value: string, options: [string, string][], pick: (value: string) => void) =>
    ui.row({ w: "full", gap: 12, align: "center", justify: "between" }, [
      ui.text(heading, { size: 13, lineHeight: 16, color: "text-strong" }),
      ui.select({ key, label: heading, value, options: options.map(([value, label]) => ({ value, label })), onChange: (event) => pick(String(event.value)) }),
    ])

  const numbers = (values: number[], value: number): [string, string][] => [...new Set([...values, value])].sort((a, b) => a - b).map((n) => [String(n), String(n)])

  const eventFields = (onSubmit: UiHandler) => {
    if (draft.type === "issue")
      return [
        titled("Label", ui.field({ key: "rule-label", w: "full", editor: label, placeholder: "Any label", label: "Label", onSubmit })),
        ui.col({ w: "full", gap: 4 }, [
          ui.checkbox({ key: "rule-anyone", text: "Also issues by people without write access", checked: draft.anyone, onChange: (event) => change({ anyone: !!event.checked }) }),
          ui.text(ANYONE, { size: 12, lineHeight: 16, color: draft.anyone ? "status-warning" : "text-muted", wrap: true }),
        ]),
      ]
    if (draft.type === "asked") {
      const labelled = (on: "issue" | "pr", heading: string) =>
        titled(
          heading,
          ui.col({ w: "full", gap: 6 }, ASK_KINDS.filter((kind) => ASK_ON[kind] === on).map((kind) =>
            ui.row({ w: "full", gap: 8, align: "center" }, [
              ui.text(KINDS[kind].label, { size: 13, lineHeight: 16, color: "text-strong", w: 80, shrink: false }),
              ui.field({ key: `rule-label-${kind}`, grow: 1, shrink: true, minW: 0, editor: labels[kind], placeholder: "No label", label: `Label for ${KINDS[kind].label}`, onSubmit }),
            ]),
          )),
        )
      return [
        ui.text("People with write access add a label, or write a comment that starts with /board implement, investigate, review or fix. Words after the command are the instruction.", { size: 12, lineHeight: 16, color: "text-muted", wrap: true }),
        labelled("issue", "Labels on issues"),
        labelled("pr", "Labels on pull requests"),
        titled("Others who may ask", ui.field({ key: "rule-people", w: "full", editor: people, placeholder: "User names, separated by commas", label: "Others who may ask", onSubmit })),
        ui.checkbox({ key: "rule-post", text: "Post the result on the issue or PR", checked: draft.post, onChange: (event) => change({ post: !!event.checked }) }),
      ]
    }
    if (draft.type === "ci") return [titled("Branch", ui.field({ key: "rule-branch", w: "full", editor: branch, placeholder: "Default branch", label: "Branch", onSubmit }))]
    if (draft.type === "hours") return [choice("rule-hours", "Hours between runs", String(draft.hours), numbers([1, 2, 3, 4, 6, 8, 12, 24, 48, 168], draft.hours), (value) => change({ hours: Number(value) }))]
    return [
      titled("Time on the server's clock", ui.field({ key: "rule-time", w: 120, editor: time, placeholder: "09:00", label: "Time", onSubmit })),
      titled(
        "Days, or none for every day",
        ui.row({ w: "full", gap: 12, wrap: true }, WEEK.map(([day, short]) =>
          ui.checkbox({
            key: `rule-day:${day}`,
            text: short,
            checked: draft.days.includes(day),
            onChange: (event) => change({ days: event.checked ? [...draft.days, day] : draft.days.filter((other) => other !== day) }),
          }),
        )),
      ),
    ]
  }

  ctx.AddDialog({
    id: RULE_DIALOG,
    title: "Rule",
    render: (view) => {
      input.version()
      const submit = view.Handler(() => void save())
      return ui.col({ w: "full", gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.text(asked() ? "Labels and comments" : draft.id ? "Edit rule" : "Add rule", { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading" }),
        asked() ? null : ui.field({ key: "rule-name", w: "full", editor: name, placeholder: "Name", label: "Name", onSubmit: submit }),
        asked() ? null : choice("rule-event", "When", draft.type, EVENTS, (value) => change({ type: value as Trigger["type"] })),
        ...eventFields(submit),
        scheduled() ? ui.checkbox({ key: "rule-audit", text: "Audit the codebase", checked: draft.audit, onChange: (event) => change({ audit: !!event.checked }) }) : null,
        auditing() ? titled("Spending limit in dollars", ui.field({ key: "rule-limit", w: 160, editor: limit, placeholder: "No limit", label: "Spending limit in dollars", invalid: Number.isNaN(parseLimit(limit.Text())), onSubmit: submit })) : null,
        asked() || auditing() ? null : choice("rule-role", "Role", draft.role, usable().map((role) => [role.id, role.name]), (role) => change({ role })),
        asked() ? null : ui.field({ key: "rule-task", w: "full", minH: 100, maxH: 240, editor: text, multiline: true, placeholder: auditing() ? "Anything to add (optional)" : "What the agent should do", label: auditing() ? "Instruction" : "Task", onSubmit: submit }),
        HINTS[draft.type] ? ui.text(HINTS[draft.type], { size: 12, lineHeight: 16, color: "text-muted", wrap: true }) : null,
        choice("rule-per-day", "Agents a day, at most", String(draft.perDay), numbers([1, 2, 3, 5, 10, 20, 50], draft.perDay), (value) => change({ perDay: Number(value) })),
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({ key: "rule-cancel", text: "Cancel", variant: "ghost", onPress: () => Dialog.Close() }),
          ui.button({ key: "rule-save", text: "Save", variant: "primary", disabled: !ready(), loading: saving, onPress: () => void save() }),
        ]),
      ])
    },
  })

  const menu = async (feed: Feed, rule: RuleRow) => {
    const picked = await Menu.OpenAsync({
      anchorKey: `rule:${rule.id}`,
      align: "end",
      minWidth: 160,
      items: [
        { id: "run", title: "Run now" },
        { id: "edit", title: "Edit" },
        { id: "delete", title: "Delete", icon: "trash", danger: true },
      ],
    })
    if (picked === "run") await run(feed, rule)
    else if (picked === "edit") edit(rule)
    else if (picked === "delete" && (await Dialog.ConfirmAsync({ title: `Delete "${rule.name}"?`, body: "Agents it has started go on.", confirmLabel: "Delete rule", destructive: true })))
      await act(feed, "removeRule", { id: rule.id }, `Deleted "${rule.name}"`, "Could not delete the rule")
  }

  /** What the rule started last, with the way to it. */
  const lastRow = (feed: Feed, rule: RuleRow) => {
    const last = rule.last
    return last
      ? ui.settingsRow(
          { key: `row:run:${rule.id}`, id: `rule-run:${rule.id}`, title: `${last.text} · ${ago(last.at, System.Now())}`, description: lastWords(rule) },
          last.status === "failed"
            ? ui.button({ key: `rule-retry:${rule.id}`, text: "Try again", variant: "neutral", onPress: () => void run(feed, rule, last.id) })
            : last.sessionID && last.state !== "gone"
              ? ui.button({ key: `rule-open:${rule.id}`, text: "Open", label: `Open ${last.agent}`, variant: "neutral", onPress: () => input.open(feed, last.sessionID!, last.agent ?? "This run") })
              : undefined,
        )
      : null
  }

  const rows = (feed: Feed, rule: RuleRow) => {
    const now = System.Now()
    const next = rule.next === undefined ? "" : `Next in ${age(now, rule.next)}`
    return [
      ui.settingsRow(
        {
          key: `row:rule:${rule.id}`,
          id: `rule:${rule.id}`,
          title: rule.name,
          description: dots(
            whenWords(rule.trigger),
            rule.audit ? "Codebase audit" : rule.roleName,
            rule.anyone && "Anyone's issues",
            rule.waiting > 0 && `${rule.waiting} waiting`,
            next,
            rule.problem,
            !rule.last && rule.passed && `Passed over: ${rule.passed}`,
          ),
        },
        ui.row({ gap: 8, align: "center" }, [
          ui.switch({
            key: `rule-on:${rule.id}`,
            label: `${rule.name} is on`,
            checked: rule.enabled,
            onChange: () => void act(feed, "setRule", { id: rule.id, enabled: !rule.enabled }, rule.enabled ? "Rule off" : "Rule on", "Could not change the rule"),
          }),
          ui.iconButton({ key: `rule:${rule.id}`, icon: "dot-grid", label: `Options for ${rule.name}`, variant: "ghost", menuTrigger: true, onPress: () => void menu(feed, rule) }),
        ]),
      ),
      lastRow(feed, rule),
    ]
  }

  const askedRule = () => loaded?.rules.find((rule) => rule.trigger.type === "asked")

  /** The first time it is turned on there is no rule yet, and one is made with the default labels. */
  const turn = (feed: Feed, rule: RuleRow | undefined, on: boolean) =>
    rule
      ? act(feed, "setRule", { id: rule.id, enabled: on }, on ? "Labels and comments on" : "Labels and comments off", "Could not change the setting")
      : act(feed, "saveRule", { name: ASKED_NAME, trigger: { type: "asked", labels: ASK_LABELS, people: [], post: true }, role: "", task: "", perDay: 5, anyone: false }, "Labels and comments on", "Could not change the setting")

  const asks = (feed: Feed | undefined) => {
    if (!feed || !loaded) return null
    const rule = askedRule()
    return ui.settingsList({ key: "asks", title: "Labels and comments" }, [
      ui.settingsRow(
        {
          key: "row:asks",
          id: "asks",
          title: "Start work when asked",
          description: dots("A label such as board:implement, or a /board comment, from people with write access", loaded.repository, rule?.enabled && rule.problem),
        },
        ui.switch({ key: "asks", label: "Start work when asked", checked: !!rule?.enabled, onChange: (event) => void turn(feed, rule, !!event.checked) }),
      ),
      rule
        ? ui.settingsRow(
            {
              key: "row:asks-more",
              id: "asks-more",
              title: "Labels, people and daily limit",
              description: dots(`${rule.perDay} agents a day, at most`, rule.waiting > 0 && `${rule.waiting} waiting`, rule.passed && `Passed over: ${rule.passed}`),
            },
            ui.button({ key: "asks-edit", text: "Edit", label: "Edit labels, people and daily limit", variant: "neutral", onPress: () => edit(rule) }),
          )
        : null,
      rule ? lastRow(feed, rule) : null,
    ])
  }

  const section = (feed: Feed | undefined) => {
    if (!feed || (!loaded && !failed)) return null
    const where = loaded && dots(`Rules of ${loaded.folder.split(/[\\/]/).filter(Boolean).at(-1) ?? loaded.folder}`, loaded.repository)
    return ui.settingsList({ key: "rules", title: "Start agents on events" }, [
      ...(loaded?.rules ?? []).filter((rule) => rule.trigger.type !== "asked").flatMap((rule) => rows(feed, rule)),
      ui.settingsRow(
        { key: "row:rules", id: "rules", title: "Add rule", description: failed || where || "" },
        ui.button({ key: "add-rule", text: "Add rule", variant: "neutral", disabled: !loaded, onPress: () => edit() }),
      ),
    ])
  }

  return { load, reset, asks, section }
}
