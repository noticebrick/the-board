import { expect, test } from "bun:test"
import { homedir } from "node:os"
import { join } from "node:path"
import { defaultAccountsFile } from "../src/forge/accounts.ts"
import { defaultSettingsFile } from "../src/settings.ts"

test("the tests save nothing in the data folder of the person who runs them", () => {
  const theirs = join(homedir(), ".local", "share")
  for (const file of [defaultAccountsFile(), defaultSettingsFile()]) expect(file.startsWith(theirs)).toBe(false)
})
