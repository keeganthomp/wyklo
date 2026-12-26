import { errorText } from '../shared/format.ts'
import { type AlertStore, capacity } from './alert-book.ts'
import {
  disablePush,
  enablePush,
  syncPush,
  ServiceFull,
  PushReset,
  PushConflict,
  onPush,
} from './alert-push.ts'

// Device consent is independent of wallets and rooms. A pending opt-out is
// durable so a network failure cannot silently re-enable uploads on reload.
export function monitor(store: AlertStore, draw: () => void, onClick?: () => void) {
  let message = ''
  let busy = false
  let requesting = false
  let next: ReturnType<typeof setTimeout> | undefined
  let retryAfter = 0
  let failures = 0
  let urgent = false
  const queued = () =>
    store.book.push === 'removing' ||
    (store.book.push === 'on' && store.book.synced !== store.book.revision)

  function schedule(now = false) {
    clearTimeout(next)
    if (now) urgent = true
    if (busy || requesting || store.book.push === 'off') return
    if (document.hidden && !queued() && !urgent) return
    const wait = queued() || urgent ? 50 : 60000
    next = setTimeout(run, Math.max(wait, retryAfter - Date.now()))
  }
  const stop = () =>
    store.update((b) => {
      if (b.push !== 'on') return false
      b.push = 'removing'
      return true
    })
  async function send() {
    await store.reload()
    const { push, revision, active } = store.book
    if (store.error || push === 'off') return
    if (push === 'removing') {
      await disablePush()
      await store.update((b) => {
        if (b.push !== 'removing') return false
        b.push = 'off'
        b.synced = b.expiresAt = b.checkedAt = 0
        return true
      })
      return
    }
    try {
      const result = await syncPush(revision, active)
      await store.merge(result)
    } catch (error) {
      if (error instanceof PushReset) await stop()
      if (error instanceof PushConflict)
        await store.update((b) => b.push === 'on' && b.revision === revision)
      throw error
    }
  }
  async function run() {
    if (busy || requesting || store.book.push === 'off') return
    busy = true
    const immediate = urgent
    urgent = false
    try {
      // A tab holding this lock also reconciles changes made in its siblings.
      await navigator.locks.request('wyklo:alert-sync', { ifAvailable: true }, async (lock) => {
        if (!lock) {
          urgent ||= immediate
          retryAfter = Date.now() + 3000
          return
        }
        await send()
        if (store.error) throw Error(store.error)
        message = ''
        retryAfter = failures = 0
      })
    } catch (error) {
      if (immediate && failures < 2) urgent = true
      message = errorText(error, 'Could not update your alerts. Trying again.')
      const delay =
        error instanceof PushReset
          ? 100
          : error instanceof ServiceFull
            ? 300000
            : Math.min(300000, 5000 * 2 ** failures++)
      retryAfter = Date.now() + delay
    } finally {
      busy = false
      draw()
      schedule()
    }
  }
  async function toggle() {
    if (requesting) return
    requesting = true
    message = ''
    retryAfter = failures = 0
    draw()
    try {
      if (store.book.push === 'off') {
        const issue = capacity(store.book.active)
        if (issue || store.error) throw Error(issue || store.error)
        await enablePush()
        const enabled = await store.update((b) => {
          if (b.push !== 'off' || capacity(b.active)) return false
          b.push = 'on'
          return true
        })
        if (!enabled && store.book.push === 'off') {
          await disablePush()
          throw Error(store.error || 'Check your alert limits and try again.')
        }
      } else if (store.book.push === 'on') await stop()
    } catch (error) {
      message = errorText(error, 'Check your notification settings.')
    } finally {
      requesting = false
      draw()
      schedule(true)
    }
  }
  onPush((clicked) => {
    schedule(true)
    if (clicked) onClick?.()
  })
  window.addEventListener('online', () => {
    retryAfter = 0
    schedule(true)
  })
  document.addEventListener('visibilitychange', () => schedule(!document.hidden))
  return {
    toggle,
    schedule,
    status: () => ({ message, requesting }),
    changed: () => {
      if (queued()) schedule()
    },
  }
}
