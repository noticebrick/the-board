import type { FileDiff, MergeMethod, Review, ReviewFile } from "../forge/review.js"
import type { Entry } from "../store.js"
import { wholePatch } from "../patch.js"
import { unpassed } from "../view/checks.js"
import type { Feed } from "./feed.js"
import { fileParts } from "./files.js"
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

/** The work on a pull request, which the window shows with the rest when the server has it. `outside`: nobody on the board opened it. */
export type ReviewWork = {
  work(view: View, at: At): UiNode[]
  conversation(feed: Feed, entry: Entry): (UiNode | null)[]
  /** `also` goes into their menu. */
  /** `quiet`: another button of the window is the main one. */
  buttons(view: View, at: At, state: { broken: boolean; quiet: boolean }, also: { id: string; title: string; icon: IconName; run(): void }[]): UiNode[]
  load(feed: Feed, entry: Entry): void
  /** Whether the board has reviewed it, and whether findings of its reviews are open. */
  standing(feed: Feed, entry: Entry): { reviewed: boolean; flagged: boolean }
  version(): number
}
export type At = { feed: Feed; entry: Entry; narrow: boolean; back(): void; leave(): void }

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

const mergeLabel = (method: Review["methods"][number]) =>
  method.id === "merge" ? "Merge" : method.id === "squash" ? "Squash and merge" : method.label === "Rebase" ? "Rebase and merge" : "Fast-forward merge"

/** The review window of a PR: its state, checks, changed files and diffs, and the merge, which only a person starts. */
export function createReview(ctx: WindowContext, ui: UiLibrary, act: { session(feed: Feed, entry: Entry): void; browser(url: string): void; merged(feed: Feed): void; closed(): void; seen(feed: Feed): void }, extra: ReviewWork) {
  const Dialog = ctx.GetService("Dialog")
  const Diff = ctx.GetService("Diff")
  const System = ctx.GetService("System")
  const Layout = ctx.GetService("Layout")
  const Toast = ctx.GetService("Toast")
  const changed = ctx.CreateSignal()
  const { muted, heading, counts, note, card, fileList, fileBar, diffBox } = fileParts(ui)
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
    outside: boolean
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
      extra.version()
      if (!shown) return null
      const mine = shown
      act.seen(mine.feed)
      const narrow = Layout.Narrow()
      const at: At = {
        feed: mine.feed,
        entry: mine.entry,
        narrow,
        back: () => {
          if (shown === mine) Dialog.Open(REVIEW)
        },
        leave: close,
      }
      const { entry, review } = mine
      const on = (run: () => void) => view.Handler(run)
      const go = (next: Shown["view"]) => () => {
        mine.view = next
        changed.Fire()
      }
      const overview = (loaded: Review) =>
        ui.col({ key: "overview", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true, gap: 12 }, [
          loaded.blocked && loaded.state === "OPEN" && !mine.outside ? note(`Cannot merge: ${loaded.blocked}`, "warning") : null,
          ...extra.work(view, at),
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
          fileList(loaded.files, (file) => on(() => void openFile(mine, file))),
          loaded.omitted ? muted(`${count(loaded.omitted, "more file")} not listed`) : null,
          ...extra.conversation(mine.feed, entry),
        ])

      const fileView = (file: ReviewFile) => {
        const { diff } = mine
        const body = !diff
          ? ui.col({ w: "full", grow: 1, center: true }, [ui.loader({ size: 16 })])
          : "failed" in diff
            ? note(diff.failed, "danger")
            : diff.document
              ? diffBox(file.path, diff.document)
              : muted(diff.answer.note || "No text changes")
        return ui.col({ key: "file", w: "full", grow: 1, minH: 0, shrink: true, gap: 12 }, [
          fileBar(file, on(go("overview"))),
          diff && "answer" in diff && diff.answer.cut ? note("The rest of this diff is left out (over 200 KB)", "warning") : null,
          body,
        ])
      }

      const toSessionWords = entry.agent ? `Go to ${entry.agent}` : "Go to session"
      const toSession = () => {
        close()
        act.session(mine.feed, entry)
      }

      // On a narrow screen the links go into the menu of the other actions, when there is one.
      const mergeable = review?.state === "OPEN" && !!review.methods.length && !mine.outside
      const broken = !!review && (review.conflicts === "conflicting" || review.checks.some((check) => check.state === "fail"))
      const standing = extra.standing(mine.feed, entry)
      // Merging stays possible, but what has to be fixed comes first.
      const needsFix = broken || standing.flagged
      const own = extra.buttons(view, at, { broken, quiet: mergeable && !review.blocked && !needsFix }, narrow
        ? [
            { id: "browser", title: "Open in browser", icon: "arrow-up-right" as const, run: () => act.browser(entry.url) },
            ...(entry.sessionID ? [{ id: "session", title: toSessionWords, icon: "speech-bubble" as const, run: toSession }] : []),
          ]
        : [])
      const folded = narrow && own.length > 0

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
              folded ? null : ui.button({ key: "review-browser", text: "Open in browser", variant: "ghost", onPress: on(() => act.browser(entry.url)) }),
              entry.sessionID && !folded ? ui.button({ key: "review-session", text: toSessionWords, variant: "ghost", onPress: on(toSession) }) : null,
              ui.button({ key: "review-close", text: "Close", variant: "neutral", onPress: on(close) }),
              ...own,
              mergeable ? ui.button({ key: "review-merge", text: "Merge", variant: needsFix ? "neutral" : "primary", disabled: !!review.blocked, onPress: on(go("merge")) }) : null,
            ]

      return ui.col({ w: "full", h: "full", minH: 0, gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.row({ w: "full", gap: 8, align: "start" }, [
          ui.col({ grow: 1, shrink: true, minW: 0, gap: 4 }, [
            ui.text(`${entry.pr ? `#${entry.pr} ` : ""}${review?.title ?? entry.title}`, { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", wrap: true, maxLines: 2 }),
            review ? muted(dots(review.draft ? "Draft" : STATES[review.state], review.review === "NONE" && extra.standing(mine.feed, entry).reviewed ? "" : (DECISIONS[review.review] ?? review.review), CONFLICTS[review.conflicts], `${review.branch} \u2192 ${review.base}`)) : null,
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
              extra.load(mine.feed, mine.entry)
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
        ui.frame({ w: "full", direction: "row", wrap: true, gap: 8, justify: "end", align: "center" }, footer),
      ])
    },
  })

  return (feed: Feed, entry: Entry, outside = false) => {
    shown = { feed, entry, view: "overview", merging: false, outside }
    Dialog.Open(REVIEW)
    void read(shown)
    extra.load(feed, entry)
  }
}
