import { clamp } from '../../src/shared/format.ts'
import { assets, listed, symbols, type Ticker } from '../../src/market/assets.ts'
import {
  dayMs,
  daySeconds,
  frames,
  historySize,
  pageSize,
  pageStart,
  normalize,
  trim,
  warmupSize,
  type Candle,
  type Frame,
} from '../../src/market/timeline.ts'
import { traffic } from '../../src/shared/limits.ts'
import { allowances } from '../shared/allowances.ts'
import type { recentPrices } from './recent.ts'
import { copyMs, type Copy, type SharedCharts } from './shared.ts'
import type { ShareCounts } from './shares.ts'
import type { HistorySource } from './source.ts'

export interface History {
  updated: number
  // When the provider last answered. Live prices carry a chart past this.
  confirmed: number
  bars: Candle[]
  warmup: number[]
  // Old enough that its candles will never change.
  settled?: boolean
}

// Older candles, or one network, have used up their share for now. Nothing is broken,
// so it is never logged as an error.
export class SpentError extends Error {}

// Live prices keep the newest candles moving. A refresh brings their volume and every
// trade outside the main pool, so it matters less on long intervals. These are the
// shortest waits. They stretch as the budget runs down.
const refreshSeconds = { '1m': 60, '5m': 90, '15m': 120, '1h': 300, '4h': 900, '1D': 1800, '1W': 3600 }
// A full UTC day of minutes keeps the session VWAP exact.
const sizes: Partial<Record<Frame, number>> = { '1m': 1440 }
const tailSize = 100
// The pages read last stay in memory, about 40 MB of them at most.
const keptPages = 256
// Half the candles on a chart. A page still being written is read again after this many.
const rereadSteps = historySize / 2
const settleMs = 2000
// Rebuild a chart from live prices at most this often, however many people open it.
const extendMs = 5000
// A chart that could not load waits this long, so an outage cannot spend the budget.
const failedMs = 5000
// Look for markets missing from an interval this often, in case one could not load.
const fillMs = 3600000
// Look for another server's copy of a chart at most this often.
const recallMs = 30000

// The last read, and a copy carried forward by live prices.
interface Saved extends History, Copy {
  due: number
  expires: number
  extended?: History
}

// Everything but the time and the dollar volume is a price.
const perShare = (shares: number) => (b: Candle) =>
  b.map((n, i) => (i ? Number((i === 5 ? n! : n! / shares).toPrecision(9)) : n)) as Candle

// A stock never doubles or halves and comes straight back, but a tiny pool can trade at any
// price. Cut such a wick back to the candle's body.
function withoutStray(candle: Candle): Candle {
  const [, open, high, low, close, , average] = candle
  const top = Math.max(open, close)
  const bottom = Math.min(open, close)
  const cut: Candle = [...candle]
  if (high > top * 2) cut[2] = top
  if (low < bottom / 2) cut[3] = bottom
  if (average !== undefined) cut[6] = clamp(average, cut[3], cut[2])
  return cut
}

function clean(symbol: Ticker, bars: Candle[], shares: number) {
  const { stock, since } = assets[symbol]
  const first = since ? Date.parse(since) / 1000 : 0
  const priced = bars.filter(([time]) => time >= first).map(perShare(shares))
  return stock ? priced.map(withoutStray) : priced
}

// Every viewer of a chart shares one copy, and simultaneous readers share one request.
export function historyCache(
  source: HistorySource,
  recent: ReturnType<typeof recentPrices>,
  shares: ShareCounts,
  shared?: SharedCharts,
) {
  const saved = new Map<string, Saved>()
  const pages = new Map<string, History & { expires: number }>()
  const pending = new Map<string, Promise<unknown>>()
  // Every new server starts with a full allowance, so keep it well short of a day's.
  const full = source.dailyBudget / 4
  const reserve = full / 4
  const fillAbove = (full * 3) / 4
  let units = full
  // Scrolling back may use a quarter of the budget, so it can never starve live charts.
  let olderUnits = full / 4
  let counted = Date.now()
  // Slow enough to keep every chart within the budget when all are open at once, with room to spare.
  const reads = Object.values(refreshSeconds).reduce((sum, seconds) => sum + daySeconds / seconds, 0)
  const slowest = (1.5 * symbols.length * reads * source.cost(tailSize)) / source.dailyBudget

  // Refill steadily. Refreshes leave a reserve, so a chart nobody has opened yet
  // can still load after a busy day, and so can one with a gap in its candles.
  function spend(candles: number, needed: boolean, scrolled = false) {
    const now = Date.now()
    const refill = ((now - counted) * source.dailyBudget) / dayMs
    units = Math.min(full, units + refill)
    olderUnits = Math.min(full / 4, olderUnits + refill / 4)
    counted = now
    const cost = source.cost(candles)
    if (units - cost < (needed ? 0 : reserve)) return false
    if (scrolled) {
      if (olderUnits < cost) return false
      olderUnits -= cost
    }
    units -= cost
    return true
  }
  // Refresh at full speed while at least half the allowance is left. Below that, wait
  // longer the less there is. Spending settles at the refill rate, shared by every chart.
  function stretch() {
    const left = (units - reserve) / (full / 2 - reserve)
    return slowest ** (1 - clamp(left, 0, 1))
  }

  // One network cannot spend the budget for everyone. Copies we hold and reads already
  // on their way are free.
  const take = allowances(4096)
  function charge(network: string, key: string, kind: 'networkNewCharts' | 'networkNewPages') {
    if (network && !pending.has(key) && take(kind + network, traffic[kind]) > 0) throw new SpentError()
  }

  function share<T>(key: string, start: () => Promise<T>) {
    const running = pending.get(key) as Promise<T> | undefined
    if (running) return running
    const request = start()
    pending.set(key, request)
    const done = () => pending.delete(key)
    request.then(done, () => setTimeout(done, failedMs).unref())
    return request
  }

  async function load(symbol: Ticker, frame: Frame, old?: Saved) {
    const step = frames[frame]
    const size = sizes[frame] ?? historySize
    const now = Math.floor(Date.now() / 1000)
    const per = shares.per(symbol)
    // Usually only the last candle or two changed. A tail costs the same at any
    // length, so reread all of it to pick up trades indexed after a candle closed.
    // Measure from the last read, because a quiet market can go hours without a candle.
    const tail =
      !!old && now - old.updated / 1000 < step * (tailSize - 2) && Date.now() - old.whole < copyMs
    const count = tail ? tailSize - 1 : size + warmupSize
    const from = now - step * count
    if (!spend(count, !old || !recent.through(symbol, old.updated))) {
      if (old) return old
      throw Error('History budget reached')
    }
    const next = clean(symbol, await source.candles(symbol, frame, from, now), per)
    const start = next[0]?.[0] ?? Infinity
    const kept = tail && old ? old.bars.filter((b) => b[0] < start) : []
    const all = kept.concat(next)
    if (!normalize(all, step)) throw Error('Invalid history for ' + symbol + ' ' + frame)
    const updated = Date.now()
    const copy = {
      per,
      updated,
      whole: tail && old ? old.whole : updated,
      ...trim(all, tail && old ? old.warmup : [], size),
    }
    void shared?.save(symbol, frame, copy)
    return keep(symbol, frame, copy)
  }

  function keep(symbol: Ticker, frame: Frame, copy: Copy) {
    const { updated } = copy
    const step = frames[frame]
    // Refresh soon after a candle closes, so it settles at its final values.
    const close = (Math.floor(updated / 1000 / step) + 1) * step * 1000 + settleMs
    const due = Math.min(updated + refreshSeconds[frame] * 1000, close)
    const slower = stretch()
    const expires = slower > 1 ? updated + refreshSeconds[frame] * 1000 * slower : due
    const entry: Saved = { ...copy, confirmed: updated, due, expires }
    saved.set(symbol + frame, entry)
    return entry
  }

  // Another server, or the release before this one, may have read this chart more recently.
  const recalled = new Map<string, { at: number; done: Promise<void> }>()
  function recall(symbol: Ticker, frame: Frame) {
    if (!shared) return
    const last = recalled.get(symbol + frame)
    if (last && Date.now() - last.at < recallMs) return last.done
    // A copy from before a dividend or split has the wrong prices.
    const done = Promise.all([shared.load(symbol, frame), shares.ready()])
      .then(([copy]) => {
        if (copy?.per !== shares.per(symbol)) return
        if (copy.updated > (lastRead(symbol, frame)?.updated ?? 0)) keep(symbol, frame, copy)
      })
      .catch(() => {})
    recalled.set(symbol + frame, { at: Date.now(), done })
    return done
  }

  function current(symbol: Ticker, frame: Frame, entry: Saved): History {
    const updated = recent.through(symbol, entry.updated)
    if (!updated) return entry
    if (entry.extended && updated - entry.extended.updated < extendMs) return entry.extended
    const bars = recent.extend(symbol, entry.bars, frames[frame], entry.updated)
    return (entry.extended = {
      updated,
      confirmed: entry.confirmed,
      ...trim(bars, entry.warmup, sizes[frame] ?? historySize),
    })
  }

  async function loadPage(symbol: Ticker, frame: Frame, page: number, key: string) {
    const step = frames[frame]
    const from = pageStart(page, step)
    const to = pageStart(page + 1, step)
    if (!spend(pageSize, false, true)) throw new SpentError()
    const updated = Date.now()
    // Start a second early, in case the provider leaves out a candle right on the edge.
    const next = await source.candles(symbol, frame, from - 1, Math.min(to, Math.floor(updated / 1000)))
    const bars = clean(
      symbol,
      next.filter(([time]) => time >= from && time < to),
      shares.per(symbol),
    )
    if (bars.length && !normalize(bars, step)) throw Error('Invalid page for ' + key)
    // Trades can be indexed after a candle closes. An empty page could also be a hiccup.
    const settled = bars.length > 0 && updated / 1000 > to + tailSize * step
    const expires = settled ? Infinity : updated + Math.min(dayMs, rereadSteps * step * 1000)
    if (pages.size >= keptPages) pages.delete(pages.keys().next().value!)
    const entry = { updated, confirmed: updated, bars, warmup: [], settled, expires }
    pages.set(key, entry)
    return entry
  }

  // A chart only asks for candles older than the ones it holds, which are at least
  // twice as old as rereadSteps, so a kept page always has them.
  async function older(symbol: Ticker, frame: Frame, page: number, network: string): Promise<History> {
    const key = symbol + frame + '/' + page + '/' + shares.per(symbol)
    const kept = pages.get(key)
    pages.delete(key)
    if (kept && Date.now() < kept.expires) {
      pages.set(key, kept)
      return kept
    }
    charge(network, key, 'networkNewPages')
    return share(key, () =>
      loadPage(symbol, frame, page, key).catch((error: Error) => {
        if (!(error instanceof SpentError)) console.error(error.message)
        throw error
      }),
    )
  }

  // After a dividend or split, every candle has to be adjusted again.
  function lastRead(symbol: Ticker, frame: Frame) {
    const last = saved.get(symbol + frame)
    return last?.per === shares.per(symbol) ? last : undefined
  }
  // Only wait past the usual time while live prices cover for it.
  function isDue(symbol: Ticker, old: Saved) {
    return Date.now() >= (recent.through(symbol, old.updated) ? old.expires : old.due)
  }
  // The copy in memory, which costs nothing. It can be past due unless asked for a fresh one.
  function held(symbol: Ticker, frame: Frame, fresh = false) {
    const old = lastRead(symbol, frame)
    return old && !(fresh && isDue(symbol, old)) ? current(symbol, frame, old) : undefined
  }

  // Without a network, the server is asking for itself.
  async function read(symbol: Ticker, frame: Frame, page?: number, network = ''): Promise<History> {
    await shares.ready()
    if (page !== undefined) return older(symbol, frame, page, network)
    let ready = held(symbol, frame, true)
    if (!ready) {
      await recall(symbol, frame)
      ready = held(symbol, frame, true)
    }
    if (ready) return ready
    const old = lastRead(symbol, frame)
    // With budget to spare, anyone can open any chart.
    if (!old && stretch() > 1) charge(network, symbol + frame, 'networkNewCharts')
    // A provider outage leaves the last good history in place.
    const entry = await share(symbol + frame, () =>
      load(symbol, frame, old).catch((error: Error) => {
        console.error(error.message)
        if (!old) throw error
        old.due = old.expires = Date.now() + 15000
        return old
      }),
    )
    return current(symbol, frame, entry)
  }

  // Someone may open this chart next. Read it once, and only while there is budget to spare.
  async function anticipate(symbol: Ticker, frame: Frame) {
    if (!held(symbol, frame)) await recall(symbol, frame)
    const copy = held(symbol, frame)
    if (copy || stretch() > 1) return copy
    return read(symbol, frame).catch(() => undefined)
  }

  // Someone on this interval may switch to any other market. Take every copy another server has,
  // which costs nothing. Then read the ones nobody has opened, in the background and one at a
  // time, so a visitor's own chart never waits behind these.
  const filled = new Map<Frame, number>()
  let filling = Promise.resolve()
  async function fill(frame: Frame) {
    if (Date.now() - (filled.get(frame) ?? -Infinity) < fillMs) return
    filled.set(frame, Date.now())
    await Promise.all(listed.map((symbol) => held(symbol, frame) || recall(symbol, frame)))
    filling = filling.then(async () => {
      for (const symbol of listed) {
        // Leave the rest of the allowance for charts closer at hand, such as the other intervals of
        // a market someone just opened. Pick up where this stopped once there is budget again.
        if (units < fillAbove) return void filled.delete(frame)
        await anticipate(symbol, frame)
      }
    })
  }

  return { read, held, anticipate, fill }
}
