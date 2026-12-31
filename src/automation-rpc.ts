// The schemas of what the board does with pull requests by itself, spread into TheBoard in rpc.ts. They are a person's: there is
// no agent tool for them, and guard.ts refuses a command that changes them.

const none = { type: "object", additionalProperties: false } as const

const settings = {
  review: { type: "boolean" },
  post: { type: "boolean" },
  fix: { type: "boolean" },
  rounds: { type: "number" },
  merge: { type: "boolean" },
  mergeWithoutCI: { type: "boolean" },
  perDay: { type: "number" },
} as const

export const automationMethods = {
  automation: {
    input: none,
    output: {
      type: "object",
      properties: {
        ...settings,
        repository: { type: "string" },
        problem: { type: "string" },
        /** The last pull request left alone, and why. */
        passed: { type: "string" },
        /** The day's starts are used up. */
        spent: { type: "boolean" },
        /** The checks that later pull requests are merged without. */
        unwaited: { type: "array", items: { type: "object", properties: { base: { type: "string" }, check: { type: "string" } }, required: ["base", "check"], additionalProperties: false } },
      },
      required: ["review", "post", "fix", "rounds", "merge", "mergeWithoutCI", "perDay", "spent"],
      additionalProperties: false,
    },
  },
  saveAutomation: { input: { type: "object", properties: settings, additionalProperties: false }, output: none },
  /** Keeps the board from merging one pull request by itself, or lets it again. */
  holdPr: { input: { type: "object", properties: { url: { type: "string" }, held: { type: "boolean" } }, required: ["url", "held"], additionalProperties: false }, output: none },
  /** Lets the board's merge of one commit do without a check that has not reported. */
  skipCheck: { input: { type: "object", properties: { url: { type: "string" }, check: { type: "string" } }, required: ["url", "check"], additionalProperties: false }, output: none },
  /** Waits again for a check that later pull requests were merged without. */
  waitForCheck: { input: { type: "object", properties: { base: { type: "string" }, check: { type: "string" } }, required: ["base", "check"], additionalProperties: false }, output: none },
} as const
