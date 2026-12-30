import { AsyncLocalStorage } from "node:async_hooks"

/**
 * The last line of everything an agent writes on a git host through the board. The host fronts add it (see forge.ts), so
 * no tool can leave it out: a tool call runs inside `writing`, and what a person typed on the board is written outside it.
 */

const LINE = "Generated with [OpenCode](https://opencode.ai) and [The Board](https://github.com/noticebrick/the-board)"

export type Writer = {
  /** The setting "Say it was made with OpenCode and The Board". */
  on: () => boolean
  model: () => Promise<string | undefined>
  /** The issue the agent was started to implement, which its pull request closes. */
  closes?: () => Promise<number | undefined>
}

export const writing = new AsyncLocalStorage<Writer>()

const FOOTER = /(?:\n[ \t]*---[ \t]*)?\n?[ \t]*(?:<sub>)?Generated with \[OpenCode\]\(https:\/\/opencode\.ai\) and \[The Board\]\([^)\n]*\)[^\n]*/g

export const unsigned = (body: string) => body.replace(FOOTER, "").trimEnd()

export const madeByBoard = (body: string) => body.search(FOOTER) >= 0

/** `body` with the line at its end, once. */
export function signed(body: string, model?: string): string {
  const text = unsigned(body)
  const line = `<sub>${LINE}${model ? `, model ${model.replace(/[^\w./:@-]/g, "")}` : ""}</sub>`
  return text ? `${text}\n\n---\n${line}` : line
}

/** The board's account may write to the repository, so an agent's comment must not start with `/board`, which asks for work. */
export const noCommand = (body: string) => body.replace(/^(\s*)\/(?=board\b)/i, "$1\u200b/")

/** What an agent writes: signed inside its tool call, and as given anywhere else. */
export async function authored(body: string): Promise<string> {
  const writer = writing.getStore()
  if (!writer) return body
  const said = noCommand(body)
  // A request for a review has to start the comment, and stays short.
  if (!writer.on() || !said.trim() || /^\s*@claude review/i.test(said)) return said
  return signed(said, await writer.model())
}

/** A pull request's description also closes the issue its agent implements. */
export async function authoredRequest(body: string): Promise<string> {
  const issue = await writing.getStore()?.closes?.()
  const closes = issue !== undefined && !new RegExp(`\\b(close[sd]?|fix(e[sd])?|resolve[sd]?):?\\s+#${issue}\\b`, "i").test(body)
  return authored(closes ? `${unsigned(body)}\n\nCloses #${issue}` : body)
}
