// The schemas of the review window's calls, spread into TheBoard in rpc.ts.

const file = {
  type: "object",
  properties: {
    path: { type: "string" },
    oldPath: { type: "string" },
    status: { enum: ["added", "modified", "removed", "renamed"] },
    additions: { type: "number" },
    deletions: { type: "number" },
  },
  required: ["path", "status", "additions", "deletions"],
  additionalProperties: false,
} as const

const review = {
  type: "object",
  properties: {
    url: { type: "string" },
    number: { type: "number" },
    title: { type: "string" },
    state: { enum: ["OPEN", "CLOSED", "MERGED"] },
    draft: { type: "boolean" },
    head: { type: "string" },
    branch: { type: "string" },
    base: { type: "string" },
    review: { type: "string" },
    conflicts: { enum: ["none", "conflicting", "unknown"] },
    checks: {
      type: "array",
      items: { type: "object", properties: { name: { type: "string" }, state: { enum: ["pass", "fail", "pending", "approval"] } }, required: ["name", "state"], additionalProperties: false },
    },
    blocked: { type: ["string", "null"] },
    methods: {
      type: "array",
      items: { type: "object", properties: { id: { enum: ["merge", "squash", "rebase"] }, label: { type: "string" } }, required: ["id", "label"], additionalProperties: false },
    },
    files: { type: "array", items: file },
    fileCount: { type: "number" },
    additions: { type: "number" },
    deletions: { type: "number" },
    omitted: { type: "number" },
  },
  required: ["url", "number", "title", "state", "draft", "head", "branch", "base", "review", "conflicts", "checks", "blocked", "methods", "files", "fileCount", "additions", "deletions", "omitted"],
  additionalProperties: false,
} as const

export const reviewMethods = {
  prReview: {
    input: { type: "object", properties: { url: { type: "string" } }, required: ["url"], additionalProperties: false },
    output: review,
  },
  prDiff: {
    input: { type: "object", properties: { url: { type: "string" }, path: { type: "string" }, head: { type: "string" } }, required: ["url", "path", "head"], additionalProperties: false },
    output: { type: "object", properties: { patch: { type: "string" }, cut: { type: "boolean" }, note: { type: "string" } }, required: ["patch", "cut", "note"], additionalProperties: false },
  },
  // Only the board's view calls this, for a person. There is no agent tool for it, and guard.ts refuses a command that calls it.
  mergePr: {
    input: {
      type: "object",
      properties: { url: { type: "string" }, sha: { type: "string" }, method: { enum: ["merge", "squash", "rebase"] } },
      required: ["url", "sha", "method"],
      additionalProperties: false,
    },
    output: { type: "object", additionalProperties: false },
  },
} as const
