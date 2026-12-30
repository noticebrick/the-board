/** A file's patch with the header that a host or OpenCode leaves out, which the app's diff needs to name the file. */
export function wholePatch(file: { path: string; oldPath?: string; status: string }, patch: string): string {
  const body = patch.endsWith("\n") ? patch : `${patch}\n`
  if (/^(diff --git|--- )/.test(body)) return body
  const before = file.oldPath ?? file.path
  return `diff --git a/${before} b/${file.path}\n--- ${file.status === "added" ? "/dev/null" : `a/${before}`}\n+++ ${file.status === "removed" ? "/dev/null" : `b/${file.path}`}\n${body}`
}

export type CodeLine = { old?: number; new?: number; text: string }

/** The lines of a patch with their numbers before and after the change. */
export function codeLines(patch: string): CodeLine[] {
  const lines: CodeLine[] = []
  let before = 0
  let after = 0
  let left = 0
  let right = 0
  for (const line of patch.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (hunk) {
      before = Number(hunk[1])
      left = Number(hunk[2] ?? 1)
      after = Number(hunk[3])
      right = Number(hunk[4] ?? 1)
      continue
    }
    // Outside a hunk are the headers, whose lines start like removed and added ones.
    if (left <= 0 && right <= 0) continue
    const sign = line[0]
    if (sign === "\\") continue
    const text = line.slice(1)
    if (sign === "-") lines.push({ old: before++, text }), left--
    else if (sign === "+") lines.push({ new: after++, text }), right--
    else lines.push({ old: before++, new: after++, text }), left--, right--
  }
  return lines
}
