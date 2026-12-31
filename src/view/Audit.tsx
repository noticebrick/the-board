/** @jsxImportSource @opentui/solid */
import { TextAttributes } from "@opentui/core"
import { createSignal, For, Show } from "solid-js"
import { auditLine, auditOf, findingNotes, findingState, numberIn, publicQuestion, statusLine, type Action, type ActionsView, type Finding } from "../action-text.js"
import { errorText as message } from "../refusal.js"
import type { BoardHost } from "./host.js"

/** What the module of issues and pull requests lends the audit: its windows, its buttons and where they lead. */
export type AuditTools = {
  host: BoardHost
  acts: () => ActionsView | undefined
  load: () => Promise<void>
  narrow: () => boolean
  scrollbar: () => object | undefined
  Button: (props: { label: string; run: () => void }) => any
  tone: (action: Action, findings: Finding[]) => any
  /** Shows a window in place of the one that is open. */
  window: (keys: { up?: () => void; down?: () => void; enter?: () => void }, render: () => any) => void
  shut: () => void
  ask: (q: { question: string; context: string }, heading: string, placeholder: string) => Promise<string | undefined>
  /** The dialog that starts an audit, or the fix of a finding. */
  start: (finding: Finding | undefined, back: () => void) => void
  openIssue: (issue: { number: number; url: string; title: string }) => void
  openPull: (url: string, title: string) => void
  openSession: (sessionID: string, label: string) => void
  revealTask: (id: string) => void
}

/** The window of the codebase audit, with the same names as in the app. */
export function createAuditWindow(tools: AuditTools) {
  const { host, Button } = tools
  const theme = host.theme
  const api = host.api
  const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set<string>())
  const [toggled, setToggled] = createSignal<ReadonlySet<string>>(new Set<string>())
  const flip = (set: typeof setToggled, key: string) =>
    set((all) => {
      const next = new Set(all)
      if (!next.delete(key)) next.add(key)
      return next
    })
  const audit = () => auditOf(tools.acts()?.actions ?? [], tools.acts()?.findings ?? {})
  const money = (value: number) => `$${value.toFixed(2)}`

  const change = async (run: () => Promise<unknown>, done: string, failed: string) => {
    try {
      await run()
      host.toast(done, "success")
    } catch (error) {
      host.toast(`${failed}: ${message(error)}`, "error")
    }
    await tools.load()
  }

  const createIssues = async (ids: string[]) => {
    try {
      let made = await api.createIssues!({ ids })
      if (made.ask) {
        tools.shut()
        const choice = await host.dialogs.select<"cancel" | "create">({
          title: publicQuestion(made.ask),
          options: [
            { title: "Cancel", value: "cancel" },
            { title: "Create public issue", value: "create" },
          ],
        })
        made = choice === "create" ? await api.createIssues!({ ids, publicOK: true }) : { created: [] }
        open()
      }
      if (made.created.length) host.toast(made.created.length === 1 ? `Created issue #${made.created[0]!.number}` : `Created ${made.created.length} issues`, "success")
      if (made.problem) host.toast(`Could not create every issue: ${made.problem}`, "error")
      else if (made.created.length) setPicked(new Set<string>())
    } catch (error) {
      host.toast(`Could not create the issue: ${message(error)}`, "error")
    }
    await tools.load()
  }

  const dismiss = async (finding: Finding) => {
    tools.shut()
    const reason = await tools.ask({ question: `Dismiss ${finding.id}`, context: finding.title }, "Say why:", "Later audits leave it out")
    open()
    if (reason?.trim()) await change(() => api.dismissFinding!({ id: finding.id, reason: reason.trim() }), `Dismissed ${finding.id}`, `Could not dismiss ${finding.id}`)
  }

  const markFixed = (id: string) => change(() => api.dismissFinding!({ id, fixed: true }), `Marked ${id} as fixed`, `Could not mark ${id} as fixed`)
  const reopen = (id: string) => change(() => api.dismissFinding!({ id, reopen: true }), `Reopened ${id}`, `Could not reopen ${id}`)

  const Ways = (props: { action: Action }) => (
    <>
      <Button label={`Go to ${props.action.agent}`} run={() => (tools.shut(), tools.openSession(props.action.sessionID, props.action.agent))} />
      <Show when={props.action.taskID}>
        <Button label="Open task" run={() => (tools.shut(), tools.revealTask(props.action.taskID!))} />
      </Show>
      <Show when={props.action.pr}>
        <Button label={`Open PR #${numberIn(props.action.pr!)}`} run={() => (tools.shut(), tools.openPull(props.action.pr!, props.action.title))} />
      </Show>
    </>
  )

  const Line = (props: { action: Action }) => (
    <box flexDirection="row" flexShrink={0}>
      <text flexShrink={0} fg={tools.tone(props.action, audit().all)}>
        {"● "}
      </text>
      <text flexShrink={1} wrapMode="word" fg={theme.text.muted}>
        {statusLine(props.action, audit().all)}
      </text>
    </box>
  )

  const Run = (props: { action: Action }) => {
    const Markdown = host.Markdown
    const unfolded = () => !!props.action.result && (props.action.id === audit().handedIn?.id) !== toggled().has(props.action.id)
    return (
      <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1} flexDirection="column" flexShrink={0}>
        <Line action={props.action} />
        <Show when={props.action.spent !== undefined && props.action.budget !== undefined}>
          <text flexShrink={0} fg={theme.text.muted}>{`${money(props.action.spent!)} of ${money(props.action.budget!)} used`}</text>
        </Show>
        <Show when={props.action.instruction}>
          <text wrapMode="word" fg={theme.text.muted}>{`Instruction: ${props.action.instruction}`}</text>
        </Show>
        <Show when={unfolded()}>
          <box flexDirection="column" flexShrink={0} marginTop={1} gap={1}>
            <Markdown content={props.action.result!.summary} />
            <box flexDirection="column" flexShrink={0}>
              <text fg={theme.text.muted}>Checked</text>
              <Markdown content={props.action.result!.checked} />
            </box>
          </box>
        </Show>
        <box flexDirection="row" flexWrap="wrap" columnGap={1} flexShrink={0}>
          <Show when={props.action.result}>
            <Button label={unfolded() ? "Hide summary" : "Show summary"} run={() => flip(setToggled, props.action.id)} />
          </Show>
          <Ways action={props.action} />
        </box>
      </box>
    )
  }

  /** `id`: the card draws what the newest read says of this finding. */
  const Card = (props: { id: string }) => {
    const Markdown = host.Markdown
    const item = () => audit().all.find((finding) => finding.id === props.id)!
    const still = () => item().state === "open"
    const fix = () => audit().fix(props.id)
    const unfolded = () => toggled().has(`finding:${props.id}`)
    const idle = () => still() && fix()?.state !== "working"
    return (
      <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1} flexDirection="column" flexShrink={0}>
        <text attributes={TextAttributes.BOLD} wrapMode="word" fg={still() ? theme.text.base : theme.text.muted}>
          {`${item().id} · ${item().priority}${item().security ? " · security" : ""}${still() ? "" : ` · ${findingState(item())}`} · ${item().title}`}
        </text>
        <Show when={item().file}>
          <text wrapMode="char" fg={theme.text.muted}>
            {item().line ? `${item().file}:${item().line}` : item().file}
          </text>
        </Show>
        <Show when={item().dismissed}>
          <text wrapMode="word" fg={theme.text.muted}>{`Dismissed: ${item().dismissed}`}</text>
        </Show>
        <For each={findingNotes(item())}>{(note) => <text flexShrink={0} wrapMode="word" fg={theme.text.muted}>{note}</text>}</For>
        <Show when={unfolded()}>
          <Markdown content={item().fix ? `${item().body}\n\nSuggested fix: ${item().fix}` : item().body} />
        </Show>
        <Show when={fix()}>{(action: () => Action) => <Line action={action()} />}</Show>
        <box flexDirection="row" flexWrap="wrap" columnGap={1} flexShrink={0}>
          <Show when={still() && !item().issue}>
            <Button label={picked().has(props.id) ? "x Picked" : "Pick"} run={() => flip(setPicked, props.id)} />
          </Show>
          <Button label={unfolded() ? "Hide details" : "Details"} run={() => flip(setToggled, `finding:${props.id}`)} />
          <Show when={item().issue} fallback={<Show when={still()}>{<Button label="Create issue" run={() => void createIssues([props.id])} />}</Show>}>
            <Button label={`Open issue #${item().issue!.number}`} run={() => (tools.shut(), tools.openIssue({ ...item().issue!, title: item().title }))} />
          </Show>
          <Show when={idle()}>
            <Button label="Fix" run={() => (tools.shut(), tools.start(item(), open))} />
          </Show>
          <Show when={idle() || item().claimed}>
            <Button label="Mark as fixed" run={() => void markFixed(props.id)} />
          </Show>
          <Show when={idle()}>
            <Button label="Dismiss" run={() => void dismiss(item())} />
          </Show>
          <Show when={item().state === "dismissed" || item().state === "fixed"}>
            <Button label="Reopen" run={() => void reopen(props.id)} />
          </Show>
          <Show when={fix()}>{(action: () => Action) => <Ways action={action()} />}</Show>
        </box>
      </box>
    )
  }

  function open() {
    let scroll: any
    const runs = () => [...new Set([audit().latest?.id, audit().handedIn?.id])].filter((id) => id !== undefined)
    const chosen = () => audit().open.filter((item) => picked().has(item.id) && !item.issue)
    const begin = () => {
      if (!tools.acts() || audit().working) return
      tools.shut()
      tools.start(undefined, open)
    }
    tools.window({ up: () => scroll?.scrollBy?.(-3), down: () => scroll?.scrollBy?.(3), enter: begin }, () => (
      <box flexDirection="column" paddingLeft={tools.narrow() ? 1 : 2} paddingRight={tools.narrow() ? 1 : 2} paddingBottom={1}>
        <box flexDirection="row" justifyContent="space-between" gap={2} flexShrink={0}>
          <text attributes={TextAttributes.BOLD} flexGrow={1} flexShrink={1} wrapMode="word" fg={theme.text.base}>
            Codebase audit
          </text>
          <text flexShrink={0} fg={theme.text.muted} onMouseUp={tools.shut}>
            esc
          </text>
        </box>
        <text flexShrink={0} wrapMode="word" fg={theme.text.muted}>
          {auditLine(audit())}
        </text>
        <scrollbox ref={(el: any) => (scroll = el)} height={Math.max(6, host.rows() - (tools.narrow() ? 14 : 12))} flexShrink={1} marginTop={1} scrollbarOptions={tools.scrollbar()}>
          <box flexDirection="column" flexShrink={0} gap={1}>
            <For each={runs()}>{(id) => <Run action={tools.acts()!.actions.find((action) => action.id === id)!} />}</For>
            <Show when={audit().open.length} fallback={<Show when={audit().handedIn}>{<text fg={theme.text.muted}>No open findings.</text>}</Show>}>
              <text attributes={TextAttributes.BOLD} fg={theme.text.base}>{`${audit().open.length} open finding${audit().open.length === 1 ? "" : "s"}`}</text>
            </Show>
            <For each={audit().open.map((item) => item.id)}>{(id) => <Card id={id} />}</For>
            <Show when={audit().claimed.length}>
              <text attributes={TextAttributes.BOLD} fg={theme.text.base}>{`${audit().claimed.length} fixed, not checked yet`}</text>
            </Show>
            <For each={audit().claimed.map((item) => item.id)}>{(id) => <Card id={id} />}</For>
            <Show when={audit().closed.length}>
              <box flexDirection="row" flexShrink={0}>
                <Button label={`${toggled().has("closed") ? "Hide" : "Show"} ${audit().closed.length} fixed or dismissed`} run={() => flip(setToggled, "closed")} />
              </box>
              <Show when={toggled().has("closed")}>
                <For each={audit().closed.map((item) => item.id)}>{(id) => <Card id={id} />}</For>
              </Show>
            </Show>
          </box>
        </scrollbox>
        <box flexDirection="row" flexWrap="wrap" columnGap={1} flexShrink={0} marginTop={1}>
          <Show when={tools.acts() && !audit().working}>
            <Button label={audit().latest ? "Audit again" : "Audit"} run={begin} />
          </Show>
          <Show when={chosen().length}>
            <Button label={`Create ${chosen().length} issue${chosen().length === 1 ? "" : "s"}`} run={() => void createIssues(chosen().map((item) => item.id))} />
          </Show>
          <Button label="Close" run={tools.shut} />
        </box>
      </box>
    ))
  }

  return { open, audit }
}
