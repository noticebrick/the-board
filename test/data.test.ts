import { describe, expect, test } from "bun:test"
import { NameStore } from "../src/names.ts"
import { QuestionStore } from "../src/questions.ts"
import { BoardStore } from "../src/store.ts"
import { TaskStore } from "../src/tasks.ts"
import { registerTaskTools } from "../src/tools/tasks.ts"

// Like the server's key-value table: every read and write is a copy that takes a moment.
const storage = () => {
  const data = new Map<string, string>()
  return {
    get: async (key: string) => {
      const value = data.get(key)
      await Bun.sleep(1)
      return value === undefined ? undefined : JSON.parse(value)
    },
    set: async (key: string, value: unknown) => {
      const text = JSON.stringify(value)
      await Bun.sleep(1)
      data.set(key, text)
    },
  }
}

let keys = 0
const unique = () => `data-test-${++keys}`

const ask = (store: QuestionStore, question: string) =>
  store.ask({ sessionID: "s", agent: "Alma", branch: null, question, context: "", options: [{ label: "Yes", recommended: true }] })

// The main folder and each worktree load the plugin on their own, over one storage.
describe("several plugin instances of one project", () => {
  const two = <S>(Store: new (storage: any, key: string) => S): [S, S] => {
    const shared = storage()
    const key = unique()
    return [new Store(shared, key), new Store(shared, key)]
  }

  test("tasks added at the same moment are all kept", async () => {
    const [a, b] = two(TaskStore)
    await Promise.all([a.upsert({ id: "one", title: "One", status: "working" }, "s"), b.upsert({ id: "two", title: "Two", status: "working" }, "t")])
    expect((await a.list()).map((t) => t.id).sort()).toEqual(["one", "two"])
  })

  test("PRs added at the same moment are all kept", async () => {
    const [a, b] = two(BoardStore)
    const pr = (n: number) => ({ url: `https://github.com/o/r/pull/${n}`, task: "t", title: "T", state: "waiting_review" as const })
    await Promise.all([a.update(pr(1), "s"), b.update(pr(2), "t")])
    expect((await a.list()).map((e) => e.pr).sort()).toEqual([1, 2])
  })

  test("an answer is kept when another agent asks at the same moment", async () => {
    const [a, b] = two(QuestionStore)
    const first = await ask(a, "First?")
    await Promise.all([a.close(first.id, { status: "answered", answer: "Yes" }), ask(b, "Second?")])
    expect((await a.get(first.id))?.answer).toBe("Yes")
    expect(await a.list()).toHaveLength(2)
  })

  test("two new agents at the same moment keep both names", async () => {
    const [a, b] = two(NameStore)
    const exists = async () => true
    const given = await Promise.all([a.assign("ses_one", exists), b.assign("ses_two", exists)])
    expect(await a.all()).toEqual({ ses_one: given[0], ses_two: given[1] })
  })
})

describe("questions", () => {
  test("one that still waits survives any number of later ones", async () => {
    const store = new QuestionStore(storage(), unique())
    const waiting = await ask(store, "Waiting?")
    const unsent = await ask(store, "Unsent?")
    await store.close(unsent.id, { status: "answered", answer: "Yes" })
    for (let i = 0; i < 101; i++) {
      const later = await ask(store, `Later ${i}?`)
      await store.close(later.id, { status: "dismissed" })
      await store.markDelivered(later.id)
    }
    expect((await store.get(waiting.id))?.status).toBe("pending")
    expect((await store.undelivered()).map((q) => q.id)).toEqual([unsent.id])
    expect(await store.list()).toHaveLength(100)
  }, 30_000)
})

describe("names", () => {
  test("no two agents share a name once every name is taken", async () => {
    const data = new Map<string, unknown>()
    const store = new NameStore({ get: async (key) => data.get(key), set: async (key, value) => void data.set(key, value) }, unique())
    for (let i = 0; i < 700; i++) await store.assign(`ses_${i}`, async () => true)
    const names = Object.values(await store.all())
    expect(new Set(names).size).toBe(names.length)
  })
})

describe("board_task_list", () => {
  const list = async (tasks: TaskStore) => {
    const tools: Record<string, { execute: (input: unknown, context: unknown) => Promise<{ content: string }> }> = {}
    registerTaskTools({ add: (tool: any) => (tools[tool.name] = tool) } as any, {
      tasks,
      store: { list: async () => [] },
      notify: () => {},
      names: { all: async () => ({ s: "Alma" }), assign: async () => "Alma" },
      owner: async (sessionID: string) => ({ sessionID }),
      sessionInfo: async () => ({}),
    } as any)
    return (await tools.board_task_list!.execute({}, { sessionID: "s" })).content
  }

  test("shows an open subtask of an archived task", async () => {
    const tasks = new TaskStore(storage(), unique())
    await tasks.upsert({ id: "root", title: "Root", status: "completed" }, "s")
    await tasks.upsert({ id: "child", title: "Child", status: "completed", parent: "root" }, "s")
    await tasks.archive("root")
    await tasks.upsert({ id: "child", title: "Child", status: "working" }, "s")
    await tasks.upsert({ id: "follow-up", title: "Follow up", status: "pending", parent: "root" }, "s")
    const out = await list(tasks)
    expect(out).toContain("child [working]")
    expect(out).toContain("follow-up [pending]")
  })
})
