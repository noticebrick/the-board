import type { Option } from "../questions.js"
import { cleanWish, MAX_WISH_CHARS, WISH_OPTIONS } from "../wishes.js"
import { text, type Editor, type Services } from "./context.js"

export function registerAskTool(editor: Editor, { questions, notify, names, owner, sessionInfo, wishes, wishScope }: Services) {
  editor.add({
    name: "board_ask",
    options: { codemode: false },
    description: [
      "Ask the human a question through the project's board inbox. It returns at once: the answer arrives later as a new message. Use this instead of",
      "asking in chat whenever you need a decision, approval or missing information, so the human sees every",
      "agent's questions in one place. The board shows `question` as the title of the card and `context` as its",
      "body: make `question` a short title (under 70 characters) and `context` a short description of one or two",
      "sentences saying what you need decided. Do not repeat the options in `context` and do not write long",
      "background there: the options are listed separately, and the human can ask you side questions before answering.",
      "Always give options, and mark exactly one of them `recommended: true`: the answer you would pick yourself.",
      "The human picks one option. Set `multiple: true` when several can be right at once (which of these to build, which files to include): then they can pick any number, and you may recommend more than one.",
      "Also set the PR's state to waiting_human with board_pr_status.",
      "To propose a standing wish, when the human keeps asking for the same way of working, pass it as `wish` and leave out `options`: the human decides, and only their yes adds it.",
      "After you call it, finish what you can without the answer and end your turn: when the human answers (or dismisses the question),",
      "the answer is sent to you as a new message, even after a server restart. Do not ask again and do not poll for it.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        question: { type: "string", description: "Short title of the question, shown as the card's border title. Under 70 characters." },
        context: {
          type: "string",
          description: "Short description shown as the card's body: one or two sentences. Do not include the options or long background.",
        },
        multiple: { type: "boolean", description: "The human may pick several options. Default false: one." },
        options: {
          type: "array",
          description:
            "Suggested answers. Exactly one must have recommended: true, or at least one with `multiple`. The human can also write their own.",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              description: { type: "string" },
              recommended: { type: "boolean", description: "Set on exactly one option: the one you recommend." },
            },
            required: ["label"],
            additionalProperties: false,
          },
        },
        branch: { type: "string", description: "Branch of the PR this question is about, if any." },
        wish: { type: "string", description: `A standing wish you propose: one line of at most ${MAX_WISH_CHARS} characters that every agent would be told from then on. The board gives the options.` },
      },
      required: ["question", "context"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { question: string; context: string; options?: Option[]; multiple?: boolean; branch?: string; wish?: string }
      const wish = args.wish === undefined ? undefined : cleanWish(args.wish)
      if (wish !== undefined && !wishes.room(wishScope)) throw new Error("The human's list of standing wishes is full.")
      const options = wish === undefined ? (args.options ?? []) : WISH_OPTIONS
      const multiple = wish === undefined && args.multiple === true
      const recommended = options.filter((o) => o.recommended).length
      if (multiple ? recommended < 1 : recommended !== 1)
        throw new Error(
          `board_ask needs ${multiple ? "at least" : "exactly"} one option with recommended: true, got ${recommended}. Call it again and mark ${multiple ? "the answers" : "the answer"} you would pick.`,
        )
      const { sessionID, subagent } = await owner(context.sessionID)
      const main = (await names.all())[sessionID] ?? (await sessionInfo(sessionID))?.title ?? null
      const question = await questions.ask({
        sessionID,
        agent: subagent && main ? `${main} (${subagent.title})` : main,
        subagent,
        branch: args.branch ?? null,
        question: args.question,
        context: args.context,
        options,
        ...(multiple ? { multiple: true } : {}),
        ...(wish === undefined ? {} : { wish }),
      })
      notify()
      if (subagent)
        return text(
          `Asked: ${question.question}\nYou are a subagent, so the answer goes to the main agent${main ? `, ${main}` : ""}, not to you. Finish what you can without it, and say in your reply what depends on the answer.`,
        )
      return text(
        `Asked: ${question.question}\nDo not wait here: continue with anything that does not depend on the answer, then end your turn. The answer arrives as a new message when the human replies.`,
      )
    },
  })
}
