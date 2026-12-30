import type { PublicAccount } from "../forge/accounts.js"

export type Kind = PublicAccount["kind"]

/** The git platforms an account can be on, with the host that is offered first and the command line tool a login can be imported from ("" for none). */
export const PLATFORMS: Record<Kind, { name: string; host: string; tool: string }> = {
  github: { name: "GitHub", host: "github.com", tool: "gh" },
  gitlab: { name: "GitLab", host: "gitlab.com", tool: "glab" },
  gitea: { name: "Gitea", host: "gitea.com", tool: "" },
  forgejo: { name: "Forgejo", host: "codeberg.org", tool: "" },
}

/** What `addAccount` takes besides kind, host and token, for a host reached over plain http and for one whose SSH remotes use another name. */
export const PLAIN_HTTP = "Plain http sends the token unencrypted. Use it only on a network you trust."
export const SSH_HOST_HINT = "The host name in its SSH remotes, such as ssh.example.com:2222"


/** Where a person makes a token on a host, and what it needs. Shown while the token is asked for. */
export function tokenHelp(kind: Kind, host: string, http = false): { url: string; lines: string[] } {
  const base = `${http ? "http" : "https"}://${host}`
  if (kind === "gitea" || kind === "forgejo")
    return {
      url: `${base}/user/settings/applications`,
      lines: ["A token with read:user, write:repository and write:issue."],
    }
  if (kind === "gitlab")
    return {
      url: `${base}/-/user_settings/personal_access_tokens?name=the-board&scopes=api`,
      lines: ["A token with the api scope (read_api cannot comment)."],
    }
  return {
    url: `${base}/settings/personal-access-tokens/new`,
    lines: ["A fine-grained token with Pull requests and Issues (read/write), and Contents, Commit statuses, Checks, Metadata (read)."],
  }
}

/**
 * The host in what a person typed or pasted for one. Gitea and Forgejo can be served under a sub-path, which stays when the
 * platform is said to be one of them; otherwise the path is dropped.
 */
export function hostOf(typed: string, kind?: Kind) {
  const rest = typed.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "")
  const slash = rest.indexOf("/")
  if (slash < 0) return rest.toLowerCase()
  const host = rest.slice(0, slash).toLowerCase()
  return kind === "gitea" || kind === "forgejo" ? `${host}${rest.slice(slash)}` : host
}

/** A person who types http:// means a host without https, which is asked about before the token goes there. */
export const isPlainHttp = (typed: string) => /^\s*http:\/\//i.test(typed)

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
