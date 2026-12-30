/** Where a menu opens: beside the row with this key, or at a point of the window. */
export type MenuPlace = string | { x: number; y: number }

/** The last press on a row that opens a menu, by its place inside the row. */
export type Spot = { key: string; x: number; y: number }

/** The key of the mark the app hangs the menu on. It has the place in it, because the app keeps the first place it saw of a key. */
export const spotKey = ({ key, x, y }: Spot) => `spot:${key}:${x},${y}`

/** A press and the menu it opens are this close together. A later menu was opened with the keyboard. */
const FRESH_MS = 1000
/** The app has drawn the mark by then. */
const DRAWN_SEC = 0.05

/**
 * Opens menus where the row was pressed. The app tells the place of a right click, but of a press only the start of a drag does, inside
 * the row. So the row draws a mark there, and the menu hangs on that. A row that can be dragged does not scroll under a finger, so rows
 * ask for it only once a mouse was seen (`mouse`).
 */
export function createMenus(input: { open: (spec: MenuOpenSpec) => Promise<string | null | undefined>; now: () => number; narrow: () => boolean; redraw: () => void }) {
  let hovered = false
  let last: (Spot & { at: number }) | undefined
  return {
    mouse: () => hovered && !input.narrow(),
    spot: (): Spot | undefined => last,
    hover() {
      if (hovered) return
      hovered = true
      input.redraw()
    },
    down(spot: Spot) {
      last = { ...spot, at: input.now() }
      input.redraw()
    },
    async open(place: MenuPlace, spec: Pick<MenuOpenSpec, "items" | "minWidth">) {
      if (typeof place !== "string") return input.open({ ...spec, ...place })
      const spot = last?.key === place && input.now() - last.at < FRESH_MS ? last : undefined
      if (!spot) return input.open({ ...spec, anchorKey: place, align: "start" })
      await task.wait(DRAWN_SEC)
      return input.open({ ...spec, anchorKey: spotKey(spot), align: "start" })
    },
  }
}

export type Menus = ReturnType<typeof createMenus>
