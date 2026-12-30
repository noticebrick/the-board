/** How many lines of a command's output the board keeps on screen. */
export const LOG_LINES = 500

// Color and cursor sequences (CSI), window titles and links (OSC), and the short two-character escapes.
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g

/**
 * A command's raw output as lines to read: without colors, with a progress line that was drawn over itself shown once as it
 * ended, and only the last lines of a long one.
 */
export function readableLog(raw: string, max = LOG_LINES): string {
  const lines = raw
    .replace(ESCAPES, "")
    .replace(/\r+\n/g, "\n")
    .split("\n")
    .map((line) => line.split("\r").findLast((part) => part !== "") ?? "")
  return lines.slice(-max - (lines.at(-1) === "" ? 1 : 0)).join("\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
}
