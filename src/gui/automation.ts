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

  const toggle = (feed: Feed, key: "review" | "post", title: string, description: string) =>
    ui.settingsRow(
      { key: `row:pulls-${key}`, id: key === "review" ? "pulls" : `pulls-${key}`, title, description },
      ui.switch({ key: `pulls-${key}`, label: title, checked: loaded![key], onChange: (event) => void set(feed, { [key]: !!event.checked }) }),
    )

  const section = (feed: Feed | undefined) => {
    if (!feed || (!loaded && !failed)) return null
    if (!loaded) return ui.settingsList({ key: "pulls", title: "Pull requests" }, [ui.settingsRow({ key: "row:pulls-review", id: "pulls", title: "Pull requests", description: failed })])
    const { review, perDay, spent, repository, problem, passed } = loaded
    return ui.settingsList({ key: "pulls", title: "Pull requests" }, [
      toggle(
        feed,
        "review",
        "Review them by itself",
        dots("A Reviewer starts on a new pull request, and on new commits, of the board's agents or of people with write access", repository, review && problem, review && passed),
      ),
      review ? toggle(feed, "post", "Post those reviews", "Each one goes on its pull request as a comment") : null,
      review
        ? ui.settingsRow(
            { key: "row:pulls-per-day", id: "pulls-per-day", title: "Automatic starts a day, at most", description: spent ? "Today's are used up" : "In this project" },
            ui.select({
              key: "pulls-per-day",
              label: "Automatic starts a day, at most",
              value: String(perDay),
              options: [...new Set([1, 2, 3, 5, 10, 20, 50, perDay])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: String(n) })),
              onChange: (event) => void set(feed, { perDay: Number(event.value) }),
            }),
          )
        : null,
    ])
  }

  return { load, reset, section }
}
