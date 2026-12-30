import type { UpdateState } from "./update.js"

// Apart from update.ts, which the panel and the web board cannot load.

/** Where a newer version of the board stands. */
export function updateWords({ version, wanted, auto }: UpdateState) {
  if (!version) return undefined
  if (version.checks === "failed") return "Its checks failed"
  if (version.checks === "pending") return wanted ? "Updates once its checks pass and OpenCode is idle" : "Its checks are running"
  const checks = version.checks === "passed" ? "Checks passed" : "Checks not read"
  return auto ? `${checks} · updates when OpenCode is idle` : checks
}
