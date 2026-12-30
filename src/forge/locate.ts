import type { Kind } from "./http.js"
import { hostname } from "./instance.js"

/**
 * Which instance and repository a git remote belongs to. Accounts decide first: a remote can use another port, a sub-path or
 * another host name (SSH) than the web address the account was added with.
 */

export type Instance = { kind: Kind; host: string; sshHost?: string }

export type Located = {
  /** The instance, or the remote's host name when no account is for it. */
  host: string
  /** The repository on it: "owner/name", or "group/sub/name" on GitLab. */
  path: string
  /** The platform of the account that matched. */
  kind?: Kind
  /** The web address of an http(s) remote, `host[:port]`, for asking an unknown host what it is. */
  authority?: string
  /** Several instances could be meant by an SSH remote; only their accounts' SSH host can tell. */
  ambiguous?: string[]
}

const trimPath = (path: string) => path.replace(/\/+$/, "").replace(/\.git$/, "").replace(/^\/+|\/+$/g, "")

export function locate(remote: string, instances: readonly Instance[] = []): Located | undefined {
  const text = remote.trim()
  if (/^https?:\/\//i.test(text)) {
    let url: URL
    try {
      url = new URL(text)
    } catch {
      return undefined
    }
    const path = trimPath(url.pathname)
    if (!path.includes("/")) return undefined
    const full = `${url.host}/${path}`
    // The longest instance wins, so `host/gitea` beats `host`.
    const under = instances
      .filter((i) => full.toLowerCase().startsWith(`${i.host.toLowerCase()}/`) && full.slice(i.host.length + 1).includes("/"))
      .toSorted((a, b) => b.host.length - a.host.length)[0]
    if (under) return { host: under.host, path: full.slice(under.host.length + 1), kind: under.kind, authority: url.host }
    const named = instances.find((i) => i.host === url.hostname && (i.kind === "github" || i.kind === "gitlab"))
    return { host: url.hostname, path, ...(named ? { kind: named.kind } : {}), authority: url.host }
  }
  const ssh = text.match(/^(?:ssh|git\+ssh):\/\/(?:[^@/]+@)?([^/:]+)(?::(\d+))?\/(.+)$/i)
  const scp = text.includes("://") ? null : text.match(/^(?:[^@/]+@)?([^:/]+):(.+)$/)
  const name = (ssh?.[1] ?? scp?.[1])?.toLowerCase()
  const path = trimPath(ssh?.[3] ?? scp?.[2] ?? "")
  if (!name || !path.includes("/")) return undefined
  const full = ssh?.[2] && ssh[2] !== "22" ? `${name}:${ssh[2]}` : name
  const named = instances.filter((i) => i.sshHost === full)
  const loosely = named.length ? named : instances.filter((i) => i.sshHost === name)
  const matched = loosely.length ? loosely : instances.filter((i) => hostname(i.host) === name)
  const hosts = [...new Set(matched.map((i) => i.host))]
  if (hosts.length > 1) return { host: name, path, ambiguous: hosts }
  return matched[0] ? { host: matched[0].host, path, kind: matched[0].kind } : { host: SSH_NAMES[name] ?? name, path }
}

/** The names GitHub and GitLab serve SSH on port 443 under, for networks that block port 22. */
const SSH_NAMES: Record<string, string> = { "ssh.github.com": "github.com", "altssh.gitlab.com": "gitlab.com" }
