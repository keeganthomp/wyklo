import { assets, symbols } from '../src/market/assets.ts'
import { frames } from '../src/market/timeline.ts'

// Synthetic prices for tests and benchmarks only. Each series has its own stable random walk.
export function fixtureBars(symbol = 'SOL', frame = '15m', size = 400) {
  const step = frames[frame]
  let seed = step + symbols.indexOf(symbol) + 1
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  const spread = Math.sqrt(step / 60) * 0.001
  let close =
    { BTC: 60000, ETH: 2000, SOL: 60, BONK: 0.00001 }[symbol] ?? (assets[symbol].stock ? 140 : 1)
  let time = Date.UTC(2024, 0, 1) / 1000 - 200 * step
  return Array.from({ length: size }, (_, i) => {
    // Exercise both uniform time axes and sparse markets with missing intervals.
    time += symbol === 'BONK' && i % 53 === 0 ? 2 * step : step
    const open = close
    close = open * (1 + (random() * 2 - 1) * spread)
    const high = Math.max(open, close) * (1 + random() * spread)
    const low = Math.min(open, close) * (1 - random() * spread)
    return [time, open, high, low, close, step * (1 + random() * 100)]
  })
}
