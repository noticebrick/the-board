/**
 * Asks the server for the board of a folder, which loads the plugin there. The first request for a folder can be answered before
 * its plugins are loaded, so it is asked until the board answers. Resolves to "ok", or to the last answer.
 */
export async function loadFolder(server: { url: string; password?: string }, directory: string, { attempts = 30, waitMs = 1000 } = {}) {
  let answer = ""
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(`${server.url.replace(/\/+$/, "")}/api/rpc/the-board/list`, {
        method: "POST",
        headers: {
          ...(server.password ? { authorization: `Basic ${Buffer.from(`opencode:${server.password}`).toString("base64")}` } : {}),
          "content-type": "application/json",
          "x-opencode-directory": /^[\x20-\x7e]*$/.test(directory) ? directory : encodeURIComponent(directory),
        },
        body: JSON.stringify({ input: {} }),
        signal: AbortSignal.timeout(30_000),
      })
      if (response.ok) return "ok"
      answer = `${response.status} ${(await response.text()).slice(0, 300)}`
    } catch (error) {
      answer = String(error)
    }
    await new Promise((resolve) => setTimeout(resolve, waitMs))
  }
  return answer
}
