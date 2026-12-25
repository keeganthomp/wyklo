import type { Candle } from '../market/timeline.ts'

// The next round step, never finer than the smallest price shown or between two of them.
export function stepFor(least: number, tick: number) {
  const n = Math.max(least, tick)
  const m = 10 ** Math.floor(Math.log10(n))
  return [1, 2, 2.5, 5, 10].find((k) => k * m >= n && (k !== 2.5 || m > 2 * tick))! * m
}

// The middle of the prices in view, and how far they spread.
export interface Fit {
  mid: number
  span: number
}

// Blend the fits of nested windows, starting with the visible candles. All fits
// contain the visible wicks and overlays. An extreme just outside either edge
// gains weight continuously as it approaches, even when panning in reverse.
export function autoRange(
  bars: Candle[],
  bounds: Float64Array[],
  log: boolean,
  start: number,
  end: number,
  reach: number,
  // The last candle as drawn, while it is still moving to a new price.
  newest = bars.at(-1)!,
) {
  let lo = Infinity
  let hi = -Infinity
  let volume = 1
  function include(i: number) {
    const b = i === bars.length - 1 ? newest : bars[i]
    if (b[3] < lo) lo = b[3]
    if (b[2] > hi) hi = b[2]
    if (b[5] > volume) volume = b[5]
    for (const values of bounds) {
      const v = values[i]
      if (v < lo && (!log || v > 0)) lo = v
      if (v > hi) hi = v
    }
  }
  let left = Math.max(0, Math.floor(start)) - 1
  let right = Math.min(bars.length, Math.ceil(end))
  for (let i = left + 1; i < right; i++) include(i)

  // Expand nearest edge first. The quadratic falloff starts gently at the
  // outer limit. Use chart coordinates throughout, including on a log scale.
  let remaining = 1
  let mid = 0
  let span = 0
  let maxV = 0
  for (;;) {
    const a = left >= 0 ? start - (left + 1) : Infinity
    const b = right < bars.length ? right - end : Infinity
    const next = Math.max(0, 1 - Math.min(a, b) / reach) ** 2
    const weight = remaining - next
    const low = log ? Math.log(lo) : lo
    const high = log ? Math.log(hi) : hi
    mid += weight * ((high + low) / 2)
    span += weight * (high - low || (log ? 0.001 : hi * 0.001))
    maxV += weight * volume
    if (!next) break
    remaining = next
    include(a < b ? left-- : right++)
  }
  return { mid, span, maxV }
}
