import { reducedMotion } from '../shared/motion.ts'
import type { Chart } from './chart.ts'
import { isTicker, type Ticker } from '../market/assets.ts'
import { candleIndex, isFrame, type Frame } from '../market/timeline.ts'
import { chartHash } from '../shared/hosts.ts'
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

export function parseLocation(token: string) {
  const location = parseChart(token)
  return location && 'time' in location ? location : undefined
}

export function pinnedLocation(chart: Chart) {
  if (!chart.pinned) return
  const [time, price] = chart.pinned
  return parseLocation(locationToken({ symbol: chart.sym, frame: chart.frame, time, price }))
}

// Reuse the chart's frame loop. Skip long flights through unrelated history.
function moveView(chart: Chart, count: number, offset: number) {
  if (chart.motion?.count === count && chart.motion.offset === offset) return
  chart.stopMotion()
  if (chart.visible === count && chart.offset === offset && chart.scale === 1 && !chart.panY) return
  chart.events.custom()
  chart.scale = 1
  chart.panY = 0
  const fromCount = chart.visible
  if (
    typeof matchMedia === 'function' &&
    !reducedMotion() &&
    Math.abs(offset - chart.offset) < fromCount * 2
  ) {
    const start = performance.now()
    chart.motion = {
      count,
      offset,
      fromOffset: chart.offset,
      step(now) {
        const remaining = (1 - clamp((now - start) / 180, 0, 1)) ** 3
        chart.count = count + (fromCount - count) * remaining
        chart.offset = this.offset + (this.fromOffset - this.offset) * remaining
        if (!remaining) chart.motion = undefined
      },
    }
  } else {
    chart.count = count
    chart.offset = offset
  }
  chart.render()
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
