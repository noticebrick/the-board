import { describe, expect, test } from "bun:test"
import type { Stop } from "../src/dispatches.ts"
import { judge, resetTime, type ModelError } from "../src/resume-error.ts"
import { resumeLine, shownStops } from "../src/resume-text.ts"
import { GIVE_UP_MS, LEAVE, LOST_MS, MOST_CUTS, MOST_RESUMES, PAUSES, ResumeControl, TRY_AGAIN, type ResumeHost, type ResumeSession, type Who } from "../src/resume.ts"

const NOW = Date.parse("2026-12-31T12:00:00Z")
const HOUR = 60 * 60_000
const down: ModelError = { type: "provider.internal", message: "Upstream Claude Max 5x failed: error code: 1033", status: 530 }
const gone: ModelError = { type: "provider.invalid-request", message: "Model 'claude-sonnet-5-6' does not exist or is unavailable", status: 404 }

describe("which errors pass by themselves", () => {
  const verdict = (error: ModelError) => judge(error, NOW).resume

  test("the two errors the human met", () => {
    expect(verdict(down)).toBe("soon")
    expect(verdict({ type: "provider.unknown", message: down.message })).toBe("soon")
    expect(verdict(gone)).toBe("listed")
    expect(verdict({ type: "provider.no-route", message: "Model unavailable: rig/opus" })).toBe("listed")
  })

  test("network, timeouts, 408, 429, 5xx, overloaded and tunnels", () => {
    for (const status of [408, 429, 500, 502, 503, 504, 520, 529, 530]) expect(verdict({ type: "provider.internal", message: `Provider request failed with HTTP ${status}`, status })).toBe("soon")
    expect(verdict({ type: "provider.transport", message: "Connection lost while reading the response: socket closed" })).toBe("soon")
    expect(verdict({ type: "provider.timeout", message: "The request timed out" })).toBe("soon")
    expect(verdict({ type: "provider.rate-limit", message: "Too many requests", status: 429, retryAfterMs: 30_000 })).toBe("soon")
    expect(verdict({ type: "provider.invalid-request", message: "The proxy says: Overloaded", status: 400 })).toBe("soon")
  })

  test("not wrong credentials, no credit, a long conversation, a refused request or what it does not know", () => {
    for (const error of [
      { type: "provider.auth", message: "invalid x-api-key", status: 401 },
      { type: "provider.auth", message: "Forbidden", status: 403 },
      { type: "provider.quota", message: "insufficient credit", status: 402 },
      { type: "provider.rate-limit", message: "Your credit balance is too low", status: 429 },
      { type: "provider.invalid-request", message: "prompt is too long: 240000 tokens > 200000 maximum", status: 400 },
      { type: "provider.internal", message: "context_length_exceeded", status: 500 },
      { type: "provider.invalid-request", message: "messages.0: unexpected role", status: 400 },
      { type: "provider.content-filter", message: "Blocked" },
      { type: "provider.transport", message: "self signed certificate in certificate chain" },
      { type: "provider.unknown", message: "Something odd" },
      { type: "unknown", message: "boom" },
    ])
      expect([error.message, verdict(error)]).toEqual([error.message, "no"])
  })

  test("a usage limit only with a time it resets", () => {
    expect(judge({ type: "provider.quota", message: "You hit your usage limit", status: 429, retryAfterMs: 5 * HOUR }, NOW)).toEqual({ resume: "after", at: NOW + 5 * HOUR })
    expect(judge({ type: "provider.quota", message: "Claude usage limit reached|1798729200", status: 429 }, NOW)).toEqual({ resume: "after", at: 1798729200_000 })
    expect(resetTime({ type: "x", message: "Weekly limit reached, resets 2027-01-02T08:00:00Z" }, NOW)).toBe(Date.parse("2027-01-02T08:00:00Z"))
    expect(resetTime({ type: "x", message: "Usage limit. Try again in 2 hours 30 minutes" }, NOW)).toBe(NOW + 2.5 * HOUR)
    expect(judge({ type: "provider.quota", message: "You hit your usage limit", status: 429 }, NOW).resume).toBe("no")
    expect(resetTime({ type: "x", message: "", retryAfterMs: 90 * 24 * HOUR }, NOW)).toBeUndefined()
  })
})

const memory = () => {
  const data = new Map<string, unknown>()
  return { get: async (key: string) => structuredClone(data.get(key)), set: async (key: string, value: unknown) => void data.set(key, structuredClone(value)) }
}

/** A board with its sessions, on a clock the test moves. */
function rig(storage = memory(), start = NOW) {
  const clock = { now: start }
  const sessions = new Map<string, ResumeSession & { who?: Who; model?: { provider: string; model: string } }>()
  const sent: { sessionID: string; text: string; quiet: boolean }[] = []
  const records: string[] = []
  const questions: { id: string; sessionID: string; question: string; context: string; options: string[] }[] = []
  const closed: string[] = []
  const left: string[] = []
  const flags = { enabled: true, holding: false, standby: false, may: "go" as "go" | "wait" | "drop" | "spent", listed: true }
  const control = new ResumeControl({ now: () => clock.now, random: () => 0.5 })
  const host: ResumeHost = {
    projectID: "p",
    directory: "/work",
    storage,
    enabled: () => flags.enabled,
    holding: () => flags.holding,
    standby: () => flags.standby,
    session: async (id) => (sessions.has(id) ? sessions.get(id)! : null),
    who: async (id) => sessions.get(id)?.who,
    model: async (id) => sessions.get(id)?.model,
    listed: async () => flags.listed,
    may: async () => flags.may,
    send: async (sessionID, text, quiet) => void sent.push({ sessionID, text, quiet }),
    record: async (_sessionID, agent, text) => void records.push(`${agent}: ${text}`),
    ask: async (sessionID, question, context, options) => {
      const id = `q${questions.length + 1}`
      questions.push({ id, sessionID, question, context, options: options.map((option) => option.label) })
      return id
    },
    close: async (id) => void closed.push(id),
    left: (stop) => void left.push(stop.sessionID),
    changed: () => {},
  }
  const add = (id: string, who: Partial<Who> = {}, provider = "anthropic") => {
    sessions.set(id, { time: { busy: clock.now - 1000, idle: clock.now }, outcome: "failed", who: { agent: id, root: id, ...who }, model: { provider, model: "sonnet" } })
  }
  let stops = 0
  const fail = (sessionID: string, error: ModelError = down) => {
    const session = sessions.get(sessionID)!
    session.time = { busy: clock.now - 10, idle: clock.now }
    session.outcome = "failed"
    const stop: Stop = { id: `stop${++stops}`, sessionID, how: "failed", detail: error.message }
    return control.failed("p", stop, error)
  }
  /** Moves the clock and lets the board look. */
  const pass = async (ms: number) => {
    clock.now += ms
    await control.tick()
  }
  /** The turn the board started gets an answer. */
  const answer = async (sessionID: string, provider = "anthropic") => {
    await control.started(sessionID)
    control.request(sessionID, provider, "sonnet")
    clock.now += 10
    await control.answered(sessionID)
  }
  const woken = () => sent.filter((message) => !message.quiet).map((message) => message.sessionID)
  return { control, host, clock, sessions, sent, records, questions, closed, left, flags, storage, add, fail, pass, answer, woken, attach: () => control.attach(host) }
}

const board = async (...agents: string[]) => {
  const r = rig()
  await r.attach()
  for (const id of agents) r.add(id)
  return r
}

const MINUTE = 60_000

describe("an agent that a provider error stopped", () => {
  test("is continued after a pause, once, and told to check what is done", async () => {
    const r = await board("alma")
    expect(await r.fail("alma")).toBe(true)
    expect(r.control.holds("alma")).toBe(true)
    expect(r.records).toEqual(["alma: Stopped on a provider error, trying again in under a minute: Upstream Claude Max 5x failed: error code: 1033"])
    await r.pass(MINUTE / 2)
    expect(r.sent).toEqual([])
    await r.pass(MINUTE)
    await r.pass(MINUTE)
    expect(r.woken()).toEqual(["alma"])
    expect(r.sent[0]!.text).toContain("# Provider Error")
    expect(r.sent[0]!.text).toContain("error code: 1033")
    expect(r.sent[0]!.text).toContain("Check what is already done")
    expect(r.records.at(-1)).toBe("alma: Continued after a provider error")
    await r.answer("alma")
    expect(r.control.holds("alma")).toBe(false)
  })

  test("is heard of once, however many plugin instances hear it", async () => {
    const r = await board("alma")
    const stop: Stop = { id: "one", sessionID: "alma", how: "failed" }
    expect(await Promise.all([r.control.failed("p", stop, down), r.control.failed("p", stop, down)])).toEqual([true, true])
    expect(r.records.length).toBe(1)
  })

  test("is said to have stopped once when something else wakes it into the same outage", async () => {
    const r = await board("alma")
    await r.fail("alma")
    r.clock.now += 3000
    await r.control.started("alma")
    await r.fail("alma")
    expect(r.records.length).toBe(1)
    await r.pass(2 * MINUTE)
    expect(r.woken()).toEqual(["alma"])
  })

  test("waits longer after each try, and the human is asked after the last", async () => {
    const r = await board("alma")
    await r.fail("alma")
    for (const [index, pause] of PAUSES.entries()) {
      await r.pass(pause - 1000)
      expect(r.woken().length).toBe(index)
      await r.pass(2000)
      expect(r.woken().length).toBe(index + 1)
      await r.control.started("alma")
      await r.fail("alma")
    }
    expect(r.questions.map((q) => q.options)).toEqual([[TRY_AGAIN, LEAVE]])
    expect(r.questions[0]!.question).toBe("Still stopped: alma")
    expect(r.questions[0]!.context).toContain("Gave up after 15 tries")
    expect(r.left).toEqual(["alma"])
    expect(r.control.view("p").alma![0]).toMatchObject({ state: "stopped", why: expect.stringContaining("Gave up") })
    // Its question is open: whoever else recovers agents waits.
    expect(r.control.holds("alma")).toBe(true)
    await r.pass(HOUR)
    expect(r.woken().length).toBe(PAUSES.length)
    // Another failure is not taken on again.
    expect(await r.fail("alma")).toBe(false)
  })

  test("is given up after the longest time too", async () => {
    const r = await board("alma")
    await r.fail("alma")
    await r.pass(2 * MINUTE)
    await r.control.started("alma")
    await r.fail("alma")
    await r.pass(GIVE_UP_MS)
    expect(r.questions.length).toBe(1)
    expect(r.woken().length).toBe(1)
  })

  test("goes on when the human says to try again, and stays stopped when they say to leave it", async () => {
    const r = await board("alma", "bo")
    r.add("bo", {}, "openai")
    for (const id of ["alma", "bo"]) {
      await r.fail(id)
      await r.pass(2 * MINUTE)
      await r.control.started(id)
      await r.fail(id)
    }
    await r.pass(GIVE_UP_MS)
    expect(r.questions.length).toBe(2)
    expect(await r.control.question(r.questions[0]!.id, TRY_AGAIN)).toBe(true)
    expect(await r.control.question(r.questions[1]!.id, LEAVE)).toBe(true)
    r.sent.length = 0
    await r.pass(1000)
    expect(r.woken()).toEqual(["alma"])
    expect(r.control.holds("bo")).toBe(false)
    expect(r.control.view("p").bo![0]!.state).toBe("stopped")
    expect(await r.control.question("another", TRY_AGAIN)).toBe(false)
  })

  test("hands the human's own words to the agent", async () => {
    const r = await board("alma")
    await r.fail("alma")
    await r.pass(2 * MINUTE)
    await r.control.started("alma")
    await r.fail("alma")
    await r.pass(GIVE_UP_MS)
    expect(await r.control.question(r.questions[0]!.id, "Use the other model")).toBe(false)
    expect(r.control.holds("alma")).toBe(false)
  })

  test("waits for the reset time of a usage limit", async () => {
    const r = await board("alma")
    await r.fail("alma", { type: "provider.quota", message: "usage limit reached", status: 429, retryAfterMs: 5 * HOUR })
    expect(r.control.view("p").alma![0]).toMatchObject({ limit: true, at: NOW + 5 * HOUR })
    expect(resumeLine(r.control.view("p").alma![0]!, NOW)).toBe("Usage limit, trying again in 5 h")
    await r.pass(5 * HOUR - 1000)
    expect(r.woken()).toEqual([])
    await r.pass(2000)
    expect(r.woken()).toEqual(["alma"])
    expect(r.sent[0]!.text).toContain("The limit has reset.")
  })

  test("is left alone for an error that does not pass, which the board shows", async () => {
    const r = await board("alma")
    expect(await r.fail("alma", { type: "provider.auth", message: "invalid x-api-key", status: 401 })).toBe(false)
    expect(r.control.holds("alma")).toBe(false)
    expect(r.control.view("p").alma![0]).toEqual({ sessionID: "alma", state: "stopped", error: "invalid x-api-key", why: "The credentials were refused." })
    await r.pass(HOUR)
    expect(r.sent).toEqual([])
    expect(shownStops({ busy: true, resume: r.control.view("p").alma })).toEqual([])
    await r.control.started("alma")
    expect(r.control.view("p")).toEqual({})
  })

  test("is continued for a model the provider misses only while OpenCode lists it", async () => {
    const r = await board("alma", "bo")
    await r.fail("alma", gone)
    r.flags.listed = false
    expect(await r.fail("bo", gone)).toBe(false)
    expect(r.control.view("p").bo![0]!.why).toBe("OpenCode no longer lists the model.")
    await r.pass(2 * MINUTE)
    expect(r.woken()).toEqual([])
    expect(r.control.view("p").alma![0]!.why).toBe("OpenCode no longer lists the model.")
    expect(r.left).toEqual(["alma"])
  })

  test("nothing when the setting is off, or another server runs the board", async () => {
    const r = await board("alma")
    r.flags.enabled = false
    expect(await r.fail("alma")).toBe(false)
    r.flags.enabled = true
    r.flags.standby = true
    expect(await r.fail("alma")).toBe(false)
    expect(r.control.view("p")).toEqual({})
  })

  test("is let go when the setting is turned off", async () => {
    const r = await board("alma")
    await r.fail("alma")
    r.flags.enabled = false
    await r.pass(HOUR)
    expect(r.control.view("p")).toEqual({})
    expect(r.left).toEqual(["alma"])
    expect(r.sent).toEqual([])
  })

  test("is nobody the board does not know", async () => {
    const r = await board("alma")
    r.sessions.get("alma")!.who = undefined
    expect(await r.fail("alma")).toBe(false)
  })
})

describe("waiting is over", () => {
  test("when the human writes, stops it, or archives it, and when it works again", async () => {
    const r = await board("alma", "bo", "cy", "dee")
    for (const id of ["alma", "bo", "cy", "dee"]) await r.fail(id)
    await r.control.wrote("alma")
    await r.control.interrupted("bo", "user")
    await r.control.gone("cy")
    await r.control.started("dee")
    await r.pass(HOUR)
    expect(r.sent).toEqual([])
    expect(r.control.view("p")).toEqual({})
  })

  test("when it had a turn or was archived without the board hearing", async () => {
    const r = await board("alma", "bo")
    await r.fail("alma")
    await r.fail("bo")
    r.sessions.get("alma")!.time = { busy: r.clock.now + 5, idle: r.clock.now + 10 }
    r.sessions.get("bo")!.time!.archived = r.clock.now
    await r.pass(HOUR)
    expect(r.sent).toEqual([])
    expect(r.control.view("p")).toEqual({})
  })

  test("not for a turn that OpenCode cut off", async () => {
    const r = await board("alma")
    await r.fail("alma")
    await r.pass(2 * MINUTE)
    await r.control.started("alma")
    r.sessions.get("alma")!.time = { busy: r.clock.now, idle: r.clock.now }
    await r.control.interrupted("alma", "shutdown")
    await r.pass(HOUR)
    expect(r.woken()).toEqual(["alma", "alma"])
  })
})

describe("a try that is cut off", () => {
  /** The turn the board started begins, and OpenCode cuts it off. */
  const cut = async (r: ReturnType<typeof rig>, reason: string) => {
    await r.control.started("alma")
    r.sessions.get("alma")!.time = { busy: r.clock.now, idle: r.clock.now }
    await r.control.interrupted("alma", reason)
  }

  test("for inactivity counts as failed: the next one waits, and after the last the human is asked", async () => {
    const r = await board("alma")
    await r.fail("alma")
    for (let i = 0; i < 2 * MOST_RESUMES; i++) {
      await r.pass(16 * MINUTE)
      const woken = r.woken().length
      await cut(r, "inactivity")
      await r.pass(1000)
      expect(r.woken().length).toBe(woken)
    }
    expect(r.woken().length).toBe(MOST_RESUMES)
    expect(r.questions.length).toBe(1)
  })

  test("by one shutdown costs no try, and waits a pause", async () => {
    const r = await board("alma")
    await r.fail("alma")
    await r.pass(16 * MINUTE)
    await cut(r, "shutdown")
    await r.pass(1000)
    expect(r.woken().length).toBe(1)
    for (let i = 0; i < 2 * MOST_RESUMES; i++) {
      await r.pass(16 * MINUTE)
      await cut(r, "inactivity")
    }
    expect(r.woken().length).toBe(MOST_RESUMES + 1)
  })

  test("by shutdowns in a row is not continued into another", async () => {
    const r = await board("alma")
    await r.fail("alma")
    for (let i = 0; i < 2 * MOST_CUTS; i++) {
      await r.pass(16 * MINUTE)
      await cut(r, "shutdown")
    }
    expect(r.woken().length).toBe(MOST_CUTS)
    expect(r.control.view("p").alma![0]).toMatchObject({ state: "stopped", why: expect.stringContaining("shut down") })
    await r.control.act("p", "alma", "now")
    await cut(r, "shutdown")
    await r.pass(16 * MINUTE)
    expect(r.woken().length).toBe(MOST_CUTS + 2)
  })

  test("by shutdowns counts them across provider errors, and anew after an answer", async () => {
    const r = await board("alma")
    const shutDown = async (times: number) => {
      for (let i = 0; i < times; i++) {
        await r.pass(16 * MINUTE)
        await cut(r, "shutdown")
        await r.pass(16 * MINUTE)
        await r.control.started("alma")
        await r.fail("alma")
      }
    }
    await r.fail("alma")
    await shutDown(MOST_CUTS - 1)
    await r.pass(16 * MINUTE)
    await r.answer("alma")
    await r.fail("alma")
    await shutDown(MOST_CUTS)
    const woken = r.woken().length
    await r.pass(16 * MINUTE)
    expect(r.woken().length).toBe(woken)
    expect(r.control.view("p").alma![0]).toMatchObject({ state: "stopped", why: expect.stringContaining("shut down") })
  })

  test("no try is sent by itself past the most, however the earlier ones ended", async () => {
    const r = await board("alma")
    await r.fail("alma")
    for (let i = 0; i < 2 * MOST_RESUMES; i++) {
      await r.pass(16 * MINUTE)
      await r.pass(LOST_MS)
    }
    expect(r.woken().length).toBe(MOST_RESUMES)
    expect(r.control.view("p").alma![0]).toMatchObject({ state: "stopped", why: expect.stringContaining(`${MOST_RESUMES} tries`) })
  })
})

describe("a failure the board cannot save", () => {
  test("is not continued later, since its stop was told", async () => {
    const storage = memory()
    const save = storage.set
    const r = rig(storage)
    await r.attach()
    r.add("alma")
    storage.set = async () => {
      throw new Error("disk full")
    }
    await expect(r.fail("alma")).rejects.toThrow("disk full")
    storage.set = save
    expect(r.control.holds("alma")).toBe(false)
    await r.pass(HOUR)
    expect(r.woken()).toEqual([])
    expect(r.control.view("p")).toEqual({})
  })

  test("of a subagent takes back what its main agent was told", async () => {
    const storage = memory()
    const r = rig(storage)
    await r.attach()
    r.add("alma")
    r.add("sub", { agent: "alma", root: "alma", parent: "alma", subagent: "Search the code" })
    storage.set = async () => {
      throw new Error("disk full")
    }
    await expect(r.fail("sub")).rejects.toThrow("disk full")
    expect(r.sent.at(-1)).toEqual({ sessionID: "alma", quiet: true, text: expect.stringContaining("# Subagent Not Continued") })
  })
})

describe("an agent that may not be continued any more", () => {
  test("is dropped with a line saying why, as it fails or while it waits", async () => {
    const r = await board("alma", "bo")
    await r.fail("bo")
    r.flags.may = "spent"
    expect(await r.fail("alma")).toBe(false)
    await r.pass(2 * MINUTE)
    expect(r.woken()).toEqual([])
    expect(r.records.filter((line) => line.includes("Not continued"))).toEqual(["alma: Not continued: It is past its spending limit.", "bo: Not continued: It is past its spending limit."])
    r.flags.may = "drop"
    expect(await r.fail("alma")).toBe(false)
    expect(r.records.at(-1)).toBe("alma: Not continued: Its goal has moved on.")
  })
})

describe("a waiting subagent that may not be continued any more", () => {
  test("gives its main agent a turn, but not one that is past its spending limit", async () => {
    for (const [may, quiet] of [["spent", true], ["drop", false]] as const) {
      const r = await board("alma")
      r.add("sub", { agent: "alma", root: "alma", parent: "alma", subagent: "Search the code" })
      await r.fail("sub")
      r.flags.may = may
      await r.pass(2 * MINUTE)
      expect(r.sent.at(-1)).toEqual({ sessionID: "alma", quiet, text: expect.stringContaining("# Subagent Not Continued") })
      expect(r.woken()).toEqual(quiet ? [] : ["alma"])
    }
  })
})

describe("several agents of one provider", () => {
  test("one tries, and the others go on once it gets an answer", async () => {
    const r = await board("alma", "bo", "cy")
    r.add("cy", {}, "openai")
    for (const id of ["alma", "bo", "cy"]) await r.fail(id)
    await r.pass(2 * MINUTE)
    await r.pass(5000)
    expect(r.woken().toSorted()).toEqual(["alma", "cy"])
    expect(r.control.view("p").bo![0]!.at).toBeUndefined()
    expect(resumeLine(r.control.view("p").bo![0]!, r.clock.now)).toBe("Provider error, waiting for the provider")
    await r.answer("alma")
    await r.pass(5000)
    expect(r.woken().toSorted()).toEqual(["alma", "bo", "cy"])
  })

  test("another takes the next try", async () => {
    const r = await board("alma", "bo")
    await r.fail("alma")
    await r.fail("bo")
    await r.pass(2 * MINUTE)
    await r.control.started("alma")
    await r.fail("alma")
    await r.pass(3 * MINUTE)
    expect(r.woken()).toEqual(["alma", "bo"])
  })

  test("one whose own try failed waits longer each time, though others get answers", async () => {
    const r = await board("alma", "bo")
    await r.fail("alma")
    const answers = async () => {
      r.clock.now += 10
      r.control.request("bo", "anthropic", "sonnet")
      await r.control.answered("bo")
    }
    // Never tried: it goes as soon as the provider answers someone.
    await answers()
    await r.pass(1000)
    expect(r.woken().length).toBe(1)
    for (const [index, pause] of [PAUSES[1]!, PAUSES[2]!].entries()) {
      await r.control.started("alma")
      await r.fail("alma")
      await answers()
      await r.pass(pause - 5000)
      expect(r.woken().length).toBe(index + 1)
      await r.pass(10_000)
      expect(r.woken().length).toBe(index + 2)
    }
  })

  test("an answer to any of them frees the rest", async () => {
    const r = await board("alma", "bo")
    r.control.request("bo", "anthropic", "sonnet")
    await r.fail("alma")
    await r.pass(1000)
    r.control.request("bo", "anthropic", "sonnet")
    await r.control.answered("bo")
    await r.pass(1000)
    expect(r.woken()).toEqual(["alma"])
  })

  test("an answer heard after the session asked again does not vouch for the newer request", async () => {
    const r = await board("alma", "bo")
    r.control.request("bo", "anthropic", "sonnet")
    await r.fail("alma")
    const ended = r.clock.now
    r.clock.now += 5
    r.control.request("bo", "anthropic", "sonnet")
    await r.control.answered("bo", ended)
    await r.pass(1000)
    expect(r.woken()).toEqual([])
  })
})

describe("what holds a try back", () => {
  test("a waiting restart, the limit on agents at work and a goal", async () => {
    const r = await board("alma")
    await r.fail("alma")
    r.flags.holding = true
    await r.pass(2 * MINUTE)
    r.flags.holding = false
    r.flags.may = "wait"
    await r.pass(MINUTE)
    expect(r.sent).toEqual([])
    r.flags.may = "go"
    await r.pass(1000)
    expect(r.woken()).toEqual(["alma"])
  })

  test("a goal that moved on takes its agent out", async () => {
    const r = await board("alma")
    await r.fail("alma")
    r.flags.may = "drop"
    await r.pass(2 * MINUTE)
    expect(r.sent).toEqual([])
    expect(r.control.view("p")).toEqual({})
  })
})

describe("after a restart of OpenCode", () => {
  test("what waited is continued, and what was sent is not sent twice", async () => {
    const first = await board("alma", "bo")
    first.add("bo", {}, "openai")
    await first.fail("alma")
    await first.pass(2 * MINUTE)
    await first.fail("bo")
    expect(first.woken()).toEqual(["alma"])

    const second = rig(first.storage, first.clock.now)
    for (const [id, session] of first.sessions) second.sessions.set(id, session)
    await second.attach()
    expect(second.control.holds("alma")).toBe(true)
    expect(second.control.holds("bo")).toBe(true)
    await second.pass(2 * MINUTE)
    expect(second.woken()).toEqual(["bo"])
  })

  test("a message that started nothing is sent again after a pause", async () => {
    const r = await board("alma")
    await r.fail("alma")
    await r.pass(2 * MINUTE)
    await r.pass(LOST_MS)
    await r.pass(3 * MINUTE)
    expect(r.woken()).toEqual(["alma", "alma"])
  })
})

describe("a subagent that a provider error stopped", () => {
  const family = async () => {
    const r = await board("alma")
    r.add("sub", { agent: "alma", root: "alma", parent: "alma", subagent: "Search the code" })
    return r
  }

  test("is continued by the board, and its main agent is told first to leave it", async () => {
    const r = await family()
    expect(await r.fail("sub")).toBe(true)
    expect(r.sent).toEqual([{ sessionID: "alma", quiet: true, text: expect.stringContaining('A provider error stopped your subagent "Search the code" (sub)') }])
    expect(r.control.holds("alma")).toBe(true)
    expect(r.control.view("p").alma![0]).toMatchObject({ sessionID: "sub", subagent: "Search the code", state: "waiting" })
    await r.pass(2 * MINUTE)
    expect(r.woken()).toEqual(["sub"])
    await r.control.started("sub")
    await r.fail("sub")
    expect(r.sent.filter((message) => message.sessionID === "alma").length).toBe(1)
  })

  test("goes after its main agent, which hears that the board continues it", async () => {
    const r = await family()
    await r.fail("sub")
    await r.fail("alma")
    await r.pass(2 * MINUTE)
    expect(r.woken()).toEqual(["alma"])
    expect(r.sent.at(-1)!.text).toContain('The board continues your subagent "Search the code" by itself')
    await r.answer("alma")
    await r.pass(5000)
    expect(r.woken()).toEqual(["alma", "sub"])
  })

  test("is the main agent's again when the human stops trying", async () => {
    const r = await family()
    await r.fail("sub")
    await r.control.act("p", "sub", "stop")
    expect(r.sent.at(-1)).toEqual({ sessionID: "alma", quiet: false, text: expect.stringContaining("# Subagent Not Continued") })
    await r.pass(HOUR)
    expect(r.woken()).toEqual(["alma"])
    expect(await r.fail("sub")).toBe(false)
  })

  test("is dropped with its own subagent's when the human stops the main agent", async () => {
    const r = await family()
    r.add("deep", { agent: "alma", root: "alma", parent: "sub", subagent: "Read the docs" })
    await r.fail("deep")
    await r.control.interrupted("alma", "user")
    await r.pass(HOUR)
    expect(r.woken()).toEqual([])
    expect(r.control.view("p")).toEqual({})
  })

  test("is dropped when the human stops or archives its main agent", async () => {
    const r = await family()
    await r.fail("sub")
    await r.control.interrupted("alma", "user")
    await r.pass(HOUR)
    expect(r.woken()).toEqual([])
    await r.fail("sub")
    await r.control.gone("alma")
    expect(r.control.view("p")).toEqual({})
  })
})

describe("the human's buttons", () => {
  test("continue at once", async () => {
    const r = await board("alma")
    await r.fail("alma")
    await r.control.act("p", "alma", "now")
    expect(r.woken()).toEqual(["alma"])
    await expect(r.control.act("other", "alma", "now")).rejects.toThrow("not waiting")
  })

  test("try an error that the board would not", async () => {
    const r = await board("alma")
    await r.fail("alma", { type: "provider.auth", message: "invalid x-api-key", status: 401 })
    await r.control.act("p", "alma", "now")
    expect(r.woken()).toEqual(["alma"])
  })

  test("leave it stopped", async () => {
    const r = await board("alma")
    await r.fail("alma")
    await r.control.act("p", "alma", "stop")
    await r.pass(HOUR)
    expect(r.sent).toEqual([])
    expect(r.left).toEqual(["alma"])
    expect(r.control.holds("alma")).toBe(false)
    expect(r.control.view("p").alma![0]).toMatchObject({ state: "stopped", why: "You stopped it." })
  })
})
