export const storageKey = (key: string) => 'wyklo:' + key
// One entry per wallet with an order in flight. See trading/intent.ts.
export const orderPrefix = storageKey('execution:')
export function read<T>(k: string, fallback: T, valid?: (value: unknown) => value is T): T {
  try {
    if (pending.has(k)) return pending.get(k) as T
    // Only migrate valid settings when the current key is absent.
    const raw = localStorage.getItem(storageKey(k))
    const legacy = 'vt:' + k
    const value = JSON.parse(raw ?? localStorage.getItem(legacy) ?? 'null')
    if (
      value == null ||
      typeof value !== typeof fallback ||
      Array.isArray(value) !== Array.isArray(fallback) ||
      (valid && !valid(value))
    )
      return fallback
    if (raw === null && save(k, value)) localStorage.removeItem(legacy)
    return value
  } catch {
    return fallback
  }
}
export function save(k: string, v: unknown) {
  try {
    localStorage.setItem(storageKey(k), JSON.stringify(v))
  } catch {
    return false
  }
  return true
}

// Coalesce private drawing edits. Reads during a market switch see the pending snapshot.
// Orders, credentials and other durable writes still use synchronous save().
const pending = new Map<string, unknown>()
function flush() {
  for (const [key, value] of pending) save(key, value)
  pending.clear()
}
export function saveLater(key: string, value: unknown) {
  if (!pending.size) {
    requestAnimationFrame(() => setTimeout(flush, 0))
  }
  pending.set(key, value)
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flush)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flush()
  })
}
