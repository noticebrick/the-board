import { KINDS, PRIORITIES, sameURL, VERDICTS } from "../action-text.js"
import { oneLine } from "../activity.js"
import type { Actions, HandIn } from "../actions.js"
import { issueRepo, LISTED } from "../forge/issues.js"
import { authored } from "../made-with.js"
import { login } from "../forge.js"
import { family } from "../forge/instance.js"
import type { PrRef } from "../github.js"
import { MAX_BODY, NOTICE, quoted } from "../rules.js"
import { indented, marking } from "../trust.js"
import { text, type Editor, type Services } from "./context.js"
import { MAX_READ, named, readEach, share } from "./many.js"

const number = { type: "number", description: "Number of the issue." }
const day = (at: number) => new Date(at).toISOString().slice(0, 10)

export function registerIssueTools(editor: Editor, { ctx, forge, options, sessionInfo, owner, outsider }: Services, actions: Actions) {
  const repository = async (sessionID: string) => issueRepo(forge, (await sessionInfo(sessionID))?.directory ?? ctx.location.directory, options.gitlabHosts)

  editor.add({
    name: "board_issue_list",
    options: { codemode: false },
    description: "List the open issues of this project's repository (GitHub, GitLab, Gitea or Forgejo). Use it instead of `gh issue list`.",
    input: { type: "object", properties: { label: { type: "string", description: "Only issues with this label." } }, additionalProperties: false },
    execute: async (input, context) => {
      const wanted = (input as { label?: string }).label?.trim().toLowerCase()
      const repo = await repository(context.sessionID)
      let cut = false
      const [issues, views] = await Promise.all([repo.list("issue", () => (cut = true)), actions.views()])
      const rows = issues
        .filter((issue) => !wanted || issue.labels.some((label) => label.toLowerCase() === wanted))
        .map((issue) => {
          const busy = views.actions.find((action) => sameURL(action.url, issue.url) && action.state === "working")
          return `#${issue.number} ${oneLine(issue.title, 200)}${issue.labels.length ? ` [${oneLine(issue.labels.join(", "), 100)}]` : ""} by ${issue.author}, ${day(issue.createdAt)}${busy ? ` (${busy.agent} is ${KINDS[busy.kind].doing} it)` : ""}`
        })
      const more = cut ? [`Only the first ${LISTED} open issues of the repository were read.`] : []
      return text(rows.length ? [`Issues: ${rows.length} open on ${repo.name}`, ...more, NOTICE, ...rows].join("\n") : [`Issues: no open ones${wanted ? " with that label" : ""} on ${repo.name}.`, ...more].join("\n"))
    },
  })

  editor.add({
    name: "board_issue_view",
    options: { codemode: false },
    description: "Read issues: their text and comments. Pass every issue you need in one call. Use it instead of `gh issue view`.",
    input: {
      type: "object",
      properties: { numbers: { type: "array", items: { type: "number" }, minItems: 1, maxItems: MAX_READ, description: `Numbers of the issues, at most ${MAX_READ}.` }, number: { type: "number", description: "One issue, instead of `numbers`." } },
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { numbers?: number[]; number?: number }
      const wanted = named(args.numbers, args.number, "numbers")
      const repo = await repository(context.sessionID)
      const { done, failed } = await readEach(wanted, (id) => repo.read("issue", id), (id) => `Issue #${id}`)
      const read = done.map(({ value }) => value)
      const room = Math.min(MAX_BODY, share(read.flatMap((issue) => [issue.body.length, issue.comments.reduce((sum, c) => sum + c.author.length + c.body.length + 4, 0)])))
      const cut = (value: string, id: number) => (value.length > room ? `${value.slice(0, room)}\n(cut${room < MAX_BODY ? `: read #${id} alone for more` : ""})` : value)
      const slash = repo.path.lastIndexOf("/")
      const kind = family(repo.kind) === "gitea" ? "gitea" : repo.kind === "gitlab" ? "gitlab" : "github"
      const { number, url } = read[0]!
      const ref: PrRef = { kind, host: repo.host, owner: repo.path.slice(0, slash), repo: repo.path.slice(slash + 1), number, url }
      const mark = marking(outsider, ref, () => login(forge, ref))
      const shown = await mark((name) => {
        // GitHub ends the login of an app with "[bot]".
        const by = (author: string) => name(author, author.endsWith("[bot]"))
        return [
          NOTICE,
          ...read.flatMap((issue) => [
            `Issue #${issue.number} (${issue.state}) by ${by(issue.author)}, ${day(issue.createdAt)}`,
            issue.url,
            `Labels: ${oneLine(issue.labels.join(", "), 300) || "none"}`,
            quoted([`Title: ${oneLine(issue.title, 300)}`, "", cut(issue.body.trim(), issue.number) || "(no text)"].join("\n")),
            `Comments (${issue.comments.length}):`,
            ...(issue.comments.length ? [quoted(cut(issue.comments.map((c) => `${by(c.author)}: ${indented(c.body.trim(), "    ")}`).join("\n\n"), issue.number))] : []),
          ]),
        ].join("\n\n")
      })
      return text([shown, ...failed].join("\n\n"))
    },
  })

  editor.add({
    name: "board_issue_comment",
    options: { codemode: false },
    description: "Comment on an issue. Use it instead of `gh issue comment`.",
    input: { type: "object", properties: { number, body: { type: "string", description: "Comment text. Markdown allowed." } }, required: ["number", "body"], additionalProperties: false },
    execute: async (input, context) => {
      const args = input as { number: number; body: string }
      if (!args.body?.trim()) throw new Error("The comment is empty.")
      const repo = await repository(context.sessionID)
      return text(`Commented: ${await repo.comment("issue", args.number, await authored(args.body))}`)
    },
  })

  editor.add({
    name: "board_issue_create",
    options: { codemode: false },
    description: "Open an issue on this project's repository. Use it instead of `gh issue create`.",
    input: {
      type: "object",
      properties: { title: { type: "string", description: "Issue title, on one line." }, body: { type: "string", description: "Issue text. Markdown allowed." } },
      required: ["title", "body"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { title: string; body: string }
      if (!args.title?.trim()) throw new Error("The title is empty.")
      const repo = await repository(context.sessionID)
      const made = await repo.create(oneLine(args.title, 250), await authored(args.body ?? ""))
      return text(`Opened issue #${made.number}: ${made.url}`)
    },
  })

  editor.add({
    name: "board_change_read",
    options: { codemode: false },
    description:
      "For a review the board started you on, of a commit that is not on a branch of this repository: a changed file of it, whole, or its diff, as quoted text.",
    input: {
      type: "object",
      properties: {
        path: { type: "string", description: "The file's path from the repository's root." },
        diff: { type: "boolean", description: "The diff of a changed file instead of the file." },
        from: { type: "number", description: "The line to start at, from 1." },
      },
      required: ["path"],
      additionalProperties: false,
    },
    execute: async (input, context) => text(await actions.readChange((await owner(context.sessionID)).sessionID, input as { path: string; diff?: boolean; from?: number })),
  })

  const line = { type: "string" }
  editor.add({
    name: "board_findings",
    options: { codemode: false },
    description: "Lists the open findings of the codebase audit. Report those you fixed in `fixed`, all in one call.",
    input: {
      type: "object",
      properties: {
        fixed: { type: "array", items: { type: "object", properties: { id: line, how: { type: "string", description: "The commit, or a sentence on how." } }, required: ["id", "how"], additionalProperties: false } },
        confirm: { type: "array", items: line, description: "Reviewers and audit agents: ids you checked are fixed." },
      },
      additionalProperties: false,
    },
    execute: async (input, context) => text(await actions.report((await owner(context.sessionID)).sessionID, input as Parameters<Actions["report"]>[1])),
  })

  editor.add({
    name: "board_result",
    options: { codemode: false },
    description:
      "Hand in the result of work the board started you for (a review, an investigation, a fix or an audit), once and complete. The board shows it and posts it where asked; a reply alone hands nothing in.",
    input: {
      type: "object",
      properties: {
        summary: { type: "string", description: "The verdict or result, in Markdown." },
        checked: { type: "string", description: "What you checked and what you could not." },
        findings: {
          type: "array",
          description: "Problems found. A review and an audit always pass it, empty when there are none.",
          items: {
            type: "object",
            properties: {
              priority: { enum: [...PRIORITIES], description: "P0 crash, data loss, security hole or broken build; P1 urgent; P2 normal; P3 minor." },
              title: line,
              body: { type: "string", description: "What happens and how to see it." },
              fix: { type: "string", description: "Suggested fix." },
              file: line,
              line: { type: "number", description: "Line in the new version of the file." },
              security: { type: "boolean", description: "An audit sets it for a security hole." },
            },
            required: ["priority", "title", "body"],
            additionalProperties: false,
          },
        },
        fixed: { type: "array", items: line, description: "Ids of earlier findings that are fixed now, such as F1." },
        rejected: {
          type: "array",
          description: "A fix: findings that are wrong, each with the reason.",
          items: { type: "object", properties: { id: line, reason: line }, required: ["id", "reason"], additionalProperties: false },
        },
        reopened: { type: "array", items: line, description: "A review: ids a fix calls fixed that are not." },
        verdict: { enum: [...VERDICTS], description: "A review: approve, changes, or unread when you could not read the whole change." },
        withdrawn: { type: "array", items: line, description: "A review: rejected ids whose reason holds." },
      },
      required: ["summary", "checked"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const { sessionID, subagent } = await owner(context.sessionID)
      if (subagent) throw new Error("A subagent cannot hand in. Return what you found to the agent that started you.")
      return text(await actions.handIn(sessionID, input as HandIn))
    },
  })
}
