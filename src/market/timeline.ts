import { keys, hasKey } from '../shared/keys.ts'

export type Candle = [
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
]
export type Frame = keyof typeof frames
export type Period = keyof typeof periods
export const frames = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1D': 86400,
  '1W': 604800,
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
// Some feeds publish a close just beyond the wick. Retain both endpoints,
// reject invalid rows, and keep real gaps instead of synthesizing history.
export function normalize(bars: unknown, step: number): bars is Candle[] {
  if (!Array.isArray(bars) || !bars.length) return false
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]
    if (!Array.isArray(b) || b.length !== 6 || !b.every(Number.isFinite)) return false
    const [time, open, high, low, close, volume] = b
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
  }
  return true
}
export function candleIndex(bars: Candle[], time: number) {
  let lo = -1,
    hi = bars.length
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
  const first = bars[0][0],
    last = bars.length - 1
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
