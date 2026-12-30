// Run by restart.ts as a process of its own: it replaces the background service, then asks the new server for the board of
// every project folder, which loads the plugin there so that what was held goes on.
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { loadFolder } from "./load-folder.js"

const { file, directories } = JSON.parse(process.argv[2]!) as { file: string; directories: string[] }
delete process.env.BUN_BE_BUN

// The client's own stop and ensure hand OpenCode's terminals over to the new server; `service restart` closes them. It is
// the second try too: a service that was stopped and did not start must not stay down.
const replaced = await import("@opencode/client/service")
  .then(async (client) => {
    await client.Service.stop({ file, pty: "handoff" })
    await client.Service.ensure({ file, command: [process.execPath, "serve", "--service"] })
    return true
  })
  .catch((error) => (console.log(new Date().toISOString(), "trying `service restart`:", String(error)), false))
if (!replaced) {
  const result = spawnSync(process.execPath, ["service", "restart"], { env: process.env, stdio: "inherit" })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

const info = JSON.parse(readFileSync(file, "utf8")) as { url: string; password?: string }
for (const directory of directories) console.log(new Date().toISOString(), "loaded", directory, await loadFolder(info, directory))
