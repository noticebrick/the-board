/** The icon of each built-in role. A role the human made has the last one. */
const ICONS: Record<string, IconName> = { Coordinator: "outline-steer", Worker: "code", Reviewer: "eye", Investigator: "magnifying-glass", Challenger: "shield" }
const OWN: IconName = "graduation-cap"

export const roleIcon = (role: string): IconName => (Object.hasOwn(ICONS, role) ? ICONS[role]! : OWN)
