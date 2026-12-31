import { readFile, realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path"
import { git, gitOutput } from "./copies.js"

// What a commit can make this machine or CI run by being there: the board neither fixes nor merges such a change unasked.

/** Read or run from a session's folder: by OpenCode, by the board's queue (Nix, direnv) and by git hooks. */
const LOADED = /(^|\/)(AGENTS\.md|CLAUDE\.md|opencode\.jsonc?|\.mcp\.json|\.opencode|\.claude|\.agents|\.husky|\.githooks|\.envrc|flake\.nix|flake\.lock|shell\.nix|default\.nix)(\/|$)/i

const CI = /^(\.github|\.gitea|\.forgejo|\.gitlab|\.circleci|\.woodpecker|\.buildkite)(\/|$)|^(\.gitlab-ci\.yml|\.woodpecker\.ya?ml|\.drone\.ya?ml|\.travis\.yml|azure-pipelines\.yml|Jenkinsfile)$/i

const CONFIG = /(^|\/)opencode\.jsonc?$/i

/** A configuration of OpenCode that is not of a commit: the user's own, or one in the folder that git does not have. */
export type Config = { directory: string; text: string }

/** Read anew for each question: what they name can change without a commit. */
export async function diskConfigs(directory: string): Promise<Config[]> {
  const top = await git(directory, "rev-parse", "--show-toplevel").catch(() => directory)
  const user = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "opencode")
  const names = ["opencode.json", "opencode.jsonc"]
  const folders = [user, join(homedir(), ".opencode"), ...(process.env.OPENCODE_CONFIG_DIR ? [process.env.OPENCODE_CONFIG_DIR] : [])]
  for (let folder = resolve(directory); ; folder = dirname(folder)) {
    folders.push(folder, join(folder, ".opencode"))
    if (folder === resolve(top) || folder === dirname(folder)) break
  }
  const files = [...folders.flatMap((folder) => names.map((name) => join(folder, name))), join(user, "config.json"), ...(process.env.OPENCODE_CONFIG ? [process.env.OPENCODE_CONFIG] : [])]
  const found = await Promise.all(
    files.map(async (file) => {
      const text = await readFile(file, "utf8").catch(() => undefined)
      return text === undefined ? undefined : { directory: dirname(file), text }
    }),
  )
  if (process.env.OPENCODE_CONFIG_CONTENT) found.push({ directory: resolve(directory), text: process.env.OPENCODE_CONFIG_CONTENT })
  return found.filter((config) => config !== undefined)
}

/** The JSON of a configuration that may have comments and trailing commas, or undefined when it cannot be read. */
function parsed(text: string): Record<string, unknown> | undefined {
  const plain = text.replace(/("(?:[^"\\\n]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, kept?: string) => kept ?? " ")
  try {
    const value = JSON.parse(plain.replace(/("(?:[^"\\\n]|\\.)*")|,(?=\s*[}\]])/g, (_, kept?: string) => kept ?? ""))
    return value && typeof value === "object" ? value : undefined
  } catch {
    return undefined
  }
}

/** What a configuration, CI or plugin file names, which is loaded with it. */
function named(path: string, text: string): string[] {
  if (/\.jsonc?$/i.test(path)) return [...text.matchAll(/"((?:[^"\\\n]|\\.)+)"/g)].map((match) => match[1]!).filter((value) => /[./]/.test(value))
  if (/\.ya?ml$/i.test(path)) return [...text.matchAll(/uses:\s*["']?(\.\/[^\s"'@]+)|([\w./@-]+\.ya?ml)\b/g)].map((match) => match[1] ?? match[2]!)
  if (!/\.[cm]?[jt]sx?$/i.test(path)) return []
  const imports = [...text.matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'](\.[^"'\n]+)["']/g)].map((match) => match[1]!)
  return imports.flatMap((value) => ["", ".ts", ".tsx", ".js", "/index.ts", "/index.js"].map((end) => value + end).concat(value.replace(/\.js$/, ".ts")))
}

/** A pattern of file names with `*`, `**`, `?`, `[...]` and `{a,b}`, or undefined when it cannot be read. */
function glob(pattern: string): RegExp | undefined {
  const braces = pattern.match(/\{([^{}]*)\}/)
  if (braces) {
    const each = braces[1]!.split(",").map((part) => glob(pattern.replace(braces[0], () => part)))
    return each.every((item) => item !== undefined) ? new RegExp(each.map((item) => item!.source).join("|"), "i") : undefined
  }
  const source = pattern.replace(/\*\*\/|\*\*|\*|\?|\[[^\]/]*\]|[.+^$()|\\{}[\]]/g, (part) =>
    part === "**/" ? "(?:.*/)?" : part === "**" ? ".*" : part === "*" ? "[^/]*" : part === "?" ? "[^/]" : part.length > 1 ? part.replace(/^\[!/, "[^") : `\\${part}`,
  )
  try {
    return new RegExp(`^${source}(/|$)`, "i")
  } catch {
    return undefined
  }
}

/** Where `path` leads through the links of a tree, which are by path. */
function followed(path: string, links: Map<string, string>) {
  for (let hops = 0; hops < 20; hops++) {
    const parts = path.split("/")
    const at = parts.findIndex((_, index) => links.has(parts.slice(0, index + 1).join("/")))
    if (at < 0) break
    path = posix.join(links.get(parts.slice(0, at + 1).join("/"))!, ...parts.slice(at + 1))
  }
  return path
}

/**
 * The files that `head` changes, compared with any of `bases`, and that are loaded or run: by their name, or because one of
 * those names, imports or links them, or a configuration does. With `ci` the CI definitions count too. Renames show both
 * names. When a configuration names something that cannot be resolved, every change counts, and that is what is listed.
 */
export async function loadedChanges(directory: string, bases: string[], head: string, ci: boolean, configs: Config[] = []): Promise<string[]> {
  const list = async (...args: string[]) => (await gitOutput(directory, args)).split("\0").filter(Boolean)
  const entries = async (commit: string) =>
    (await list("ls-tree", "-r", "-z", "--full-tree", commit)).map((row) => {
      const tab = row.indexOf("\t")
      const [mode, type, sha] = row.slice(0, tab).split(" ")
      return [row.slice(tab + 1), { mode: mode!, type: type!, sha: sha! }] as const
    })
  const blob = (sha: string) => gitOutput(directory, ["cat-file", "blob", sha])
  const changed = new Set<string>()
  for (const base of bases) for (const path of await list("diff", "--name-only", "--no-renames", "-z", `${base}...${head}`)) changed.add(path)
  const tree = new Map(await entries(head))
  const top = await realpath(await git(directory, "rev-parse", "--show-toplevel").catch(() => directory))

  /** A file or folder of this machine as a path of the repository, or undefined when it is not in it. */
  const inside = async (path: string) => {
    let found = resolve(path)
    let rest = ""
    for (;;) {
      const real = await realpath(found).catch(() => undefined)
      if (real) {
        const within = relative(top, join(real, rest))
        return within.startsWith("..") || isAbsolute(within) ? undefined : within.split(sep).join("/")
      }
      if (dirname(found) === found) return undefined
      rest = join(found.slice(dirname(found).length), rest)
      found = dirname(found)
    }
  }

  const links = new Map<string, string>()
  for (const [path, { mode, sha }] of tree) {
    if (mode !== "120000") continue
    const to = await blob(sha)
    const target = isAbsolute(to) ? await inside(to) : posix.join(posix.dirname(path), to)
    if (target !== undefined && target !== "." && !target.startsWith("..")) links.set(path, target.replace(/\/$/, ""))
  }
  /** The names a file goes by: its own, and through each linked folder that leads to it. */
  const names = (path: string) => {
    const all = new Set([path])
    for (const name of all) for (const [link, target] of links) if (all.size < 50 && (name === target || name.startsWith(`${target}/`))) all.add(link + name.slice(target.length))
    return [...all]
  }

  const byName = (path: string) => LOADED.test(path) || (ci && CI.test(path))
  /** Lower-cased paths, files or folders, that are loaded because something names them. */
  const roots = new Set<string>()
  const patterns: RegExp[] = []
  const unresolved = new Set<string>()
  const unknown = (value: string) => unresolved.add(`what ${JSON.stringify(value)} in a configuration names`)
  const queue = [...tree.keys()].filter((path) => names(path).some(byName))
  const seen = new Set(queue)
  const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`)
  const take = (matches: (name: string) => boolean) => {
    for (const path of tree.keys()) if (!seen.has(path) && names(path).some(matches)) seen.add(path), queue.push(path)
  }
  const mark = (target: string) => {
    const clean = posix.normalize(target).replace(/\/$/, "")
    for (const root of [clean, followed(clean, links)].map((name) => name.toLowerCase())) {
      if (root === "." || root.startsWith("..") || posix.isAbsolute(root) || roots.has(root)) continue
      roots.add(root)
      take((name) => under(name.toLowerCase(), root))
    }
  }
  const match = (pattern: string, written: string) => {
    const found = glob(pattern)
    if (!found) return void unknown(written)
    patterns.push(found)
    take((name) => found.test(name))
  }

  const full = (value: string) => (value.startsWith("~/") ? join(homedir(), value.slice(2)) : isAbsolute(value) ? value : undefined)
  /**
   * The `instructions` and `{file:...}` of a configuration or another loaded file. `from` is its folder: of the repository, or
   * of this machine with `disk`.
   */
  const references = async (text: string, from: string, disk: boolean, config: boolean) => {
    const place = async (value: string) => {
      const outer = full(value) ?? (disk ? resolve(from, value) : undefined)
      return outer === undefined ? posix.join(from, value) : inside(outer)
    }
    for (const [, value] of text.matchAll(/\{file:((?:\{env:[^}"\n]+\}|[^}"\n])+)\}/g)) {
      if (value!.includes("{env:")) unknown(value!)
      else {
        const path = await place(value!.trim())
        if (path !== undefined) mark(path)
      }
    }
    if (!config) return
    const json = parsed(text)
    if (!json) return void unresolved.add("a configuration that cannot be read")
    const plugins = [json.plugin, json.plugins].flat().map((item) => (typeof item === "string" ? item : (item as { package?: unknown } | undefined)?.package))
    for (const value of plugins) if (typeof value === "string" && value.includes("{env:")) unknown(value)
    for (const value of [json.instructions].flat()) {
      if (typeof value !== "string" || /^https?:\/\//i.test(value)) continue
      if (value.includes("{env:")) {
        unknown(value)
        continue
      }
      const outer = full(value)
      // A relative one is looked for upwards from the session's folder, whichever configuration names it.
      if (outer === undefined) match(`**/${value.replace(/^(\.{1,2}\/)+/, "")}`, value)
      else {
        const parts = outer.split(/[\\/]/)
        const wild = parts.findIndex((part) => /[*?[{]/.test(part))
        const path = await inside(parts.slice(0, wild < 0 ? parts.length : wild).join("/") || "/")
        if (path === undefined) continue
        if (wild < 0) mark(path)
        else match([path, ...parts.slice(wild)].filter(Boolean).join("/"), value)
      }
    }
  }

  // A hook of the folder runs when a copy of it is made.
  const hooks = await git(directory, "config", "core.hooksPath").catch(() => "")
  if (hooks) mark(hooks)
  for (const config of configs) {
    for (const value of named("opencode.json", config.text)) {
      const path = await inside(full(value) ?? resolve(config.directory, value))
      if (path !== undefined && path !== "") mark(path)
    }
    await references(config.text, config.directory, true, true)
  }
  // What a base names holds after the merge too, also when the head is from before it did.
  for (const base of bases)
    for (const [path, { sha }] of await entries(base))
      if (CONFIG.test(path)) await references(await blob(sha), posix.dirname(path), false, true)
  for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
    const { mode, type, sha } = tree.get(path)!
    if (type !== "blob") continue
    const text = await blob(sha)
    if (mode === "120000") mark(posix.join(posix.dirname(path), text))
    else {
      for (const value of named(path, text)) {
        mark(posix.join(posix.dirname(path), value))
        mark(value.replace(/^\//, ""))
      }
      if (CONFIG.test(path) || /(^|\/)\.opencode\/.*\.(jsonc?|md)$/i.test(path)) await references(text, posix.dirname(path), false, CONFIG.test(path))
    }
  }
  if (unresolved.size && changed.size) return [...unresolved].sort()
  return [...changed]
    .filter((path) =>
      names(path).some(
        (name) =>
          byName(name) ||
          patterns.some((pattern) => pattern.test(name)) ||
          // The second way round is a changed submodule or link that something named is inside of.
          [...roots].some((root) => under(name.toLowerCase(), root) || under(root, name.toLowerCase())),
      ),
    )
    .sort()
}
