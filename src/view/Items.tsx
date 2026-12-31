/** @jsxImportSource @opentui/solid */
import { TextAttributes } from "@opentui/core"
import { createSignal, For, Show } from "solid-js"
import {
  auditLine,
  FINDING_HINT,
  KINDS,
  noWriteAccess,
  numberIn,
  otherPulls,
  parseLimit,
  FOLDER_LABEL,
  POST_BUTTON,
  POST_CHECKBOX,
  rowButtons,
  startHint,
  statusLine,
  toneOf,
  workOn,
  type Action,
  type ActionKind,
  type ActionsView,
  type Finding,
  type HostItems,
  findingState,
  holding,
  sameURL,
  skipLabel,
  skipQuestion,
} from "../action-text.js"
import type { Item, On } from "../forge/issues.js"
import { errorText as message } from "../refusal.js"
import type { Entry } from "../store.js"
import { createAuditWindow } from "./Audit.js"
import type { BoardHost, HostDetail } from "./host.js"
import type { ReviewEntry } from "./Review.js"

/** An issue or a pull request of the project's repository, as a row or a window knows it. */
export type Target = { on: On; number: number; url: string; title: string; head?: string; state?: string; sessionID?: string | null; item?: Item }

const issueTarget = (item: Item): Target => ({ on: "issue", number: item.number, url: item.url, title: item.title, item })

/** Where the selection is when it is on the audit: no issue has the number 0. */
const AUDIT_ROW = 0

type Keys = { main(kind: ActionKind): void; more(): void; browser(): void; reload(): void }

/** Issues, the pull requests nobody on the board opened, and the work the board starts on both. */
export function createItems(input: {
  host: BoardHost
  scrollbar: () => object | undefined
  lit: (selected: boolean) => boolean
  setKeyed: (value: boolean) => void
  narrow: () => boolean
  now: () => number
  setDialogKeys: (keys: { up?: () => void; down?: () => void; enter?: () => void } | undefined) => void
  ask: (q: { question: string; context: string }, heading: string, placeholder: string) => Promise<string | undefined>
  openSession: (sessionID: string, label: string) => void
  revealTask: (id: string) => void
  entries: () => Entry[]
  openPull: (entry: ReviewEntry) => void
  signIn: () => void
  /** Brings a row of the list into view. */
  reveal: (id: string) => void
}) {
  const host = input.host
  const theme = host.theme
  const api = host.api
  const [acts, setActs] = createSignal<ActionsView | undefined>()
  const [items, setItems] = createSignal<HostItems | undefined>()
  /** The server's board has no issues yet. */
  const [unsupported, setUnsupported] = createSignal(!api.actions)
  const [details, setDetails] = createSignal<ReadonlyMap<string, HostDetail | string>>(new Map())
  const [toggled, setToggled] = createSignal<ReadonlySet<string>>(new Set<string>())
  const [selected, setSelected] = createSignal<number | undefined>()
  const [width, setWidth] = createSignal(0)
  const [keys, setKeys] = createSignal<Keys | undefined>()

  const binds: [string, string, string, (keys: Keys) => void][] = [
    ["implement", "i", "Implement", (k) => k.main("implement")],
    ["more", "o", "More actions", (k) => k.more()],
    ["browser", "b", "Open in browser", (k) => k.browser()],
    ["reload", "r", "Reload", (k) => k.reload()],
  ]
  host.commands(() =>
    binds.map(([name, bind, title, run]) => ({ id: `the-board.item.${name}`, title, bind, hidden: true, dialog: true, enabled: () => !!keys(), run: () => keys() && run(keys()!) })),
  )

  let latest = 0
  /** Reads what was done, and the lists from the host when `lists` are on screen. */
  const load = async (lists: boolean, fresh = false) => {
    if (unsupported()) return
    const ticket = ++latest
    try {
      const next = await api.actions!()
      if (ticket === latest && JSON.stringify(next) !== JSON.stringify(acts())) setActs(next)
      if (!lists) return
      const read = await api.hostItems!(fresh ? { fresh: true } : {}).catch((error): HostItems => ({ issues: [], pulls: [], problem: message(error) }))
      if (ticket === latest && JSON.stringify(read) !== JSON.stringify(items())) setItems(read)
    } catch (error) {
      if (/method_not_found|Unknown RPC method/.test(message(error))) setUnsupported(true)
    }
  }
  const reset = () => {
    latest++
    setActs(undefined)
    setItems(undefined)
    setDetails(new Map<string, HostDetail | string>())
    setSelected(undefined)
    setUnsupported(!api.actions)
  }

  const read = async (target: Target) => {
    const keep = (value: HostDetail | string) => setDetails((all) => new Map(all).set(target.url, value))
    try {
      keep(await api.hostItem!({ on: target.on, number: target.number }))
    } catch (error) {
      keep(message(error))
    }
  }
  const detail = (url: string) => {
    const found = details().get(url)
    return typeof found === "object" ? found : undefined
  }

  const work = (url: string) => workOn(url, acts()?.actions ?? [], acts()?.findings ?? {})
  const buttons = (target: Target) => rowButtons(target.on, work(target.url), target.head, target.state)
  const tone = (action: Action, findings: Finding[]) => {
    const look = toneOf(action, findings)
    return look === "working" ? theme.info : look === "done" ? theme.success : theme.warning
  }
  const ago = (at: number) => {
    const s = Math.max(0, Math.round((input.now() - at) / 1000))
    return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : s < 172800 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`
  }
  const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
  const what = (on: On) => (on === "issue" ? "issue" : "PR")
  const hint = (key: string) => (!key || input.narrow() || host.touch() ? "" : `${key} `)

  const Button = (props: { label: string; key_?: string; run: () => void }) => (
    <box
      flexShrink={0}
      onMouseUp={(event: { stopPropagation(): void }) => {
        event.stopPropagation()
        props.run()
      }}
    >
      <text wrapMode="none" fg={theme.action}>{`[ ${hint(props.key_ ?? "")}${props.label} ]`}</text>
    </box>
  )

  /** One line on the newest work on it, with the dot that says how it stands, and one while it is held from merging. */
  const Status = (props: { url: string }) => (
    <>
      <Show when={work(props.url).working[0] ?? work(props.url).latest}>
        {(action: () => Action) => (
          <box flexDirection="row" flexShrink={0} maxWidth="100%">
            <text flexShrink={0} fg={tone(action(), work(props.url).findings)}>
              {"● "}
            </text>
            <text flexShrink={1} wrapMode="word" fg={theme.text.muted}>
              {statusLine(action(), work(props.url).findings)}
            </text>
          </box>
        )}
      </Show>
      <Show when={holding(acts(), props.url).note}>
        <text flexShrink={0} wrapMode="word" fg={theme.text.muted}>
          {holding(acts(), props.url).note}
        </text>
      </Show>
    </>
  )

  const change = async (run: () => Promise<unknown>, done: string, failed: string) => {
    try {
      await run()
      host.toast(done, "success")
    } catch (error) {
      host.toast(`${failed}: ${message(error)}`, "error")
    }
    await load(true, true)
  }

  let current: { open: boolean } | undefined
  const shut = () => {
    if (current) current.open = false
    current = undefined
    setKeys(undefined)
    input.setDialogKeys(undefined)
    host.dialogs.clear()
  }
  /** A dialog of this module. A host may tell a dialog that it is closed when another takes its place, which is not a dismissal. */
  const display = (render: Parameters<BoardHost["dialogs"]["show"]>[0], dismiss: () => void) => {
    const mine = { open: true }
    current = mine
    host.dialogs.show(
      render,
      () => {
        if (!mine.open) return
        mine.open = false
        setKeys(undefined)
        input.setDialogKeys(undefined)
        dismiss()
      },
      { size: "large", centered: true },
    )
  }

  /** A window of rows, moved through with up and down, as the question window is. */
  const choose = (title: string, lines: () => { text: string; warn?: boolean }[], rows: () => { label: string; run: () => void }[], first: number, dismiss: () => void) => {
    const [cursor, setCursor] = createSignal(first)
    const move = (delta: number) => (input.setKeyed(true), setCursor((i) => (i + delta + rows().length) % rows().length))
    shut()
    input.setDialogKeys({ up: () => move(-1), down: () => move(1), enter: () => rows()[cursor()]?.run() })
    display(
      () => (
        <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
          <box flexDirection="row" justifyContent="space-between" gap={2} flexShrink={0}>
            <text attributes={TextAttributes.BOLD} flexShrink={1} wrapMode="word" fg={theme.text.base}>
              {title}
            </text>
            <text flexShrink={0} fg={theme.text.muted}>
              esc
            </text>
          </box>
          <For each={lines()}>
            {(line) => (
              <text flexShrink={0} wrapMode="word" fg={line.warn ? theme.warning : theme.text.muted}>
                {line.text}
              </text>
            )}
          </For>
          <box flexDirection="column" flexShrink={0} marginTop={1}>
            <For each={rows().map((_, index) => index)}>
              {(index) => (
                <box flexShrink={0} backgroundColor={input.lit(cursor() === index) ? theme.selected.background : undefined} onMouseMove={() => setCursor(index)} onMouseUp={() => rows()[index]?.run()}>
                  <text wrapMode="word" fg={input.lit(cursor() === index) ? theme.selected.text : theme.text.base}>{` ${rows()[index]?.label ?? ""}`}</text>
                </box>
              )}
            </For>
          </box>
        </box>
      ),
      dismiss,
    )
  }

  /** The dialog that starts work: the role, an instruction, and whether the result is posted or what an audit may spend. Without a target it is an audit, or with a finding its fix. */
  const start = (target: Target | undefined, kind: ActionKind, back: () => void, finding?: Finding) => {
    const known = acts()?.roles.find((item) => item.kind === kind)
    const owner = kind === "fix" && target ? input.entries().find((entry) => sameURL(entry.url, target.url))?.agent : undefined
    const roles = owner ? [] : (known?.roles ?? [])
    const [role, setRole] = createSignal(known?.standard ?? "")
    const [instruction, setInstruction] = createSignal("")
    const [post, setPost] = createSignal((target && acts()?.post[kind]) ?? false)
    const [limit, setLimit] = createSignal("")
    const [folder, setFolder] = createSignal("")
    const asksFolder = () => kind === "audit" && !!acts()?.asksFolder
    const title = target ? `${KINDS[kind].label} ${what(target.on)} #${target.number}` : finding ? `Fix finding ${finding.id}` : "Audit the codebase"
    const about = target?.title ?? finding?.title ?? (asksFolder() ? "One folder" : "The whole repository")
    const named = target ? `#${target.number}` : (finding?.id ?? "the codebase")
    let sending = false
    const submit = async () => {
      if (sending) return
      sending = true
      try {
        const budget = parseLimit(limit())
        const { agent } = await api.startAction!({
          kind,
          ...(target ? { number: target.number } : {}),
          ...(finding ? { finding: finding.id } : {}),
          ...(role() && !owner ? { role: role() } : {}),
          ...(instruction() ? { instruction: instruction() } : {}),
          ...(budget ? { budget } : {}),
          ...(asksFolder() && folder() ? { folder: folder() } : {}),
          ...(target && kind !== "implement" ? { post: post() } : {}),
        })
        host.toast(`${agent} is ${KINDS[kind].doing} ${named}`, "success")
      } catch (error) {
        host.toast(`Could not ${KINDS[kind].label.toLowerCase()} ${named}: ${message(error)}`, "error")
      }
      shut()
      await load(true)
      back()
    }
    const rows = () => [
      ...(roles.length > 1 ? [{ label: `Role: ${role()}`, run: () => void setRole(roles[(roles.indexOf(role()) + 1) % roles.length]!) }] : []),
      {
        label: instruction() ? `Instruction: ${clip(instruction(), 60)}` : "Add an instruction",
        run: () => {
          shut()
          void input.ask({ question: title, context: about }, "Anything to add:", "Optional").then((typed) => {
            if (typed) setInstruction(typed)
            show()
          })
        },
      },
      ...(asksFolder()
        ? [
            {
              label: `Folder: ${folder() ? clip(folder(), 60) : "none"}`,
              run: () => {
                shut()
                void input.ask({ question: title, context: FOLDER_LABEL }, "Folder:", "projects/app").then((typed) => {
                  if (typed !== undefined) setFolder(typed.trim())
                  show()
                })
              },
            },
          ]
        : []),
      ...(kind === "audit"
        ? [
            {
              label: `Spending limit: ${limit() ? `$${parseLimit(limit())}` : "none"}`,
              run: () => {
                shut()
                void input.ask({ question: title, context: "Spending limit in dollars" }, "Dollars:", "Empty for no limit").then((typed) => {
                  if (typed !== undefined && !Number.isNaN(parseLimit(typed))) setLimit(typed.trim().replace(/^\$/, ""))
                  else if (typed) host.toast("The spending limit is a number of dollars above 0.", "error")
                  show()
                })
              },
            },
          ]
        : []),
      ...(!target || kind === "implement" ? [] : [{ label: `${post() ? "[x]" : "[ ]"} ${POST_CHECKBOX[kind]}`, run: () => void setPost(!post()) }]),
      { label: KINDS[kind].label, run: () => void submit() },
      { label: "Cancel", run: () => (shut(), back()) },
    ]
    const show = () =>
      choose(
        title,
        () => {
          const found = target && detail(target.url)
          return [{ text: about }, { text: finding ? FINDING_HINT : startHint(kind, owner, asksFolder()) }, ...(found?.writer === false ? [{ text: noWriteAccess(found.author), warn: true }] : [])]
        },
        rows,
        rows().length - 2,
        back,
      )
    show()
    if (target) void read(target)
  }

  const close = async (target: Target, back: () => void) => {
    const name = what(target.on)
    const choice = await host.dialogs.select<"cancel" | "close" | "comment">({
      title: `Close ${name} #${target.number}?`,
      options: [
        { title: "Cancel", value: "cancel" },
        { title: `Close ${name}`, value: "close" },
        { title: "Close with a comment", value: "comment" },
      ],
    })
    if (choice !== "close" && choice !== "comment") return back()
    let comment: string | undefined
    if (choice === "comment") {
      comment = await input.ask({ question: `Close ${name} #${target.number}`, context: target.title }, "Comment:", "Why it is closed")
      if (!comment) return back()
    }
    await change(() => api.closeItem!({ on: target.on, number: target.number, ...(comment ? { comment } : {}) }), `Closed #${target.number}`, `Could not close #${target.number}`)
    back()
  }

  const comment = async (target: Target, back: () => void) => {
    const body = await input.ask({ question: `Comment on #${target.number}`, context: target.title }, "Comment:", "Your comment")
    if (body) await change(() => api.commentItem!({ on: target.on, number: target.number, body }), "Comment posted", "Could not comment")
    if (body) void read(target)
    back()
  }

  const skip = async (target: Target, check: string, back: () => void) => {
    const asked = skipQuestion(target.number, check)
    const choice = await host.dialogs.select<string>({
      title: asked.title,
      options: [
        { title: "Cancel", value: "cancel" },
        { title: "Do not wait", value: "skip", description: asked.body },
      ],
    })
    if (choice === "skip") await change(() => api.skipCheck!({ url: target.url, check }), `Not waiting for ${check}`, "Could not change what the merge waits for")
    back()
  }

  /** What is not a button. */
  const menu = async (target: Target, back: () => void) => {
    shut()
    const name = what(target.on)
    const merging = target.on === "pr" ? holding(acts(), target.url) : undefined
    const choice = await host.dialogs.select<string>({
      title: `${target.on === "issue" ? "Issue" : "PR"} #${target.number}`,
      options: [
        ...buttons(target).more.map((kind) => ({ title: KINDS[kind].label, value: kind as string })),
        { title: "Comment", value: "comment" },
        ...(merging?.offer ? [{ title: merging.offer, value: "hold" }] : []),
        ...(merging?.skips ?? []).map((check) => ({ title: skipLabel(check), value: `skip:${check}` })),
        ...(target.sessionID ? [{ title: "Go to session", value: "session" }] : []),
        { title: `Close ${name}`, value: "close" },
      ],
    })
    if (choice === "hold") {
      await change(() => api.holdPr!({ url: target.url, held: !merging!.held }), merging!.held ? "Released" : "On hold", "Could not change the hold")
      back()
    } else if (choice?.startsWith("skip:")) await skip(target, choice.slice(5), back)
    else if (choice === "comment") await comment(target, back)
    else if (choice === "close") await close(target, back)
    else if (choice === "session") input.openSession(target.sessionID!, `${name} #${target.number}`)
    else if (choice && choice in KINDS) start(target, choice as ActionKind, back)
    else back()
  }

  /** A result as it will be posted, to be read and edited first. */
  const post = async (action: Action, back: () => void) => {
    let text: string
    try {
      text = (await api.resultText!({ id: action.id })).text
    } catch (error) {
      return host.toast(`Could not read the result: ${message(error)}`, "error")
    }
    let area: { plainText: string } | undefined
    let done = false
    const finish = async (send: boolean) => {
      if (done) return
      done = true
      const edited = area?.plainText.trim() ?? ""
      shut()
      if (send && edited) await change(() => api.postResult!({ id: action.id, text: edited }), "Posted", "Could not post")
      back()
    }
    display(
      () => (
        <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
          <text attributes={TextAttributes.BOLD} flexShrink={0} wrapMode="word" fg={theme.text.base}>{`${POST_BUTTON[action.kind]} on #${action.number}`}</text>
          <text flexShrink={0} wrapMode="word" fg={theme.text.muted}>
            {action.kind === "review" ? "Posted as a comment review." : "Posted as a comment."}
          </text>
          <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1} flexShrink={0} marginTop={1}>
            <textarea
              ref={(el: any) => (area = el)}
              focused
              initialValue={text}
              height={Math.max(5, Math.min(20, host.rows() - 14))}
              wrapMode="word"
              textColor={theme.text.base}
              focusedTextColor={theme.text.base}
            />
          </box>
          <box flexDirection="row" columnGap={1} flexShrink={0} marginTop={1}>
            <Button label="Post" run={() => void finish(true)} />
            <Button label="Cancel" run={() => void finish(false)} />
          </box>
        </box>
      ),
      () => void finish(false),
    )
  }

  /** What was done on it and is being done: who, what came of it, and the way to the agent, the task and the pull request. */
  const Work = (props: { target: Target; back: () => void; leave: () => void }) => {
    const mine = () => work(props.target.url)
    const newest = () => mine().actions.find((action) => action.result)?.id
    const open = (action: Action) => !!action.result && (action.id === newest()) !== toggled().has(action.id)
    const fold = (id: string) =>
      setToggled((all) => {
        const next = new Set(all)
        if (!next.delete(id)) next.add(id)
        return next
      })
    const found = (action: Action) => mine().findings.filter((item) => action.result!.findings.includes(item.id)).toSorted((a, b) => a.priority.localeCompare(b.priority))
    const Markdown = host.Markdown
    return (
      <For each={mine().actions}>
        {(action) => (
          <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1} flexDirection="column" flexShrink={0}>
            <box flexDirection="row" flexShrink={0}>
              <text flexShrink={0} fg={tone(action, mine().findings)}>
                {"● "}
              </text>
              <text flexShrink={1} wrapMode="word" fg={theme.text.muted}>{`${statusLine(action, mine().findings)} · ${ago(action.finishedAt ?? action.startedAt)}`}</text>
            </box>
            <Show when={action.instruction}>
              <text wrapMode="word" fg={theme.text.muted}>{`Instruction: ${action.instruction}`}</text>
            </Show>
            <Show when={action.problem}>
              <text wrapMode="word" fg={theme.error}>
                {action.problem}
              </text>
            </Show>
            <Show when={open(action)}>
              <box flexDirection="column" flexShrink={0} marginTop={1} gap={1}>
                <Markdown content={action.result!.summary} />
                <For each={found(action)}>
                  {(item) => (
                    <box flexDirection="column" flexShrink={0}>
                      <text attributes={TextAttributes.BOLD} wrapMode="word" fg={findingState(item) && item.state !== "rejected" ? theme.text.muted : theme.text.base}>
                        {[item.id, item.priority, item.title, findingState(item)].filter(Boolean).join(" · ")}
                      </text>
                      <Show when={item.file}>
                        <text wrapMode="char" fg={theme.text.muted}>
                          {item.line ? `${item.file}:${item.line}` : item.file}
                        </text>
                      </Show>
                      <Markdown content={item.fix ? `${item.body}\nSuggested fix: ${item.fix}` : item.body} />
                    </box>
                  )}
                </For>
                <Show when={action.result!.fixed.length}>
                  <text wrapMode="word" fg={theme.text.muted}>{`Fixed since the last review: ${action.result!.fixed.join(", ")}`}</text>
                </Show>
                <box flexDirection="column" flexShrink={0}>
                  <text fg={theme.text.muted}>Checked</text>
                  <Markdown content={action.result!.checked} />
                </box>
              </box>
            </Show>
            <box flexDirection="row" flexWrap="wrap" columnGap={1} flexShrink={0}>
              <Show when={action.result}>
                <Button label={open(action) ? "Hide result" : "Show result"} run={() => fold(action.id)} />
              </Show>
              <Button label={`Go to ${action.agent}`} run={() => (props.leave(), input.openSession(action.sessionID, action.agent))} />
              <Show when={action.taskID}>
                <Button label="Open task" run={() => (props.leave(), input.revealTask(action.taskID!))} />
              </Show>
              <Show when={action.pr}>
                <Button label={`Open PR #${numberIn(action.pr!)}`} run={() => (props.leave(), openUrl(action.pr!, action.title))} />
              </Show>
              <Show when={action.result && action.posted}>
                <Button label="Open comment" run={() => host.navigation.openUrl(action.posted!.url)} />
              </Show>
              <Show when={action.result && !action.posted && action.kind !== "implement"}>
                <Button label={POST_BUTTON[action.kind]} run={() => (props.leave(), void post(action, props.back))} />
              </Show>
            </box>
          </box>
        )}
      </For>
    )
  }

  /** The text of an issue or pull request and what was said on it. */
  const Conversation = (props: { target: Target }) => {
    const Markdown = host.Markdown
    const found = () => details().get(props.target.url)
    return (
      <Show when={detail(props.target.url)} fallback={<text wrapMode="word" fg={found() ? theme.error : theme.text.muted}>{(found() as string | undefined) ?? "Loading…"}</text>}>
        {(loaded: () => HostDetail) => (
          <box flexDirection="column" flexShrink={0} gap={1}>
            <Show when={loaded().writer === false}>
              <text wrapMode="word" fg={theme.warning}>
                {noWriteAccess(loaded().author)}
              </text>
            </Show>
            <Show when={loaded().body.trim()} fallback={<text fg={theme.text.muted}>No description</text>}>
              <Markdown content={loaded().body} />
            </Show>
            <Show when={loaded().comments.length}>
              <text attributes={TextAttributes.BOLD} fg={theme.text.base}>{`${loaded().comments.length} comment${loaded().comments.length === 1 ? "" : "s"}`}</text>
            </Show>
            <For each={loaded().comments}>
              {(item) => (
                <box flexDirection="column" flexShrink={0}>
                  <text fg={theme.text.muted}>{`${item.author} · ${ago(item.createdAt)}`}</text>
                  <Markdown content={item.body} />
                </box>
              )}
            </For>
          </box>
        )}
      </Show>
    )
  }

  const openIssue = (target: Target) => {
    let scroll: any
    const show = () => {
      shut()
      input.setDialogKeys({
        up: () => scroll?.scrollBy?.(-3),
        down: () => scroll?.scrollBy?.(3),
        enter: () => {
          const main = buttons(target).main
          if (main && detail(target.url)?.state !== "closed") begin(main)
        },
      })
      setKeys({ main: (kind) => buttons(target).main === kind && begin(kind), more: () => void menu(target, show), browser, reload })
      display(
        () => (
          <box flexDirection="column" paddingLeft={input.narrow() ? 1 : 2} paddingRight={input.narrow() ? 1 : 2} paddingBottom={1}>
            <box flexDirection="row" justifyContent="space-between" gap={2} flexShrink={0}>
              <text attributes={TextAttributes.BOLD} flexGrow={1} flexShrink={1} wrapMode="word" fg={theme.text.base}>
                {`#${target.number} ${detail(target.url)?.title ?? target.title}`}
              </text>
              <text flexShrink={0} fg={theme.text.muted} onMouseUp={shut}>
                esc
              </text>
            </box>
            <Show when={detail(target.url)}>
              {(loaded: () => HostDetail) => <text flexShrink={0} wrapMode="word" fg={theme.text.muted}>{`${loaded().state === "open" ? "Open" : "Closed"} · ${loaded().author} · ${ago(loaded().createdAt)}`}</text>}
            </Show>
            <Show when={(detail(target.url)?.labels ?? target.item?.labels ?? []).length}>
              <text flexShrink={0} wrapMode="word" fg={theme.text.muted}>
                {(detail(target.url)?.labels ?? target.item?.labels ?? []).map((label) => `[${label}]`).join(" ")}
              </text>
            </Show>
            <scrollbox ref={(el: any) => (scroll = el)} height={Math.max(6, host.rows() - (input.narrow() ? 14 : 12))} flexShrink={1} marginTop={1} scrollbarOptions={input.scrollbar()}>
              <box flexDirection="column" flexShrink={0} gap={1}>
                <Work target={target} back={show} leave={shut} />
                <Conversation target={target} />
              </box>
            </scrollbox>
            <box flexDirection="row" flexWrap="wrap" columnGap={1} flexShrink={0} marginTop={1}>
              <Show when={detail(target.url)?.state !== "closed"}>
                <Show when={buttons(target).main}>{(main: () => ActionKind) => <Button label={KINDS[main()].label} key_={main() === "implement" ? "i" : ""} run={() => begin(main())} />}</Show>
                <Button label="More" key_="o" run={() => void menu(target, show)} />
              </Show>
              <Button label="Open in browser" key_="b" run={browser} />
              <Button label="Reload" key_="r" run={reload} />
            </box>
          </box>
        ),
        () => {},
      )
    }
    const begin = (kind: ActionKind) => (shut(), start(target, kind, show))
    const browser = () => host.navigation.openUrl(target.url)
    const reload = () => void Promise.all([read(target), load(true, true)])
    show()
    void read(target)
  }

  /** The pull request of the board or of the repository at this address. */
  const entryOf = (url: string, title: string): ReviewEntry => input.entries().find((entry) => sameURL(entry.url, url)) ?? { url, pr: numberIn(url) ?? null, task: "", title, sessionID: null }
  const openUrl = (url: string, title: string) => input.openPull(entryOf(url, title))
  const open = (target: Target) => (target.on === "issue" ? openIssue(target) : openUrl(target.url, target.title))

  const others = () => otherPulls(items(), input.entries()).map((item): ReviewEntry => ({ url: item.url, pr: item.number, task: "", title: item.title, sessionID: null }))
  const otherTarget = (item: Item): Target => ({ on: "pr", number: item.number, url: item.url, title: item.title, head: item.head, item })

  /** A row of an issue, or of a pull request nobody on the board opened. */
  const Row = (props: { target: Target; id: string; first: boolean; selected: boolean; hover: () => void }) => {
    const item = props.target.item!
    const lit = () => input.lit(props.selected)
    const meta = () => `${item.author} · ${ago(item.createdAt)}${item.draft ? " · Draft" : ""}`
    const main = () => (acts() ? buttons(props.target).main : undefined)
    const room = () => (width() > 0 ? width() : host.columns() - 8)
    const titleMax = () => Math.max(8, room() - `#${item.number} `.length - (input.narrow() ? 0 : meta().length + 2 + (main() ? KINDS[main()!].label.length + 6 : 0)))
    const Main = () => <Show when={main()}>{(kind: () => ActionKind) => <Button label={KINDS[kind()].label} run={() => start(props.target, kind(), () => {})} />}</Show>
    return (
      <box id={props.id} flexDirection="column" flexShrink={0} onMouseMove={props.hover} onMouseUp={() => open(props.target)}>
        <Show when={!props.first}>
          <box border={["top"]} borderStyle="single" borderColor={theme.border} />
        </Show>
        <box flexDirection="row" justifyContent="space-between" gap={2} backgroundColor={lit() ? theme.selected.background : undefined}>
          <text flexShrink={1} wrapMode="none" fg={lit() ? theme.selected.text : theme.text.base}>
            {`#${item.number} ${clip(item.title, titleMax())}`}
          </text>
          <Show when={!input.narrow()}>
            <box flexDirection="row" flexShrink={0} gap={1}>
              <text fg={lit() ? theme.selected.text : theme.text.muted}>{meta()}</text>
              <Main />
            </box>
          </Show>
        </box>
        <Show when={input.narrow()}>
          <text wrapMode="none" fg={theme.text.muted}>
            {meta()}
          </text>
        </Show>
        <Show when={item.labels.length}>
          <text wrapMode="word" fg={theme.text.muted}>
            {item.labels.map((label) => `[${label}]`).join(" ")}
          </text>
        </Show>
        <Status url={props.target.url} />
        <Show when={input.narrow() && main()}>
          <box flexDirection="row">
            <Main />
          </box>
        </Show>
      </box>
    )
  }

  const measure = (el: any) => {
    el.onSizeChange = () => el.width > 0 && setWidth(el.width)
    if (el.width > 0) setWidth(el.width)
  }
  const Group = (props: { title: string; children: any }) => (
    <box border borderStyle="rounded" borderColor={theme.border} title={` ${props.title} `} flexDirection="column" paddingLeft={1} paddingRight={1} flexShrink={0}>
      <box ref={measure} flexDirection="column" flexShrink={0}>
        {props.children}
      </box>
    </box>
  )

  const issues = () => items()?.issues ?? []
  /** The row of the selected issue, or -1 on the row of the audit. */
  const index = () => (selected() === AUDIT_ROW && acts() ? -1 : Math.max(0, issues().findIndex((item) => item.number === selected())))
  const move = (delta: number) => {
    const rows = [...(acts() ? [AUDIT_ROW] : []), ...issues().map((item) => item.number)]
    if (!rows.length) return
    const now = index() === -1 ? AUDIT_ROW : issues()[index()]?.number
    const next = rows[(Math.max(0, rows.indexOf(now ?? AUDIT_ROW)) + delta + rows.length) % rows.length]!
    input.setKeyed(true)
    setSelected(next)
    queueMicrotask(() => input.reveal(next === AUDIT_ROW ? "audit-row" : `issue-row-${issues().findIndex((item) => item.number === next)}`))
  }

  const audits = createAuditWindow({
    host,
    acts,
    load: () => load(true),
    narrow: input.narrow,
    scrollbar: input.scrollbar,
    Button,
    tone,
    window: (dialogKeys, render) => {
      shut()
      input.setDialogKeys(dialogKeys)
      display(render, () => {})
    },
    shut,
    ask: input.ask,
    start: (finding, back) => start(undefined, finding ? "fix" : "audit", back, finding),
    openIssue: (issue) => openIssue({ on: "issue", ...issue }),
    openPull: (url, title) => openUrl(url, title),
    openSession: input.openSession,
    revealTask: input.revealTask,
  })

  /** The row that opens the codebase audit. */
  const AuditRow = () => {
    const lit = () => input.lit(selected() === AUDIT_ROW)
    const latest = () => audits.audit().latest
    return (
      <Show when={acts()}>
        <box id="audit-row" border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1} flexDirection="column" flexShrink={0} onMouseMove={() => setSelected(AUDIT_ROW)} onMouseUp={audits.open}>
          <box flexDirection="row" justifyContent="space-between" gap={2} backgroundColor={lit() ? theme.selected.background : undefined}>
            <text flexShrink={1} wrapMode="none" fg={lit() ? theme.selected.text : theme.text.base}>
              Codebase audit
            </text>
            <Show when={!audits.audit().working}>
              <Button label="Audit" run={() => start(undefined, "audit", () => {})} />
            </Show>
          </box>
          <box flexDirection="row" flexShrink={0} maxWidth="100%">
            <Show when={latest() && latest()!.state !== "done"}>
              <text flexShrink={0} fg={tone(latest()!, audits.audit().all)}>
                {"● "}
              </text>
            </Show>
            <text flexShrink={1} wrapMode="word" fg={theme.text.muted}>
              {auditLine(audits.audit())}
            </text>
          </box>
        </box>
      </Show>
    )
  }

  /** The Issues tab. */
  const Issues = () => (
    <box flexDirection="column" gap={1}>
      <AuditRow />
      <Show when={items()} fallback={<text fg={theme.text.muted}>Loading…</text>}>
        <Show
          when={!items()!.problem}
          fallback={
            <box border borderStyle="rounded" borderColor={theme.border} flexDirection="column" paddingLeft={1} paddingRight={1} flexShrink={0}>
              <text wrapMode="word" fg={theme.warning}>
                {items()!.problem}
              </text>
              <box flexDirection="row">
                <Show when={items()!.signIn} fallback={<Button label="Try again" run={() => void load(true, true)} />}>
                  <Button label="Sign in" key_="a" run={input.signIn} />
                </Show>
              </box>
            </box>
          }
        >
          <box flexDirection="row" justifyContent="space-between" gap={2} paddingLeft={1} paddingRight={1} flexShrink={0}>
            <text flexShrink={1} wrapMode="word" fg={theme.text.muted}>
              {items()!.repo ?? ""}
            </text>
            <Button label="Reload" run={() => void load(true, true)} />
          </box>
          <Show
            when={issues().length}
            fallback={
              <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1} flexShrink={0}>
                <text fg={theme.text.muted}>No open issues.</text>
              </box>
            }
          >
            <Group title={`Open issues (${issues().length}${items()!.cut?.issues ? "+" : ""})`}>
              <For each={issues()}>
                {(item, at) => <Row target={issueTarget(item)} id={`issue-row-${at()}`} first={at() === 0} selected={index() === at()} hover={() => setSelected(item.number)} />}
              </For>
            </Group>
          </Show>
        </Show>
      </Show>
    </box>
  )

  /** The open pull requests nobody on the board opened, under the board's own. `selected` is the address of the selected row. */
  const Others = (props: { selected: string | undefined; select: (url: string) => void; from: number }) => {
    const list = () => otherPulls(items(), input.entries())
    return (
      <Show when={list().length}>
        <Group title={`Open on the repository (${list().length}${items()?.cut?.pulls ? "+" : ""})`}>
          <For each={list()}>
            {(item, at) => <Row target={otherTarget(item)} id={`pr-row-${props.from + at()}`} first={at() === 0} selected={props.selected === item.url} hover={() => props.select(item.url)} />}
          </For>
        </Group>
      </Show>
    )
  }

  /** What a row of the board's own pull requests says about the work on it, and the button that fits. */
  const EntryLine = (props: { entry: Entry }) => {
    const target = (): Target => ({
      on: "pr",
      number: props.entry.pr ?? numberIn(props.entry.url) ?? 0,
      url: props.entry.url,
      title: props.entry.title,
      state: props.entry.state,
      head: items()?.pulls.find((item) => sameURL(item.url, props.entry.url))?.head,
      sessionID: props.entry.sessionID,
    })
    // Only for the repository's pull requests: the board cannot start work on another's.
    const main = () => (acts() && items()?.pulls.some((item) => sameURL(item.url, props.entry.url)) ? buttons(target()).main : undefined)
    return (
      <Show when={main() || work(props.entry.url).latest}>
        <box flexDirection="row" flexWrap="wrap" columnGap={2} flexShrink={0}>
          <Status url={props.entry.url} />
          <Show when={main()}>{(kind: () => ActionKind) => <Button label={KINDS[kind()].label} run={() => start(target(), kind(), () => {})} />}</Show>
        </box>
      </Show>
    )
  }

  /** What the review window of a pull request shows and offers besides the merge. */
  const review = {
    load: (entry: ReviewEntry) => void Promise.all([read(pullTarget(entry)), load(true)]),
    outside: (entry: ReviewEntry) => !input.entries().some((item) => sameURL(item.url, entry.url)),
    standing: (url: string) => ({ actions: work(url).actions.length, reviewed: work(url).actions.some((action) => action.kind === "review" && !!action.result), flagged: work(url).open.length > 0 }),
    Work: (props: { entry: ReviewEntry; back: () => void; leave: () => void }) => <Work target={pullTarget(props.entry)} back={props.back} leave={props.leave} />,
    Conversation: (props: { entry: ReviewEntry }) => <Conversation target={pullTarget(props.entry)} />,
    /** The action that fits, when the board can act on the pull request. */
    main: (entry: ReviewEntry, broken: boolean) => {
      if (!acts() || !items()?.pulls.some((item) => sameURL(item.url, entry.url))) return undefined
      const target = pullTarget(entry)
      return rowButtons("pr", work(entry.url), target.head, broken ? "fixing_ci" : target.state).main
    },
    offered: (entry: ReviewEntry) => !!acts() && !!items()?.pulls.some((item) => sameURL(item.url, entry.url)),
    start: (entry: ReviewEntry, kind: ActionKind, back: () => void) => start(pullTarget(entry), kind, back),
    menu: (entry: ReviewEntry, back: () => void) => void menu(pullTarget(entry), back),
    reset: () => setKeys(undefined),
  }
  function pullTarget(entry: ReviewEntry): Target {
    const item = items()?.pulls.find((found) => sameURL(found.url, entry.url))
    const row = input.entries().find((found) => sameURL(found.url, entry.url))
    return { on: "pr", number: entry.pr ?? numberIn(entry.url) ?? 0, url: entry.url, title: entry.title, head: item?.head, state: row?.state, sessionID: entry.sessionID, item }
  }

  /** The issue or pull request the board started work on, from its task or its agent. */
  const about = (match: (action: Action) => boolean) => {
    const found = acts()?.actions.find((action) => (action.on === "project" || (action.url && action.number !== undefined)) && match(action))
    if (found?.on === "project") return { title: "Open audit", open: audits.open }
    return found && { title: `Open ${what(found.on === "issue" ? "issue" : "pr")} #${found.number}`, open: () => open({ on: found.on === "issue" ? "issue" : "pr", number: found.number!, url: found.url!, title: found.title }) }
  }

  return {
    load,
    reset,
    unsupported,
    count: () => items()?.issues.length ?? 0,
    Issues,
    Others,
    others,
    EntryLine,
    review,
    about,
    move,
    hasIssues: () => issues().length > 0 || !!acts(),
    openSelected: () => {
      if (index() === -1 || (!issues().length && acts())) return audits.open()
      const item = issues()[index()]
      if (item) openIssue(issueTarget(item))
    },
    refresh: () => void load(true, true),
  }
}
