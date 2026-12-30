import { MAX_BRIEF_CHARS, MAX_STEPS, MAX_TITLE_CHARS, type PlanStep } from "../goal-engine.js"
import { MAX_NOTE_CHARS, MAX_NOTES, type GoalCommands } from "../goal-commands.js"
import { text, type Editor, type Services } from "./context.js"

const nothing = { type: "object" as const, properties: {}, additionalProperties: false }

export function registerGoalTools(editor: Editor, { roles }: Pick<Services, "roles">, goals: GoalCommands) {
  const roleNames = roles
    .list()
    .filter((role) => !role.hidden)
    .map((role) => role.name)
    .join(", ")

  editor.add({
    name: "goal_plan",
    options: { codemode: false },
    description: [
      "For the coordinator of a goal: hand in the plan, or a change of it. The human approves it on the board, and the board then starts an agent for each step,",
      "has the work reviewed and merges it into the goal's branch. List every step of the plan; steps that have started stay as they are, so leave them out or list them unchanged.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          maxItems: MAX_STEPS,
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: 'Short id, such as "parser".' },
              title: { type: "string", description: `What the step is, in a few words (at most ${MAX_TITLE_CHARS} characters).` },
              brief: { type: "string", description: `What its agent must do, written to stand alone (at most ${MAX_BRIEF_CHARS} characters).` },
              role: { type: "string", description: `Name of the role that does it: ${roleNames}.` },
              after: { type: "array", items: { type: "string" }, description: "Ids of the steps that must be done first. Steps without one run at the same time." },
              review: { type: "boolean", description: "Whether a Reviewer checks it. Default true for a role that edits." },
            },
            required: ["id", "title", "brief", "role"],
            additionalProperties: false,
          },
        },
      },
      required: ["steps"],
      additionalProperties: false,
    },
    execute: async (input, context) => text(await goals.plan(context.sessionID, (input as { steps: PlanStep[] }).steps)),
  })

  editor.add({
    name: "goal_status",
    options: { codemode: false },
    description: "For an agent of a goal: show the goal, its steps with who works on them and how they stand, what was spent and its notes. The board tells you what needs you, so do not call it to wait.",
    input: nothing,
    execute: async (_, context) => text(await goals.status(context.sessionID)),
  })

  editor.add({
    name: "goal_retry",
    options: { codemode: false },
    description: "For the coordinator of a goal: what happens with a step that failed. The same agent tries again, or a new one, with another role or a changed brief if you give one; `cancel` drops the step.",
    input: {
      type: "object",
      properties: {
        step: { type: "string", description: "Id of the step." },
        agent: { enum: ["same", "new"], description: "Default: the same agent, when its session is there." },
        role: { type: "string", description: "Another role for the step. It takes a new agent." },
        brief: { type: "string", description: "The brief as it should now read." },
        cancel: { type: "boolean", description: "Drop the step." },
      },
      required: ["step"],
      additionalProperties: false,
    },
    execute: async (input, context) => text(await goals.retry(context.sessionID, input as Parameters<GoalCommands["retry"]>[1])),
  })

  editor.add({
    name: "goal_report",
    options: { codemode: false },
    description: "For the worker of a step of a goal: hand in your work. It ends your step: commit first, then call this and end your turn.",
    input: {
      type: "object",
      properties: { result: { type: "string", description: "What you changed, how you checked it and what is left." } },
      required: ["result"],
      additionalProperties: false,
    },
    execute: async (input, context) => text(await goals.report(context.sessionID, (input as { result: string }).result)),
  })

  editor.add({
    name: "goal_verdict",
    options: { codemode: false },
    description: "For the reviewer of a step of a goal: give the result of your review, then end your turn.",
    input: {
      type: "object",
      properties: {
        verdict: { enum: ["pass", "changes"] },
        findings: { type: "string", description: "With `changes`: each problem, the file and line, what happens and how to see it." },
      },
      required: ["verdict"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { verdict: string; findings?: string }
      return text(await goals.verdict(context.sessionID, args.verdict, args.findings))
    },
  })

  editor.add({
    name: "goal_note",
    options: { codemode: false },
    description: `For an agent of a goal: save a finding or a decision that others of the goal need, at most ${MAX_NOTE_CHARS} characters. A goal holds ${MAX_NOTES}.`,
    input: {
      type: "object",
      properties: { note: { type: "string" } },
      required: ["note"],
      additionalProperties: false,
    },
    execute: async (input, context) => text(await goals.note(context.sessionID, (input as { note: string }).note)),
  })
}
