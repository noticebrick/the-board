import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { loadedChanges } from "../src/loaded.ts"
import { git, repository } from "./repository.ts"

/** A commit of these files, on top of what the index holds. `link:` makes a symbolic link to what follows. */
function commit(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    if (text.startsWith("link:")) {
      const blob = execFileSync("git", ["-C", root, "hash-object", "-w", "--stdin"], { input: text.slice(5), encoding: "utf8" }).trim()
      git(root, "update-index", "--add", "--cacheinfo", `120000,${blob},${path}`)
      continue
    }
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
    git(root, "add", "--", path)
  }
  git(root, "commit", "-qm", "change", "--allow-empty")
  return git(root, "rev-parse", "HEAD")
}

/** What of `change` on top of `base` the board takes for loaded or run. */
async function flagged(base: Record<string, string>, change: Record<string, string>, ci = false) {
  const root = repository()
  const from = commit(root, base)
  return loadedChanges(root, [from], commit(root, change), ci)
}

describe("files that are loaded or run from a folder", () => {
  test("are known by their names at any depth, in any case", async () => {
    const names = ["AGENTS.md", "packages/web/claude.md", "opencode.json", "a/opencode.jsonc", ".opencode/plugins/x.ts", "a/b/.OpenCode/agents/r.md", ".claude/skills/s/SKILL.md", ".agents/skills/s/SKILL.md", ".mcp.json", "flake.nix", ".envrc", ".husky/post-checkout"]
    const change = Object.fromEntries([...names, "src/agents.md.ts", "docs/opencode.json.md"].map((name) => [name, "x"]))
    expect(await flagged({}, change)).toEqual([...names].sort())
  })

  test("show under their old name when they are moved away", async () => {
    const root = repository()
    const base = commit(root, { "AGENTS.md": "rules\n".repeat(20) })
    git(root, "mv", "AGENTS.md", "NOTES.md")
    expect(await loadedChanges(root, [base], commit(root, {}), false)).toEqual(["AGENTS.md"])
  })

  test("are followed through links", async () => {
    const base = { "tools/plugins/x.ts": "one", ".opencode/plugins": "link:../tools/plugins", "docs/rules.md": "one", "AGENTS.md": "link:docs/rules.md" }
    expect(await flagged(base, { "tools/plugins/x.ts": "two", "docs/rules.md": "two", "tools/other.ts": "two" })).toEqual(["docs/rules.md", "tools/plugins/x.ts"])
    expect(await flagged({}, { "packages/.opencode": "link:../vendor", "vendor/plugins/y.ts": "x" })).toEqual(["packages/.opencode", "vendor/plugins/y.ts"])
  })

  test("take along what a configuration names and a plugin imports", async () => {
    const base = {
      "opencode.json": '{"instructions":["docs/guide.md"],"plugins":["./tools/plugin"],"mcp":{"servers":{"a":{"command":["bun","scripts/mcp.js"]}}},"agent":"src"}',
      ".opencode/plugins/x.ts": 'import { run } from "../../lib/run.js"\nexport default run',
      "lib/run.ts": 'export const run = () => import("./more")',
    }
    const change = { "docs/guide.md": "x", "tools/plugin/index.ts": "x", "scripts/mcp.js": "x", "lib/run.ts": 'export const run = () => import("./more") // changed', "lib/more.ts": "x", "src/app.ts": "x", "docs/other.md": "x" }
    expect(await flagged(base, change)).toEqual(["docs/guide.md", "lib/more.ts", "lib/run.ts", "scripts/mcp.js", "tools/plugin/index.ts"])
  })

  test("include the folder git takes hooks from", async () => {
    const root = repository()
    const base = commit(root, { "hooks/readme": "x" })
    const head = commit(root, { "hooks/post-checkout": "#!/bin/sh\n" })
    git(root, "config", "core.hooksPath", "hooks")
    expect(await loadedChanges(root, [base], head, false)).toEqual(["hooks/post-checkout"])
  })

  test("count CI definitions and what they include only where asked", async () => {
    const base = {
      ".gitlab-ci.yml": "include:\n  - local: /ci/build.yml\n",
      "ci/build.yml": "build:\n  script: make\n",
      ".github/workflows/test.yml": "steps:\n  - uses: ./actions/setup\n",
      "actions/setup/action.yml": "runs: {}",
    }
    const change = { "ci/build.yml": "x", "actions/setup/index.js": "x", ".github/CODEOWNERS": "x", ".forgejo/workflows/a.yml": "x", "src/app.ts": "x" }
    expect(await flagged(base, change, true)).toEqual([".forgejo/workflows/a.yml", ".github/CODEOWNERS", "actions/setup/index.js", "ci/build.yml"])
    expect(await flagged(base, change)).toEqual([])
  })

  test("are compared with every branch given", async () => {
    const root = repository()
    const start = commit(root, {})
    const main = commit(root, { "AGENTS.md": "x" })
    expect(await loadedChanges(root, [main], commit(root, { "src/a.ts": "x" }), false)).toEqual([])
    // A base that lacks what the head brings along from elsewhere.
    expect(await loadedChanges(root, [main, start], git(root, "rev-parse", "HEAD"), false)).toEqual(["AGENTS.md"])
  })
})
