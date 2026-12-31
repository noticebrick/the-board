import { oneLine } from "../activity.js"

/** The most issues or pull requests of one call. */
export const MAX_READ = 30
/** How many are read from the host at once. */
const AT_ONCE = 5
/** The most text of one answer: OpenCode cuts a longer one itself, wherever that falls. */
export const MAX_ANSWER = 40_000

/** The most characters each text may have for all to fit in `total`: what short ones leave over goes to the long ones. */
export function share(lengths: number[], total = MAX_ANSWER) {
  let left = total
  for (const [index, length] of lengths.toSorted((a, b) => a - b).entries()) {
    const each = Math.floor(left / (lengths.length - index))
    if (length > each) return each
    left -= length
  }
  return Infinity
}

/** Those a call names, each once, in the order given. `key` is the name of the list in the tool's input. */
export function named<T>(list: T[] | undefined, one: T | undefined, key: string) {
  const all = [...new Set([...(list ?? []), ...(one === undefined ? [] : [one])])]
  if (!all.length) throw new Error(`Pass \`${key}\`.`)
  if (all.length > MAX_READ) throw new Error(`${all.length} are too many for one call: pass at most ${MAX_READ}.`)
  return all
}

/** Reads each, some at a time. One that fails does not lose the others; when none could be read, it throws. */
export async function readEach<T, R>(all: T[], read: (item: T) => Promise<R>, label: (item: T) => string) {
  const done: { item: T; value: R }[] = []
  const failed: string[] = []
  for (let at = 0; at < all.length; at += AT_ONCE) {
    const group = all.slice(at, at + AT_ONCE)
    for (const [index, result] of (await Promise.allSettled(group.map(async (item) => read(item)))).entries()) {
      if (result.status === "fulfilled") done.push({ item: group[index]!, value: result.value })
      else if (all.length === 1) throw result.reason
      else failed.push(`${label(group[index]!)} could not be read: ${oneLine(result.reason instanceof Error ? result.reason.message : String(result.reason), 300)}`)
    }
  }
  if (!done.length) throw new Error(failed.join("\n"))
  return { done, failed }
}

/** Does each in turn, as the order can matter. One that fails is named with the others that went through, so that nobody repeats those. */
export async function doEach<T>(all: T[], run: (item: T) => Promise<string>, label: (item: T) => string) {
  const lines: string[] = []
  let failed = 0
  for (const item of all)
    try {
      lines.push(await run(item))
    } catch (error) {
      if (all.length === 1) throw error
      failed++
      lines.push(`FAILED, ${label(item)}: ${error instanceof Error ? error.message : String(error)}`)
    }
  if (failed === all.length) throw new Error(lines.join("\n"))
  return [...lines, ...(failed ? [`${failed} of ${all.length} failed: repeat only those.`] : [])].join("\n")
}

/** What `read` says of each pull request, in one answer. A single one is given as it is. */
export async function readPulls(input: { url?: string; urls?: string[] }, read: (url: string) => Promise<string>) {
  const urls = named(input.urls, input.url, "urls")
  const { done, failed } = await readEach(urls, read, (url) => url)
  if (urls.length === 1) return done[0]!.value
  const room = share(done.map(({ value }) => value.length))
  return [...done.map(({ item, value }) => `## ${item}\n\n${value.length > room ? `${value.slice(0, room)}\n(cut: read this one alone for more)` : value}`), ...failed].join("\n\n")
}
