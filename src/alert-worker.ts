/// <reference lib="webworker" />
import { isTicker } from './market/assets.ts'
import { maxRemoteRules } from './shared/alert.ts'
import { isPositive, isUuid } from './shared/checks.ts'
import { price } from './shared/format.ts'
import { isAppPath } from './shared/hosts.ts'

declare const self: ServiceWorkerGlobalScope

// A notification can appear on a locked screen. Never display a sale's size or
// value, a wallet, a link or server-provided text, even on malformed pushes.
function notification(data: PushMessageData | null): NotificationOptions {
  const icon = '/wyklo-192.png'
  try {
    const { id, s, sale, above, target, at, count } = data?.json() ?? {}
    if (isUuid(id) && Number.isSafeInteger(at) && at > 0) {
      if (Number.isSafeInteger(count) && count >= 2 && count <= maxRemoteRules)
        return { icon, tag: 'wyklo-' + id, body: count + ' alerts reached their targets.' }
      if (isTicker(s) && sale === true)
        return { icon, tag: 'wyklo-' + id, body: s + ' sale reached your target.' }
      if (isTicker(s) && typeof above === 'boolean' && isPositive(target))
        return {
          icon,
          tag: 'wyklo-' + id,
          body: s + (above ? ' rose to ' : ' fell to ') + price(s, target),
        }
    }
  } catch {
    // A push must still produce a user-visible notification.
  }
  return { icon, body: 'Open Wyklo to check your alerts.' }
}

async function updateWindows(clicked: boolean) {
  // First-time subscribers may still be on an uncontrolled page.
  const windows = await self.clients
    .matchAll({ type: 'window', includeUncontrolled: true })
    .catch(() => [])
  for (const client of windows) {
    const url = new URL(client.url)
    if (url.origin !== self.location.origin || !isAppPath(url.pathname)) continue
    try {
      client.postMessage(clicked ? 'wyklo:alert-click' : 'wyklo:alert-sync')
      if (clicked) {
        await client.focus()
        return
      }
    } catch {
      // The tab may have closed since matchAll.
    }
  }
  if (clicked) await self.clients.openWindow('/app?alerts=1')
}

self.addEventListener('push', (event) => {
  event.waitUntil(
    Promise.all([
      self.registration.showNotification('Wyklo alert', notification(event.data)),
      updateWindows(false),
    ]),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(updateWindows(true))
})
