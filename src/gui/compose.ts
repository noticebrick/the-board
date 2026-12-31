const COMPOSE = "compose"

/** One thing to pick along with the text. `value` is the pick, also after the dialog closed. An option's `hint` takes the draft's place. */
export type Choice = { label: string; value: string; options: { value: string; label: string; note?: string; hint?: string }[] }
export type Draft = { title: string; hint?: string; placeholder: string; label: string; initial?: string; confirm: string; choice?: Choice; /** An empty text can be sent too. */ empty?: boolean }

/** A dialog that asks for a text of several lines. Resolves with it, or with undefined when it is dismissed, or empty where a text is needed. */
export function createCompose(ctx: WindowContext, ui: UiLibrary, closed: () => void) {
  const Dialog = ctx.GetService("Dialog")
  const text = ctx.CreateEditor()
  const changed = ctx.CreateSignal()
  let open: { draft: Draft; resolve: (value: string | undefined) => void } | undefined

  const finish = (value: string | undefined) => {
    const current = open
    open = undefined
    if (!current) return
    current.resolve(value?.trim() || (value !== undefined && current.draft.empty ? "" : undefined))
    closed()
  }
  const send = () => {
    if (!text.Text().trim() && !open?.draft.empty) return
    finish(text.Text())
    Dialog.Close()
  }

  ctx.AddDialog({
    id: COMPOSE,
    onDismiss: () => finish(undefined),
    render: (view) => {
      if (!open) return null
      changed.Version()
      const { draft } = open
      const { choice } = draft
      const chosen = choice?.options.find((option) => option.value === choice.value)
      const hint = chosen?.hint ?? draft.hint
      return ui.col({ w: "full", gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.col({ w: "full", gap: 4 }, [
          ui.text(draft.title, { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", wrap: true }),
          hint ? ui.text(hint, { size: 13, lineHeight: 18, color: "text-muted", wrap: true }) : null,
        ]),
        ui.field({ key: "compose-text", w: "full", minH: 140, maxH: 320, editor: text, multiline: true, placeholder: draft.placeholder, label: draft.label, onSubmit: view.Handler(send) }),
        choice
          ? ui.row({ w: "full", gap: 12, align: "center" }, [
              ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
                ui.text(choice.label, { size: 13, lineHeight: 16, color: "text-strong" }),
                chosen?.note ? ui.text(chosen.note, { size: 12, lineHeight: 16, color: "text-muted", wrap: true }) : null,
              ]),
              ui.select({
                key: "compose-choice",
                label: choice.label,
                maxW: 180,
                value: choice.value,
                options: choice.options.map(({ value, label }) => ({ value, label })),
                onChange: view.Handler((event) => {
                  choice.value = String(event.value)
                  changed.Fire()
                }),
              }),
            ])
          : null,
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
          ui.button({ key: "compose-send", text: draft.confirm, variant: "primary", disabled: !text.Text().trim() && !draft.empty, onPress: view.Handler(send) }),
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
