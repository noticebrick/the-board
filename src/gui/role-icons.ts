import { markOf } from "../role-marks.js"

/** The icon of each built-in role. A role the human made has the last one. */
const ICONS: Record<string, IconName> = { Coordinator: "branch-out", Worker: "code", Reviewer: "eye", Investigator: "magnifying-glass", Challenger: "shield" }
const OWN: IconName = "graduation-cap"

export const roleIcon = (role: string): IconName => (Object.hasOwn(ICONS, role) ? ICONS[role]! : OWN)

/** The built-in role a session's title shows with its symbol. */
export const roleOfTitle = (title: string | undefined) => Object.keys(ICONS).find((role) => title?.startsWith(`${markOf(role)} `))

/** Names the role of each agent on its session. The app shows these badges in its Sidebar layout only. */
export function createRoleBadges(Sessions: Pick<SessionsService, "List" | "SetOwner">) {
  const given = new Map<string, string>()
  return () => {
    // An older OpenCode has no badges.
    if (typeof Sessions.SetOwner !== "function") return
    for (const session of Sessions.List()) {
      const role = roleOfTitle(session.title)
      if (given.get(session.id) === role) continue
      try {
        Sessions.SetOwner(session.id, role ? { badge: role, icon: roleIcon(role) } : undefined)
      } catch {
        // The list is then as it is without badges.
      }
      if (role) given.set(session.id, role)
      else given.delete(session.id)
    }
  }
}

/** The role of the open session, with its icon, in the session's header. */
export function addRoleHeader(ctx: WindowContext, ui: UiLibrary) {
  // An older OpenCode has no slots.
  if (typeof ctx.AddSlot !== "function") return undefined
  const Sessions = ctx.GetService("Sessions")
  return ctx.AddSlot({
    id: "role",
    at: "session.header",
    render: (_view, props) => {
      const role = props.sessionId ? roleOfTitle(Sessions.Get(props.sessionId, props.server)?.title) : undefined
      if (!role) return null
      const icon = ui.icon(roleIcon(role), { size: 16, color: role === "Coordinator" ? "accent" : "icon-base" })
      return ui.row({ gap: 6, align: "center", help: role }, props.compact ? [icon] : [icon, ui.text(role, { size: 13, color: "text-weak" })])
    },
  })
}
