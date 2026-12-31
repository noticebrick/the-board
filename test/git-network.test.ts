import { describe, expect, test } from "bun:test"
import { gitOutput, timeLimit } from "../src/copies.ts"
import { repository } from "./repository.ts"

describe("git that talks to a host", () => {
  test("ends with an error instead of asking for a password", async () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("", { status: 401, headers: { "www-authenticate": 'Basic realm="git"' } }) })
    try {
      const fetch = gitOutput(repository(), ["-c", "credential.helper=", "fetch", `http://127.0.0.1:${server.port}/app.git`], { env: { GIT_ASKPASS: "", SSH_ASKPASS: "" } })
      await expect(fetch).rejects.toThrow("terminal prompts disabled")
    } finally {
      server.stop(true)
    }
  })

  test("ends when the host stops answering", async () => {
    const fetch = gitOutput(repository(), ["fetch", "ssh://host.invalid/app.git"], { env: { GIT_SSH_COMMAND: "sleep 20;" }, timeoutMs: 1000 })
    await expect(fetch).rejects.toThrow("git fetch failed: no answer in 1 seconds")
  })

  test("has a time limit, which local commands do without", () => {
    expect([["fetch", "origin"], ["push", "origin"], ["-c", "a=b", "ls-remote"], ["diff", "HEAD"]].map(timeLimit)).toEqual([120_000, 120_000, 120_000, undefined])
  })
})
