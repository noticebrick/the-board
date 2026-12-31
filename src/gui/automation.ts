import type { PullSettings } from "../automation-text.js"
import { lacksMethod, type Feed } from "./feed.js"
import { dots } from "./format.js"

/** The "Pull requests" section of the Board settings page: what the board does with them by itself. */

type Loaded = PullSettings & { repository?: string; problem?: string; passed?: string; spent: boolean }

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

  const toggle = (feed: Feed, key: "review" | "post" | "fix", title: string, description: string) =>
    ui.settingsRow(
      { key: `row:pulls-${key}`, id: key === "review" ? "pulls" : `pulls-${key}`, title, description },
      ui.switch({ key: `pulls-${key}`, label: title, checked: loaded![key], onChange: (event) => void set(feed, { [key]: !!event.checked }) }),
    )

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

  const section = (feed: Feed | undefined) => {
    if (!feed || (!loaded && !failed)) return null
    if (!loaded) return ui.settingsList({ key: "pulls", title: "Pull requests" }, [ui.settingsRow({ key: "row:pulls-review", id: "pulls", title: "Pull requests", description: failed })])
    const { review, fix, spent, repository, problem, passed } = loaded
    const on = review || fix
    return ui.settingsList({ key: "pulls", title: "Pull requests" }, [
      toggle(
        feed,
        "review",
        "Review them by itself",
        dots("A Reviewer starts on a new pull request, and on new commits, of the board's agents or of people with write access", repository, on && problem, on && passed),
      ),
      toggle(feed, "fix", "Review and fix until clean", "Findings of a review go to the pull request's agent or a fixer, then it is reviewed again. P3 findings do not hold it up."),
      fix ? number(feed, "rounds", "Rounds of fixes, at most", "Then, or when a round fixes nothing, the board asks you", [1, 2, 3, 5]) : null,
      on ? toggle(feed, "post", "Post the results", "Each review and fix goes on its pull request as a comment") : null,
      on ? number(feed, "perDay", "Automatic starts a day, at most", spent ? "Today's are used up" : "In this project", [1, 2, 3, 5, 10, 20, 50]) : null,
    ])
  }

  return { load, reset, section }
}
