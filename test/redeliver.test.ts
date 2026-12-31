import { afterAll, describe, expect, spyOn, test } from "bun:test"
import { closeWorlds, sleep, world } from "./world.ts"

afterAll(closeWorlds)

async function asked() {
  const w = await world()
  const alma = w.session("alma")
  await w.call("board_ask", alma, { question: "Which one?", context: "", options: [{ label: "A", recommended: true }] })
  const [question] = (await w.rpc("list")).questions
  const { get, set } = w.storage
  /** A round of redelivery, as after a tool call. */
  const round = async () => {
    for (const after of w.hooks.get("execute.after")!) after({ id: "call", sessionID: alma, tool: "read" })
    await sleep(700)
  }
  const sent = () => w.prompts.filter((item) => item.sessionID === alma && item.text.includes("# Question Answered")).length
  const delivered = async () => ((await get(`questions/${w.projectID}`)) as any[])[0].delivered
  return { w, alma, question, get, set, round, sent, delivered }
}

describe("an answer while storage fails", () => {
  test("is not sent again when only marking it as sent failed", async () => {
    const { w, question, set, round, sent, delivered } = await asked()
    const log = spyOn(console, "error").mockImplementation(() => {})
    try {
      w.storage.set = async (key, value) => {
        if (key.startsWith("questions/") && (value as any[]).every((item) => item.delivered)) throw new Error("disk full")
        return set(key, value)
      }
      await w.rpc("answer", { id: question.id, answer: "A" })
      await sleep(200)
      await round()
      await round()
      expect(sent()).toBe(1)
      expect(await delivered()).toBe(false)
      expect(log.mock.calls.flat().join(" ")).toContain("disk full")
      w.storage.set = set
      await round()
      await round()
      expect(sent()).toBe(1)
      expect(await delivered()).toBe(true)
    } finally {
      log.mockRestore()
    }
  })

  test("is logged, and goes out once storage answers again", async () => {
    const { w, question, get, round, sent, delivered } = await asked()
    const log = spyOn(console, "error").mockImplementation(() => {})
    try {
      // Stored by another server, so this one has yet to send it.
      const stored = (await get(`questions/${w.projectID}`)) as any[]
      Object.assign(stored[0], { status: "answered", answer: "A", delivered: false })
      await w.storage.set(`questions/${w.projectID}`, stored)
      w.storage.get = async (key) => {
        if (key.startsWith("questions/")) throw new Error("no answer from storage")
        return get(key)
      }
      await round()
      expect(sent()).toBe(0)
      expect(log.mock.calls.flat().join(" ")).toContain("no answer from storage")
      w.storage.get = get
      await round()
      await sleep(200)
      expect(sent()).toBe(1)
      expect(await delivered()).toBe(true)
      expect(question.id).toBe(stored[0].id)
    } finally {
      log.mockRestore()
    }
  })
})
