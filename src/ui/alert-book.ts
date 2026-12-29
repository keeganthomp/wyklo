import {
  crossed,
  isAlertRule,
  maxRemoteRules,
  maxRemoteSales,
  sameTarget,
  type AlertRule,
  type AlertSync,
} from '../shared/alert.ts'
import { isObject, isPositive } from '../shared/checks.ts'
import { storageKey } from '../shared/storage.ts'
import { isTime } from '../market/timeline.ts'

export interface Hit {
  rule: AlertRule
  at: number
  value: number
  remote: boolean
  rearmed: boolean
}
interface AlertBook {
  revision: number
  active: AlertRule[]
  // The alert each drawn line owns, by the line's key.
  lines?: Record<string, string>
  history: Hit[]
  // The newest hit that someone has looked at.
  seen: number
  push: 'off' | 'on' | 'removing'
  synced: number
  expiresAt: number
  checkedAt: number
}

const key = storageKey('alertBook')
const legacy = [storageKey('alerts'), 'vt:alerts']
const empty = (): AlertBook => ({
  revision: 0,
  active: [],
  history: [],
  seen: 0,
  push: 'off',
  synced: 0,
  expiresAt: 0,
  checkedAt: 0,
})
const validHit = (h: Hit) =>
  h &&
  isAlertRule(h.rule) &&
  isTime(h.at) &&
  isPositive(h.value) &&
  typeof h.remote === 'boolean' &&
  typeof h.rearmed === 'boolean'

function readBook(b?: AlertBook) {
  if (b === undefined) return empty()
  if (
    !b ||
    !isTime(b.revision) ||
    !isTime(b.synced) ||
    !isTime(b.checkedAt) ||
    !isTime(b.expiresAt) ||
    !['off', 'on', 'removing'].includes(b.push) ||
    !Array.isArray(b.active) ||
    !Array.isArray(b.history) ||
    (b.lines !== undefined && !isObject(b.lines))
  )
    throw Error('Unreadable alerts')
  // One alert that no longer makes sense must not stop the others.
  b.active = b.active.filter(isAlertRule)
  b.history = b.history.filter(validHit)
  // Hits from before this was kept are old news.
  b.seen ??= b.history[0]?.at ?? 0
  return b
}

// localStorage can lag behind another browser process even after a Web Lock
// is released. Read, modify and commit in one IndexedDB transaction instead.
// The storage key is only a wake-up signal for the lazy loader and other tabs.
function transaction(edit?: (b: AlertBook) => boolean, bump = true) {
  return new Promise<{ book: AlertBook; changed: boolean }>((resolve, reject) => {
    const request = indexedDB.open('wyklo:alerts', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('book')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('book', edit ? 'readwrite' : 'readonly')
      const store = tx.objectStore('book')
      const read = store.get('current')
      let book: AlertBook
      let changed = false
      read.onsuccess = () => {
        try {
          book = readBook(read.result)
          changed = !!edit?.(book)
          if (!changed) return
          if (bump) book.revision++
          if (!localStorage.getItem(key)) localStorage.setItem(key, 'starting')
          store.put(book, 'current')
        } catch {
          tx.abort()
        }
      }
      tx.onabort = () => reject(tx.error)
      tx.oncomplete = () => {
        if (changed) {
          try {
            localStorage.setItem(key, crypto.randomUUID())
          } catch {
            // The edit is durable. Visible tabs refresh when focused again.
          }
        }
        resolve({ book, changed })
      }
      db.close()
    }
  })
}

export function capacity(active: AlertRule[]) {
  if (active.length > maxRemoteRules)
    return 'Up to ' + maxRemoteRules + ' alerts can run while Wyklo is closed.'
  const sizes = new Set(active.filter((a) => a.amount).map((a) => a.s + ':' + a.amount))
  return sizes.size > maxRemoteSales
    ? 'Up to ' + maxRemoteSales + ' sale sizes can run while Wyklo is closed.'
    : ''
}

function record(b: AlertBook, rule: AlertRule, value: number, at: number, remote: boolean) {
  const hit = { rule, value, at, remote, rearmed: false }
  b.history.unshift(hit)
  b.history.sort((a, other) => other.at - a.at)
  if (b.history.length > 100) b.history.length = 100
  return hit
}

export class AlertStore {
  book = empty()
  error = ''
  changed = () => {}
  get unseen() {
    const { history, seen } = this.book
    return history.filter((h) => h.at > seen).length
  }
  async init() {
    await this.update((b) => {
      if (b.revision > 0) return false
      const raw = localStorage.getItem(legacy[0]) ?? localStorage.getItem(legacy[1])
      if (raw == null) return false
      const old = JSON.parse(raw)
      if (!Array.isArray(old)) return false
      for (const a of old) {
        if (!a) continue
        const { s, above, target, amount } = a
        const rule = {
          id: crypto.randomUUID(),
          s,
          above,
          target,
          waiting: false,
          ...(amount === undefined ? {} : { amount }),
        }
        if (isAlertRule(rule)) b.active.push(rule)
      }
      return true
    })
    if (!this.error) {
      try {
        if (this.book.revision > 0) for (const k of legacy) localStorage.removeItem(k)
      } catch {
        /* The new book has priority even if legacy cleanup is unavailable. */
      }
    }
  }
  async reload() {
    try {
      this.book = (await transaction()).book
      this.error = ''
    } catch {
      this.error = 'Cannot read alerts on this device.'
    }
    this.changed()
  }
  async update(edit: (b: AlertBook) => boolean, bump = true) {
    try {
      const result = await transaction(edit, bump)
      this.book = result.book
      this.error = ''
      return result.changed
    } catch {
      this.error = 'Could not save alerts. Check browser storage and try again.'
      return false
    } finally {
      this.changed()
    }
  }
  async add(rule: AlertRule, from?: string) {
    let issue = ''
    const saved = await this.update((b) => {
      if (!isAlertRule(rule)) issue = 'Check the alert amount and precision.'
      else if (b.active.some((a) => sameTarget(a, rule))) issue = 'You already have this alert.'
      if (!issue && b.push === 'on') issue = capacity([...b.active, rule])
      if (issue) return false
      if (from) {
        const source = b.history.find((h) => h.rule.id === from)
        if (!source || source.rearmed) return false
        source.rearmed = true
      }
      b.active.push(rule)
      return true
    })
    return saved ? '' : issue || this.error || 'This alert has already changed.'
  }
  // The alert that belongs to a drawn line. Any other at the same price is left alone.
  ofLine(line: string) {
    const id = this.book.lines?.[line]
    return this.book.active.find((a) => a.id === id)
  }
  // Set a line's alert, or aim it at the line's new price. It counts as a new one, so an old hit
  // can't end it. With `moved`, a line without an alert stays without one.
  async setLine(line: string, rule: AlertRule, moved = false) {
    let issue = ''
    const saved = await this.update((b) => {
      const index = b.active.findIndex((a) => a.id === b.lines?.[line])
      if (moved && index < 0) return false
      const active = index < 0 ? [...b.active, rule] : b.active.with(index, rule)
      if (!isAlertRule(rule)) issue = 'Check the alert amount and precision.'
      // Another tab may have just set one here.
      else if (!moved && b.active.some((a) => sameTarget(a, rule)))
        issue = 'You already have this alert.'
      else if (b.push === 'on') issue = capacity(active)
      if (issue) return false
      b.active = active
      const kept = Object.entries(b.lines ?? {}).filter(([, id]) => active.some((a) => a.id === id))
      b.lines = { ...Object.fromEntries(kept), [line]: rule.id }
      return true
    })
    return saved || moved ? issue : issue || this.error
  }
  remove(...ids: string[]) {
    return this.update((b) => {
      const old = b.active.length
      b.active = b.active.filter((a) => !ids.includes(a.id))
      return b.active.length !== old
    })
  }
  see() {
    return this.update((b) => {
      const newest = b.history[0]?.at ?? 0
      if (b.seen === newest) return false
      b.seen = newest
      return true
    }, false)
  }
  // Never apply an old quote to a newly created alert, even at the same size.
  async observe(ids: Set<string>, value: number, at: number) {
    const hits: Hit[] = []
    if (!Number.isFinite(value) || value <= 0 || !isTime(at)) return hits
    const saved = await this.update((b) => {
      let changed = false
      b.active = b.active.filter((a) => {
        if (!ids.has(a.id) || a.waiting === crossed(a, value)) return true
        changed = true
        if (a.waiting) {
          a.waiting = false
          return true
        }
        hits.push(record(b, a, value, at, false))
        return false
      })
      return changed
    })
    return saved ? hits : []
  }
  merge(response: AlertSync) {
    return this.update((b) => {
      if (b.push !== 'on' || response.revision < b.synced) return false
      const fired = new Map(response.events.map((e) => [e.id, e]))
      let corrected = false
      for (const hit of b.history) {
        const event = fired.get(hit.rule.id)
        if (event && event.at < hit.at && crossed(hit.rule, event.value)) {
          hit.at = event.at
          hit.value = event.value
          hit.remote = corrected = true
        }
      }
      if (corrected) b.history.sort((a, other) => other.at - a.at)
      let changed = false
      b.active = b.active.filter((rule) => {
        const event = fired.get(rule.id)
        if (event && crossed(rule, event.value)) {
          record(b, rule, event.value, event.at, true)
          changed = true
          return false
        }
        if (rule.waiting && response.ready.includes(rule.id)) {
          rule.waiting = false
          changed = true
        }
        return true
      })
      if (
        !corrected &&
        !changed &&
        b.synced === response.revision &&
        b.expiresAt === response.expiresAt &&
        b.checkedAt === response.checkedAt
      )
        return false
      b.synced = response.revision
      b.revision = Math.max(b.revision, b.synced)
      if (changed) b.revision++
      b.expiresAt = response.expiresAt
      b.checkedAt = response.checkedAt
      return true
    }, false)
  }
}
