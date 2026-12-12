import { assets } from './assets.js'
export const symbols = Object.keys(assets)
export const frames = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1D': 86400,
  '1W': 604800,
}
export const periods = {
  '1D': ['15m', 96],
  '5D': ['1h', 120],
  '1M': ['4h', 180],
  '3M': ['1D', 90],
  '6M': ['1D', 180],
  '1Y': ['1D', 365],
  All: ['1W', 400],
}
export function candleIndex(bars, time) {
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
export function timeline(bars, step) {
  const first = bars[0][0],
    last = bars.length - 1
  if (bars[last][0] === first + step * last)
    return { time: (i) => first + i * step, index: (t) => (t - first) / step }
  const width = (i) => (i < last ? bars[i + 1][0] - bars[i][0] : step)
  return {
    sparse: bars,
    time(position) {
      if (position < 0) return first + position * step
      const i = Math.min(last, Math.floor(position))
      return bars[i][0] + (position - i) * width(i)
    },
    index(t) {
      const i = candleIndex(bars, t)
      return i < 0 ? (t - first) / step : i + (t - bars[i][0]) / width(i)
    },
  }
}
const formats = new Map()
export function number(value, n = 2) {
  if (!Number.isFinite(value)) return '—'
  if (!formats.has(n))
    formats.set(
      n,
      new Intl.NumberFormat('en-US', { minimumFractionDigits: n, maximumFractionDigits: n }),
    )
  return formats.get(n).format(value)
}
export const money = (v, digits = 2) =>
  Number.isFinite(v) ? (v < 0 ? '-$' : '$') + number(Math.abs(v), digits) : '—'
export const price = (sym, v) => money(v, assets[sym].digits)
export const percent = (v) => (Number.isFinite(v) ? (v >= 0 ? '+' : '') + number(v || 0) + '%' : '—')
export const compact = (v) =>
  v >= 1e9
    ? number(v / 1e9) + 'B'
    : v >= 1e6
      ? number(v / 1e6) + 'M'
      : v >= 1e3
        ? number(v / 1e3) + 'K'
        : number(v)
export const clamp = (v, min, max) => Math.max(min, Math.min(max, v))
export const val = (s) => (/^\d*\.?\d+$/.test(s) && Number.isFinite(+s) ? +s : 0)
const storageKey = (key) => 'wyklo:' + key
export const read = (k, fallback) => {
  try {
    const value = localStorage.getItem(storageKey(k))
    if (value !== null) return JSON.parse(value) ?? fallback
    // Migrate pre-rename settings on the same origin without overwriting newer values.
    const legacy = 'vt:' + k
    const previous = JSON.parse(localStorage.getItem(legacy))
    if (previous != null && save(k, previous)) localStorage.removeItem(legacy)
    return previous ?? fallback
  } catch {
    return fallback
  }
}
export const save = (k, v) => {
  try {
    localStorage.setItem(storageKey(k), JSON.stringify(v))
  } catch {
    return false
  }
  return true
}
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
function rolling(bars, period, average, upper, lower) {
  const means = new Float64Array(period)
  const sums = upper && new Float64Array(period)
  let mean = 0,
    sum = 0
  return (i, v, closed) => {
    const n = (i % period) + 1
    const delta = v - mean
    const next = mean + delta / n
    const squared = sums ? sum + (delta * delta * (n - 1)) / n : 0
    if (i < period - 1) {
      average[i] = NaN
      if (sums) upper[i] = lower[i] = NaN
    } else {
      const m = period - n
      const diff = means[m] - next
      const mid = next + (diff * m) / period
      average[i] = mid
      if (sums) {
        const variance = (squared + sums[m] + (diff * diff * n * m) / period) / period
        const width = 2 * Math.sqrt(variance)
        upper[i] = mid + width
        lower[i] = mid - width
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
export function createSeries(bars, enabled) {
  const values = {}
  const last = bars.length - 1
  const keys = enabled.filter((k) => k !== 'volume')
  if (!keys.length || last < 0) return { values, refresh() {} }
  if (keys.includes('bands')) keys.push('upper', 'lower')
  if (keys.includes('macd')) keys.push('signal')
  const buffer = new ArrayBuffer(keys.length * bars.length * 8)
  keys.forEach((key, i) => {
    values[key] = new Float64Array(buffer, i * bars.length * 8, bars.length)
  })
  const { fast, slow, sma, bands, upper, lower, vwap, rsi, macd, signal } = values
  const ema = (prev, v, n) => prev + ((v - prev) * 2) / (n + 1)
  let short = bars[0][4],
    long = short,
    up = 0,
    down = 0
  let day = -1,
    dollars = 0,
    quantity = 0
  const average = sma && rolling(bars, 50, sma)
  const envelope = bands && rolling(bars, 20, bands, upper, lower)
  function sample(i) {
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
      signal[i] = i ? ema(signal[i - 1], macd[i], 9) : 0
      if (closed) {
        short = a
        long = b
      }
    }
  }
  for (let i = 0; i <= last; i++) sample(i)
  return { values, refresh: () => sample(last) }
}
export const compute = (bars, enabled) => createSeries(bars, enabled).values
export const tradeValue = (o) => (o.buy ? o.amount : o.amount * (o.mark || o.limit))
export const newAccount = () => ({ funds: { USD: 10000 }, orders: [], history: [] })
// Remove only floating-point dust relative to the original balance.
function remainder(funds, spent) {
  const rest = funds - spent
  return rest <= funds * Number.EPSILON * 4 ? 0 : rest
}
export function available(account, unit) {
  const reserved = account.orders.reduce(
    (sum, o) => sum + (unit === (o.buy ? 'USD' : o.symbol) ? o.amount : 0),
    0,
  )
  return remainder(account.funds[unit] || 0, reserved)
}
function fill(account, order, mark) {
  const { symbol, amount, buy } = order,
    from = buy ? 'USD' : symbol,
    to = buy ? symbol : 'USD'
  const receive = buy ? amount / mark : amount * mark
  const balance = account.funds[to] || 0
  if (!(receive > 0 && Number.isFinite(balance + receive) && balance + receive > balance)) return false
  const left = remainder(account.funds[from], amount)
  if (!(left < account.funds[from])) return false
  account.funds[from] = left
  account.funds[to] = balance + receive
  account.history.unshift({ ...order, mark, receive, at: Date.now() })
  account.history.length = Math.min(200, account.history.length)
  return true
}
function crosses(o, mark) {
  return !o.limit || (o.buy ? o.limit >= mark : o.limit <= mark)
}
// Paper requests use dollars. The ledger reserves asset quantities for sells.
export function paperSize(account, symbol, buy, dollars, price, fraction) {
  const balance = available(account, buy ? 'USD' : symbol)
  if (fraction) {
    if (!(fraction > 0 && fraction <= 1)) throw Error('Invalid fraction')
    return balance * fraction
  }
  if (buy) return dollars
  if (!(price > 0 && Number.isFinite(price))) throw Error('Price unavailable')
  return dollars / price
}
export function place(account, order, mark) {
  const { symbol, amount, buy, limit } = order,
    unit = buy ? 'USD' : symbol
  if (!(mark > 0 && Number.isFinite(mark))) throw Error('Price unavailable')
  if (
    !Object.hasOwn(assets, symbol) ||
    typeof buy !== 'boolean' ||
    !(Number.isFinite(amount) && amount > 0 && Number.isFinite(limit) && limit >= 0)
  )
    throw Error('Invalid order')
  const balance = available(account, unit)
  if (amount > balance) {
    if (!balance || remainder(amount, balance)) throw Error('Insufficient ' + unit + ' balance')
    order = { ...order, amount: balance }
  }
  if (crosses(order, mark)) {
    if (!fill(account, order, mark)) throw Error('Amount outside the supported range')
    return 'Paper order filled'
  }
  account.orders.push(order)
  return 'Paper limit order placed'
}
export function settle(account, symbol, mark) {
  if (!account.orders.length || !(mark > 0 && Number.isFinite(mark))) return 0
  const n = account.orders.length
  account.orders = account.orders.filter((o) => {
    if (o.symbol !== symbol || !crosses(o, mark)) return true
    return !fill(account, o, mark)
  })
  return n - account.orders.length
}
