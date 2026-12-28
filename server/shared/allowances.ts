import type { Allowance } from '../../src/shared/limits.ts'

// An allowance is kept as the time when everything taken from it is paid off.
export const payOff = (now: number, paid: number, { everyMs }: Allowance) =>
  Math.max(now, paid) + everyMs
// How long until one more fits. Zero or less means now.
export const waitFor = (now: number, paid: number, { burst, everyMs }: Allowance) =>
  Math.max(now, paid) - now - (burst - 1) * everyMs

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

// Takes one from a key's allowance. Returns zero if it fit, or how long until one will.
export function allowances(size: number) {
  const held = deadlines(size)
  return (key: string, allowance: Allowance) => {
    const now = Date.now()
    const paid = held.next(key, now)
    const wait = waitFor(now, paid, allowance)
    if (wait > 0) return wait
    held.set(key, payOff(now, paid, allowance))
    return 0
  }
}

// How many requests each key has open. Entering returns the way out.
export function occupancy() {
  const open = new Map<string, number>()
  return {
    count: (key: string) => open.get(key) ?? 0,
    enter(key: string) {
      open.set(key, (open.get(key) ?? 0) + 1)
      return () => {
        const left = open.get(key)! - 1
        if (left) open.set(key, left)
        else open.delete(key)
      }
    },
  }
}
