export type LineKind = "added" | "removed" | "hunk" | "context"

/** Text from a host, safe to draw: tabs as spaces, and no control characters that a terminal would act on. */
export const printable = (text: string) => text.replace(/\t/g, "    ").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "")

const kindOf = (line: string): LineKind => (line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "context")

/** A patch as runs of lines of one kind, so a long new file is one piece of text and not thousands. */
export function diffRuns(patch: string): { kind: LineKind; text: string }[] {
  const runs: { kind: LineKind; lines: string[] }[] = []
  for (const line of printable(patch.replace(/\n$/, "")).split("\n")) {
    const kind = kindOf(line)
    const last = runs.at(-1)
    if (last?.kind === kind) last.lines.push(line)
    else runs.push({ kind, lines: [line] })
  }
  return runs.map((run) => ({ kind: run.kind, text: run.lines.join("\n") }))
}
