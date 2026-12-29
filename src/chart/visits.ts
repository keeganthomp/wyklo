import type { Ticker } from '../market/assets.ts'
import { candleIndex, lastSettled, settledMs, type Candle } from '../market/timeline.ts'
import { read, save } from '../shared/storage.ts'
import type { ChartHistory } from '../market/feed.ts'
import type { Drawing } from './drawings.ts'

// What price did each time it came to a drawing.
export interface Visit {
  // The candle that first touched it. It names the visit as later candles join it.
  start: number
  // The newest candle to touch or cross it.
  last: number
  // The candle that settled it, by place and by time, and where the drawing was then.
  index: number
  time: number
  level: number
  // The side price came from.
  above: boolean
  outcome: 'held' | 'closed' | 'returned'
}
// The prices a drawing covers at a candle, lowest first. A line covers one price, a box covers a
// range and a sloped line moves with each candle, so one replay can follow them all.
export type Band = (index: number) => [low: number, high: number]

// The only place that decides which drawings are watched.
export function bandOf({ kind, points: [[, level]] }: Drawing): Band | undefined {
  if (kind === 'horizontal') return () => [level, level]
  return undefined
}

// Price has left once this many candles in a row stay clear. Without it, a market trading at the
// line would count as a new visit every few minutes.
const clearCandles = 4

type Candles = Pick<ChartHistory, 'bars' | 'confirmed'>

// Lines from before Wyklo watched them count from the day this was released.
const released = Date.UTC(2026, 11, 29)

// Closing inside a range, or exactly on a line, takes no side.
const sideOf = ([, , , , close]: Candle, [floor, ceiling]: [number, number]) =>
  close > ceiling ? 1 : close < floor ? -1 : 0

// Replays the candles that opened after `since`, in milliseconds, up to the one at `end`. A gap
// between candles most likely had no trades, so the last close stands.
export function replay(band: Band, bars: Candle[], since: number, end: number): Visit[] {
  const found: Visit[] = []
  const first = candleIndex(bars, since / 1000) + 1
  // Lines snap to closes, so look back for the last one that shows where price came from.
  let start = Math.max(0, first - 1)
  while (start > 0 && !sideOf(bars[start], band(start))) start--
  let side = 0
  let touched = 0
  for (let i = start; i <= end; i++) {
    const bar = bars[i]
    const [time, , high, low] = bar
    const range = band(i)
    const [floor, ceiling] = range
    const next = sideOf(bar, range) || side
    const crossed = next !== side
    if (i >= first && side && (crossed || (low <= ceiling && high >= floor))) {
      const level = side > 0 ? ceiling : floor
      let visit = found.at(-1)
      if (!visit || i - touched > clearCandles) {
        visit = { start: time, last: time, index: i, time, level, above: side > 0, outcome: 'held' }
        found.push(visit)
      }
      if (crossed) {
        visit.outcome = next > 0 === visit.above ? 'returned' : 'closed'
        visit.index = i
        visit.time = time
        visit.level = level
      }
      visit.last = time
      touched = i
    }
    side = next
  }
  return found
}

// Only candles that had finished when the provider answered count. Prices since then can still be
// corrected, and a dot must never have to be taken back.
export function visits(line: Drawing, { bars, confirmed = 0 }: Candles, step: number) {
  const band = bandOf(line)
  return band && replay(band, bars, line.at ?? released, lastSettled(bars, step, confirmed))
}

export function describeVisit({ above, outcome }: Visit) {
  if (outcome === 'held') return above ? 'Held above' : 'Held below'
  if (outcome === 'closed') return above ? 'Closed below' : 'Closed above'
  return above ? 'Broke below, came back' : 'Broke above, came back'
}

// When someone last looked at each market, so that coming back shows only what they missed.
// `from` is where that look's own news began, and `seen` is how far its finished candles went.
type Looks = Partial<Record<Ticker, { from: number; left: number; seen?: number }>>
// Glancing at another tab or market keeps the same news on screen.
const glanceMs = 5 * 60_000
export function newsFrom(symbol: Ticker, now = Date.now()) {
  const look = read<Looks>('looks', {})[symbol]
  if (!look) return 0
  return now - look.left < glanceMs ? look.from : seenOf(look)
}
const seenOf = ({ left, seen = left }: NonNullable<Looks[Ticker]>) => seen
// Leaving before the candles arrive shows nothing, so it counts as seeing nothing.
export function leaveMarket(symbol: Ticker, from: number, known: number) {
  const seen = Math.max(from, known - settledMs)
  save('looks', { ...read<Looks>('looks', {}), [symbol]: { from, left: Date.now(), seen } })
}

export const isNews = ({ last }: Visit, step: number, from: number) => (last + step) * 1000 > from

export const hasLines = (symbol: Ticker) =>
  read<Drawing[]>('lines' + symbol, []).some((line) => bandOf(line))
// Whether a market not on screen has met one of its lines since someone last looked.
export function hasNews(symbol: Ticker, history: Candles, step: number) {
  const look = read<Looks>('looks', {})[symbol]
  const from = look ? seenOf(look) : 0
  return read<Drawing[]>('lines' + symbol, []).some((line) =>
    visits(line, history, step)?.some((v) => isNews(v, step, from)),
  )
}
