const MAX_CHARS = 100

/** What a message of the board is about, for the line the chat shows for it: its headings, without those inside code blocks. */
export function messageLabel(message: string) {
  const found: string[] = []
  let fence = ""
  for (const line of message.split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (mark?.startsWith(fence) && line.trim() === mark) fence = ""
    } else if (mark) fence = mark
    else {
      const heading = /^# (.+)$/.exec(line)?.[1]?.trim()
      if (heading && !found.includes(heading)) found.push(heading)
    }
  }
  const text = `The board: ${found.join(", ") || "message"}`
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 1)}…` : text
}
