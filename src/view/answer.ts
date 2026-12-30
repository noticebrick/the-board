/**
 * The answer as the agent reads it: one picked label as it is, several as a list, and the human's own text after a blank
 * line. Nothing picked gives the text alone.
 */
export function formatAnswer(labels: string[], text = ""): string {
  const own = text.trim()
  const picked = labels.length > 1 ? labels.map((label) => `- ${label}`).join("\n") : (labels[0] ?? "")
  return [picked, own].filter(Boolean).join("\n\n")
}
