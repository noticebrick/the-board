import type { PullSettings } from "../automation-text.js"
import { lacksMethod, type Feed } from "./feed.js"
import { dots } from "./format.js"

/** The "Pull requests" section of the Board settings page: what the board does with them by itself. */

type Loaded = PullSettings & { repository?: string; problem?: string; passed?: string; spent: boolean; unwaited?: { base: string; check: string }[] }

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function createPullSettings(
  ctx: WindowContext,
  ui: UiLibrary,
  input: {
    feed: () => Feed | undefined
    changed: () => void
  },
) {
  const Toast = ctx.GetService("Toast")
  const Dialog = ctx.GetService("Dialog")

  /** Left out by a server whose board does nothing by itself. */
  let loaded: Loaded | undefined
  let failed = ""

  const load = async (feed: Feed) => {
    const found = await feed.run<Loaded>("automation", {}).then(
      (result) => result,
      (error) => (lacksMethod(error) ? undefined : reason(error)),
    )
    if (input.feed() !== feed) return
    loaded = typeof found === "object" && typeof found.review === "boolean" ? found : undefined
    failed = typeof found === "string" ? found : ""
    input.changed()
  }

  const reset = () => {
    loaded = undefined
    failed = ""
  }

  const set = async (feed: Feed, change: Partial<PullSettings>) => {
    try {
      await feed.run("saveAutomation", change)
      Toast.Success("Setting saved")
    } catch (error) {
      Toast.Error("Could not save the setting", reason(error))
    }
    await load(feed)
  }

  /** What the board does that cannot be taken back is asked about first. */
  const ASK = {
    merge: {
      title: "Let the board merge pull requests?",
      body: "The board merges by itself when its review of the latest commit approved it with nothing above P3 open, CI has passed, there are no conflicts, nobody asked for changes and the author may write to the repository. Changes to CI definitions and to files that OpenCode loads are left to you. This applies to pull requests opened or changed from now on. A pull request can be held back from its menu.",
      confirmLabel: "Turn on merging",
    },
    mergeWithoutCI: { title: "Merge pull requests that have no CI?", body: "A commit on which no check ran is then merged on the board's review alone.", confirmLabel: "Merge without CI" },
  }

  const flip = async (feed: Feed, key: "review" | "post" | "fix" | "merge" | "mergeWithoutCI", on: boolean) => {
    if (on && (key === "merge" || key === "mergeWithoutCI") && !(await Dialog.ConfirmAsync(ASK[key]))) return input.changed()
    await set(feed, { [key]: on })
  }

  const toggle = (feed: Feed, key: Parameters<typeof flip>[1], title: string, description: string) => {
    const id = key === "mergeWithoutCI" ? "pulls-no-ci" : `pulls-${key}`
    return ui.settingsRow(
      { key: `row:${id}`, id: key === "review" ? "pulls" : id, title, description },
      ui.switch({ key: id, label: title, checked: loaded![key], onChange: (event) => void flip(feed, key, !!event.checked) }),
    )
  }

  const number = (feed: Feed, key: "rounds" | "perDay", title: string, description: string, choices: number[]) => {
    const id = key === "perDay" ? "pulls-per-day" : "pulls-rounds"
    return ui.settingsRow(
      { key: `row:${id}`, id, title, description },
      ui.select({
        key: id,
        label: title,
        value: String(loaded![key]),
        options: [...new Set([...choices, loaded![key]])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: String(n) })),
        onChange: (event) => void set(feed, { [key]: Number(event.value) }),
      }),
    )
  }

  const waitFor = async (feed: Feed, base: string, check: string) => {
    try {
      await feed.run("waitForCheck", { base, check })
      Toast.Success(`Waiting for ${check} again`)
    } catch (error) {
      Toast.Error("Could not change what the merge waits for", reason(error))
    }
    await load(feed)
  }

  /** What "Do not wait for" dropped for later pull requests too. */
  const dropped = (feed: Feed) =>
    (loaded!.unwaited ?? []).map(({ base, check }, i) =>
      ui.settingsRow(
        { key: `row:pulls-unwaited:${base}:${check}`, id: `pulls-unwaited-${i}`, title: `Not waiting for ${check}`, description: `Pull requests into ${base}, until one reports it` },
        ui.button({ key: `pulls-wait-${i}`, text: "Wait for it", variant: "neutral", onPress: () => void waitFor(feed, base, check) }),
      ),
    )

  const section = (feed: Feed | undefined) => {
    if (!feed || (!loaded && !failed)) return null
    if (!loaded) return ui.settingsList({ key: "pulls", title: "Pull requests" }, [ui.settingsRow({ key: "row:pulls-review", id: "pulls", title: "Pull requests", description: failed })])
    const { review, fix, merge, spent, repository, problem, passed } = loaded
    const starts = review || fix
    const on = starts || merge
    return ui.settingsList({ key: "pulls", title: "Pull requests" }, [
      toggle(
        feed,
        "review",
        "Review them by itself",
        dots("A Reviewer starts on a new pull request, and on new commits, of the board's agents or of people with write access", repository, on && problem, on && passed),
      ),
      toggle(feed, "fix", "Review and fix until clean", "Findings on the board's own pull requests go to their agent or a fixer, then they are reviewed again. P3 findings do not hold them up."),
      fix ? number(feed, "rounds", "Rounds of fixes, at most", "Then, or when a round fixes nothing, the board asks you", [1, 2, 3, 5]) : null,
      toggle(feed, "merge", "Merge when all is green", dots("Merges a pull request that a board review of its latest commit approved, with passing CI and nothing against it", merge && !starts && "Only what you have reviewed, while nothing is reviewed by itself")),
      merge ? toggle(feed, "mergeWithoutCI", "Also without CI", "Merges a commit on which no check ran") : null,
      ...(merge ? dropped(feed) : []),
      starts ? toggle(feed, "post", "Post the results", "Each review and fix goes on its pull request as a comment") : null,
      starts ? number(feed, "perDay", "Automatic starts a day, at most", spent ? "Today's are used up" : "In this project", [1, 2, 3, 5, 10, 20, 50]) : null,
    ])
  }

  return { load, reset, section }
}
