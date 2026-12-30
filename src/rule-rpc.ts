// The schemas of the rules' calls, spread into TheBoard in rpc.ts. They are for the board's view and a person: there is no agent
// tool for them, and guard.ts refuses a command that changes or runs a rule.

const none = { type: "object", additionalProperties: false } as const

const trigger = {
  type: "object",
  properties: {
    type: { enum: ["issue", "ci", "asked", "daily", "hours"] },
    label: { type: "string" },
    branch: { type: "string" },
    time: { type: "string" },
    days: { type: "array", items: { type: "number" } },
    hours: { type: "number" },
    labels: { type: "object", properties: { implement: { type: "string" }, investigate: { type: "string" }, review: { type: "string" }, fix: { type: "string" } }, required: ["implement", "investigate", "review", "fix"], additionalProperties: false },
    people: { type: "array", items: { type: "string" } },
    post: { type: "boolean" },
  },
  required: ["type"],
  additionalProperties: false,
} as const

const fields = {
  id: { type: "string" },
  name: { type: "string" },
  trigger,
  role: { type: "string" },
  task: { type: "string" },
  perDay: { type: "number" },
  anyone: { type: "boolean" },
  audit: { type: "boolean" },
  budget: { type: "number" },
} as const

const run = {
  type: "object",
  properties: {
    id: { type: "string" },
    at: { type: "number" },
    status: { enum: ["waiting", "starting", "started", "failed"] },
    text: { type: "string" },
    url: { type: "string" },
    reason: { type: "string" },
    agent: { type: "string" },
    sessionID: { type: "string" },
    /** What the agent is doing now, or what it said last. */
    state: { enum: ["working", "asking", "done", "gone"] },
    result: { type: "string" },
  },
  required: ["id", "at", "status", "text"],
  additionalProperties: false,
} as const

const rule = {
  type: "object",
  properties: {
    ...fields,
    enabled: { type: "boolean" },
    roleName: { type: "string" },
    /** When a schedule runs next. */
    next: { type: "number" },
    waiting: { type: "number" },
    /** The day's agents are used up. */
    spent: { type: "boolean" },
    problem: { type: "string" },
    passed: { type: "string" },
    last: run,
  },
  required: ["id", "name", "trigger", "role", "task", "perDay", "anyone", "enabled", "waiting", "spent"],
  additionalProperties: false,
} as const

const byId = { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false } as const

export const ruleMethods = {
  rules: {
    input: none,
    output: {
      type: "object",
      properties: { rules: { type: "array", items: rule }, repository: { type: "string" }, folder: { type: "string" } },
      required: ["rules", "folder"],
      additionalProperties: false,
    },
  },
  saveRule: {
    input: { type: "object", properties: fields, required: ["name", "trigger", "role", "task", "perDay", "anyone"], additionalProperties: false },
    output: byId,
  },
  setRule: {
    input: { type: "object", properties: { id: { type: "string" }, enabled: { type: "boolean" } }, required: ["id", "enabled"], additionalProperties: false },
    output: none,
  },
  removeRule: { input: byId, output: none },
  runRule: {
    // `run` is a failed run to try again.
    input: { type: "object", properties: { id: { type: "string" }, run: { type: "string" } }, required: ["id"], additionalProperties: false },
    output: { type: "object", properties: { status: { enum: ["waiting", "starting", "started", "failed"] }, agent: { type: "string" }, reason: { type: "string" } }, required: ["status"], additionalProperties: false },
  },
} as const
