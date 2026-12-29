import type { Ticker } from '../../src/market/assets.ts'
import { daySeconds, type Candle } from '../../src/market/timeline.ts'

type Minute = [time: number, high: number, low: number, close: number]
// Losing a few seconds to a reconnection is fine. The next history read corrects them.
const breakMs = 30000
const settleSeconds = 2

// A day of live prices, one row a minute. They carry each chart forward from its
// last history read, so prices stay current while exact volume can wait.
export function recentPrices() {
  const held = new Map<Ticker, { since: number; updated: number; minutes: Minute[] }>()
  return {
    record(symbol: Ticker, usd: number) {
      const now = Date.now()
      let run = held.get(symbol)
      if (!run || now - run.updated > breakMs)
        held.set(symbol, (run = { since: now, updated: now, minutes: [] }))
      run.updated = now
      const time = Math.floor(now / 60000) * 60
      const last = run.minutes.at(-1)
      if (last?.[0] === time) {
        last[1] = Math.max(last[1], usd)
        last[2] = Math.min(last[2], usd)
        last[3] = usd
        return
      }
      run.minutes.push([time, usd, usd, usd])
      if (run.minutes.length <= daySeconds / 60) return
      run.minutes.shift()
      run.since = run.minutes[0][0] * 1000
    },
    // After a split, earlier prices are no longer comparable.
    forget(symbol: Ticker) {
      held.delete(symbol)
    },
    // The time of the latest price, if prices have arrived without a break since
    // a chart was read. A break would leave a hole in its candles.
    through(symbol: Ticker, read: number) {
      const run = held.get(symbol)
      if (!run || run.since > read || run.updated <= read) return
      return Date.now() - run.updated <= breakMs ? run.updated : undefined
    },
    // Trades take a moment to be indexed, so start just before the read. New candles
    // open at the last close, as they do in the browser, and have no volume yet.
    extend(symbol: Ticker, bars: Candle[], step: number, read: number) {
      const next = bars.slice(0, -1)
      let bar = bars.at(-1)!.slice() as Candle
      const [last] = bar
      const from = Math.floor(read / 60000) * 60 - 120
      // A candle read after it closed is final, and a live price must not stretch it.
      const closed = bar[0] + step + settleSeconds <= read / 1000
      for (const [minute, high, low, close] of held.get(symbol)?.minutes ?? []) {
        const time = Math.floor((minute - bar[0]) / step) * step + bar[0]
        if (minute < from || time < bar[0] || (closed && time === last)) continue
        if (time > bar[0]) {
          next.push(bar)
          const open = bar[4]
          bar = [time, open, open, open, open, 0]
        }
        bar[2] = Math.max(bar[2], high)
        bar[3] = Math.min(bar[3], low)
        bar[4] = close
      }
      return next.concat([bar])
    },
  }
}
