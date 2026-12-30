import { at, HUMAN, KINDS, openFindings, type Action, type Finding } from "./action-text.js"
import { oneLine } from "./activity.js"
import { MAX_BODY, NOTICE, quoted } from "./rules.js"

// The first prompt of an agent started on an issue or a pull request.

const HAND_IN = "Hand in with board_result, once. The board writes the message from it, and a reply alone hands nothing in. It can be posted publicly as written: name no other repository or project and no folder of this machine."

export type Brief = {
  action: Pick<Action, "kind" | "on" | "number" | "url" | "title" | "by" | "instruction" | "head" | "taskID" | "loop">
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
  /** The agent has the pull request, so also a branch elsewhere is its own. */
  owned?: boolean
}

const listed = (heading: string, findings: Finding[], reasons = false) =>
  findings.length ? [`${heading}\n${findings.map((f) => `- ${f.id} ${f.priority} ${f.title}${at(f)}${reasons ? `: ${f.reason}` : ""}`).join("\n")}`] : []

function task({ action, findings = [], failing = [], conflicts, base, branch, remote, fork, owned }: Brief): string[] {
  const n = action.number
  const open = openFindings(findings).filter((f) => f.state === "open")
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
      ...listed("Still open from earlier reviews. List the ids that are fixed now in `fixed`, and leave the open ones out of `findings`:", open),
      ...listed("A fix says these are fixed. List in `reopened` the ids that are not:", findings.filter((f) => f.state === "fixed" && f.claimed)),
      ...listed("A fix rejects these, for the reason given. List in `withdrawn` the ids whose reason holds; the others stay open:", findings.filter((f) => f.state === "rejected"), true),
      HAND_IN,
    ]
  return [
    `Fix what is wrong with pull request #${n}:`,
    [
      ...open.map((f) => `- ${f.id} ${f.priority} ${f.title}${at(f)}: ${oneLine(f.body, 600)}${f.disputed ? " (rejected once and upheld)" : ""}`),
      ...failing.map((name) => `- The check "${oneLine(name, 120)}" fails.`),
      ...(conflicts ? [`- It has conflicts with ${base ?? "its base"}: merge the base into the branch and resolve them.`] : []),
      ...(action.loop ? [] : ["- Every review thread and comment below that asks for a change."]),
    ].join("\n"),
    fork && owned
      ? "Change only what these need. Commit and push to the branch of your pull request. One round: push once and hand in without waiting for CI."
      : fork
      ? "The branch is in another repository and cannot be pushed to: commit in your copy and describe the change in your result."
      : `Change only what these need. Commit and push to the branch of the pull request${branch ? `: \`git push ${remote} HEAD:${branch}\`` : ""}. One round: push once and hand in without waiting for CI. A failure that is not the code's doing (flaky, infrastructure) gets no change, and you say so.`,
    "In board_result, `summary` says for each item what you fixed, with the commit, and what you did not. List the ids of the findings you fixed in `fixed`, and `checked` is how you checked it.",
    ...(open.length ? ["A finding that is wrong goes in `rejected` with your reason; a review judges it once."] : []),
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
