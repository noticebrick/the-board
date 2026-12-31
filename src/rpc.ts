import { Rpc } from "@opencode/plugin/rpc"
import { changesMethods } from "./changes-rpc.js"
import { projectsMethods } from "./projects-rpc.js"
import { issueMethods } from "./issue-rpc.js"
import { reviewMethods } from "./review-rpc.js"
import { ruleMethods } from "./rule-rpc.js"
import { automationMethods } from "./automation-rpc.js"
import { PARTS } from "./sync.js"
import { STATE_IDS } from "./states.js"
import { ACCESS } from "./roles.js"
import { TASK_STATUS_IDS } from "./tasks.js"
import { GOAL_KINDS, GOAL_STATUSES, STEP_STATES, THEORY_VERDICTS } from "./goals.js"
import { withRefusal } from "./refusal.js"

const none = { type: "object", additionalProperties: false } as const
const idOnly = {
  type: "object",
  properties: { id: { type: "string" } },
  required: ["id"],
  additionalProperties: false,
} as const

const entry = {
  type: "object",
  properties: {
    url: { type: "string" },
    pr: { type: ["number", "null"] },
    task: { type: "string" },
    title: { type: "string" },
    state: { enum: [...STATE_IDS] },
    note: { type: "string" },
    sessionID: { type: ["string", "null"] },
    updatedAt: { type: "number" },
    opened: { type: "boolean" },
    agent: { type: ["string", "null"] },
  },
  required: ["url", "pr", "task", "title", "state", "note", "sessionID", "updatedAt"],
  additionalProperties: false,
} as const

const task = {
  type: "object",
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    status: { enum: [...TASK_STATUS_IDS] },
    parent: { type: ["string", "null"] },
    note: { type: "string" },
    sessionID: { type: ["string", "null"] },
    archived: { type: "boolean" },
    agent: { type: ["string", "null"] },
    createdAt: { type: "number" },
    updatedAt: { type: "number" },
    statusAt: { type: "number" },
    waitsFor: { type: "string" },
  },
  required: ["id", "title", "status", "parent", "note", "sessionID", "archived", "createdAt", "updatedAt"],
  additionalProperties: false,
} as const

// What each unfinished task waits for, runs and has done (see work.ts).
const work = {
  type: "array",
  items: {
    type: "object",
    properties: {
      task: { type: "string" },
      held: { const: true },
      waits: {
        type: "array",
        items: { type: "object", properties: { text: { type: "string" }, since: { type: "number" }, you: { const: true } }, required: ["text"], additionalProperties: false },
      },
      now: {
        type: "array",
        items: {
          type: "object",
          properties: { kind: { enum: ["turn", "command", "subagent", "pr"] }, text: { type: "string" }, since: { type: "number" }, seen: { type: "number" } },
          required: ["kind", "text"],
          additionalProperties: false,
        },
      },
      done: {
        type: "array",
        items: { type: "object", properties: { text: { type: "string" }, at: { type: "number" }, failed: { const: true } }, required: ["text", "at"], additionalProperties: false },
      },
      idle: { type: ["number", "null"] },
      stuck: { type: "string" },
    },
    required: ["task", "waits", "now", "done"],
    additionalProperties: false,
  },
} as const

const state = {
  type: "object",
  properties: {
    id: { type: "string" },
    label: { type: "string" },
    description: { type: "string" },
    urgency: { type: "number" },
    terminal: { type: "boolean" },
  },
  required: ["id", "label", "description", "urgency", "terminal"],
  additionalProperties: false,
} as const

const question = {
  type: "object",
  properties: {
    id: { type: "string" },
    sessionID: { type: "string" },
    agent: { type: ["string", "null"] },
    subagent: {
      type: "object",
      properties: { sessionID: { type: "string" }, title: { type: "string" } },
      required: ["sessionID", "title"],
      additionalProperties: false,
    },
    branch: { type: ["string", "null"] },
    question: { type: "string" },
    context: { type: "string" },
    options: {
      type: "array",
      items: {
        type: "object",
        properties: { label: { type: "string" }, description: { type: "string" }, recommended: { type: "boolean" } },
        required: ["label"],
        additionalProperties: false,
      },
    },
    multiple: { type: "boolean" },
    wish: { type: "string" },
    wished: { type: "boolean" },
    status: { enum: ["pending", "answered", "dismissed", "lost"] },
    answer: { type: ["string", "null"] },
    askedAt: { type: "number" },
    answeredAt: { type: ["number", "null"] },
    thinking: { type: "boolean" },
    delivered: { type: "boolean" },
    thread: {
      type: "array",
      items: {
        type: "object",
        properties: { role: { enum: ["user", "assistant"] }, text: { type: "string" }, at: { type: "number" } },
        required: ["role", "text", "at"],
        additionalProperties: false,
      },
    },
  },
  required: [
    "id",
    "sessionID",
    "agent",
    "branch",
    "question",
    "context",
    "options",
    "status",
    "answer",
    "askedAt",
    "answeredAt",
    "thinking",
    "delivered",
    "thread",
  ],
  additionalProperties: false,
} as const

const job = {
  type: "object",
  properties: {
    id: { type: "string" },
    command: { type: "string" },
    description: { type: "string" },
    weight: { enum: ["light", "heavy", "watch"] },
    cwd: { type: "string" },
    sessionID: { type: "string" },
    state: { enum: ["queued", "running"] },
    queuedAt: { type: "number" },
    startedAt: { type: ["number", "null"] },
    attempts: { type: "number" },
    restored: { type: "boolean" },
    paused: { type: "boolean" },
    peakMb: { type: "number" },
    budgetMb: { type: "number" },
    agent: { type: ["string", "null"] },
  },
  required: [
    "id",
    "command",
    "description",
    "weight",
    "cwd",
    "sessionID",
    "state",
    "queuedAt",
    "startedAt",
    "attempts",
    "restored",
    "paused",
    "peakMb",
    "budgetMb",
  ],
  additionalProperties: false,
} as const

const recent = {
  type: "object",
  properties: {
    id: { type: "string" },
    description: { type: "string" },
    weight: { enum: ["light", "heavy", "watch"] },
    exitCode: { type: ["number", "null"] },
    timedOut: { type: "boolean" },
    cancelled: { type: "boolean" },
    ranMs: { type: "number" },
    logFile: { type: "string" },
    finishedAt: { type: "number" },
    peakMb: { type: "number" },
    overBudget: { type: "boolean" },
    projectID: { type: "string" },
    sessionID: { type: "string" },
    agent: { type: ["string", "null"] },
  },
  required: [
    "id",
    "description",
    "weight",
    "exitCode",
    "timedOut",
    "cancelled",
    "ranMs",
    "logFile",
    "finishedAt",
    "peakMb",
    "overBudget",
  ],
  additionalProperties: false,
} as const

const resumeRow = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    subagent: { type: "string" },
    state: { enum: ["waiting", "trying", "stopped"] },
    at: { type: "number" },
    limit: { const: true },
    error: { type: "string" },
    why: { type: "string" },
  },
  required: ["sessionID", "state", "error"],
  additionalProperties: false,
} as const

// One thing a session waits for (see work.ts).
const waiting = {
  type: "object",
  properties: {
    kind: { enum: ["question", "resume", "command", "subagent", "agent", "goal", "pr"] },
    name: { type: "string" },
    text: { type: "string" },
    since: { type: "number" },
    seen: { type: "number" },
    you: { const: true },
    running: { const: true },
    note: { enum: ["queued", "paused"] },
    job: { type: "string" },
    sessionID: { type: "string" },
    question: { type: "string" },
    url: { type: "string" },
    pr: { type: "number" },
    resume: resumeRow,
  },
  required: ["kind", "name", "text"],
  additionalProperties: false,
} as const

const agent = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    name: { type: "string" },
    busy: { type: "boolean" },
    running: { type: "number" },
    helpers: { type: "number" },
    role: { type: "string" },
    shownAs: { const: true },
    startedBy: { type: "string" },
    lastActive: { type: ["number", "null"] },
    tasks: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" }, title: { type: "string" }, status: { enum: [...TASK_STATUS_IDS] } },
        required: ["id", "title", "status"],
        additionalProperties: false,
      },
    },
    prs: {
      type: "array",
      items: {
        type: "object",
        properties: { url: { type: "string" }, pr: { type: ["number", "null"] }, title: { type: "string" }, state: { type: "string" } },
        required: ["url", "pr", "title", "state"],
        additionalProperties: false,
      },
    },
    stuck: {
      type: "object",
      properties: { kind: { enum: ["quiet", "failing"] }, reason: { type: "string" }, since: { type: "number" } },
      required: ["kind", "reason", "since"],
      additionalProperties: false,
    },
    // What the board does about an error that stopped it or a subagent (see resume-text.ts).
    resume: { type: "array", items: resumeRow },
  },
  required: ["sessionID", "name", "busy", "running", "lastActive", "tasks", "prs"],
  additionalProperties: false,
} as const

// The waiting restart (see restart.ts).
const restart = {
  type: "object",
  properties: {
    phase: { enum: ["off", "waiting", "ready", "restarting"] },
    auto: { type: "boolean" },
    agents: { type: "array", items: { type: "string" } },
    commands: { type: "array", items: { type: "string" } },
    how: { type: "string" },
    failed: { type: "string" },
    target: { type: "object", properties: { commit: { type: "string" }, title: { type: "string" } }, required: ["commit", "title"], additionalProperties: false },
    // New versions of the board (see update.ts).
    update: {
      type: "object",
      properties: {
        auto: { const: true },
        version: {
          type: "object",
          properties: { commit: { type: "string" }, title: { type: "string" }, behind: { type: "number" }, checks: { enum: ["passed", "failed", "pending", "unknown"] } },
          required: ["commit", "title", "behind", "checks"],
          additionalProperties: false,
        },
        wanted: { const: true },
        blocked: { type: "string" },
        last: { type: "object", properties: { at: { type: "number" }, text: { type: "string" }, failed: { const: true } }, required: ["at", "text"], additionalProperties: false },
      },
      additionalProperties: false,
    },
  },
  required: ["phase", "auto", "agents", "commands"],
  additionalProperties: false,
} as const

const kinds = ["github", "gitlab", "gitea", "forgejo"] as const

// The accounts the board signs in to git hosts with. A token goes in with `addAccount` and never comes back out: nothing here, and
// nothing in the snapshot, carries one.
const account = {
  type: "object",
  properties: {
    id: { type: "string" },
    kind: { enum: kinds },
    host: { type: "string" },
    login: { type: "string" },
    addedAt: { type: "number" },
    default: { type: "boolean" },
    pinned: { type: "boolean" },
    source: { enum: ["saved", "env"] },
    refused: { type: "boolean" },
    http: { type: "boolean" },
    sshHost: { type: "string" },
  },
  required: ["id", "kind", "host", "login", "addedAt", "default", "pinned", "source", "refused"],
  additionalProperties: false,
} as const

// The git account of the project and the others on its host (see view/project-accounts.ts).
const projectAccount = {
  type: "object",
  properties: {
    host: { type: ["string", "null"] },
    kind: { enum: [...kinds, null] },
    login: { type: ["string", "null"] },
    state: { enum: ["account", "none", "no-remote"] },
    choices: { type: "array", items: account },
  },
  required: ["host", "kind", "login", "state", "choices"],
  additionalProperties: false,
} as const

const merged = {
  type: "object",
  properties: { id: { type: "string" }, at: { type: "number" }, number: { type: "number" }, title: { type: "string" }, url: { type: "string" } },
  required: ["id", "at", "number", "title", "url"],
  additionalProperties: false,
} as const

const snapshot = {
  type: "object",
  properties: {
    states: { type: "array", items: state },
    entries: { type: "array", items: entry },
    tasks: { type: "array", items: task },
    questions: { type: "array", items: question },
    agents: { type: "array", items: agent },
    account: projectAccount,
    work,
    merged: { type: "array", items: merged },
    queue: {
      type: "object",
      properties: {
        capacity: { type: "number" },
        used: { type: "number" },
        freeMemoryMb: { type: "number" },
        memPercent: { type: "number" },
        cpuPercent: { type: "number" },
        jobs: { type: "array", items: job },
        recent: { type: "array", items: recent },
        restart,
        error: { type: "string" },
      },
      required: ["capacity", "used", "freeMemoryMb", "memPercent", "cpuPercent", "jobs", "recent"],
      additionalProperties: false,
    },
  },
  required: ["states", "entries", "tasks", "questions", "agents", "queue"],
  additionalProperties: false,
} as const

// What the web board loads with `sync`: the same pieces as the snapshot, a job and a finished command cut down to what the
// board draws, and the load figures and the tab counts as pieces of their own.
const jobRow = {
  type: "object",
  properties: {
    id: { type: "string" },
    description: { type: "string" },
    weight: { enum: ["light", "heavy", "watch"] },
    sessionID: { type: "string" },
    state: { enum: ["queued", "running"] },
    queuedAt: { type: "number" },
    startedAt: { type: ["number", "null"] },
    restored: { type: "boolean" },
    paused: { type: "boolean" },
    agent: { type: ["string", "null"] },
  },
  required: ["id", "description", "weight", "sessionID", "state", "queuedAt", "startedAt", "restored", "paused"],
  additionalProperties: false,
} as const

const recentRow = {
  type: "object",
  properties: {
    id: { type: "string" },
    description: { type: "string" },
    weight: { enum: ["light", "heavy", "watch"] },
    exitCode: { type: ["number", "null"] },
    timedOut: { type: "boolean" },
    cancelled: { type: "boolean" },
    finishedAt: { type: "number" },
    peakMb: { type: "number" },
    overBudget: { type: "boolean" },
    sessionID: { type: "string" },
    agent: { type: ["string", "null"] },
  },
  required: ["id", "description", "weight", "exitCode", "timedOut", "cancelled", "finishedAt", "peakMb", "overBudget"],
  additionalProperties: false,
} as const

const usage = {
  type: "object",
  properties: {
    capacity: { type: "number" },
    used: { type: "number" },
    freeMemoryMb: { type: "number" },
    memPercent: { type: "number" },
    cpuPercent: { type: "number" },
    restart,
    error: { type: "string" },
    work,
  },
  required: ["capacity", "used", "freeMemoryMb", "memPercent", "cpuPercent"],
  additionalProperties: false,
} as const

const counts = {
  type: "object",
  properties: { prs: { type: "number" }, questions: { type: "number" }, roadmap: { type: "number" }, agents: { type: "number" }, stuck: { type: "number" }, merged: { type: "array", items: merged } },
  required: ["prs", "questions", "roadmap", "agents"],
  additionalProperties: false,
} as const

const activityItem = {
  type: "object",
  properties: {
    id: { type: "string" },
    at: { type: "number" },
    agent: { type: ["string", "null"] },
    kind: { enum: ["task", "pr", "command", "question", "agent"] },
    text: { type: "string" },
    tone: { enum: ["danger", "warning"] },
    task: { type: "string" },
    url: { type: "string" },
    job: { type: "string" },
    question: { type: "string" },
    session: { type: "string" },
  },
  required: ["id", "at", "agent", "kind", "text"],
  additionalProperties: false,
} as const

const piece = (data: object) =>
  ({ type: "object", properties: { hash: { type: "string" }, data }, required: ["hash", "data"], additionalProperties: false }) as const

const syncInput = {
  type: "object",
  properties: {
    /** The version (hash) the caller holds of each piece, by name. */
    have: { type: "object", properties: Object.fromEntries(PARTS.map((name) => [name, { type: "string" }])), additionalProperties: false },
    /** The pieces the caller wants. */
    want: { type: "array", items: { enum: [...PARTS] } },
  },
  required: ["have", "want"],
  additionalProperties: false,
} as const

const syncOutput = {
  type: "object",
  properties: {
    changed: {
      type: "object",
      properties: {
        states: piece({ type: "array", items: state }),
        entries: piece({ type: "array", items: entry }),
        tasks: piece({ type: "array", items: task }),
        questions: piece({ type: "array", items: question }),
        agents: piece({ type: "array", items: agent }),
        jobs: piece({ type: "array", items: jobRow }),
        recent: piece({ type: "array", items: recentRow }),
        usage: piece(usage),
        counts: piece(counts),
        account: piece(projectAccount),
      },
      additionalProperties: false,
    },
  },
  required: ["changed"],
  additionalProperties: false,
} as const

const accountList = {
  type: "object",
  properties: { accounts: { type: "array", items: account } },
  required: ["accounts"],
  additionalProperties: false,
} as const

const projectAccountRow = {
  type: "object",
  properties: {
    directory: { type: "string" },
    host: { type: ["string", "null"] },
    kind: { enum: [...kinds, null] },
    login: { type: ["string", "null"] },
    state: { enum: ["account", "none", "no-remote"] },
  },
  required: ["directory", "host", "kind", "login", "state"],
  additionalProperties: false,
} as const

const accountId = {
  type: "object",
  properties: { id: { type: "string" } },
  required: ["id"],
  additionalProperties: false,
} as const

const totals = {
  type: "object",
  properties: { input: { type: "number" }, output: { type: "number" }, cacheRead: { type: "number" }, cacheWrite: { type: "number" }, cost: { type: "number" }, unpriced: { type: "number" } },
  required: ["input", "output", "cacheRead", "cacheWrite", "cost", "unpriced"],
  additionalProperties: false,
} as const
const totalsByKey = { type: "object", additionalProperties: totals } as const

// What the agents and tasks used. It changes with every model request, so it is asked for on its own and stays out of the snapshot.
const spend = {
  type: "object",
  properties: { total: totals, untied: totals, agents: totalsByKey, tasks: totalsByKey },
  required: ["total", "untied", "agents", "tasks"],
  additionalProperties: false,
} as const

const template = {
  type: "object",
  properties: { id: { type: "string" }, name: { type: "string" }, task: { type: "string" }, builtin: { type: "boolean" }, hidden: { type: "boolean" } },
  required: ["id", "name", "task", "builtin", "hidden"],
  additionalProperties: false,
} as const

const model = {
  type: "object",
  properties: { id: { type: "string" }, providerID: { type: "string" }, variant: { type: "string" } },
  required: ["id", "providerID"],
  additionalProperties: false,
} as const

const role = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    instructions: { type: "string" },
    access: { enum: [...ACCESS] },
    starts: { type: "boolean" },
    model,
    builtin: { type: "boolean" },
    hidden: { type: "boolean" },
  },
  required: ["id", "name", "instructions", "access", "starts", "builtin", "hidden"],
  additionalProperties: false,
} as const

const goalStep = {
  type: "object",
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    brief: { type: "string" },
    role: { type: "string" },
    after: { type: "array", items: { type: "string" } },
    review: { type: "boolean" },
    state: { enum: [...STEP_STATES] },
    attempts: { type: "number" },
    rounds: { type: "number" },
    taskID: { type: "string" },
    worker: { type: "string" },
    reviewer: { type: "string" },
    directory: { type: "string" },
    branch: { type: "string" },
    result: { type: "string" },
    reason: { type: "string" },
    ask: { type: "string" },
    theory: { type: "boolean" },
    verdict: { enum: [...THEORY_VERDICTS] },
    challenge: { type: "string" },
    files: { type: "array", items: { type: "string" } },
  },
  required: ["id", "title", "brief", "role", "after", "review", "state", "attempts", "rounds"],
  additionalProperties: false,
} as const

// A goal as the board shows it (see goals.ts).
const goal = {
  type: "object",
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    text: { type: "string" },
    kind: { enum: [...GOAL_KINDS] },
    recipe: { type: "string" },
    conclusion: { type: "object", properties: { theory: { type: "string" }, text: { type: "string" } }, required: ["text"], additionalProperties: false },
    status: { enum: [...GOAL_STATUSES] },
    coordinator: { type: "string" },
    taskID: { type: "string" },
    branch: { type: "string" },
    pr: { type: "string" },
    budget: { type: "number" },
    steps: { type: "array", items: goalStep },
    notes: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" }, at: { type: "number" }, agent: { type: "string" }, text: { type: "string" } },
        required: ["id", "at", "text"],
        additionalProperties: false,
      },
    },
    reason: { type: "string" },
    createdAt: { type: "number" },
    updatedAt: { type: "number" },
    spent: { type: "number" },
    unpriced: { type: "boolean" },
    names: { type: "object", additionalProperties: { type: "string" } },
  },
  required: ["id", "title", "text", "status", "steps", "notes", "createdAt", "updatedAt", "spent", "unpriced", "names"],
  additionalProperties: false,
} as const

export const TheBoard = Rpc.define({
  id: "the-board",
  methods: withRefusal({
    // `data` is left out when the caller already holds the version `have` names.
    spend: {
      input: { type: "object", properties: { have: { type: "string" } }, additionalProperties: false },
      output: { type: "object", properties: { hash: { type: "string" }, data: spend }, required: ["hash"], additionalProperties: false },
    },
    // The options a person changes on the board, for the whole installation.
    settings: {
      input: none,
      output: {
        type: "object",
        properties: { capacity: { type: "number" }, heavyCost: { type: "number" }, stuckMinutes: { type: "number" }, maxAgents: { type: "number" }, reviewRequest: { type: "string" }, madeWith: { type: "boolean" }, autoUpdate: { type: "boolean" }, autoResume: { type: "boolean" } },
        required: ["capacity", "heavyCost", "stuckMinutes", "reviewRequest"],
        additionalProperties: false,
      },
    },
    saveSettings: {
      input: { type: "object", properties: { capacity: { type: "number" }, stuckMinutes: { type: "number" }, maxAgents: { type: "number" }, reviewRequest: { type: "string" }, madeWith: { type: "boolean" }, autoUpdate: { type: "boolean" }, autoResume: { type: "boolean" } }, additionalProperties: false },
      output: none,
    },
    // "Update when idle" (see update.ts). `current`: there was nothing newer.
    update: {
      input: none,
      output: { type: "object", properties: { current: { type: "boolean" } }, required: ["current"], additionalProperties: false },
    },
    // The saved tasks, one list for the whole installation.
    templates: {
      input: none,
      output: { type: "object", properties: { templates: { type: "array", items: template } }, required: ["templates"], additionalProperties: false },
    },
    saveTemplate: {
      input: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, task: { type: "string" } }, required: ["name", "task"], additionalProperties: false },
      output: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    },
    removeTemplate: { input: idOnly, output: none },
    hideTemplate: {
      input: { type: "object", properties: { id: { type: "string" }, hidden: { type: "boolean" } }, required: ["id", "hidden"], additionalProperties: false },
      output: none,
    },
    // The human's standing wishes: those for every project, and this project's own.
    wishes: {
      input: none,
      output: {
        type: "object",
        properties: { wishes: { type: "array", items: { type: "object", properties: { id: { type: "string" }, text: { type: "string" }, project: { type: "boolean" } }, required: ["id", "text", "project"], additionalProperties: false } } },
        required: ["wishes"],
        additionalProperties: false,
      },
    },
    saveWish: {
      input: { type: "object", properties: { id: { type: "string" }, text: { type: "string" }, project: { type: "boolean" } }, required: ["text", "project"], additionalProperties: false },
      output: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    },
    removeWish: { input: idOnly, output: none },
    // The roles an agent can be started with, one list for the whole installation.
    roles: {
      input: none,
      // `folder` is where an agent started from the panel begins.
      output: { type: "object", properties: { roles: { type: "array", items: role }, folder: { type: "string" } }, required: ["roles"], additionalProperties: false },
    },
    saveRole: {
      input: {
        type: "object",
        properties: { id: { type: "string" }, name: { type: "string" }, instructions: { type: "string" }, access: { enum: [...ACCESS] }, starts: { type: "boolean" }, model },
        required: ["name", "instructions", "access", "starts"],
        additionalProperties: false,
      },
      output: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    },
    removeRole: { input: idOnly, output: none },
    hideRole: {
      input: { type: "object", properties: { id: { type: "string" }, hidden: { type: "boolean" } }, required: ["id", "hidden"], additionalProperties: false },
      output: none,
    },
    list: { input: none, output: snapshot },
    // The board in pieces: only the wanted ones the caller does not already hold, by hash (see sync.ts).
    sync: { input: syncInput, output: syncOutput },
    remove: {
      input: {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"],
        additionalProperties: false,
      },
      output: none,
    },
    answer: {
      input: {
        type: "object",
        properties: { id: { type: "string" }, answer: { type: "string" } },
        required: ["id", "answer"],
        additionalProperties: false,
      },
      output: none,
    },
    dismiss: { input: idOnly, output: none },
    accounts: { input: none, output: accountList },
    // Verifies the token with the host first, then saves the account under the login the host reports.
    addAccount: {
      input: {
        type: "object",
        // `host` is host[:port][/sub-path] (a sub-path for Gitea and Forgejo); `http` allows sending the token over plain http.
        properties: { kind: { enum: kinds }, host: { type: "string" }, token: { type: "string" }, http: { type: "boolean" }, sshHost: { type: "string" } },
        required: ["kind", "host", "token"],
        additionalProperties: false,
      },
      output: { type: "object", properties: { id: { type: "string" }, login: { type: "string" } }, required: ["id", "login"], additionalProperties: false },
    },
    // For the project switcher: which account each project would sign in with. Only logins and host names, never a token.
    projectAccounts: {
      input: {
        type: "object",
        properties: { projects: { type: "array", maxItems: 200, items: { type: "object", properties: { id: { type: "string" }, directory: { type: "string" } }, required: ["id", "directory"], additionalProperties: false } } },
        required: ["projects"],
        additionalProperties: false,
      },
      output: { type: "object", properties: { rows: { type: "array", items: projectAccountRow } }, required: ["rows"], additionalProperties: false },
    },
    // The host name of the SSH remotes of the account's instance, when it differs from its web address. "" forgets it.
    setSshHost: {
      input: { type: "object", properties: { id: { type: "string" }, sshHost: { type: "string" } }, required: ["id", "sshHost"], additionalProperties: false },
      output: none,
    },
    removeAccount: { input: accountId, output: none },
    setDefaultAccount: { input: accountId, output: none },
    // This project uses the account on its host. An empty id goes back to the host's default; `host` says which one then.
    pinAccount: {
      input: { type: "object", properties: { id: { type: "string" }, host: { type: "string" } }, required: ["id"], additionalProperties: false },
      output: none,
    },
    // The token an installed gh or glab holds for a host, only as a yes or no: whether there is one to import.
    importable: {
      input: { type: "object", properties: { kind: { enum: kinds }, host: { type: "string" } }, required: ["kind", "host"], additionalProperties: false },
      output: { type: "object", properties: { available: { type: "boolean" } }, required: ["available"], additionalProperties: false },
    },
    importAccount: {
      input: { type: "object", properties: { kind: { enum: kinds }, host: { type: "string" }, http: { type: "boolean" } }, required: ["kind", "host"], additionalProperties: false },
      output: { type: "object", properties: { id: { type: "string" }, login: { type: "string" } }, required: ["id", "login"], additionalProperties: false },
    },
    // A command's output: from `offset` on, or its end when no offset is given. `next` is the offset to ask for afterwards.
    jobLog: {
      input: { type: "object", properties: { id: { type: "string" }, offset: { type: "number" } }, required: ["id"], additionalProperties: false },
      output: {
        type: "object",
        // `command` is left out for a finished command the queue no longer has the line of.
        properties: { text: { type: "string" }, next: { type: "number" }, skipped: { type: "boolean" }, state: { enum: ["queued", "running", "finished"] }, exitCode: { type: ["number", "null"] }, command: { type: "string" } },
        required: ["text", "next", "skipped", "state", "exitCode"],
        additionalProperties: false,
      },
    },
    cancelJob: { input: idOnly, output: none },
    // Queues a finished command once more, as it was. The id is the new job's.
    rerunJob: { input: idOnly, output: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false } },
    // What each of these sessions waits for, for the pill above its chat. One that is no agent of the board is left out.
    waits: {
      input: { type: "object", properties: { sessionIDs: { type: "array", items: { type: "string" }, maxItems: 20 } }, required: ["sessionIDs"], additionalProperties: false },
      output: { type: "object", properties: { waits: { type: "object", additionalProperties: { type: "array", items: waiting } }, turns: { type: "array", items: { type: "string" } } }, required: ["waits", "turns"], additionalProperties: false },
    },
    // The activity feed, newest first. `items` is left out when `have` is the hash of what there is.
    activity: {
      input: { type: "object", properties: { have: { type: "string" } }, additionalProperties: false },
      output: { type: "object", properties: { hash: { type: "string" }, items: { type: "array", items: activityItem } }, required: ["hash"], additionalProperties: false },
    },
    // What the human does to an agent from the board. They reach only this project's agents.
    messageAgent: {
      input: { type: "object", properties: { sessionID: { type: "string" }, text: { type: "string" } }, required: ["sessionID", "text"], additionalProperties: false },
      output: none,
    },
    // Without `role` the agent is shown without one again.
    labelAgent: {
      input: { type: "object", properties: { sessionID: { type: "string" }, role: { type: "string" } }, required: ["sessionID"], additionalProperties: false },
      output: none,
    },
    stopAgent: {
      input: { type: "object", properties: { sessionID: { type: "string" } }, required: ["sessionID"], additionalProperties: false },
      output: none,
    },
    // For one that an error stopped: continued at once, or left stopped. `sessionID` may be a subagent's.
    resumeAgent: {
      input: { type: "object", properties: { sessionID: { type: "string" }, action: { enum: ["now", "stop"] } }, required: ["sessionID", "action"], additionalProperties: false },
      output: none,
    },
    // Archives the agent's session in OpenCode.
    archiveAgent: {
      input: { type: "object", properties: { sessionID: { type: "string" } }, required: ["sessionID"], additionalProperties: false },
      output: none,
    },
    startAgent: {
      input: { type: "object", properties: { task: { type: "string" }, directory: { type: "string" }, role: { type: "string" } }, required: ["task"], additionalProperties: false },
      output: { type: "object", properties: { sessionID: { type: "string" }, name: { type: "string" } }, required: ["sessionID", "name"], additionalProperties: false },
    },
    // "Restart when idle", its cancel, and restarting at once. Only the board's view calls it.
    restart: {
      input: { type: "object", properties: { action: { enum: ["idle", "cancel", "now"] } }, required: ["action"], additionalProperties: false },
      output: none,
    },
    archive: { input: idOnly, output: none },
    unarchive: { input: idOnly, output: none },
    // With `id` it changes what is given of that task (`parent` "" makes it top-level). Without, it makes a new one, which needs a title.
    saveTask: {
      input: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, status: { enum: [...TASK_STATUS_IDS] }, note: { type: "string" }, parent: { type: "string" } }, additionalProperties: false },
      output: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    },
    deleteTask: { input: idOnly, output: none },
    // Goals. All but `goals` are a person's: no agent has a tool for them, and the guard keeps the shell from calling them.
    goals: {
      input: none,
      output: { type: "object", properties: { goals: { type: "array", items: goal } }, required: ["goals"], additionalProperties: false },
    },
    startGoal: {
      input: { type: "object", properties: { text: { type: "string" }, title: { type: "string" }, budget: { type: "number" }, kind: { enum: [...GOAL_KINDS] } }, required: ["text"], additionalProperties: false },
      output: { type: "object", properties: { id: { type: "string" }, name: { type: "string" } }, required: ["id", "name"], additionalProperties: false },
    },
    approveGoal: { input: idOnly, output: none },
    changeGoal: {
      input: { type: "object", properties: { id: { type: "string" }, text: { type: "string" } }, required: ["id", "text"], additionalProperties: false },
      output: none,
    },
    pauseGoal: {
      input: { type: "object", properties: { id: { type: "string" }, paused: { type: "boolean" } }, required: ["id", "paused"], additionalProperties: false },
      output: none,
    },
    limitGoal: {
      input: { type: "object", properties: { id: { type: "string" }, budget: { type: "number" } }, required: ["id"], additionalProperties: false },
      output: none,
    },
    cancelGoal: { input: idOnly, output: none },
    openGoalPr: { input: idOnly, output: { type: "object", properties: { url: { type: "string" } }, required: ["url"], additionalProperties: false } },
    decideStep: {
      input: { type: "object", properties: { id: { type: "string" }, step: { type: "string" }, decision: { enum: ["accept", "again", "stop"] } }, required: ["id", "step", "decision"], additionalProperties: false },
      output: none,
    },
    clear: {
      input: none,
      output: {
        type: "object",
        properties: { prs: { type: "number" }, tasks: { type: "number" }, questions: { type: "number" } },
        required: ["prs", "tasks", "questions"],
        additionalProperties: false,
      },
    },
    btw: {
      input: {
        type: "object",
        properties: { id: { type: "string" }, text: { type: "string" } },
        required: ["id", "text"],
        additionalProperties: false,
      },
      output: none,
    },
    ...reviewMethods,
    ...issueMethods,
    ...changesMethods,
    ...ruleMethods,
    ...automationMethods,
    ...projectsMethods,
  }),
  events: {
    updated: { schema: none },
  },
})
