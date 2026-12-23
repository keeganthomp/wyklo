import type { Ticker } from '../../src/market/assets.ts'
import {
  frames,
  normalize,
  trim,
  warmupSize,
  type Candle,
  type Frame,
} from '../../src/market/timeline.ts'
import type { HistorySource } from './source.ts'

export interface History {
  updated: number
  bars: Candle[]
  warmup: number[]
}

// Live prices keep the newest candle moving in the browser. A refresh brings its
// volume and every trade outside the main pool, so it matters less on long intervals.
const refreshSeconds = { '1m': 60, '5m': 90, '15m': 120, '1h': 300, '4h': 900, '1D': 1800, '1W': 3600 }
// A full UTC day of minutes keeps the session VWAP exact.
const sizes: Partial<Record<Frame, number>> = { '1m': 1440 }
const tailSize = 100
const settleMs = 2000
const day = 86400000

const round = (b: Candle) => b.map((n, i) => (i ? Number(n!.toPrecision(9)) : n)) as Candle

// Every viewer of a chart shares one copy, and simultaneous readers share one request.
export function historyCache(source: HistorySource) {
  const saved = new Map<string, History & { expires: number }>()
  const pending = new Map<string, Promise<History>>()
  let units = source.dailyBudget
  let counted = Date.now()

  // Refill steadily, up to a day's worth. Refreshes leave a reserve so a chart
  // nobody has opened yet can still load after a busy day.
  function spend(candles: number, first: boolean) {
    const now = Date.now()
    units = Math.min(source.dailyBudget, units + ((now - counted) * source.dailyBudget) / day)
    counted = now
    const cost = source.cost(candles)
    if (units - cost < (first ? 0 : source.dailyBudget / 10)) return false
    units -= cost
    return true
  }

  async function load(symbol: Ticker, frame: Frame, old?: History) {
    const step = frames[frame]
    const size = sizes[frame] ?? 400
    const now = Math.floor(Date.now() / 1000)
    // Usually only the last candle or two changed. A tail costs the same at any
    // length, so reread all of it to pick up trades indexed after a candle closed.
    const last = old?.bars.at(-1)?.[0] ?? 0
    const tail = now - last < step * (tailSize - 1)
    const count = tail ? tailSize - 1 : size + warmupSize
    const from = now - step * count
    if (!spend(count, !old)) {
      if (old) return old
      throw Error('History budget reached')
    }
    const next = await source.candles(symbol, frame, from, now)
    const start = next[0]?.[0] ?? Infinity
    const kept = tail && old ? old.bars.filter((b) => b[0] < start) : []
    const all = kept.concat(next.map(round))
    if (!normalize(all, step)) throw Error('Invalid history for ' + symbol + ' ' + frame)
    const updated = Date.now()
    // Refresh soon after a candle closes, so it settles at its final values.
    const close = (Math.floor(updated / 1000 / step) + 1) * step * 1000 + settleMs
    const expires = Math.min(updated + refreshSeconds[frame] * 1000, close)
    const entry = { updated, expires, ...trim(all, tail && old ? old.warmup : [], size) }
    saved.set(symbol + frame, entry)
    return entry
  }

  return async (symbol: Ticker, frame: Frame): Promise<History> => {
    const key = symbol + frame
    const old = saved.get(key)
    if (old && Date.now() < old.expires) return old
    let request = pending.get(key)
    if (!request) {
      // A provider outage leaves the last good history in place.
      request = load(symbol, frame, old)
        .catch((error: Error) => {
          console.error(error.message)
          if (!old) throw error
          old.expires = Date.now() + 15000
          return old
        })
        .finally(() => pending.delete(key))
      pending.set(key, request)
    }
    return request
  }
}
