const MAX_CHARS = 140

/** The lines of a message, without those inside its code blocks. */
function prose(message: string) {
  const lines: string[] = []
  let fence = ""
  for (const line of message.split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (mark?.startsWith(fence) && line.trim() === mark) fence = ""
    } else if (mark) fence = mark
    else lines.push(line)
  }
  return lines
}

/**
 * What a message of the board is about, for the line the chat shows for it: its headings, and for a command or a question which
 * one it was and how it ended. `failed` when a command in it did not end well.
 */
export function describeMessage(message: string) {
  const parts: string[] = []
  let command: string | undefined
  let status = false
  let failed = false
  for (const line of prose(message)) {
    const heading = /^# (.+)$/.exec(line)?.[1]?.trim()
    const asked = /^Your (?:board_ask question|question|queued command|run_queued command) "(.+)" .*?(answered|dismissed|dropped|finished)/.exec(line)
    if (heading) {
      parts.push(heading)
      command = undefined
      status = false
    } else if (asked && parts.length) {
      parts[parts.length - 1] = asked[2] === "finished" ? asked[1]! : `${asked[1]} (${asked[2]})`
      command = asked[2] === "finished" ? asked[1] : undefined
    } else if (command && line.trim() === "## Status") status = true
    else if (command && status && line.trim() && !line.startsWith(">")) {
      if (!/^(OK|CANCELLED)\b/.test(line)) failed = true
      parts[parts.length - 1] = `${command}: ${line.replace(/ \(queued .*$/, "").trim()}`
      command = undefined
    }
  }
  const text = `The board: ${[...new Set(parts)].join(", ") || "message"}`
  return { label: text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 1)}…` : text, failed }
}
