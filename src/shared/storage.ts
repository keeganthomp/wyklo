const storageKey = (key: string) => 'wyklo:' + key
export function read<T>(k: string, fallback: T, valid?: (value: unknown) => value is T): T {
  try {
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
export const save = (k: string, v: unknown) => {
  try {
    localStorage.setItem(storageKey(k), JSON.stringify(v))
  } catch {
    return false
  }
  return true
}
