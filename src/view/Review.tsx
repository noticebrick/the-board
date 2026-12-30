/** @jsxImportSource @opentui/solid */
import { TextAttributes } from "@opentui/core"
import { createEffect, createSignal, For, Show } from "solid-js"
import type { FileDiff, MergeMethod, Review, ReviewFile } from "../forge/review.js"
import { errorText as message } from "../refusal.js"
import { unpassed } from "./checks.js"
import { diffRuns, printable, type LineKind } from "./diff.js"
import { fitStart } from "./fit.js"
import type { BoardHost } from "./host.js"
import { KINDS, type ActionKind } from "../action-text.js"
import type { createItems } from "./Items.js"

export type ReviewEntry = { url: string; pr: number | null; task: string; title: string; sessionID: string | null }

type View = "files" | "diff" | "method" | "confirm"
type Keys = { up(): void; down(): void; enter(): void; back(): void; merge(): void; browser(): void; session(): void; task(): void; reload(): void; fix(): void; review(): void; more(): void }

const DECISIONS: Record<string, string> = { APPROVED: "Approved", CHANGES_REQUESTED: "Changes requested", REVIEW_REQUIRED: "Review required", NONE: "No review" }
const CONFLICTS = { none: "No conflicts", conflicting: "Has conflicts", unknown: "Conflicts not checked yet" }
const CHECKS = { pass: ["✓", "passed"], fail: ["✗", "failed"], pending: ["●", "pending"], approval: ["!", "waiting for approval"] } as const

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

/** The review window of a PR: its state, checks, changed files and diffs, and the merge. */
export function createReview(input: {
  host: BoardHost
  scrollbar: () => object | undefined
  keyed: () => boolean
  setKeyed: (value: boolean) => void
  resetKeys: () => void
  openSession: (entry: ReviewEntry) => void
  revealTask: (entry: ReviewEntry) => void
  hasTask: (entry: ReviewEntry) => boolean
  merged: () => void
  /** The work on a pull request: what was done, what fits now and the rest. */
  work: () => ReturnType<typeof createItems>["review"]
}) {
  const host = input.host
  const theme = host.theme
  const [keys, setKeys] = createSignal<Keys | undefined>()
  const binds: [keyof Keys, string, string][] = [
    ["up", "up", "Previous"],
    ["down", "down", "Next"],
    ["enter", "return", "Open"],
    ["back", "left", "Back"],
    ["merge", "m", "Merge"],
    ["browser", "b", "Open in browser"],
    ["session", "s", "Go to session"],
    ["task", "t", "Reveal task"],
    ["reload", "r", "Reload"],
    ["fix", "f", "Fix"],
    ["review", "v", "Review"],
    ["more", "o", "More actions"],
  ]
  host.commands(() =>
    binds.map(([name, bind, title]) => ({ id: `the-board.review.${name}`, title, bind, hidden: true, dialog: true, enabled: () => !!keys(), run: () => keys()?.[name]() })),
  )

  /** Resolves when the window closes; "unsupported" when the server is too old to review, so the caller can offer its menu. */
  const open = (entry: ReviewEntry) =>
    new Promise<"unsupported" | undefined>((resolve) => {
      const [data, setData] = createSignal<Review | undefined>()
      const [problem, setProblem] = createSignal<string | undefined>()
      const [view, setView] = createSignal<View>("files")
      const [cursor, setCursor] = createSignal(0)
      const [choice, setChoice] = createSignal(0)
      const [method, setMethod] = createSignal<Review["methods"][number] | undefined>()
      const [file, setFile] = createSignal<ReviewFile | undefined>()
      const [diff, setDiff] = createSignal<FileDiff | string | undefined>()
      const [merging, setMerging] = createSignal(false)
      let scroll: any
      let closed = false

      const close = (result?: "unsupported") => {
        if (closed) return
        closed = true
        setKeys(undefined)
        host.dialogs.clear()
        resolve(result)
      }

      const read = async () => {
        setData(undefined)
        try {
          const next = await host.api.prReview({ url: entry.url })
          if (closed) return
          setData(next)
          setCursor((i) => Math.min(i, Math.max(0, next.files.length - 1)))
        } catch (error) {
          if (closed) return
          if (/method_not_found|Unknown RPC method/.test(message(error))) return close("unsupported")
          setProblem(message(error))
        }
      }
      const reload = () => {
        if (merging()) return
        setProblem(undefined)
        setView("files")
        void read()
        work.load(entry)
      }

      const work = input.work()
      const outside = work.outside(entry)
      const broken = () => data()?.conflicts === "conflicting" || !!data()?.checks.some((check) => check.state === "fail")
      const main = () => (data()?.state === "OPEN" ? work.main(entry, broken()) : undefined)
      const again = () => void open(entry)
      const begin = (kind: "fix" | "review") => {
        if (main() !== kind) return
        close()
        work.start(entry, kind, again)
      }
      const more = () => {
        if (data()?.state !== "OPEN" || !work.offered(entry)) return
        close()
        work.menu(entry, again)
      }

      const showDiff = async (next: ReviewFile) => {
        const head = data()!.head
        setFile(next)
        setDiff(undefined)
        setView("diff")
        queueMicrotask(() => scroll?.scrollTo?.(0))
        try {
          const answer = await host.api.prDiff({ url: entry.url, path: next.path, head })
          if (file() === next) setDiff(answer)
        } catch (error) {
          if (file() === next) setDiff(message(error))
        }
      }

      const startMerge = () => {
        const review = data()
        if (!review || merging() || outside) return
        if (review.blocked) return host.toast(review.blocked, "warning")
        const only = review.methods.length === 1 ? review.methods[0] : undefined
        setMethod(only)
        setChoice(0)
        setView(only ? "confirm" : "method")
        queueMicrotask(() => scroll?.scrollTo?.(0))
      }

      const merge = async (id: MergeMethod) => {
        const review = data()!
        setMerging(true)
        try {
          await host.api.mergePr({ url: entry.url, sha: review.head, method: id })
          host.toast(`Merged #${review.number}`, "success")
          input.merged()
          close()
        } catch (error) {
          if (closed) return host.toast(`Could not merge: ${message(error)}`, "error")
          setProblem(`Could not merge: ${message(error)}`)
          setView("files")
          void read()
        } finally {
          setMerging(false)
        }
      }

      // The rows of the two merge steps, each with what picking it does.
      const rows = (): { label: string; run: () => void }[] => {
        const review = data()
        if (!review) return []
        const cancel = { label: "Cancel", run: () => void setView("files") }
        if (view() === "method") return [...review.methods.map((m) => ({ label: m.label, run: () => (setMethod(m), setChoice(0), void setView("confirm")) })), cancel]
        const picked = method()
        if (view() !== "confirm" || !picked) return []
        const label = picked.id === "merge" ? "Merge" : picked.id === "squash" ? "Squash and merge" : picked.id === "rebase" && picked.label === "Rebase" ? "Rebase and merge" : "Fast-forward merge"
        return [cancel, { label, run: () => void merge(picked.id) }]
      }

      const step = (delta: number) => {
        if (view() === "diff") return void scroll?.scrollBy?.(delta * 3)
        input.setKeyed(true)
        if (view() === "files") {
          const total = data()?.files.length ?? 0
          if (!total) return
          setCursor((i) => (i + delta + total) % total)
          return void queueMicrotask(() => scroll?.scrollChildIntoView?.(`review-file-${cursor()}`))
        }
        setChoice((i) => (i + delta + rows().length) % rows().length)
      }
      const enter = () => {
        if (merging()) return
        if (view() === "files") {
          const next = data()?.files[cursor()]
          if (next) void showDiff(next)
        } else if (view() === "diff") setView("files")
        else rows()[choice()]?.run()
      }
      const back = () => {
        if (merging() || view() === "files") return
        setView("files")
        queueMicrotask(() => scroll?.scrollChildIntoView?.(`review-file-${cursor()}`))
      }
      const browser = () => host.navigation.openUrl(entry.url)
      const session = () => {
        if (!entry.sessionID) return host.toast("This PR has no session recorded", "warning")
        close()
        input.openSession(entry)
      }
      const task = () => {
        if (!input.hasTask(entry)) return
        close()
        input.revealTask(entry)
      }

      const narrow = () => host.columns() < 70
      const inner = () => Math.max(20, Math.min(88, host.columns() - 2) - (narrow() ? 3 : 5))
      const lit = (selected: boolean) => selected && (!host.touch() || input.keyed())
      const color = (kind: LineKind) => (kind === "added" ? theme.success : kind === "removed" ? theme.error : kind === "hunk" ? theme.info : theme.text.muted)
      const hint = (key: string) => (!key || narrow() || host.touch() ? "" : `${key} `)

      const Button = (props: { label: string; key_: string; off?: boolean; run: () => void }) => (
        <box flexShrink={0} onMouseUp={props.run}>
          <text wrapMode="none" fg={props.off ? theme.text.muted : theme.action}>{`[ ${hint(props.key_)}${props.label} ]`}</text>
        </box>
      )

      const Files = (props: { review: Review }) => (
        <box flexDirection="column" flexShrink={0}>
          <text wrapMode="word" fg={theme.text.muted}>
            {`${props.review.draft ? "Draft" : props.review.state[0] + props.review.state.slice(1).toLowerCase()} · ${printable(props.review.branch)} → ${printable(props.review.base)}`}
          </text>
          <text wrapMode="word" fg={theme.text.base}>
            {[props.review.review === "NONE" && work.standing(entry.url).reviewed ? "" : (DECISIONS[props.review.review] ?? props.review.review), CONFLICTS[props.review.conflicts]].filter(Boolean).join(" · ")}
          </text>
          <Show when={props.review.blocked && !outside}>
            <text wrapMode="word" fg={theme.warning}>{`Cannot merge: ${props.review.blocked}`}</text>
          </Show>
          <Show when={work.standing(entry.url).actions}>
            <box flexDirection="column" flexShrink={0} marginTop={1}>
              <work.Work entry={entry} back={again} leave={() => close()} />
            </box>
          </Show>
          <text attributes={TextAttributes.BOLD} marginTop={1} fg={theme.text.base}>
            {props.review.checks.length ? `Checks (${props.review.checks.length})` : "No checks"}
          </text>
          <For each={props.review.checks}>
            {(check) => (
              <box flexDirection="row" flexShrink={0} gap={1}>
                <text flexShrink={0} fg={check.state === "pass" ? theme.success : check.state === "fail" ? theme.error : theme.warning}>
                  {CHECKS[check.state][0]}
                </text>
                <text flexShrink={1} wrapMode="none" fg={theme.text.base}>
                  {fitStart(printable(check.name), inner() - CHECKS[check.state][1].length - 4)}
                </text>
                <box flexGrow={1} />
                <text flexShrink={0} wrapMode="none" fg={theme.text.muted}>
                  {CHECKS[check.state][1]}
                </text>
              </box>
            )}
          </For>
          <box flexDirection="row" flexShrink={0} marginTop={1} gap={1}>
            <text attributes={TextAttributes.BOLD} fg={theme.text.base}>{`Files (${props.review.fileCount})`}</text>
            <text fg={theme.success}>{`+${props.review.additions}`}</text>
            <text fg={theme.error}>{`-${props.review.deletions}`}</text>
          </box>
          <For each={props.review.files}>
            {(item, index) => {
              const selected = () => lit(cursor() === index())
              const counts = () => `+${item.additions} -${item.deletions}`
              return (
                <box
                  id={`review-file-${index()}`}
                  flexDirection="row"
                  flexShrink={0}
                  justifyContent="space-between"
                  gap={2}
                  backgroundColor={selected() ? theme.selected.background : undefined}
                  onMouseMove={() => setCursor(index())}
                  onMouseUp={() => (setCursor(index()), void showDiff(item))}
                >
                  <text flexShrink={1} wrapMode="none" fg={selected() ? theme.selected.text : theme.text.base}>
                    {fitStart(printable(item.path), inner() - counts().length - 3)}
                  </text>
                  <box flexDirection="row" flexShrink={0} gap={1}>
                    <text fg={theme.success}>{`+${item.additions}`}</text>
                    <text fg={theme.error}>{`-${item.deletions}`}</text>
                  </box>
                </box>
              )
            }}
          </For>
          <Show when={props.review.omitted > 0}>
            <text wrapMode="word" fg={theme.text.muted}>{`${count(props.review.omitted, "more file")} not listed.`}</text>
          </Show>
          <Show when={work.offered(entry)}>
            <box flexDirection="column" flexShrink={0} marginTop={1}>
              <text attributes={TextAttributes.BOLD} fg={theme.text.base}>Description</text>
              <work.Conversation entry={entry} />
            </box>
          </Show>
        </box>
      )

      const Diff = () => {
        const loaded = () => {
          const value = diff()
          return typeof value === "object" ? value : undefined
        }
        return (
          <box flexDirection="column" flexShrink={0}>
            <Show when={file()?.oldPath}>
              <text wrapMode="char" fg={theme.text.muted}>{`Renamed from ${printable(file()!.oldPath!)}`}</text>
            </Show>
            <Show when={loaded()} fallback={<text wrapMode="word" fg={diff() ? theme.error : theme.text.muted}>{(diff() as string | undefined) ?? "Loading…"}</text>}>
              <Show when={loaded()!.patch} fallback={<text wrapMode="word" fg={theme.text.muted}>{loaded()!.note}</text>}>
                <For each={diffRuns(loaded()!.patch)}>
                  {(run) => (
                    <text flexShrink={0} wrapMode="char" fg={run.kind === "context" ? theme.text.base : color(run.kind)}>
                      {run.text}
                    </text>
                  )}
                </For>
              </Show>
              <Show when={loaded()!.cut}>
                <text wrapMode="word" fg={theme.warning}>The rest of this diff is left out (over 200 KB).</text>
              </Show>
            </Show>
          </box>
        )
      }

      const Merge = () => (
        <box flexDirection="column" flexShrink={0}>
          <text wrapMode="word" fg={theme.text.base} marginBottom={1}>
            {view() === "method"
              ? `How to merge into ${printable(data()!.base)}`
              : `${method()?.label}: merge #${data()!.number} (${data()!.head.slice(0, 7)}) into ${printable(data()!.base)}?`}
          </text>
          <Show when={view() === "confirm" && unpassed(data()!.checks)}>
            <text wrapMode="word" fg={theme.warning} marginBottom={1}>{unpassed(data()!.checks)}</text>
          </Show>
          <Show when={!merging()} fallback={<text fg={theme.text.muted}>Merging…</text>}>
            <For each={rows()}>
              {(row, index) => (
                <box flexShrink={0} backgroundColor={lit(choice() === index()) ? theme.selected.background : undefined} onMouseMove={() => setChoice(index())} onMouseUp={row.run}>
                  <text fg={lit(choice() === index()) ? theme.selected.text : theme.text.base}>{` ${row.label}`}</text>
                </box>
              )}
            </For>
          </Show>
        </box>
      )

      input.resetKeys()
      work.reset()
      work.load(entry)
      setKeys({ up: () => step(-1), down: () => step(1), enter, back, merge: startMerge, browser, session, task, reload, fix: () => begin("fix"), review: () => begin("review"), more })
      host.dialogs.show(
        () => {
          // As tall as what is in it, up to the screen; a diff takes all of it.
          const height = () => {
            const max = Math.max(5, host.rows() - (narrow() ? 14 : 11))
            const review = data()
            if (view() === "diff") return max
            if (!review) return 3
            if (view() === "files" && (work.standing(entry.url).actions || work.offered(entry))) return max
            if (view() !== "files") return Math.min(max, rows().length + 3 + (view() === "confirm" && unpassed(review.checks) ? (narrow() ? 3 : 2) : 0))
            return Math.min(max, 6 + review.checks.length + review.files.length + (review.blocked ? (narrow() ? 3 : 1) : 0) + (review.omitted ? 1 : 0))
          }
          createEffect(() => {
            view()
            queueMicrotask(() => view() !== "files" && scroll?.scrollTo?.(0))
          })
          return (
            <box flexDirection="column" paddingLeft={narrow() ? 1 : 2} paddingRight={narrow() ? 1 : 2} paddingBottom={1}>
              <box flexDirection="row" justifyContent="space-between" gap={2} flexShrink={0}>
                <text attributes={TextAttributes.BOLD} flexGrow={1} flexShrink={1} wrapMode="word" fg={theme.text.base}>
                  {view() === "diff" ? fitStart(printable(file()!.path), inner() - 6) : `${entry.pr ? `#${entry.pr} ` : ""}${printable(data()?.title ?? entry.title)}`}
                </text>
                <text flexShrink={0} fg={theme.text.muted} onMouseUp={() => close()}>
                  esc
                </text>
              </box>
              <Show when={problem()}>
                <text wrapMode="word" flexShrink={0} fg={theme.error}>
                  {problem()}
                </text>
              </Show>
              <scrollbox ref={(el: any) => (scroll = el)} height={height()} flexShrink={1} marginTop={1} scrollbarOptions={input.scrollbar()}>
                <Show when={data()} fallback={<text fg={theme.text.muted}>{problem() ? "" : "Loading…"}</text>}>
                  <Show when={view() === "files"}>
                    <Files review={data()!} />
                  </Show>
                  <Show when={view() === "diff"}>
                    <Diff />
                  </Show>
                  <Show when={view() === "method" || view() === "confirm"}>
                    <Merge />
                  </Show>
                </Show>
              </scrollbox>
              <box flexDirection="row" flexWrap="wrap" columnGap={1} flexShrink={0} marginTop={1}>
                <Show when={view() === "diff"}>
                  <Button label="‹ Files" key_="" run={back} />
                </Show>
                <Show when={view() === "files" && main()}>
                  {(kind: () => ActionKind) => <Button label={KINDS[kind()].label} key_={kind() === "fix" ? "f" : "v"} run={() => begin(kind() as "fix" | "review")} />}
                </Show>
                <Show when={view() === "files" && data()?.state === "OPEN" && work.offered(entry)}>
                  <Button label="More" key_="o" run={more} />
                </Show>
                <Show when={view() === "files" && data()?.state === "OPEN" && !outside}>
                  <Button label="Merge" key_="m" off={!!data()!.blocked} run={startMerge} />
                </Show>
                <Button label="Open in browser" key_="b" run={browser} />
                <Button label="Go to session" key_="s" off={!entry.sessionID} run={session} />
                <Button label="Reveal task" key_="t" off={!input.hasTask(entry)} run={task} />
                <Button label="Reload" key_="r" run={reload} />
              </box>
            </box>
          )
        },
        () => close(),
        { size: "large", centered: true },
      )
      void read()
    })

  return { open }
}
