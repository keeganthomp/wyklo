import { assets } from '../market/assets.ts'
import type { Candle } from '../market/timeline.ts'
import { clamp, price } from '../shared/format.ts'
import { palette } from '../shared/palette.ts'
import { stepFor } from './autoscale.ts'
import { direction } from './candles.ts'
import type { Chart, PageLayout } from './chart.ts'
import { block, label } from './ink.ts'
import { placeLevels } from './level-labels.ts'

const { bg, raise, ink, quiet } = palette

// Find room for the live price and every drawn level. Their places go first in `axisLabels`, where
// the grid and the cursor look to stay clear of them.
export function placeBadges(chart: Chart, newest: Candle) {
  const { y, bottom } = chart
  const live = y(newest[4])
  const badge = live > 0 && live < bottom ? chart.align(clamp(live, 12, bottom - 12)) : undefined
  const labels = (chart.axisLabels ??= [])
  labels.length = 1
  labels[0] = badge ?? NaN
  chart.levels = chart.drawnLevels()
  const lines = chart.levels
    .map((at) => ({ at, y: y(at) }))
    .filter((row) => row.y >= 0 && row.y < bottom)
  const levels = placeLevels(lines, bottom, badge, (chart.levelSides ??= new Map()))
  for (const level of levels) labels.push(chart.align(level.y))
  chart.axisBadges = labels.length
  return { badge, levels }
}

// Round prices up the axis, each with its grid line.
export function paintPrices(chart: Chart, newest: Candle, page?: PageLayout) {
  const { c, w, W, bottom, opts, sym, y, value, fit, ticks } = chart
  const labels = chart.axisLabels!
  const badges = chart.axisBadges!
  const clear = (py: number) => labels.every((at, i) => i >= badges || !(Math.abs(py - at) <= 20))
  const low = value(bottom)
  const high = value(0)
  const gap = w < 570 ? 60 : 68
  const tick = 10 ** -assets[sym].digits
  // Prices bunch up toward the top of a log scale, so the step there has to grow with them.
  const stepAt = (p: number) =>
    stepFor(opts.log ? value(y(p) - gap) - p : ((high - low) * gap) / bottom, tick)
  const mark = (at: number, py: number) => {
    labels.push(py)
    if (ticks.size > 128) ticks.clear()
    if (!ticks.has(at)) ticks.set(at, price(sym, at))
    label(c, ticks.get(at)!, w - 9, py, quiet, 'right')
  }
  if (page) {
    const span = fit.span / chart.scale
    for (const at of page.ticks({ mid: fit.mid + span * chart.panY, span }, newest[4])) {
      const py = y(at)
      if (py >= 10 && py <= bottom - 8) mark(at, py)
    }
    return
  }
  let step = stepAt(low)
  if (!Number.isFinite(step) || step <= 0) return
  for (let p = Math.ceil(low / step) * step, j = 0; p <= high && j++ < 60;) {
    const at = p
    if (opts.log) step = stepAt(p)
    p = opts.log ? Math.ceil(value(y(p) - gap) / step - 1e-9) * step : p + step
    const py = chart.hairAt(y(at)) + chart.hair / 2
    // Zooming out can put empty space below zero. A price never goes there.
    if (at <= 0 || py < 10 || py > bottom - 8) continue
    if (opts.grid) chart.across(c, py, W, palette.soft)
    if (clear(py)) mark(at, py)
  }
}

// The drawn levels, then the live price above them all.
export function paintBadges(
  chart: Chart,
  newest: Candle,
  { badge, levels }: ReturnType<typeof placeBadges>,
) {
  const { c, w, W, sym, axis, y } = chart
  levels.forEach(({ at }, i) =>
    block(c, price(sym, at), W, chart.axisLabels![i + 1], raise, ink, axis - 2),
  )
  if (badge === undefined) return
  const color = direction(newest)
  chart.across(c, y(newest[4]), W, color + 'b0', [2, 4])
  c.save()
  c.font = '500 ' + (w < 570 ? 11 : 12) + 'px Inter, sans-serif'
  block(c, chart.lastPrice, W, badge, color, bg, axis - 2)
  c.restore()
}
