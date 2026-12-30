import type { ReviewFile } from "../forge/review.js"

/** What the windows that show changes share: the PR review and an agent's changes. */
export type ListedFile = ReviewFile & { binary?: boolean }

export function fileParts(ui: UiLibrary) {
  const muted = (content: string, more: UiTextProps = {}) => ui.text(content, { size: 12, lineHeight: 16, color: "text-muted", wrap: true, ...more })
  const heading = (content: string, end?: UiNode) =>
    ui.row({ w: "full", gap: 8, align: "center", pt: 4 }, [ui.text(content, { size: 13, lineHeight: 16, weight: "medium", color: "text-strong", role: "heading" }), end ?? null])
  const counts = (item: { additions: number; deletions: number; binary?: boolean }) =>
    item.binary
      ? muted("binary", { wrap: false })
      : ui.row({ gap: 6 }, [
          ui.text(`+${item.additions}`, { size: 12, lineHeight: 16, color: "status-success", tabular: true }),
          ui.text(`-${item.deletions}`, { size: 12, lineHeight: 16, color: "status-danger", tabular: true }),
        ])
  const note = (content: string, tone: "warning" | "danger") =>
    ui.row({ w: "full", gap: 8, align: "start", role: tone === "danger" ? "alert" : "status" }, [
      ui.icon("circle-exclamation", { size: 16, color: `status-${tone}` }),
      ui.text(content, { size: 13, lineHeight: 16, color: "text-base", wrap: true, grow: 1, shrink: true, minW: 0 }),
    ])
  const card = (key: string, rows: UiNode[]) => ui.col({ key, w: "full", radius: 8, border: "border-weak", clip: true }, rows)

  /** The changed files as rows to press. `mark` adds something of the window's own to a row. */
  const fileList = (files: ListedFile[], press: (file: ListedFile) => UiHandler, mark?: (file: ListedFile) => UiNode | null) =>
    card(
      "files",
      files.map((file) =>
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
            onPress: press(file),
          },
          [
            ui.icon(`file:${file.path.split("/").at(-1)!}`, { size: 16 }),
            ui.text(file.path, { size: 13, lineHeight: 16, color: "text-chrome", truncate: true, noWrap: true, grow: 1, shrink: true, minW: 0, help: file.oldPath ? `Renamed from ${file.oldPath}` : undefined }),
            mark?.(file) ?? null,
            file.status === "modified" ? null : muted(file.status, { wrap: false }),
            counts(file),
          ],
        ),
      ),
    )

  /** The head of one file's view: back to the list, the path and its size. */
  const fileBar = (file: ListedFile, back: UiHandler) =>
    ui.row({ w: "full", gap: 8, align: "center" }, [
      ui.iconButton({ key: "review-back", icon: "arrow-left", variant: "ghost", label: "All files", help: "All files", onPress: back }),
      ui.text(file.path, { size: 13, lineHeight: 16, weight: "medium", color: "text-strong", truncate: true, noWrap: true, grow: 1, shrink: true, minW: 0 }),
      counts(file),
    ])

  const diffBox = (path: string, document: DiffDocument) =>
    ui.col({ key: `diff:${path}`, w: "full", grow: 1, minH: 0, shrink: true, radius: 8, border: "border-weak", clip: true }, [ui.diffView({ w: "full", h: "full", diff: document, mode: "unified", file: path })])

  return { muted, heading, counts, note, card, fileList, fileBar, diffBox }
}
