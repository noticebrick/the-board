const COMPOSE = "compose"

export type Draft = { title: string; hint?: string; placeholder: string; label: string; initial?: string; confirm: string }

/** A dialog that asks for a text of several lines. Resolves with it, or with undefined when it is dismissed or empty. */
export function createCompose(ctx: WindowContext, ui: UiLibrary, closed: () => void) {
  const Dialog = ctx.GetService("Dialog")
  const text = ctx.CreateEditor()
  let open: { draft: Draft; resolve: (value: string | undefined) => void } | undefined

  const finish = (value: string | undefined) => {
    const current = open
    open = undefined
    if (!current) return
    current.resolve(value?.trim() || undefined)
    closed()
  }
  const send = () => {
    if (!text.Text().trim()) return
    finish(text.Text())
    Dialog.Close()
  }

  ctx.AddDialog({
    id: COMPOSE,
    onDismiss: () => finish(undefined),
    render: (view) => {
      if (!open) return null
      const { draft } = open
      return ui.col({ w: "full", gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.col({ w: "full", gap: 4 }, [
          ui.text(draft.title, { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", wrap: true }),
          draft.hint ? ui.text(draft.hint, { size: 13, lineHeight: 18, color: "text-muted", wrap: true }) : null,
        ]),
        ui.field({ key: "compose-text", w: "full", minH: 140, maxH: 320, editor: text, multiline: true, placeholder: draft.placeholder, label: draft.label, onSubmit: view.Handler(send) }),
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({
            key: "compose-cancel",
            text: "Cancel",
            variant: "ghost",
            onPress: view.Handler(() => {
              finish(undefined)
              Dialog.Close()
            }),
          }),
          ui.button({ key: "compose-send", text: draft.confirm, variant: "primary", disabled: !text.Text().trim(), onPress: view.Handler(send) }),
        ]),
      ])
    },
  })

  return (draft: Draft) =>
    new Promise<string | undefined>((resolve) => {
      finish(undefined)
      text.SetText(draft.initial ?? "")
      open = { draft, resolve }
      Dialog.Open(COMPOSE)
    })
}
