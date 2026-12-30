import { expect, test } from "bun:test"
import { emptySnapshot } from "../src/board.ts"
import { setup } from "../src/gui/app.ts"
import { byKey, fakeHost } from "./gui-host.ts"

const KEY = "agent-row:ses_cleo"

async function open() {
  const host = fakeHost()
  host.server.boards.set("/app", { ...emptySnapshot, agents: [{ sessionID: "ses_cleo", name: "Cleo", busy: true, running: 0, lastActive: null, tasks: [], prs: [] }] } as any)
  host.values.set("tab", "agents")
  host.start(setup)
  host.draw()
  await host.pass(1000)
  return { host, row: () => byKey(host.draw(), KEY)!.props }
}

test("a menu opens where the mouse pressed the row", async () => {
  const { host, row } = await open()
  // A finger scrolls the list as long as no mouse was seen.
  expect(row().onDrag).toBeUndefined()
  row().onHover({ kind: "hover", entered: true })
  row().onDrag({ kind: "drag", phase: "down", x: 120, y: 9 })
  expect(byKey(host.draw(), `spot:${KEY}:120,9`)!.props.pin).toEqual({ left: 120, top: 9 })
  row().onPress({ kind: "press" })
  await host.pass(100)
  expect(host.done.menus.at(-1)).toMatchObject({ anchorKey: `spot:${KEY}:120,9`, align: "start" })
})

test("with the keyboard or a finger it opens at the start of the row", async () => {
  const { host, row } = await open()
  row().onPress({ kind: "press" })
  await host.pass(100)
  expect(host.done.menus.at(-1)).toMatchObject({ anchorKey: KEY, align: "start" })
  row().onHover({ kind: "hover", entered: true })
  row().onDrag({ kind: "drag", phase: "down", x: 120, y: 9 })
  await host.pass(5000)
  row().onPress({ kind: "press" })
  await host.pass(100)
  expect(host.done.menus.at(-1).anchorKey).toBe(KEY)
})

test("a right click opens it at the pointer", async () => {
  const { host, row } = await open()
  row().onContextMenu({ x: 900, y: 415 })
  await host.pass(100)
  expect(host.done.menus.at(-1)).toMatchObject({ x: 900, y: 415 })
  expect(host.done.menus.at(-1).anchorKey).toBeUndefined()
})
