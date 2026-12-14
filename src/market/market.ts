import { assets, usdc, symbols, type Ticker } from './assets.ts'
import { frames, candleIndex, frameKeys, type Frame, type Candle } from './timeline.ts'

interface Tick {
  price: number
  tickTime?: number
  slot?: number
}
export interface Quote extends Tick {
  updated: number
  open: number
  high: number
  low: number
  volume: number
  range?: Candle
  fastTime?: number
  changeTime?: number
}
interface History {
  bars: Candle[]
  updated: number
  extending?: boolean
}
interface SourceCandle {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}
interface Price {
  usdPrice: number
  blockId: number
  priceChange24h: number
}
declare const __OVERVIEW_JSON__: string
declare const __SNAPSHOTS__: boolean
declare global {
  interface Navigator {
    readonly connection?: { readonly saveData?: boolean }
  }
}

const mints = [usdc, ...symbols.map((s) => assets[s].mint)].join(',')
export const usdPrices = (ids: string, timeout?: number) =>
  json<Record<string, Price>>('https://api.jup.ag/price/v3?ids=' + ids, 'auto', timeout)
const intervals = { m: 'MINUTE', h: 'HOUR', D: 'DAY', W: 'WEEK' }
const empty: Candle[] = []
export const intervalName = (frame: Frame) =>
  parseInt(frame) + '_' + intervals[frame.at(-1)! as keyof typeof intervals]
export const snapshotPath = (symbol: Ticker, frame: Frame) =>
  'data/' + symbol + '-' + intervalName(frame) + '.json'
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
async function json<T>(
  url: string,
  priority: RequestPriority = 'auto',
  timeout = 8000,
  signal?: AbortSignal,
): Promise<T> {
  const deadline = AbortSignal.timeout(timeout)
  const res = await fetch(url, {
    priority,
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  })
  if (!res.ok) throw Error('Market data unavailable')
  return res.json()
}
export async function candles(
  symbol: Ticker,
  interval: string,
  count: number,
  to = Date.now(),
  timeout?: number,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({
    interval,
    to: new Date(to).toISOString(),
    candles: String(count),
  })
  const data = await json<{ candles: SourceCandle[] }>(
    `https://datapi.jup.ag/v2/charts/${assets[symbol].mint}?${params}`,
    'auto',
    timeout,
    signal,
  )
  return data.candles
}
export function updateBar(bars: Candle[], step: number, price: number, time: number, range?: Candle) {
  let bar = bars.at(-1)!
  const elapsed = time - bar[0]
  if (elapsed < 0 || elapsed >= 2 * step) return false
  const rollover = elapsed >= step
  if (rollover) {
    const open = range && time === bar[0] + step ? range[1] : bar[4]
    bar = [bar[0] + step, open, open, open, open, 0]
    bars.push(bar)
  }
  const high = Math.max(bar[2], range?.[2] ?? price)
  const low = Math.min(bar[3], range?.[3] ?? price)
  if (!rollover && bar[4] === price && bar[2] === high && bar[3] === low) return false
  bar[2] = high
  bar[3] = low
  bar[4] = price
  return true
}
export function windowStart(bars: Candle[], seconds = 86400) {
  return candleIndex(bars, bars.at(-1)![0] - seconds) + 1
}
// Reuse the chart's indicator buffers on refresh unless closed candles changed.
function merge(existing: History | undefined, bars: Candle[], step: number) {
  if (!existing?.updated) return bars
  const old = existing.bars
  if (step === 60 && old.length > 400) {
    const midnight = Math.floor(bars.at(-1)![0] / 86400) * 86400
    const end = candleIndex(old, bars[0][0])
    if (old[end]?.[0] === bars[0][0] && bars[0][0] > midnight) {
      const from = candleIndex(old, midnight - 1) + 1
      if (from < end) bars = old.slice(from, end).concat(bars)
    }
  }
  if (old.length !== bars.length || old.at(-1)![0] !== bars.at(-1)![0]) return bars
  for (let i = 0; i < bars.length - 1; i++) {
    for (let j = 0; j < 6; j++) if (old[i][j] !== bars[i][j]) return bars
  }
  old[old.length - 1] = bars.at(-1)!
  return old
}
export function stats(bars: Candle[]) {
  const first = windowStart(bars)
  let high = -Infinity,
    low = Infinity,
    volume = 0
  for (let i = first; i < bars.length; i++) {
    high = Math.max(high, bars[i][2])
    low = Math.min(low, bars[i][3])
    volume += bars[i][5]
  }
  return { price: bars.at(-1)![4], open: bars[first][1], high, low, volume }
}
export const row = (c: SourceCandle): Candle => [c.time, c.open, c.high, c.low, c.close, c.volume]
const lifetime = 15000
const validPrice = (p: Price) =>
  Number.isFinite(p?.usdPrice) && p.usdPrice > 0 && Number.isSafeInteger(p.blockId) && p.blockId > 0
export const validUntil = (q?: Tick) => (q?.tickTime ?? NaN) + lifetime
export const fresh = (q?: Tick) => (q && Date.now() < validUntil(q) ? q.price : undefined)

export class Market {
  cache = new Map<string, History>()
  symbol!: Ticker
  frame!: Frame
  key!: string
  cash?: Tick
  private fetching = false
  private reading?: AbortController
  private retryAfter = 0
  private readonly update: () => void
  private readonly tick: (s: Ticker, price: number) => void
  quotes: Partial<Record<Ticker, Quote>> =
    typeof __OVERVIEW_JSON__ === 'undefined' ? {} : JSON.parse(__OVERVIEW_JSON__)
  pending = new Set<string>()
  constructor(update: Market['update'], tick: Market['tick']) {
    this.update = update
    this.tick = tick
  }
  get bars() {
    return this.current?.bars || empty
  }
  get current() {
    return this.cache.get(this.key)
  }
  select(symbol: Ticker, frame: Frame) {
    const switched = this.symbol && this.symbol !== symbol
    this.symbol = symbol
    this.frame = frame
    this.key = symbol + frame
    this.load(symbol, frame)
    if (frame !== '15m') this.load(symbol, '15m')
    if (switched) {
      this.reading?.abort()
      this.reading = undefined
      this.latest()
    }
    this.update()
  }
  snapshots = new Set<string>()
  async warm(symbol: Ticker, frame: Frame) {
    if (typeof __SNAPSHOTS__ !== 'undefined' && !__SNAPSHOTS__) return
    const key = symbol + frame
    if (this.cache.has(key) || this.snapshots.has(key)) return
    this.snapshots.add(key)
    try {
      const bars = await json<unknown>(
        '/' + snapshotPath(symbol, frame),
        key === this.key ? 'high' : 'low',
      )
      if (!this.cache.has(key) && normalize(bars, frames[frame])) {
        this.cache.set(key, { bars, updated: 0 })
        if (key === this.key || frame === '15m') this.update()
      }
    } catch {
      /* Fresh charts still load independently. */
    } finally {
      this.snapshots.delete(key)
      if (key === this.key && !this.pending.has(key) && !this.current) this.update()
    }
  }
  async load(symbol: Ticker, frame: Frame, refresh = false) {
    const key = symbol + frame,
      existing = this.cache.get(key)
    if (this.pending.has(key) || (!refresh && existing && Date.now() - existing.updated < 15000)) return
    this.pending.add(key)
    if (!existing) this.warm(symbol, frame)
    try {
      const data = await candles(symbol, intervalName(frame), 400)
      const bars = data.map(row)
      const step = frames[frame]
      if (!normalize(bars, step)) return
      const updated = Date.now(),
        last = bars.at(-1)!
      const age = updated / 1000 - last[0]
      if (age < -1 || age >= step + Math.min(120, step)) return
      const old = this.quotes[symbol],
        hasNewerTick =
          old?.tickTime !== undefined && old.tickTime > updated - 5000 && old.tickTime >= last[0] * 1000
      if (hasNewerTick) updateBar(bars, step, old.price, old.tickTime! / 1000, old.range)
      if (existing?.updated && existing.bars.at(-1)![0] > bars.at(-1)![0]) return
      this.cache.set(key, { bars: merge(existing, bars, step), updated })
      if (frame === '15m') {
        // History must not reset the block watermark. A fast tick does not refresh the 24h change.
        const q: Quote = { ...stats(bars), updated, slot: old?.slot, changeTime: old?.changeTime }
        if (
          old?.slot &&
          Number.isFinite(old.open) &&
          updated - (old.changeTime ?? old.tickTime ?? 0) < lifetime
        )
          q.open = old.open
        if (hasNewerTick)
          Object.assign(q, {
            tickTime: old.tickTime,
            fastTime: old.fastTime,
            range: old.range,
          })
        this.quotes[symbol] = q
      }
    } catch {
      /* Keep the labeled snapshot or the last successful response. */
    } finally {
      this.pending.delete(key)
      if (key === this.key || frame === '15m') this.update()
    }
  }
  // Only one-minute VWAP can need more than the normal 400 candles for today.
  async extendSession() {
    const entry = this.current
    if (!entry?.updated || entry.extending || this.frame !== '1m') return
    const bars = entry.bars
    const midnight = Math.floor(bars.at(-1)![0] / 86400) * 86400
    if (bars[0][0] <= midnight) return
    entry.extending = true
    let before = bars[0][0],
      prefix: Candle[] = []
    try {
      for (let page = 0; page < 3 && before > midnight; page++) {
        const data = await candles(this.symbol, '1_MINUTE', 400, before * 1000 - 1)
        if (entry !== this.current) return
        const older = data.map(row).filter((b) => b[0] < before)
        if (!normalize(older, 60) || (before - older.at(-1)![0]) % 60) break
        before = older[0][0]
        prefix = older.concat(prefix)
      }
      if (prefix.length) {
        entry.bars = prefix.filter((b) => b[0] >= midnight).concat(bars)
        this.update()
      }
    } catch {
      // Keep the partial-session label until the next market refresh.
    }
  }
  async poll() {
    if (document.hidden || this.fetching) return
    this.fetching = true
    try {
      const requested = Date.now()
      const prices = await usdPrices(mints)
      const cash = prices[usdc]
      if (validPrice(cash) && cash.blockId > (this.cash?.slot ?? 0))
        this.cash = { price: cash.usdPrice, tickTime: requested, slot: cash.blockId }
      for (const s of symbols) {
        const p = prices[assets[s].mint]
        if (!validPrice(p)) continue
        // A fresh checkout has no saved candles. Keep missing daily stats unknown.
        const q = (this.quotes[s] ??= {
          price: p.usdPrice,
          updated: 0,
          open: NaN,
          high: NaN,
          low: NaN,
          volume: NaN,
        })
        if (p.blockId < (q.slot ?? 0)) continue
        // A same-block correction can fix metadata but cannot renew a price.
        const repeat = p.blockId === q.slot
        if (repeat && (q.range || fresh(q) !== p.usdPrice)) continue
        q.slot = p.blockId
        if (!repeat) q.changeTime ??= 0
        if (Number.isFinite(p.priceChange24h) && p.priceChange24h > -100) {
          const open = p.usdPrice / (1 + p.priceChange24h / 100)
          if (Number.isFinite(open) && open > 0) {
            q.open = open
            q.changeTime = repeat ? q.tickTime : requested
          }
        }
        if (repeat || (s === this.symbol && Date.now() - (q.fastTime ?? 0) < 4000)) continue
        this.applyPrice(s, p.usdPrice, requested)
      }
      this.update()
    } catch {
      /* Status expires automatically. */
    } finally {
      this.fetching = false
    }
  }
  applyPrice(s: Ticker, price: number, time = Date.now(), range?: Candle) {
    const q = this.quotes[s]
    if (
      !q ||
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isFinite(time) ||
      time < (q.tickTime ?? -Infinity)
    )
      return false
    let changed = q.price !== price || fresh(q) === undefined
    q.price = price
    q.tickTime = time
    q.range = range
    if (range) q.fastTime = time
    q.high = Math.max(q.high, range?.[2] ?? price)
    q.low = Math.min(q.low, range?.[3] ?? price)
    for (const f of frameKeys) {
      const entry = this.cache.get(s + f)
      if (!entry?.updated) continue
      const size = entry.bars.length
      if (updateBar(entry.bars, frames[f], price, time / 1000, range)) {
        changed = true
        if (f === '15m' && size !== entry.bars.length) {
          const { high, low, volume } = stats(entry.bars)
          Object.assign(q, { high, low, volume })
        }
      }
    }
    this.tick(s, price)
    return changed
  }
  // The list can use batched prices. Only the visible symbol needs one-second candles.
  async latest() {
    if (
      document.hidden ||
      this.reading ||
      navigator.connection?.saveData ||
      Date.now() < this.retryAfter
    )
      return
    const s = this.symbol
    const request = new AbortController()
    this.reading = request
    try {
      const b = (await candles(s, '1_SECOND', 2, Date.now(), 3000, request.signal)).at(-1)
      if (this.reading !== request || !b) return
      const range = row(b)
      const age = Date.now() / 1000 - b.time
      if (!normalize([range], 1) || age < -1 || age > 8) return
      if (this.applyPrice(s, b.close, b.time * 1000, range)) this.update()
    } catch {
      if (this.reading === request) this.retryAfter = Date.now() + 15000
    } finally {
      if (this.reading === request) this.reading = undefined
    }
  }
  start(watched: () => Ticker[]) {
    const refresh = () => {
      if (document.hidden) return
      this.load(this.symbol, this.frame, true)
      if (this.frame !== '15m') this.load(this.symbol, '15m')
      for (const s of watched()) if (s !== this.symbol) this.load(s, '15m')
    }
    this.poll()
    setInterval(() => this.latest(), 1000)
    setInterval(() => this.poll(), 5000)
    setInterval(refresh, 30000)
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this.poll()
        this.latest()
        refresh()
      }
    })
  }
}
