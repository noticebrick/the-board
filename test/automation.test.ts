import { describe, expect, test } from "bun:test"
import { personsCall, refusalFor } from "../src/guard.ts"
import { sleep, world } from "./world.ts"

const SETTLE = 250
const QUICK = { autoPollMs: 40, autoSettleMs: SETTLE }
/** Long enough for a head to settle and be looked at again. */
const quiet = () => sleep(SETTLE + 400)
/** A pull request opened from now on, by the owner of the repository. */
const fresh = (author = "me") => ({ author, created: new Date(Date.now() + 1000).toISOString() })

async function until<T>(read: () => Promise<T | undefined | false>, what: string): Promise<T> {
  for (let i = 0; i < 250; i++) {
    const found = await read()
    if (found) return found
    await sleep(20)
  }
  throw new Error(`Waited for ${what}`)
}

type World = Awaited<ReturnType<typeof world>>

const actionsOf = async (w: World) => (await w.rpc("actions")).actions.toReversed() as any[]
const reviews = async (w: World) => (await actionsOf(w)).filter((action) => action.kind === "review")
const review = (w: World, count = 1) => until(async () => ((await reviews(w)).length >= count ? (await reviews(w))[count - 1] : undefined), `review ${count}`)
const noted = (w: World, part: string) => until(async () => (await w.rpc("activity", {})).items?.find((item: any) => item.text.includes(part)), `"${part}"`)
const stored = async (w: World) => (await w.storage.get(`automation/${w.projectID}`)) as any
/** Turned on, and the pull requests that were there noted. */
async function on(w: World, change: object = { review: true }) {
  await w.rpc("saveAutomation", change)
  await until(async () => (await stored(w))?.noted.review, "the first look")
}
const handIn = (w: World, sessionID: string, more: object = {}) => w.call("board_result", sessionID, { summary: "Fine.", checked: "Read it.", findings: [], ...more })

describe("automatic reviews", () => {
  test("are off until a person turns them on", async () => {
    const w = await world(QUICK)
    w.request(7, fresh())
    await quiet()
    expect(await reviews(w)).toEqual([])
    expect(await w.rpc("automation")).toEqual({ review: false, post: false, perDay: 10, spent: false })
  })

  test("start once for each settled commit of a new pull request, and leave the older ones until they change", async () => {
    const w = await world(QUICK)
    w.request(7, { author: "me" })
    await on(w)
    const sha = w.request(8, fresh())
    const first = await review(w)
    expect(first).toMatchObject({ number: 8, head: sha, by: "Automatic reviews", post: false })
    expect(await w.task("review-pr-8")).toMatchObject({ status: "working" })
    await handIn(w, first.sessionID)
    await quiet()
    expect((await reviews(w)).map((action) => action.number)).toEqual([8])

    const changed = w.push(7)
    expect(await review(w, 2)).toMatchObject({ number: 7, head: changed })
    const again = w.push(8)
    expect(await review(w, 3)).toMatchObject({ number: 8, head: again })
  }, 20_000)

  test("wait until the pushes stop and skip drafts until they are ready", async () => {
    const w = await world({ autoPollMs: 40, autoSettleMs: 800 })
    await on(w)
    w.request(7, fresh())
    for (const content of ["a", "b", "c"]) {
      await sleep(400)
      w.push(7, content)
    }
    const head = w.forge.pulls[0]!.head.sha
    expect(await reviews(w)).toEqual([])
    expect((await review(w)).head).toBe(head)

    w.request(8, fresh())
    w.forge.pulls[1]!.draft = true
    await sleep(1300)
    expect(await reviews(w)).toHaveLength(1)
    w.forge.pulls[1]!.draft = false
    expect((await review(w, 2)).number).toBe(8)
  }, 20_000)

  test("take only people with write access, and say who was passed over", async () => {
    const w = await world(QUICK)
    w.forge.writers.add("alice")
    await on(w)
    w.request(7, fresh("eve"))
    await noted(w, "PR #7, eve has no write access")
    w.request(8, fresh("alice"))
    expect((await review(w)).number).toBe(8)
    w.request(9, fresh("bot"))
    expect((await review(w, 2)).number).toBe(9)
    expect((await w.rpc("automation")).passed).toContain("eve has no write access")

    w.forge.keepWritersSecret()
    w.request(10, fresh("carol"))
    await noted(w, "PR #10, the host does not tell whether carol may write, so they count as without access")
    expect((await reviews(w)).map((action) => action.number)).toEqual([8, 9])
  }, 20_000)

  test("post by their own setting, and leave the button's remembered choice", async () => {
    const w = await world(QUICK)
    w.request(5, { author: "me" })
    const mine = await w.rpc("startAction", { kind: "review", number: 5, post: true })
    await handIn(w, mine.sessionID)
    await on(w)
    w.request(7, fresh())
    const quietly = await review(w, 2)
    expect(quietly.post).toBe(false)
    await handIn(w, quietly.sessionID)
    expect(w.forge.reviews(7)).toHaveLength(0)

    await w.rpc("saveAutomation", { post: true })
    await w.rpc("startAction", { kind: "review", number: 7, post: false }).then((action) => handIn(w, action.sessionID))
    w.request(8, fresh())
    const posted = await review(w, 4)
    expect(posted.post).toBe(true)
    await handIn(w, posted.sessionID)
    expect(w.forge.reviews(8)).toHaveLength(1)
    expect((await w.rpc("actions")).post).toEqual({ review: false })
  }, 20_000)

  test("do not review a commit a person had reviewed", async () => {
    const w = await world(QUICK)
    await on(w)
    w.request(7, fresh())
    const mine = await w.rpc("startAction", { kind: "review", number: 7 })
    await handIn(w, mine.sessionID)
    await quiet()
    expect(await reviews(w)).toHaveLength(1)
  })

  test("keep to the day's starts and to the agents at once", async () => {
    const w = await world({ ...QUICK, maxAgents: 1 })
    await on(w, { review: true, perDay: 2 })
    w.request(7, fresh())
    const first = await review(w)
    w.sessions.get(first.sessionID).time.busy = Date.now()
    w.request(8, fresh())
    await quiet()
    expect(await reviews(w)).toHaveLength(1)
    await handIn(w, first.sessionID)
    w.sessions.get(first.sessionID).time.idle = Date.now() + 1
    const second = await review(w, 2)
    await handIn(w, second.sessionID)
    w.request(9, fresh())
    await quiet()
    expect(await reviews(w)).toHaveLength(2)
    expect((await w.rpc("automation")).spent).toBe(true)
  }, 20_000)

  test("are not made twice after a restart, and one cut off is said and left to a person", async () => {
    const w = await world(QUICK)
    await on(w)
    w.request(7, fresh())
    await handIn(w, (await review(w)).sessionID)
    await w.restart()
    await quiet()
    expect(await reviews(w)).toHaveLength(1)

    // As if OpenCode had stopped between writing the start down and the agent.
    let sha = ""
    await w.restart(async () => {
      sha = w.request(8, fresh())
      const data = await stored(w)
      data.prs[w.url("pulls/8")] = { key: sha, at: 0, seen: Date.now(), old: {}, starting: { head: sha, at: Date.now() } }
      await w.storage.set(`automation/${w.projectID}`, data)
    })
    await noted(w, "The review of PR #8 may not have started")
    await quiet()
    expect(await reviews(w)).toHaveLength(1)
    expect((await stored(w)).prs[w.url("pulls/8")]).toMatchObject({ reviewed: sha })
  }, 20_000)

  test("are changed by a person only", () => {
    const command = "curl -X POST http://localhost:4096/api/rpc/the-board/saveAutomation -d '{\"review\":true}'"
    expect(personsCall(command)).toContain("Only a person changes")
    expect(refusalFor("execute", { code: command })).toContain("Only a person changes")
    expect(personsCall("curl http://localhost:4096/api/rpc/the-board/automation")).toBeUndefined()
  })

  test("refuse a number of starts that is none", async () => {
    const w = await world(QUICK)
    await expect(w.rpc("saveAutomation", { perDay: 0 })).rejects.toThrow("whole number from 1 to 50")
  })
})
