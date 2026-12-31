import type { PublicAccount } from "../forge/accounts.js"
import type { Access, Role } from "../roles.js"
import type { SettingsInUse } from "../settings.js"
import type { Template } from "../templates.js"
import { MAX_PROJECT_WISHES, MAX_WISH_CHARS, MAX_WISHES, type Wish } from "../wishes.js"
import { hostOf, isPlainHttp, PLAIN_HTTP, PLATFORMS, SSH_HOST_HINT, tokenHelp, usedHere, type Kind } from "../view/platforms.js"
import { lacksMethod, type Feed } from "./feed.js"
import { dots } from "./format.js"
import { createPullSettings } from "./automation.js"
import { createRuleSettings } from "./rules.js"

export const SETTINGS = "board"
const TEMPLATE_DIALOG = "template"
const ROLE_DIALOG = "role"
const WISH_DIALOG = "wish"
const SAME_MODEL = "Same as whoever starts it"
/** What a role may do to the project, in the order they are offered. */
export const ACCESS_WORDS: Record<Access, string> = { lead: "Works in the project itself", full: "Edits in its own copy", check: "Runs checks, edits nothing", plan: "Reads and plans" }
type RoleDraft = { id?: string; access: Access; starts: boolean; model?: Role["model"] }
/** A page that was not drawn for this long was closed, and is read again when it comes back. */
const AWAY_MS = 10_000
/** How often the runs of the rules are read again while the page is open. */
const RULES_MS = 5_000

/** The start of a text on one line, cut between words. */
const shorten = (value: string, max = 110) => {
  const line = value.replace(/\s+/g, " ").trim()
  return line.length <= max ? line : `${line.slice(0, max).replace(/\s+\S*$/, "")}\u2026`
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The Board page in the app's Settings: git accounts, notifications, standing wishes, agent roles, task templates and rules. */
export function addSettings(ctx: WindowContext, ui: UiLibrary, input: { feed: () => Feed | undefined; notify: { Get(): boolean; Set(on: boolean): void }; session: (feed: Feed, sessionID: string, agent: string) => void }) {
  const Dialog = ctx.GetService("Dialog")
  const Menu = ctx.GetService("Menu")
  const Toast = ctx.GetService("Toast")
  const System = ctx.GetService("System")
  const Models = ctx.GetService("Models")

  const changed = ctx.CreateSignal()
  const name = ctx.CreateEditor()
  const text = ctx.CreateEditor()
  const roleName = ctx.CreateEditor()
  const instructions = ctx.CreateEditor()
  const wishText = ctx.CreateEditor()

  let accounts: PublicAccount[] | undefined
  /** Left out by a server whose board has no wishes. */
  let wishes: Wish[] | undefined
  let wishesFailed = ""
  let wishDraft: { id?: string; project: boolean } = { project: false }
  /** Left out by a server whose board has no roles. */
  let roles: Role[] | undefined
  let rolesFailed = ""
  let draft: RoleDraft = { access: "full", starts: false }
  let templates: Template[] | undefined
  /** Left out by a server whose board has no such settings. */
  let options: SettingsInUse | undefined
  let failed = ""
  /** The board the lists are from, and when the page was last drawn. */
  let from: Feed | undefined
  let drawnAt = 0
  let editing: Template | undefined
  let saving = false

  const rules = createRuleSettings(ctx, ui, {
    feed: () => from,
    changed: () => changed.Fire(),
    version: () => changed.Version(),
    reload: (feed) => rules.load(feed),
    open: input.session,
    roles: () => roles ?? [],
  })

  const pulls = createPullSettings(ctx, ui, { feed: () => from, changed: () => changed.Fire() })

  // Reading them draws the page again when it is open, and a page that is no longer drawn is closed.
  setInterval(() => {
    if (!from || System.Now() - drawnAt >= AWAY_MS) return
    void rules.load(from)
    void pulls.load(from)
  }, RULES_MS)

  const load = async (feed: Feed) => {
    void rules.load(feed)
    void pulls.load(feed)
    try {
      const [first, second, third, fourth, fifth] = await Promise.all([
        feed.run<{ accounts: PublicAccount[] }>("accounts", {}),
        feed.run<{ templates: Template[] }>("templates", {}),
        feed.run<SettingsInUse>("settings", {}).catch(() => undefined),
        feed.run<{ roles: Role[] }>("roles", {}).then(
          (result) => result.roles,
          (error) => (lacksMethod(error) ? undefined : reason(error)),
        ),
        feed.run<{ wishes: Wish[] }>("wishes", {}).then(
          (result) => result.wishes,
          (error) => (lacksMethod(error) ? undefined : reason(error)),
        ),
      ])
      if (from !== feed) return
      wishes = Array.isArray(fifth) ? fifth : undefined
      wishesFailed = typeof fifth === "string" ? fifth : ""
      accounts = first.accounts
      templates = second.templates
      options = third
      roles = Array.isArray(fourth) ? fourth : undefined
      rolesFailed = typeof fourth === "string" ? fourth : ""
      failed = ""
    } catch (error) {
      if (from !== feed) return
      failed = reason(error)
    }
    changed.Fire()
  }

  /** Runs a change and shows the lists as they are after it. */
  const act = async (feed: Feed, method: string, args: object, done: string | ((result: any) => string), problem: string) => {
    try {
      const result = await feed.run(method, args)
      Toast.Success(typeof done === "string" ? done : done(result))
      return true
    } catch (error) {
      Toast.Error(problem, reason(error))
      return false
    } finally {
      await load(feed)
    }
  }

  // Accounts

  const signedIn = (result: { login: string }) => `Signed in as ${result.login}`

  const signIn = async (feed: Feed, kind: Kind, host: string, http = false) => {
    const { name: platform, tool } = PLATFORMS[kind]
    const importable = !!tool && await feed.run<{ available: boolean }>("importable", { kind, host }).then(
      (result) => result.available,
      () => false,
    )
    const help = tokenHelp(kind, host, http)
    const way = await Dialog.SelectAsync({
      title: `Sign in to ${host}`,
      options: [
        ...(importable ? [{ value: "import", label: `Import from ${tool}`, description: `Uses the login ${tool} has on the server's machine` }] : []),
        { value: "open", label: "Create a token", description: `Opens ${platform} in your browser` },
        { value: "paste", label: "Paste a token", description: "Uses a token you already have" },
      ],
    })
    if (!way) return
    if (way === "import") return void (await act(feed, "importAccount", { kind, host, ...(http ? { http } : {}) }, signedIn, "Could not import the login"))
    if (way === "open") System.OpenExternal(help.url)
    const token = (await Dialog.PromptAsync({ title: `${platform} token for ${host}`, body: help.lines.join("\n"), placeholder: "Token", confirmLabel: "Add account", secret: true }))?.trim()
    if (token) await act(feed, "addAccount", { kind, host, token, ...(http ? { http } : {}) }, signedIn, "Could not add the account")
  }

  const addAccount = async (feed: Feed) => {
    const kinds = Object.keys(PLATFORMS) as Kind[]
    const kind = (await Dialog.SelectAsync({
      title: "Add account",
      options: kinds.map((kind) => ({ value: kind, label: PLATFORMS[kind].name, description: `${PLATFORMS[kind].host} or your own server` })),
    })) as Kind | null
    if (!kind) return
    const typed = (await Dialog.PromptAsync({ title: `${PLATFORMS[kind].name} server`, initial: PLATFORMS[kind].host, placeholder: "git.example.com", confirmLabel: "Continue" })) ?? ""
    const host = hostOf(typed, kind)
    if (!host) return
    const http = isPlainHttp(typed)
    if (http && !(await Dialog.ConfirmAsync({ title: `Use plain http for ${host}?`, body: PLAIN_HTTP, confirmLabel: "Use plain http" }))) return
    await signIn(feed, kind, host, http)
  }

  const editSshHost = async (feed: Feed, account: PublicAccount) => {
    const next = await Dialog.PromptAsync({ title: `SSH address of ${account.host}`, body: SSH_HOST_HINT, initial: account.sshHost ?? "", placeholder: "Same as the web address", confirmLabel: "Save" })
    if (typeof next === "string" && next.trim() !== (account.sshHost ?? "")) await act(feed, "setSshHost", { id: account.id, sshHost: next.trim() }, "SSH address saved", "Could not save the SSH address")
  }

  const accountMenu = async (feed: Feed, account: PublicAccount) => {
    const saved = account.source !== "env"
    const choice = await Menu.OpenAsync({
      anchorKey: `account:${account.id}`,
      align: "end",
      minWidth: 200,
      items: [
        account.pinned ? { id: "unpin", title: "Use default in this project" } : { id: "use", title: "Use in this project" },
        { id: "default", title: `Make default for ${account.host}`, enabled: saved && !account.default },
        { id: "token", title: "Replace token", enabled: saved },
        // The public sites use one name for both.
        ...(account.host === PLATFORMS[account.kind]?.host ? [] : [{ id: "ssh", title: "Change SSH address", enabled: saved }]),
        { kind: "separator" as const },
        { id: "remove", title: "Remove account", icon: "trash", danger: true, enabled: saved },
      ],
    })
    if (choice === "use") await act(feed, "pinAccount", { id: account.id }, `This project uses ${account.login}`, "Could not switch the account")
    else if (choice === "unpin") await act(feed, "pinAccount", { id: "", host: account.host }, `This project uses the default for ${account.host}`, "Could not switch the account")
    else if (choice === "default") await act(feed, "setDefaultAccount", { id: account.id }, `${account.login} is the default for ${account.host}`, "Could not change the default")
    else if (choice === "token") await signIn(feed, account.kind, account.host, account.http)
    else if (choice === "ssh") await editSshHost(feed, account)
    else if (choice === "remove") {
      const sure = await Dialog.ConfirmAsync({ title: `Remove ${account.login}?`, body: `This deletes the saved token for ${account.host}.`, confirmLabel: "Remove account", destructive: true })
      if (sure) await act(feed, "removeAccount", { id: account.id }, `Removed ${account.login}`, "Could not remove the account")
    }
  }

  // Agents and queue

  const set = (feed: Feed, change: Partial<SettingsInUse>) => void act(feed, "saveSettings", change, "Setting saved", "Could not save the setting")

  const editReview = async (feed: Feed, current: string) => {
    const next = await Dialog.PromptAsync({ title: "Comment on new PRs", body: "Leave it empty to post none.", initial: current, placeholder: "@claude review this pull request.", confirmLabel: "Save" })
    if (typeof next === "string" && next.trim() !== current) set(feed, { reviewRequest: next.trim() })
  }

  /** A choice of numbers, which always has the one in use. */
  const numbers = (key: string, label: string, choices: number[], value: number, name: (n: number) => string, pick: (n: number) => void) =>
    ui.select({
      key,
      label,
      value: String(value),
      options: [...new Set([...choices, value])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: name(n) })),
      onChange: (event) => pick(Number(event.value)),
    })

  // Roles

  const isModel = (model: Role["model"]) => (entry: ModelEntry) => entry.providerId === model?.providerID && entry.modelId === model.id
  const modelName = (model: NonNullable<Role["model"]>) => dots(Models.List().find(isModel(model))?.name ?? `${model.providerID}/${model.id}`, model.variant)

  const editRole = (role?: Role) => {
    draft = role ? { id: role.id, access: role.access, starts: role.starts, model: role.model } : { access: "full", starts: false }
    roleName.SetText(role?.name ?? "")
    instructions.SetText(role?.instructions ?? "")
    Dialog.Open(ROLE_DIALOG)
  }

  const pickModel = async () => {
    const provider = (entry: ModelEntry) => entry.providerName ?? entry.providerId
    const list = [...Models.List()].sort((a, b) => provider(a).localeCompare(provider(b)) || a.name.localeCompare(b.name))
    const at = list.findIndex(isModel(draft.model))
    const picked = await Dialog.SelectAsync({
      title: "Model",
      placeholder: "Search models",
      value: at >= 0 ? String(at) : draft.model ? undefined : "",
      options: [{ value: "", label: SAME_MODEL }, ...list.map((entry, index) => ({ value: String(index), label: entry.name, group: provider(entry) }))],
    })
    // The model already in use keeps its variant, which the list does not tell apart.
    if (typeof picked === "string" && picked !== String(at)) {
      const entry = picked === "" ? undefined : list[Number(picked)]
      draft.model = entry && { id: entry.modelId, providerID: entry.providerId }
    }
    // The app shows one dialog of a plugin at a time, so the role's comes back.
    task.delay(0.1, () => Dialog.Open(ROLE_DIALOG))
  }

  const saveRole = async () => {
    const feed = input.feed()
    const [called, told] = [roleName.Text().trim(), instructions.Text().trim()]
    if (!feed || saving || !called || !told) return
    saving = true
    changed.Fire()
    const { id, access, starts, model } = draft
    const saved = await act(feed, "saveRole", { ...(id ? { id } : {}), name: called, instructions: told, access, starts, ...(model ? { model } : {}) }, "Role saved", "Could not save the role")
    saving = false
    if (saved) Dialog.Close()
    changed.Fire()
  }

  const roleMenu = async (feed: Feed, role: Role) => {
    const choice = await Menu.OpenAsync({
      anchorKey: `role:${role.id}`,
      align: "end",
      minWidth: 160,
      items: [
        { id: "edit", title: "Edit" },
        { id: "delete", title: "Delete", icon: "trash", danger: true },
      ],
    })
    if (choice === "edit") editRole(role)
    else if (choice === "delete" && (await Dialog.ConfirmAsync({ title: `Delete "${role.name}"?`, body: "Agents already started with it keep it.", confirmLabel: "Delete role", destructive: true })))
      await act(feed, "removeRole", { id: role.id }, `Deleted "${role.name}"`, "Could not delete the role")
  }

  ctx.AddDialog({
    id: ROLE_DIALOG,
    title: "Role",
    render: (view) => {
      changed.Version()
      const ready = !!roleName.Text().trim() && !!instructions.Text().trim()
      return ui.col({ w: "full", gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.text(draft.id ? "Edit role" : "Add role", { size: 15, lineHeight: 20, weight: "medium", color: "text-strong" }),
        ui.field({ key: "role-name", w: "full", editor: roleName, placeholder: "Name", label: "Name" }),
        ui.field({ key: "role-instructions", w: "full", minH: 120, maxH: 240, editor: instructions, multiline: true, placeholder: "How an agent with this role works", label: "Instructions", onSubmit: view.Handler(() => void saveRole()) }),
        ui.col({ w: "full", gap: 6, role: "group", label: "What it may do" }, [
          ui.text("What it may do", { size: 12, lineHeight: 16, color: "text-muted" }),
          ...(Object.keys(ACCESS_WORDS) as Access[]).map((access) =>
            ui.radio({
              key: `role-access:${access}`,
              text: ACCESS_WORDS[access],
              checked: draft.access === access,
              onChange: () => {
                draft.access = access
                changed.Fire()
              },
            }),
          ),
        ]),
        ui.checkbox({
          key: "role-starts",
          text: "May start agents",
          checked: draft.starts,
          onChange: (event) => {
            draft.starts = !!event.checked
            changed.Fire()
          },
        }),
        draft.model || Models.List().length
          ? ui.row({ w: "full", gap: 12, align: "center", justify: "between" }, [
              ui.text("Model", { size: 13, lineHeight: 16, color: "text-strong" }),
              ui.button({ key: "role-model", text: draft.model ? modelName(draft.model) : SAME_MODEL, variant: "neutral", onPress: () => void pickModel() }),
            ])
          : null,
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({ key: "role-cancel", text: "Cancel", variant: "ghost", onPress: () => Dialog.Close() }),
          ui.button({ key: "role-save", text: "Save", variant: "primary", disabled: !ready, loading: saving, onPress: () => void saveRole() }),
        ]),
      ])
    },
  })

  // Standing wishes

  const editWish = (wish?: Wish) => {
    wishDraft = wish ? { id: wish.id, project: wish.project } : { project: false }
    wishText.SetText(wish?.text ?? "")
    Dialog.Open(WISH_DIALOG)
  }

  const saveWish = async () => {
    const feed = input.feed()
    const told = wishText.Text().trim()
    if (!feed || saving || !told || told.length > MAX_WISH_CHARS) return
    saving = true
    changed.Fire()
    const saved = await act(feed, "saveWish", { ...wishDraft, text: told }, "Wish saved", "Could not save the wish")
    saving = false
    if (saved) Dialog.Close()
    changed.Fire()
  }

  const wishMenu = async (feed: Feed, wish: Wish) => {
    const choice = await Menu.OpenAsync({
      anchorKey: `wish:${wish.id}`,
      align: "end",
      minWidth: 160,
      items: [
        { id: "edit", title: "Edit" },
        { id: "delete", title: "Delete", icon: "trash", danger: true },
      ],
    })
    if (choice === "edit") editWish(wish)
    else if (choice === "delete" && (await Dialog.ConfirmAsync({ title: "Delete this wish?", body: wish.text, confirmLabel: "Delete wish", destructive: true })))
      await act(feed, "removeWish", { id: wish.id }, "Wish deleted", "Could not delete the wish")
  }

  // A wish is one line: Enter saves it.
  wishText.KeyPressed.Connect((key) => {
    if (key === "Enter") void saveWish()
  })

  ctx.AddDialog({
    id: WISH_DIALOG,
    title: "Standing wish",
    render: (view) => {
      changed.Version()
      const length = wishText.Text().trim().length
      return ui.col({ w: "full", gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.text(wishDraft.id ? "Edit wish" : "Add wish", { size: 15, lineHeight: 20, weight: "medium", color: "text-strong" }),
        ui.field({ key: "wish-text", w: "full", minH: 72, maxH: 160, editor: wishText, multiline: true, placeholder: "Test it yourself", label: "Wish", keys: ["Enter"], onSubmit: view.Handler(() => void saveWish()) }),
        ui.text(`${length} of ${MAX_WISH_CHARS} characters`, { size: 12, lineHeight: 16, color: length > MAX_WISH_CHARS ? "status-danger" : "text-muted" }),
        ui.checkbox({
          key: "wish-project",
          text: "Only this project",
          checked: wishDraft.project,
          onChange: (event) => {
            wishDraft.project = !!event.checked
            changed.Fire()
          },
        }),
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({ key: "wish-cancel", text: "Cancel", variant: "ghost", onPress: () => Dialog.Close() }),
          ui.button({ key: "wish-save", text: "Save", variant: "primary", disabled: !length || length > MAX_WISH_CHARS, loading: saving, onPress: () => void saveWish() }),
        ]),
      ])
    },
  })

  // Templates

  const edit = (template?: Template) => {
    editing = template
    name.SetText(template?.name ?? "")
    text.SetText(template?.task ?? "")
    Dialog.Open(TEMPLATE_DIALOG)
  }

  const save = async () => {
    const feed = input.feed()
    if (!feed || saving || !name.Text().trim() || !text.Text().trim()) return
    saving = true
    changed.Fire()
    const saved = await act(feed, "saveTemplate", { ...(editing ? { id: editing.id } : {}), name: name.Text().trim(), task: text.Text().trim() }, "Template saved", "Could not save the template")
    saving = false
    if (saved) Dialog.Close()
    changed.Fire()
  }

  const templateMenu = async (feed: Feed, template: Template) => {
    const choice = await Menu.OpenAsync({
      anchorKey: `template:${template.id}`,
      align: "end",
      minWidth: 160,
      items: [
        { id: "edit", title: "Edit" },
        { id: "delete", title: "Delete", icon: "trash", danger: true },
      ],
    })
    if (choice === "edit") edit(template)
    else if (choice === "delete" && (await Dialog.ConfirmAsync({ title: `Delete "${template.name}"?`, confirmLabel: "Delete template", destructive: true })))
      await act(feed, "removeTemplate", { id: template.id }, `Deleted "${template.name}"`, "Could not delete the template")
  }

  ctx.AddDialog({
    id: TEMPLATE_DIALOG,
    title: "Task template",
    render: (view) => {
      changed.Version()
      const ready = !!name.Text().trim() && !!text.Text().trim()
      return ui.col({ w: "full", gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.text(editing ? "Edit template" : "Add template", { size: 15, lineHeight: 20, weight: "medium", color: "text-strong" }),
        ui.field({ key: "template-name", w: "full", editor: name, placeholder: "Name", label: "Name" }),
        ui.field({ key: "template-task", w: "full", minH: 160, editor: text, multiline: true, placeholder: "What the agent should do", label: "Task", onSubmit: view.Handler(() => void save()) }),
        ui.text("Write {{name}} for a part you fill in when you start it.", { size: 12, lineHeight: 16, color: "text-muted" }),
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({ key: "template-cancel", text: "Cancel", variant: "ghost", onPress: () => Dialog.Close() }),
          ui.button({ key: "template-save", text: "Save", variant: "primary", disabled: !ready, loading: saving, onPress: () => void save() }),
        ]),
      ])
    },
  })

  // The page

  const more = (key: string, label: string, run: () => void) => ui.iconButton({ key, icon: "dot-grid", label, variant: "ghost", menuTrigger: true, onPress: run })

  const page: Parameters<typeof ctx.AddSettingsPage>[0] = {
    id: SETTINGS,
    title: "Board",
    description: "Git accounts, notifications, standing wishes, agents, roles, task templates and rules",
    icon: "checklist",
    entries: [
      { id: "accounts", title: "Board accounts", description: "Sign in to git hosts", keywords: "github gitlab gitea forgejo codeberg token login git" },
      { id: "notifications", title: "Board notifications", description: "Tell me about new questions", keywords: "alert question" },
      { id: "wishes", title: "Standing wishes", description: "What every agent is told you want", keywords: "preferences instructions always parallel test" },
      { id: "capacity", title: "Commands at once", description: "How many queued commands run together", keywords: "queue capacity parallel" },
      { id: "agents-max", title: "Agents at once", description: "How many started agents work together", keywords: "agent limit parallel" },
      { id: "roles", title: "Agent roles", description: "Instructions and limits an agent is started with", keywords: "coordinator worker reviewer model" },
      { id: "stuck", title: "Stuck agent warning", description: "How long an agent may be quiet", keywords: "agent minutes" },
      { id: "resume", title: "Resume agents after an error", description: "Continues agents a provider error stopped", keywords: "provider error retry outage usage limit auto continue subagent" },
      { id: "review", title: "Comment on new PRs", description: "Asks a reviewer for a review", keywords: "pull request claude review" },
      { id: "update", title: "Update the board by itself", description: "Loads new versions of the board", keywords: "upgrade restart version" },
      { id: "templates", title: "Task templates", description: "Saved tasks that start an agent", keywords: "agent prompt" },
      { id: "made-with", title: "Say it was made with OpenCode and The Board", description: "A line under what agents write on a git host", keywords: "footer attribution signature pull request issue comment review" },
      { id: "pulls", title: "Pull requests", description: "Review them by itself", keywords: "pull request automatic review merge fix" },
      { id: "asks", title: "Labels and comments", description: "Start work when asked on an issue or pull request", keywords: "label comment /board implement investigate review fix automatic" },
      { id: "rules", title: "Start agents on events", description: "New issues, failing CI and schedules", keywords: "rule trigger automation issue ci cron audit" },
    ],
    render: () => {
      changed.Version()
      const feed = input.feed()
      const now = System.Now()
      if (feed && (feed !== from || now - drawnAt > AWAY_MS)) {
        if (feed !== from) {
          accounts = templates = options = roles = wishes = undefined
          rolesFailed = wishesFailed = ""
          rules.reset()
          pulls.reset()
        }
        from = feed
        task.defer(() => void load(feed))
      }
      drawnAt = now
      const used = usedHere(accounts ?? [])
      const waiting = !feed ? "Open a project to see this" : failed || "Loading"
      return ui.col({ w: "full", gap: 32 }, [
        ui.settingsList({ key: "accounts", title: "Accounts" }, [
          ...(accounts ?? []).map((account) =>
            ui.settingsRow(
              {
                key: `row:${account.id}`,
                id: `account:${account.id}`,
                title: account.login || "Token from the environment",
                description: [
                  account.host,
                  account.http ? "Plain http" : "",
                  account.sshHost ? `SSH ${account.sshHost}` : "",
                  account.refused ? "Token refused" : "",
                  used.has(account.id) ? "Used in this project" : "",
                  account.default ? "Default" : "",
                ]
                  .filter(Boolean)
                  .join(" \u00b7 "),
              },
              more(`account:${account.id}`, `Options for ${account.login || account.host}`, () => void accountMenu(feed!, account)),
            ),
          ),
          ui.settingsRow(
            { key: "row:accounts", id: "accounts", title: accounts?.length === 0 ? "No accounts yet" : "Add account", description: accounts ? "Sign in to a git host to work with its pull requests" : waiting },
            ui.button({ key: "add-account", text: "Add account", variant: "neutral", disabled: !accounts, onPress: () => void addAccount(feed!) }),
          ),
        ]),
        ui.settingsList({ key: "notifications", title: "Notifications" }, [
          ui.settingsRow(
            { key: "row:notifications", id: "notifications", title: "New questions", description: "Notify me when an agent asks something or the board merges a PR" },
            ui.switch({ key: "notify", label: "New questions", checked: input.notify.Get(), onChange: (event) => {
              input.notify.Set(!!event.checked)
              changed.Fire()
            } }),
          ),
        ]),
        wishes || wishesFailed
          ? ui.settingsList({ key: "wishes", title: "Standing wishes" }, [
              ...(wishes ?? []).map((wish) =>
                ui.settingsRow(
                  { key: `row:${wish.id}`, id: `wish:${wish.id}`, title: wish.text, description: wish.project ? "This project" : "Every project" },
                  more(`wish:${wish.id}`, `Options for ${shorten(wish.text, 60)}`, () => void wishMenu(feed!, wish)),
                ),
              ),
              ui.settingsRow(
                { key: "row:wishes", id: "wishes", title: "Add wish", description: wishesFailed || `Every agent is told these. Up to ${MAX_WISHES} for every project and ${MAX_PROJECT_WISHES} for this one.` },
                ui.button({ key: "add-wish", text: "Add wish", variant: "neutral", disabled: !wishes, onPress: () => editWish() }),
              ),
            ])
          : null,
        options
          ? ui.settingsList({ key: "agents", title: "Agents" }, [
              options.maxAgents === undefined
                ? null
                : ui.settingsRow(
                    { key: "row:agents-max", id: "agents-max", title: "Agents at once", description: "Agents started by agents, at work in one project" },
                    numbers("agents-max", "Agents at once", Array.from({ length: 20 }, (_, index) => index + 1), options.maxAgents, String, (maxAgents) => set(feed!, { maxAgents })),
                  ),
              ui.settingsRow(
                { key: "row:stuck", id: "stuck", title: "Stuck agent warning", description: "How long an agent with unfinished work may be quiet" },
                numbers("stuck", "Stuck agent warning", [5, 10, 15, 30, 60, 120], options.stuckMinutes, (n) => `${n} min`, (stuckMinutes) => set(feed!, { stuckMinutes })),
              ),
              options.autoResume === undefined
                ? null
                : ui.settingsRow(
                    { key: "row:resume", id: "resume", title: "Resume agents after an error", description: "After a passing provider error or a usage limit, continues the agents and subagents it stopped once the provider answers" },
                    ui.switch({ key: "resume", label: "Resume agents after an error", checked: options.autoResume, onChange: (event) => void set(feed!, { autoResume: !!event.checked }) }),
                  ),
            ])
          : null,
        options
          ? ui.settingsList({ key: "queue", title: "Command queue" }, [
              ui.settingsRow(
                { key: "row:capacity", id: "capacity", title: "Commands at once", description: `A heavy command counts as ${options.heavyCost}` },
                numbers("capacity", "Commands at once", [1, 2, 3, 4, 5, 6, 8, 10, 12], options.capacity, String, (capacity) => set(feed!, { capacity })),
              ),
            ])
          : null,
        options
          ? ui.settingsList({ key: "host", title: "On the git host" }, [
              ui.settingsRow(
                { key: "row:review", id: "review", title: "Comment on new PRs", description: options.reviewRequest || "None" },
                ui.button({ key: "review", text: "Edit", label: "Edit the comment on new PRs", variant: "neutral", onPress: () => void editReview(feed!, options!.reviewRequest) }),
              ),
              options.madeWith === undefined
                ? null
                : ui.settingsRow(
                    { key: "row:made-with", id: "made-with", title: "Say it was made with OpenCode and The Board", description: "A line under what agents write on a git host" },
                    ui.switch({ key: "made-with", label: "Say it was made with OpenCode and The Board", checked: options.madeWith, onChange: () => set(feed!, { madeWith: !options!.madeWith }) }),
                  ),
            ])
          : null,
        options?.autoUpdate !== undefined
          ? ui.settingsList({ key: "updates", title: "Updates" }, [
                  ui.settingsRow(
                    { key: "row:update", id: "update", title: "Update the board by itself", description: "Loads a new version once its checks pass and no agent has been in a turn for 20 seconds, then restarts OpenCode" },
                    ui.switch({ key: "update", label: "Update the board by itself", checked: options.autoUpdate, onChange: (event) => void set(feed!, { autoUpdate: !!event.checked }) }),
                  ),
            ])
          : null,
        roles || rolesFailed
          ? ui.settingsList({ key: "roles", title: "Roles" }, [
              ...(roles ?? []).map((role) =>
                ui.settingsRow(
                  { key: `row:${role.id}`, id: `role:${role.id}`, title: role.name, description: dots(ACCESS_WORDS[role.access], role.starts && "May start agents", role.model && modelName(role.model)) },
                  role.builtin
                    ? ui.switch({
                        key: `role:${role.id}`,
                        label: `Show ${role.name}`,
                        checked: !role.hidden,
                        onChange: () => void act(feed!, "hideRole", { id: role.id, hidden: !role.hidden }, role.hidden ? "Role shown" : "Role hidden", "Could not change the role"),
                      })
                    : more(`role:${role.id}`, `Options for ${role.name}`, () => void roleMenu(feed!, role)),
                ),
              ),
              ui.settingsRow(
                { key: "row:roles", id: "roles", title: "Add role", description: rolesFailed || "Instructions and limits an agent is started with" },
                ui.button({ key: "add-role", text: "Add role", variant: "neutral", disabled: !roles, onPress: () => editRole() }),
              ),
            ])
          : null,
        ui.settingsList({ key: "templates", title: "Task templates" }, [
          ...(templates ?? []).map((template) =>
            ui.settingsRow(
              { key: `row:${template.id}`, id: `template:${template.id}`, title: template.name, description: shorten(template.task) },
              template.builtin
                ? ui.switch({
                    key: `template:${template.id}`,
                    label: `Show ${template.name}`,
                    checked: !template.hidden,
                    onChange: () => void act(feed!, "hideTemplate", { id: template.id, hidden: !template.hidden }, template.hidden ? "Template shown" : "Template hidden", "Could not change the template"),
                  })
                : more(`template:${template.id}`, `Options for ${template.name}`, () => void templateMenu(feed!, template)),
            ),
          ),
          ui.settingsRow(
            { key: "row:templates", id: "templates", title: "Add template", description: templates ? "A saved task that starts an agent" : waiting },
            ui.button({ key: "add-template", text: "Add template", variant: "neutral", disabled: !templates, onPress: () => edit() }),
          ),
        ]),
        pulls.section(feed),
        rules.asks(feed),
        rules.section(feed),
      ])
    },
  }
  ctx.AddSettingsPage(page)

  return { draw: (view: View) => page.render(view, {}), version: () => changed.Version() }
}
