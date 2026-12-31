import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { resolve } from "node:path"

// Listing and viewing stay; what writes goes through the board, and closing is a person's.
const RAW_ISSUE = /(^|[\s;&|(`\\/])(?:(?:gh|glab|fj)(?:\.exe)?[\"']?\s+(?:-[^\s=]+(?:=\S+|\s+[^\s-]\S*)?\s+)*issue|tea(?:\.exe)?[\"']?\s+issues?)\s+(create|new|comment|note|close)(?![\w-])/
const RAW_PR = /(^|[\s;&|(`\\/])gh(?:\.exe)?[\"']?\s+(?:-[^\s=]+(?:=\S+|\s+[^\s-]\S*)?\s+)*pr\s+(?:-[^\s=]+(?:=\S+|\s+[^\s-]\S*)?\s+)*(create|new|comment|review|edit|ready|close|reopen|merge|checks|status|view|lock|unlock|update-branch)\b/
const RAW_API = /(^|[\s;&|(`\\/])gh(?:\.exe)?[\"']?\s+api\b[\s\S]*(\/pulls?\/|\/pulls\b|addPullRequest|mergePullRequest|enablePullRequestAutoMerge|resolveReviewThread|reviewThreads|pullRequest\()/
const RAW_MR = /(^|[\s;&|(`\\/])glab(?:\.exe)?[\"']?\s+(?:-[^\s=]+(?:=\S+|\s+[^\s-]\S*)?\s+)*mr\s+(create|new|note|update|close|reopen|merge|approve|revoke|rebase|subscribe|unsubscribe|view|todo|delete)\b/
const RAW_GLAB_API = /(^|[\s;&|(`\\/])glab(?:\.exe)?[\"']?\s+api\b[\s\S]*(merge_requests|mergeRequest|discussion|resolveReviewThread)/
// Checking a pull request out, by the commands of each CLI and their short forms (`gh co`, `glab co`).
const CHECKOUT = /(^|[\s;&|(`\\/])(?:(?:gh|glab|tea|fj)(?:\.exe)?[\"']?\s+(?:-[^\s=]+(?:=\S+|\s+[^\s-]\S*)?\s+)*(?:pr|mr|pulls|pull)\s+(?:-[^\s=]+(?:=\S+|\s+[^\s-]\S*)?\s+)*(?:checkout|co)|(?:gh|glab)(?:\.exe)?[\"']?\s+(?:-[^\s=]+(?:=\S+|\s+[^\s-]\S*)?\s+)*co)(?![\w-])/
// Gitea's `tea` (pr, pulls, pull; a bare number opens one) and Forgejo's `fj`. Listing stays.
const RAW_TEA = /(^|[\s;&|(`\\/])tea(?:\.exe)?[\"']?\s+(?:-[^\s=]+(?:=\S+|\s+[^\s-]\S*)?\s+)*(?:(?:pr|pulls|pull)\s+(?:-[^\s=]+(?:=\S+|\s+[^\s-]\S*)?\s+)*(?:create|c|edit|e|close|reopen|merge|m|review|review-comments|approve|lgtm|a|reject|reply|resolve|unresolve|\d+)|comment)(?![\w-])/
const RAW_FJ = /(^|[\s;&|(`\\/])fj(?:\.exe)?[\"']?\s+(?:-[^\s=]+(?:=\S+|\s+[^\s-]\S*)?\s+)*pr\s+(?:create|comment|edit|close|merge|view|status|review)(?![\w-])/
const RAW_TEA_API = /(^|[\s;&|(`\\/])tea(?:\.exe)?[\"']?\s+api\b[\s\S]*(\/pulls?\/|\/pulls\b|\/issues\/[^\s\/]+\/comments)/

// An API call's address or query is often quoted, so these read the whole text once the call itself is really run.
const API_CALLS: [RegExp, RegExp][] = [
  [/(^|[\s;&|(`\\/])gh(?:\.exe)?[\"']?\s+api\b/, RAW_API],
  [/(^|[\s;&|(`\\/])glab(?:\.exe)?[\"']?\s+api\b/, RAW_GLAB_API],
  [/(^|[\s;&|(`\\/])tea(?:\.exe)?[\"']?\s+api\b/, RAW_TEA_API],
]

// The accounts file holds tokens. The board's tools never need an agent to read it, and an agent has no business with a login.
export const TOKEN_FILE = /the-board[\\/]+accounts\.json|[\\/]tea[\\/]+config\.yml|forgejo-cli[\\/]+(?:data[\\/]+)?keys\.json|(?:[\\/]gh|GitHub CLI)[\\/]+hosts\.yml|glab-cli[\\/]+config\.yml/i
const TOKEN_COMMAND = /(?:tea(?:\.exe)?[\"']?\s+logins?\s+helper\b|gh(?:\.exe)?[\"']?\s+auth\s+token|glab(?:\.exe)?[\"']?\s+config\s+get\s+token|glab(?:\.exe)?[\"']?\s+auth\s+status\s+[^\n]*(?:-t|--show-token))/

const CLI_PATH = /[\\/](gh|glab|tea|fj)(\.exe)?$/i
/** Programs whose -c, -Command or --run argument is a command. */
const SHELL = /(^|[\\/])(bash|sh|zsh|dash|su|pwsh|powershell|cmd|nix|nix-shell|script)(\.exe)?$/i
/** Programs that may run any quoted argument. */
const RUNS_ARGUMENTS = /(^|[\\/])(eval|ssh|iex|invoke-expression|pwsh|powershell|cmd)(\.exe)?$/i
const COMMAND_FLAG = /^(-[a-z]*c|-command|\/c|\/k|--run|--command|<<<)$/i
/** A line that feeds its heredoc to a shell. */
const HEREDOC_RUNS = /(^|[\s;&|(\\/])(bash|sh|zsh|dash|pwsh|powershell|ssh)(\.exe)?($|[\s;&|)])/

/**
 * A command line as far as a shell would run it: what it only carries as text (a quoted message, a heredoc for a file,
 * a comment) is left out. Undefined when the quoting is not understood, and then the whole text counts.
 */
function executed(source: string): string | undefined {
  let at = 0
  let broken = false

  // The text of a double-quoted string, and apart from it the commands substituted into it.
  const string = (close?: '"'): [string, string] => {
    // In PowerShell a Windows path may end in a backslash, right before the closing quote.
    const windowsPath = /^[a-z]:\\/i.test(source.slice(at, at + 3))
    let text = ""
    let run = ""
    while (at < source.length) {
      const c = source[at]!
      if (c === close) {
        at++
        return [text, run]
      }
      if (c === "\\" && (windowsPath ? "\\$`" : '"\\$`').includes(source[at + 1] ?? " ")) {
        text += source[at + 1]
        at += 2
      } else if (c === "`" || source.startsWith("$(", at)) {
        at += c === "`" ? 1 : 2
        run += ` (${code(c === "`" ? "`" : ")")})`
        text += " "
      } else {
        text += c
        at++
      }
    }
    if (close) broken = true
    return [text, run]
  }

  // Code up to the ")" or "`" that closes a substitution, or to the end.
  const code = (close?: ")" | "`"): string => {
    let out = ""
    let line = 0
    let words: string[] = []
    let word = ""
    let depth = 0
    let heredocs: { end: string; expands: boolean }[] = []
    const endWord = () => {
      if (word) words.push(word)
      word = ""
    }
    const endCommand = () => {
      endWord()
      words = []
    }
    const quoted = (text: string, run = "") => {
      const runs = words.some((w) => RUNS_ARGUMENTS.test(w)) || (COMMAND_FLAG.test(words.at(-1) ?? "") && words.some((w) => SHELL.test(w)))
      // A quoted word without spaces may be the command or a part of it: `gh "pr" merge`.
      const kept = runs ? ` ${executed(text) ?? text} ` : !/\s/.test(text) || CLI_PATH.test(text) ? text : "_"
      out += kept + run
      word += kept
    }
    while (at < source.length) {
      const c = source[at]!
      const next = source[at + 1]
      const heredoc = c === "<" && next === "<" ? /^<<-?[ \t]*(\\?)(['"]?)([A-Za-z_][\w-]*)\2/.exec(source.slice(at)) : null
      if (c === close && depth === 0) {
        at++
        return out
      }
      if (c === "'") {
        const end = source.indexOf("'", at + 1)
        if (end < 0) break
        quoted(source.slice(at + 1, end))
        at = end + 1
      } else if (c === '"') {
        at++
        quoted(...string('"'))
      } else if (c === "@" && (next === "'" || next === '"') && /^\r?\n/.test(source.slice(at + 2, at + 4))) {
        // A PowerShell here-string, which may hold quotes of its own.
        const end = source.indexOf(`\n${next}@`, at + 2)
        if (end < 0) break
        quoted(source.slice(at + 2, end))
        at = end + 3
      } else if (c === "\\") {
        const taken = next === "\n" ? " " : c + (next ?? "")
        out += taken
        if (next === "\n") endWord()
        else word += taken
        at += 2
      } else if (c === "#" && !word) {
        while (at < source.length && source[at] !== "\n") at++
      } else if (source.startsWith("<<<", at)) {
        endWord()
        words.push("<<<")
        out += "<<<"
        at += 3
      } else if (heredoc) {
        heredocs.push({ end: heredoc[3]!, expands: !heredoc[1] && !heredoc[2] })
        at += heredoc[0].length
      } else if (c === "`" || source.startsWith("$(", at)) {
        at += c === "`" ? 1 : 2
        const run = ` (${code(c === "`" ? "`" : ")")})`
        out += run
        word += run
      } else if (c === "\n") {
        const runs = HEREDOC_RUNS.test(out.slice(line))
        out += c
        at++
        for (const doc of heredocs) {
          const body: string[] = []
          let ended = false
          while (at < source.length && !ended) {
            const end = source.indexOf("\n", at)
            const text = source.slice(at, end < 0 ? source.length : end)
            at = end < 0 ? source.length : end + 1
            if (text.trim() === doc.end) ended = true
            else body.push(text)
          }
          if (!ended) broken = true
          if (runs) out += `${executed(body.join("\n")) ?? body.join("\n")}\n`
          else if (doc.expands) out += substituted(body.join("\n"))
        }
        heredocs = []
        line = out.length
        endCommand()
      } else {
        if (c === "(") depth++
        if (c === ")") depth--
        if (";&|()".includes(c)) endCommand()
        else if (/\s/.test(c)) endWord()
        else word += c
        out += c
        at++
      }
    }
    if (close || at < source.length) broken = true
    return out
  }

  const out = code()
  return broken ? undefined : out
}

/** The commands a shell substitutes into the body of a heredoc. */
function substituted(body: string): string {
  return (body.match(/\$\([^\n]*\)|`[^`\n]*`/g) ?? []).map((found) => `${found}\n`).join("")
}

// Some of the board's calls are a person's: merging, and what starts, approves and steers a goal. Answering a question is one
// of them too, since a goal's plan is approved that way. A script can name the method and the address on different lines, so
// the whole text counts.
const GOAL_METHODS = "startGoal|approveGoal|changeGoal|pauseGoal|limitGoal|cancelGoal|decideStep|openGoalPr"
const BOARD_RPC = /rpc(?:[\\/]|%2f)+the-board/i
/** `everyday` is a word too common to refuse without the RPC's address or client beside it. */
const calls = (command: string, methods: string, everyday?: string) => {
  const all = everyday ? `${methods}|${everyday}` : methods
  return (
    new RegExp(`the-board(?:[\\\\/]|%2f)+(?:${methods})\\b|\\bTheBoard\\b[\\s\\S]*\\.(?:${all})\\b`, "i").test(command) ||
    (BOARD_RPC.test(command) && new RegExp(`(?:\\b|%2f)(?:${all})\\b`, "i").test(command))
  )
}

export const callsMerge = (command: string) => calls(command, "mergePr")

export const callsGoal = (command: string) => calls(command, GOAL_METHODS, "answer")

export const callsComment = (command: string) => calls(command, "commentAgent")

/** Starting work from the board, writing and closing on the host, and judging what an audit found. */
export const callsAction = (command: string) => calls(command, "startAction|commentItem|closeItem|postResult|createIssues|dismissFinding")

/** What the human sets for agents, and starts or tells them, on the board. */
export const callsPanel = (command: string) => calls(command, "saveRole|removeRole|hideRole|saveWish|removeWish|saveSettings|startAgent|messageAgent|stopAgent|labelAgent|resumeAgent|archiveAgent|saveTask|unarchive|rerunJob", "update")

export const MERGE_MESSAGE = "Agents do not merge: the human does from the board, or the board where they turned that on. It tells you when the PR is merged."
export const ACTION_MESSAGE = "Only a person starts, comments, closes and posts on issues and pull requests, and handles the findings of audits, from the board. Use the board_issue_ tools and board_pr_comment."
export const COMMENT_MESSAGE = "Comments on an agent's changes are the human's, from the board. To tell another agent something, use board_agent_send."

export const PANEL_MESSAGE = "Roles, standing wishes, settings and the panel's buttons for agents, tasks and commands are the human's, on the board. Use board_agent_dispatch to start an agent, board_agent_send to write to one, board_task_update for a task, board_run_queued to run a command and board_ask with `wish` to propose a wish."

export const GOAL_MESSAGE = "Only a person starts, approves and steers a goal, and answers the board's questions, from the board. Wait for the human: the board tells you what they decided."

/** The message for a command that makes a call only a person makes. */
export const personsCall = (command: string) => {
  if (callsMerge(command)) return MERGE_MESSAGE
  if (callsGoal(command)) return GOAL_MESSAGE
  if (callsComment(command)) return COMMENT_MESSAGE
  if (callsAction(command)) return ACTION_MESSAGE
  if (callsRules(command)) return RULES_MESSAGE
  if (callsAutomation(command)) return AUTOMATION_MESSAGE
  return callsPanel(command) ? PANEL_MESSAGE : undefined
}

export const callsRules = (command: string) => calls(command, "saveRule|setRule|removeRule|runRule")

export const callsAutomation = (command: string) => calls(command, "saveAutomation|holdPr|skipCheck|waitForCheck")

export const AUTOMATION_MESSAGE = "Only a person changes what the board does with pull requests by itself, on the board's settings page. Ask the human with board_ask."

export const RULES_MESSAGE = "Only a person makes, changes and runs the rules that start agents, on the board's settings page. Ask the human with board_ask."

export const rawIssueCommand = (command: string) => RAW_ISSUE.test(executed(command) ?? command)

export const RAW_ISSUE_MESSAGE = "Do not write on issues with gh, glab, tea or fj. Use board_issue_create and board_issue_comment (board_issue_list and board_issue_view read them). Closing an issue is the human's, on the board."

export function rawPrCommand(command: string) {
  const run = executed(command) ?? command
  return [RAW_PR, RAW_MR, RAW_TEA, RAW_FJ].some((pattern) => pattern.test(run)) || API_CALLS.some(([call, about]) => call.test(run) && about.test(command))
}

export const checksOut = (command: string) => CHECKOUT.test(executed(command) ?? command)

export const CHECKOUT_MESSAGE =
  "Do not check out a pull request with gh, glab, tea or fj: OpenCode runs the plugins and MCP servers that the files of a session's folder name, so a stranger's branch runs code on this machine. Read it with git instead: `git fetch <remote> refs/pull/<number>/head` (GitLab: refs/merge-requests/<number>/head), then `git diff HEAD...FETCH_HEAD` and `git show FETCH_HEAD:<path>`."

// The board's account may write to the repository, so what an agent writes with it could ask the board for work: a label
// that starts with `board:`, or a comment that starts with `/board`.
const HOST_CALL = String.raw`(^|[\s;&|(\x60\\/])(?:gh|glab|tea|fj)(?:\.exe)?["']?\s+(?:-[^\s=]+(?:=\S+|\s+[^\s-]\S*)?\s+)*`
const HOST_WRITES = [
  new RegExp(String.raw`${HOST_CALL}(?:issues?|pr|mr|pulls?)\s+(?:-[^\s=]+(?:=\S+|\s+[^\s-]\S*)?\s+)*(?:create|new|c|edit|e|update|comment|note|reply|review|close|reopen|labels?)(?![\w-])`),
  new RegExp(String.raw`${HOST_CALL}comment(?![\w-])`),
  // An API call writes when it sends fields or a body, or names a method that changes something.
  new RegExp(String.raw`${HOST_CALL}api\b[\s\S]*\s(?:-[fFd](?![\w-])|-[fF]\S*=|--(?:field|raw-field|input|data|form)\b|(?:-X|--method)[\s=]*["']?(?:POST|PUT|PATCH)\b)`, "i"),
]
const BOARD_LABEL = /(?<![\w./\\-])board:[a-z]/i
const BOARD_BODY = /(?:(?:body|note|message|description|comment)["']?\s*[:=]|(?<![\w-])(?:-[bmd]|--(?:body|note|message|description|comment))(?:\s+|=))\s*@?\$?["'\\]*(?:\s|\\[nrt])*\/board(?![\w/.-])/i

export const asksBoard = (command: string) => {
  const run = executed(command) ?? command
  return HOST_WRITES.some((pattern) => pattern.test(run)) && (BOARD_LABEL.test(command) || BOARD_BODY.test(command))
}

/** The board's tools that write an agent's words to a host. */
const WRITERS = ["board_issue_comment", "board_issue_create", "board_pr_comment", "board_pr_reply", "board_pr_close", "board_pr_create", "board_pr_edit"]

export const ASKS_MESSAGE = "Asking the board for work is a person's: a `board:` label or a comment that starts with `/board` starts an agent. Leave both to the human."

/** A command that would print an account's token: the board's own file, or a CLI asked for its token. */
export function readsToken(command: string) {
  return TOKEN_FILE.test(command) || TOKEN_COMMAND.test(executed(command) ?? command)
}

/**
 * Whether a file tool's path is one of those files, however it is written: from `directory`, from `~` or through a link.
 * A search of a folder above one is not caught here: its result has the saved tokens cut out (see index.ts).
 */
function opensTokenFile(path: string, directory: string) {
  const full = resolve(directory, path.replace(/^~(?=[\\/]|$)/, homedir()))
  let real = full
  try {
    real = realpathSync.native(full)
  } catch {}
  return [path, full, real].some((found) => TOKEN_FILE.test(found))
}

/** The files a patch changes or moves to. */
const patched = (text: string) => [...text.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map((match) => match[1]!.trim())

/** The tools that were named without `board_`. Sessions from then, and text a person wrote, still use these names. */
const RENAMED = [
  ...["task_update", "task_list", "task_remove", "run_queued", "queue_cancel", "queue_status", "agent_send", "agent_dispatch", "agent_status"],
  ...["pr_create", "pr_view", "pr_status", "pr_comment", "pr_edit", "pr_close", "pr_conversations", "pr_reply"],
  ...["goal_plan", "goal_conclude", "goal_status", "goal_retry", "goal_report", "goal_verdict", "goal_note"],
]

/** For a name OpenCode has no tool for: what the board's tool of that name is called now. */
export const renamedTool = (tool: string) => (RENAMED.includes(tool) ? `${tool} is now board_${tool}: call that.` : undefined)

const OLD_NAME = new RegExp(`(?<![\\w-])(${RENAMED.join("|")})(?![\\w-])`, "g")

/** A text written before the tools were renamed, with the names they have now. */
export const currentNames = (text: string) => text.replace(OLD_NAME, "board_$1")

/** The message a tool call is refused with, or undefined when it may run. `directory` is the folder of the session that calls. */
export function refusalFor(tool: string, input: unknown, directory = process.cwd()): string | undefined {
  if (asksOffBoard(tool)) return QUESTION_MESSAGE
  // Code Mode runs its script from `code`, and can fetch the board's RPC just as a shell can.
  const { command, code, body, comment, replies, path, patchText } = (input ?? {}) as { command?: unknown; code?: unknown; body?: unknown; comment?: unknown; replies?: unknown; path?: unknown; patchText?: unknown }
  // `read`, `grep`, `glob` and the editing tools, also when Code Mode calls them: each of those calls comes here by itself.
  const files = [...(typeof path === "string" ? [path] : []), ...(typeof patchText === "string" ? patched(patchText) : [])]
  if (files.some((file) => opensTokenFile(file, directory))) return TOKEN_MESSAGE
  const words = [body, comment, ...(Array.isArray(replies) ? replies.map((reply) => reply?.body) : [])]
  if (WRITERS.includes(tool) && words.some((text) => typeof text === "string" && /^\s*\/board(?![\w-])/i.test(text))) return ASKS_MESSAGE
  if (typeof command === "string" && asksBoard(command)) return ASKS_MESSAGE
  if (typeof command === "string" && checksOut(command)) return CHECKOUT_MESSAGE
  if (typeof command === "string" && rawPrCommand(command)) return RAW_PR_MESSAGE
  if (typeof command === "string" && rawIssueCommand(command)) return RAW_ISSUE_MESSAGE
  if (typeof command === "string" && readsToken(command)) return TOKEN_MESSAGE
  return [command, code].map((text) => (typeof text === "string" ? personsCall(text) : undefined)).find((message) => message)
}

/** OpenCode's own question tool: it holds the turn until it is answered, and the question never shows on the board. */
export function asksOffBoard(tool: string) {
  return tool === "question"
}

export const QUESTION_MESSAGE =
  "Do not use the question tool. Ask with board_ask, with the same question and options and one of them marked recommended: it returns at once, the question shows on the board, and the answer arrives later as a new message."

export const TOKEN_MESSAGE = "Do not read git host tokens: the board signs in for you with the accounts a person added on the board (press a). Use board_pr_create, board_pr_view, board_pr_status and the other board_pr_ tools."

export const RAW_PR_MESSAGE =
  "Do not use gh, glab, tea or fj directly for pull requests or merge requests. Use board_pr_create, board_pr_comment, board_pr_conversations, board_pr_reply, board_pr_edit, board_pr_close, board_pr_view and board_pr_status instead: they update the board for you and work on GitHub, GitLab, Gitea and Forgejo. (gh pr diff and gh pr list, glab mr diff and glab mr list, and tea pr list are still allowed.)"
