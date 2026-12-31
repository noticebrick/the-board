import { ASK_KINDS, ASK_ON, type AskKind } from "./action-text.js"
import { madeByBoard } from "./made-with.js"

/**
 * Someone asks for work on the git host: a label added to an issue or a pull request, or a comment that starts with
 * `/board implement|investigate|review|fix`. What the host says happened is judged here, the same for every host.
 */

/** What the rule is told to look for. An empty label is not used. */
export type AskRules = { labels: Record<AskKind, string>; people: string[] }

export type Told = {
  /** Unique on the host, so that one label or comment is taken once. */
  key: string
  at: number
  on: "issue" | "pr"
  number: number
  url: string
  /** Who added the label or wrote the comment. Undefined when the host does not tell. */
  actor?: string
  actorID?: number
} & ({ label: string; body?: undefined } | { body: string; label?: undefined })

/** `head` and `updated` are what the pull request or issue was at when this was judged: a start needs both unchanged. */
export type Asked = { kind: AskKind; asker: string; words?: string; head?: string; updated?: number }

/** `passed` says why nothing starts, `ask` what does. Neither: it asks for nothing. */
export type Judged = { told: Told; ask?: Asked; passed?: string }

const MAX_WORDS = 2000

/** The text as its author's own words: without quotes, which carry on to the next blank line, and code blocks. */
export function ownWords(body: string): string {
  const kept: string[] = []
  let fence = ""
  let quote = false
  let blank = true
  let code = false
  for (const line of body.split(/\r\n|[\r\n\u2028\u2029]/)) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = ""
      continue
    }
    if (mark) {
      fence = mark
      quote = false
      continue
    }
    const empty = !line.trim()
    code = /^( {4}|\t)/.test(line) ? code || blank : code && empty
    quote = /^ {0,3}>/.test(line) || (quote && !empty)
    blank = empty
    if (!code && !quote) kept.push(line)
  }
  return kept.join("\n")
}

/** The command a comment starts with. Only the very start counts, so a quote or a code block never asks. */
export function commandIn(body: string): { kind: AskKind; words: string } | undefined {
  const found = /^(?:[ \t]*\r?\n)*\/board[ \t]+(implement|investigate|review|fix)(?![\w-])/i.exec(body)
  if (!found) return undefined
  const words = ownWords(body.slice(found[0].length).replace(/^[ \t:]+/, "")).trim()
  return { kind: found[1]!.toLowerCase() as AskKind, words: words.slice(0, MAX_WORDS) }
}

const fromBoard = (body: string) => {
  const own = ownWords(body)
  return madeByBoard(own) || own.includes("<!-- the-board:")
}

export const labelsOf = (rules: AskRules) => new Set(ASK_KINDS.map((kind) => rules.labels[kind].toLowerCase()).filter(Boolean))

const thing = (told: Told) => `${told.on === "issue" ? "issue" : "PR"} #${told.number}`

/**
 * `canWrite` asks the host now. It throws `refused` when the host will not tell this account, and anything else when it could
 * not be asked: that one is left to be judged again, and `failed` says so.
 */
export async function judge(
  told: Told[],
  rules: AskRules,
  canWrite: (actor: string, actorID?: number) => Promise<boolean>,
  refused: (error: unknown) => boolean,
): Promise<{ judged: Judged[]; failed?: unknown }> {
  const judged: Judged[] = []
  let failed: unknown
  const listed = new Set(rules.people.map((name) => name.toLowerCase()))
  const answers = new Map<string, Promise<boolean>>()
  const ordered = told.toSorted((a, b) => a.at - b.at)
  // A label taken off and put on again between two looks is one request.
  const newest = new Map(ordered.flatMap((item) => (item.label === undefined ? [] : [[`${item.on}:${item.number}:${item.label.toLowerCase()}`, item.key] as const])))
  for (const item of ordered) {
    let kind: AskKind | undefined
    let words = ""
    if (item.label !== undefined) {
      const name = item.label.toLowerCase()
      kind = ASK_KINDS.find((known) => rules.labels[known].toLowerCase() === name && ASK_ON[known] === item.on)
      if (kind && newest.get(`${item.on}:${item.number}:${name}`) !== item.key) {
        judged.push({ told: item })
        continue
      }
    } else if (!fromBoard(item.body)) {
      const command = commandIn(item.body)
      kind = command?.kind
      words = command?.words ?? ""
    }
    if (!kind) continue
    if (ASK_ON[kind] !== item.on) {
      judged.push({ told: item, passed: `/board ${kind} is for ${ASK_ON[kind] === "pr" ? "pull requests" : "issues"}, not ${thing(item)}` })
      continue
    }
    const actor = item.actor
    if (!actor) {
      judged.push({ told: item, passed: `The host does not say who ${item.label === undefined ? "wrote the comment on" : `added ${item.label} to`} ${thing(item)}. Remove it and add it again.` })
      continue
    }
    try {
      let allowed = listed.has(actor.toLowerCase())
      if (!allowed) {
        let answer = answers.get(actor)
        if (!answer) answers.set(actor, (answer = canWrite(actor, item.actorID)))
        allowed = await answer
      }
      if (allowed) judged.push({ told: item, ask: { kind, asker: actor, ...(words ? { words } : {}) } })
      else judged.push({ told: item, passed: `${actor} asked to ${kind} ${thing(item)} and has no write access` })
    } catch (error) {
      if (refused(error)) judged.push({ told: item, passed: error instanceof Error ? error.message : String(error) })
      else failed = error
    }
  }
  return { judged, ...(failed === undefined ? {} : { failed }) }
}
