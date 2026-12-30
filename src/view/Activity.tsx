/** @jsxImportSource @opentui/solid */
import { For, Show } from "solid-js"
import type { ActivityItem } from "../activity.js"
import type { BoardTheme } from "./host.js"

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** The timeline of what the agents did, newest first. */
export function Activity(props: {
  items: ActivityItem[]
  limit: number
  narrow: boolean
  columns: number
  theme: BoardTheme
  age: (at: number) => string
  selected: (index: number) => boolean
  onHover: (index: number) => void
  onPick: (item: ActivityItem) => void
  onMore: () => void
}) {
  const theme = props.theme
  return (
    <box flexDirection="column" gap={props.narrow ? 1 : 0}>
      <Show when={props.items.length === 0}>
        <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1}>
          <text fg={theme.text.muted}>No activity yet.</text>
        </box>
      </Show>
      <For each={props.items.slice(0, props.limit)}>
        {(item, index) => {
          const meta = () => `${item.agent ? `${clip(item.agent, 20)} · ` : ""}${props.age(item.at)} ago`
          const fg = () => (props.selected(index()) ? theme.selected.text : item.tone === "danger" ? theme.error : item.tone === "warning" ? theme.warning : theme.text.base)
          const room = () => Math.max(8, props.columns - 5 - (props.narrow ? 0 : meta().length + 2))
          return (
            <box
              id={`activity-row-${index()}`}
              flexDirection={props.narrow ? "column" : "row"}
              justifyContent="space-between"
              gap={props.narrow ? 0 : 2}
              flexShrink={0}
              backgroundColor={props.selected(index()) ? theme.selected.background : undefined}
              onMouseMove={() => props.onHover(index())}
              onMouseUp={() => props.onPick(item)}
            >
              <text flexShrink={1} wrapMode="none" fg={fg()}>
                {clip(item.text, room())}
              </text>
              <text flexShrink={0} wrapMode="none" fg={props.selected(index()) ? theme.selected.text : theme.text.muted}>
                {meta()}
              </text>
            </box>
          )
        }}
      </For>
      <Show when={props.items.length > props.limit}>
        <text flexShrink={0} fg={theme.action} onMouseUp={props.onMore}>
          {`Show more (${props.items.length - props.limit})`}
        </text>
      </Show>
    </box>
  )
}
