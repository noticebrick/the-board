// Run by restart.ts as a process of its own: it replaces the background service, then asks the new server for the board of
// every project folder, which loads the plugin there so that what was held goes on.
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"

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
// The first request for a folder can be answered before its plugins are loaded, so it is asked until the board answers.
const load = async (directory: string) => {
  let answer = ""
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await fetch(`${info.url.replace(/\/+$/, "")}/api/rpc/the-board/list`, {
        method: "POST",
        headers: {
          ...(info.password ? { authorization: `Basic ${Buffer.from(`opencode:${info.password}`).toString("base64")}` } : {}),
          "content-type": "application/json",
          "x-opencode-directory": /^[\x20-\x7e]*$/.test(directory) ? directory : encodeURIComponent(directory),
        },
        body: JSON.stringify({ input: {} }),
        signal: AbortSignal.timeout(30_000),
      })
      if (response.ok) return "ok"
      answer = `${response.status} ${(await response.text()).slice(0, 300)}`
    } catch (error) {
      answer = String(error)
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  return answer
}
for (const directory of directories) console.log(new Date().toISOString(), "loaded", directory, await load(directory))
