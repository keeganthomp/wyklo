import { serverTime, setServerTime } from '../shared/clock.ts'
import { keys } from '../shared/keys.ts'
import { assets, isTicker, listed, type Ticker } from './assets.ts'
import { candles, charts, decodeHistory, livePrices, type ChartHistory } from './feed.ts'
import {
  frames,
  candleIndex,
  isFrame,
  latestCandle,
  daySeconds,
  hasTrades,
  pageOf,
  reachSize,
  warmupSize,
  frameKeys,
  historySize,
  normalize,
  trim,
  settledMs,
  validWarmup,
  type Frame,
  type Candle,
} from './timeline.ts'

export interface Quote {
  price: number
  tickTime?: number
  updated: number
  // How many shares of a stock one token counts as, if not one.
  shares?: number
  open: number
  high: number
  low: number
  volume: number
}
// How many units people see for each whole token: shares of a stock, and one of anything else. A
// stock's count arrives with its prices. Until then nothing can say what a balance is worth.
export const unitsPer = (symbol: Ticker, quote?: Quote) => (assets[symbol].stock ? quote?.shares : 1)

interface History {
  bars: Candle[]
  warmup: number[]
  // When this tab last read it, and when the server did. Zero marks a saved copy.
  updated: number
  known: number
  // When the provider last answered. Candles that finished before this are final.
  confirmed: number
  // Set once someone scrolls back. The oldest candles read settle the averages
  // unseen, until a page before them arrives and they can be shown.
  older?: Candle[]
  // It goes back to the market's first candle.
  whole?: boolean
}
// One on its way in, which may already hold older candles.
type Chart = ChartHistory & Partial<History>
interface HistoryRequest {
  controller: AbortController
  done: Promise<void>
  kind: 'active' | 'watch' | 'warm'
}
declare global {
  interface Navigator {
    readonly connection?: { readonly saveData?: boolean }
  }
}

const watchConcurrency = 2
const olderRetryMs = 5000
const empty: never[] = []
export const savedPath = (symbol: Ticker, frame: Frame) => '/data/' + symbol + '-' + frame + '.json'
function updateBar({ bars, known }: History, step: number, price: number, time: number) {
  let bar = bars.at(-1)!
  const elapsed = Math.floor((time - bar[0]) / step)
  if (elapsed < 0) return false
  // An interval can pass without a trade. Only skip it if history was read since,
  // so returning to a sleeping tab never hides candles it has not loaded.
  if (elapsed > 1 && known < bar[0] + (elapsed - 1) * step) return false
  if (elapsed) {
    const open = bar[4]
    bar = [bar[0] + elapsed * step, open, open, open, open, 0]
    bars.push(bar)
  }
  const high = Math.max(bar[2], price)
  const low = Math.min(bar[3], price)
  if (!elapsed && bar[4] === price && bar[2] === high && bar[3] === low) return false
  bar[2] = high
  bar[3] = low
  bar[4] = price
  return true
}
const oldest = ({ bars, older }: History) => (older?.[0] ?? bars[0])[0]
const canReach = ({ bars, whole }: Chart, time: number, step: number) =>
  !whole && time < bars[0][0] && bars[0][0] - time <= reachSize * step
// Enough candles before a time to center it and settle the averages.
const before = (time: number, step: number) => time - (warmupSize + historySize / 2) * step

// Read back from the oldest candle held to an earlier time, and further if trades were sparse.
async function readOlder(
  symbol: Ticker,
  frame: Frame,
  end: number,
  from: number,
  signal: AbortSignal,
): Promise<Pick<History, 'bars' | 'whole'>> {
  const step = frames[frame]
  const bars: Candle[] = []
  let page = pageOf(end - 1, step)
  let last = pageOf(from, step)
  for (;;) {
    const pages: Promise<{ bars: Candle[] }>[] = []
    for (; page >= last && hasTrades(page, step); page--)
      pages.push(candles(symbol, frame, { signal, page }))
    const read = (await Promise.all(pages)).map((p) => p.bars)
    bars.unshift(...read.toReversed().flat())
    const whole = !read.at(-1)?.length || !hasTrades(page, step)
    const found = bars.filter((b) => b[0] < end)
    if (!whole && found.length < 2 * warmupSize) {
      last = page
      continue
    }
    if (found.length && (!normalize(found, step) || (end - found[0][0]) % step))
      throw Error('Invalid history')
    return { bars: found, whole }
  }
}
function prepend<T extends Chart>(entry: T, { bars, whole }: Awaited<ReturnType<typeof readOlder>>) {
  const all = bars.concat(entry.older ?? [], entry.bars)
  const older = whole ? [] : all.slice(0, warmupSize)
  return { ...entry, older, whole, ...trim(all, [], all.length - older.length) }
}
// A refresh only brings the newest candles. Keep the ones someone scrolled back to.
function join(held: History | undefined, next: History, step: number): History {
  const first = next.bars[0][0]
  if (!held?.older || held.bars.at(-1)![0] < first - step) return next
  const kept = held.bars.slice(0, candleIndex(held.bars, first - 1) + 1)
  const { older, whole, warmup } = held
  return { ...next, older, whole, warmup, bars: kept.concat(next.bars) }
}
export function windowStart(bars: Candle[], seconds = daySeconds) {
  return candleIndex(bars, bars.at(-1)![0] - seconds) + 1
}
// Reuse the chart's indicator buffers on refresh unless closed candles changed.
function merge(existing: History | undefined, { bars, warmup }: History) {
  if (!existing?.updated) return bars
  const old = existing.bars
  if (existing.warmup.length !== warmup.length) return bars
  if (old.length !== bars.length || old.at(-1)![0] !== bars.at(-1)![0]) return bars
  for (let i = 0; i < bars.length - 1; i++) {
    for (let j = 0; j < 7; j++) if (old[i][j] !== bars[i][j]) return bars
  }
  old[old.length - 1] = bars.at(-1)!
  return old
}
export function stats(bars: Candle[]) {
  const first = windowStart(bars)
  let high = -Infinity
  let low = Infinity
  let volume = 0
  for (let i = first; i < bars.length; i++) {
    high = Math.max(high, bars[i][2])
    low = Math.min(low, bars[i][3])
    volume += bars[i][5]
  }
  return { price: bars.at(-1)![4], open: bars[first][1], high, low, volume }
}
const lifetime = 15000
const refreshMs = 30000
// Losing a few seconds of prices to a reconnection is fine. After longer, read every candle again.
const breakMs = 10000
// Someone who stays this long on a chart may well open the ones beside it.
const settleMs = 1000
export const validUntil = (q?: Pick<Quote, 'tickTime'>) => (q?.tickTime ?? NaN) + lifetime
export const fresh = (q?: Pick<Quote, 'price' | 'tickTime'>) =>
  q && Date.now() < validUntil(q) ? q.price : undefined
const backgroundAllowed = () => !globalThis.document?.hidden && !navigator.connection?.saveData

// Only public candles go here. Keep one small response per supported market and
// interval, outside the storage used by the paper ledger and private drawings.
export const chartCache = 'wyklo-charts-v1'
function recentHistory(bars: Candle[], step: number, now = Date.now()) {
  if (!normalize(bars, step)) return false
  const age = now / 1000 - bars.at(-1)![0]
  return age >= -1 && age < step + Math.min(120, step)
}

export async function rememberBars(symbol: Ticker, frame: Frame, bars: Candle[], warmup: number[] = []) {
  try {
    const saved = Date.now()
    const cache = await caches.open(chartCache)
    await cache.put(
      savedPath(symbol, frame),
      Response.json({ saved, ...trim(bars, warmup, historySize) }),
    )
  } catch {
    // Private browsing and quota limits must not affect the feed.
  }
}

async function savedBars(path: string, step: number) {
  const cache = await caches.open(chartCache)
  const response = await cache.match(path)
  if (!response) return
  const { saved, bars, warmup } = await response.json()
  const age = Date.now() - saved
  if (
    !Number.isSafeInteger(saved) ||
    age < 0 ||
    age >= 3600000 ||
    !Array.isArray(bars) ||
    bars.length > historySize
  )
    return
  if (!recentHistory(bars, step, saved)) return
  return { bars, warmup: validWarmup(warmup) ? warmup : [] }
}

export class Market {
  cache = new Map<string, History>()
  symbol!: Ticker
  frame!: Frame
  key!: string
  private readonly live = livePrices((prices) => this.receive(prices), {
    shares: (shares: Partial<Record<Ticker, number>>) => this.receiveShares(shares),
    opens: (opens: Partial<Record<Ticker, number>>) => this.receiveOpens(opens),
    time: (ms: number) => {
      if (!Number.isFinite(ms)) return
      setServerTime(ms)
      if (ms - this.heard > breakMs) this.since = ms
      this.heard = ms
    },
  })
  // Live prices have arrived without a break since then, by the server's clock.
  private since = Infinity
  private heard = -Infinity
  private shares: Partial<Record<Ticker, number>> = {}
  // Every market's price 24 hours ago, whether or not its chart has loaded.
  private readonly opens: Partial<Record<Ticker, number>> = {}
  private readonly update: () => void
  private readonly tick: (s: Ticker, price: number) => void
  quotes: Partial<Record<Ticker, Quote>> = {}
  pending = new Map<string, HistoryRequest>()
  private warmTimer?: ReturnType<typeof setTimeout>
  private warmStarts: number[] = []
  private prepareTimer?: ReturnType<typeof setTimeout>
  private readonly prepared = new Map<Ticker | Frame, Promise<void>>()
  // When a batch came back short. The server is reading the rest, so ask once more.
  private readonly short = new Map<Ticker | Frame, number>()
  private watchQueue: [Ticker, Frame][] = []
  // A time the selected chart has to include before it appears.
  private goal?: number
  private reading?: { controller: AbortController; done: Promise<void> }
  private olderFailed = -Infinity
  // Set where nobody can switch charts, so none are sent ahead.
  private readonly single: boolean
  private refreshTimer?: ReturnType<typeof setInterval>
  constructor(update: Market['update'], tick: Market['tick'] = () => {}, single = false) {
    this.update = update
    this.tick = tick
    this.single = single
  }
  get bars() {
    return this.current?.bars || empty
  }
  get whole() {
    return this.current?.whole
  }
  get confirmed() {
    return this.current?.confirmed ?? 0
  }
  get warmup() {
    return this.current?.warmup || empty
  }
  get current() {
    return this.cache.get(this.key)
  }
  select(symbol: Ticker, frame: Frame, goal?: number) {
    this.symbol = symbol
    this.frame = frame
    this.key = symbol + frame
    this.goal = goal
    this.reading?.controller.abort()
    this.reading = undefined
    this.olderFailed = -Infinity
    const held = this.current
    if (held && goal !== undefined && canReach(held, goal, frames[frame])) this.cache.delete(this.key)
    this.cancelWarm()
    this.watchQueue = []
    this.abortUnused()
    // Race the selected request, even when a hover already started it.
    // A saved copy is too short to hold an earlier time.
    if (goal === undefined) void this.restore(symbol, frame)
    this.load(symbol, frame)
    if (frame !== '15m') this.load(symbol, '15m')
    clearTimeout(this.prepareTimer)
    this.prepareTimer = setTimeout(() => this.prepareNext(), settleMs)
    this.update()
  }
  get olderState() {
    if (this.reading) return 'loading'
    return Date.now() - this.olderFailed < olderRetryMs ? 'failed' : undefined
  }
  // Safe to call on every paint. One read runs at a time, and a failure waits before the next.
  older() {
    const { current, frame } = this
    // A chart sent ahead is short until its full read arrives.
    if (!current?.updated || !current.known || current.whole || this.olderState) return
    const step = frames[frame]
    void this.extend(current, oldest(current) - 2 * warmupSize * step)
  }
  // Bring an earlier time into the selected chart. False if it is too far back or unavailable.
  async reach(time: number) {
    const { key, frame } = this
    await this.reading?.done
    const { current } = this
    const step = frames[frame]
    if (key !== this.key || !current) return false
    if (canReach(current, time, step)) await this.extend(current, before(time, step))
    return key === this.key && this.bars[0][0] <= time
  }
  private extend(entry: History, from: number) {
    const { symbol, frame, key } = this
    const end = oldest(entry)
    const controller = new AbortController()
    const { signal } = controller
    const read = async () => {
      try {
        const more = await readOlder(symbol, frame, end, from, signal)
        const held = this.cache.get(key)
        // A refresh can move the oldest candle meanwhile. The next paint asks again.
        if (!signal.aborted && held && oldest(held) === end) this.cache.set(key, prepend(held, more))
      } catch {
        if (!signal.aborted) this.olderFailed = Date.now()
      } finally {
        if (!signal.aborted) {
          this.reading = undefined
          this.update()
        }
      }
    }
    const done = read()
    this.reading = { controller, done }
    return done
  }
  // Keep the new chart and its daily summary, including any speculative read
  // the user just chose. Remove obsolete entries before a rapid switch back.
  private abortUnused(kind?: 'warm' | 'watch') {
    for (const [key, request] of this.pending) {
      if (kind ? request.kind !== kind : key === this.key || key === this.symbol + '15m') continue
      this.pending.delete(key)
      request.controller.abort()
    }
  }
  cancelWarm() {
    clearTimeout(this.warmTimer)
  }
  // Share one speculation budget between watchlist neighbours and direct intent.
  private reserveWarm() {
    const now = Date.now()
    this.warmStarts = this.warmStarts.filter((t) => now - t < lifetime)
    if (this.warmStarts.length >= 4) return false
    this.warmStarts.push(now)
    return true
  }
  async warm(symbol: Ticker, frame: Frame, immediate = false) {
    this.cancelWarm()
    const key = symbol + frame
    const needed = () =>
      key !== this.key && !this.cache.has(key) && !this.pending.has(key) && backgroundAllowed()
    if (!needed()) return
    // A pointer crossing the toolbar is not a request for every interval.
    // Replace the previous pointer intent, up to four starts per 15 seconds.
    const start = () => {
      if (!needed() || !this.reserveWarm()) return
      this.abortUnused('warm')
      return this.load(symbol, frame, false, 'warm')
    }
    if (immediate) await start()
    else this.warmTimer = setTimeout(start, 90)
  }
  // What someone is likely to open from here: the watchlist and its small charts, another market
  // or another interval.
  private prepareNext() {
    if (this.single) return
    void this.prepare('15m')
    void this.prepare(this.frame)
    void this.prepare(this.symbol)
  }
  // Bring every interval of a market, or every market on an interval, before anyone asks for it.
  // Opening one still reads it in full.
  async prepare(name: Ticker | Frame) {
    if (!backgroundAllowed()) return
    const started = this.prepared.get(name) ?? this.bring(name)
    this.prepared.set(name, started)
    await started
  }
  private async bring(name: Ticker | Frame, again = false) {
    let missing = isFrame(name) ? listed.length : frameKeys.length
    try {
      for (const [key, chart] of Object.entries(await charts(name))) {
        const [symbol, frame] = isFrame(name) ? [key, name] : [name, key]
        // Take turns with the chart being drawn.
        await new Promise((resolve) => setTimeout(resolve))
        if (!isTicker(symbol) || !isFrame(frame)) continue
        if (this.cache.get(symbol + frame)?.updated) {
          missing--
          continue
        }
        const history = decodeHistory(chart)
        if (!normalize(history.bars, frames[frame])) continue
        if (this.hold(symbol, frame, { ...history, known: 0 }, Date.now() - lifetime)) missing--
        this.update()
      }
      if (missing > 0 && !again) this.short.set(name, Date.now())
    } catch {
      this.prepared.delete(name)
    }
  }
  // A press can start the first batch. Only a click queues the rest of the list.
  primeWatch(symbolsToShow: Ticker[]) {
    if (!backgroundAllowed()) return
    for (const symbol of symbolsToShow) {
      if (this.pending.size >= watchConcurrency) break
      const key = symbol + '15m'
      if (symbol === this.symbol || this.cache.has(key) || this.pending.has(key)) continue
      if (!this.reserveWarm()) break
      this.load(symbol, '15m', false, 'watch')
    }
  }
  watch(symbolsToShow: Ticker[], frameFor?: (symbol: Ticker) => Frame) {
    this.watchQueue = []
    if (!symbolsToShow.length || !backgroundAllowed()) return this.abortUnused('watch')
    const rows = new Set(symbolsToShow)
    // Restore every visible sparkline independently of the network queue.
    // The selected chart handles its own restore, including pinned views.
    for (const symbol of rows) if (symbol + '15m' !== this.key) void this.restore(symbol, '15m')
    const active = this.symbol + '15m'
    if (rows.delete(this.symbol) && frameFor && !this.cache.has(active) && !this.pending.has(active))
      this.watchQueue.push([this.symbol, '15m'])
    if (!rows.size) this.abortUnused('watch')
    const refresh: Ticker[] = []
    const enqueue = (symbol: Ticker, frame: Frame) => {
      const key = symbol + frame
      if (this.pending.get(key)?.kind === 'watch') return
      if (frame === '15m' && this.cache.has(key)) refresh.push(symbol)
      else this.watchQueue.push([symbol, frame])
    }
    // Only opening the list warms adjacent charts. Periodic refreshes need
    // just the 15m sparklines, which often double as the chart itself.
    if (frameFor && rows.size) {
      const i = symbolsToShow.indexOf(this.symbol)
      for (const symbol of [symbolsToShow[i + 1], symbolsToShow[i - 1]]) {
        if (!rows.has(symbol)) continue
        const frame = frameFor(symbol)
        enqueue(symbol, frame)
        if (frame === '15m') rows.delete(symbol)
      }
    }
    // Fill gaps before refreshing charts that already have something to show.
    for (const symbol of rows) enqueue(symbol, '15m')
    for (const symbol of refresh) this.watchQueue.push([symbol, '15m'])
    this.drainWatch()
  }
  // Whether a candle has finished on this interval since the provider last answered.
  behind(symbol: Ticker, frame: Frame) {
    const held = this.cache.get(symbol + frame)
    const closed = latestCandle((serverTime() - settledMs) / 1000, frames[frame]) * 1000 + settledMs
    return !held?.updated || held.confirmed < closed
  }
  // Read it again, so its lines are judged on the same candles its chart opens with.
  keepUp(symbol: Ticker, frame: Frame) {
    const key = symbol + frame
    const now = Date.now()
    if (this.pending.has(key) || now - (this.asked.get(key) ?? 0) < refreshMs) return
    if (this.pending.size >= watchConcurrency || !backgroundAllowed()) return
    this.asked.set(key, now)
    void this.load(symbol, frame, true, 'watch').then(() => this.update())
  }
  // Read back to an earlier time on a chart that isn't open, so a sloped line there can be placed.
  async deepen(symbol: Ticker, frame: Frame, time: number) {
    const key = symbol + frame
    const held = this.cache.get(key)
    const step = frames[frame]
    const again = key + ':older'
    const now = Date.now()
    if (!held?.updated || !canReach(held, time, step) || !backgroundAllowed()) return
    if (now - (this.asked.get(again) ?? 0) < refreshMs) return
    this.asked.set(again, now)
    const end = oldest(held)
    const signal = AbortSignal.timeout(refreshMs)
    const more = await readOlder(symbol, frame, end, before(time, step), signal).catch(() => {})
    const entry = this.cache.get(key)
    if (!more || !entry || oldest(entry) !== end) return
    this.cache.set(key, prepend(entry, more))
    this.update()
  }
  private readonly asked = new Map<string, number>()
  private drainWatch() {
    while (this.watchQueue.length && this.pending.size < watchConcurrency && backgroundAllowed()) {
      const [symbol, frame] = this.watchQueue.shift()!
      if (frame !== '15m') {
        const key = symbol + frame
        if (this.cache.has(key) || this.pending.has(key) || !this.reserveWarm()) continue
      }
      this.load(symbol, frame, false, symbol === this.symbol ? 'active' : 'watch')
    }
  }
  restoring = new Set<string>()
  // Paint this browser's last copy while fresh history is on its way.
  private async restore(symbol: Ticker, frame: Frame) {
    const key = symbol + frame
    if (!('caches' in globalThis) || this.cache.has(key) || this.restoring.has(key)) return
    this.restoring.add(key)
    try {
      const saved = await savedBars(savedPath(symbol, frame), frames[frame])
      if (saved && !this.cache.has(key)) {
        this.cache.set(key, { ...saved, updated: 0, known: 0, confirmed: 0 })
        if (key === this.key || frame === '15m') this.update()
      }
    } catch {
      /* Fresh charts still load independently. */
    } finally {
      this.restoring.delete(key)
      if (key === this.key && !this.pending.has(key) && !this.current) this.update()
    }
  }
  load(symbol: Ticker, frame: Frame, refresh = false, kind: HistoryRequest['kind'] = 'active') {
    const key = symbol + frame
    const existing = this.cache.get(key)
    const current = this.pending.get(key)
    if (current) {
      if (kind === 'active' || current.kind === 'warm') current.kind = kind
      return current.done
    }
    if (!refresh && existing?.updated && Date.now() - existing.updated < lifetime)
      return Promise.resolve()
    const controller = new AbortController()
    const done = this.history(symbol, frame, existing, controller.signal)
    this.pending.set(key, { controller, done, kind })
    return done
  }
  private async history(
    symbol: Ticker,
    frame: Frame,
    existing: History | undefined,
    signal: AbortSignal,
  ) {
    const key = symbol + frame
    try {
      const step = frames[frame]
      const known = existing?.known ?? 0
      const read = await candles(symbol, frame, {
        signal,
        priority: key === this.key ? 'high' : 'low',
        // An unchanged reply lacks the prices since, so only ask for one if they all arrived here.
        cache: known * 1000 >= this.since ? 'no-cache' : 'reload',
      })
      const { bars, warmup } = read
      if (signal.aborted || !normalize(bars, step)) return
      const entry = this.cache.get(key)
      if (entry?.updated && known && read.updated <= known * 1000) {
        entry.updated = Date.now()
        return
      }
      let next: Chart = read
      const { goal } = this
      if (key === this.key && !existing && goal !== undefined && canReach(next, goal, step)) {
        // Without the older candles, the chart still opens at the nearest time.
        const more = await readOlder(symbol, frame, bars[0][0], before(goal, step), signal).catch(
          () => {},
        )
        if (signal.aborted) return
        if (more) next = prepend(next, more)
      }
      if (this.hold(symbol, frame, next) && (key === this.key || frame === '15m'))
        void rememberBars(symbol, frame, bars, warmup)
    } catch {
      /* Keep the saved copy or the last successful response. */
    } finally {
      if (!signal.aborted) {
        this.pending.delete(key)
        if (key === this.key || frame === '15m') this.update()
        this.drainWatch()
      }
    }
  }
  // Take in a chart from the server. Returns whether it was current.
  hold(symbol: Ticker, frame: Frame, chart: Chart, now = Date.now()) {
    const key = symbol + frame
    const step = frames[frame]
    const held = this.cache.get(key)
    // The server keeps its last good copy through an outage. Show it as saved.
    const updated = serverTime(now) - chart.updated < step * 1000 + 120000 ? now : 0
    if (!updated && held) return false
    const { known = chart.updated / 1000, confirmed = 0 } = chart
    const next = join(held, { ...chart, known, updated, confirmed }, step)
    const old = this.quotes[symbol]
    const price = fresh(old)
    if (price !== undefined) updateBar(next, step, price, serverTime(old!.tickTime) / 1000)
    if (held?.updated && held.bars.at(-1)![0] > next.bars.at(-1)![0]) return false
    this.cache.set(key, { ...next, bars: merge(held, next) })
    if (updated && frame === '15m') {
      const q: Quote = { ...stats(chart.bars), updated }
      if (price !== undefined) q.tickTime = old!.tickTime
      q.shares = this.shares[symbol]
      this.quotes[symbol] = q
    }
    return !!updated
  }
  private receive(prices: Partial<Record<Ticker, number>>) {
    for (const [symbol, price] of Object.entries(prices))
      if (isTicker(symbol)) this.applyPrice(symbol, price)
    this.update()
  }
  // A dividend or split changes every candle, so read those charts again.
  private receiveShares(shares: Partial<Record<Ticker, number>>) {
    const old = this.shares
    this.shares = shares
    this.prepared.clear()
    for (const symbol of keys(shares)) {
      if (!old[symbol] || old[symbol] === shares[symbol]) continue
      delete this.quotes[symbol]
      for (const frame of frameKeys) {
        const key = symbol + frame
        this.cache.delete(key)
        this.pending.get(key)?.controller.abort()
        this.pending.delete(key)
      }
      if (symbol === this.symbol) this.select(symbol, this.frame)
    }
  }
  private receiveOpens(opens: Partial<Record<Ticker, number>>) {
    for (const [symbol, open] of Object.entries(opens)) {
      if (!isTicker(symbol) || !Number.isFinite(open) || open <= 0) continue
      this.opens[symbol] = open
      const q = this.quotes[symbol]
      if (q) q.open = open
    }
    this.update()
  }
  applyPrice(s: Ticker, price: number, time = Date.now()) {
    if (!Number.isFinite(price) || price <= 0) return
    // A new browser has no saved candles. Keep missing daily stats unknown,
    // except the 24-hour start, which arrives with live prices.
    const q = (this.quotes[s] ??= {
      price,
      updated: 0,
      open: this.opens[s] ?? NaN,
      high: NaN,
      low: NaN,
      volume: NaN,
    })
    q.price = price
    q.tickTime = time
    q.shares = this.shares[s]
    q.high = Math.max(q.high, price)
    q.low = Math.min(q.low, price)
    for (const f of frameKeys) {
      const key = s + f
      const entry = this.cache.get(key)
      if (!entry?.updated) continue
      const size = entry.bars.length
      if (!updateBar(entry, frames[f], price, serverTime(time) / 1000) || size === entry.bars.length)
        continue
      // Background ticks can run for days without a history refresh. Preserve
      // a full UTC session for VWAP and leave the visible chart's anchors alone.
      const limit = Math.max(historySize, daySeconds / frames[f])
      if (key !== this.key && !entry.older) Object.assign(entry, trim(entry.bars, entry.warmup, limit))
      if (f === '15m') {
        const { open, high, low, volume } = stats(entry.bars)
        Object.assign(q, { open, high, low, volume })
      }
    }
    this.tick(s, price)
  }
  // Drop a broken connection and try again now.
  reconnect() {
    this.live.open()
  }
  private refresh(watched: Ticker[]) {
    for (const [name, at] of this.short) {
      if (Date.now() - at < lifetime) continue
      this.short.delete(name)
      this.prepared.set(name, this.bring(name, true))
    }
    this.prepareNext()
    this.load(this.symbol, this.frame)
    if (this.frame !== '15m') this.load(this.symbol, '15m')
    this.watch(watched)
  }
  // Keep prices and candles current until paused.
  resume(watched: () => Ticker[] = () => []) {
    clearInterval(this.refreshTimer)
    this.live.open()
    this.refreshTimer = setInterval(() => {
      if (!document.hidden) this.refresh(watched())
    }, refreshMs)
  }
  pause() {
    clearInterval(this.refreshTimer)
    this.cancelWarm()
    this.abortUnused('warm')
    this.watch([])
    this.live.close()
  }
  start(watched: () => Ticker[]) {
    this.resume(watched)
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return this.pause()
      this.resume(watched)
      this.refresh(watched())
    })
  }
}
