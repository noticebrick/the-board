import { sameURL } from "./action-text.js"
import { parsePr, type Context } from "./forge.js"
import { mergeRequest, readDiff, readReview, type MergeMethod } from "./forge/review.js"
import type { PrWatchers } from "./pr-watchers.js"
import type { Entry } from "./store.js"
import type { SyncPr } from "./tools/sync.js"

export type ReviewDeps = {
  forge: Context
  entries: () => Promise<Entry[]>
  /** The repository of the project: its open pull requests can be read too, whoever opened them. */
  repository: () => Promise<{ host: string; path: string }>
  /** Asked for after a merge: the watchers and the sync are set up after the RPC is registered. */
  board: () => { watchers: Pick<PrWatchers, "refresh">; syncPr: SyncPr }
  notify: () => void
}

/**
 * What follows a merge, the person's or the board's own. The watcher sees it first, so the agent is told and the row leaves
 * as for any merge. The sync covers a row nobody watches.
 */
export async function merged(entry: Entry, { entries, board }: Pick<ReviewDeps, "entries" | "board">) {
  const { watchers, syncPr } = board()
  await watchers.refresh(entry.url).catch(() => undefined)
  if ((await entries()).some((e) => sameURL(e.url, entry.url))) await syncPr(entry.url, entry.sessionID ?? "", { optional: true })
}

export function reviewHandlers({ forge, entries, repository, board, notify }: ReviewDeps) {
  const onBoard = async (url: string) => {
    const clean = parsePr(url).url
    const entry = (await entries()).find((e) => sameURL(e.url, clean))
    if (!entry) throw new Error("That PR is not on this project's board.")
    return entry
  }

  const readable = async (url: string) => {
    const ref = parsePr(url)
    if ((await entries()).some((e) => sameURL(e.url, ref.url))) return ref.url
    const own = await repository()
    if (ref.host.toLowerCase() !== own.host.toLowerCase() || `${ref.owner}/${ref.repo}`.toLowerCase() !== own.path.toLowerCase()) throw new Error("That PR is not on this project's board.")
    return ref.url
  }

  return {
    prReview: async (input: unknown) => readReview(forge, await readable((input as { url: string }).url)),
    prDiff: async (input: unknown) => {
      const { url, path, head } = input as { url: string; path: string; head: string }
      return readDiff(forge, await readable(url), path, head)
    },
    mergePr: async (input: unknown) => {
      const { url, sha, method } = input as { url: string; sha: string; method: MergeMethod }
      const entry = await onBoard(url)
      await mergeRequest(forge, entry.url, { sha, method })
      // The merge happened: a board that could not be refreshed now is caught up by the watcher.
      await merged(entry, { entries, board }).catch(() => undefined)
      notify()
      return {}
    },
  }
}
