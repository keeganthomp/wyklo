import { symbols } from '../src/market/assets.ts'
import { frames } from '../src/market/timeline.ts'
import { historyCache } from '../server/market/history.ts'
import { dailyOpens } from '../server/market/opens.ts'
import { priceHub } from '../server/market/prices.ts'
import { recentPrices } from '../server/market/recent.ts'
import { fixtureBars } from './fixtures.js'

// Synthetic sources behind the real cache, stream and routes. No keys or network.
const demoLive = (everyMs = 400) => ({
  stream: (signal, on) =>
    new Promise((resolve) => {
      const prices = new Map(symbols.map((s) => [s, fixtureBars(s).at(-1)[4]]))
      const tick = () => {
        on.alive()
        for (const [s, p] of prices) {
          const next = p * (1 + (Math.random() - 0.5) * 0.0004)
          prices.set(s, next)
          on.price(s, next)
        }
      }
      tick()
      const timer = setInterval(tick, everyMs)
      signal.addEventListener('abort', () => {
        clearInterval(timer)
        resolve()
      })
    }),
})
const demoHistory = {
  async candles(symbol, frame, from, to) {
    const step = frames[frame]
    const end = Math.floor(to / step) * step
    const bars = fixtureBars(symbol, frame)
    return bars
      .map(([, ...rest], i) => [end - step * (bars.length - 1 - i), ...rest])
      .filter(([time]) => time >= from)
  },
  cost: () => 0,
  dailyBudget: 1,
}
export const demoMarket = () => {
  const recent = recentPrices()
  const history = historyCache(demoHistory, recent)
  return { prices: priceHub(demoLive(), dailyOpens(history), recent), history }
}
