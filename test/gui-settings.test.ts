import { describe, expect, test } from "bun:test"
import { setup } from "../src/gui/app.js"
import { hostOf } from "../src/view/platforms.js"
import { byKey, fakeHost, fakeView, words } from "./gui-host.js"

const account = (over: object = {}) => ({ id: "a1", kind: "github", host: "github.com", login: "alma", addedAt: 1, default: true, pinned: false, source: "saved", refused: false, ...over })

async function open(over: { accounts?: object[]; templates?: object[]; settings?: object } = {}) {
  const host = fakeHost()
  Object.assign(host.server.outputs, {
    accounts: { accounts: over.accounts ?? [account(), account({ id: "a2", login: "riku", default: false })] },
    templates: { templates: over.templates ?? [{ id: "builtin:x", name: "Fix a test", task: "Fix it.", builtin: true, hidden: false }, { id: "t1", name: "Release", task: "Release {{version}}.", builtin: false, hidden: false }] },
    settings: { capacity: 7, heavyCost: 3, stuckMinutes: 15, reviewRequest: "@claude review this pull request.", ...over.settings },
    importable: { available: true },
    addAccount: { id: "a3", login: "nora" },
    importAccount: { id: "a3", login: "nora" },
  })
  host.start(setup)
  const draw = () => host.added.settings.render(fakeView, {})
  draw()
  await host.pass(100)
  return { host, draw, called: (method: string) => host.server.calls.filter((call) => call.method === method).map((call) => call.input) }
}

describe("board settings", () => {
  test("lists the accounts, the notifications and the templates", async () => {
    const { draw } = await open()
    const text = words(draw())
    for (const part of ["alma", "github.com \u00b7 Used in this project \u00b7 Default", "riku", "New questions", "Fix a test", "Release"]) expect(text).toContain(part)
  })

  test("signs in with a pasted token, which is asked for hidden", async () => {
    const { host, draw, called } = await open()
    const answers = ["gitlab", "paste"]
    const typed = ["https://Git.Example.com/group", "glpat-1"]
    host.ctx.GetService("Dialog").SelectAsync = async () => answers.shift()
    host.ctx.GetService("Dialog").PromptAsync = async (spec: any) => (host.done.prompts.push(spec), typed.shift())
    byKey(draw(), "add-account")!.props.onPress()
    await host.pass(100)
    expect(called("addAccount")).toEqual([{ kind: "gitlab", host: "git.example.com", token: "glpat-1" }])
    expect(host.done.prompts.map((spec) => !!spec.secret)).toEqual([false, true])
    expect(host.done.toasts.at(-1).title).toBe("Signed in as nora")
    expect(called("accounts").length).toBe(2)
  })

  test("asks before it uses plain http, and keeps a sub-path", async () => {
    const { host, draw, called } = await open()
    const dialog = host.ctx.GetService("Dialog")
    const answers = ["gitea", "gitea", "paste"]
    const typed = ["http://10.0.0.5:3000/Git/", "http://10.0.0.5:3000/Git/", "abc"]
    dialog.SelectAsync = async () => answers.shift()
    dialog.PromptAsync = async () => typed.shift()
    host.reply.confirm = false
    byKey(draw(), "add-account")!.props.onPress()
    await host.pass(100)
    expect(host.done.confirms.at(-1).body).toContain("unencrypted")
    expect(called("addAccount")).toEqual([])
    host.reply.confirm = true
    byKey(draw(), "add-account")!.props.onPress()
    await host.pass(100)
    expect(called("addAccount")).toEqual([{ kind: "gitea", host: "10.0.0.5:3000/Git", token: "abc", http: true }])
  })

  test("imports the login of glab over plain http when that was chosen", async () => {
    const { host, draw, called } = await open()
    const dialog = host.ctx.GetService("Dialog")
    const answers = ["gitlab", "import"]
    dialog.SelectAsync = async () => answers.shift()
    dialog.PromptAsync = async () => "http://git.lan"
    host.reply.confirm = true
    byKey(draw(), "add-account")!.props.onPress()
    await host.pass(100)
    expect(called("importAccount")).toEqual([{ kind: "gitlab", host: "git.lan", http: true }])
  })

  test("replaces the token of a plain http account over http, and changes its SSH address", async () => {
    const { host, draw, called } = await open({ accounts: [account({ kind: "forgejo", host: "git.lan:3000", http: true, sshHost: "ssh.lan:2222" })] })
    expect(words(draw())).toContain("git.lan:3000 \u00b7 Plain http \u00b7 SSH ssh.lan:2222")
    host.reply.menu = "token"
    host.reply.select = "paste"
    host.reply.prompt = "abc"
    byKey(draw(), "account:a1")!.props.onPress()
    await host.pass(100)
    expect(called("addAccount")).toEqual([{ kind: "forgejo", host: "git.lan:3000", token: "abc", http: true }])
    host.reply.menu = "ssh"
    host.reply.prompt = ""
    byKey(draw(), "account:a1")!.props.onPress()
    await host.pass(100)
    expect(called("setSshHost")).toEqual([{ id: "a1", sshHost: "" }])
  })

  test("signs in with the login of gh", async () => {
    const { host, draw, called } = await open()
    const answers = ["github", "import"]
    host.reply.prompt = "github.com"
    host.ctx.GetService("Dialog").SelectAsync = async () => answers.shift()
    byKey(draw(), "add-account")!.props.onPress()
    await host.pass(100)
    expect(called("importAccount")).toEqual([{ kind: "github", host: "github.com" }])
    expect(called("addAccount")).toEqual([])
  })

  test("switches and removes an account", async () => {
    const { host, draw, called } = await open()
    host.reply.menu = "use"
    byKey(draw(), "account:a2")!.props.onPress()
    await host.pass(100)
    expect(called("pinAccount")).toEqual([{ id: "a2" }])
    host.reply.menu = "remove"
    host.reply.confirm = false
    byKey(draw(), "account:a2")!.props.onPress()
    await host.pass(100)
    expect(called("removeAccount")).toEqual([])
    host.reply.confirm = true
    byKey(draw(), "account:a2")!.props.onPress()
    await host.pass(100)
    expect(called("removeAccount")).toEqual([{ id: "a2" }])
  })

  test("hides a built-in template and saves a new one", async () => {
    const { host, draw, called } = await open()
    byKey(draw(), "template:builtin:x")!.props.onChange({ checked: false })
    await host.pass(100)
    expect(called("hideTemplate")).toEqual([{ id: "builtin:x", hidden: true }])
    byKey(draw(), "add-template")!.props.onPress()
    const dialog = () => host.added.dialog.render(fakeView, {})
    expect(byKey(dialog(), "template-save")!.props.disabled).toBe(true)
    byKey(dialog(), "template-name")!.props.editor.SetText("Audit")
    byKey(dialog(), "template-task")!.props.editor.SetText("Audit {{area}}.")
    byKey(dialog(), "template-save")!.props.onPress()
    await host.pass(100)
    expect(called("saveTemplate")).toEqual([{ name: "Audit", task: "Audit {{area}}." }])
    expect(host.done.dialogs).toEqual(["template", null])
  })

  test("lists the standing wishes, and adds, edits and deletes one", async () => {
    const host = fakeHost()
    Object.assign(host.server.outputs, {
      accounts: { accounts: [] },
      templates: { templates: [] },
      settings: { capacity: 7, heavyCost: 3, stuckMinutes: 15, reviewRequest: "" },
      wishes: { wishes: [{ id: "w1", text: "Test it yourself", project: false }, { id: "w2", text: "Work in parallel", project: true }] },
      saveWish: { id: "w3" },
      removeWish: {},
    })
    host.start(setup)
    const draw = () => host.added.settings.render(fakeView, {})
    const dialog = () => host.added.dialogs.get("wish").render(fakeView, {})
    const called = (method: string) => host.server.calls.filter((call) => call.method === method).map((call) => call.input)
    const press = async (node: any, key: string) => {
      byKey(node, key)!.props.onPress()
      await host.pass(100)
    }
    draw()
    await host.pass(100)
    for (const part of ["Standing wishes", "Test it yourself", "Every project", "Work in parallel", "This project"]) expect(words(draw())).toContain(part)

    await press(draw(), "add-wish")
    expect(byKey(dialog(), "wish-save")!.props.disabled).toBe(true)
    byKey(dialog(), "wish-text")!.props.editor.SetText("x".repeat(201))
    expect(byKey(dialog(), "wish-save")!.props.disabled).toBe(true)
    byKey(dialog(), "wish-text")!.props.editor.SetText("Answer in short")
    byKey(dialog(), "wish-project")!.props.onChange({ checked: true })
    await press(dialog(), "wish-save")
    expect(called("saveWish")).toEqual([{ project: true, text: "Answer in short" }])

    host.reply.menu = "edit"
    await press(draw(), "wish:w1")
    await press(dialog(), "wish-save")
    expect(called("saveWish").at(-1)).toEqual({ id: "w1", project: false, text: "Test it yourself" })

    host.reply.menu = "delete"
    host.reply.confirm = true
    await press(draw(), "wish:w2")
    expect(called("removeWish")).toEqual([{ id: "w2" }])
  })

  test("changes the queue, the stuck warning and the comment on new PRs", async () => {
    const { host, draw, called } = await open()
    const capacity = byKey(draw(), "capacity")!
    expect(capacity.props.value).toBe("7")
    expect(capacity.props.options.map((option: any) => option.label)).toContain("7")
    capacity.props.onChange({ value: "4" })
    byKey(draw(), "stuck")!.props.onChange({ value: "30" })
    await host.pass(100)
    host.reply.prompt = null
    byKey(draw(), "review")!.props.onPress()
    await host.pass(100)
    host.reply.prompt = ""
    byKey(draw(), "review")!.props.onPress()
    await host.pass(100)
    expect(called("saveSettings")).toEqual([{ capacity: 4 }, { stuckMinutes: 30 }, { reviewRequest: "" }])
  })

  test("turns the line about what made a text off, on a server that has it", async () => {
    const { host, draw, called } = await open({ settings: { madeWith: true } })
    expect(words(draw())).toContain("Say it was made with OpenCode and The Board")
    byKey(draw(), "made-with")!.props.onChange({ checked: false })
    await host.pass(100)
    expect(called("saveSettings")).toEqual([{ madeWith: false }])
    expect(byKey((await open()).draw(), "made-with")).toBeUndefined()
  })

  test("switches updating by itself, on a board that knows it", async () => {
    expect(byKey((await open()).draw(), "update")).toBeUndefined()
    const { host, draw, called } = await open({ settings: { autoUpdate: false } })
    expect(byKey(draw(), "update")!.props.checked).toBe(false)
    byKey(draw(), "update")!.props.onChange({ checked: true })
    await host.pass(100)
    expect(called("saveSettings")).toEqual([{ autoUpdate: true }])
  })

  test("the panel opens it, and the notifications can be turned off", async () => {
    const { host, draw } = await open()
    host.draw()
    await host.pass(1000)
    byKey(host.draw(), "settings")!.props.onPress()
    for (const part of ["Accounts", "Command queue", "Commands at once"]) expect(words(host.draw())).toContain(part)
    byKey(host.draw(), "tab-queue")!.props.onPress()
    expect(words(host.draw())).not.toContain("Commands at once")
    byKey(draw(), "notify")!.props.onChange({ checked: false })
    expect(host.values.get("notify")).toBe(false)
  })

  test("the host in what was typed", () => {
    expect(hostOf(" https://Code.Corp.com/a/b ")).toBe("code.corp.com")
  })
})
