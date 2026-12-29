import type { Ticker } from '../market/assets.ts'
import { candleIndex, lastSettled, reachSize, type timeline } from '../market/timeline.ts'
import type { ChartHistory } from '../market/feed.ts'
import { serverTime } from '../shared/clock.ts'
import { read, save } from '../shared/storage.ts'
import type { Drawing } from './drawings.ts'

// What price did each time it came to a drawing.
export interface Visit {
  // Names the visit as later candles join it.
  id: string
  // The candle that first touched it.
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
  // Which side of a box it was.
  edge?: 'top' | 'bottom'
}
// The candles to replay, and how the chart lays them out. A sloped line is straight on screen, so
// its price at a candle depends on the spacing of candles and on the price scale.
export interface Scene extends Pick<ChartHistory, 'bars' | 'confirmed'> {
  axis: ReturnType<typeof timeline>
  step: number
  log: boolean
  // It goes back to the market's first candle.
  whole?: boolean
}
// A single price to follow at each candle, from the candle where the drawing starts.
interface Edge {
  name?: Visit['edge']
  from: number
  level(index: number): number
}

// The kinds that are watched, and the day each was released. Drawings from before count from then.
const released: Partial<Record<Drawing['kind'], number>> = {
  horizontal: Date.UTC(2026, 11, 29),
  trend: Date.UTC(2026, 11, 29),
  rect: Date.UTC(2026, 11, 29),
}

// Watch a drawing from now on.
export const dated = (line: Drawing): Drawing =>
  released[line.kind] ? { ...line, at: serverTime() } : line

// Quiet markets skip candles, so a sloped line is only placed exactly once the candle it starts at
// is held. This is how far back to read first.
function missing({ kind, points }: Drawing, { bars, step, whole }: Scene) {
  if (kind !== 'trend' || whole || !bars.length) return
  const start = Math.min(points[0][0], points[1][0])
  const [oldest] = bars[0]
  return start < oldest && oldest - start <= reachSize * step ? start : undefined
}

function edgesOf(drawing: Drawing, scene: Scene): Edge[] {
  const { kind, points } = drawing
  const [[time, price], [endTime, endPrice] = points[0]] = points
  if (kind === 'horizontal') return [{ from: 0, level: () => price }]
  const { axis, log } = scene
  const start = axis.index(time)
  const end = axis.index(endTime)
  const from = Math.ceil(Math.min(start, end))
  if (kind === 'rect')
    return [
      { name: 'top', from, level: () => Math.max(price, endPrice) },
      { name: 'bottom', from, level: () => Math.min(price, endPrice) },
    ]
  // A vertical line has no side.
  if (start === end || missing(drawing, scene) !== undefined) return []
  // Too far back to read. Without gaps the spacing is known anyway. With them it would be a guess.
  if (Math.min(start, end) < 0 && 'sparse' in axis) return []
  const slope = (log ? Math.log(endPrice / price) : endPrice - price) / (end - start)
  return [
    {
      from,
      level: log ? (i) => price * Math.exp(slope * (i - start)) : (i) => price + slope * (i - start),
    },
  ]
}

// Price has left once this many candles in a row stay clear. Without it, a market trading at the
// line would count as a new visit every few minutes.
const clearCandles = 4
// Far below the smallest price step. It keeps roundoff on a slope from missing an exact touch.
const roundoff = 1e-10

// Which side of a level a price is on. Exactly on it takes no side.
const sideOf = (price: number, level: number) =>
  Math.abs(price - level) <= Math.abs(level) * roundoff ? 0 : Math.sign(price - level)

// Replays the finished candles that opened after `since`, in milliseconds. A gap between candles
// most likely had no trades, so the last close stands.
function replay(
  { name, from, level }: Edge,
  { bars, step, confirmed = 0 }: Scene,
  since: number,
): Visit[] {
  const found: Visit[] = []
  const first = Math.max(candleIndex(bars, since / 1000) + 1, from)
  const end = lastSettled(bars, step, confirmed)
  // Lines snap to closes, so look back for the last one that shows where price came from.
  let start = Math.min(Math.max(0, first - 1), bars.length)
  while (start > 0 && start <= end && !sideOf(bars[start][4], level(start))) start--
  let side = 0
  let touched = 0
  for (let i = start; i <= end; i++) {
    const [time, , high, low, close] = bars[i]
    const at = level(i)
    const next = sideOf(close, at) || side
    const crossed = next !== side
    if (i >= first && side && (crossed || (sideOf(low, at) <= 0 && sideOf(high, at) >= 0))) {
      let visit = found.at(-1)
      if (!visit || i - touched > clearCandles) {
        const above = side > 0
        const id = (name ?? '') + time
        visit = {
          id,
          start: time,
          last: time,
          index: i,
          time,
          level: at,
          above,
          outcome: 'held',
          edge: name,
        }
        found.push(visit)
      }
      if (crossed) {
        visit.outcome = next > 0 === visit.above ? 'returned' : 'closed'
        visit.index = i
        visit.time = time
        visit.level = at
      }
      visit.last = time
      touched = i
    }
    side = next
  }
  return found
}

const weight = { held: 0, returned: 1, closed: 2 }
// Oldest first. One candle can meet both edges of a box. Then a close through an edge outranks a
// wick to the other, and after closes through both, the one price ended up beyond comes last.
const inOrder = (a: Visit, b: Visit) =>
  a.last - b.last ||
  weight[a.outcome] - weight[b.outcome] ||
  (a.above ? b.level - a.level : a.level - b.level)

// Everything price did at a drawing since it was drawn, oldest first. Undefined if it isn't watched.
export function visits(drawing: Drawing, scene: Scene) {
  const since = drawing.at ?? released[drawing.kind]
  if (!since || !released[drawing.kind]) return
  return edgesOf(drawing, scene)
    .flatMap((edge) => replay(edge, scene, since))
    .sort(inOrder)
}

export function describeVisit({ above, outcome, edge }: Visit) {
  const what = edge ? ' ' + edge : ''
  if (outcome === 'held') return (above ? 'Held above' : 'Held below') + what
  if (outcome === 'closed') return (above ? 'Closed below' : 'Closed above') + what
  // Short enough for a phone. The dot shows which edge it was and the candles which way.
  return (edge ? 'Broke' + what : above ? 'Broke below' : 'Broke above') + ', came back'
}

// When someone last looked at each market, so that coming back shows only what they missed.
// `from` is where that look's own news began, and `seen` is the time up to which nothing
// new was missed.
type Looks = Partial<Record<Ticker, { from: number; left: number; seen?: number }>>
// Glancing at another tab or market keeps the same news on screen.
const glanceMs = 5 * 60_000
export function newsFrom(symbol: Ticker, now = Date.now()) {
  const look = read<Looks>('looks', {})[symbol]
  if (!look) return 0
  return now - look.left < glanceMs ? look.from : seenOf(look)
}
const seenOf = ({ left, seen = left }: NonNullable<Looks[Ticker]>) => seen
export const leaveMarket = (symbol: Ticker, from: number, seen: number) =>
  save('looks', { ...read<Looks>('looks', {}), [symbol]: { from, left: Date.now(), seen } })

export const endOf = ({ last }: Visit, step: number) => (last + step) * 1000
export const isNews = (visit: Visit, step: number, from: number) => endOf(visit, step) > from

export const hasLines = (symbol: Ticker) =>
  read<Drawing[]>('lines' + symbol, []).some(({ kind }) => released[kind])
// Whether a market not on screen has met one of its drawings since someone last looked, and how far
// back to read before that can be told.
export function newsOf(symbol: Ticker, scene: Scene) {
  const look = read<Looks>('looks', {})[symbol]
  const from = look ? seenOf(look) : 0
  const lines = read<Drawing[]>('lines' + symbol, [])
  return {
    news: lines.some((line) => visits(line, scene)?.some((v) => isNews(v, scene.step, from))),
    missing: earliest(lines, scene),
  }
}
export function earliest(lines: Drawing[], scene: Scene) {
  const times = lines.map((line) => missing(line, scene)).filter((time) => time !== undefined)
  return times.length ? Math.min(...times) : undefined
}
