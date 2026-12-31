// Which errors of a model call pass by themselves. A turn that failed on one is continued by the board (see resume.ts).

/** What `session.execution.failed` carries. */
export type ModelError = { type: string; message: string; status?: number; response?: { body?: string }; retryAfterMs?: number }

export type Verdict =
  /** Passing: tried again after a pause. */
  | { resume: "soon" }
  /** A usage limit that ends at a known time. */
  | { resume: "after"; at: number }
  /** A model the provider says it does not have: passing while OpenCode still lists it. */
  | { resume: "listed" }
  | { resume: "no"; why: string }

const TOO_LONG = /(prompt|input|request|conversation|context)[^.\n]{0,40}too (long|large)|context[ _]?(length|window)[^.\n]{0,30}(exceed|limit)|exceeds? (the )?(maximum )?context|maximum context length|context_length_exceeded|too many (input )?tokens/i
const NO_CREDIT = /insufficient[ _](credits?|balance|funds|quota)|out of credits?|credit balance is too low|payment required|billing_hard_limit/i
const USAGE_LIMIT = /usage limit|limit will reset|hit your (\w+ )?limit|(session|weekly|monthly|daily|5-hour) limit|quota (exceeded|exhausted)/i
const MODEL_GONE = /model[^.\n]{0,80}(does not exist|unavailable|not found|not available)|no available (channel|account)s?[^.\n]{0,40}model/i
const CERTIFICATE = /ERR_CERT_|ERR_TLS_CERT_|SELF_SIGNED_CERT|UNABLE_TO_(GET|VERIFY)|CERT_(HAS_EXPIRED|NOT_YET_VALID|SIGNATURE_FAILURE|REVOKED)|certificate verify failed|self[ -]signed certificate/i
// What a proxy or a tunnel in front of a provider says when it is down, whatever status it sends.
const PROXY = /error code:? ?1\d{3}\b|cloudflare|tunnel|bad gateway|gateway time-?out|upstream[^\n]{0,60}(failed|error|unavailable)|overloaded|temporarily unavailable|service unavailable/i

const LIMITS = new Set(["provider.quota", "provider.free-limit", "provider.go-limit", "provider.chatgpt-limit", "provider.chatgpt-workspace-limit"])
/** A reset further off than this is not believed. */
const FURTHEST_MS = 8 * 24 * 60 * 60_000

/** When a usage limit ends, from what the provider sent. Undefined when it does not say. */
export function resetTime(error: ModelError, now: number): number | undefined {
  const text = `${error.message}\n${error.response?.body ?? ""}`
  const iso = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})/.exec(text)?.[0]
  const unix = /\|(\d{10})\b/.exec(text)?.[1]
  const span = /(?:try again|resets?) in ((?:\d+ ?(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[ ,and]*)+)/i.exec(text)?.[1]
  const units: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 }
  const at =
    error.retryAfterMs !== undefined
      ? now + error.retryAfterMs
      : unix
        ? Number(unix) * 1000
        : iso
          ? Date.parse(iso.replace(" ", "T"))
          : span
            ? now + [...span.matchAll(/(\d+) ?([dhms])/gi)].reduce((sum, [, count, unit]) => sum + Number(count) * units[unit!.toLowerCase()]!, 0)
            : undefined
  return at !== undefined && at > now - 60_000 && at < now + FURTHEST_MS ? at : undefined
}

export function judge(error: ModelError, now: number): Verdict {
  const no = (why: string): Verdict => ({ resume: "no", why })
  const soon: Verdict = { resume: "soon" }
  const { type, status } = error
  const text = `${error.message}\n${error.response?.body ?? ""}`
  if (type === "provider.auth" || status === 401) return no("The credentials were refused.")
  if (status === 413 || TOO_LONG.test(text)) return no("The conversation is too long for the model.")
  if (status === 402 || NO_CREDIT.test(text)) return no("There is no credit left.")
  if (LIMITS.has(type) || USAGE_LIMIT.test(text)) {
    const at = resetTime(error, now)
    return at === undefined ? no("A usage limit is reached, with no time it resets.") : { resume: "after", at }
  }
  if (type.endsWith("budget-limit")) return no("A spending limit is reached.")
  if (type === "provider.content-filter") return no("The provider's content filter refused it.")
  if (type === "provider.no-route" || MODEL_GONE.test(text)) return { resume: "listed" }
  if (type === "provider.transport" || type === "provider.timeout") return CERTIFICATE.test(text) ? no("The server's certificate was refused.") : soon
  if (status === 408 || status === 429 || (status !== undefined && status >= 500 && status !== 501 && status !== 505)) return soon
  if (status === undefined && (type === "provider.internal" || type === "provider.rate-limit")) return soon
  if (PROXY.test(text)) return soon
  if (status === 403) return no("Access was refused.")
  if (type === "provider.invalid-request") return no("The provider refused the request.")
  return no("The board does not know this error.")
}
