import type { ActivityItem } from "./activity.js"

/**
 * Loads the feed with the `activity` call, which sends the items only when they differ from the version the caller
 * names. `where` says which project the answer is for.
 */
export function activityLoader(call: (input: { have?: string }) => Promise<{ hash: string; items?: ActivityItem[] }>, where: () => string) {
  const kept = new Map<string, { hash: string; items: ActivityItem[] }>()
  return async () => {
    const at = where()
    const held = kept.get(at)
    const answer = await call(held ? { have: held.hash } : {})
    if (!answer.items && held) return held.items
    const items = answer.items ?? []
    kept.set(at, { hash: answer.hash, items })
    return items
  }
}
