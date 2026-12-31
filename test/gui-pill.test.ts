import { describe, expect, test } from "bun:test"
import { setup } from "../src/gui/app.js"
import { pillLabel, pillRows } from "../src/gui/pill.js"
import type { Item } from "../src/work.js"
import { fakeHost } from "./gui-host.js"

const NOW = 1_000_000
const ago = (s: number) => NOW - s * 1000
const command = (name: string, since = 180, over: Partial<Item> = {}): Item => ({ kind: "command", name, text: "", since: ago(since), job: name, sessionID: "ses_alma", running: true, ...over })
const asked: Item = { kind: "question", name: "Which database?", text: "", since: ago(60), you: true, question: "q1", sessionID: "ses_alma" }
const retried: Item = { kind: "resume", name: "Read", text: "", sessionID: "sub", resume: { sessionID: "sub", subagent: "Read", state: "waiting", at: NOW + 240_000, error: "529" } }
const label = (...items: Item[]) => pillLabel(items, NOW).label

describe("the pill's words", () => {
  test("one thing by name, several of a kind counted from the oldest, a mix with how many more", () => {
    expect(label(command("Test everything"))).toBe("Waiting for Test everything · 3m")
    expect(label(command("Test", 30), command("Build", 180))).toBe("Waiting for 2 commands · 3m")
    expect(label(command("Test"), { kind: "pr", name: "CI on #12", text: "", since: ago(600) })).toBe("Waiting for Test +1 · 3m")
    expect(label({ kind: "goal", name: "a free agent", text: "" })).toBe("Waiting for a free agent")
  })

  test("the human's part goes first and is not counted away", () => {
    expect(label(asked, command("Test"))).toBe("Needs your answer")
    expect(label(asked, { ...asked, question: "q2" })).toBe("Needs 2 answers")
    expect(label({ kind: "pr", name: "you to merge #12", text: "", you: true, since: ago(3600) }, { kind: "pr", name: "CI on #13", text: "" })).toBe("Waiting for you to merge #12 +1 · 60m")
    expect(label(command("Watch CI", 180, { note: "paused", you: true }))).toBe("Waiting for paused Watch CI · 3m")
  })

  test("a retry says when, without the subagent's title", () => {
    expect(label(retried)).toBe("Provider error, trying again in 4 min")
    expect(label(retried, command("Test"))).toBe("Provider error, trying again in 4 min +1")
  })

  test("a long name is cut to stay on one line of a phone", () => {
    expect(label(command("Rebuild every bundle and run the whole suite"))).toBe("Waiting for Rebuild every bundle an… · 3m")
  })

  test("the menu says how long each has taken, and a retry can be hurried or ended", () => {
    const done: string[] = []
    const act = { open: (item: Item) => void done.push(`open ${item.name}`), resume: (id: string, action: string) => void done.push(`${action} ${id}`), board: () => void done.push("board") }
    const rows = pillRows([retried, command("Test", 40, { note: "queued" })], NOW, act)
    expect(rows.map((row) => [row.label, row.detail])).toEqual([
      ["Provider error, trying again in 4 min", "Read"],
      ["Try now", "Read"],
      ["Stop trying", "Read"],
      ["Test", "queued · 40s"],
      ["Open board", undefined],
    ])
    rows.forEach((row) => row.run!())
    expect(done).toEqual(["open Read", "now sub", "stop sub", "open Test", "board"])
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length)
  })
})

/** The app with the plugin, the Board panel never drawn, and a board that answers `waits` with these. */
async function chat(items: Item[] = [command("Test everything")], change?: (host: ReturnType<typeof fakeHost>) => void) {
  const host = fakeHost()
  host.server.outputs.waits = { waits: { ses_alma: items } }
  change?.(host)
  host.start(setup)
  await host.pass(100)
  return host
}
const requests = (host: ReturnType<typeof fakeHost>) => host.server.calls.filter((call) => call.method === "waits")
/** What the board says from now on; with `turn`, the session has its own turn running. */
const waitsFor = (host: ReturnType<typeof fakeHost>, items: Item[], turn = false) => (host.server.outputs.waits = { waits: { ses_alma: items }, turns: turn ? ["ses_alma"] : [] })
const drawn = async (host: ReturnType<typeof fakeHost>) => {
  host.pill()
  await host.pass(400)
  return host.pill()
}

describe("the pill above a session's composer", () => {
  test("is there with the Board panel closed, and asks only about the session on screen", async () => {
    const host = await chat()
    expect(requests(host)).toEqual([])
    expect((await drawn(host)).label).toBe("Waiting for Test everything · 3m")
    expect(requests(host).map((call) => [call.input, call.directory])).toEqual([[{ sessionIDs: ["ses_alma"] }, "/app"]])
  })

  test("asks nothing for the composer of a session that is not made yet", async () => {
    const host = await chat()
    host.pill("")
    await host.pass(400)
    expect(requests(host)).toEqual([])
  })

  test("counts on without asking again, and goes when the board says the last thing is done", async () => {
    const host = await chat()
    await drawn(host)
    for (let i = 0; i < 12; i++) {
      await host.pass(5000)
      host.pill()
    }
    expect(host.pill().label).toBe("Waiting for Test everything · 4m")
    expect(requests(host).length).toBe(1)
    waitsFor(host, [])
    host.event("/app")
    await host.pass(400)
    expect(host.pill()).toBeNull()
  })

  test("asks later, and once for many, when the change is not in the session's own folder", async () => {
    const host = await chat()
    await drawn(host)
    const before = requests(host).length
    for (let i = 0; i < 5; i++) {
      host.event("/other")
      await host.pass(200)
    }
    expect(requests(host).length).toBe(before)
    await host.pass(1000)
    expect(requests(host).length).toBe(before + 1)
    // A worktree's session hears of its project from another folder: its own folder's change is not held back by that.
    host.event("/other")
    host.event("/app")
    await host.pass(400)
    expect(requests(host).length).toBe(before + 2)
    await host.pass(3000)
    expect(requests(host).length).toBe(before + 2)
  })

  test("asks in the folder the session is in now, when it moved", async () => {
    const host = await chat()
    await drawn(host)
    const before = requests(host).length
    host.sessions[0].directory = "/app-worktree"
    await drawn(host)
    expect(requests(host).slice(before).map((call) => call.directory)).toEqual(["/app-worktree"])
  })

  test("shows everything during the agent's turn too, a question first, and asks again when the turn ends", async () => {
    const host = await chat([], (h) => (h.sessions[0].busy = true))
    waitsFor(host, [], true)
    expect(await drawn(host)).toBeNull()
    waitsFor(host, [asked, command("Test")], true)
    host.event("/app")
    await host.pass(400)
    expect(host.pill().label).toBe("Needs your answer")
    waitsFor(host, [command("Test")], true)
    host.event("/app")
    await host.pass(400)
    expect(host.pill().label).toStartWith("Waiting for Test")
    waitsFor(host, [command("Test")])
    const before = requests(host).length
    host.busy("ses_alma", false)
    await host.pass(2000)
    expect(requests(host).length).toBe(before + 1)
    expect(host.pill().label).toBe("Waiting for Test · 3m")
  })

  test("is there while a subagent works on, although the app counts the session as busy then", async () => {
    const host = await chat([command("Search")], (h) => (h.sessions[0].busy = true))
    expect((await drawn(host)).label).toStartWith("Waiting for Search")
  })

  test("is not asked about while off screen, and is once it shows again", async () => {
    const host = await chat()
    host.sessions.push({ id: "ses_bo", serverId: "local", directory: "/app" })
    host.pill("ses_bo")
    await host.pass(400)
    await host.pass(60_000)
    const before = requests(host).length
    host.event("/app")
    await host.pass(2000)
    expect(requests(host).length).toBe(before)
    host.pill("ses_bo")
    await host.pass(400)
    expect(requests(host).at(-1)!.input).toEqual({ sessionIDs: ["ses_bo"] })
  })

  test("leads to the command's output, the question and the other agent", async () => {
    const host = await chat([command("Test"), { kind: "agent", name: "Bram", text: "", sessionID: "ses_bram" }, asked])
    const rows = (await drawn(host)).rows
    rows[0].run()
    expect(host.done.dialogs).toEqual(["output"])
    rows[1].run()
    expect(host.done.opened.at(-1)).toEqual({ server: "local", sessionId: "ses_bram" })
    rows[2].run()
    expect(host.done.panels.at(-1)).toEqual({ id: "board", sessionId: "ses_alma" })
    rows.at(-1).run()
    expect(host.done.panels.length).toBe(2)
  })

  test("tries an agent again, or leaves it stopped", async () => {
    const host = await chat([retried])
    const rows = (await drawn(host)).rows
    rows[1].run()
    await host.pass(100)
    rows[2].run()
    await host.pass(100)
    expect(host.server.calls.filter((call) => call.method === "resumeAgent").map((call) => call.input)).toEqual([
      { sessionID: "sub", action: "now" },
      { sessionID: "sub", action: "stop" },
    ])
  })

  test("comes back when the board can be read again, as after a restart", async () => {
    const host = await chat([command("Test")], (h) => h.server.fail({ ok: false, status: 0, text: "", error: "connection refused" }))
    expect(await drawn(host)).toBeNull()
    host.server.fail(undefined)
    await host.pass(2000)
    expect(host.pill().label).toStartWith("Waiting for Test")
  })

  test("goes when the board cannot be read any more, and comes back with it", async () => {
    const host = await chat([command("Test")])
    await drawn(host)
    host.server.fail({ ok: false, status: 0, text: "", error: "connection refused" })
    host.event("/app")
    const draw = async (times: number, ms: number) => {
      for (let i = 0; i < times; i++) {
        await host.pass(ms)
        host.pill()
      }
    }
    await draw(1, 2000)
    expect(host.pill().label).toStartWith("Waiting for Test")
    await draw(10, 2000)
    expect(host.pill()).toBeNull()
    host.server.fail(undefined)
    await draw(4, 5000)
    expect(host.pill().label).toStartWith("Waiting for Test")
  })

  test("goes when the app loses the server, though nothing was asked of it, and comes back with it", async () => {
    const host = await chat([command("Test")])
    await drawn(host)
    for (const lose of [
      (up: boolean) => host.connected(up),
      (up: boolean) => {
        host.servers[0].state = up ? "ready" : "failed"
        host.serversChanged()
      },
    ]) {
      lose(false)
      await host.pass(100)
      expect(host.pill()).toBeNull()
      lose(true)
      await host.pass(400)
      expect(host.pill().label).toStartWith("Waiting for Test")
    }
  })

  test("is left out where the board is older, without asking again and again", async () => {
    const host = await chat([], (h) => h.server.unknown.add("waits"))
    expect(await drawn(host)).toBeNull()
    for (let i = 0; i < 12; i++) {
      await host.pass(5000)
      host.pill()
    }
    expect(requests(host).length).toBe(1)
  })

  test("is left out of an older OpenCode, where the rest works as before", async () => {
    const host = await chat([], (h) => delete h.ctx.AddComposerPill)
    expect(host.added.pill).toBeUndefined()
    host.event("/app")
    await host.pass(5000)
    expect(host.added.panel.id).toBe("board")
  })
})
