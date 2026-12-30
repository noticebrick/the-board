import { createSignal } from "solid-js"
import type { Spend } from "../usage.js"
import type { BoardApi } from "./host.js"

/** What the project's agents used, asked for at most every few seconds however often the board reloads. */
export function createSpend(api: BoardApi) {
  const [spend, setSpend] = createSignal<Spend>()
  let held: string | undefined
  let asked = 0
  let turn = 0
  const load = () => {
    if (!api.spend || Date.now() - asked < 5000) return
    asked = Date.now()
    const ticket = ++turn
    void api
      .spend({ have: held })
      .then((answer) => {
        if (ticket !== turn || !answer.data) return
        held = answer.hash
        setSpend(answer.data)
      })
      // A server without usage, or one that cannot be reached: the board shows what it had.
      .catch(() => undefined)
  }
  /** The board shows another project. */
  const reset = () => {
    setSpend(undefined)
    held = undefined
    asked = 0
    turn++
  }
  return { spend, load, reset }
}
