/** @jsxImportSource @opentui/solid */
import { Show } from "solid-js"
import { errorText } from "../refusal.js"
import type { RestartState } from "../restart.js"
import type { BoardHost } from "./host.js"

/** "Restart when idle", and while it waits, what for. Draws nothing for a server that cannot hold for a restart. */
export function Restart(props: { host: BoardHost; state: RestartState | undefined; reload: () => void }) {
  const host = props.host
  const theme = host.theme
  const phase = () => props.state?.phase ?? "off"
  const act = async (action: "idle" | "cancel" | "now") => {
    try {
      await host.api.restart({ action })
      props.reload()
    } catch (error) {
      host.toast(`Could not ${action === "cancel" ? "cancel" : "restart"}: ${errorText(error)}`, "error")
    }
  }
  const now = async () => {
    const agents = props.state?.agents ?? []
    const choice = await host.dialogs.select<"cancel" | "restart">({
      title: "Restart now?",
      options: [
        { title: "Cancel", value: "cancel" },
        {
          title: "Restart now",
          value: "restart",
          description: agents.length ? `cuts off ${agents.join(", ")}` : "OpenCode restarts at once",
        },
      ],
    })
    if (choice === "restart") await act("now")
  }
  host.commands(() => [
    { id: "the-board.restart", title: "Restart when idle", palette: true, enabled: () => !!props.state && phase() === "off", run: () => void act("idle") },
  ])

  const title = () => (phase() === "ready" ? " Ready to restart " : phase() === "restarting" ? " Restarting " : " Restart when idle ")
  const line = (label: string, names: string[] | undefined) => (
    <Show when={names?.length}>
      <text wrapMode="word" fg={theme.text.base}>
        {`${label}: ${names!.join(", ")}`}
      </text>
    </Show>
  )

  return (
    <Show when={props.state}>
      <Show
        when={phase() !== "off"}
        fallback={
          <box flexDirection="column" flexShrink={0} paddingLeft={1} paddingRight={1}>
            <Show when={props.state?.failed}>
              <text wrapMode="word" fg={theme.error}>{`Not restarted: ${props.state!.failed}`}</text>
            </Show>
            <box flexDirection="row" justifyContent="flex-end">
              <text fg={theme.action} onMouseUp={() => void act("idle")}>
                Restart when idle
              </text>
            </box>
          </box>
        }
      >
        <box border borderStyle="rounded" borderColor={theme.warning} title={title()} flexDirection="column" flexShrink={0} paddingLeft={1} paddingRight={1}>
          <Show when={phase() === "waiting"}>
            <Show when={props.state!.agents.length === 0 && props.state!.commands.length === 0}>
              <text fg={theme.text.muted}>Checking</text>
            </Show>
            {line("Waiting for agents", props.state?.agents)}
            {line("Waiting for commands", props.state?.commands)}
          </Show>
          <Show when={props.state?.how}>
            <text wrapMode="word" fg={theme.text.base}>
              {props.state!.how}
            </text>
          </Show>
          <text wrapMode="word" fg={theme.text.muted}>
            {phase() === "restarting" ? "Held work goes on after it." : "New commands and messages are held."}
          </text>
          <Show when={phase() !== "restarting"}>
            <box flexDirection="row" gap={3}>
              <Show when={phase() === "waiting" && props.state!.auto}>
                <text fg={theme.error} onMouseUp={() => void now()}>
                  Restart now
                </text>
              </Show>
              <text fg={theme.action} onMouseUp={() => void act("cancel")}>
                Cancel
              </text>
            </box>
          </Show>
        </box>
      </Show>
    </Show>
  )
}
