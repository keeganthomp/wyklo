import { isPositive } from '../shared/checks.ts'
import { keys, hasKey } from '../shared/keys.ts'

export type Candle = [
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
  // The mean price paid, weighted by size. A candle built from live prices has none.
  average?: number,
]
export const daySeconds = 86400
export const dayMs = daySeconds * 1000
// Milliseconds a Date can hold. Anything beyond would throw when formatted.
export const isTime = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 8.64e15
// The most candles a chart keeps, except where a full day needs more.
export const historySize = 400
// Older candles come in pages on a fixed grid, so every visitor reads the same ones.
// One page is just under a price step at Birdeye, with room for a candle at each end.
export const pageSize = 960
// Returning to an earlier time may read this many candles at once. Any further is a new search.
export const reachSize = 5 * pageSize
// Solana's first block. No market has a candle before it.
const genesis = Date.UTC(2020, 2, 16) / 1000
export type Frame = keyof typeof frames
export type Period = keyof typeof periods
export const frames = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1D': daySeconds,
  '1W': 7 * daySeconds,
}
export function isFrame(value: unknown): value is Frame {
  return hasKey(frames, value)
}
export const periods = {
  '1D': ['15m', 96],
  '5D': ['1h', 120],
  '1M': ['4h', 180],
  '3M': ['1D', 90],
  '6M': ['1D', 180],
  '1Y': ['1D', 365],
  All: ['1W', 400],
} as const satisfies Record<string, readonly [Frame, number]>
export const frameKeys = keys(frames)
// Intervals line up with UTC, and weeks open on Monday. The Unix epoch was a Thursday.
// The provider can take a moment to finish a candle.
export const settledMs = 2000
// The newest candle that had finished by the time the provider answered, or -1.
export const lastSettled = (bars: Candle[], step: number, confirmed: number) =>
  candleIndex(bars, (confirmed - settledMs) / 1000 - step)
export function latestCandle(time: number, step: number) {
  const opens = step === frames['1W'] ? 4 * daySeconds : 0
  return Math.floor((time - opens) / step) * step + opens
}
// Some feeds publish a close just beyond the wick. Retain both endpoints,
// reject invalid rows, and keep real gaps instead of synthesizing history.
export function normalize(bars: unknown, step: number): bars is Candle[] {
  if (!Array.isArray(bars) || !bars.length) return false
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]
    if (!Array.isArray(b) || (b.length !== 6 && b.length !== 7) || !b.every(Number.isFinite))
      return false
    const [time, open, high, low, close, volume, average = close] = b
    if (
      !Number.isSafeInteger(time) ||
      time <= 0 ||
      open <= 0 ||
      close <= 0 ||
      low <= 0 ||
      high < low ||
      volume < 0
    )
      return false
    if (i && (time <= bars[i - 1][0] || (time - bars[i - 1][0]) % step)) return false
    b[2] = Math.max(high, open, close)
    b[3] = Math.min(low, open, close)
    if (average < b[3] || average > b[2]) return false
  }
  return true
}
// Closes from before the first candle, enough for the slowest average (MACD's 26)
// to forget where it started. They keep the left edge of a chart accurate.
export const warmupSize = 250
export const validWarmup = (closes: unknown): closes is number[] =>
  Array.isArray(closes) && closes.length <= warmupSize && closes.every(isPositive)
// Drop the oldest candles and keep their closes as warmup.
export function trim(bars: Candle[], warmup: number[], size: number) {
  const extra = Math.max(0, bars.length - size)
  if (!extra) return { bars, warmup }
  const closes = bars.slice(0, extra).map((b) => b[4])
  return { bars: bars.slice(extra), warmup: warmup.concat(closes).slice(-warmupSize) }
}
export const pageOf = (time: number, step: number) => Math.floor(time / (step * pageSize))
export const pageStart = (page: number, step: number) => page * step * pageSize
export const hasTrades = (page: number, step: number) => pageStart(page + 1, step) > genesis
export function candleIndex(bars: Candle[], time: number) {
  let lo = -1
  let hi = bars.length
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (bars[mid][0] <= time) lo = mid
    else hi = mid
  }
  return lo
}

// Chart spacing is by observation. Interpolate timestamps across gaps and
// extrapolate by one interval per candle beyond either edge.
export function timeline(bars: Candle[], step: number) {
  const first = bars[0][0]
  const last = bars.length - 1
  if (bars[last][0] === first + step * last)
    return { time: (i: number) => first + i * step, index: (t: number) => (t - first) / step }
  const width = (i: number) => (i < last ? bars[i + 1][0] - bars[i][0] : step)
  return {
    sparse: bars,
    time(position: number) {
      if (position < 0) return first + position * step
      const i = Math.min(last, Math.floor(position))
      return bars[i][0] + (position - i) * width(i)
    },
    index(t: number) {
      const i = candleIndex(bars, t)
      return i < 0 ? (t - first) / step : i + (t - bars[i][0]) / width(i)
    },
  }
}
