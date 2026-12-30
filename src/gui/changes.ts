import type { ChangeDiff, Changes, ChangedFile } from "../changes.js"
import { commentPlace, MAX_COMMENT_CHARS, MAX_COMMENTS, parseLines, quoteLines, type Comment } from "../comments.js"
import type { Feed } from "./feed.js"
import { fileParts } from "./files.js"
import { count, dots } from "./format.js"

const CHANGES = "changes"
/** Reading a big copy takes git a while. */
const READ_SEC = 60

export type ChangesAgent = { sessionID: string; name: string }

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * What an agent changed, file by file, with comments on its lines. The comments are drafts until one button sends them
 * together. The app's diff reports no pressed line, so a comment names its line in a field, which shows the code it means.
 */
export function createChanges(ctx: WindowContext, ui: UiLibrary, act: { sent(feed: Feed): void; closed(): void }) {
  const Dialog = ctx.GetService("Dialog")
  const Diff = ctx.GetService("Diff")
  const Toast = ctx.GetService("Toast")
  const changed = ctx.CreateSignal()
  const lines = ctx.CreateEditor()
  const words = ctx.CreateEditor()
  const { muted, heading, counts, note, card, fileList, fileBar, diffBox } = fileParts(ui)

  type Side = "old" | "new"
  type Shown = {
    feed: Feed
    agent: ChangesAgent
    /** The agent on its server, which drafts are kept by. */
    key: string
    changes?: Changes
    problem?: string
    file?: ChangedFile
    diff?: { answer: ChangeDiff; documents: DiffDocument[] } | { failed: string }
    /** Which of the file's changes is on screen. */
    at: number
    side: Side
    sending: boolean
  }
  let shown: Shown | undefined
  /** The comments not sent yet, and what was typed but not added: both stay while the app runs. */
  const drafts = new Map<string, Comment[]>()
  const typed = new Map<string, { lines: string; words: string; side: Side }>()

  const commentsOf = (mine: Shown) => drafts.get(mine.key) ?? []
  const typedKey = (mine: Shown, path: string) => `${mine.key}\0${path}`

  const putAway = () => {
    if (shown?.file) typed.set(typedKey(shown, shown.file.path), { lines: lines.Text(), words: words.Text(), side: shown.side })
  }

  const read = async (mine: Shown) => {
    mine.changes = undefined
    mine.problem = undefined
    changed.Fire()
    try {
      mine.changes = await mine.feed.run<Changes>("agentChanges", { sessionID: mine.agent.sessionID }, READ_SEC)
    } catch (error) {
      mine.problem = reason(error)
    }
    if (shown === mine) changed.Fire()
  }

  const readFile = async (mine: Shown, file: ChangedFile) => {
    mine.diff = undefined
    mine.at = 0
    changed.Fire()
    let diff: Shown["diff"]
    try {
      const answer = await mine.feed.run<ChangeDiff>("agentDiff", { sessionID: mine.agent.sessionID, path: file.path }, READ_SEC)
      diff = { answer, documents: answer.patches.map((patch) => Diff.FromPatch(patch)) }
    } catch (error) {
      diff = { failed: reason(error) }
    }
    if (shown !== mine || mine.file !== file) return
    mine.diff = diff
    // The newest change is the one the file is closest to.
    mine.at = "answer" in diff ? Math.max(0, diff.documents.length - 1) : 0
    changed.Fire()
  }

  const openFile = (mine: Shown, file: ChangedFile) => {
    mine.file = file
    const kept = typed.get(typedKey(mine, file.path))
    lines.SetText(kept?.lines ?? "")
    words.SetText(kept?.words ?? "")
    mine.side = kept?.side ?? "new"
    void readFile(mine, file)
  }

  const toList = (mine: Shown) => {
    putAway()
    mine.file = undefined
    changed.Fire()
  }

  const patchShown = (mine: Shown) => (mine.diff && "answer" in mine.diff ? mine.diff.answer.patches[mine.at] : undefined)

  /** The comment as the fields have it, or why it cannot be added yet. */
  const pending = (mine: Shown): { comment?: Comment; quote?: string; problem?: string } => {
    const place = parseLines(lines.Text())
    if (!place) return { problem: "Type a line or a range, such as 12-18." }
    let quote: string | undefined
    if (place.line) {
      const patch = patchShown(mine)
      quote = patch === undefined ? undefined : quoteLines(patch, mine.side, place.line, place.endLine)
      if (quote === undefined) return { problem: "Those lines are not in this diff." }
    }
    const text = words.Text().trim()
    if (!text) return { quote }
    if (text.length > MAX_COMMENT_CHARS) return { quote, problem: `A comment holds ${MAX_COMMENT_CHARS} characters.` }
    if (commentsOf(mine).length >= MAX_COMMENTS) return { quote, problem: `Send these first: a message holds ${MAX_COMMENTS} comments.` }
    const side = place.line && mine.side === "old" ? { side: mine.side } : {}
    return { quote, comment: { file: mine.file!.path, ...place, ...side, ...(quote ? { quote } : {}), text } }
  }

  const add = (mine: Shown) => {
    const { comment } = mine.file ? pending(mine) : {}
    if (!comment) return
    drafts.set(mine.key, [...commentsOf(mine), comment])
    typed.delete(typedKey(mine, comment.file))
    lines.SetText("")
    words.SetText("")
    changed.Fire()
  }

  const remove = (mine: Shown, comment: Comment) => {
    drafts.set(mine.key, commentsOf(mine).filter((item) => item !== comment))
    changed.Fire()
  }

  const close = () => {
    putAway()
    shown = undefined
    Dialog.Close()
    act.closed()
  }

  const send = async (mine: Shown) => {
    const comments = commentsOf(mine)
    if (!comments.length || mine.sending) return
    mine.sending = true
    mine.problem = undefined
    changed.Fire()
    try {
      await mine.feed.run("commentAgent", { sessionID: mine.agent.sessionID, comments })
      drafts.set(mine.key, commentsOf(mine).filter((item) => !comments.includes(item)))
      Toast.Success(`Sent ${count(comments.length, "comment")} to ${mine.agent.name}`)
      if (shown === mine) close()
      act.sent(mine.feed)
    } catch (error) {
      mine.problem = `Could not send: ${reason(error)}`
      if (shown !== mine) Toast.Error("Could not send the comments", reason(error))
    } finally {
      mine.sending = false
      changed.Fire()
    }
  }

  ctx.AddDialog({
    id: CHANGES,
    size: "x-large",
    onDismiss: () => {
      putAway()
      shown = undefined
      act.closed()
    },
    render: (view) => {
      changed.Version()
      lines.Version()
      words.Version()
      if (!shown) return null
      const mine = shown
      const { changes, file, diff } = mine
      const on = (run: () => void) => view.Handler(run)
      const comments = commentsOf(mine)

      const draftList = (items: Comment[], named: boolean) =>
        card(
          "drafts",
          items.map((comment, index) => {
            const place = [named ? comment.file : "", commentPlace(comment) || "whole file"].filter(Boolean).join(", ")
            return ui.row({ key: `draft:${index}`, w: "full", gap: 8, px: 12, py: 7, align: "start" }, [
              ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
                muted(place),
                ui.text(comment.text, { size: 13, lineHeight: 18, color: "text-base", wrap: true, maxLines: 4 }),
              ]),
              ui.iconButton({ key: `draft-remove:${index}`, icon: "trash", variant: "ghost-muted", label: "Remove comment", help: "Remove comment", disabled: mine.sending, onPress: on(() => remove(mine, comment)) }),
            ])
          }),
        )

      const list = (loaded: Changes) =>
        ui.col({ key: "list", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true, gap: 12 }, [
          loaded.note ? muted(loaded.note) : null,
          loaded.files.length
            ? heading(
                count(loaded.files.length + loaded.omitted, "changed file"),
                counts(loaded.files.reduce((sum, item) => ({ additions: sum.additions + item.additions, deletions: sum.deletions + item.deletions }), { additions: 0, deletions: 0 })),
              )
            : heading("No changes"),
          loaded.files.length
            ? fileList(
                loaded.files,
                (item) => on(() => openFile(mine, item)),
                (item) => {
                  const own = comments.filter((comment) => comment.file === item.path).length
                  return own ? muted(count(own, "comment"), { wrap: false, color: "text-strong" }) : null
                },
              )
            : null,
          loaded.omitted ? muted(`${count(loaded.omitted, "more file")} not listed`) : null,
          comments.length ? heading("Comments") : null,
          comments.length ? draftList(comments, true) : null,
        ])

      const fileView = (open: ChangedFile) => {
        const documents = diff && "answer" in diff ? diff.documents : []
        const document = documents[mine.at]
        const { quote, comment, problem } = pending(mine)
        const own = comments.filter((item) => item.file === open.path)
        const step = (by: number) => on(() => {
          mine.at += by
          changed.Fire()
        })
        return ui.col({ key: "file", w: "full", grow: 1, minH: 0, shrink: true, gap: 8 }, [
          fileBar(open, on(() => toList(mine))),
          diff && "answer" in diff && diff.answer.cut ? note(diff.answer.note, "warning") : null,
          documents.length > 1
            ? ui.row({ w: "full", gap: 8, align: "center" }, [
                ui.iconButton({ key: "change-earlier", icon: "chevron-left", variant: "ghost", label: "Earlier change", help: "Earlier change", disabled: mine.at === 0, onPress: step(-1) }),
                muted(`Change ${mine.at + 1} of ${documents.length}`, { wrap: false }),
                ui.iconButton({ key: "change-later", icon: "chevron-right", variant: "ghost", label: "Later change", help: "Later change", disabled: mine.at === documents.length - 1, onPress: step(1) }),
              ])
            : null,
          !diff
            ? ui.col({ w: "full", grow: 1, center: true }, [ui.loader({ size: 16 })])
            : "failed" in diff
              ? note(diff.failed, "danger")
              : document
                ? diffBox(open.path, document)
                : muted(diff.answer.note || "No text changes"),
          own.length ? ui.col({ w: "full", maxH: 120, shrink: true, scrollY: true }, [draftList(own, false)]) : null,
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.field({ key: "comment-lines", grow: 1, shrink: true, minW: 0, editor: lines, placeholder: "Line, such as 12 or 12-18", label: "Line or range" }),
            ui.select({
              key: "comment-side",
              label: "Line numbers",
              maxW: 140,
              value: mine.side,
              options: [{ value: "new", label: "New lines" }, { value: "old", label: "Old lines" }],
              onChange: view.Handler((event) => {
                mine.side = event.value === "old" ? "old" : "new"
                changed.Fire()
              }),
            }),
          ]),
          quote !== undefined ? ui.text(quote || "(empty line)", { w: "full", mono: true, size: 12, lineHeight: 18, color: "text-base", wrap: true, maxLines: 3 }) : null,
          ui.field({ key: "comment-text", w: "full", minH: 60, maxH: 140, editor: words, multiline: true, placeholder: "What should change?", label: "Comment", onSubmit: on(() => add(mine)) }),
          ui.row({ w: "full", gap: 8, align: "center" }, [
            muted(problem ?? (lines.Text().trim() ? "" : "Without a line the comment is on the whole file."), { grow: 1, shrink: true, minW: 0 }),
            ui.button({ key: "comment-add", text: "Add comment", variant: "neutral", disabled: !comment, onPress: on(() => add(mine)) }),
          ]),
        ])
      }

      const about = changes && changes.source === "copy" ? dots(changes.branch, changes.base ? `since ${changes.base.slice(0, 7)}` : "") : ""
      return ui.col({ w: "full", h: "full", minH: 0, gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.row({ w: "full", gap: 8, align: "start" }, [
          ui.col({ grow: 1, shrink: true, minW: 0, gap: 4 }, [
            ui.text(`Changes by ${mine.agent.name}`, { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", wrap: true, maxLines: 2 }),
            about ? muted(about) : null,
          ]),
          ui.iconButton({
            key: "changes-reload",
            icon: "refresh",
            variant: "ghost-muted",
            label: "Reload",
            help: "Reload",
            disabled: mine.sending,
            onPress: on(() => {
              void read(mine)
              if (mine.file) void readFile(mine, mine.file)
            }),
          }),
        ]),
        mine.problem ? note(mine.problem, "danger") : null,
        changes ? (file ? fileView(file) : list(changes)) : ui.col({ w: "full", grow: 1, center: true }, [mine.problem ? null : ui.loader({ size: 16 })]),
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({ key: "changes-close", text: "Close", variant: "ghost", onPress: on(close) }),
          ui.button({
            key: "changes-send",
            text: comments.length ? `Send ${count(comments.length, "comment")}` : "Send comments",
            variant: "primary",
            disabled: !comments.length,
            loading: mine.sending,
            onPress: on(() => void send(mine)),
          }),
        ]),
      ])
    },
  })

  return (feed: Feed, agent: ChangesAgent) => {
    shown = { feed, agent, key: `${feed.server}\0${agent.sessionID}`, at: 0, side: "new", sending: false }
    Dialog.Open(CHANGES)
    void read(shown)
  }
}
