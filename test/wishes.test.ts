import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { wakeText, type Question } from "../src/questions.ts"
import { WishStore } from "../src/wish-store.ts"
import { cleanWish, MAX_PROJECT_WISHES, MAX_WISHES, wishText } from "../src/wishes.ts"

const store = () => new WishStore(join(mkdtempSync(join(tmpdir(), "board-wishes-")), "wishes.json"))

describe("standing wishes", () => {
  test("a project sees the wishes for every project and its own", () => {
    const wishes = store()
    wishes.save("a", { text: "Only here", project: true })
    wishes.save("a", { text: "Everywhere", project: false })
    expect(wishes.list("a").map((w) => [w.text, w.project])).toEqual([["Everywhere", false], ["Only here", true]])
    expect(wishes.list("b").map((w) => w.text)).toEqual(["Everywhere"])
  })

  test("are one line, and limited in length and number", () => {
    expect(cleanWish("  Test it\n# yourself\u202e  ")).toBe("Test it # yourself")
    expect(() => cleanWish(" \n ")).toThrow("empty")
    expect(() => cleanWish("x".repeat(201))).toThrow("limit is 200")
    const wishes = store()
    for (let i = 0; i < MAX_WISHES; i++) wishes.save("a", { text: `all ${i}`, project: false })
    expect(() => wishes.save("a", { text: "one more", project: false })).toThrow("already 10 wishes")
    expect(wishes.room("a")).toBe(true)
    for (let i = 0; i < MAX_PROJECT_WISHES; i++) wishes.save("a", { text: `here ${i}`, project: true })
    expect(() => wishes.save("a", { text: "one more", project: true })).toThrow("for this project")
    expect(wishes.room("a")).toBe(false)
    // Another project has room of its own.
    expect(wishes.room("b")).toBe(true)
  })

  test("are changed and removed, and adding one twice keeps one", () => {
    const wishes = store()
    const id = wishes.save("a", { text: "Test it", project: false })
    expect(wishes.save("a", { text: "test it", project: false })).toBe(id)
    wishes.save("a", { id, text: "Test it yourself", project: true })
    expect(wishes.list("a")).toEqual([{ id, text: "Test it yourself", project: true }])
    expect(() => wishes.save("a", { id: "gone", text: "x", project: false })).toThrow("No such wish")
    wishes.remove(id)
    expect(wishes.list("a")).toEqual([])
  })

  test("leave a file they cannot read alone", () => {
    const file = join(mkdtempSync(join(tmpdir(), "board-wishes-")), "wishes.json")
    writeFileSync(file, "{}")
    expect(() => new WishStore(file).save("a", { text: "x", project: false })).toThrow("not a list of wishes")
  })

  test("are told to an agent as the human's", () => {
    expect(wishText([])).toBeUndefined()
    expect(wishText([{ id: "1", text: "Work in parallel", project: false }])).toContain("The human set these for every agent.")
    expect(wishText([{ id: "1", text: "Work in parallel", project: false }])).toEndWith("- Work in parallel")
  })

  test("an answer that added nothing says so", () => {
    const question = { question: "Add it?", status: "answered", answer: "Add for this project\n\nbut shorter", wish: "Test it" } as Question
    expect(wakeText(question)).toContain("added nothing")
    expect(wakeText({ ...question, answer: "Add for this project", wished: true })).not.toContain("added nothing")
    expect(wakeText({ ...question, answer: "No" })).not.toContain("added nothing")
  })
})
