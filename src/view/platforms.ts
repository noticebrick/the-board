import type { PublicAccount } from "../forge/accounts.js"

export type Kind = PublicAccount["kind"]

/** The git platforms an account can be on, with the host that is offered first and the command line tool a login can be imported from. */
export const PLATFORMS: Record<Kind, { name: string; host: string; tool: string }> = {
  github: { name: "GitHub", host: "github.com", tool: "gh" },
  gitlab: { name: "GitLab", host: "gitlab.com", tool: "glab" },
}

/** Where a person makes a token on a host, and what it needs. Shown while the token is asked for. */
export function tokenHelp(kind: Kind, host: string): { url: string; lines: string[] } {
  if (kind === "gitlab")
    return {
      url: `https://${host}/-/user_settings/personal_access_tokens?name=the-board&scopes=api`,
      lines: ["A token with the api scope (read_api cannot comment)."],
    }
  return {
    url: `https://${host}/settings/personal-access-tokens/new`,
    lines: ["A fine-grained token with Pull requests (read/write), and Contents, Commit statuses, Checks, Metadata (read)."],
  }
}

/** The host in what a person typed or pasted for one. */
export const hostOf = (typed: string) => typed.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase()

/** Which account each host uses in this project: the one pinned here, else the host's default. */
export function usedHere(accounts: PublicAccount[]): Set<string> {
  const used = new Set<string>()
  for (const host of new Set(accounts.map((a) => a.host))) {
    const onHost = accounts.filter((a) => a.host === host)
    const chosen = onHost.find((a) => a.pinned) ?? onHost.find((a) => a.default) ?? onHost[0]
    if (chosen) used.add(chosen.id)
  }
  return used
}
