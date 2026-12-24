import { setTimeout as wait } from 'node:timers/promises'
import { assets } from '../../src/market/assets.ts'
import type { Candle } from '../../src/market/timeline.ts'
import type { HistorySource } from './source.ts'

interface Item {
  unix_time: number
  o: number
  h: number
  l: number
  c: number
  v: number
  v_usd: number
}
// Dollars over tokens is the exact average price paid. It must sit inside the candle.
// Otherwise the two volumes disagree, and the typical price is the better estimate.
function candle({ unix_time, o, h, l, c, v, v_usd }: Item): Candle {
  const paid = v_usd / v
  return [unix_time, o, h, l, c, v_usd, paid >= l && paid <= h ? paid : (h + l + c) / 3]
}
const spacingMs = 1100
const types = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', '1D': '1D', '1W': '1W' }
// https://data.birdeye.so/docs/guides/compute-unit-cost/dynamic-compute-unit-cost
const tiers = [
  [100, 25],
  [300, 30],
  [1000, 40],
  [2000, 75],
  [5000, 100],
]

export function birdeye(apiKey: string): HistorySource {
  let slowUntil = 0
  let nextTurn = 0
  // Send at full speed until the plan's rate limit answers. Then line requests up,
  // one a second for the next minute, so a burst of charts waits instead of failing.
  async function request(url: string, retries = 3): Promise<Response> {
    const now = Date.now()
    if (now < slowUntil) {
      nextTurn = Math.max(nextTurn, now) + spacingMs
      await wait(nextTurn - now)
    }
    const response = await fetch(url, {
      headers: { 'X-API-KEY': apiKey, 'x-chain': 'solana' },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    if (response.status !== 429 || !retries) return response
    slowUntil = Date.now() + 60000
    return request(url, retries - 1)
  }
  return {
    async candles(symbol, frame, from, to) {
      const params = new URLSearchParams({
        address: assets[symbol].mint,
        type: types[frame],
        time_from: String(from),
        time_to: String(to),
      })
      const response = await request('https://public-api.birdeye.so/defi/v3/ohlcv?' + params)
      if (!response.ok) throw Error('Birdeye returned HTTP ' + response.status)
      const { success, data } = await response.json()
      if (!success || !Array.isArray(data?.items)) throw Error('Unexpected Birdeye response')
      return data.items.map(candle)
    },
    cost: (candles) => tiers.find(([limit]) => candles <= limit)?.[1] ?? Infinity,
    // The Lite plan includes 2.5M units a month. Two servers use 2.2M between them.
    // The rest covers the allowance each release starts with.
    dailyBudget: 36000,
  }
}
