import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { basename, isAbsolute, relative } from "node:path"

// Whether something was put into a session that the board did not put there. Any agent can reach any session through
// OpenCode's API, which arrives as the words of a person, and nothing tells the two apart.

export type Heard = { type: string; text?: string; metadata?: Record<string, unknown> }

export const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32)

/** OpenCode adds the instructions of a folder below the session's when a file there is read: word for word the file. */
async function ofTheFolder(text: string, metadata: Heard["metadata"], directory: string) {
  const paths = (metadata?.instruction as { paths?: unknown } | undefined)?.paths
  if (!Array.isArray(paths) || !paths.length) return false
  const sections = await Promise.all(
    paths.map(async (path: string) => {
      const inside = relative(directory, path)
      if (!/^(AGENTS|CLAUDE)\.md$/.test(basename(path)) || inside.startsWith("..") || isAbsolute(inside)) return undefined
      const content = await readFile(path, "utf8").catch(() => undefined)
      return content === undefined ? undefined : `Instructions from: ${path}\n${content}`
    }),
  )
  return sections.every((section) => section !== undefined) && text === sections.join("\n\n")
}

/** `sent` has the digests of what the board sent, and `directory` is the session's. */
export async function fromOutside({ type, text = "", metadata }: Heard, sent: string[], directory: string) {
  // A command or a skill run in the session by hand, and instructions set through the API.
  if (type === "shell" || type === "skill") return true
  if (type === "system") return ((metadata?.instructionSources ?? []) as string[]).some((source) => source.startsWith("api/"))
  if (type !== "user" && type !== "synthetic") return false
  if (sent.includes(digest(text))) return false
  return !(type === "synthetic" && (await ofTheFolder(text, metadata, directory)))
}
