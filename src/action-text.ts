/**
 * The actions on issues and pull requests: their words, which of them fit and the message one ends in. Everything here is
 * pure and imports only types, so the panel, the web board and the terminal view read the same words from it.
 */

import type { Item } from "./forge/issues.js"

export type ActionKind = "implement" | "investigate" | "review" | "fix"
export type ActionState = "working" | "done" | "stopped"
/** `project` is for work on no issue or pull request, such as an audit. */
export type On = "issue" | "pr" | "project"

export const HUMAN = "human"

export const KINDS: Record<ActionKind, { label: string; doing: string; done: string; role: string; access: readonly string[] }> = {
  implement: { label: "Implement", doing: "implementing", done: "implemented", role: "builtin:worker", access: ["full"] },
  investigate: { label: "Investigate", doing: "investigating", done: "investigated", role: "builtin:reviewer", access: ["check", "plan"] },
  review: { label: "Review", doing: "reviewing", done: "reviewed", role: "builtin:reviewer", access: ["check"] },
  fix: { label: "Fix", doing: "fixing", done: "fixed", role: "builtin:worker", access: ["full"] },
}
export const ACTION_KINDS = Object.keys(KINDS) as ActionKind[]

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
  state: "open" | "fixed"
  /** The review it was first reported in. */
  round: number
  commit?: string
  fixedIn?: string
}

export type Result = { summary: string; checked: string; findings: string[]; fixed: string[] }

export type Action = {
  id: string
  kind: ActionKind
  on: On
  number?: number
  url?: string
  title: string
  /** Who or what started it: HUMAN, or the name of the automatic start. */
  by: string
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
  /** The commit of the pull request the work started from. */
  head?: string
  /** The board's account is the author of the pull request. */
  ours?: boolean
  /** A review of a commit that is on no branch of this repository, by an agent that runs and edits nothing. */
  foreign?: boolean
  round: number
  result?: Result
  model?: string
  posted?: { at: number; url: string }
  /** Set while the result is being posted, so that two posts do not run at once. */
  posting?: boolean
  problem?: string
  /** The pull request an implement action opened. */
  pr?: string
}

/** The one action that fits, and the rest for the menu. */
export function actionsFor(on: "issue" | "pr", state: { reviewed?: boolean; broken?: boolean } = {}): { main?: ActionKind; more: ActionKind[] } {
  if (on === "issue") return { main: "implement", more: ["investigate"] }
  if (state.broken) return { main: "fix", more: ["review"] }
  if (!state.reviewed) return { main: "review", more: ["fix"] }
  return { more: ["review", "fix"] }
}

export const openFindings = (findings: Finding[]) => findings.filter((finding) => finding.state === "open").toSorted((a, b) => a.priority.localeCompare(b.priority))

const sameURL = (a: string | undefined, b: string) => !!a && a.toLowerCase() === b.toLowerCase()

/** What the board has done and is doing on one issue or pull request. `actions` are newest first. */
export function workOn(url: string, actions: Action[], findings: Record<string, Finding[]>) {
  const own = actions.filter((action) => sameURL(action.url, url))
  const found = Object.entries(findings).find(([key]) => sameURL(key, url))?.[1] ?? []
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
export type ActionsView = { actions: Action[]; findings: Record<string, Finding[]>; post: Partial<Record<ActionKind, boolean>>; roles: { kind: ActionKind; roles: string[]; standard?: string }[] }

/** The open issues and pull requests of the repository, as the `hostItems` call answers. */
export type HostItems = { repo?: string; problem?: string; signIn?: boolean; issues: Item[]; pulls: Item[] }

/** The agent that has a pull request in one of these states is on it already. */
const BROKEN = ["resolving_conflicts", "fixing_ci"]

export const rowButtons = (on: "issue" | "pr", work: Work, head?: string, state?: string) => buttonsFor(on, work, { head, broken: BROKEN.includes(state ?? "") })

/** The open pull requests nobody on the board opened. */
export const otherPulls = (items: HostItems | undefined, entries: { url: string }[]) => items?.pulls.filter((item) => !entries.some((entry) => sameURL(entry.url, item.url))) ?? []

export const numberIn = (url: string) => Number(url.match(/(\d+)\/?$/)?.[1]) || undefined

/** The colour of an action's dot: a finished review with findings still open asks for attention. */
export const toneOf = (action: Action, findings: Finding[] = []) =>
  action.state !== "done" ? action.state : action.kind === "review" && findings.some((f) => f.state === "open" && action.result?.findings.includes(f.id)) ? ("findings" as const) : ("done" as const)

/** One line on what an action is doing or came to. */
export function statusLine(action: Action, findings: Finding[] = []): string {
  if (action.state === "working") return `${action.agent} is ${KINDS[action.kind].doing}`
  if (action.state === "stopped") return `${action.agent} stopped: ${action.reason ?? "no result"}`
  const head = `${KINDS[action.kind].done[0]!.toUpperCase()}${KINDS[action.kind].done.slice(1)} by ${action.agent}`
  if (action.kind === "implement") return action.pr ? `${head} in PR #${numberIn(action.pr)}` : head
  const own = findings.filter((finding) => action.result?.findings.includes(finding.id))
  const what = action.kind === "review" ? tally(own) : action.kind === "fix" && action.result?.fixed.length ? `${action.result.fixed.length} fixed` : ""
  return [head, what, action.posted ? "posted" : "not posted"].filter(Boolean).join(" · ")
}

export const POST_CHECKBOX: Record<ActionKind, string> = { implement: "", investigate: "Post the result on the issue", review: "Post the review on the PR", fix: "Post the result on the PR" }
export const POST_BUTTON: Record<ActionKind, string> = { implement: "", investigate: "Post as comment", review: "Post review", fix: "Post result" }

/** What pressing the button does, for the dialog that asks. `owner` is the board's agent that has the pull request. */
export const startHint = (kind: ActionKind, owner?: string | null) =>
  ({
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
  const heading = { review: `Review of${number}: ${tally(sorted)}`, investigate: `Investigation of${number}`, fix: `Fixes for${number}`, implement: `Work on${number}` }[action.kind]
  return [
    `## ${heading}`,
    result.summary,
    ...(sorted.length ? [action.kind === "review" ? "### Findings" : "### Found", ...listed] : []),
    result.fixed.length ? `Fixed since the last review: ${result.fixed.join(", ")}.` : "",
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
