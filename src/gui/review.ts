import type { FileDiff, MergeMethod, Review, ReviewFile } from "../forge/review.js"
import type { Entry } from "../store.js"
import { unpassed } from "../view/checks.js"
import type { Feed } from "./feed.js"
import { count, dots } from "./format.js"

const REVIEW = "review"

const DECISIONS: Record<string, string> = { APPROVED: "Approved", CHANGES_REQUESTED: "Changes requested", REVIEW_REQUIRED: "Review required", NONE: "No review" }
const CONFLICTS = { none: "No conflicts", conflicting: "Has conflicts", unknown: "Conflicts not checked yet" }
const CHECKS = {
  pass: { icon: "circle-check", color: "status-success", text: "Passed" },
  fail: { icon: "circle-x", color: "status-danger", text: "Failed" },
  pending: { icon: "clock", color: "icon-weak", text: "Pending" },
  approval: { icon: "circle-exclamation", color: "status-warning", text: "Waiting for approval" },
} as const
const STATES = { OPEN: "Open", CLOSED: "Closed", MERGED: "Merged" }

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

const mergeLabel = (method: Review["methods"][number]) =>
  method.id === "merge" ? "Merge" : method.id === "squash" ? "Squash and merge" : method.label === "Rebase" ? "Rebase and merge" : "Fast-forward merge"

/** A file's patch with the header a host leaves out, which the app's diff needs to name the file. */
export function wholePatch(file: Pick<ReviewFile, "path" | "oldPath" | "status">, patch: string): string {
  const body = patch.endsWith("\n") ? patch : `${patch}\n`
  if (/^(diff --git|--- )/.test(body)) return body
  const before = file.oldPath ?? file.path
  return `diff --git a/${before} b/${file.path}\n--- ${file.status === "added" ? "/dev/null" : `a/${before}`}\n+++ ${file.status === "removed" ? "/dev/null" : `b/${file.path}`}\n${body}`
}

/** The review window of a PR: its state, checks, changed files and diffs, and the merge, which only a person starts. */
export function createReview(ctx: WindowContext, ui: UiLibrary, act: { session(feed: Feed, entry: Entry): void; browser(url: string): void; merged(feed: Feed): void; closed(): void }) {
  const Dialog = ctx.GetService("Dialog")
  const Diff = ctx.GetService("Diff")
  const System = ctx.GetService("System")
  const Toast = ctx.GetService("Toast")
  const changed = ctx.CreateSignal()
  type Shown = {
    feed: Feed
    entry: Entry
    review?: Review
    problem?: string
    view: "overview" | "file" | "merge"
    file?: ReviewFile
    diff?: { answer: FileDiff; document?: DiffDocument } | { failed: string }
    method?: MergeMethod
    merging: boolean
  }
  let shown: Shown | undefined

  const read = async (mine: Shown) => {
    mine.review = undefined
    changed.Fire()
    try {
      mine.review = await mine.feed.run<Review>("prReview", { url: mine.entry.url })
    } catch (error) {
      mine.problem ??= reason(error)
    }
    if (shown === mine) changed.Fire()
  }

  const openFile = async (mine: Shown, file: ReviewFile) => {
    mine.view = "file"
    mine.file = file
    mine.diff = undefined
    changed.Fire()
    let diff: Shown["diff"]
    try {
      const answer = await mine.feed.run<FileDiff>("prDiff", { url: mine.entry.url, path: file.path, head: mine.review!.head })
      diff = { answer, document: answer.patch ? Diff.FromPatch(wholePatch(file, answer.patch)) : undefined }
    } catch (error) {
      diff = { failed: reason(error) }
    }
    if (shown !== mine || mine.file !== file) return
    mine.diff = diff
    changed.Fire()
  }

  const merge = async (mine: Shown, method: MergeMethod) => {
    const review = mine.review
    if (!review || mine.merging) return
    mine.merging = true
    mine.problem = undefined
    changed.Fire()
    try {
      await mine.feed.run("mergePr", { url: mine.entry.url, sha: review.head, method })
      Toast.Success(`Merged #${review.number}`)
      if (shown === mine) close()
      act.merged(mine.feed)
    } catch (error) {
      mine.problem = `Could not merge: ${reason(error)}`
      if (shown !== mine) return void Toast.Error("Could not merge", reason(error))
      mine.view = "overview"
      void read(mine)
    } finally {
      mine.merging = false
      changed.Fire()
    }
  }

  const close = () => {
    shown = undefined
    Dialog.Close()
    act.closed()
  }

  ctx.AddDialog({
    id: REVIEW,
    size: "x-large",
    onDismiss: () => {
      shown = undefined
      act.closed()
    },
    render: (view) => {
      changed.Version()
      if (!shown) return null
      const mine = shown
      const { entry, review } = mine
      const on = (run: () => void) => view.Handler(run)
      const go = (next: Shown["view"]) => () => {
        mine.view = next
        changed.Fire()
      }
      const muted = (content: string, more: UiTextProps = {}) => ui.text(content, { size: 12, lineHeight: 16, color: "text-muted", wrap: true, ...more })
      const heading = (content: string, end?: UiNode) =>
        ui.row({ w: "full", gap: 8, align: "center", pt: 4 }, [ui.text(content, { size: 13, lineHeight: 16, weight: "medium", color: "text-strong", role: "heading" }), end ?? null])
      const counts = (item: { additions: number; deletions: number }) =>
        ui.row({ gap: 6 }, [
          ui.text(`+${item.additions}`, { size: 12, lineHeight: 16, color: "status-success", tabular: true }),
          ui.text(`-${item.deletions}`, { size: 12, lineHeight: 16, color: "status-danger", tabular: true }),
        ])
      const note = (content: string, tone: "warning" | "danger") =>
        ui.row({ w: "full", gap: 8, align: "start", role: tone === "danger" ? "alert" : "status" }, [
          ui.icon("circle-exclamation", { size: 16, color: `status-${tone}` }),
          ui.text(content, { size: 13, lineHeight: 16, color: "text-base", wrap: true, grow: 1, shrink: true, minW: 0 }),
        ])
      const card = (key: string, rows: UiNode[]) => ui.col({ key, w: "full", radius: 8, border: "border-weak", clip: true }, rows)

      const overview = (loaded: Review) =>
        ui.col({ key: "overview", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true, gap: 12 }, [
          loaded.blocked && loaded.state === "OPEN" ? note(`Cannot merge: ${loaded.blocked}`, "warning") : null,
          heading(loaded.checks.length ? "Checks" : "No checks"),
          loaded.checks.length
            ? card(
                "checks",
                loaded.checks.map((check, index) => {
                  const look = CHECKS[check.state]
                  return ui.row({ key: `check:${index}`, w: "full", gap: 8, px: 12, py: 7, align: "center" }, [
                    ui.icon(look.icon, { size: 16, color: look.color }),
                    ui.text(check.name, { size: 13, lineHeight: 16, color: "text-chrome", truncate: true, noWrap: true, grow: 1, shrink: true, minW: 0 }),
                    muted(look.text, { wrap: false }),
                  ])
                }),
              )
            : null,
          heading(count(loaded.fileCount, "changed file"), counts(loaded)),
          card(
            "files",
            loaded.files.map((file) =>
              ui.row(
                {
                  key: `file:${file.path}`,
                  w: "full",
                  gap: 8,
                  px: 12,
                  py: 7,
                  align: "center",
                  role: "button",
                  label: `${file.path}, ${file.status}`,
                  focusable: true,
                  hover: "surface-hover",
                  press: "surface-press",
                  onPress: on(() => void openFile(mine, file)),
                },
                [
                  ui.icon(`file:${file.path.split("/").at(-1)!}`, { size: 16 }),
                  ui.text(file.path, { size: 13, lineHeight: 16, color: "text-chrome", truncate: true, noWrap: true, grow: 1, shrink: true, minW: 0, help: file.oldPath ? `Renamed from ${file.oldPath}` : undefined }),
                  file.status === "modified" ? null : muted(file.status, { wrap: false }),
                  counts(file),
                ],
              ),
            ),
          ),
          loaded.omitted ? muted(`${count(loaded.omitted, "more file")} not listed`) : null,
        ])

      const fileView = (file: ReviewFile) => {
        const { diff } = mine
        const body = !diff
          ? ui.col({ w: "full", grow: 1, center: true }, [ui.loader({ size: 16 })])
          : "failed" in diff
            ? note(diff.failed, "danger")
            : diff.document
              ? ui.col({ key: `diff:${file.path}`, w: "full", grow: 1, minH: 0, shrink: true, radius: 8, border: "border-weak", clip: true }, [
                  ui.diffView({ w: "full", h: "full", diff: diff.document, mode: "unified", file: file.path }),
                ])
              : muted(diff.answer.note || "No text changes")
        return ui.col({ key: "file", w: "full", grow: 1, minH: 0, shrink: true, gap: 12 }, [
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.iconButton({ key: "review-back", icon: "arrow-left", variant: "ghost", label: "All files", help: "All files", onPress: on(go("overview")) }),
            ui.text(file.path, { size: 13, lineHeight: 16, weight: "medium", color: "text-strong", truncate: true, noWrap: true, grow: 1, shrink: true, minW: 0 }),
            counts(file),
          ]),
          diff && "answer" in diff && diff.answer.cut ? note("The rest of this diff is left out (over 200 KB)", "warning") : null,
          body,
        ])
      }

      const method = review?.methods.find((item) => item.id === mine.method) ?? review?.methods[0]
      const mergeView = (loaded: Review) =>
        ui.col({ key: "merge", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true, gap: 12 }, [
          heading(`Merge into ${loaded.base}`),
          muted(`Merges ${loaded.branch} at commit ${loaded.head.slice(0, 7)}.`),
          unpassed(loaded.checks) ? note(unpassed(loaded.checks)!, "warning") : null,
          ui.col({ key: "methods", w: "full", gap: 2 },
            loaded.methods.map((item) =>
              ui.option(
                {
                  key: `method:${item.id}`,
                  direction: "row",
                  w: "full",
                  gap: 10,
                  px: 12,
                  py: 8,
                  radius: 6,
                  align: "center",
                  label: item.label,
                  focusable: true,
                  disabled: mine.merging,
                  selected: item.id === method?.id,
                  fill: item.id === method?.id ? "surface-selected" : undefined,
                  hover: "surface-hover",
                  press: "surface-press",
                  onPress: on(() => {
                    mine.method = item.id
                    changed.Fire()
                  }),
                },
                [
                  ui.text(item.label, { size: 13, lineHeight: 20, color: "text-strong", grow: 1 }),
                  item.id === method?.id ? ui.icon("check", { size: 16, color: "icon-base" }) : null,
                ],
              ),
            ),
          ),
        ])

      const footer =
        mine.view === "merge" && review && method
          ? [
              ui.button({ key: "merge-cancel", text: "Back", variant: "ghost", disabled: mine.merging, onPress: on(go("overview")) }),
              ui.button({ key: "merge-confirm", text: mergeLabel(method), variant: "primary", loading: mine.merging, onPress: on(() => void merge(mine, method.id)) }),
            ]
          : [
              ui.button({ key: "review-browser", text: "Open in browser", variant: "ghost", onPress: on(() => act.browser(entry.url)) }),
              entry.sessionID
                ? ui.button({
                    key: "review-session",
                    text: "Go to session",
                    variant: "ghost",
                    onPress: on(() => {
                      close()
                      act.session(mine.feed, entry)
                    }),
                  })
                : null,
              ui.button({ key: "review-close", text: "Close", variant: "neutral", onPress: on(close) }),
              review?.state === "OPEN" && review.methods.length ? ui.button({ key: "review-merge", text: "Merge", variant: "primary", disabled: !!review.blocked, onPress: on(go("merge")) }) : null,
            ]

      return ui.col({ w: "full", h: "full", minH: 0, gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.row({ w: "full", gap: 8, align: "start" }, [
          ui.col({ grow: 1, shrink: true, minW: 0, gap: 4 }, [
            ui.text(`${entry.pr ? `#${entry.pr} ` : ""}${review?.title ?? entry.title}`, { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", wrap: true, maxLines: 2 }),
            review ? muted(dots(review.draft ? "Draft" : STATES[review.state], DECISIONS[review.review] ?? review.review, CONFLICTS[review.conflicts], `${review.branch} \u2192 ${review.base}`)) : null,
          ]),
          ui.iconButton({ key: "review-copy", icon: "copy", variant: "ghost-muted", label: "Copy link", help: "Copy link", onPress: on(() => System.CopyText(entry.url)) }),
          ui.iconButton({
            key: "review-reload",
            icon: "refresh",
            variant: "ghost-muted",
            label: "Reload",
            help: "Reload",
            disabled: !review || mine.merging,
            onPress: on(() => {
              mine.problem = undefined
              mine.view = "overview"
              void read(mine)
            }),
          }),
        ]),
        mine.problem ? note(mine.problem, "danger") : null,
        review
          ? mine.view === "file" && mine.file
            ? fileView(mine.file)
            : mine.view === "merge"
              ? mergeView(review)
              : overview(review)
          : ui.col({ w: "full", grow: 1, center: true }, [mine.problem ? null : ui.loader({ size: 16 })]),
        ui.row({ w: "full", gap: 8, justify: "end" }, footer),
      ])
    },
  })

  return (feed: Feed, entry: Entry) => {
    shown = { feed, entry, view: "overview", merging: false }
    Dialog.Open(REVIEW)
    void read(shown)
  }
}
