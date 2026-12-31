import { existsSync, readFileSync } from "node:fs"
import type { StoredGoal } from "./goal-store.js"
import { globalState } from "./json-store.js"
import { loadFolder } from "./load-folder.js"
import { everyProject, type ScanStorage } from "./projects.js"
import { serviceFile, stateDir } from "./restart.js"
import { RESUME_KEY } from "./resume.js"
import type { Entry as RuleEntry } from "./rule-store.js"
import { BoardStore } from "./store.js"

// A started server loads the plugin only for a folder somebody opens. Once it is loaded anywhere, it asks for the other
// projects that have something going on, so that their goals, rules, pull requests and messages go on too.

const MAX_PROJECTS = 20
const asObject = (value: unknown) => (value && typeof value === "object" ? value : {})

/** The folders of the other projects with something going on. `busy` are those with commands or messages in the queue. */
export async function foldersToWake({ storage, own, busy, exists = existsSync }: { storage: ScanStorage; own: string; busy: Iterable<string>; exists?: (path: string) => boolean }) {
  const [folders, goals, rules, boards] = await Promise.all(["folders", "goals", "rules", "board"].map((kind) => everyProject(storage, kind)))
  const wanted = new Set<string>()
  const want = (projectID: string, folder: unknown = folders!.get(projectID)) => {
    if (projectID !== own && typeof folder === "string") wanted.add(folder)
  }
  for (const projectID of busy) if (projectID !== "global") want(projectID)
  // Agents that wait to be continued after an error.
  const resume = (await storage.get(RESUME_KEY).catch(() => undefined)) as { entries?: Record<string, { projectID: string; directory: string; state: string }> } | undefined
  for (const entry of Object.values(resume?.entries ?? {}))
    if (entry.state !== "stopped") want(entry.projectID, entry.projectID === "global" ? entry.directory : undefined)
  for (const [projectID, stored] of goals!)
    for (const goal of Array.isArray(stored) ? (stored as StoredGoal[]) : [])
      // Folders without git are all in the project "global".
      if (goal?.status !== "done" && goal?.status !== "cancelled") want(projectID, projectID === "global" ? goal?.directory : undefined)
  for (const [scope, stored] of rules!)
    if (Object.values(asObject(stored) as Record<string, RuleEntry>).some((entry) => entry?.rule?.enabled)) scope.startsWith("global:") ? wanted.add(scope.slice("global:".length)) : want(scope)
  for (const projectID of boards!.keys()) if (projectID !== "global" && (await new BoardStore(storage, `board/${projectID}`).list().catch(() => [])).length) want(projectID)
  return [...wanted].filter((folder) => exists(folder)).slice(0, MAX_PROJECTS)
}

/** Loads them, once per server. Only the background service writes down where it listens. */
export async function wakeProjects(input: Parameters<typeof foldersToWake>[0]) {
  const once = globalState("woken-projects", () => ({ done: false }))
  if (once.done) return
  once.done = true
  const file = serviceFile(stateDir(), process.pid)
  if (!file) return
  const server = JSON.parse(readFileSync(file, "utf8")) as { url: string; password?: string }
  for (const folder of await foldersToWake(input)) await loadFolder(server, folder)
}
