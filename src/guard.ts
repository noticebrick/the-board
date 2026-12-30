const RAW_PR = /(^|[\s;&|(`\\/])gh(?:\.exe)?[\"']?\s+(?:-[^\s]+\s+)*pr\s+(create|comment|review|edit|ready|close|reopen|merge|checks|status|view|lock|unlock|update-branch)\b/
const RAW_API = /(^|[\s;&|(`\\/])gh(?:\.exe)?[\"']?\s+api\b[^\n]*(\/pulls?\/|\/pulls\b|addPullRequest|resolveReviewThread|reviewThreads|pullRequest\()/
const RAW_MR = /(^|[\s;&|(`\\/])glab(?:\.exe)?[\"']?\s+(?:-[^\s=]+(?:=\S+|\s+[^\s-]\S*)?\s+)*mr\s+(create|new|note|update|close|reopen|merge|approve|revoke|rebase|subscribe|unsubscribe|view|todo|delete)\b/
const RAW_GLAB_API = /(^|[\s;&|(`\\/])glab(?:\.exe)?[\"']?\s+api\b[^\n]*(merge_requests|mergeRequest|discussion|resolveReviewThread)/

// The accounts file holds tokens. The board's tools never need an agent to read it, and an agent has no business with a login.
const TOKEN_FILE = /the-board[\\/]+accounts\.json|(?:gh(?:\.exe)?[\"']?\s+auth\s+token|glab(?:\.exe)?[\"']?\s+config\s+get\s+token|glab(?:\.exe)?[\"']?\s+auth\s+status\s+[^\n]*(?:-t|--show-token))/

// The board's merge call is a person's. A script can name the method and the address on different lines, so the whole text counts.
const MERGE_PATH = /the-board(?:[\\/]|%2f)+mergePr\b|\bTheBoard\b[\s\S]*\.mergePr\b/i
const BOARD_RPC = /rpc(?:[\\/]|%2f)+the-board/i
const MERGE_NAME = /(?:\b|%2f)mergePr\b/i

export function callsMerge(command: string) {
  return MERGE_PATH.test(command) || (BOARD_RPC.test(command) && MERGE_NAME.test(command))
}

export const MERGE_MESSAGE = "Only a person merges, from the board. Wait for the human: the board tells you when the PR is merged."

export function rawPrCommand(command: string) {
  return RAW_PR.test(command) || RAW_API.test(command) || RAW_MR.test(command) || RAW_GLAB_API.test(command)
}

/** A command that would print an account's token: the board's own file, or a CLI asked for its token. */
export function readsToken(command: string) {
  return TOKEN_FILE.test(command)
}

/** OpenCode's own question tool: it holds the turn until it is answered, and the question never shows on the board. */
export function asksOffBoard(tool: string) {
  return tool === "question"
}

export const QUESTION_MESSAGE =
  "Do not use the question tool. Ask with board_ask, with the same question and options and one of them marked recommended: it returns at once, the question shows on the board, and the answer arrives later as a new message."

export const TOKEN_MESSAGE = "Do not read git host tokens: the board signs in for you with the accounts a person added on the board (press a). Use pr_create, pr_view, pr_status and the other pr_ tools."

export const RAW_PR_MESSAGE =
  "Do not use gh or glab directly for pull requests or merge requests. Use pr_create, pr_comment, pr_conversations, pr_reply, pr_edit, pr_close, pr_view and pr_status instead: they update the board for you and work on GitHub and GitLab. (gh pr diff, gh pr checkout and gh pr list, and glab mr diff, glab mr checkout and glab mr list are still allowed.)"
