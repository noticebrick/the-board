// The human's standing wishes: short lines every agent is told. Apart from the store, which the panel cannot load.

export type Wish = {
  id: string
  text: string
  /** True when it is for this project only. */
  project: boolean
}

// Every agent reads them with every request, so there is little room.
export const MAX_WISHES = 10
export const MAX_PROJECT_WISHES = 5
export const MAX_WISH_CHARS = 200

/** A wish as it is kept: one line, without what would hide or reorder it on screen. */
export function cleanWish(text: string) {
  const line = text.replace(/[\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "").replace(/\p{Cc}+|\s+/gu, " ").trim()
  if (!line) throw new Error("The wish is empty.")
  if (line.length > MAX_WISH_CHARS) throw new Error(`The wish is ${line.length} characters; the limit is ${MAX_WISH_CHARS}.`)
  return line
}

/** What an agent reads with every request, or undefined without wishes. */
export const wishText = (wishes: Wish[]) =>
  wishes.length
    ? [
        "# The human's standing wishes",
        "The human set these for every agent. Follow them unless what the human asks now, or your role's limits, say otherwise.",
        wishes.map((wish) => `- ${wish.text}`).join("\n"),
      ].join("\n\n")
    : undefined

// The answers to an agent's proposal that add it.
export const WISH_HERE = "Add for this project"
export const WISH_EVERYWHERE = "Add for every project"
export const WISH_OPTIONS = [
  { label: WISH_HERE, description: "Every agent of this project is told it", recommended: true },
  { label: WISH_EVERYWHERE, description: "Every agent of every project is told it" },
  { label: "No" },
]
