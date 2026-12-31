/**
 * The actions on issues, pull requests and the whole codebase: their words, which of them fit and the message one ends in. Everything here is
 * pure and imports only types, so the panel, the web board and the terminal view read the same words from it.
 */

import type { Item } from "./forge/issues.js"

export type ActionKind = "implement" | "investigate" | "review" | "fix" | "audit"
export type ActionState = "working" | "done" | "stopped"
/** `project` is for work on no issue or pull request, such as an audit. */
export type On = "issue" | "pr" | "project"

export const HUMAN = "human"
/** What the reviews and fixes that the settings for pull requests start are by (see automation.ts). */
export const REVIEWS = "Automatic reviews"
export const LOOP = "Review and fix"

export const KINDS: Record<ActionKind, { label: string; doing: string; done: string; role: string; access: readonly string[] }> = {
  implement: { label: "Implement", doing: "implementing", done: "implemented", role: "builtin:worker", access: ["full"] },
  investigate: { label: "Investigate", doing: "investigating", done: "investigated", role: "builtin:reviewer", access: ["check", "plan"] },
  review: { label: "Review", doing: "reviewing", done: "reviewed", role: "builtin:reviewer", access: ["check"] },
  fix: { label: "Fix", doing: "fixing", done: "fixed", role: "builtin:worker", access: ["full"] },
  audit: { label: "Audit", doing: "auditing", done: "audited", role: "builtin:reviewer", access: ["check"] },
}
export const ACTION_KINDS = Object.keys(KINDS) as ActionKind[]

/** What a label or a `/board` comment on the host can ask for (see asks.ts). */
export type AskKind = Exclude<ActionKind, "audit">
/** What the findings of audits are kept under, where the others are under their pull request's or issue's URL. */
export const AUDIT = "audit"
export const ASK_KINDS: AskKind[] = ["implement", "investigate", "review", "fix"]
export const ASK_ON: Record<AskKind, "issue" | "pr"> = { implement: "issue", investigate: "issue", review: "pr", fix: "pr" }
export const ASK_LABELS: Record<AskKind, string> = { implement: "board:implement", investigate: "board:investigate", review: "board:review", fix: "board:fix" }

export const PRIORITIES = ["P0", "P1", "P2", "P3"] as const
export type Priority = (typeof PRIORITIES)[number]

export type Finding = {
  id: string
  priority: Priority
  title: string
  body: string
  fix?: string
  file?: string
  line?: number
  /** "rejected" by a fix, until a review has judged the reason; "withdrawn" once a review agreed with it. */
  state: "open" | "fixed" | "rejected" | "withdrawn" | "dismissed"
  /** Why a fix rejected it. */
  reason?: string
  /** It was rejected once already, which is not done twice. */
  disputed?: boolean
  /** When a fix called it fixed or rejected it, until a review has looked. */
  claimed?: number
  /** The review it was first reported in. */
  round: number
  commit?: string
  fixedIn?: string
  security?: boolean
  /** Why a person dismissed it. */
  dismissed?: string
  /** The audit that found it first. */
  audit?: string
  /** Of an audit's finding: the agent that said it fixed it, and the commit or how. `claimed` stays until it is checked. */
  report?: { by: string; session: string; how: string }
  /** Who checked that it is fixed: an agent's name, or HUMAN. */
  checkedBy?: string
  /** The issue made from it. */
  issue?: { number: number; url: string }
  /** When an issue was being made, so that one cut off is looked for before another is made. */
  creating?: number
}

export type Result = { summary: string; checked: string; findings: string[]; fixed: string[]; rejected?: string[]; verdict?: Verdict }

/** What a review says of the change as a whole. Only "approve" lets the board merge, and "unread" is never clean. */
export const VERDICTS = ["approve", "changes", "unread"] as const
export type Verdict = (typeof VERDICTS)[number]

export type Action = {
  id: string
  kind: ActionKind
  on: On
  number?: number
  url?: string
  title: string
  /** Who or what started it: HUMAN, or the name of the automatic start. */
  by: string
  /** Who asked for it with a label or a comment on the host. */
  asker?: string
  instruction?: string
  /** Post the result on the host when it is handed in. */
  post: boolean
  sessionID: string
  agent: string
  taskID?: string
  startedAt: number
  finishedAt?: number
  state: ActionState
  reason?: string
  /** The commit of the pull request the work started from, and the branch it went into then. */
  head?: string
  base?: string
  /** The board's account is the author of the pull request. */
  ours?: boolean
  /** A review by an agent that runs and edits nothing, in a copy of the project without the commit. */
  foreign?: boolean
  /** A review: something reached its session that the board did not send, so it settles and merges nothing. */
  outside?: boolean
  round: number
  /** The spending limit of an audit, in dollars. */
  budget?: number
  /** The agent was told that the limit is reached. */
  limited?: boolean
  /** What it has used of the limit, filled in while it works. */
  spent?: number
  /** The finding of an audit that is being fixed. */
  finding?: string
  /** The folder an audit reads, where the project is too wide to read whole. */
  folder?: string
  result?: Result
  model?: string
  posted?: { at: number; url: string }
  /** Set while the result is being posted, so that two posts do not run at once. */
  posting?: boolean
  problem?: string
  /** The pull request an implement action opened. */
  pr?: string
  /** The round of "Review and fix until clean" this belongs to, and how many there may be. */
  loop?: { round: number; of: number }
}

/** The one action that fits, and the rest for the menu. */
export function actionsFor(on: "issue" | "pr", state: { reviewed?: boolean; broken?: boolean } = {}): { main?: ActionKind; more: ActionKind[] } {
  if (on === "issue") return { main: "implement", more: ["investigate"] }
  if (state.broken) return { main: "fix", more: ["review"] }
  if (!state.reviewed) return { main: "review", more: ["fix"] }
  return { more: ["review", "fix"] }
}

/** Marks a posted review with its commit, for hosts that do not say which commit a comment is about. */
export const headMarker = (head: string) => `<!-- the-board:head:${head} -->`

/** Whether what was said on a pull request holds another board's review of this commit: a marker of an action not among these. */
export const elsewhere = (said: { body: string; commit?: string }[], head: string, actions: { id: string }[]) =>
  said.some(
    ({ commit, body }) =>
      (commit ? commit === head : body.includes(headMarker(head))) && [...body.matchAll(/<!-- the-board:result:([\w-]+) -->/g)].some(([, id]) => !actions.some((action) => action.id === id)),
  )

/** A review that settles earlier findings: a person's, or one the pull request settings started. Not a rule's. */
export const counted = (action: Pick<Action, "by">) => [HUMAN, REVIEWS, LOOP].includes(action.by)

const stands = (finding: Finding) => finding.state === "open" || finding.state === "rejected"

export const openFindings = (findings: Finding[]) => findings.filter(stands).toSorted((a, b) => a.priority.localeCompare(b.priority))

/** What keeps a pull request from being clean: a P3 does not, and a fix nobody has reviewed still does. */
export const blocking = (findings: Finding[]) => openFindings(findings.filter((finding) => finding.priority !== "P3").map((finding) => (finding.claimed ? { ...finding, state: "open" as const } : finding)))

export const findingState = (finding: Finding) => (unchecked(finding) ? "fixed, not checked yet" : { open: "", fixed: "fixed", rejected: "rejected by the fix", withdrawn: "withdrawn", dismissed: "dismissed" }[finding.state])

/** An audit's finding that is only said to be fixed. One of a pull request waits for its next review and reads as fixed. */
const unchecked = (finding: Finding) => !!finding.audit && finding.state === "fixed" && !!finding.claimed

/** Who said a finding of an audit is fixed, and who checked it. */
export const findingNotes = ({ report, checkedBy }: Finding) => [
  ...(report ? [`Reported by ${report.by}: ${report.how}`] : []),
  ...(checkedBy ? [checkedBy === HUMAN ? "Marked as fixed by you" : `Checked by ${checkedBy}`] : []),
]

/** Takes back that a finding of an audit is fixed. */
export function reopenFinding(finding: Finding) {
  finding.state = "open"
  delete finding.fixedIn
  delete finding.claimed
  delete finding.report
  delete finding.checkedBy
}

const identity = (url: string) => url.replace(/^https?:\/\//i, "").replace("/-/", "/").replace(/\/+$/, "").toLowerCase()

/**
 * Whether two URLs name the same pull request or issue. A host on plain http lists it with http:// where the board may keep
 * it with https://, and GitLab also has a form without /-/.
 */
export const sameURL = (a: string | undefined, b: string | undefined) => !!a && !!b && identity(a) === identity(b)

export const findingsOf = (findings: Record<string, Finding[]>, url: string | undefined) => Object.entries(findings).flatMap(([key, list]) => (sameURL(key, url) ? list : []))

/** What the board has done and is doing on one issue or pull request. `actions` are newest first. */
export function workOn(url: string, actions: Action[], findings: Record<string, Finding[]>) {
  const own = actions.filter((action) => sameURL(action.url, url))
  const found = findingsOf(findings, url)
  return { actions: own, working: own.filter((action) => action.state === "working"), latest: own[0], findings: found, open: openFindings(found) }
}

export type Work = ReturnType<typeof workOn>

/** Whether the pull request has a review of the commit it is at now. */
export const reviewedAt = (work: Work, head: string | undefined) => work.actions.some((action) => action.kind === "review" && !!action.result && (!head || !action.head || action.head === head))

/** The buttons of an issue or pull request now: none for what someone is doing already. */
export function buttonsFor(on: "issue" | "pr", work: Work, state: { head?: string; broken?: boolean } = {}) {
  const fitting = actionsFor(on, { reviewed: reviewedAt(work, state.head), broken: state.broken || work.open.length > 0 })
  const busy = (kind: ActionKind) => work.working.some((action) => action.kind === kind)
  return {
    main: work.working.length || !fitting.main ? undefined : fitting.main,
    more: [...(work.working.length && fitting.main ? [fitting.main] : []), ...fitting.more].filter((kind) => !busy(kind)),
  }
}

/** What the board has done and is doing, as the `actions` call answers. */
export type ActionsView = {
  actions: Action[]
  findings: Record<string, Finding[]>
  post: Partial<Record<ActionKind, boolean>>
  roles: { kind: ActionKind; roles: string[]; standard?: string }[]
  /** Whether the board merges pull requests by itself, and those a person holds back from that. */
  merges?: boolean
  holds?: string[]
  /** By URL: what the board's merge of a pull request waits for. */
  waiting?: Record<string, string>
  /** By URL: the checks that have not reported, which a person may have the merge do without. */
  skips?: Record<string, string[]>
  /** The project is too wide to audit whole, so an audit is given a folder below it. */
  asksFolder?: boolean
}

/** What the menu of a pull request offers about the board's own merge, and what its row says while it is held or waits. */
export const holding = (view: Pick<ActionsView, "merges" | "holds" | "waiting" | "skips"> | undefined, url: string) => {
  const held = !!view?.holds?.some((item) => sameURL(item, url))
  const waiting = held ? undefined : Object.entries(view?.waiting ?? {}).find(([item]) => sameURL(item, url))?.[1]
  const skips = held ? [] : (Object.entries(view?.skips ?? {}).find(([item]) => sameURL(item, url))?.[1] ?? []).slice(0, 5)
  return { held, offer: view?.merges || held ? (held ? RELEASE : HOLD) : undefined, note: held ? HELD : waiting, skips }
}
export const skipLabel = (check: string) => `Do not wait for ${check}`
export const skipQuestion = (number: number, check: string) => ({
  title: `Merge #${number} without ${check}?`,
  body: `The check ${check} has not reported for this commit. If nothing else stands against it, the board merges it without. A check that only the base branch has had is not waited for on later pull requests either.`,
})
export const HOLD = "Hold: do not merge by itself"
export const RELEASE = "Release the hold"
export const HELD = "On hold: the board does not merge it"

/** The open issues and pull requests of the repository, as the `hostItems` call answers. */
export type HostItems = { repo?: string; problem?: string; signIn?: boolean; issues: Item[]; pulls: Item[]; cut?: { issues?: boolean; pulls?: boolean } }

/** The agent that has a pull request in one of these states is on it already. */
const BROKEN = ["resolving_conflicts", "fixing_ci"]

export const rowButtons = (on: "issue" | "pr", work: Work, head?: string, state?: string) => buttonsFor(on, work, { head, broken: BROKEN.includes(state ?? "") })

/** The open pull requests nobody on the board opened. */
export const otherPulls = (items: HostItems | undefined, entries: { url: string }[]) => items?.pulls.filter((item) => !entries.some((entry) => sameURL(entry.url, item.url))) ?? []

export const numberIn = (url: string) => Number(url.match(/(\d+)\/?$/)?.[1]) || undefined

/** The colour of an action's dot: a finished review with findings still open asks for attention. */
export const toneOf = (action: Action, findings: Finding[] = []) =>
  action.state !== "done"
    ? action.state
    : action.outside || (action.kind === "review" && action.result?.verdict && action.result.verdict !== "approve") || ((action.kind === "review" || action.kind === "audit") && findings.some((f) => stands(f) && action.result?.findings.includes(f.id)))
      ? ("findings" as const)
      : ("done" as const)

/** One line on what an action is doing or came to. */
export function statusLine(action: Action, findings: Finding[] = []): string {
  return action.asker ? `${standing(action, findings)} · Asked by ${action.asker}` : standing(action, findings)
}

function standing(action: Action, findings: Finding[]): string {
  const which = action.finding ? ` ${action.finding}` : ""
  const round = action.loop ? `round ${action.loop.round} of ${action.loop.of}` : ""
  if (action.state === "working") return [`${action.agent} is ${KINDS[action.kind].doing}${which}`, round].filter(Boolean).join(" · ")
  if (action.state === "stopped") return `${action.agent} stopped: ${action.reason ?? "no result"}`
  const head = `${KINDS[action.kind].done[0]!.toUpperCase()}${KINDS[action.kind].done.slice(1)}${which} by ${action.agent}`
  if (action.kind === "implement" || action.finding) return action.pr ? `${head} in PR #${numberIn(action.pr)}` : head
  const own = findings.filter((finding) => action.result?.findings.includes(finding.id))
  // A later audit reports what is new.
  if (action.kind === "audit") return `${head} · ${own.length || action.round === 1 ? tally(own) : "no new findings"}`
  const what = action.kind === "review" ? outcome(own, action.result?.verdict) : action.kind === "fix" && action.result?.fixed.length ? `${action.result.fixed.length} fixed` : ""
  return [head, round, what, action.outside ? "does not count" : "", action.posted ? "posted" : "not posted"].filter(Boolean).join(" · ")
}

export const POST_CHECKBOX: Record<ActionKind, string> = { implement: "", investigate: "Post the result on the issue", review: "Post the review on the PR", fix: "Post the result on the PR", audit: "" }
export const POST_BUTTON: Record<ActionKind, string> = { implement: "", investigate: "Post as comment", review: "Post review", fix: "Post result", audit: "" }

/** The audits of the project, newest first, and what they found. `actions` are newest first. */
export function auditOf(actions: Action[], findings: Record<string, Finding[]>) {
  const found = findings[AUDIT] ?? []
  const runs = actions.filter((action) => action.kind === "audit")
  return {
    latest: runs[0],
    /** The newest one that handed in: its summary and what it covered. */
    handedIn: runs.find((action) => action.result),
    working: runs.find((action) => action.state === "working"),
    open: openFindings(found),
    claimed: found.filter(unchecked),
    closed: found.filter((finding) => !stands(finding) && !unchecked(finding)),
    all: found,
    /** The newest fix of a finding. */
    fix: (id: string) => actions.find((action) => action.finding === id),
  }
}

export type Audit = ReturnType<typeof auditOf>

/** The line under the heading of the audit, also where it opens from. */
export function auditLine(audit: Audit): string {
  if (!audit.latest) return "An agent reads the code and reports what is wrong."
  if (audit.latest.state !== "done") return standing(audit.latest, audit.all)
  const open = audit.open.length ? `${audit.open.length} open: ${PRIORITIES.map((priority) => [audit.open.filter((f) => f.priority === priority).length, priority] as const).filter(([count]) => count).map(([count, priority]) => `${count} ${priority}`).join(", ")}` : ""
  const waiting = audit.claimed.length
  const fixed = waiting + audit.closed.filter((finding) => finding.state === "fixed").length
  const done = !fixed ? "" : !waiting ? `${fixed} fixed` : waiting === fixed ? `${fixed} fixed, not checked yet` : `${fixed} fixed, ${waiting} not checked yet`
  return [open, done].filter(Boolean).join(" · ") || "No open findings"
}

/** What is asked before an issue of a security finding is made where everyone can read it. */
export const publicQuestion = (ids: string[]) => `${ids.join(", ")} ${ids.length === 1 ? "is a security finding" : "are security findings"} and the repository is public, so anyone can read the issue.`

const titleWords = (title: string) => new Set(title.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])

/** Whether two findings of audits are about the same thing: the same file, and much the same title or the same lines. */
export function sameFinding(a: Pick<Finding, "title" | "file" | "line">, b: Pick<Finding, "title" | "file" | "line">) {
  if ((a.file ?? "") !== (b.file ?? "")) return false
  const [x, y] = [titleWords(a.title), titleWords(b.title)]
  const overlap = [...x].filter((word) => y.has(word)).length / Math.max(x.size, y.size, 1)
  return overlap >= 0.8 || (overlap >= 0.4 && a.line !== undefined && b.line !== undefined && Math.abs(a.line - b.line) <= 3)
}

/** What pressing the button does, for the dialog that asks. `owner` is the board's agent that has the pull request. */
/** A limit as typed, in dollars: undefined is none, NaN is not an amount. */
export function parseLimit(typed: string): number | undefined {
  const text = typed.trim().replace(/^\$/, "").trim()
  if (!text) return undefined
  const amount = Number(text)
  return amount > 0 && Number.isFinite(amount) ? amount : NaN
}

export const FOLDER_LABEL = "Folder to audit, below your home folder"

export const FINDING_HINT = "A Worker fixes this finding in a copy of the repository and opens a pull request."

export const startHint = (kind: ActionKind, owner?: string | null, asksFolder?: boolean) =>
  ({
    audit: asksFolder
      ? "An agent reads one folder, changes nothing and reports what is wrong here."
      : "An agent reads the whole repository in a copy of its own, changes nothing and reports what is wrong here.",
    implement: "A new agent works in a copy of the repository and opens a pull request that closes the issue.",
    investigate: "A new agent looks for the cause and reports it here.",
    review: "A new agent checks the pull request and reports its findings here.",
    fix: owner ? `${owner} has this pull request and gets the work.` : "A new agent fixes the findings, failing checks and conflicts, and pushes to the pull request. Comments are not passed on: say below what else to change.",
  })[kind]

export const noWriteAccess = (author: string) => `${author} has no write access to this repository.`

export const goalFromIssue = (number: number, title: string, url: string) => `Resolve issue #${number}: ${title}\n${url}`

/** The issue a goal with such a text was started from. */
export const issueOfGoal = (text: string) => Number(/^Resolve issue #(\d+):[^\n]*\n\S+\/issues\/\1(?!\d)/.exec(text)?.[1]) || undefined

export const tally = (findings: Finding[]) =>
  findings.length
    ? `${findings.length} finding${findings.length === 1 ? "" : "s"} (${PRIORITIES.map((priority) => [findings.filter((f) => f.priority === priority).length, priority] as const)
        .filter(([count]) => count)
        .map(([count, priority]) => `${count} ${priority}`)
        .join(", ")})`
    : "no findings"

/** What a review came to: one that does not approve says so also with nothing listed. */
export const outcome = (findings: Finding[], verdict?: string) => {
  if (verdict === "unread") return findings.length ? `${tally(findings)}, not all read` : "could not read all of it"
  return verdict === "changes" && !findings.length ? "not approved" : tally(findings)
}

const CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/g

/**
 * An agent's text before it goes to a host: it pings nobody, starts no bot, runs no GitLab quick action and carries no
 * marker of the board's. A zero-width space does it, so it reads the same.
 */
export function defused(text: string) {
  return text
    .replace(/<!--\s*the-board:[\s\S]*?(-->|$)/g, "")
    .split(CODE)
    .map((part, index) => (index % 2 ? part : part.replace(/(^|[^\w.`/])@(?=\w)/g, "$1@\u200b").replace(/^([ \t]*)\/(?=[a-z])/gm, "$1\u200b/")))
    .join("")
    .replace(/@(?=claude)/gi, "@\u200b")
}

// A separator as text shows it: one or more slashes or backslashes, also as a URL encodes them.
const SEP = String.raw`(?:\\|/|%5c|%2f)`
const literal = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll(" ", "(?: |%20|\\\\ )")

/** Every way a folder gets written: C:\x, C:/x, C:\\x, /c/x, /mnt/c/x, file:///C:/x, and under the home folder ~/x. */
function written(folder: string, home: string | undefined) {
  const [first = "", ...rest] = folder.replace(/[\\/]+$/, "").split(/[\\/]+/)
  const drive = /^([a-z]):$/i.exec(first)?.[1]
  const start = drive ? `(?:${drive}(?::|%3a)|(?:${SEP}+(?:mnt|cygdrive))?${SEP}+${drive})` : literal(first)
  const forms = [`(?:file:${SEP}*)?${[start, ...rest.map(literal)].join(`${SEP}+`)}`]
  const under = home?.replace(/[\\/]+$/, "").split(/[\\/]+/)
  const parts = [first, ...rest]
  if (under && under.length < parts.length && under.every((part, i) => part.toLowerCase() === parts[i]!.toLowerCase()))
    forms.push(["~", ...parts.slice(under.length).map(literal)].join(`${SEP}+`))
  return forms
}

/** Folders of this machine are cut out of what gets posted. `home` is the home folder, which `~` stands for. */
export function withoutFolders(text: string, folders: string[], home?: string) {
  let out = text
  for (const folder of folders.filter((f) => f.length > 3).toSorted((a, b) => b.length - a.length))
    // What follows the folder stays, as a path from it; a folder named by itself becomes ".".
    for (const form of written(folder, home)) out = out.replace(new RegExp(`${form}(?![\\w-])(${SEP}+)?`, "gi"), (_, more) => (more ? "" : "."))
  // The rest of a home folder's path tells what system it is and what runs there.
  return out.replace(new RegExp(`~${SEP}+AppData(?:${SEP}+(?:Local|LocalLow|Roaming))?${SEP}+`, "gi"), "")
}

export const marker = (id: string) => `<!-- the-board:result:${id} -->`

export const at = (finding: Finding) => (finding.file ? ` (\`${finding.file}${finding.line ? `:${finding.line}` : ""}\`)` : "")
const headline = (finding: Finding) => `**${finding.id} · ${finding.priority} · ${finding.title}**${at(finding)}`

export const findingText = (finding: Finding) => [headline(finding), finding.body, finding.fix ? `Suggested fix: ${finding.fix}` : ""].filter(Boolean).join("\n\n")

/** The text of the issue made from a finding of an audit, without the last line. */
export const issueText = (finding: Finding) =>
  [
    finding.body,
    finding.file ? `Where: \`${finding.file}${finding.line ? `:${finding.line}` : ""}\`` : "",
    finding.fix ? `Suggested fix: ${finding.fix}` : "",
    `Found by a codebase audit${finding.commit ? ` at commit \`${finding.commit.slice(0, 7)}\`` : ""}.`,
  ]
    .filter(Boolean)
    .join("\n\n")

/**
 * The message a result is, without the last line. Findings in `onLines` are commented on their line, so only their headline
 * is here.
 */
export function message(action: Action, findings: Finding[], { onLines, newer }: { onLines?: Set<string>; newer?: boolean } = {}) {
  const result = action.result!
  const own = result.findings.map((id) => findings.find((f) => f.id === id)).filter((f): f is Finding => !!f)
  const sorted = own.toSorted((a, b) => a.priority.localeCompare(b.priority))
  const listed = sorted.map((finding) => (onLines?.has(finding.id) ? `${headline(finding)}: commented on the line` : findingText(finding)))
  const number = action.number === undefined ? "" : ` #${action.number}`
  const heading = { review: `Review of${number}: ${outcome(sorted, action.result?.verdict)}`, investigate: `Investigation of${number}`, fix: `Fixes for${number}`, implement: `Work on${number}`, audit: "Codebase audit" }[action.kind]
  return [
    `## ${heading}`,
    result.summary,
    ...(sorted.length ? [action.kind === "review" ? "### Findings" : "### Found", ...listed] : []),
    result.fixed.length ? `Fixed since the last review: ${result.fixed.join(", ")}.` : "",
    ...(result.rejected ?? []).map((id) => `Rejected ${id}: ${findings.find((f) => f.id === id)?.reason ?? ""}`),
    "### Checked",
    result.checked,
    action.kind === "review" && action.head ? `Reviewed commit \`${action.head.slice(0, 7)}\`.${newer ? " The pull request has newer commits since." : ""}` : "",
  ]
    .filter(Boolean)
    .join("\n\n")
}

/** The lines of the new file that are part of a patch, so a comment can be put on them. */
export function patchLines(patch: string) {
  const lines = new Set<number>()
  let line = 0
  for (const row of patch.split("\n")) {
    const hunk = row.match(/^@@ -\d+(?:,\d+)? \+(\d+)/)
    if (hunk) line = Number(hunk[1])
    else if (line && (row.startsWith("+") || row.startsWith(" "))) lines.add(line++)
  }
  return lines
}
