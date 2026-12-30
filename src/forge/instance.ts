import type { Kind } from "./http.js"

/**
 * How a host is named. An instance is `host[:port]`, plus a sub-path for Gitea or Forgejo served under one
 * (`example.com/gitea`). It never carries a scheme: whether it is plain http is a property of the account.
 */

export const NAMES: Record<Kind, string> = { github: "GitHub", gitlab: "GitLab", gitea: "Gitea", forgejo: "Forgejo" }

/** Gitea and Forgejo speak the same API, and a pull request's URL does not say which of the two it is on. */
export const family = (kind: Kind) => (kind === "forgejo" ? "gitea" : kind)

export function normalizeInstance(input: string, kind: Kind, http = false): string {
  const typed = input.trim()
  const invalid = () => new Error(`"${input}" is not a host name.`)
  const scheme = typed.match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1].toLowerCase()
  if (scheme && scheme !== "http" && scheme !== "https") throw invalid()
  const rest = typed.replace(/^https?:\/\//i, "").replace(/\/+$/, "")
  if (!rest || /[\s?#@\\]/.test(rest) || /(^|\/)\.{1,2}(\/|$)/.test(rest)) throw invalid()
  let url: URL
  try {
    url = new URL(`${http ? "http" : "https"}://${rest}`)
  } catch {
    throw invalid()
  }
  const path = url.pathname.replace(/\/+$/, "")
  if (!/^[a-z0-9.-]+(:\d+)?$/.test(url.host) || (path && (family(kind) !== "gitea" || !/^(\/[A-Za-z0-9._~-]+)+$/.test(path)))) throw invalid()
  if (scheme === "http" && !http) throw new Error(`${input} is plain http, which sends the token unencrypted: add the account with plain http allowed.`)
  return `${url.host}${path}`
}

/** `host` or `host:port` of an instance's SSH server, when its remotes use another name than its web address. "" for none. */
export function normalizeSshHost(input: string): string {
  const typed = input
    .trim()
    .toLowerCase()
    .replace(/^ssh:\/\//, "")
    .replace(/^[^@/]*@/, "")
    .replace(/\/+$/, "")
    .replace(/:22$/, "")
  if (typed && !/^[a-z0-9.-]+(:\d+)?$/.test(typed)) throw new Error(`"${input}" is not an SSH host name.`)
  return typed
}

export const hostname = (instance: string) => instance.replace(/\/.*$/, "").replace(/:\d+$/, "")
