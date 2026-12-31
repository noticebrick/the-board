import { forgeOf, remoteHost, staticKind } from "../forge.js"
import { NO_ACCOUNT, type ProjectAccount, type ProjectAccountRow } from "../view/project-accounts.js"
import type { AccountStore } from "./accounts.js"
import type { Kind } from "./http.js"
import { family } from "./instance.js"
import { locate } from "./locate.js"

/**
 * For each project, the account it signs in to its git host with. The host comes from the folder's git remote, the platform from the
 * accounts or else the host (see staticKind), and the account from the store: the one pinned to the project, else the host's default. Only logins and host
 * names come out of here, never a token.
 */
export async function accountsForProjects(input: {
  accounts: Pick<AccountStore, "resolve"> & Partial<Pick<AccountStore, "instances">>
  projects: ReadonlyArray<{ id: string; directory: string }>
  /** The URL of the folder's origin remote, or undefined when it has none. */
  originOf: (directory: string) => Promise<string | undefined>
  gitlabHosts?: string[]
  /** Asks a host with no account and no telling name what it is. */
  detect?: (host: string) => Promise<Kind | undefined>
}): Promise<ProjectAccountRow[]> {
  return Promise.all(
    input.projects.map(async (project): Promise<ProjectAccountRow> => {
      const remote = (await input.originOf(project.directory).catch(() => undefined)) ?? ""
      const at = locate(remote, input.accounts.instances?.() ?? [])
      const host = at?.host ?? remoteHost(remote) ?? null
      if (!host) return { directory: project.directory, host: null, kind: null, login: null, state: "no-remote" }
      const kind = at?.kind ?? staticKind(host, input.gitlabHosts) ?? (await input.detect?.(host)) ?? forgeOf(host, input.gitlabHosts)
      const account = input.accounts.resolve(project.id || undefined, host, kind)
      return account
        ? { directory: project.directory, host, kind, login: account.login, state: "account" }
        : { directory: project.directory, host, kind, login: null, state: "none" }
    }),
  )
}

/** The account of one project, with the accounts on its host that it could use instead. */
export async function accountOfProject(input: {
  accounts: Pick<AccountStore, "resolve" | "list"> & Partial<Pick<AccountStore, "instances">>
  projectID: string
  directory: string
  originOf: (directory: string) => Promise<string | undefined>
  gitlabHosts?: string[]
  detect?: (host: string) => Promise<Kind | undefined>
}): Promise<ProjectAccount> {
  // The whole board asks for this: with an accounts file that cannot be read it loads without one, and the accounts screen says why.
  try {
    const [row] = await accountsForProjects({ accounts: input.accounts, projects: [{ id: input.projectID, directory: input.directory }], originOf: input.originOf, gitlabHosts: input.gitlabHosts, detect: input.detect })
    if (!row || !row.host || !row.kind) return NO_ACCOUNT
    const choices = input.accounts.list(input.projectID).filter((a) => a.host === row.host && family(a.kind) === family(row.kind!))
    return { host: row.host, kind: row.kind, login: row.login, state: row.state, choices }
  } catch {
    return NO_ACCOUNT
  }
}

/** Remembers each folder's remote for a minute: the switcher asks for every project each time it opens, and a remote rarely changes. */
export function cachedOrigins(read: (directory: string) => Promise<string | undefined>, ttlMs = 60_000, now: () => number = Date.now) {
  const kept = new Map<string, { at: number; value: Promise<string | undefined> }>()
  return (directory: string) => {
    const hit = kept.get(directory)
    if (hit && now() - hit.at < ttlMs) return hit.value
    const value = read(directory)
    kept.set(directory, { at: now(), value })
    return value
  }
}
