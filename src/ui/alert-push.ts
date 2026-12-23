import { apiUrl } from '../shared/hosts.ts'
import {
  type AlertRule,
  type AlertSync,
  isAlertRule,
  isAlertSync,
  maxRemoteRules,
  maxRemoteSales,
} from '../shared/alert.ts'

const key = 'wyklo:alert-device'
const script = '/alert-worker.js'
const unavailable = 'Background alerts are unavailable on this server.'
const denied = 'Allow notifications in your browser settings to use background alerts.'
const expired = 'Turn on background alerts again to reconnect this browser.'
const failed = 'Could not reach the alert service. Try again.'
export class PushReset extends Error {}
export class PushConflict extends Error {}
export class PilotFull extends Error {}

function applicationKey() {
  const encoded = document.querySelector<HTMLMetaElement>('meta[name="wyklo-alerts-key"]')?.content
  if (!encoded || !/^[\w-]{87}$/.test(encoded)) return
  const bytes = Uint8Array.from(atob(encoded.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
    c.charCodeAt(0),
  )
  return bytes[0] === 4 ? bytes : undefined
}

export function pushSupport() {
  if (typeof document === 'undefined' || !applicationKey()) return unavailable
  if (
    !globalThis.isSecureContext ||
    !navigator.serviceWorker ||
    typeof PushManager === 'undefined' ||
    typeof globalThis.Notification?.requestPermission !== 'function'
  )
    return 'Use a browser with push support. On iPhone or iPad, add Wyklo to your Home Screen.'
  return Notification.permission === 'denied' ? denied : ''
}

// Never replace a lost or revoked credential during background reconciliation.
// Only a fresh opt-in may create another remote device.
function device(create = false) {
  try {
    const token = localStorage.getItem(key)
    if (token && /^[\w-]{42}[AEIMQUYcgkosw048]$/.test(token)) return token
    if (!create) return
    const bytes = crypto.getRandomValues(new Uint8Array(32))
    const value = btoa(String.fromCharCode(...bytes))
      .slice(0, 43)
      .replaceAll('+', '-')
      .replaceAll('/', '_')
    localStorage.setItem(key, value)
    if (localStorage.getItem(key) === value) return value
  } catch {
    // Storage exceptions can include platform details.
  }
  throw Error('Enable site storage to manage background alerts.')
}

function exclusive(task: () => Promise<void>) {
  return navigator.locks ? navigator.locks.request(key, task) : task()
}

export async function enablePush() {
  const reason = pushSupport()
  if (reason) throw Error(reason)
  if (navigator.userActivation?.isActive === false) throw Error('Tap to enable notifications.')
  // Ask in the original button gesture, before registration, locks or network I/O.
  if (Notification.permission !== 'granted') {
    let result: NotificationPermission
    try {
      result = await Notification.requestPermission()
    } catch {
      throw Error('Could not request notifications. Check browser permissions.')
    }
    if (result !== 'granted')
      throw Error(result === 'denied' ? denied : 'Notifications were not enabled.')
  }
  await exclusive(async () => {
    const applicationServerKey = applicationKey()
    if (!applicationServerKey) throw Error(unavailable)
    const existing = device()
    const token = existing ?? device(true)
    let timer: number | undefined
    try {
      await navigator.serviceWorker.register(script, { scope: '/', updateViaCache: 'none' })
      // ready never rejects, even after a failed installation.
      const registration = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(reject, 15000)
        }),
      ])
      if (registration.active?.scriptURL !== new URL(script, location.origin).href) throw Error()
      await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
    } catch {
      if (!existing && device() === token) localStorage.removeItem(key)
      throw Error('Could not register this browser for notifications. Try again.')
    } finally {
      clearTimeout(timer)
    }
  })
}

async function subscription() {
  const registration = await navigator.serviceWorker?.getRegistration('/')
  if (registration?.active?.scriptURL !== new URL(script, location.origin).href) return
  return registration.pushManager.getSubscription()
}

async function channel() {
  const current = await subscription()
  const expected = applicationKey()
  const publicKey = current?.options?.applicationServerKey
  const { endpoint, keys } = current?.toJSON() ?? {}
  if (
    !endpoint ||
    !keys?.p256dh ||
    !keys.auth ||
    !expected ||
    (current?.expirationTime != null && current.expirationTime <= Date.now()) ||
    (publicKey &&
      (publicKey.byteLength !== expected.length ||
        new Uint8Array(publicKey).some((v, i) => v !== expected[i])))
  )
    return
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }
}

async function post(
  token: string,
  body: { op: 'sync' | 'remove'; [name: string]: unknown },
): Promise<unknown> {
  const res = await fetch(apiUrl('/api/alerts'), {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    // Keep the Origin header for server validation without leaking chart URLs.
    referrerPolicy: 'origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify(body),
  }).catch(() => undefined)
  if (res?.status === 409) throw new PushConflict('Alerts changed in another tab. Try again.')
  if (res?.status === 410) {
    if (body.op === 'remove') return { ok: true }
    throw new PushReset(expired)
  }
  if (res?.status === 429 && res.headers.get('retry-after') === '300')
    throw new PilotFull(
      'Background alerts are at capacity. Keep this tab visible. Retrying in five minutes.',
    )
  if (res?.status === 429) throw Error('Too many alert updates. Try again shortly.')
  if (!res?.ok) throw Error(failed)
  return res.json().catch(() => undefined)
}

export async function syncPush(revision: number, rules: AlertRule[]): Promise<AlertSync> {
  const reason = pushSupport()
  if (reason || Notification.permission !== 'granted') throw new PushReset(reason || expired)
  const token = device()
  if (!token) throw new PushReset(expired)
  if (
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    rules.length > maxRemoteRules ||
    !rules.every(isAlertRule) ||
    new Set(rules.map((r) => r.id)).size !== rules.length ||
    new Set(rules.filter((r) => r.amount).map((r) => r.s + ':' + r.amount)).size > maxRemoteSales
  )
    throw Error('Check your alerts before syncing.')
  const snapshot = rules.map(({ id, s, target, above, waiting, amount }) => ({
    id,
    s,
    target,
    above,
    waiting,
    amount,
  }))
  const push = await channel().catch(() => {
    throw Error('Could not check browser notifications. Try again.')
  })
  if (device() !== token) throw new PushConflict('Background alerts changed in another tab.')
  if (!push || Notification.permission !== 'granted') throw new PushReset(expired)
  const result = await post(token, {
    op: 'sync',
    revision,
    rules: snapshot,
    subscription: push,
  })
  if (device() !== token) throw new PushConflict('Background alerts changed in another tab.')
  if (!isAlertSync(result) || result.revision < revision) throw Error(failed)
  return result
}

async function removeDevice() {
  const token = device()
  if (!token) return
  const data = await post(token, { op: 'remove' })
  if (!data || typeof data !== 'object' || !('ok' in data) || data.ok !== true) throw Error(failed)
  if (device() === token) localStorage.removeItem(key)
}

export function disablePush() {
  // Even with permission revoked, stop monitoring on the server. Keep the
  // credential until the removal is confirmed so an offline opt-out can retry.
  return exclusive(async () => {
    const [remote, browser] = await Promise.allSettled([
      removeDevice(),
      subscription().then((sub) => sub?.unsubscribe()),
    ])
    if (remote.status === 'rejected') throw Error('Could not confirm removal. Reconnect and try again.')
    if (browser.status === 'rejected')
      throw Error('Monitoring stopped. Retry to disconnect browser notifications.')
  })
}

export function onPush(callback: (clicked: boolean) => void) {
  navigator.serviceWorker?.addEventListener('message', ({ data, source }) => {
    if (
      (data === 'wyklo:alert-sync' || data === 'wyklo:alert-click') &&
      source &&
      'scriptURL' in source &&
      source.scriptURL === new URL(script, location.origin).href
    )
      callback(data === 'wyklo:alert-click')
  })
}
