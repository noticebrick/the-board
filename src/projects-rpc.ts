// The schema of the all-projects list, spread into TheBoard in rpc.ts.

const agent = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    name: { type: "string" },
    role: { type: "string" },
    state: { enum: ["waiting", "stuck", "working", "resting"] },
    work: { type: "string" },
    note: { type: "string" },
    since: { type: "number" },
    question: { type: "string" },
    goal: { type: "string" },
    lastActive: { type: "number" },
    directory: { type: "string" },
  },
  required: ["sessionID", "name", "state"],
  additionalProperties: false,
} as const

const project = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    directory: { type: "string" },
    agents: { type: "array", items: agent },
    questions: { type: "number" },
    plans: { type: "number" },
    decisions: { type: "number" },
    error: { type: "string" },
  },
  required: ["id", "name", "directory", "agents", "questions", "plans", "decisions"],
  additionalProperties: false,
} as const

export const projectsMethods = {
  // The agents of every project on the server. `data` is left out when the caller already holds the version `have` names.
  projects: {
    input: { type: "object", properties: { have: { type: "string" } }, additionalProperties: false },
    output: {
      type: "object",
      properties: {
        hash: { type: "string" },
        data: { type: "object", properties: { known: { type: "number" }, projects: { type: "array", items: project } }, required: ["known", "projects"], additionalProperties: false },
      },
      required: ["hash"],
      additionalProperties: false,
    },
  },
} as const
