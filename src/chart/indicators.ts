import type { Candle } from '../market/timeline.ts'

export type Study = keyof typeof studies
export type SeriesKey = Exclude<Study, 'volume'> | 'upper' | 'lower' | 'signal'
export type Series = Partial<Record<SeriesKey, Float64Array>>
export const studies = {
  fast: ['EMA 9', '#e5e5e5', 'Exponential moving average · 9'],
  slow: ['EMA 21', '#9a9a9f', 'Exponential moving average · 21'],
  volume: ['Volume', '#b1b1b5', 'Trading volume in USD'],
  vwap: ['VWAP', '#dadada', 'Intraday estimate · Resets at 00:00 UTC'],
  bands: ['Bollinger Bands', '#979798', '20 periods · 2 standard deviations'],
  sma: ['SMA 50', '#c9c9cc', 'Simple moving average · 50'],
  rsi: ['RSI 14', '#aeafb3', 'Relative strength · 30 / 70'],
  macd: ['MACD', '#efefef', 'Momentum · 12 / 26 / 9'],
}
// Each window spans a suffix of the previous block and a prefix of the
// current block. Combine their means and squared deviations (Chan's formula).
// Nothing is subtracted when a large outlier rolls off. O(n) build, O(1) tick.
function rolling(
  bars: Candle[],
  period: number,
  average: Float64Array,
  upper?: Float64Array,
  lower?: Float64Array,
) {
  const means = new Float64Array(period)
  const sums = upper && new Float64Array(period)
  let mean = 0,
    sum = 0
  return (i: number, v: number, closed: boolean) => {
    const n = (i % period) + 1
    const delta = v - mean
    const next = mean + delta / n
    const squared = sums ? sum + (delta * delta * (n - 1)) / n : 0
    if (i < period - 1) {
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
    if (!closed) return
    if (n !== period) {
      mean = next
      sum = squared
      return
    }
    mean = sum = 0
    for (let j = 1; j < period; j++) {
      const d = bars[i + 1 - j][4] - means[j - 1]
      means[j] = means[j - 1] + d / j
      if (sums) sums[j] = sums[j - 1] + (d * d * (j - 1)) / j
    }
  }
}

// Fold closed candles once. Only closed bars commit state, so a tick cannot
// accumulate volume, advance a moving average or add another RSI period.
export function createSeries(bars: Candle[], enabled: Study[]) {
  const values: Series = {}
  const last = bars.length - 1
  const keys: SeriesKey[] = enabled.filter((k) => k !== 'volume')
  if (!keys.length || last < 0) return { values, refresh() {} }
  if (keys.includes('bands')) keys.push('upper', 'lower')
  if (keys.includes('macd')) keys.push('signal')
  const buffer = new ArrayBuffer(keys.length * bars.length * 8)
  keys.forEach((key, i) => {
    values[key] = new Float64Array(buffer, i * bars.length * 8, bars.length)
  })
  const { fast, slow, sma, bands, upper, lower, vwap, rsi, macd, signal } = values
  const ema = (prev: number, v: number, n: number) => prev + ((v - prev) * 2) / (n + 1)
  let short = bars[0][4],
    long = short,
    up = 0,
    down = 0
  let day = -1,
    dollars = 0,
    quantity = 0
  const average = sma && rolling(bars, 50, sma)
  const envelope = bands && rolling(bars, 20, bands, upper, lower)
  function sample(i: number) {
    const bar = bars[i],
      v = bar[4],
      closed = i !== last
    if (fast) fast[i] = i ? ema(fast[i - 1], v, 9) : v
    if (slow) slow[i] = i ? ema(slow[i - 1], v, 21) : v
    if (average) average(i, v, closed)
    if (envelope) envelope(i, v, closed)
    if (vwap) {
      const session = Math.floor(bar[0] / 86400)
      const typical = (bar[2] + bar[3] + v) / 3
      const usd = (day === session ? dollars : 0) + bar[5]
      const units = (day === session ? quantity : 0) + bar[5] / typical
      vwap[i] = units ? usd / units : NaN
      if (closed) {
        day = session
        dollars = usd
        quantity = units
      }
    }
    if (rsi) {
      const d = i ? v - bars[i - 1][4] : 0
      const gain = (i <= 14 ? up : (up * 13) / 14) + Math.max(d, 0) / 14
      const loss = (i <= 14 ? down : (down * 13) / 14) + Math.max(-d, 0) / 14
      rsi[i] = i < 14 ? NaN : !loss ? (gain ? 100 : 50) : 100 * (gain / (gain + loss))
      if (closed) {
        up = gain
        down = loss
      }
    }
    if (macd) {
      const a = i ? ema(short, v, 12) : v,
        b = i ? ema(long, v, 26) : v
      macd[i] = a - b
      signal![i] = i ? ema(signal![i - 1], macd[i], 9) : 0
      if (closed) {
        short = a
        long = b
      }
    }
  }
  for (let i = 0; i <= last; i++) sample(i)
  return { values, refresh: () => sample(last) }
}
