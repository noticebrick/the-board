// What the human does to tasks, finished commands and agents from the panel.
import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { bootId } from "../src/proc.ts"
import { CommandQueue } from "../src/queue.ts"
import { rememberSubagent } from "../src/subagents.ts"
import { closeWorlds, sleep, world } from "./world.ts"

afterAll(closeWorlds)

const until = async (done: () => unknown, ms = 15_000) => {
  for (const start = Date.now(); !(await done()) && Date.now() - start < ms; ) await sleep(30)
  expect(await done()).toBeTruthy()
}

type World = Awaited<ReturnType<typeof world>>

/** A session with a name on the board. */
const agent = async (w: World, title: string) => {
  const sessionID = w.session(title)
  await w.call("board_task_list", sessionID)
  const name = (await w.storage.get(`names/${w.projectID}`))[sessionID] as string
  return { sessionID, name }
}
const sentTo = (w: World, sessionID: string) => w.prompts.filter((item) => item.sessionID === sessionID)
const feed = async (w: World) => ((await w.rpc("activity")).items as { text: string; agent: string | null; task?: string }[]).map((item) => item.text)

describe("saveTask", () => {
  test("makes a task nobody owns, with an id from its title", async () => {
    const w = await world()
    expect(await w.rpc("saveTask", { title: "  Fix the  login! " })).toEqual({ id: "fix-the-login" })
    expect(await w.rpc("saveTask", { title: "Fix the login", status: "blocked", note: " Waits ", parent: "fix-the-login" })).toEqual({ id: "fix-the-login-2" })
    expect(await w.rpc("saveTask", { title: "修正登入" })).toEqual({ id: "task" })
    expect(await w.task("fix-the-login")).toMatchObject({ title: "Fix the login!", status: "pending", sessionID: null, parent: null, note: "" })
    expect(await w.task("fix-the-login-2")).toMatchObject({ status: "blocked", note: "Waits", parent: "fix-the-login", sessionID: null })
    expect(w.prompts).toEqual([])
  })

  test("changes only what is given and keeps the owner", async () => {
    const w = await world()
    const alma = await agent(w, "alma")
    await w.call("board_task_update", alma.sessionID, { id: "api", title: "Build the API", status: "working" })
    await w.call("board_task_update", alma.sessionID, { id: "docs", title: "Write docs", status: "working", note: "In README", parent: "api" })
    expect(await w.rpc("saveTask", { id: "docs", status: "completed" })).toEqual({ id: "docs" })
    expect(await w.task("docs")).toMatchObject({ title: "Write docs", status: "completed", note: "In README", parent: "api", sessionID: alma.sessionID })
    await w.rpc("saveTask", { id: "docs", parent: "" })
    expect(await w.task("docs")).toMatchObject({ parent: null, status: "completed", sessionID: alma.sessionID })
  })

  test("refuses what the board cannot keep", async () => {
    const w = await world()
    await w.rpc("saveTask", { title: "Top" })
    await w.rpc("saveTask", { title: "Below", parent: "top" })
    await expect(w.rpc("saveTask", {})).rejects.toThrow("title is required")
    await expect(w.rpc("saveTask", { title: "  " })).rejects.toThrow("title is required")
    await expect(w.rpc("saveTask", { id: "top", title: "" })).rejects.toThrow("title is required")
    await expect(w.rpc("saveTask", { id: "gone", title: "Gone" })).rejects.toThrow('unknown task "gone"')
    await expect(w.rpc("saveTask", { id: "top", status: "finished" })).rejects.toThrow("unknown status")
    await expect(w.rpc("saveTask", { id: "top", parent: "nowhere" })).rejects.toThrow('unknown parent task "nowhere"')
    await expect(w.rpc("saveTask", { id: "top", parent: "top" })).rejects.toThrow("its own parent")
    await expect(w.rpc("saveTask", { id: "top", parent: "below" })).rejects.toThrow("is a subtask of")
    await expect(w.rpc("saveTask", { title: "New", parent: "nowhere" })).rejects.toThrow("unknown parent task")
    expect(await w.task("new")).toBeUndefined()
  })

  test("tells the agent of the task quietly, several changes in one message", async () => {
    const w = await world({ batchMs: 100 })
    const alma = await agent(w, "alma")
    await w.call("board_task_update", alma.sessionID, { id: "api", title: "Build the API", status: "working" })
    await w.call("board_task_update", alma.sessionID, { id: "docs", title: "Write docs", status: "working", note: "Old" })
    await w.rpc("saveTask", { id: "api", status: "cancelled", title: "Drop the API" })
    await w.rpc("saveTask", { id: "docs", note: "" })
    await w.rpc("saveTask", { id: "docs", note: "# Use the wiki\nnot the README" })
    await until(() => sentTo(w, alma.sessionID).length)
    await sleep(200)
    const told = sentTo(w, alma.sessionID)
    expect(told).toHaveLength(1)
    expect(told[0]!.quiet).toBe(true)
    expect(told[0]!.text).toContain('# Task Changed by the Human\n\nThe human changed your task "Build the API" (api) on the board.')
    expect(told[0]!.text).toContain("- Status: now `cancelled`, was `working`.")
    expect(told[0]!.text).toContain('- Title: now "Drop the API".')
    expect(told[0]!.text).toContain("- Note: cleared.")
    expect(told[0]!.text).toContain("- Note: now\n\n```\n# Use the wiki\nnot the README\n```")
    expect(await feed(w)).toEqual(expect.arrayContaining(['Renamed "Build the API" to "Drop the API"', 'Cleared the note of "Write docs"', 'Changed the note of "Write docs"']))
  })

  test("says nothing when nothing an agent is told of changed, or nobody is there to tell", async () => {
    const w = await world()
    const alma = await agent(w, "alma")
    const bea = await agent(w, "bea")
    await w.call("board_task_update", alma.sessionID, { id: "api", title: "Build the API", status: "working" })
    await w.call("board_task_update", alma.sessionID, { id: "top", title: "Release", status: "working" })
    await w.call("board_task_update", bea.sessionID, { id: "docs", title: "Write docs", status: "working" })
    w.sessions.get(bea.sessionID).time.archived = Date.now()
    await w.rpc("saveTask", { id: "api", status: "working", title: "Build the API" })
    await w.rpc("saveTask", { id: "api", parent: "top" })
    await w.rpc("saveTask", { id: "docs", status: "completed" })
    await sleep(200)
    expect(w.prompts).toEqual([])
    expect(await feed(w)).toContain('Moved "Build the API" under "Release"')
  })
})

describe("unarchive", () => {
  test("brings back everything archive put away, also from a subtask", async () => {
    const w = await world()
    await w.rpc("saveTask", { title: "Release", status: "completed" })
    await w.rpc("saveTask", { title: "Notes", status: "completed", parent: "release" })
    await w.rpc("saveTask", { title: "Links", status: "cancelled", parent: "notes" })
    for (const id of ["release", "links"]) {
      await w.rpc("archive", { id: "release" })
      expect((await w.task("links")).archived).toBe(true)
      expect(await w.rpc("unarchive", { id })).toEqual({})
      for (const task of ["release", "notes", "links"]) expect((await w.task(task)).archived).toBe(false)
    }
    expect(await w.rpc("unarchive", { id: "release" })).toEqual({})
    expect((await feed(w)).filter((text) => text === 'Unarchived "Release"')).toHaveLength(2)
    await expect(w.rpc("unarchive", { id: "gone" })).rejects.toThrow('unknown task "gone"')
  })
})

/** Queues a command as the agent and waits until its result has reached it. */
const ran = async (w: World, sessionID: string, input: object) => {
  const queued = await w.call("board_run_queued", sessionID, input)
  const id = /\((q\d+)\)/.exec(queued)![1]!
  await w.told(sessionID, `(${id}) has finished`)
  return id
}

describe("rerunJob", () => {
  test("queues the same command again and tells the agent the human did", async () => {
    const w = await world()
    const alma = await agent(w, "alma")
    const file = join(mkdtempSync(join(tmpdir(), "board-rerun-")), "runs")
    const command = `echo ran >> "${file.replaceAll("\\", "/")}"; echo done`
    const first = await ran(w, alma.sessionID, { command, description: "Count a run", weight: "light", timeoutSec: 60 })
    expect((await w.rpc("jobLog", { id: first })).command).toBe(command)
    expect((await w.rpc("list")).queue.recent.find((row: { id: string }) => row.id === first)).not.toHaveProperty("again")

    const { id } = await w.rpc("rerunJob", { id: first })
    expect(id).not.toBe(first)
    const told = await w.told(alma.sessionID, `(${id}) has finished`)
    expect(told).toContain(`The human ran ${first} again from the board.`)
    expect(told).toContain(command)
    expect(readFileSync(file, "utf8")).toBe("ran\nran\n")
    // It can be run once more.
    const third = await w.rpc("rerunJob", { id })
    await w.told(alma.sessionID, `(${third.id}) has finished`)
  }, 30_000)

  test("runs a watcher again as a watcher, and shows the command of a running one", async () => {
    const w = await world()
    const alma = await agent(w, "alma")
    const marker = join(mkdtempSync(join(tmpdir(), "board-watch-")), "there").replaceAll("\\", "/")
    writeFileSync(marker, "")
    const command = `test -e "${marker}"`
    const first = await ran(w, alma.sessionID, { command, description: "Wait for it", weight: "watch", intervalSec: 1 })
    rmSync(marker)
    const { id } = await w.rpc("rerunJob", { id: first })
    const job = (await w.rpc("list")).queue.jobs.find((row: { id: string }) => row.id === id)
    expect(job).toMatchObject({ weight: "watch", command, description: "Wait for it", sessionID: alma.sessionID })
    expect((await w.rpc("jobLog", { id })).command).toBe(command)
    await sleep(1500)
    expect((await w.rpc("jobLog", { id })).state).toBe("running")
    writeFileSync(marker, "")
    await w.told(alma.sessionID, `(${id}) has finished`)
  }, 30_000)

  test("refuses what it cannot run again", async () => {
    const w = await world()
    const alma = await agent(w, "alma")
    await expect(w.rpc("rerunJob", { id: "q999999" })).rejects.toThrow("no longer knows")
    const queued = await w.call("board_run_queued", alma.sessionID, { command: "sleep 30", description: "Sleep a while", weight: "light" })
    const running = /\((q\d+)\)/.exec(queued)![1]!
    await expect(w.rpc("rerunJob", { id: running })).rejects.toThrow("has not finished")
    await w.rpc("cancelJob", { id: running })
    await w.told(alma.sessionID, `(${running}) has finished`)
    w.sessions.get(alma.sessionID).time.archived = Date.now()
    await expect(w.rpc("rerunJob", { id: running })).rejects.toThrow("is archived")
    w.sessions.delete(alma.sessionID)
    await expect(w.rpc("rerunJob", { id: running })).rejects.toThrow("no longer exists")
  }, 30_000)
})

describe("the queue's part", () => {
  const free = { minFreeMb: { light: 0, heavy: 0, watch: 0 } }
  const open = (logDir = mkdtempSync(join(tmpdir(), "board-panel-queue-"))) => new CommandQueue({ logDir, batchMs: 30, ...free })
  const input = { command: "true", wrapped: "true # wrapped", description: "Test job", weight: "light" as const, cwd: tmpdir(), sessionID: "ses_x", projectID: "p", subagent: "Reader", timeoutSec: 42 }

  test("keeps what a finished command needs over a restart, and holds its rerun like any other", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "board-panel-queue-"))
    const first = open(logDir)
    const id = first.runInBackground(input)
    await until(() => first.snapshot("p").recent.length === 1)
    first.dispose()

    const queue = open(logDir)
    try {
      queue.hold()
      const again = queue.rerun(id, "p")
      await sleep(200)
      expect(queue.snapshot("p").jobs.map((job) => [job.id, job.state, job.command])).toEqual([[again, "queued", "true"]])
      const saved = JSON.parse(readFileSync(join(logDir, "state.json"), "utf8")).jobs[0]
      expect(saved).toMatchObject({ wrapped: "true # wrapped", subagent: "Reader", timeoutMs: 42_000, repeats: id, cwd: tmpdir() })
      queue.release()
      await until(() => queue.snapshot("p").recent.length === 2)
      expect(() => queue.rerun(id, "other")).toThrow("no longer knows")
    } finally {
      queue.dispose()
    }
  }, 30_000)

  test("cannot run a command finished before the queue kept its line", () => {
    const logDir = mkdtempSync(join(tmpdir(), "board-panel-queue-"))
    const old = { id: "q1", description: "Old", weight: "light", exitCode: 0, timedOut: false, cancelled: false, ranMs: 1, logFile: join(logDir, "1-q1.log"), finishedAt: Date.now(), peakMb: 0, overBudget: false, projectID: "p", sessionID: "ses_x" }
    writeFileSync(join(logDir, "state.json"), JSON.stringify({ boot: bootId(), counter: 1, jobs: [], recent: [old], undelivered: [] }))
    const queue = open(logDir)
    try {
      expect(() => queue.rerun("q1", "p")).toThrow("no longer has the command line")
      expect(queue.log("q1", "p")).not.toHaveProperty("command")
      expect(existsSync(join(logDir, "state.json"))).toBe(true)
    } finally {
      queue.dispose()
    }
  })

  test("sends a quiet message without it counting as a wake-up, and lets one that wakes take it along", async () => {
    const queue = open()
    const sent: [string, boolean | undefined][] = []
    try {
      queue.deliver({ id: "a", projectID: "p", sessionID: "ses_x", text: "quiet one", quiet: true })
      expect(queue.willWake("ses_x")).toBe(false)
      queue.attach("p", async (_, text, about) => void sent.push([text, about?.quiet]))
      await until(() => sent.length === 1)
      queue.deliver({ id: "b", projectID: "p", sessionID: "ses_x", text: "quiet two", quiet: true })
      queue.deliver({ id: "c", projectID: "p", sessionID: "ses_x", text: "loud" })
      expect(queue.willWake("ses_x")).toBe(true)
      await until(() => sent.length === 2)
      expect(sent).toEqual([["quiet one", true], ["quiet two\n\n---\n\nloud", undefined]])
    } finally {
      queue.dispose()
    }
  })
})

describe("archiveAgent", () => {
  test("archives the session, and the agent leaves the Agents tab", async () => {
    const w = await world()
    const alma = await agent(w, "alma")
    await w.call("board_task_update", alma.sessionID, { id: "api", title: "Build the API", status: "working" })
    const shown = async () => ((await w.rpc("list")).agents as { sessionID: string }[]).map((item) => item.sessionID)
    expect(await shown()).toContain(alma.sessionID)
    // A quiet note that waits does not count as something that would wake it.
    await w.rpc("saveTask", { id: "api", status: "completed" })
    expect(await w.rpc("archiveAgent", { sessionID: alma.sessionID })).toEqual({})
    expect(w.sessions.get(alma.sessionID).time.archived).toBeNumber()
    expect(await shown()).not.toContain(alma.sessionID)
    expect(await feed(w)).toContain("Archived")
    expect(await w.rpc("archiveAgent", { sessionID: alma.sessionID })).toEqual({})
    await sleep(100)
    expect(w.prompts).toEqual([])
  })

  test("refuses while the agent is at work, and for a session that is no agent", async () => {
    const w = await world()
    const alma = await agent(w, "alma")
    const archive = () => w.rpc("archiveAgent", { sessionID: alma.sessionID })
    await expect(w.rpc("archiveAgent", { sessionID: w.session("stranger") })).rejects.toThrow("not an agent")

    const time = w.sessions.get(alma.sessionID).time
    Object.assign(time, { busy: Date.now(), updated: Date.now() })
    await expect(archive()).rejects.toThrow("is in a turn")
    time.idle = Date.now()

    const helper = w.session("helper")
    Object.assign(w.sessions.get(helper).time, { busy: Date.now(), updated: Date.now() })
    rememberSubagent({ sessionID: helper, title: "Reader", main: alma.sessionID })
    await expect(archive()).rejects.toThrow("A subagent of")
    w.sessions.get(helper).time.idle = Date.now()

    w.sessions.get(alma.sessionID).keeps = true
    await expect(archive()).rejects.toThrow("cannot archive a session")
    delete w.sessions.get(alma.sessionID).keeps

    const queued = await w.call("board_run_queued", alma.sessionID, { command: "sleep 30", description: "Sleep a while", weight: "light" })
    await expect(archive()).rejects.toThrow("has commands queued or running")
    expect(time.archived).toBeUndefined()
    const id = /\((q\d+)\)/.exec(queued)![1]!
    await w.rpc("cancelJob", { id })
    await w.told(alma.sessionID, `(${id}) has finished`)
    await until(() => archive().then(() => true, () => false))
    expect(time.archived).toBeNumber()
  }, 30_000)
})
