import { auditLine, auditOf, buttonsFor, findingState, FINDING_HINT, FOLDER_LABEL, goalFromIssue, holding, otherPulls, rowButtons, skipLabel, skipQuestion, KINDS, noWriteAccess, numberIn, POST_BUTTON, POST_CHECKBOX, startHint, statusLine, toneOf, workOn, type Action, type ActionKind, type Finding, type Work } from "../action-text.js"
import type { Detail, Item, On } from "../forge/issues.js"
import type { Entry } from "../store.js"
import type { Acts, Extras, HostItems } from "./extras.js"
import type { Feed } from "./feed.js"
import { fileParts } from "./files.js"
import { age, ago, count, dots } from "./format.js"
import { fitted, parseLimit, type Kit } from "./goals.js"
import type { MenuPlace, Menus } from "./menu.js"

const ISSUE = "issue"
const START = "start-action"

/** An issue or a pull request of the project's repository, as a row or a window knows it. */
export type Target = { on: On; number: number; url: string; title: string; author?: string; head?: string; entry?: Entry; item?: Item }

export const issueTarget = (item: Item): Target => ({ on: "issue", number: item.number, url: item.url, title: item.title, author: item.author, item })
export const pullTarget = (item: Item, entry?: Entry): Target => ({ on: "pr", number: item.number, url: entry?.url ?? item.url, title: entry?.title ?? item.title, author: item.author, head: item.head, item, entry })
/** A row of the board's own PRs, also before the repository was read. */
export const entryTarget = (entry: Entry): Target => ({ on: "pr", number: entry.pr ?? 0, url: entry.url, title: entry.title, entry })

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
/** The open pull request of the project's repository a row of the board is about. */
export const pullOf = (items: HostItems | undefined, entry: Entry) => items?.pulls.find((item) => same(item.url, entry.url))
export const workFor = (acts: Acts | undefined, url: string): Work => workOn(url, acts?.actions ?? [], acts?.findings ?? {})

const buttonsOf = (target: Target, work: Work) => rowButtons(target.on, work, target.head, target.entry?.state)

const TONES = { working: "accent", stopped: "status-warning", findings: "status-warning", done: "status-success" } as const

export const statusRow = (ui: UiLibrary, action: Action, findings: Finding[], size: number, end?: UiNode) =>
  ui.row({ w: "full", gap: 6, align: "start" }, [
    ui.box({ w: 6, h: 6, radius: 3, mt: size === 11 ? 4 : 6, fill: TONES[toneOf(action, findings)] }),
    ui.text(fitted(statusLine(action, findings), 40), { size, lineHeight: size === 11 ? 14 : 18, color: "text-muted", wrap: true, maxLines: 3, grow: 1, shrink: true, minW: 0 }),
    end ?? null,
  ])

export type RowActions = {
  open(target: Target): void
  start(target: Target, kind: ActionKind): void
  /** `key`: of the row, for picking it. */
  menu(target: Target, place: MenuPlace, key: string): void
  browser(url: string): void
  reload(): void
  signIn(): void
  /** Opens the codebase audit. */
  audit(): void
  startAudit(): void
}

type ListKit = Kit

const mainButton = (kit: ListKit, target: Target, kind: ActionKind | undefined, act: RowActions) =>
  kind ? kit.ui.button({ key: `${kind}:${target.on}:${target.number}`, text: KINDS[kind].label, label: `${KINDS[kind].label} #${target.number}`, size: "small", variant: "neutral", onPress: kit.on(() => act.start(target, kind)) }) : null

/**
 * A row of an issue or a pull request, as the rows of the PRs tab.
 * `offered`: the board can act on it, which it cannot for another repository's. `color`: of its icon, green for what is open.
 */
export function itemRow(kit: ListKit, acts: Acts | undefined, target: Target, key: string, lines: (UiNode | null)[], act: RowActions, offered = true, color: Color = target.item?.draft ? "icon-weak" : "status-success") {
  const { ui, narrow, on } = kit
  const pick = kit.pick(key, target.title)
  const open = (place: MenuPlace) => act.menu(target, place, key)
  const work = workFor(acts, target.url)
  const latest = work.working[0] ?? work.latest
  const button = acts && offered && !pick ? mainButton(kit, target, buttonsOf(target, work).main, act) : null
  const what = target.on === "issue" ? "issue" : "PR"
  return kit.listRow(
    { key, ...(pick?.props ?? { ...kit.pressable(target.title, () => act.open(target)), ...kit.context(key, open) }) },
    pick?.mark ?? ui.icon(target.on === "issue" ? "info" : "branch", { size: 16, color }),
    [
      ...lines,
      latest ? statusRow(ui, latest, work.findings, 11) : null,
      holding(acts, target.url).note ? kit.small(holding(acts, target.url).note!, { color: "text-muted" }) : null,
      narrow && button ? ui.row({ w: "full", pt: 4 }, [button]) : null,
    ],
    pick ? [] : [narrow ? null : button, narrow ? null : ui.iconButton({ key: `browser:${target.url}`, icon: "arrow-up-right", variant: "ghost-muted", size: "small", label: `Open ${what} in browser`, help: `Open ${what} in browser`, onPress: on(() => act.browser(target.url)) }), kit.dotsButton(key, target.title, open, !narrow)],
  )
}

const badges = (ui: UiLibrary, labels: string[]) =>
  labels.length
    ? ui.frame({ w: "full", direction: "row", wrap: true, gap: 4, role: "group", label: "Labels" }, labels.map((text) => ui.badge({ key: `label:${text}`, text, variant: "subtle" })))
    : null

export const hostLines = (kit: Kit, item: Item) => [
  kit.title(item.title, { maxLines: 2 }),
  kit.small(dots(`#${item.number}`, item.author, ago(item.createdAt, kit.now), item.draft && "Draft")),
  badges(kit.ui, item.labels),
]

/** The row that opens the codebase audit. */
function auditRow(kit: ListKit, acts: Acts, act: RowActions): UiNode {
  const { ui, narrow, on } = kit
  const audit = auditOf(acts.actions, acts.findings)
  const latest = audit.latest
  const button = audit.working ? null : ui.button({ key: "audit:start", text: "Audit", label: "Audit the codebase", size: "small", variant: "neutral", onPress: on(act.startAudit) })
  return kit.listRow(
    { key: "audit", ...kit.pressable("Codebase audit", act.audit) },
    ui.icon("magnifying-glass", { size: 16, color: "icon-weak" }),
    [kit.title("Codebase audit"), latest && latest.state !== "done" ? statusRow(ui, latest, audit.all, 11) : kit.small(auditLine(audit)), narrow && button ? ui.row({ w: "full", pt: 4 }, [button]) : null],
    [narrow ? null : button],
  )
}

const cutNote = (kit: ListKit, what: string) => kit.strip({ key: `cut:${what}`, direction: "row", px: 16, py: 6 }, [kit.muted(`The host has more open ${what} than are listed here`, { grow: 1, shrink: true, minW: 0 })])

/** The Issues tab. */
export function drawIssues(kit: ListKit, data: Pick<Extras, "items" | "acts">, act: RowActions): UiNode {
  const { ui, on } = kit
  const { items, acts } = data
  const body = (children: (UiNode | null)[]) => ui.col({ key: "body:issues", w: "full", grow: 1, minH: 0, scrollY: true }, children)
  if (!items) return body([ui.col({ w: "full", grow: 1, center: true, py: 48 }, [ui.loader({ size: 16 })])])
  // An audit reads the folder, so it is there without the host too.
  const audit = acts ? auditRow(kit, acts, act) : null
  if (items.problem)
    return body([
      audit,
      kit.message(
        "info",
        items.signIn ? "Not signed in" : "The issues did not load",
        items.problem,
        items.signIn
          ? ui.button({ key: "issues-signin", text: "Sign in", size: "small", variant: "neutral", onPress: on(act.signIn) })
          : ui.button({ key: "issues-retry", text: "Try again", size: "small", variant: "neutral", onPress: on(act.reload) }),
      ),
    ])
  const head = kit.strip({ key: "issues-head", direction: "row", gap: 8, px: 16, py: 6, align: "center" }, [
    kit.muted(fitted(items.repo ?? "", 36), { grow: 1, shrink: true, minW: 0 }),
    ui.iconButton({ key: "issues-reload", icon: "refresh", variant: "ghost-muted", size: "small", label: "Read the issues again", help: "Read the issues again", onPress: on(act.reload) }),
  ])
  if (!items.issues.length) return body([audit, head, kit.message("info", "No open issues", "Open issues of the repository appear here")])
  const more = items.cut?.issues ? cutNote(kit, "issues") : null
  return body([audit, head, more, ...items.issues.map((item) => itemRow(kit, acts, issueTarget(item), `issue:${item.number}`, hostLines(kit, item), act))])
}

/** The open pull requests nobody on the board opened, under the board's own. */
export function drawOtherPulls(kit: ListKit, data: Pick<Extras, "items" | "acts">, entries: Entry[], act: RowActions): UiNode | null {
  const others = otherPulls(data.items, entries)
  if (!others.length) return null
  return kit.ui.col({ key: "others", w: "full" }, [
    kit.listHeading("Open on the repository", others.length),
    data.items?.cut?.pulls ? cutNote(kit, "pull requests") : null,
    ...others.map((item) => itemRow(kit, data.acts, pullTarget(item), `other:${item.number}`, hostLines(kit, item), act)),
  ])
}

type Host = {
  data(feed: Feed): Extras
  /** Changes of the board redraw an open window. */
  version(): number
  /** The window shows this board, so it is kept current. */
  seen(feed: Feed): void
  reload(feed: Feed, fresh?: boolean): Promise<void>
  compose(draft: { title: string; hint?: string; placeholder: string; label: string; initial?: string; confirm: string }): Promise<string | undefined>
  menus: Menus
  session(feed: Feed, sessionID: string, agent: string): void
  browser(url: string): void
  task(feed: Feed): void
  pull(feed: Feed, target: Target): void
  goal(feed: Feed, text: string): void
  audit(feed: Feed): void
  signIn(): void
  /** A window of this module has closed. */
  closed(): void
  /** What the menu of a row has besides what the board does to the item. */
  rowMenu(feed: Feed, target: Target, key: string): MenuExtra[]
}
export type MenuExtra = { id: string; title: string; icon: IconName; run(): void }

/** The window of an issue, the dialog that starts work, and what a person does to issues and pull requests. */
export function createItems(ctx: WindowContext, ui: UiLibrary, host: Host) {
  const Dialog = ctx.GetService("Dialog")
  const Layout = ctx.GetService("Layout")
  const Toast = ctx.GetService("Toast")
  const System = ctx.GetService("System")
  const changed = ctx.CreateSignal()
  const instruction = ctx.CreateEditor()
  const limit = ctx.CreateEditor()
  const folder = ctx.CreateEditor()
  const { muted, heading, note, card } = fileParts(ui)
  const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

  type Loaded = { detail?: Detail & { writer?: boolean; failing?: string[]; conflicts?: boolean }; problem?: string }
  const details = new Map<string, Loaded>()
  const keyOf = (feed: Feed, target: Target) => `${feed.server}\0${feed.directory}\0${target.url}`

  const read = async (feed: Feed, target: Target) => {
    const key = keyOf(feed, target)
    const held = details.get(key) ?? {}
    details.set(key, held)
    try {
      const detail = await feed.run<NonNullable<Loaded["detail"]>>("hostItem", { on: target.on, number: target.number })
      if (Array.isArray(detail.comments)) held.detail = detail
      held.problem = undefined
    } catch (error) {
      held.problem = reason(error)
    }
    changed.Fire()
  }

  /** The issue window that is open. */
  let issue: { feed: Feed; target: Target } | undefined
  /** Results that were folded or unfolded against what is shown by itself. */
  const toggled = new Set<string>()

  /** Without a target it is an audit, or with a finding its fix. */
  type Starting = { feed: Feed; target?: Target; finding?: Finding; kind: ActionKind; role: string; post: boolean; sending: boolean; back?: () => void }
  let starting: Starting | undefined

  const openStart = (next: Pick<Starting, "feed" | "target" | "finding" | "kind" | "back">) => {
    const acts = host.data(next.feed).acts
    starting = { ...next, role: acts?.roles.find((item) => item.kind === next.kind)?.standard ?? "", post: (next.target && acts?.post[next.kind]) ?? false, sending: false }
    instruction.SetText("")
    limit.SetText("")
    folder.SetText("")
    Dialog.Open(START)
    if (next.target) void read(next.feed, next.target)
  }
  const start = (feed: Feed, target: Target, kind: ActionKind, back?: () => void) => openStart({ feed, target, kind, back })
  const startProject = (feed: Feed, finding?: Finding, back?: () => void) => openStart({ feed, kind: finding ? "fix" : "audit", finding, back })

  const leaveStart = () => {
    const from = starting
    if (!from) return
    starting = undefined
    if (from.back) from.back()
    else host.closed()
  }

  const submit = async () => {
    const mine = starting
    if (!mine || mine.sending) return
    const { feed, target, finding, kind } = mine
    const budget = kind === "audit" ? parseLimit(limit.Text()) : undefined
    if (Number.isNaN(budget)) return
    mine.sending = true
    changed.Fire()
    const typed = instruction.Text().trim()
    const under = kind === "audit" ? folder.Text().trim() : ""
    const what = target ? `#${target.number}` : (finding?.id ?? "the codebase")
    try {
      const { agent } = await feed.run<{ agent: string }>("startAction", {
        kind,
        ...(target ? { number: target.number } : {}),
        ...(finding ? { finding: finding.id } : {}),
        ...(mine.role ? { role: mine.role } : {}),
        ...(typed ? { instruction: typed } : {}),
        ...(budget === undefined ? {} : { budget }),
        ...(under ? { folder: under } : {}),
        ...(target && kind !== "implement" ? { post: mine.post } : {}),
      })
      Toast.Success(`${agent} is ${KINDS[kind].doing} ${what}`)
      if (starting === mine) {
        Dialog.Close()
        leaveStart()
      }
    } catch (error) {
      Toast.Error(`Could not ${KINDS[kind].label.toLowerCase()} ${what}`, reason(error))
      mine.sending = false
      changed.Fire()
    }
    await host.reload(feed)
  }

  ctx.AddDialog({
    id: START,
    onDismiss: () => {
      starting = undefined
      host.closed()
    },
    render: (view) => {
      changed.Version()
      host.version()
      const mine = starting
      if (!mine) return null
      const { feed, target, finding, kind } = mine
      const acts = host.data(feed).acts
      const roles = acts?.roles.find((item) => item.kind === kind)?.roles ?? []
      const owner = kind === "fix" ? target?.entry?.agent : undefined
      const detail = target && details.get(keyOf(feed, target))?.detail
      const about = target?.title ?? finding?.title
      const title = target ? `${KINDS[kind].label} ${target.on === "issue" ? "issue" : "PR"} #${target.number}` : finding ? `Fix finding ${finding.id}` : "Audit the codebase"
      return ui.col({ w: "full", gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.col({ w: "full", gap: 4 }, [
          ui.text(title, { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", wrap: true }),
          about ? ui.text(fitted(about, 36), { size: 13, lineHeight: 18, color: "text-chrome", wrap: true, maxLines: 2 }) : null,
          ui.text(finding ? FINDING_HINT : startHint(kind, owner, acts?.asksFolder), { size: 13, lineHeight: 18, color: "text-muted", wrap: true }),
        ]),
        detail?.writer === false ? note(noWriteAccess(detail.author), "warning") : null,
        roles.length && !owner
          ? ui.row({ w: "full", gap: 12, align: "center" }, [
              ui.text("Role", { size: 13, lineHeight: 16, color: "text-strong", grow: 1 }),
              ui.select({
                key: "start-role",
                label: "Role",
                maxW: 200,
                value: mine.role,
                options: roles.map((name) => ({ value: name, label: name })),
                onChange: view.Handler((event) => {
                  mine.role = String(event.value)
                  changed.Fire()
                }),
              }),
            ])
          : null,
        ui.field({ key: "start-instruction", w: "full", minH: 72, maxH: 200, editor: instruction, multiline: true, placeholder: "Anything to add (optional)", label: "Instruction", onSubmit: view.Handler(() => void submit()) }),
        kind === "audit" && acts?.asksFolder
          ? ui.col({ w: "full", gap: 6 }, [
              ui.text(FOLDER_LABEL, { size: 12, lineHeight: 16, color: "text-muted", wrap: true }),
              ui.field({ key: "start-folder", w: "full", editor: folder, placeholder: "projects/app", label: FOLDER_LABEL, onSubmit: view.Handler(() => void submit()) }),
            ])
          : null,
        kind === "audit"
          ? ui.col({ w: "full", gap: 6 }, [
              ui.text("Spending limit in dollars", { size: 12, lineHeight: 16, color: "text-muted" }),
              ui.field({ key: "start-limit", w: 160, editor: limit, placeholder: "No limit", label: "Spending limit in dollars", invalid: Number.isNaN(parseLimit(limit.Text())), onSubmit: view.Handler(() => void submit()) }),
            ])
          : null,
        !target || kind === "implement"
          ? null
          : ui.checkbox({
              key: "start-post",
              text: POST_CHECKBOX[kind],
              checked: mine.post,
              onChange: view.Handler((event) => {
                mine.post = !!event.checked
                changed.Fire()
              }),
            }),
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({
            key: "start-cancel",
            text: "Cancel",
            variant: "ghost",
            onPress: view.Handler(() => {
              Dialog.Close()
              leaveStart()
            }),
          }),
          ui.button({ key: "start-confirm", text: KINDS[kind].label, variant: "primary", loading: mine.sending, onPress: view.Handler(() => void submit()) }),
        ]),
      ])
    },
  })

  /** A change on the host, then what is on screen is read again. */
  const change = async (feed: Feed, target: Target, method: string, input: object, done: string, failed: string) => {
    try {
      await feed.run(method, input, 60)
      Toast.Success(done)
    } catch (error) {
      Toast.Error(failed, reason(error))
    }
    await Promise.all([host.reload(feed, true), read(feed, target)])
  }

  const comment = async (feed: Feed, target: Target, back: () => void) => {
    const body = await host.compose({ title: `Comment on #${target.number}`, placeholder: "Comment", label: "Comment", confirm: "Comment" })
    back()
    if (body) await change(feed, target, "commentItem", { on: target.on, number: target.number, body }, "Comment posted", "Could not comment")
  }

  const close = async (feed: Feed, target: Target, back: () => void) => {
    const what = target.on === "issue" ? "issue" : "PR"
    const typed = await Dialog.PromptAsync({ title: `Close ${what} #${target.number}?`, body: "Add a comment to say why, or leave it empty.", placeholder: "Comment", confirmLabel: `Close ${what}` })
    back()
    if (typeof typed !== "string") return
    await change(feed, target, "closeItem", { on: target.on, number: target.number, ...(typed.trim() ? { comment: typed.trim() } : {}) }, `Closed #${target.number}`, `Could not close #${target.number}`)
  }

  const post = async (feed: Feed, target: Target, action: Action, back: () => void) => {
    let text: string
    try {
      text = (await feed.run<{ text: string }>("resultText", { id: action.id })).text
    } catch (error) {
      return void Toast.Error("Could not read the result", reason(error))
    }
    const edited = await host.compose({ title: `${POST_BUTTON[action.kind]} on #${target.number}`, hint: action.kind === "review" ? "Posted as a comment review." : "Posted as a comment.", placeholder: "Text", label: "Text", initial: text, confirm: "Post" })
    back()
    if (edited) await change(feed, target, "postResult", { id: action.id, text: edited }, "Posted", "Could not post")
  }

  const skip = async (feed: Feed, target: Target, check: string, back: () => void) => {
    const sure = await Dialog.ConfirmAsync({ ...skipQuestion(target.number, check), confirmLabel: "Do not wait" })
    back()
    if (sure) await change(feed, target, "skipCheck", { url: target.url, check }, `Not waiting for ${check}`, "Could not change what the merge waits for")
  }

  /** What is not a button: the other actions, and on a narrow screen the links too. */
  const menu = async (feed: Feed, target: Target, place: MenuPlace, back: () => void, also: MenuExtra[] = []) => {
    const acts = host.data(feed).acts
    // The board cannot act on what is on another repository.
    const ours = !!acts && (target.on === "issue" || !!target.item)
    if (!ours && !also.length) return
    const what = target.on === "issue" ? "issue" : "PR"
    const merging = ours && target.on === "pr" ? holding(acts, target.url) : undefined
    const choice = await host.menus.open(place, {
      minWidth: 200,
      items: [
        ...(ours ? buttonsOf(target, workFor(acts, target.url)).more : []).map((kind) => ({ id: kind, title: KINDS[kind].label, icon: (kind === "investigate" ? "magnifying-glass" : kind === "review" ? "review" : "pencil-line") as IconName })),
        ...(ours && target.on === "issue" ? [{ id: "goal", title: "Start goal", icon: "task" as const }] : []),
        ...(ours ? [{ id: "comment", title: "Comment", icon: "comment" as const }] : []),
        ...(merging?.offer ? [{ id: "hold", title: merging.offer, icon: "stop" as const }] : []),
        ...(merging?.skips ?? []).map((check) => ({ id: `skip:${check}`, title: skipLabel(check), icon: "close" as const })),
        ...also.map(({ id, title, icon }) => ({ id, title, icon })),
        ...(ours ? [{ kind: "separator" as const }, { id: "close", title: `Close ${what}`, icon: "circle-x" as const, danger: true }] : []),
      ],
    })
    if (!choice) return
    if (choice === "goal") {
      issue = undefined
      host.goal(feed, goalFromIssue(target.number, target.title, target.url))
    } else if (choice === "hold") await change(feed, target, "holdPr", { url: target.url, held: !merging!.held }, merging!.held ? "Released" : "On hold", "Could not change the hold")
    else if (choice.startsWith("skip:")) await skip(feed, target, choice.slice(5), back)
    else if (choice === "comment") await comment(feed, target, back)
    else if (choice === "close") await close(feed, target, back)
    else if (choice in KINDS) start(feed, target, choice as ActionKind, back)
    else also.find((item) => item.id === choice)?.run()
  }

  type Where = {
    feed: Feed
    target: Target
    /** Brings the window back after a dialog opened from it. */
    back(): void
    /** Closes the window, for a press that leads elsewhere. */
    leave(): void
  }

  /** What was done on it and is being done: who, what came of it, and the way to the agent, the task and the pull request. */
  const work = (view: View, { feed, target, back, leave }: Where): UiNode[] => {
    const { findings, actions } = workFor(host.data(feed).acts, target.url)
    const shown = actions.find((action) => action.result)?.id
    const on = (run: () => void) => view.Handler(() => run())
    const link = (key: string, text: string, run: () => void, variant: ButtonVariant = "ghost") => ui.button({ key, text, size: "small", variant, onPress: on(run) })
    const prose = (source: string) => ui.markdown({ source, size: "normal" })
    const finding = (item: Finding) =>
      ui.col({ key: `finding:${item.id}`, w: "full", gap: 2 }, [
        ui.text(fitted([item.id, item.priority, item.title, findingState(item)].filter(Boolean).join(" · "), 36), { size: 13, lineHeight: 18, weight: "medium", color: findingState(item) && item.state !== "rejected" ? "text-muted" : "text-strong", wrap: true, selectable: true }),
        item.file ? muted(fitted(item.line ? `${item.file}:${item.line}` : item.file, 36), { selectable: true }) : null,
        prose(item.body),
        item.fix ? prose(`Suggested fix: ${item.fix}`) : null,
      ])
    return actions.map((action) => {
      const result = action.result
      const open = !!result && (action.id === shown) !== toggled.has(action.id)
      const fold = open ? "Hide result" : "Show result"
      const found = result ? findings.filter((item) => result.findings.includes(item.id)).sort((a, b) => a.priority.localeCompare(b.priority)) : []
      const pr = action.pr
      return card(`action:${action.id}`, [
        ui.col({ w: "full", gap: 8, px: 12, py: 10 }, [
          statusRow(
            ui,
            action,
            findings,
            13,
            ui.row({ gap: 4, align: "center" }, [
              muted(age(action.finishedAt ?? action.startedAt, System.Now()), { wrap: false }),
              result
                ? ui.iconButton({
                    key: `result:${action.id}`,
                    icon: open ? "chevron-down" : "chevron-right",
                    variant: "ghost-muted",
                    size: "small",
                    label: fold,
                    help: fold,
                    onPress: on(() => {
                      if (!toggled.delete(action.id)) toggled.add(action.id)
                      changed.Fire()
                    }),
                  })
                : null,
            ]),
          ),
          action.instruction ? muted(fitted(`Instruction: ${action.instruction}`, 36)) : null,
          action.problem ? note(action.problem, "danger") : null,
          ...(open
            ? [
                prose(result.summary),
                ...found.map(finding),
                result.fixed.length ? muted(`Fixed since the last review: ${result.fixed.join(", ")}`) : null,
                muted("Checked"),
                prose(result.checked),
              ]
            : []),
          ui.frame({ w: "full", direction: "row", wrap: true, gap: 4, align: "center" }, [
            link(`session:${action.id}`, `Go to ${action.agent}`, () => {
              leave()
              host.session(feed, action.sessionID, action.agent)
            }),
            action.taskID
              ? link(`task:${action.id}`, "Open task", () => {
                  leave()
                  host.task(feed)
                })
              : null,
            pr
              ? link(`pr:${action.id}`, `Open PR #${numberIn(pr)}`, () => {
                  leave()
                  host.pull(feed, { on: "pr", number: numberIn(pr)!, url: pr, title: action.title })
                })
              : null,
            result && action.posted ? link(`posted:${action.id}`, "Open comment", () => host.browser(action.posted!.url)) : null,
            result && !action.posted && action.kind !== "implement" ? ui.button({ key: `post:${action.id}`, text: POST_BUTTON[action.kind], size: "small", variant: "neutral", loading: action.posting, onPress: on(() => void post(feed, target, action, back)) }) : null,
          ]),
        ]),
      ])
    })
  }

  /** The text of an issue or pull request and what was said on it. */
  const conversation = (feed: Feed, target: Target): (UiNode | null)[] => {
    const held = details.get(keyOf(feed, target))
    const detail = held?.detail
    if (!detail) return [held?.problem ? note(held.problem, "danger") : ui.row({ w: "full", justify: "center", py: 16 }, [ui.loader({ size: 16 })])]
    return [
      target.on === "pr" ? heading("Description") : null,
      detail.writer === false ? note(noWriteAccess(detail.author), "warning") : null,
      detail.body.trim() ? ui.markdown({ key: "item-body", source: detail.body, size: "normal" }) : muted("No description"),
      detail.comments.length ? heading(count(detail.comments.length, "comment")) : null,
      ...detail.comments.map((item, index) =>
        ui.col({ key: `comment:${index}`, w: "full", gap: 4 }, [muted(dots(item.author, ago(item.createdAt, System.Now()))), ui.markdown({ source: item.body, size: "normal" })]),
      ),
    ]
  }

  /** The buttons at the foot of a window. */
  const buttons = (view: View, where: Where, state: { broken?: boolean; quiet?: boolean }, also: Parameters<typeof menu>[4] = []): UiNode[] => {
    const { feed, target, back } = where
    const acts = host.data(feed).acts
    const detail = details.get(keyOf(feed, target))?.detail
    if (!acts || (detail && detail.state !== "open")) return []
    const { main } = buttonsFor(target.on, workFor(acts, target.url), { head: target.head, broken: state.broken })
    return [
      ui.iconButton({ key: "item-more", icon: "outline-dots", variant: "ghost-muted", label: "More actions", help: "More actions", onPress: view.Handler(() => void menu(feed, target, "item-more", back, also)) }),
      ...(main ? [ui.button({ key: `item-${main}`, text: KINDS[main].label, variant: state.quiet ? "neutral" : "primary", onPress: view.Handler(() => start(feed, target, main, back)) })] : []),
    ]
  }

  const openIssue = (feed: Feed, target: Target) => {
    issue = { feed, target }
    Dialog.Open(ISSUE)
    void read(feed, target)
  }

  const closeIssue = () => {
    issue = undefined
    Dialog.Close()
    host.closed()
  }

  ctx.AddDialog({
    id: ISSUE,
    size: "x-large",
    onDismiss: () => {
      issue = undefined
      host.closed()
    },
    render: (view) => {
      changed.Version()
      host.version()
      const mine = issue
      if (!mine) return null
      const { feed, target } = mine
      host.seen(feed)
      const detail = details.get(keyOf(feed, target))?.detail
      const narrow = Layout.Narrow()
      const where: Where = {
        feed,
        target,
        back: () => {
          if (issue === mine) Dialog.Open(ISSUE)
        },
        leave: () => {
          issue = undefined
          Dialog.Close()
        },
      }
      const browse = { id: "browser", title: "Open in browser", icon: "arrow-up-right" as const, run: () => host.browser(target.url) }
      return ui.col({ w: "full", h: "full", minH: 0, gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.row({ w: "full", gap: 8, align: "start" }, [
          ui.col({ grow: 1, shrink: true, minW: 0, gap: 4 }, [
            ui.text(fitted(`#${target.number} ${detail?.title ?? target.title}`, 36), { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", wrap: true, maxLines: 3, selectable: true }),
            detail ? muted(dots(detail.state === "open" ? "Open" : "Closed", detail.author, ago(detail.createdAt, System.Now()))) : null,
            badges(ui, detail?.labels ?? target.item?.labels ?? []),
          ]),
          ui.iconButton({ key: "item-copy", icon: "copy", variant: "ghost-muted", label: "Copy link", help: "Copy link", onPress: view.Handler(() => System.CopyText(target.url)) }),
          ui.iconButton({ key: "item-reload", icon: "refresh", variant: "ghost-muted", label: "Reload", help: "Reload", onPress: view.Handler(() => void Promise.all([read(feed, target), host.reload(feed, true)])) }),
        ]),
        ui.col({ key: "item-scroll", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true, gap: 12 }, [...work(view, where), ...conversation(feed, target)]),
        ui.frame({ w: "full", direction: "row", wrap: true, gap: 8, justify: "end", align: "center" }, [
          narrow ? null : ui.button({ key: "item-browser", text: "Open in browser", variant: "ghost", onPress: view.Handler(() => host.browser(target.url)) }),
          ui.button({ key: "item-close", text: "Close", variant: "neutral", onPress: view.Handler(closeIssue) }),
          ...buttons(view, where, {}, narrow ? [browse] : []),
        ]),
      ])
    },
  })

  return {
    rows: (feed: Feed): RowActions => ({
      open: (target) => (target.on === "issue" ? openIssue(feed, target) : host.pull(feed, target)),
      start: (target, kind) => start(feed, target, kind),
      menu: (target, place, key) => void menu(feed, target, place, () => host.closed(), host.rowMenu(feed, target, key)),
      browser: host.browser,
      reload: () => void host.reload(feed, true),
      signIn: host.signIn,
      audit: () => host.audit(feed),
      startAudit: () => startProject(feed, undefined, () => host.closed()),
    }),
    startProject,
    openIssue,
    read,
    detail: (feed: Feed, target: Target) => details.get(keyOf(feed, target))?.detail,
    work,
    conversation,
    buttons,
    version: () => changed.Version(),
  }
}
