import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, relative } from "node:path"
import { accountStoreSingleton } from "../src/forge/accounts.ts"
import { refusalFor, TOKEN_MESSAGE } from "../src/guard.ts"
import { closeWorlds, world } from "./world.ts"

afterAll(closeWorlds)

const TOKEN = "ghp_0123456789abcdefghijklmnopqrstuvwxyz"
// Saved for another host, so no world signs in with it.
const saveToken = () => accountStoreSingleton().add({ kind: "github", host: "tokens.example", login: "alma", token: TOKEN })

describe("the file tools and the token files", () => {
  const base = mkdtempSync(join(tmpdir(), "board-tokens-"))
  const folder = join(base, "share", "opencode", "the-board")
  const file = join(folder, "accounts.json")
  const project = join(base, "project")
  mkdirSync(folder, { recursive: true })
  mkdirSync(project)
  writeFileSync(file, "{}")
  const refused = (tool: string, input: unknown, directory = project) => expect([tool, input, refusalFor(tool, input, directory)]).toEqual([tool, input, TOKEN_MESSAGE])
  const allowed = (tool: string, input: unknown, directory = project) => expect([tool, input, refusalFor(tool, input, directory)]).toEqual([tool, input, undefined])

  test("refuse a token file, however its path is written", () => {
    for (const path of [file, `${file}.tmp`, "../share/opencode/the-board/accounts.json", `${folder}/../the-board/accounts.json`]) refused("read", { path })
    refused("read", { path: "accounts.json" }, folder)
    for (const tool of ["read", "grep", "glob", "edit", "write"]) refused(tool, { path: file, pattern: "token" })
    refused("patch", { patchText: `*** Begin Patch\n*** Update File: ${file}\n*** End Patch` })
    refused("patch", { patchText: `*** Begin Patch\n*** Update File: a.ts\n*** Move to: ${file}\n*** End Patch` })
    // Windows and macOS take any letter case.
    refused("read", { path: "C:\\Users\\Me\\.LOCAL\\share\\opencode\\The-Board\\ACCOUNTS.JSON" })
    for (const path of ["~/.config/gh/hosts.yml", "~/.config/glab-cli/config.yml", "~/.config/tea/config.yml", "~/.local/share/forgejo-cli/keys.json", "C:\\Users\\me\\AppData\\Roaming\\GitHub CLI\\hosts.yml", "C:\\Users\\me\\AppData\\Roaming\\Cyborus\\forgejo-cli\\data\\keys.json"])
      refused("read", { path })
  })

  test.skipIf(process.platform === "win32")("refuse a link to one, and ~", () => {
    symlinkSync(file, join(project, "notes.txt"))
    symlinkSync(folder, join(project, "data"))
    refused("read", { path: "notes.txt" })
    refused("read", { path: "data/accounts.json" })
    refused("read", { path: `~/${relative(homedir(), join(project, "notes.txt"))}` })
  })

  test("let other files through", () => {
    for (const path of ["src/accounts.json", "README.md", base, "~", "docs/hosts.yml", "src/config.yml"]) allowed("read", { path })
    allowed("grep", { pattern: "the-board/accounts.json" })
    allowed("edit", { path: "src/guard.ts", newString: "the-board/accounts.json" })
  })

  test("a shell command does not read the other CLIs' files either", () => {
    for (const command of ["cat ~/.config/gh/hosts.yml", "cat ~/.config/glab-cli/config.yml", "cat ~/.local/share/opencode/The-Board/Accounts.json"])
      expect([command, refusalFor("shell", { command })]).toEqual([command, TOKEN_MESSAGE])
  })
})

describe("a saved token", () => {
  test("is cut out of what every tool returns", async () => {
    saveToken()
    const w = await world()
    const event = {
      status: "completed",
      result: { content: [{ type: "text", text: `Line 3: "token": "${TOKEN}"` }], output: [{ text: TOKEN, line: 3 }], metadata: { truncated: false } },
    }
    for (const after of w.hooks.get("execute.after")!) await after({ ...event, id: "c", sessionID: w.session("alma"), tool: "grep", get result() { return event.result }, set result(value) { event.result = value } })
    expect(JSON.stringify(event.result)).not.toContain(TOKEN)
    expect(event.result.content[0]!.text).toBe('Line 3: "token": "[token]"')
    expect(event.result.output).toEqual([{ text: "[token]", line: 3 }])
  })

  test("is cut out of the result of a queued command", async () => {
    saveToken()
    const w = await world()
    const alma = w.session("alma")
    await w.call("board_run_queued", alma, { command: `echo ${TOKEN}`, description: "Print it", weight: "light" })
    const told = await w.told(alma, "Print it")
    expect(told).toContain("[token]")
    expect(told).not.toContain(TOKEN)
  }, 30_000)

  test("is cut out of what is posted, and of a result that is handed in", async () => {
    saveToken()
    const w = await world()
    const alma = w.session("alma")
    w.forge.issue(3, "Leak")
    await w.call("board_issue_comment", alma, { number: 3, body: `It is ${TOKEN}.` })
    const { sessionID } = await w.rpc("startAction", { kind: "audit" })
    await w.call("board_result", sessionID, { summary: `Found ${TOKEN}.`, checked: "src", findings: [{ priority: "P1", title: "A token in the code", body: `It is ${TOKEN}.` }] })
    expect(JSON.stringify(await w.rpc("actions"))).not.toContain(TOKEN)
    await w.rpc("createIssues", { ids: ["F1"], publicOK: true })
    const posted = JSON.stringify(w.forge.posted)
    expect(posted).toContain("It is [token].")
    expect(posted).not.toContain(TOKEN)
  }, 30_000)
})
