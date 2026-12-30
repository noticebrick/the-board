import { oneLine } from "./activity.js"
import { MAX_BODY, NOTICE, quoted } from "./rules.js"

/**
 * The actions on issues and pull requests: their words, which of them fit, the prompt of the agent and the message it ends in.
 * Everything here is pure, and the panel, the web board and the terminal view read the same words from it.
 */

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

/** Folders of this machine are cut out of what gets posted. */
export function withoutFolders(text: string, folders: string[]) {
  let out = text
  for (const folder of folders.filter((f) => f.length > 3).toSorted((a, b) => b.length - a.length))
    for (const form of new Set([folder, folder.replaceAll("\\", "/"), folder.replaceAll("/", "\\")]))
      out = out.split(`${form}/`).join("").split(`${form}\\`).join("").split(form).join(".")
  return out
}

export const marker = (id: string) => `<!-- the-board:result:${id} -->`

const at = (finding: Finding) => (finding.file ? ` (\`${finding.file}${finding.line ? `:${finding.line}` : ""}\`)` : "")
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

const HAND_IN = "Hand in with board_result, once. The board writes the message from it, and a reply alone hands nothing in. It can be posted publicly as written: name no other repository or project and no folder of this machine."

export type Brief = {
  action: Pick<Action, "kind" | "on" | "number" | "url" | "title" | "by" | "instruction" | "head" | "taskID">
  /** The text of the issue or pull request, from the host. */
  target: { title: string; body: string; author: string; comments: { author: string; body: string }[] }
  writer?: boolean
  /** For a fix or a later review. */
  findings?: Finding[]
  failing?: string[]
  conflicts?: boolean
  threads?: string
  base?: string
  branch?: string
  remote?: string
  /** The branch is in another repository, so nothing can be pushed to it. */
  fork?: boolean
}

function task({ action, findings = [], failing = [], conflicts, base, branch, remote, fork }: Brief): string[] {
  const n = action.number
  const open = openFindings(findings)
  if (action.kind === "implement")
    return [
      `Resolve issue #${n}, quoted below, in your copy of the repository. Commit on your branch, push it and open a pull request with board_pr_create, passing \`${action.taskID}\` as \`task\`. The description says what changed and why, how it was checked and what is left, and holds the line "Closes #${n}". The board keeps that task. The pull request is the result of this work.`,
    ]
  if (action.kind === "investigate")
    return [`Find out what issue #${n}, quoted below, is about: reproduce it if you can, find the cause and say what to do. Change nothing in the repository or on the host. In board_result, \`summary\` is your findings in Markdown and \`checked\` is what you checked and what you could not.`, HAND_IN]
  if (action.kind === "review")
    return [
      `Review pull request #${n}. Your copy is at its head commit ${action.head?.slice(0, 12)}${base ? `; see the change with \`git diff ${remote}/${base}...HEAD\`` : ""}. Change nothing.`,
      "Report what this change introduces: real, specific and shown by the code. Priorities: P0 crash, data loss, security hole or broken build; P1 urgent bug; P2 bug or weak error handling; P3 worth doing. Give each finding its file and its line in the new version, what happens, and a suggested fix. `summary` is a short verdict, `checked` is what you checked and what you could not.",
      ...(open.length ? [`Still open from earlier reviews. List the ids that are fixed now in \`fixed\`, and leave the open ones out of \`findings\`:\n${open.map((f) => `- ${f.id} ${f.priority} ${f.title}${at(f)}`).join("\n")}`] : []),
      HAND_IN,
    ]
  return [
    `Fix what is wrong with pull request #${n}:`,
    [
      ...open.map((f) => `- ${f.id} ${f.priority} ${f.title}${at(f)}: ${oneLine(f.body, 600)}`),
      ...failing.map((name) => `- The check "${oneLine(name, 120)}" fails.`),
      ...(conflicts ? [`- It has conflicts with ${base ?? "its base"}: merge the base into the branch and resolve them.`] : []),
      "- Every review thread and comment below that asks for a change.",
    ].join("\n"),
    fork
      ? "The branch is in another repository and cannot be pushed to: commit in your copy and describe the change in your result."
      : `Change only what these need. Commit and push to the branch of the pull request${branch ? `: \`git push ${remote} HEAD:${branch}\`` : ""}. One round: push once and hand in without waiting for CI. A failure that is not the code's doing (flaky, infrastructure) gets no change, and you say so.`,
    "In board_result, `summary` says for each item what you fixed, with the commit, and what you did not. List the ids of the findings you fixed in `fixed`, and `checked` is how you checked it.",
    HAND_IN,
  ]
}

/** The first prompt of the agent, or the message to the one that has the pull request. */
export function promptFor(brief: Brief) {
  const { action, target, writer, threads } = brief
  const cut = (text: string) => (text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}\n(cut)` : text)
  const what = action.on === "issue" ? "issue" : "pull request"
  const access = writer === false ? " They have no write access to the repository." : ""
  return [
    `# ${KINDS[action.kind].label} ${what} #${action.number}`,
    `${action.by === HUMAN ? "The human started this from the board." : `${action.by} on the project's board started this.`} ${action.url}`,
    "## Your task",
    ...task(brief),
    ...(action.instruction ? ["## The human's instruction", action.instruction] : []),
    `## The ${what}, quoted`,
    `Written by ${target.author}.${access} ${NOTICE}`,
    quoted([`Title: ${oneLine(target.title, 300)}`, "", cut(target.body.trim()) || "(no text)"].join("\n")),
    ...(target.comments.length
      ? ["## Its comments, quoted", NOTICE, quoted(cut(target.comments.slice(-20).map((c) => `${c.author}: ${c.body.trim()}`).join("\n\n")))]
      : []),
    ...(threads ? ["## Reviews and threads, quoted", NOTICE, quoted(cut(threads))] : []),
  ].join("\n\n")
}
