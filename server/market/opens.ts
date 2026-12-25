import { symbols, type Ticker } from '../../src/market/assets.ts'
import { candleIndex, daySeconds, frames, type Candle } from '../../src/market/timeline.ts'
import type { historyCache } from './history.ts'

type Opens = Partial<Record<Ticker, number>>
const step = frames['15m']
// One read already holds every start price for the next day. Reread halfway through.
const rereadSeconds = daySeconds / 2
// A market that fails costs units on every try, so leave a gap between them.
const checkMs = 300000

// Where each market traded 24 hours ago, for the change shown beside its price.
// It matches the first candle of the chart's own daily summary.
export function dailyOpens(history: Pick<ReturnType<typeof historyCache>, 'read'>) {
  const held = new Map<Ticker, { bars: Candle[]; updated: number }>()
  let checked = -Infinity
  let checking = false

  return {
    current() {
      const start = Math.floor(Date.now() / 1000 / step) * step - daySeconds
      const opens: Opens = {}
      for (const [symbol, { bars }] of held) {
        // Undefined once an outage outlasts the candles, and then left out of the message.
        opens[symbol] = bars[candleIndex(bars, start) + 1]?.[1]
      }
      return opens
    },
    // One market at a time, so a visitor's own chart never waits behind these.
    async refresh(loaded: () => void) {
      if (checking || Date.now() - checked < checkMs) return
      checking = true
      checked = Date.now()
      for (const symbol of symbols) {
        const age = Date.now() - (held.get(symbol)?.updated ?? -Infinity)
        if (age < rereadSeconds * 1000) continue
        try {
          held.set(symbol, await history.read(symbol, '15m'))
          loaded()
        } catch {
          // The history cache logs the reason. Try again on a later check.
        }
      }
      checking = false
    },
  }
}
