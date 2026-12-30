/** The answer an agent gets: one picked label as it is, several as a list, and what was typed on its own after a blank line. */
export function formatAnswer(labels: string[], text: string): string {
  const picked = labels.length > 1 ? labels.map((label) => `- ${label}`).join("\n") : (labels[0] ?? "")
  return [picked, text.trim()].filter(Boolean).join("\n\n")
}
