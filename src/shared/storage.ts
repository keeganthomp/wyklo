const storageKey = (key: string) => 'wyklo:' + key
export const read = <T>(k: string, fallback: T): T => {
  try {
    const value = localStorage.getItem(storageKey(k))
    if (value !== null) return JSON.parse(value) ?? fallback
    // Migrate pre-rename settings on the same origin without overwriting newer values.
    const legacy = 'vt:' + k
    const previous = JSON.parse(localStorage.getItem(legacy) ?? 'null')
    if (previous != null && save(k, previous)) localStorage.removeItem(legacy)
    return previous ?? fallback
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
