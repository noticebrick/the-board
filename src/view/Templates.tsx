import { blanksOf, fillBlanks, type Template } from "../templates.js"
import type { BoardHost } from "./host.js"

type Ask = (heading: { question: string; context: string }, label: string, placeholder: string, value?: string) => Promise<string | undefined>

const BLANK_TASK = "blank"
const MANAGE = "manage"
const NEW = "new"

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** "Start agent" with a blank task or a template, and the list where templates are added, changed and removed. */
export function createTemplates(props: { host: BoardHost; ask: Ask }) {
  const { host, ask } = props
  const api = host.api

  const list = async () => (await api.templates!()).templates

  const attempt = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work()
      host.toast(done, "success")
    } catch (error) {
      host.toast(`Could not save: ${message(error)}`, "error")
    }
  }

  const edit = async (template?: Template) => {
    const heading = template?.name ?? "New template"
    const name = await ask({ question: heading, context: "The name shown under Start agent." }, "Name:", "Template name", template?.name)
    if (!name) return
    const task = await ask({ question: name, context: "Write {{word}} for a blank to fill in at each start." }, "Task:", "What should the agent do?", template?.task)
    if (!task) return
    await attempt(() => api.saveTemplate!({ id: template?.id, name, task }), `Saved "${name}"`)
  }

  const open = async (template: Template) => {
    if (template.builtin) {
      const choice = await host.dialogs.select<"toggle" | "back">({
        title: template.name,
        options: [
          { title: template.hidden ? "Show template" : "Hide template", value: "toggle" },
          { title: "Back", value: "back" },
        ],
      })
      if (choice === "toggle") await attempt(() => api.hideTemplate!({ id: template.id, hidden: !template.hidden }), `${template.hidden ? "Showing" : "Hid"} "${template.name}"`)
      return
    }
    const choice = await host.dialogs.select<"edit" | "delete" | "back">({
      title: template.name,
      options: [
        { title: "Edit template", value: "edit" },
        { title: "Delete template", value: "delete" },
        { title: "Back", value: "back" },
      ],
    })
    if (choice === "edit") await edit(template)
    if (choice === "delete") await attempt(() => api.removeTemplate!({ id: template.id }), `Deleted "${template.name}"`)
  }

  const manage = async () => {
    for (;;) {
      const all = await list()
      const choice = await host.dialogs.select<string>({
        title: "Templates",
        size: "large",
        options: [
          { title: "New template", value: NEW },
          ...all.map((t) => ({ title: t.name, value: t.id, description: t.hidden ? "hidden" : t.builtin ? "built in" : undefined })),
        ],
      })
      if (!choice) return
      const template = all.find((t) => t.id === choice)
      if (template) await open(template)
      else await edit()
    }
  }

  const fill = async (template: Template) => {
    const values: Record<string, string> = {}
    for (const blank of blanksOf(template.task)) {
      const value = await ask({ question: template.name, context: template.task }, `${blank}:`, blank)
      if (!value) return undefined
      values[blank] = value
    }
    return fillBlanks(template.task, values)
  }

  /** The task for a new agent, or undefined when the human backed out. */
  const startTask = async (context: string): Promise<string | undefined> => {
    const blank = () => ask({ question: "Start agent", context }, "Task:", "What should it do?")
    for (;;) {
      let all: Template[]
      try {
        all = await list()
      } catch {
        // A server without templates.
        return blank()
      }
      const choice = await host.dialogs.select<string>({
        title: "Start agent",
        size: "large",
        options: [
          { title: "Blank task", value: BLANK_TASK },
          ...all.filter((t) => !t.hidden).map((t) => ({ title: t.name, value: t.id })),
          { title: "Edit templates", value: MANAGE },
        ],
      })
      if (!choice) return undefined
      if (choice === BLANK_TASK) return blank()
      if (choice === MANAGE) {
        await manage().catch((error) => host.toast(`Could not list templates: ${message(error)}`, "error"))
        continue
      }
      const template = all.find((t) => t.id === choice)
      return template && fill(template)
    }
  }

  return { startTask }
}
