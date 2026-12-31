// The schemas of the calls on issues, pull requests and their actions, spread into TheBoard in rpc.ts.
// Those that start, comment, close or post are a person's: guard.ts refuses a command that calls them.

const str = { type: "string" } as const
const num = { type: "number" } as const
const bool = { type: "boolean" } as const
const strings = { type: "array", items: str } as const
const kind = { enum: ["implement", "investigate", "review", "fix", "audit"] } as const
const on = { enum: ["issue", "pr"] } as const
const empty = { type: "object", additionalProperties: false } as const

const object = <P extends Record<string, unknown>>(properties: P, required: (keyof P & string)[] = []) => ({ type: "object", properties, required, additionalProperties: false }) as const

const item = {
  number: num,
  title: str,
  labels: strings,
  author: str,
  authorID: num,
  owner: bool,
  createdAt: num,
  updatedAt: num,
  url: str,
  draft: bool,
  branch: str,
  head: str,
  base: str,
  fork: bool,
} as const
const listed = object(item, ["number", "title", "labels", "author", "createdAt", "url"])
const comment = object({ author: str, body: str, createdAt: num }, ["author", "body", "createdAt"])

const detail = object(
  { ...item, body: str, state: { enum: ["open", "closed", "merged"] }, comments: { type: "array", items: comment }, writer: bool, failing: strings, conflicts: bool },
  ["number", "title", "labels", "author", "createdAt", "url", "body", "state", "comments"],
)

const finding = object(
  {
    id: str,
    priority: { enum: ["P0", "P1", "P2", "P3"] },
    title: str,
    body: str,
    fix: str,
    file: str,
    line: num,
    state: { enum: ["open", "fixed", "rejected", "withdrawn", "dismissed"] },
    round: num,
    commit: str,
    fixedIn: str,
    security: bool,
    dismissed: str,
    audit: str,
    report: object({ by: str, session: str, how: str }, ["by", "session", "how"]),
    checkedBy: str,
    issue: object({ number: num, url: str }, ["number", "url"]),
    creating: num,
    reason: str,
    disputed: bool,
    claimed: num,
  },
  ["id", "priority", "title", "body", "state", "round"],
)

const action = object(
  {
    id: str,
    kind,
    on: { enum: ["issue", "pr", "project"] },
    number: num,
    url: str,
    title: str,
    by: str,
    asker: str,
    instruction: str,
    post: bool,
    sessionID: str,
    agent: str,
    taskID: str,
    startedAt: num,
    finishedAt: num,
    state: { enum: ["working", "done", "stopped"] },
    reason: str,
    head: str,
    ours: bool,
    foreign: bool,
    outside: bool,
    round: num,
    budget: num,
    limited: bool,
    spent: num,
    finding: str,
    folder: str,
    result: object({ summary: str, checked: str, findings: strings, fixed: strings, rejected: strings, verdict: str }, ["summary", "checked", "findings", "fixed"]),
    model: str,
    posted: object({ at: num, url: str }, ["at", "url"]),
    posting: bool,
    problem: str,
    pr: str,
    loop: object({ round: num, of: num }, ["round", "of"]),
    base: str,
  },
  ["id", "kind", "on", "title", "by", "post", "sessionID", "agent", "startedAt", "state", "round"],
)

const role = object({ kind, roles: strings, standard: str }, ["kind", "roles"])

export const issueMethods = {
  /** Local: what is being worked on and what was handed in. */
  actions: {
    input: empty,
    output: object(
      {
        actions: { type: "array", items: action },
        findings: { type: "object", additionalProperties: { type: "array", items: finding } },
        post: { type: "object", properties: { investigate: bool, review: bool, fix: bool, implement: bool, audit: bool }, additionalProperties: false },
        roles: { type: "array", items: role },
        asksFolder: bool,
        merges: bool,
        holds: strings,
        skips: { type: "object", additionalProperties: strings },
        waiting: { type: "object", additionalProperties: str },
      },
      ["actions", "findings", "post", "roles"],
    ),
  },
  /** Read from the git host, and kept for a minute. */
  hostItems: {
    input: object({ fresh: bool }),
    output: object({ repo: str, problem: str, signIn: bool, at: num, issues: { type: "array", items: listed }, pulls: { type: "array", items: listed } }, ["issues", "pulls"]),
  },
  hostItem: { input: object({ on, number: num }, ["on", "number"]), output: detail },
  // An audit and the fix of one of its findings have no number.
  startAction: {
    input: object({ kind, number: num, role: str, instruction: str, post: bool, budget: num, finding: str, folder: str }, ["kind"]),
    output: object({ sessionID: str, agent: str, id: str }, ["sessionID", "agent", "id"]),
  },
  commentItem: { input: object({ on, number: num, body: str }, ["on", "number", "body"]), output: object({ url: str }, ["url"]) },
  closeItem: { input: object({ on, number: num, comment: str }, ["on", "number"]), output: empty },
  /** `ask` names the security findings a person has to say yes to before anyone can read them. */
  createIssues: {
    input: object({ ids: strings, publicOK: bool }, ["ids"]),
    output: object({ created: { type: "array", items: object({ id: str, number: num, url: str }, ["id", "number", "url"]) }, ask: strings, problem: str }, ["created"]),
  },
  dismissFinding: { input: object({ id: str, reason: str, reopen: bool, fixed: bool }, ["id"]), output: empty },
  resultText: { input: object({ id: str }, ["id"]), output: object({ text: str }, ["text"]) },
  postResult: { input: object({ id: str, text: str }, ["id"]), output: object({ url: str }, ["url"]) },
} as const
