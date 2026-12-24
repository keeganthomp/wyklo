// What a room request must look like, how often one is allowed and how it is refused.
// The room store and the access check follow these.
import { isTicker } from '../src/market/assets.ts'
import { dayMs, isFrame } from '../src/market/timeline.ts'
import { sharedTradeLimit } from '../src/rooms/protocol.ts'

export type Input = Record<string, unknown>
type Budget = readonly [burst: number, spacing: number]

export const expired = 'This room has ended or the link has expired.'
export const outsider = 'Join the room first.'
export const hostOnly = 'Only the host can do that.'
export const denied = 'The host controls drawing access.'
export const full = 'Room full. Clear a few drawings first.'
export const chartChanged = 'The chart changed. Try again.'

export const budgets = {
  // For each host code.
  create: [4, 30000],
  // For each room.
  join: [20, 1000],
  // For each seat.
  sync: [6, 75],
  chat: [4, 1000],
  edit: [18, 167],
  control: [24, 250],
} as const satisfies Record<string, Budget>

export function slowDown(ms: number): never {
  throw new Response('Slow down and try again shortly.', {
    status: 429,
    headers: { 'retry-after': String(Math.ceil(ms / 1000)), 'cache-control': 'no-store' },
  })
}
export function check(ok: unknown, message = 'Invalid request', status = 400): asserts ok {
  if (!ok) throw new Response(message, { status })
}
export const validId = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)
export function text(value: unknown, max: number) {
  check(typeof value === 'string' && value.trim() && value.length <= max)
  return value.trim()
}
export function view({ symbol, frame }: Input) {
  check(isTicker(symbol) && isFrame(frame))
  return { symbol, frame }
}
export function checkTradeVersions(versions: unknown) {
  if (versions === undefined) return
  check(
    versions &&
      typeof versions === 'object' &&
      !Array.isArray(versions) &&
      Object.keys(versions).length <= 12 &&
      Object.entries(versions).every(
        ([key, rev]) => /^[a-f0-9]{32}$/.test(key) && Number.isSafeInteger(rev),
      ),
  )
}
// The markers a peer shares, ready to store, or null once there are none.
export function tradeMarkers({ trades, tradeRev }: Input, now: number) {
  check(
    typeof tradeRev === 'number' &&
      Number.isSafeInteger(tradeRev) &&
      tradeRev > 0 &&
      Array.isArray(trades) &&
      trades.length <= sharedTradeLimit,
  )
  for (const marker of trades) {
    check(Array.isArray(marker) && marker.length === 4)
    const [minute, symbol, buy, paper] = marker
    check(
      Number.isSafeInteger(minute) &&
        Math.abs(minute * 60000 - now) < dayMs + 60000 &&
        isTicker(symbol) &&
        typeof buy === 'boolean' &&
        typeof paper === 'boolean',
    )
  }
  return { tradeRev, trades: trades.length ? JSON.stringify(trades) : null }
}
