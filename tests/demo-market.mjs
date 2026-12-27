import { assets, symbols } from '../src/market/assets.ts'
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
      function tick() {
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
    const end = Math.floor(Date.now() / 1000 / step) * step
    // Walk back from the first fixture candle for a long history that joins up.
    const older = fixtureBars(symbol, frame, 5000)
      .map(([time, open, high, low, close, volume]) => [time, close, high, low, open, volume])
      .reverse()
    const bars = older.concat(fixtureBars(symbol, frame))
    return bars
      .map(([, ...rest], i) => [end - step * (bars.length - 1 - i), ...rest])
      .filter(([time]) => time >= from && time <= to)
  },
  cost: () => 0,
  dailyBudget: 1,
}
export const oneShare = { ready: async () => {}, per: () => 1, current: () => ({}) }
const stockShares = Object.fromEntries(symbols.filter((s) => assets[s].stock).map((s) => [s, 1]))
const demoShares = { ...oneShare, current: () => stockShares }
export function demoMarket() {
  const recent = recentPrices()
  const history = historyCache(demoHistory, recent, demoShares)
  return { prices: priceHub(demoLive(), dailyOpens(history), recent, demoShares), history }
}
