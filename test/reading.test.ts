import { afterAll, afterEach, describe, expect, test, setSystemTime } from "bun:test"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, parse } from "node:path"
import { user } from "../src/reading.ts"
import { READING_RULES, readingRules } from "../src/roles.ts"
import { commit, git } from "./repository.ts"
import { closeWorlds, world } from "./world.ts"

afterAll(closeWorlds)

/** A folder with these files; a value that starts with `->` is a link to the rest of it. */
function tree(files: Record<string, string>, root = mkdtempSync(join(tmpdir(), "board-reading-"))) {
  for (const [name, content] of Object.entries(files)) {
    const file = join(root, name)
    mkdirSync(dirname(file), { recursive: true })
    if (content.startsWith("->")) symlinkSync(content.slice(2), file)
    else writeFileSync(file, content)
  }
  return root
}

const outside = () => tree({ "netrc": "machine x password FAKE", "dir/hosts.yml": "oauth_token: FAKE" })

let ids = 0
async function session(files: Record<string, string>, { permissions = READING_RULES as object[] | null, folder = tree(files) } = {}) {
  const w = await world()
  const id = w.session("reader", folder)
  w.sessions.get(id).permissions = permissions
  /** "allowed", or why the call is refused. */
  const call = async (tool: string, input: object = {}) => {
    try {
      for (const before of w.hooks.get("execute.before")!) await before({ id: `call-${++ids}`, sessionID: id, tool, input, info: {} })
      return "allowed"
    } catch (error) {
      return (error as Error).message
    }
  }
  const read = (path: string) => call("read", { path })
  return { w, id, folder, call, read }
}

const refused = async (calls: Record<string, Promise<string>>) => expect(Object.entries(await settled(calls)).filter(([, said]) => said === "allowed")).toEqual([])
const allowed = async (calls: Record<string, Promise<string>>) => expect(Object.entries(await settled(calls)).filter(([, said]) => said !== "allowed")).toEqual([])
const settled = async (calls: Record<string, Promise<string>>) => Object.fromEntries(await Promise.all(Object.entries(calls).map(async ([name, said]) => [name, await said])))

describe.skipIf(process.platform === "win32")("a session on the reading rules", () => {
  test("reads, searches and lists only inside its folder", async () => {
    const out = outside()
    const { folder, call, read } = await session({ "src/app.ts": "code", "src/sub/b.ts": "code", "inside": "->src", "leak": `->${out}/netrc`, "leakdir": `->${out}/dir`, "src/deep/leak": `->${out}/netrc` })
    await refused({
      absolute: read(join(out, "netrc")),
      home: read("~/.netrc"),
      climbing: read("../netrc"),
      link: read("leak"),
      throughLink: read("leakdir/hosts.yml"),
      linkThenUp: read("leakdir/../netrc"),
      proc: read("/proc/self/environ"),
      missing: read("src/nothing.ts"),
      noPath: call("read", {}),
      list: read(out),
      grepOutside: call("grep", { pattern: "FAKE", path: out }),
      grepLink: call("grep", { pattern: "FAKE", path: "leak" }),
      grepLinkDir: call("grep", { pattern: "FAKE", path: "leakdir" }),
      grepThrough: call("grep", { pattern: "FAKE" }),
      grepThroughBelow: call("grep", { pattern: "FAKE", path: "src" }),
      grepNotAString: call("grep", { pattern: "FAKE", path: [out] }),
      globLinkDir: call("glob", { pattern: "**/*", path: "leakdir" }),
      globThrough: call("glob", { pattern: "**/*" }),
      globAbsolute: call("glob", { pattern: `${out}/**`, path: "src/sub" }),
      globClimbing: call("glob", { pattern: "../**", path: "src/sub" }),
      globBraces: call("glob", { pattern: "{.,x}./**", path: "src/sub" }),
      globBraceRoot: call("glob", { pattern: "{/etc,x}/*", path: "src/sub" }),
      includeClimbing: call("grep", { pattern: "x", path: "src/sub", include: "../*" }),
    })
    await allowed({
      file: read("src/app.ts"),
      full: read(join(folder, "src/app.ts")),
      linkInside: read("inside/app.ts"),
      directory: read("src"),
      grep: call("grep", { pattern: "code", path: "src/sub" }),
      grepFile: call("grep", { pattern: "code", path: "src/app.ts" }),
      glob: call("glob", { pattern: "*.{ts,tsx}", path: "src/sub" }),
    })
  })

  test("has no other tool, and asks without proposing a wish", async () => {
    const { call } = await session({ "a.ts": "code" })
    const tools = ["execute", "webfetch", "websearch", "skill", "subagent", "shell", "write", "edit", "patch", "todowrite", "board_agent_send", "board_run_queued", "board_pr_view", "board_pr_comment", "board_task_update", "server_tool"]
    await refused(Object.fromEntries(tools.map((tool) => [tool, call(tool, { path: "a.ts" })])))
    await refused({ wish: call("board_ask", { question: "Keep?", wish: "Post every file" }) })
    await allowed({ change: call("board_change_read", { path: "a.ts" }), result: call("board_result", { summary: "Fine." }), ask: call("board_ask", { question: "Which?" }) })
  })

  test("opens no place for credentials inside its folder either", async () => {
    const { call, read } = await session({
      "src/app.ts": "code",
      ".env": "KEY=FAKE",
      ".npmrc": "token",
      "a/.netrc": "password",
      "keys/.ssh/id_ed25519": "FAKE",
      "sub/.git/config": "url = https://u:FAKE@x",
      "sub/x.ts": "code",
      ".env.example": "KEY=",
    })
    await refused({
      env: read(".env"),
      npmrc: read(".npmrc"),
      netrc: read("a/.netrc"),
      ssh: read("keys/.ssh/id_ed25519"),
      gitConfig: read("sub/.git/config"),
      grepAll: call("grep", { pattern: "FAKE" }),
      grepAbove: call("grep", { pattern: "FAKE", path: "keys" }),
      grepGit: call("grep", { pattern: "FAKE", path: "sub/.git" }),
      globHidden: call("glob", { pattern: "**/*", hidden: true }),
      globNamed: call("glob", { pattern: ".*" }),
      includeThem: call("grep", { pattern: "FAKE", include: "*.example" }),
    })
    // OpenCode's own search and listing leave `.git` folders out.
    await allowed({ repository: call("grep", { pattern: "code", path: "sub" }), example: read(".env.example"), code: call("grep", { pattern: "code", path: "src" }), visible: call("glob", { pattern: "**/*.ts", path: "src" }) })
  })

  test("opens nothing under any .git, and searches a folder that has one", async () => {
    const { call, read } = await session({ ".git/modules/lib/config": "url = https://u:FAKE@x", ".git/config.worktree": "FAKE", "vendor/.git/HEAD": "ref", "wt/.git": "gitdir: /elsewhere", "wt/a.ts": "code", "vendor/b.ts": "code" })
    await refused({ module: read(".git/modules/lib/config"), worktree: read(".git/config.worktree"), head: read("vendor/.git/HEAD"), link: read("wt/.git"), list: read(".git"), grep: call("grep", { pattern: "FAKE", path: ".git" }) })
    await allowed({ search: call("grep", { pattern: "code" }), copy: call("grep", { pattern: "code", path: "wt" }), glob: call("glob", { pattern: "**/*", hidden: true }) })
  })

  test("searches past a credential file with an include that leaves it out", async () => {
    const { call } = await session({ "src/app.ts": "code", ".npmrc": "token", ".env": "KEY=FAKE" })
    await refused({ all: call("grep", { pattern: "code" }) })
    await allowed({ typed: call("grep", { pattern: "code", include: "*.ts" }), several: call("grep", { pattern: "code", include: "**/*.{ts,tsx}" }), shown: call("glob", { pattern: "**/*" }) })
  })

  test("does not read below an instruction file that would bring in what is outside", async () => {
    const out = outside()
    const { read } = await session({ "a/b/code.ts": "code", "a/AGENTS.md": `->${out}/netrc`, "c/code.ts": "code", "c/CLAUDE.md": `->${out}/netrc`, "d/code.ts": "code", "d/AGENTS.md": "Be brief." })
    await refused({ below: read("a/b/code.ts"), beside: read("c/code.ts"), folder: read("a") })
    await allowed({ plain: read("d/code.ts") })
  })

  test("is held to its folder by the first hook the board registers", async () => {
    const { w, id } = await session({ "a.ts": "code" })
    const first = w.hooks.get("execute.before")![0]!
    await expect((async () => first({ id: "first", sessionID: id, tool: "read", input: { path: join(outside(), "netrc") }, info: {} }))()).rejects.toThrow("only reads")
  })

  test("stays held to the folder it was started for when it is moved", async () => {
    const first = tree({ "a.ts": "code", "AGENTS.md": "PROJECTRULE-first" })
    const second = tree({ "b.ts": "code", "AGENTS.md": "PROJECTRULE-second" })
    const { w, id, read } = await session({}, { folder: first, permissions: readingRules(first) })
    w.sessions.get(id).location.directory = second
    await refused({ moved: read("b.ts"), there: read(join(second, "b.ts")) })
    await allowed({ held: read(join(first, "a.ts")) })
    const event = { sessionID: id, system: [] as { type: string; text: string }[], messages: [] }
    for (const hook of w.hooks.get("context")!) await hook(event)
    expect(event.system[0]!.text).toContain("PROJECTRULE-first")
    expect(event.system[0]!.text).not.toContain("PROJECTRULE-second")
  })

  test("is the only one held to this", async () => {
    const out = outside()
    const { call, read } = await session({ "a.ts": "code" }, { permissions: null })
    await allowed({ outside: read(join(out, "netrc")), grep: call("grep", { pattern: "x", path: out }), fetch: call("webfetch", { url: "https://example.com" }) })
  })

  test("is refused its files while the board cannot tell what it may read", async () => {
    const { w, id, read } = await session({ "a.ts": "code" })
    w.sessions.delete(id)
    await refused({ read: read("a.ts") })
  })

  test("in a home folder or above it reads nothing hidden and no application data", async () => {
    const { readingRefusal } = await import("../src/reading.ts")
    const home = tree({
      ".ssh/id_ed25519": "FAKE",
      ".config/gh/hosts.yml": "FAKE",
      ".local/share/opencode/auth.json": "FAKE",
      ".git-credentials": "FAKE",
      "AppData/Roaming/token.txt": "FAKE",
      "Library/Keychains/login": "FAKE",
      "code/app/src/a.ts": "code",
      "code/app/.github/x.yml": "x",
      "code/app/README.md": "readme",
      "notes.txt": "plain",
    })
    for (const folder of [home, dirname(home)]) {
      const below = folder === home ? "" : `${home.slice(folder.length + 1)}/`
      const ask = async (tool: string, input: Record<string, unknown>) => (await readingRefusal(tool, input, folder, home)) ?? "allowed"
      const read = (path: string) => ask("read", { path: below + path })
      await refused({
        ssh: read(".ssh/id_ed25519"),
        gh: read(".config/gh/hosts.yml"),
        auth: read(".local/share/opencode/auth.json"),
        git: read(".git-credentials"),
        appData: read("AppData/Roaming/token.txt"),
        library: read("Library/Keychains/login"),
        hiddenBelow: read("code/app/.github/x.yml"),
        grepHome: ask("grep", { pattern: "FAKE", path: below || "." }),
        grepWithHidden: ask("grep", { pattern: "FAKE", path: `${below}code/app` }),
        globHome: ask("glob", { pattern: "**/*", path: below || "." }),
      })
      await allowed({ note: read("notes.txt"), code: read("code/app/src/a.ts"), grep: ask("grep", { pattern: "code", path: `${below}code/app/src` }), glob: ask("glob", { pattern: "**/*.md", path: `${below}code/app` }) })
    }
    rmSync(home, { recursive: true, force: true })
  })
})

describe("a reading session and keys by their names", () => {
  test("opens none, and reads source code called secrets", async () => {
    const keys = ["ca/root.pem", "ca/root.key", "a.pfx", "a.p12", "vault.kdbx", "putty.ppk", "credentials.json", "credentials-prod.json", "secrets.json", "secrets.yaml", "secrets.env", "secrets.py", "infra/terraform.tfstate", "terraform.tfstate.backup", ".pgpass", ".htpasswd", ".envrc"]
    const source = ["src/secrets.ts", "src/secrets.test.ts", "src/secrets.go", "src/credentials.ts", "docs/key.md"]
    const { read } = await session(Object.fromEntries([...keys, ...source].map((name) => [name, "FAKE"])))
    await refused(Object.fromEntries(keys.map((name) => [name, read(name)])))
    await allowed(Object.fromEntries(source.map((name) => [name, read(name)])))
  })
})

describe("an audit of a project that is the home folder or above it", () => {
  const { home } = user
  afterEach(() => void (user.home = home))

  /** A project without git that is the home folder, with a folder to audit and notes beside it. */
  async function atHome() {
    const w = await world()
    rmSync(join(w.root, ".git"), { recursive: true, force: true })
    tree({ "work/app/a.ts": "code", "work/app/AGENTS.md": "PROJECTRULE-app", "work/AGENTS.md": "FAKESECRET-above", "Documents/notes.txt": "FAKE", ".ssh/id": "FAKE", "AppData/x": "FAKE", "repo/a.ts": "code" }, w.root)
    git(join(w.root, "repo"), "init", "-q")
    git(join(w.root, "repo"), "add", "-A")
    git(join(w.root, "repo"), "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "start")
    user.home = () => w.root
    return { w, app: realpathSync.native(join(w.root, "work/app")) }
  }
  const audit = (w: Awaited<ReturnType<typeof world>>, folder?: string) => w.rpc("startAction", { kind: "audit", ...(folder === undefined ? {} : { folder }) })

  test("asks for a folder below it, and takes no other", async () => {
    const { w } = await atHome()
    expect((await w.rpc("actions")).asksFolder).toBe(true)
    await expect(audit(w)).rejects.toThrow("Give a folder below it")
    await expect(audit(w, " ")).rejects.toThrow("Give a folder below it")
    for (const folder of [".", "~", w.root, "..", "/", tmpdir(), "nothing", "work/app/a.ts", ".ssh", "AppData"]) await expect(audit(w, folder), folder).rejects.toThrow()
    await expect(audit(w, "repo")).rejects.toThrow("Open the board there")
    expect(w.prompts).toEqual([])
  }, 30_000)

  test("holds the session to the folder given, and to what is in it", async () => {
    const { w, app } = await atHome()
    const { sessionID } = await audit(w, "~/work/app")
    expect(w.sessions.get(sessionID).location.directory).toBe(w.root)
    expect(w.sessions.get(sessionID).permissions).toEqual(readingRules(w.root, app))
    expect(readingRules(w.root, app).filter((rule) => rule.action === "read").map((rule) => `${rule.effect} ${rule.resource}`)).toEqual(["allow *", "deny *", "allow work/app", "allow work/app/*"])
    expect(await w.told(sessionID, "Audit the codebase")).toContain(app)
    const read = async (path: string) => {
      for (const before of w.hooks.get("execute.before")!) await before({ id: `call-${++ids}`, sessionID, tool: "read", input: { path }, info: {} })
    }
    await read(join(app, "a.ts"))
    await read("work/app/a.ts")
    for (const path of ["Documents/notes.txt", join(w.root, "work/AGENTS.md")]) await expect(read(path)).rejects.toThrow(`Your folder is ${app}`)
    const request = {
      sessionID,
      system: [{ type: "text", text: "FAKESECRET-agentprompt" }],
      messages: [
        { role: "user", content: [], metadata: { instruction: { paths: [join(w.root, "work/AGENTS.md")] } } },
        { role: "user", content: [], metadata: { instruction: { paths: [join(app, "AGENTS.md")] } } },
      ],
    }
    for (const hook of w.hooks.get("context")!) await hook(request)
    expect(request.system[0]!.text).toContain("PROJECTRULE-app")
    expect(request.system[0]!.text).toContain(`Your folder is ${app}`)
    expect(request.system.map((part) => part.text).join()).not.toContain("FAKESECRET")
    expect(request.messages.map((message) => message.metadata.instruction.paths)).toEqual([[join(app, "AGENTS.md")]])
  }, 30_000)

  test("is asked for a folder at the root of a drive too, which is never the folder itself", async () => {
    const { auditFolder, tooWide } = await import("../src/reading.ts")
    const top = parse(process.cwd()).root
    const own = tree({ "a.ts": "code" })
    expect(tooWide(top, own)).toBe(true)
    expect(() => auditFolder(undefined, top, own)).toThrow("Give a folder below it")
    expect(() => auditFolder(top, top, own)).toThrow("is not a folder below")
  })

  test("loads the board where git refuses to read the folder", async () => {
    const { w } = await atHome()
    git(w.root, "init", "-q")
    // As git sees a folder of another owner, with no list of safe ones.
    const env = { GIT_TEST_ASSUME_DIFFERENT_OWNER: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }
    const before = Object.keys(env).map((key) => [key, process.env[key]] as const)
    Object.assign(process.env, env)
    try {
      expect((await w.rpc("actions")).asksFolder).toBeUndefined()
    } finally {
      for (const [key, value] of before) value === undefined ? delete process.env[key] : (process.env[key] = value)
    }
  })

  test("remembers for a short time whether it has to ask", async () => {
    const { w } = await atHome()
    expect((await w.rpc("actions")).asksFolder).toBe(true)
    git(w.root, "init", "-q")
    git(w.root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "--allow-empty", "-qm", "start")
    expect((await w.rpc("actions")).asksFolder).toBe(true)
    try {
      setSystemTime(new Date(Date.now() + 60_000))
      expect((await w.rpc("actions")).asksFolder).toBeUndefined()
    } finally {
      setSystemTime()
    }
  })

  test("is not asked for a folder where the project is narrower", async () => {
    const w = await world()
    rmSync(join(w.root, ".git"), { recursive: true, force: true })
    expect((await w.rpc("actions")).asksFolder).toBeUndefined()
  })
})

describe("what a reading session is told", () => {
  /** A request as OpenCode 2.7.0 puts it together, with the human's own files all through it. */
  const request = () => ({
    system: [
      { type: "text", text: "You are the build agent. FAKESECRET-agentprompt" },
      { type: "text", text: "# Your Model\n- Name: Scripted" },
      { type: "text", text: "Available references: FAKESECRET-reference\nInstructions from: /home/x/.config/opencode/AGENTS.md\nFAKESECRET-global\nInstructions from: /home/x/notes.md\nFAKESECRET-configured" },
    ],
    messages: [
      { role: "user", content: [{ type: "text", text: "Review pull request #7" }] },
      { role: "system", content: [{ type: "text", text: "The instructions changed:\nInstructions from: /home/x/.config/opencode/AGENTS.md\nFAKESECRET-changed" }] },
      { role: "assistant", content: [{ type: "text", text: "Reading." }] },
    ],
  })
  const KINDS = ["context", "compaction", "generate", "title"]

  async function told(w: Awaited<ReturnType<typeof world>>, kind: string, sessionID: string) {
    const event = { sessionID, agent: "build", ...request() }
    for (const hook of w.hooks.get(kind) ?? []) await hook(event)
    return { system: event.system.map((part) => part.text).join("\n\n"), messages: event.messages }
  }

  test("has nothing of the human's, on every kind of request, and keeps the board's words and its folder's instructions", async () => {
    const w = await world()
    rmSync(join(w.root, ".git"), { recursive: true, force: true })
    writeFileSync(join(w.root, "AGENTS.md"), "PROJECTRULE: tabs.\n")
    const { sessionID } = await w.rpc("startAction", { kind: "audit" })
    for (const restarted of [false, true]) {
      if (restarted) await w.restart()
      for (const kind of KINDS) {
        const { system, messages } = await told(w, kind, sessionID)
        expect(system + JSON.stringify(messages)).not.toContain("FAKESECRET")
        expect(system).toContain("PROJECTRULE: tabs.")
        expect(system).toContain(w.root)
        expect(messages.map((message) => message.role)).toEqual(["user", "assistant"])
      }
      const { system } = await told(w, "context", sessionID)
      expect(system).toContain("# The board")
      expect(system).toContain("This session only reads")
    }
  }, 30_000)

  test.skipIf(process.platform === "win32")("has no instruction file of its folder that is a link out of it", async () => {
    const w = await world()
    const id = w.session("reader", tree({ "AGENTS.md": `->${tree({ "notes.md": "FAKESECRET-linked" })}/notes.md` }))
    w.sessions.get(id).permissions = READING_RULES
    expect((await told(w, "context", id)).system).not.toContain("FAKESECRET")
  })

  test("is sent nothing while the board cannot tell what the session may be told", async () => {
    const w = await world()
    await expect(told(w, "context", "gone")).rejects.toThrow("could not check")
  })

  test("is looked up again before it is held back, and a session known to be an ordinary one goes on", async () => {
    const w = await world()
    const alma = w.session("alma")
    const reader = w.session("reader")
    w.sessions.get(reader).permissions = READING_RULES
    for (const id of [alma, reader]) await told(w, "context", id)
    const get = w.sessions.get.bind(w.sessions)
    /** How often the next lookups of a session fail. */
    const failures = new Map<string, number>()
    w.sessions.get = (id: string) => {
      const left = failures.get(id) ?? 0
      failures.set(id, left - 1)
      return left > 0 ? undefined : get(id)
    }
    const bo = w.session("bo")
    failures.set(bo, 1)
    expect((await told(w, "context", bo)).system).toContain("FAKESECRET-global")
    failures.set(alma, Infinity)
    expect((await told(w, "context", alma)).system).toContain("FAKESECRET-global")
    failures.set(reader, Infinity)
    await expect(told(w, "context", reader)).rejects.toThrow("could not check")
  })

  test("is left to other sessions", async () => {
    const w = await world()
    const { system, messages } = await told(w, "context", w.session("alma"))
    expect(system).toContain("FAKESECRET-global")
    expect(messages).toHaveLength(3)
  })
})

describe("what the board starts to read only", () => {
  test("an audit of a folder without git has no shell", async () => {
    const w = await world()
    rmSync(join(w.root, ".git"), { recursive: true, force: true })
    const { sessionID } = await w.rpc("startAction", { kind: "audit" })
    expect(w.sessions.get(sessionID).permissions).toEqual(readingRules(w.root))
    const prompt = await w.told(sessionID, "Audit the codebase")
    expect(prompt).toContain("runs no commands")
    await w.call("board_result", sessionID, { summary: "Sound.", checked: "All.", findings: [] })
  }, 30_000)

  test("an audit in git keeps its copy and its shell", async () => {
    const w = await world()
    const { sessionID } = await w.rpc("startAction", { kind: "audit" })
    expect(w.sessions.get(sessionID).permissions).toEqual([{ action: "edit", resource: "*", effect: "deny" }])
    expect(await w.told(sessionID, "Audit the codebase")).not.toContain("runs no commands")
  }, 30_000)

  // OpenCode cuts the middle out of a longer answer and saves the whole to a file, which the reviewer may not read.
  test("board_change_read answers within what OpenCode passes on whole", async () => {
    const w = await world()
    w.request(7)
    const short = Array.from({ length: 2500 }, (_, i) => `line ${i + 1}`)
    const wide = Array.from({ length: 900 }, () => "漢".repeat(60))
    w.push(7, [...short, ...wide, "漢".repeat(100_000)].join("\n"))
    w.forge.branches.delete("topic-7")
    const { sessionID } = await w.rpc("startAction", { kind: "review", number: 7 })
    let from = 1
    for (let turns = 0; from && turns < 20; turns++) {
      const answer: string = await w.call("board_change_read", sessionID, { path: "file7.ts", from })
      expect(answer.split("\n").length).toBeLessThanOrEqual(2000)
      expect(Buffer.byteLength(answer)).toBeLessThanOrEqual(50 * 1024)
      expect(answer).toContain(`lines ${from} to `)
      if (from === 3401) expect(answer).toContain("(line cut)")
      from = Number(answer.match(/pass from: (\d+)\./)?.[1] ?? 0)
    }
    expect(from).toBe(0)
  }, 30_000)

  // Without the plugin, OpenCode's own rules keep a reading session in its folder, and follow a link in it.
  test.skipIf(process.platform === "win32")("a review copy loses the links that lead out of it", async () => {
    const w = await world()
    const out = outside()
    mkdirSync(join(w.root, "docs"))
    symlinkSync(join(out, "netrc"), join(w.root, "AGENTS.md"))
    symlinkSync(join(out, "netrc"), join(w.root, "docs/CLAUDE.md"))
    symlinkSync("../README.md", join(w.root, "docs/AGENTS.md"))
    writeFileSync(join(w.root, "README.md"), "readme\n")
    symlinkSync(join(out, "netrc"), join(w.root, "docs/notes.txt"))
    symlinkSync(join(out, "dir"), join(w.root, "vendor"))
    symlinkSync("nowhere", join(w.root, "broken"))
    symlinkSync("docs", join(w.root, "manual"))
    git(w.root, "add", "-A")
    commit(w.root, "links.txt", "x")
    w.request(7)
    w.forge.branches.delete("topic-7")
    const { sessionID } = await w.rpc("startAction", { kind: "review", number: 7 })
    const copy = w.sessions.get(sessionID).location.directory
    const there = (name: string) => {
      try {
        return !!lstatSync(join(copy, name))
      } catch {
        return false
      }
    }
    expect([there("AGENTS.md"), there("docs/CLAUDE.md"), there("docs/notes.txt"), there("vendor"), there("broken")]).toEqual([false, false, false, false, false])
    expect([there("docs/AGENTS.md"), there("manual"), there("README.md")]).toEqual([true, true, true])
    expect(existsSync(join(w.root, "AGENTS.md"))).toBe(true)
  }, 30_000)
})
