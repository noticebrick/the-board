import type { PrRef } from "./github.js"
import type { Item } from "./pr-watcher.js"

/** Whose words on a pull request an agent may act on: those who can write to the repository, and the reviewers the board asks. */

const KEPT_MS = 10 * 60_000
/** A host that did not tell is asked again sooner. */
const UNTOLD_MS = 60_000

const mentioned = (text: string) => new Set([...text.matchAll(/(?:^|\s)@([\w-]+)/g)].map((match) => match[1]!.toLowerCase()))

export function createOutsiders({ mayWrite, request, now = Date.now }: {
  mayWrite: (ref: PrRef, login: string) => Promise<boolean>
  /** The comment the board asks for a review with. */
  request: () => string
  now?: () => number
}) {
  const kept = new Map<string, { until: number; writer: Promise<boolean | undefined> }>()

  const writes = (ref: PrRef, login: string) => {
    const key = `${ref.host}/${ref.owner}/${ref.repo}/${login.toLowerCase()}`
    const found = kept.get(key)
    if (found && found.until > now()) return found.writer
    const entry = { until: now() + KEPT_MS, writer: Promise.resolve().then(() => mayWrite(ref, login)).catch(() => undefined) as Promise<boolean | undefined> }
    kept.set(key, entry)
    void entry.writer.then((writer) => void (writer === undefined && (entry.until = now() + UNTOLD_MS)))
    return entry.writer
  }

  /** Why the author's words are information only, or undefined for one an agent may act on. */
  return async (ref: PrRef, { author, bot }: Pick<Item, "author" | "bot">): Promise<Item["outsider"]> => {
    const name = author.toLowerCase().replace(/\[bot\]$/, "")
    const asked = mentioned(request())
    // Claude answers "@claude review" as its app, or as GitHub Actions where the repository runs it as a workflow.
    if (ref.kind === "github" && bot) return name === "claude" || name === "github-actions" || asked.has(name) ? undefined : "bot"
    // An account the human wrote into the request is known by its name. "claude" is not: anyone may register it on another host.
    if (name !== "claude" && asked.has(name)) return undefined
    if (author === "unknown") return "unknown"
    const writer = await writes(ref, author)
    return writer ? undefined : writer === false ? "no" : "unknown"
  }
}
