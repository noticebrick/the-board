/** Comments on an agent's changes: what the panel collects and the server sends. */
import { codeLines } from "./patch.js"

export const MAX_COMMENTS = 50
export const MAX_COMMENT_CHARS = 4000
export const MAX_QUOTE_CHARS = 2000

/** `side` "old" counts the lines before the change, which is how a removed line is named. Without `line` it is about the whole file. */
export type Comment = { file: string; line?: number; endLine?: number; side?: "old" | "new"; quote?: string; text: string }

/** What a line field holds: a line or a range such as "12-18". Empty is the whole file, and undefined is neither. */
export function parseLines(typed: string): { line?: number; endLine?: number } | undefined {
  if (!typed.trim()) return {}
  const found = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(typed)
  const line = Number(found?.[1])
  const endLine = Number(found?.[2] ?? line)
  if (!found || line < 1 || endLine < line) return undefined
  return { line, ...(endLine > line ? { endLine } : {}) }
}

/** The code on those lines of a patch, or undefined when the patch does not show the first and the last of them. */
export function quoteLines(patch: string, side: "old" | "new", line: number, endLine = line): string | undefined {
  const found = codeLines(patch).filter((item) => item[side] !== undefined && item[side]! >= line && item[side]! <= endLine)
  if (found[0]?.[side] !== line || found.at(-1)?.[side] !== endLine) return undefined
  const quote = found.map((item) => item.text).join("\n")
  return quote.length > MAX_QUOTE_CHARS ? `${quote.slice(0, MAX_QUOTE_CHARS - 1)}\u2026` : quote
}

export function commentPlace({ line, endLine, side }: Comment) {
  if (!line) return ""
  const lines = endLine && endLine !== line ? `lines ${line}-${endLine}` : `line ${line}`
  return side === "old" ? `${lines} before the change` : lines
}

/** The comments as the one message the agent reads. */
export function formatComments(comments: Comment[]) {
  return [
    "# Comments on Your Changes",
    "The human read your changes and commented on them. Act on each comment, or say why not.",
    ...comments.map((comment) =>
      [
        `## ${[comment.file, commentPlace(comment)].filter(Boolean).join(", ")}`,
        // Indented, so that code with backticks of its own stays code.
        ...(comment.quote?.trim() ? [comment.quote.replace(/^/gm, "    ")] : []),
        comment.text.trim(),
      ].join("\n\n"),
    ),
  ].join("\n\n")
}
