/** The symbol of each built-in role. A role the human made has the last one. */
const MARKS: Record<string, string> = { Coordinator: "◆", Worker: "■", Reviewer: "◎", Investigator: "△", Challenger: "✕" }
const OWN = "○"

/** An agent's name as the human sees it, with the symbol of its role in front. Agents are addressed by the name alone. */
export const markedName = (name: string, role?: string) => (role ? `${(Object.hasOwn(MARKS, role) && MARKS[role]) || OWN} ${name}` : name)
