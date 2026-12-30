import type { Review } from "../forge/review.js"

/** What the merge confirmation says about checks that have not passed, or undefined when all have. */
export function unpassed(checks: Review["checks"]): string | undefined {
  const counts = ([["fail", "failed"], ["pending", "pending"], ["approval", "waiting for approval"]] as const)
    .map(([state, word]) => ({ n: checks.filter((c) => c.state === state).length, word }))
    .filter((c) => c.n > 0)
  return counts.length ? counts.map(({ n, word }, i) => `${n} ${i === 0 ? (n === 1 ? "check " : "checks ") : ""}${word}`).join(", ") : undefined
}
