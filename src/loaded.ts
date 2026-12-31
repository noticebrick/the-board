import { posix } from "node:path"
import { git, gitOutput } from "./copies.js"

// What a commit can make this machine or CI run by being there: the board neither fixes nor merges such a change unasked.

/** Read or run from a session's folder: by OpenCode, by the board's queue (Nix, direnv) and by git hooks. */
const LOADED = /(^|\/)(AGENTS\.md|CLAUDE\.md|opencode\.jsonc?|\.mcp\.json|\.opencode|\.claude|\.agents|\.husky|\.githooks|\.envrc|flake\.nix|flake\.lock|shell\.nix|default\.nix)(\/|$)/i

const CI = /^(\.github|\.gitea|\.forgejo|\.gitlab|\.circleci|\.woodpecker)(\/|$)|^(\.gitlab-ci\.yml|\.woodpecker\.ya?ml|azure-pipelines\.yml|Jenkinsfile)$/i

/** What a configuration, CI or plugin file names, which is loaded with it. */
function named(path: string, text: string): string[] {
  if (/\.jsonc?$/i.test(path)) return [...text.matchAll(/"((?:[^"\\\n]|\\.)+)"/g)].map((match) => match[1]!).filter((value) => /[./]/.test(value))
  if (/\.ya?ml$/i.test(path)) return [...text.matchAll(/uses:\s*["']?(\.\/[^\s"'@]+)|([\w./@-]+\.ya?ml)\b/g)].map((match) => match[1] ?? match[2]!)
  if (!/\.[cm]?[jt]sx?$/i.test(path)) return []
  const imports = [...text.matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'](\.[^"'\n]+)["']/g)].map((match) => match[1]!)
  return imports.flatMap((value) => ["", ".ts", ".tsx", ".js", "/index.ts", "/index.js"].map((end) => value + end).concat(value.replace(/\.js$/, ".ts")))
}

/**
 * The files that `head` changes, compared with any of `bases`, and that are loaded or run: by their name, or because one of
 * those names, imports or links them. With `ci` the CI definitions count too. Renames show both names.
 */
export async function loadedChanges(directory: string, bases: string[], head: string, ci: boolean): Promise<string[]> {
  const list = async (...args: string[]) => (await gitOutput(directory, args)).split("\0").filter(Boolean)
  const changed = new Set<string>()
  for (const base of bases) for (const path of await list("diff", "--name-only", "--no-renames", "-z", `${base}...${head}`)) changed.add(path)
  const tree = new Map(
    (await list("ls-tree", "-r", "-z", "--full-tree", head)).map((row) => {
      const tab = row.indexOf("\t")
      const [mode, type, sha] = row.slice(0, tab).split(" ")
      return [row.slice(tab + 1), { mode: mode!, type: type!, sha: sha! }] as const
    }),
  )
  const byName = (path: string) => LOADED.test(path) || (ci && CI.test(path))
  /** Lower-cased paths, files or folders, that are loaded because something names them. */
  const roots = new Set<string>()
  const queue = [...tree.keys()].filter(byName)
  const seen = new Set(queue)
  const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`)
  const mark = (target: string) => {
    const root = posix.normalize(target).replace(/\/$/, "").toLowerCase()
    if (root === "." || root.startsWith("..") || posix.isAbsolute(root) || roots.has(root)) return
    roots.add(root)
    for (const path of tree.keys()) if (!seen.has(path) && under(path.toLowerCase(), root)) seen.add(path), queue.push(path)
  }
  // A hook of the folder runs when a copy of it is made.
  const hooks = await git(directory, "config", "core.hooksPath").catch(() => "")
  if (hooks) mark(hooks)
  for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
    const { mode, type, sha } = tree.get(path)!
    if (type !== "blob") continue
    const text = await gitOutput(directory, ["cat-file", "blob", sha])
    if (mode === "120000") mark(posix.join(posix.dirname(path), text))
    else
      for (const value of named(path, text)) {
        mark(posix.join(posix.dirname(path), value))
        mark(value.replace(/^\//, ""))
      }
  }
  return [...changed].filter((path) => byName(path) || [...roots].some((root) => under(path.toLowerCase(), root))).sort()
}
