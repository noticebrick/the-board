import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SettingsStore } from "../src/settings.js"

const dir = mkdtempSync(join(tmpdir(), "board-settings-"))
const file = join(dir, "sub", "settings.json")
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("settings", () => {
  test("keeps what was saved, one change at a time", () => {
    const store = new SettingsStore(file)
    expect(store.get()).toEqual({})
    store.save({ capacity: 4 })
    store.save({ reviewRequest: "  " })
    expect(new SettingsStore(file).get()).toEqual({ capacity: 4, reviewRequest: "" })
  })

  test("refuses a value out of range", () => {
    const store = new SettingsStore(file)
    for (const capacity of [0, 65, 1.5, Number.NaN]) expect(() => store.save({ capacity })).toThrow("whole number")
    expect(store.get()).toEqual({})
  })

  test("a broken file counts as no settings and is not written over", () => {
    const store = new SettingsStore(file)
    store.save({ capacity: 4 })
    writeFileSync(file, "{ broken")
    expect(store.get()).toEqual({})
    expect(() => store.save({ capacity: 5 })).toThrow()
    expect(readFileSync(file, "utf8")).toBe("{ broken")
  })
})
