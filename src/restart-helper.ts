// Run by restart.ts as a process of its own: it replaces the background service, then asks the new server for the board of
// every project folder, which loads the plugin there so that what was held goes on. With an update it moves the plugin's
// clone forward first, and back again when the new server has no board (see apply-update.ts).
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { applyUpdate, type HelperInput } from "./apply-update.js"
import { loadFolder } from "./load-folder.js"

// The input itself, or the file that holds it, where a command line cannot carry it.
const argument = process.argv[2]!
const input = JSON.parse(argument.startsWith("{") ? argument : readFileSync(argument, "utf8")) as HelperInput
const { file, directories } = input
delete process.env.BUN_BE_BUN

const say = (...words: unknown[]) => console.log(new Date().toISOString(), ...words)
const service = () => JSON.parse(readFileSync(file, "utf8")) as { url: string; password?: string; pid?: number }
const running = () => {
  try {
    return service().pid
  } catch {
    return undefined
  }
}

const command = () => {
  const [program, ...args] = input.command ?? [process.execPath, "service", "restart"]
  const result = spawnSync(program!, args, { env: process.env, stdio: "inherit", windowsHide: true })
  return result.status === 0
}

async function restart() {
  const before = running()
  // The client's own stop and ensure hand OpenCode's terminals over to the new server; `service restart` closes them. It is
  // the second try too: a service that was stopped and did not start must not stay down.
  const replaced =
    !input.command && process.platform === "linux"
      ? await import("@opencode/client/service")
          .then(async (client) => {
            await client.Service.stop({ file, pty: "handoff" })
            await client.Service.ensure({ file, command: [process.execPath, "serve", "--service"] })
            return true
          })
          .catch((error) => (say("trying `service restart`:", String(error)), false))
      : false
  if (!replaced && !command()) return false
  const after = running()
  return after !== undefined && after !== before
}

/** Loads every folder. The board answers when one of them does: one of the others may be gone. */
async function board() {
  let answered = false
  let failed: string | undefined
  const info = service()
  for (const directory of directories.filter((folder) => existsSync(folder))) {
    // A board that did not answer for one folder is not waited for as long at the next.
    const answer = await loadFolder(info, directory, failed && !answered ? { ...input.load, attempts: 3 } : input.load)
    say("loaded", directory, answer)
    if (answer === "ok") answered = true
    // What the server said is in the log, above: the panel only has room for what happened.
    else failed = "the board did not answer"
  }
  return answered ? undefined : (failed ?? "no project folder is left to ask")
}

if (input.update) {
  const state = await applyUpdate(input.update, { restart, board })
  say("update", input.update.to, state)
  process.exit(state === "updated" ? 0 : 1)
}
if (!(await restart())) process.exit(1)
await board()
