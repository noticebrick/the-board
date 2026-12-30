// The schemas of the calls of the changes view, spread into TheBoard in rpc.ts.
import { MAX_COMMENT_CHARS, MAX_COMMENTS, MAX_QUOTE_CHARS } from "./comments.js"

const sessionID = { type: "string" } as const

const file = {
  type: "object",
  properties: {
    path: { type: "string" },
    oldPath: { type: "string" },
    status: { enum: ["added", "modified", "removed", "renamed"] },
    additions: { type: "number" },
    deletions: { type: "number" },
    binary: { type: "boolean" },
  },
  required: ["path", "status", "additions", "deletions"],
  additionalProperties: false,
} as const

const comment = {
  type: "object",
  properties: {
    file: { type: "string", maxLength: 1000 },
    line: { type: "integer", minimum: 1 },
    endLine: { type: "integer", minimum: 1 },
    side: { enum: ["old", "new"] },
    quote: { type: "string", maxLength: MAX_QUOTE_CHARS },
    text: { type: "string", minLength: 1, maxLength: MAX_COMMENT_CHARS },
  },
  required: ["file", "text"],
  additionalProperties: false,
} as const

export const changesMethods = {
  agentChanges: {
    input: { type: "object", properties: { sessionID }, required: ["sessionID"], additionalProperties: false },
    output: {
      type: "object",
      properties: {
        source: { enum: ["copy", "session"] },
        branch: { type: "string" },
        base: { type: "string" },
        files: { type: "array", items: file },
        omitted: { type: "number" },
        note: { type: "string" },
      },
      required: ["source", "files", "omitted", "note"],
      additionalProperties: false,
    },
  },
  agentDiff: {
    input: { type: "object", properties: { sessionID, path: { type: "string" } }, required: ["sessionID", "path"], additionalProperties: false },
    output: {
      type: "object",
      properties: { patches: { type: "array", items: { type: "string" } }, cut: { type: "boolean" }, note: { type: "string" } },
      required: ["patches", "cut", "note"],
      additionalProperties: false,
    },
  },
  // Only the board's view calls this, for a person. An agent writes to another with board_agent_send, and guard.ts refuses a command that calls it.
  commentAgent: {
    input: {
      type: "object",
      properties: { sessionID, comments: { type: "array", items: comment, minItems: 1, maxItems: MAX_COMMENTS } },
      required: ["sessionID", "comments"],
      additionalProperties: false,
    },
    output: { type: "object", additionalProperties: false },
  },
} as const
