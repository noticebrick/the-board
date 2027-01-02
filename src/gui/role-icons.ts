import { markOf } from "../role-marks.js"

/** The icon of each built-in role. A role the human made has the last one. */
const ICONS: Record<string, IconName> = { Coordinator: "outline-steer", Worker: "code", Reviewer: "eye", Investigator: "magnifying-glass", Challenger: "shield" }
const OWN: IconName = "graduation-cap"

export const roleIcon = (role: string): IconName => (Object.hasOwn(ICONS, role) ? ICONS[role]! : OWN)

/** The built-in role a session's title shows with its symbol. */
const roleOfTitle = (title: string | undefined) => Object.keys(ICONS).find((role) => title?.startsWith(`${markOf(role)} `))

/** Names the role of each agent on its session in the app's lists, where a title holds no icon. */
export function createRoleBadges(Sessions: SessionsService) {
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
