// When each key's accepted requests are paid off. Once full, the least recently used key gives way.
export function deadlines(size: number) {
  const held = new Map<string, number>()
  return {
    next: (key: string, now: number) => Math.max(now, held.get(key) ?? 0),
    set(key: string, until: number) {
      held.delete(key)
      if (held.size >= size) held.delete(held.keys().next().value!)
      held.set(key, until)
    },
  }
}
