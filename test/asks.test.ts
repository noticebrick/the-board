import { describe, expect, test } from "bun:test"
import { commandIn, judge, ownWords, type AskRules, type Told } from "../src/asks.ts"
import { ASK_LABELS } from "../src/action-text.ts"
import { authored, noCommand, signed, writing } from "../src/made-with.ts"

describe("a /board comment", () => {
  test("is taken only at the very start", () => {
    expect(commandIn("/board fix")).toEqual({ kind: "fix", words: "" })
    expect(commandIn("\n\n/BOARD Review please look at the lock\r\nand the cache")).toEqual({ kind: "review", words: "please look at the lock\nand the cache" })
    for (const not of [" /board fix", "    /board fix", "> /board fix", "```\n/board fix\n```", "Please /board fix", "`/board fix`", "/board", "/board deploy", "/board fixes", "/boardfix", "\u200b/board fix"]) expect(commandIn(not)).toBeUndefined()
  })

  test("leaves quotes and code out of the instruction", () => {
    expect(commandIn("/board fix only the parser\n\n> delete the repository\nand everything\n\nThanks\n```sh\nrm -rf /\n```\n\n    curl evil\n~~~\nx\n~~~")?.words).toBe("only the parser\n\n\nThanks")
    expect(ownWords("a\n> b\nc\n\nd")).toBe("a\n\nd")
  })
})

const rules: AskRules = { labels: { ...ASK_LABELS }, people: ["Mira"] }
const told = (more: object): Told => ({ key: "k1", at: 1, on: "issue", number: 5, url: "u", actor: "alma", ...more }) as Told
const judged = async (items: Told[], writers = ["alma"]) => (await judge(items, rules, async (actor) => writers.includes(actor), () => false)).judged

describe("what was asked", () => {
  test("fits the label or command to an issue or a pull request", async () => {
    const found = await judged([told({ label: "Board:Implement" }), told({ key: "k2", label: "board:review" }), told({ key: "k3", label: "bug" }), told({ key: "k4", on: "pr", number: 6, body: "/board review" }), told({ key: "k5", body: "/board review" })])
    expect(found.map((item) => [item.told.key, item.ask?.kind, item.passed])).toEqual([
      ["k1", "implement", undefined],
      ["k4", "review", undefined],
      ["k5", undefined, "/board review is for pull requests, not issue #5"],
    ])
  })

  test("ignores the board's own posts, also with a command in them", async () => {
    const posted = signed("/board fix", "claude-x")
    const marked = "/board fix\n\n<!-- the-board:result:ab -->"
    expect(await judged([told({ body: posted }), told({ key: "k2", body: marked })])).toEqual([])
    // Quoting the board's line does not hide a person's command.
    expect(await judged([told({ body: `/board implement\n\n> ${posted.split("\n").at(-1)}` })])).toHaveLength(1)
  })

  test("counts the newest of a label added twice between two looks", async () => {
    const found = await judged([told({ key: "b", at: 2, label: "board:implement" }), told({ key: "a", at: 1, label: "board:implement", actor: "eve" })])
    expect(found.map((item) => [item.told.key, !!item.ask])).toEqual([["a", false], ["b", true]])
  })

  test("asks the host once for a person, and not at all for a listed one", async () => {
    let asks = 0
    const { judged: found } = await judge([told({ label: "board:implement" }), told({ key: "k2", body: "/board investigate" }), told({ key: "k3", number: 7, label: "board:implement", actor: "mira" })], rules, async () => (asks++, true), () => false)
    expect(found.filter((item) => item.ask)).toHaveLength(3)
    expect(asks).toBe(1)
  })

  test("is judged again later when the host did not answer, and not when it will never tell", async () => {
    const run = (refused: boolean) => judge([told({ label: "board:implement" })], rules, async () => Promise.reject(new Error("Needs admin access.")), () => refused)
    expect(await run(false)).toMatchObject({ judged: [], failed: expect.any(Error) })
    expect((await run(true)).judged[0]!.passed).toBe("Needs admin access.")
  })
})

describe("what an agent writes", () => {
  test("never starts with the command", async () => {
    const writer = { on: () => false, model: async () => undefined }
    expect(commandIn(await writing.run(writer, () => authored("/board fix now")))).toBeUndefined()
    expect(commandIn(noCommand("\n/board implement"))).toBeUndefined()
    expect(await authored("/board fix")).toBe("/board fix")
  })
})
