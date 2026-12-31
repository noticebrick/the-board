import { ACTION_KINDS, HUMAN, KINDS } from "./action-text.js"
import type { Actions, StartRequest } from "./actions.js"
import { NotSignedInError, prInfo, type Context } from "./forge.js"
import type { Item, On } from "./forge/issues.js"
import { NoRemoteError } from "./forge/target.js"
import type { Role } from "./roles.js"

const FRESH_MS = 60_000

export type IssueDeps = {
  actions: () => Actions
  forge: Context
  roles: () => Role[]
  /** What the rows show of the board's own merging. */
  rows: () => Promise<{ merges: boolean; holds: string[]; waiting: Record<string, string>; skips: Record<string, string[]> }>
  notify: () => void
  now?: () => number
}

type Lists = { repo: string; at: number; issues: Item[]; pulls: Item[]; cut?: { issues?: boolean; pulls?: boolean } }

export function issueHandlers({ actions, forge, roles, rows, notify, now = Date.now }: IssueDeps) {
  // The lists are read only when the panel asks, and kept a minute: a host limits how often it is asked.
  let kept: Lists | undefined
  const forget = () => (kept = undefined)
  forge.accounts.onChange(forget)

  const lists = async (fresh: boolean) => {
    if (!fresh && kept && now() - kept.at < FRESH_MS) return kept
    const repo = await actions().repository()
    const cut: NonNullable<Lists["cut"]> = {}
    const [issues, pulls] = await Promise.all([repo.list("issue", () => (cut.issues = true)), repo.list("pr", () => (cut.pulls = true))])
    return (kept = { repo: repo.name, at: now(), issues, pulls, cut })
  }

  const rolesFor = () =>
    ACTION_KINDS.map((kind) => {
      const usable = roles().filter((role) => !role.hidden && KINDS[kind].access.includes(role.access))
      return { kind, roles: usable.map((role) => role.name), standard: (usable.find((role) => role.id === KINDS[kind].role) ?? usable[0])?.name }
    })

  return {
    actions: async () => ({ ...(await actions().views()), ...(await rows()), roles: rolesFor(), ...((await actions().asksFolder()) ? { asksFolder: true } : {}) }),
    hostItems: async (input: unknown) => {
      try {
        return await lists((input as { fresh?: boolean }).fresh === true)
      } catch (error) {
        // The error for a missing remote tells an agent what to pass, which means nothing to a person.
        const problem = error instanceof NoRemoteError ? "This project has no git remote." : error instanceof Error ? error.message : String(error)
        return { issues: [], pulls: [], problem, ...(error instanceof NotSignedInError ? { signIn: true } : {}) }
      }
    },
    hostItem: async (input: unknown) => {
      const { on, number } = input as { on: On; number: number }
      const repo = await actions().repository()
      const found = await repo.read(on, number)
      const writer = await repo.canWrite(found).catch(() => undefined)
      const info = on === "pr" ? await prInfo(forge, found.url).catch(() => undefined) : undefined
      return { ...found, ...(writer === undefined ? {} : { writer }), ...(info ? { failing: info.checks.failing, conflicts: info.mergeable === "CONFLICTING" } : {}) }
    },
    startAction: async (input: unknown) => {
      const action = await actions().start({ ...(input as Omit<StartRequest, "by" | "asker">), by: HUMAN })
      return { id: action.id, sessionID: action.sessionID, agent: action.agent }
    },
    commentItem: async (input: unknown) => {
      const { on, number, body } = input as { on: On; number: number; body: string }
      if (!body.trim()) throw new Error("The comment is empty.")
      // Typed by a person, so it goes as it is.
      const url = await (await actions().repository()).comment(on, number, body.trim())
      notify()
      return { url }
    },
    closeItem: async (input: unknown) => {
      const { on, number, comment } = input as { on: On; number: number; comment?: string }
      const repo = await actions().repository()
      // Closed first: a close the host refuses leaves no comment behind, which trying again would post a second time.
      await repo.close(on, number)
      forget()
      notify()
      if (comment?.trim())
        await repo.comment(on, number, comment.trim()).catch((error: Error) => {
          throw new Error(`#${number} is closed, but the comment was not posted: ${error.message}`)
        })
      return {}
    },
    createIssues: async (input: unknown) => {
      const { ids, publicOK } = input as { ids: string[]; publicOK?: boolean }
      const made = await actions().createIssues(ids, publicOK === true)
      // The new issues are on the list right away.
      if (made.created.length) forget()
      return made
    },
    dismissFinding: async (input: unknown) => {
      const { id, reason, reopen, fixed } = input as { id: string; reason?: string; reopen?: boolean; fixed?: boolean }
      await actions().dismiss(id, reason, reopen === true, fixed === true)
      return {}
    },
    resultText: async (input: unknown) => ({ text: await actions().preview((input as { id: string }).id) }),
    postResult: async (input: unknown) => {
      const { id, text } = input as { id: string; text?: string }
      return { url: await actions().post(id, text) }
    },
  }
}
