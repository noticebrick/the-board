// Shows the board's notifications on Android, where a page cannot (see src/web/notify.ts). It has no fetch handler, so every request
// goes to the network as before, and its scope is the board's own path. Written by hand, not built.
self.addEventListener("install", () => self.skipWaiting())

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const question = event.notification.data
  const scope = self.registration.scope
  event.waitUntil(
    (async () => {
      const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
      const page = pages.find((client) => client.url.startsWith(scope))
      if (page) {
        page.postMessage({ type: "the-board.question", question })
        return page.focus()
      }
      const values = new URLSearchParams({ question: question.id })
      if (question.directory) values.set("directory", question.directory)
      return self.clients.openWindow(`${scope}#${values}`)
    })(),
  )
})
