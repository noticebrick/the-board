const MAX_CHARS = 140
/** The longest answer a phone shows next to "The board: ". That line does not wrap, and cannot be opened. */
const MAX_ANSWER = 30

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

const ANSWERED = /^# Question Answered\n\nYour board_ask question "(.+)" was answered by the human\.\n\n## Answer\n\n(.+)\n\nContinue from here; do not ask again\.$/
const DISMISSED = /^# Question Dismissed\n\nYour board_ask question "(.+)" was dismissed by the human without an answer\. .+$/

/** About how many letters' room a text takes: Chinese, Japanese and Korean characters and the widest letters count for two. */
const room = (text: string) => [...text].reduce((sum, char) => sum + (/[^\u0000-\u2fff]|[WM@%]/.test(char) ? 2 : /[A-Z]/.test(char) ? 1.5 : 1), 0)

/** The line for a message that is only the answer to a question, when a phone shows all of the answer. The question may be cut off. */
function answerLabel(message: string) {
  const answered = ANSWERED.exec(message.trim())
  const dismissed = DISMISSED.exec(message.trim())
  if (dismissed) return `The board: dismissed "${dismissed[1]}"`
  if (answered && room(answered[2]!) <= MAX_ANSWER) return `The board: ${answered[2]} (answer to "${answered[1]}")`
}

/**
 * What a message of the board is about, for the line the chat shows for it: its headings, and for a command or a question which
 * one it was and how it ended. `failed` when a command in it did not end well, `whole` when
 * the line says all there is to read.
 */
export function describeMessage(message: string) {
  const answer = answerLabel(message)
  if (answer) return { label: answer, failed: false, whole: true }
  const parts: string[] = []
  let command: string | undefined
  let status = false
  let failed = false
  for (const line of prose(message)) {
    const heading = /^# (.+)$/.exec(line)?.[1]?.trim()
    const asked = /^Your (?:board_ask question|question|queued command|(?:board_)?run_queued command) "(.+)" .*?(answered|dismissed|dropped|finished)/.exec(line)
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
  return { label: text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 1)}…` : text, failed, whole: false }
}
