import { describe, expect, test } from "bun:test"
import { pageAddress } from "../src/web/page-address.js"

const link = "?server=https://elsewhere.example&password=secret&sample=1&directory=%2Frepo"

describe("the board page's address", () => {
  test("a link to the served board chooses the project and nothing about the server", () => {
    expect(pageAddress("/api/board/", link)).toEqual({ sample: false, server: null, password: "", directory: "/repo" })
  })

  test("the development page takes a server, a password and sample data from it", () => {
    expect(pageAddress(undefined, link)).toEqual({ sample: true, server: "https://elsewhere.example", password: "secret", directory: "/repo" })
  })
})
