import { clamp } from '../../src/shared/format.ts'
import type { Ticker } from '../../src/market/assets.ts'
import {
  dayMs,
  frames,
  normalize,
  trim,
  warmupSize,
  type Candle,
  type Frame,
} from '../../src/market/timeline.ts'
import type { recentPrices } from './recent.ts'
import type { HistorySource } from './source.ts'

export interface History {
  updated: number
  bars: Candle[]
  warmup: number[]
}

// Live prices keep the newest candles moving. A refresh brings their volume and every
// trade outside the main pool, so it matters less on long intervals. These are the
// shortest waits. They stretch as the budget runs down.
const refreshSeconds = { '1m': 60, '5m': 90, '15m': 120, '1h': 300, '4h': 900, '1D': 1800, '1W': 3600 }
// A full UTC day of minutes keeps the session VWAP exact.
const sizes: Partial<Record<Frame, number>> = { '1m': 1440 }
const tailSize = 100
const settleMs = 2000
// Rebuild a chart from live prices at most this often, however many people open it.
const extendMs = 5000
// Enough to keep every chart within the Birdeye budget when all are open at once.
const slowest = 30
// A chart that could not load waits this long, so an outage cannot spend the budget.
const failedMs = 5000

// The last read, and a copy carried forward by live prices.
interface Saved extends History {
  due: number
  expires: number
  extended?: History
}

const round = (b: Candle) => b.map((n, i) => (i ? Number(n!.toPrecision(9)) : n)) as Candle

// Every viewer of a chart shares one copy, and simultaneous readers share one request.
export function historyCache(source: HistorySource, recent: ReturnType<typeof recentPrices>) {
  const saved = new Map<string, Saved>()
  const pending = new Map<string, Promise<Saved>>()
  // Every new server starts with a full allowance, so keep it well short of a day's.
  const full = source.dailyBudget / 4
  const reserve = full / 4
  let units = full
  let counted = Date.now()

  // Refill steadily. Refreshes leave a reserve, so a chart nobody has opened yet
  // can still load after a busy day, and so can one with a gap in its candles.
  function spend(candles: number, needed: boolean) {
    const now = Date.now()
    units = Math.min(full, units + ((now - counted) * source.dailyBudget) / dayMs)
    counted = now
    const cost = source.cost(candles)
    if (units - cost < (needed ? 0 : reserve)) return false
    units -= cost
    return true
  }
  // Refresh at full speed while at least half the allowance is left. Below that, wait
  // longer the less there is. Spending settles at the refill rate, shared by every chart.
  function stretch() {
    const left = (units - reserve) / (full / 2 - reserve)
    return slowest ** (1 - clamp(left, 0, 1))
  }

  async function load(symbol: Ticker, frame: Frame, old?: Saved) {
    const step = frames[frame]
    const size = sizes[frame] ?? 400
    const now = Math.floor(Date.now() / 1000)
    // Usually only the last candle or two changed. A tail costs the same at any
    // length, so reread all of it to pick up trades indexed after a candle closed.
    const last = old?.bars.at(-1)?.[0] ?? 0
    const tail = now - last < step * (tailSize - 1)
    const count = tail ? tailSize - 1 : size + warmupSize
    const from = now - step * count
    if (!spend(count, !old || !recent.through(symbol, old.updated))) {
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
    const due = Math.min(updated + refreshSeconds[frame] * 1000, close)
    const slower = stretch()
    const expires = slower > 1 ? updated + refreshSeconds[frame] * 1000 * slower : due
    const entry = { updated, due, expires, ...trim(all, tail && old ? old.warmup : [], size) }
    saved.set(symbol + frame, entry)
    return entry
  }

  function current(symbol: Ticker, frame: Frame, entry: Saved): History {
    const updated = recent.through(symbol, entry.updated)
    if (!updated) return entry
    if (entry.extended && updated - entry.extended.updated < extendMs) return entry.extended
    const bars = recent.extend(symbol, entry.bars, frames[frame], entry.updated)
    return (entry.extended = { updated, ...trim(bars, entry.warmup, sizes[frame] ?? 400) })
  }

  return async (symbol: Ticker, frame: Frame): Promise<History> => {
    const key = symbol + frame
    const old = saved.get(key)
    // Only wait past the usual time while live prices cover for it.
    const wait = old && (recent.through(symbol, old.updated) ? old.expires : old.due)
    if (old && Date.now() < wait!) return current(symbol, frame, old)
    let request = pending.get(key)
    if (!request) {
      // A provider outage leaves the last good history in place.
      request = load(symbol, frame, old).catch((error: Error) => {
        console.error(error.message)
        if (!old) throw error
        old.due = old.expires = Date.now() + 15000
        return old
      })
      pending.set(key, request)
      const done = () => pending.delete(key)
      request.then(done, () => setTimeout(done, failedMs).unref())
    }
    return current(symbol, frame, await request)
  }
}
