import { afterEach, describe, expect, test } from "bun:test"
import type { Question } from "../src/questions.js"
import { claim, createNotifier, createQuestionLog, keyOf, notifyState, questionFromHash, type Note, type NotifyEnv } from "../src/web/notify.js"

const question = (over: Partial<Question> = {}): Question => ({
  id: "q1",
  sessionID: "ses_alma",
  agent: "Alma",
  branch: null,
  question: "Which database?",
  context: "",
  options: [],
  status: "pending",
  answer: null,
  askedAt: 1000,
  answeredAt: null,
  thinking: false,
  delivered: false,
  thread: [],
  ...over,
})

const memory = () => {
  const values = new Map<string, string>()
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), removeItem: (key: string) => void values.delete(key) }
}

const open: { dispose(): void }[] = []
afterEach(() => open.splice(0).forEach((tab) => tab.dispose()))

/** One browser tab. Tabs that share `storage` are tabs of one browser. */
function tab(over: { storage?: ReturnType<typeof memory>; focused?: boolean; permission?: "default" | "granted" | "denied"; answer?: "granted" | "denied"; broken?: boolean; initial?: { id: string } } = {}) {
  const shown: (Note & { click: () => void })[] = []
  const state = { questions: [question()], merged: [] as { id: string; at: number; number: number; title: string; url: string }[], focused: over.focused ?? false, permission: over.permission ?? ("granted" as const), asked: 0 }
  let updated = () => {}
  const env: NotifyEnv = {
    secure: true,
    permission: () => state.permission,
    async requestPermission() {
      state.asked++
      state.permission = over.answer ?? "granted"
    },
    storage: over.storage ?? memory(),
    focused: () => state.focused,
    exclusive: async (run) => run(),
    async show(note, click) {
      if (over.broken) throw new TypeError("Illegal constructor")
      shown.push({ ...note, click })
    },
    onChange: () => () => {},
  }
  const notifier = createNotifier({
    env,
    read: async () => ({ directory: "/app", questions: state.questions, merged: state.merged }),
    onUpdated: (listener) => ((updated = listener), () => (updated = () => {})),
    initial: over.initial,
  })
  open.push(notifier)
  return { notifier, shown, state, env, ask: (next: Question) => ((state.questions = [...state.questions, next]), updated()), changed: () => updated() }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** Longer than the pause between two reads and the pause of a tab nobody looks at. */
const SETTLED = 3800

describe("the state of notifications", () => {
  test("says why there are none", () => {
    expect(notifyState({ secure: false, permission: "granted", chosen: true })).toBe("insecure")
    expect(notifyState({ secure: true, permission: undefined, chosen: true })).toBe("unsupported")
    expect(notifyState({ secure: true, permission: "denied", chosen: true })).toBe("blocked")
    expect(notifyState({ secure: true, permission: "granted", chosen: false })).toBe("off")
    expect(notifyState({ secure: true, permission: "default", chosen: true })).toBe("off")
    expect(notifyState({ secure: true, permission: "granted", chosen: true })).toBe("on")
  })

  test("permission is asked for by the toggle alone, and the choice is kept", async () => {
    const storage = memory()
    const first = tab({ storage, permission: "default" })
    expect(first.state.asked).toBe(0)
    expect(await first.notifier.toggle()).toBe("on")
    expect(first.state.asked).toBe(1)
    expect(tab({ storage }).notifier.state()).toBe("on")
    expect(await first.notifier.toggle()).toBe("off")
    expect(await first.notifier.toggle()).toBe("on")
    expect(first.state.asked).toBe(1)
  })

  test("a refusal shows as blocked", async () => {
    const page = tab({ permission: "default", answer: "denied" })
    expect(await page.notifier.toggle()).toBe("blocked")
    expect(await page.notifier.toggle()).toBe("blocked")
    expect(page.state.asked).toBe(1)
  })
})

describe("which questions", () => {
  test("only the ones that came up since the project was first read", () => {
    const log = createQuestionLog()
    expect(log.take("/app", [question()])).toEqual([])
    expect(log.take("/app", [question(), question({ id: "q3", askedAt: 3000 }), question({ id: "q2", askedAt: 2000 }), question({ id: "q4", status: "answered" })]).map((q) => q.id)).toEqual(["q2", "q3"])
    expect(log.take("/app", [question({ id: "q2", askedAt: 2000 })])).toEqual([])
    expect(log.take("/other", [question({ id: "q9" })])).toEqual([])
  })

  test("one tab claims a question, and the list stays short", () => {
    const storage = memory()
    expect(claim(storage, "a")).toBe(true)
    expect(claim(storage, "a")).toBe(false)
    for (let i = 0; i < 150; i++) claim(storage, `k${i}`)
    expect(JSON.parse(storage.getItem("the-board.notified")!)).toHaveLength(100)
    storage.setItem("the-board.notified", "not json")
    expect(claim(storage, "b")).toBe(true)
  })

  test("the address a notification opens names its question", () => {
    expect(questionFromHash("#question=q1&directory=%2Fwork%2Fmy%20app")).toEqual({ id: "q1", directory: "/work/my app" })
    expect(questionFromHash("#question=q1")).toEqual({ id: "q1", directory: undefined })
    expect(questionFromHash("")).toBeUndefined()
  })
})

describe("telling", () => {
  test("once for two tabs, not for what was open, and a click opens the question", async () => {
    const storage = memory()
    const tabs = [tab({ storage }), tab({ storage })]
    for (const { notifier } of tabs) await notifier.toggle()
    await wait(50)
    const clicked: unknown[] = []
    for (const { notifier } of tabs) notifier.onOpened((opened) => clicked.push(opened))
    const next = question({ id: "q2", question: "Ship it?", askedAt: 2000 })
    for (const { ask } of tabs) ask(next)
    await wait(SETTLED)
    const shown = tabs.flatMap((page) => page.shown)
    expect(shown).toHaveLength(1)
    expect(shown[0]).toMatchObject({ title: "Alma has a question", body: "Ship it?", tag: `the-board:${keyOf(next)}` })
    shown[0]!.click()
    expect(clicked).toEqual([{ id: "q2", directory: "/app" }])
  }, 10_000)

  test("nothing while the questions are on screen and focused, but on another tab of the board", async () => {
    const looking = tab({ focused: true })
    const elsewhere = tab({ focused: true })
    looking.notifier.showing("questions")
    elsewhere.notifier.showing("roadmap")
    for (const page of [looking, elsewhere]) await page.notifier.toggle()
    await wait(50)
    for (const page of [looking, elsewhere]) page.ask(question({ id: "q2", askedAt: 2000 }))
    await wait(SETTLED)
    expect(looking.shown).toHaveLength(0)
    expect(elsewhere.shown).toHaveLength(1)
  }, 10_000)

  test("a merge by the board, once for two tabs, and none from before notifications were on", async () => {
    const storage = memory()
    const tabs = [tab({ storage }), tab({ storage })]
    const merge = (id: string, at: number) => ({ id, at, number: 7, title: "Change 7", url: "https://host/me/app/pulls/7" })
    for (const page of tabs) page.state.merged = [merge("old", Date.now() - 60_000)]
    for (const { notifier } of tabs) await notifier.toggle()
    await wait(50)
    const next = merge("new", Date.now())
    for (const page of tabs) {
      page.state.merged = [...page.state.merged, next]
      page.changed()
    }
    await wait(SETTLED)
    expect(tabs.flatMap((page) => page.shown)).toMatchObject([{ title: "The board merged PR #7", body: "Change 7" }])
  }, 10_000)

  test("a browser that cannot show one says so", async () => {
    const page = tab({ broken: true })
    await page.notifier.toggle()
    await wait(50)
    page.ask(question({ id: "q2", askedAt: 2000 }))
    await wait(SETTLED)
    expect(page.notifier.state()).toBe("unsupported")
  }, 10_000)

  test("the question the page was opened for waits for the board", () => {
    const page = tab({ initial: { id: "q7" } })
    const opened: unknown[] = []
    page.notifier.onOpened((item) => opened.push(item))
    page.notifier.onOpened((item) => opened.push(item))
    expect(opened).toEqual([{ id: "q7" }])
  })
})
