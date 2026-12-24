import { daySeconds, type Candle } from '../market/timeline.ts'

export type Study = keyof typeof studies
export type SeriesKey = Exclude<Study, 'volume'> | 'upper' | 'lower' | 'signal'
export type Series = Partial<Record<SeriesKey, Float64Array>>
export const studies = {
  fast: ['EMA 9', '#e5e5e5', 'Exponential moving average · 9'],
  slow: ['EMA 21', '#9a9a9f', 'Exponential moving average · 21'],
  volume: ['Volume', '#b1b1b5', 'Trading volume in USD'],
  vwap: ['VWAP', '#dadada', 'Volume-weighted average · Resets at 00:00 UTC'],
  bands: ['Bollinger Bands', '#979798', '20 periods · 2 standard deviations'],
  sma: ['SMA 50', '#c9c9cc', 'Simple moving average · 50'],
  rsi: ['RSI 14', '#aeafb3', 'Relative strength · 30 / 70'],
  macd: ['MACD', '#efefef', 'Momentum · 12 / 26 / 9'],
}
// Each window spans a suffix of the previous block and a prefix of the
// current block. Combine their means and squared deviations (Chan's formula).
// Nothing is subtracted when a large outlier rolls off. O(n) build, O(1) tick.
function rolling(
  closes: Float64Array,
  lead: number,
  period: number,
  average: Float64Array,
  upper?: Float64Array,
  lower?: Float64Array,
) {
  // Only the closes just before the first drawn candle can reach its window.
  const first = Math.max(0, lead - period + 1)
  const means = new Float64Array(period)
  const sums = upper && new Float64Array(period)
  let mean = 0
  let sum = 0
  return (from: number) => {
    for (let i = Math.max(from, first); i < closes.length; i++) {
      const v = closes[i]
      const n = ((i - first) % period) + 1
      const delta = v - mean
      const step = delta / n
      const next = mean + step
      const squared = sum + delta * step * (n - 1)
      if (i - first < period - 1) {
        average[i] = NaN
        if (sums) upper![i] = lower![i] = NaN
      } else {
        const m = period - n
        const diff = means[m] - next
        const mid = next + (diff * m) / period
        average[i] = mid
        if (sums) {
          const variance = (squared + sums[m] + (diff * diff * n * m) / period) / period
          const width = 2 * Math.sqrt(variance)
          upper![i] = mid + width
          lower![i] = mid - width
        }
      }
      // The open candle can change, so it never commits state.
      if (i === closes.length - 1) return
      if (n !== period) {
        mean = next
        sum = squared
        continue
      }
      mean = sum = 0
      for (let j = 1; j < period; j++) {
        const d = closes[i + 1 - j] - means[j - 1]
        const change = d / j
        means[j] = means[j - 1] + change
        if (sums) sums[j] = sums[j - 1] + d * change * (j - 1)
      }
    }
  }
}

// Each average reads its previous output, so an open candle can be recomputed any
// number of times. Seeding with the mean of the first values matches TradingView's
// ta.ema and ta.rma. So does the order of operations, down to the last bit.
function smooth(
  out: Float64Array,
  source: Float64Array,
  first: number,
  period: number,
  from: number,
  wilder = false,
) {
  const alpha = 2 / (period + 1)
  const seed = first + period - 1
  let i = from
  for (; i < out.length && i <= seed; i++) {
    out[i] = NaN
    if (i < seed) continue
    let sum = 0
    for (let j = first; j <= seed; j++) sum += source[j]
    out[i] = sum / period
  }
  if (i >= out.length) return
  let v = out[i - 1]
  if (wilder) for (; i < out.length; i++) out[i] = v = (v * (period - 1) + source[i]) / period
  else for (; i < out.length; i++) out[i] = v += alpha * (source[i] - v)
}

// Fold closed candles once, then only recompute the open one on each tick.
// Warmup holds the closes just before the first bar. It settles every average
// before the chart begins and is never drawn.
export function createSeries(bars: Candle[], enabled: Study[], warmup: number[] = []) {
  const values: Series = {}
  const keys: SeriesKey[] = enabled.filter((k) => k !== 'volume')
  if (!keys.length || !bars.length) return { values, refresh() {} }
  if (keys.includes('bands')) keys.push('upper', 'lower')
  if (keys.includes('macd')) keys.push('signal')
  const lead = warmup.length
  const size = lead + bars.length
  const last = size - 1
  // One allocation holds the closes, each output and up to nine working rows.
  const buffer = new Float64Array((keys.length + 10) * size)
  let used = 0
  const row = () => buffer.subarray(used, (used += size))
  const closes = row()
  closes.set(warmup)
  for (let i = lead; i < size; i++) closes[i] = bars[i - lead][4]
  const full: Series = {}
  for (const key of keys) {
    full[key] = row()
    values[key] = full[key].subarray(lead)
  }
  const { fast, slow, sma, bands, upper, lower, vwap, rsi, macd, signal } = full
  // Every update recomputes from one candle through the open one.
  const updates: ((from: number) => void)[] = []
  if (fast) updates.push((from) => smooth(fast, closes, 0, 9, from))
  if (slow) updates.push((from) => smooth(slow, closes, 0, 21, from))
  if (sma) updates.push(rolling(closes, lead, 50, sma))
  if (bands) updates.push(rolling(closes, lead, 20, bands, upper, lower))
  if (vwap) {
    const days = row()
    const dollars = row()
    const quantity = row()
    updates.push((from) => {
      for (let i = Math.max(from, lead); i < size; i++) {
        const b = bars[i - lead]
        const day = Math.floor(b[0] / daySeconds)
        const carry = i > lead && day === days[i - 1]
        const paid = b.length > 6 ? b[6]! : (b[2] + b[3] + b[4]) / 3
        days[i] = day
        dollars[i] = (carry ? dollars[i - 1] : 0) + b[5]
        quantity[i] = (carry ? quantity[i - 1] : 0) + b[5] / paid
        vwap[i] = quantity[i] ? dollars[i] / quantity[i] : NaN
      }
    })
  }
  if (rsi) {
    const gains = row()
    const losses = row()
    const up = row()
    const down = row()
    updates.push((from) => {
      for (let i = Math.max(from, 1); i < size; i++) {
        const change = closes[i] - closes[i - 1]
        gains[i] = change > 0 ? change : 0
        losses[i] = change < 0 ? -change : 0
      }
      smooth(up, gains, 1, 14, from, true)
      smooth(down, losses, 1, 14, from, true)
      for (let i = from; i < size; i++) {
        const sum = up[i] + down[i]
        rsi[i] = sum === 0 ? 50 : 100 * (up[i] / sum)
      }
    })
  }
  if (macd) {
    const short = row()
    const long = row()
    updates.push((from) => {
      smooth(short, closes, 0, 12, from)
      smooth(long, closes, 0, 26, from)
      for (let i = from; i < size; i++) macd[i] = short[i] - long[i]
      smooth(signal!, macd, 25, 9, from)
    })
  }
  for (const update of updates) update(0)
  return {
    values,
    refresh() {
      closes[last] = bars[bars.length - 1][4]
      for (const update of updates) update(last)
    },
  }
}
