/** @jsxImportSource @opentui/solid */
import { Show } from "solid-js"
import { errorText } from "../refusal.js"
import type { RestartState } from "../restart.js"
import { updateWords } from "../update-words.js"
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
  const update = async () => {
    try {
      if ((await host.api.update()).current) host.toast("The board is up to date", "success")
      props.reload()
    } catch (error) {
      host.toast(`Could not update: ${errorText(error)}`, "error")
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
    { id: "the-board.update", title: "Update when idle", palette: true, enabled: () => !!props.state && phase() === "off", run: () => void update() },
  ])

  const title = () => {
    if (phase() === "ready") return " Ready to restart "
    if (props.state?.target) return phase() === "restarting" ? " Updating the board " : " Update when idle "
    return phase() === "restarting" ? " Restarting " : " Restart when idle "
  }
  const line = (label: string, names: string[] | undefined) => (
    <Show when={names?.length}>
      <text wrapMode="word" fg={theme.text.base}>
        {`${label}: ${names!.join(", ")}`}
      </text>
    </Show>
  )

  /** A newer version of the board, and what the last update came to. While it waits to update, the box below says so. */
  const version = () => (props.state?.target ? undefined : props.state?.update)
  const shown = () => !!(version()?.version || version()?.blocked || version()?.last)

  return (
    <Show when={props.state}>
      <Show when={shown()}>
        <box flexDirection="column" flexShrink={0} paddingLeft={1} paddingRight={1}>
          <Show when={version()!.version}>
            <text wrapMode="word" fg={theme.text.base}>{`New version of the board: ${version()!.version!.title}`}</text>
            <text wrapMode="word" fg={version()!.version!.checks === "failed" ? theme.error : theme.text.muted}>{`${version()!.version!.commit} · ${updateWords(version()!)}`}</text>
          </Show>
          <Show when={version()!.blocked}>
            <text wrapMode="word" fg={theme.warning}>{version()!.blocked}</text>
          </Show>
          <Show when={version()!.last}>
            <text wrapMode="word" fg={version()!.last!.failed ? theme.error : theme.text.muted}>{version()!.last!.text}</text>
          </Show>
          <Show when={version()!.wanted || (version()!.version && phase() === "off" && version()!.version!.checks !== "failed")}>
            <box flexDirection="row" justifyContent="flex-end">
              <text fg={theme.action} onMouseUp={() => void (version()!.wanted ? act("cancel") : update())}>
                {version()!.wanted ? "Cancel update" : "Update when idle"}
              </text>
            </box>
          </Show>
        </box>
      </Show>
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
          <Show when={props.state?.target}>
            <text wrapMode="word" fg={theme.text.muted}>{`${props.state!.target!.commit} · ${props.state!.target!.title}`}</text>
          </Show>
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
                  {props.state!.target ? "Update now" : "Restart now"}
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
