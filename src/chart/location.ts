import type { Chart } from './chart.ts'
import { isTicker, type Ticker } from '../market/assets.ts'
import { candleIndex, isFrame, type Frame } from '../market/timeline.ts'
import { chartHash } from '../shared/hosts.ts'
import type { Drawing } from './drawings.ts'
import { longest, lookOf, simplify, writeSnapshot } from './snapshot.ts'
import { clamp, levelInput, price as formatPrice } from '../shared/format.ts'

interface MarketLocation {
  symbol: Ticker
  frame: Frame
}
interface CandleLocation extends MarketLocation {
  time: number
  price: number
}

export function locationToken(level: MarketLocation | CandleLocation) {
  const market = level.symbol + ':' + level.frame
  return 'time' in level
    ? market + ':' + level.time + ':' + levelInput(level.symbol, level.price)
    : market
}
export const fragment = (level: MarketLocation | CandleLocation) => chartHash + locationToken(level)

// A shared chart has its own address, so a link preview can show it. A pinned candle stays after
// the hash.
export const chartPath = (symbol: Ticker, frame: Frame) => '/chart/' + symbol + '/' + frame
export const chartLink = (level: MarketLocation | CandleLocation, snapshot = '') =>
  chartPath(level.symbol, level.frame) +
  (snapshot && '/' + snapshot) +
  ('time' in level ? fragment(level) : '')

export const describe = (level: MarketLocation | CandleLocation) =>
  level.symbol +
  ' · ' +
  level.frame +
  ('price' in level ? ' · ' + formatPrice(level.symbol, level.price) : '')

// Links and chat share one canonical format, with prices rounded to the quoted tick.
export function parseChart(token: string): MarketLocation | CandleLocation | undefined {
  if (typeof token !== 'string' || token.length > 64) return
  const parts = token.split(':')
  const [symbol, frame, time, price] = parts
  if (!isTicker(symbol) || !isFrame(frame)) return
  if (parts.length === 2) return { symbol, frame }
  if (parts.length !== 4 || !/^[1-9]\d{0,9}$/.test(time) || !price) return
  const level = { symbol, frame, time: Number(time), price: Number(price) }
  return locationToken(level) === token ? level : undefined
}

export { readSnapshot } from './snapshot.ts'

export function parseLocation(token: string) {
  const location = parseChart(token)
  return location && 'time' in location ? location : undefined
}

export function pinnedLocation(chart: Chart) {
  if (!chart.pinned) return
  const [time, price] = chart.pinned
  return parseLocation(locationToken({ symbol: chart.sym, frame: chart.frame, time, price }))
}

// A link to exactly what is on screen, and words for what it holds. Hidden drawings stay out.
export function shareChart(chart: Chart) {
  const target = pinnedLocation(chart) ?? { symbol: chart.sym, frame: chart.frame }
  const bounds = viewBounds(chart)
  const drawings = chart.hidden || !bounds ? [] : chart.drawings
  const { offset, count, scale, panY } = chart
  const moved = !!drawings.length || !!offset || count !== undefined || scale !== 1 || !!panY
  // Never start before the first candle, or whoever opens the link would wait for one.
  const from = Math.max(bounds?.[0] ?? 0, chart.bars[0]?.[0] ?? 0)
  const view = bounds && moved ? { from, to: bounds[1], scale, panY, live: !offset } : undefined
  const write = (lines: Drawing[]) => writeSnapshot(chart.sym, { look: lookOf(chart.opts), view, lines })
  // Long freehand strokes lose detail nobody can see first, then the oldest drawings go.
  let lines = drawings
  let snapshot = ''
  for (const bend of [0.5, 1, 2, 4]) {
    lines = drawings.map((line) =>
      line.kind === 'brush'
        ? { ...line, points: simplify(line.points, [chart.tx, chart.y], bend) }
        : line,
    )
    snapshot = write(lines)
    if (snapshot.length <= longest) break
  }
  while (snapshot.length > longest) snapshot = write((lines = lines.slice(1)))
  const [all, kept] = [drawings.length, lines.length]
  const held =
    kept < all ? `newest ${kept} of ${all} drawings` : all > 1 ? all + ' drawings' : '1 drawing'
  return {
    link: chartLink(target, snapshot),
    note: describe(target) + (all ? ' · ' + held : ''),
  }
}

function moveView(chart: Chart, count: number, offset: number) {
  if (chart.motion?.count === count && chart.motion.offset === offset) return
  chart.stopMotion()
  if (chart.visible === count && chart.offset === offset && chart.scale === 1 && !chart.panY) return
  chart.events.custom()
  chart.scale = 1
  chart.panY = 0
  chart.moveTo(offset, count)
}

export function revealLocation(chart: Chart, level: CandleLocation, smooth = true) {
  if (
    chart.sym !== level.symbol ||
    chart.frame !== level.frame ||
    chart.points.length ||
    chart.selection?.moving
  )
    return false
  const i = candleIndex(chart.bars, level.time)
  if (chart.bars[i]?.[0] !== level.time) return false
  chart.room?.detach?.()
  chart.setTool('cross')
  chart.cursor = null
  if (!smooth || !chart.W || chart.awaitingProjection) {
    chart.events.custom()
    chart.scale = 1
    chart.panY = 0
    chart.count &&= Math.min(chart.count, 136)
    chart.centerOnNextPaint(level.time, level.price)
  } else {
    const count = Math.min(chart.visible, chart.bars.length, 136)
    const target = clamp(chart.offsetAt(i, count), 0, chart.bars.length - count)
    moveView(chart, count, target)
    chart.pinPrice(level.time, level.price)
    chart.render()
  }
  return true
}

// Express the logical window in UTC, independent of screen size and missing bars.
export function viewBounds(chart: Chart): [number, number] | undefined {
  if (!chart.bars?.length || !chart.visible || chart.awaitingProjection) return
  const { start, visible, axisTime } = chart
  return [Math.round(axisTime.time(start)), Math.round(axisTime.time(start + visible - 1))]
}

export function applyBounds(chart: Chart, [from, to]: [number, number]) {
  if (
    !chart.bars?.length ||
    !chart.visible ||
    chart.awaitingProjection ||
    chart.points.length ||
    chart.selection?.moving
  )
    return false
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || from >= to) return false
  const n = chart.bars.length
  const start = chart.axisTime.index(from)
  const end = chart.axisTime.index(to)
  if (start >= n) return false
  const count = clamp(end - start + 1, 12, chart.most)
  moveView(chart, count, clamp(n - count - start, 0, n - count))
  // Waiting at the left edge brings older candles. Try again once they arrive.
  return start >= 0
}
