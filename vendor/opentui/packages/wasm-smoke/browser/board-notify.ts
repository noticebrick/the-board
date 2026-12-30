import type { NotifyEnv } from "../../../../../src/web/notify.ts"
import type { OpenedQuestion } from "../../../../../src/view/host.ts"

/** A registration with a running worker, which showing a notification needs. */
async function activeWorker(url: string, scope: string) {
  const registration = await navigator.serviceWorker.register(url, { scope })
  const worker = registration.active ?? registration.waiting ?? registration.installing
  if (worker && worker.state !== "activated")
    await new Promise<void>((resolve, reject) => {
      worker.addEventListener("statechange", () => {
        if (worker.state === "activated") resolve()
        else if (worker.state === "redundant") reject(new Error("The service worker did not start"))
      })
    })
  return registration
}

/**
 * The browser's side. `base` is the path the board plugin serves the page under. Android's browsers show a notification only through a
 * service worker, so one is registered there, for `base` alone and without a fetch handler: OpenCode's own worker keeps everything else.
 */
export function browserNotifyEnv(base: string | undefined, onWorkerOpened: (question: OpenedQuestion) => void): NotifyEnv {
  const api = () => (globalThis as { Notification?: typeof Notification }).Notification
  navigator.serviceWorker?.addEventListener("message", (event) => {
    if (event.data?.type === "the-board.question") onWorkerOpened(event.data.question)
  })
  return {
    secure: globalThis.isSecureContext,
    permission: () => api()?.permission,
    requestPermission: async () => api()?.requestPermission(),
    storage: localStorage,
    focused: () => document.visibilityState === "visible" && document.hasFocus(),
    exclusive: async (run) => (navigator.locks ? await navigator.locks.request("the-board.notify", async () => run()) : run()),
    async show(note, opened) {
      const options = { body: note.body, tag: note.tag }
      try {
        const notification = new (api()!)(note.title, options)
        notification.onclick = () => {
          window.focus()
          notification.close()
          opened()
        }
      } catch (error) {
        if (!base || !navigator.serviceWorker) throw error
        const registration = await activeWorker(`${base}sw.js`, base)
        await registration.showNotification(note.title, { ...options, data: note.question })
      }
    },
    onChange(listener) {
      window.addEventListener("storage", listener)
      window.addEventListener("focus", listener)
      return () => {
        window.removeEventListener("storage", listener)
        window.removeEventListener("focus", listener)
      }
    },
  }
}
