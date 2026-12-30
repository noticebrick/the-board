// The schemas of what the board does with pull requests by itself, spread into TheBoard in rpc.ts. They are a person's: there is
// no agent tool for them, and guard.ts refuses a command that changes them.

const none = { type: "object", additionalProperties: false } as const

const settings = {
  review: { type: "boolean" },
  post: { type: "boolean" },
  fix: { type: "boolean" },
  rounds: { type: "number" },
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
      },
      required: ["review", "post", "fix", "rounds", "perDay", "spent"],
      additionalProperties: false,
    },
  },
  saveAutomation: { input: { type: "object", properties: settings, additionalProperties: false }, output: none },
} as const
