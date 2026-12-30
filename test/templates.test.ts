import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { TemplateStore } from "../src/template-store.ts"
import { blanksOf, BUILTIN_TEMPLATES, fillBlanks } from "../src/templates.ts"

test("blanks are asked once each and filled everywhere, values as typed", () => {
  const text = "In {{repo}} fix {{ test name }}; then push {{repo}}. {{}} {single}"
  expect(blanksOf(text)).toEqual(["repo", "test name"])
  expect(fillBlanks(text, { repo: "$& {{x}}", "test name": "a" })).toBe("In $& {{x}} fix a; then push $& {{x}}. {{}} {single}")
  expect(BUILTIN_TEMPLATES.every((t) => blanksOf(t.task).length === 1)).toBe(true)
})

describe("template store", () => {
  const file = () => join(mkdtempSync(join(tmpdir(), "board-templates-")), "templates.json")

  test("saved templates are seen by every store of the installation", () => {
    const path = file()
    const store = new TemplateStore(path)
    expect(store.list().map((t) => t.builtin)).toEqual([true, true, true])
    const id = store.save({ name: " Mine ", task: "Do {{it}}" })
    store.save({ id, name: "Ours", task: "Do {{that}}" })
    expect(new TemplateStore(path).list().at(-1)).toEqual({ id, name: "Ours", task: "Do {{that}}", builtin: false, hidden: false })
    store.remove(id)
    expect(store.list()).toHaveLength(3)
    expect(() => store.remove(id)).toThrow("No such template")
    expect(() => store.save({ name: "x", task: " " })).toThrow("no task")
  })

  test("a built-in template is hidden and shown, not changed", () => {
    const store = new TemplateStore(file())
    const id = BUILTIN_TEMPLATES[0].id
    store.hide(id, true)
    expect(store.list().filter((t) => t.hidden).map((t) => t.id)).toEqual([id])
    store.hide(id, false)
    expect(store.list().some((t) => t.hidden)).toBe(false)
    expect(() => store.save({ id, name: "x", task: "y" })).toThrow("No such template")
  })

  test("a file that cannot be read is left as it is", () => {
    const path = file()
    writeFileSync(path, "{ broken")
    expect(() => new TemplateStore(path).save({ name: "a", task: "b" })).toThrow()
    expect(readFileSync(path, "utf8")).toBe("{ broken")
  })
})
