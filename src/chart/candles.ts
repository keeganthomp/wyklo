import { daySeconds, type Candle } from '../market/timeline.ts'
import { palette } from '../shared/palette.ts'
import type { Chart, Transform } from './chart.ts'
import { candleWidths } from './controls.ts'
import { studies } from './indicators.ts'

const { ink, gray, up, down } = palette

export const direction = (b: Candle) => (b[4] >= b[1] ? up : down)

// Bodies, volume and histograms share the wick's center, so a candle never shifts against its own wick.
export function candleGrid(chart: Chart) {
  const { x, dx, dpr } = chart
  const [wick, body] = candleWidths(dx, dpr)
  const wickAt = (i: number) => chart.align(x(i) - wick / 2)
  const bodyAt = (i: number) => wickAt(i) - (body - wick) / 2
  return { wick, body, wickAt, bodyAt }
}

// Stream visible points directly into the canvas instead of allocating a path array per series.
export function paintSeries(
  chart: Chart,
  data: Float64Array,
  color: string,
  width = 1.3,
  convert = chart.y,
) {
  const { c, bars, ind, first, last, x } = chart
  c.beginPath()
  for (let i = first; i <= last; i++) {
    if (!Number.isFinite(data[i])) continue
    const py = convert(data[i])
    if (
      data === ind.vwap &&
      i > first &&
      (Math.floor(bars[i][0] / daySeconds) !== Math.floor(bars[i - 1][0] / daySeconds) ||
        !Number.isFinite(data[i - 1]))
    )
      c.moveTo(x(i), py)
    else c.lineTo(x(i), py)
  }
  c.strokeStyle = color
  c.lineWidth = width
  c.stroke()
}

function paintVolume(chart: Chart, drawn: (i: number) => Candle, height: number, most: number) {
  const { c, first, last, bottom, hair } = chart
  const { body, bodyAt } = candleGrid(chart)
  for (const color of [up, down]) {
    c.fillStyle = color + '47'
    for (let i = first; i <= last; i++) {
      const b = drawn(i)
      if (!b[5] || direction(b) !== color) continue
      const v = Math.max(hair, chart.align((height * b[5]) / most))
      c.fillRect(bodyAt(i), bottom - v, body, v)
    }
  }
}

function paintBands(chart: Chart) {
  const { c, ind, opts, first, last, x, y, bottom } = chart
  paintSeries(chart, ind.upper!, gray + '99', 1)
  const lowest: Transform = opts.log ? (v) => (v > 0 ? y(v) : bottom + 1) : y
  paintSeries(chart, ind.lower!, gray + '99', 1, lowest)
  for (let i = last; i >= first; i--) {
    if (Number.isFinite(ind.upper![i])) c.lineTo(x(i), y(ind.upper![i]))
  }
  c.fillStyle = ink + '0a'
  c.fill()
}

// Draw the wicks and bodies as two batches with no per-candle style changes.
function paintBodies(chart: Chart, drawn: (i: number) => Candle) {
  const { c, first, last, y, hair, dpr } = chart
  const { wick, body, wickAt, bodyAt } = candleGrid(chart)
  // Soften bodies and wick tips a touch. Anything too thin to show a curve stays square,
  // or it would only look blurred.
  const corner = body < 3 ? 0 : Math.min(2, body * 0.2)
  const tip = corner && wick * dpr >= 2 ? wick / 2 : 0
  const box = (left: number, edge: number, width: number, height: number, radius: number) =>
    radius
      ? c.roundRect(left, edge, width, height, Math.min(radius, height / 2))
      : c.rect(left, edge, width, height)
  for (const color of [up, down]) {
    c.beginPath()
    for (let i = first; i <= last; i++) {
      const b = drawn(i)
      if (direction(b) !== color) continue
      const open = chart.align(y(b[1]))
      const close = chart.align(y(b[4]))
      const wickTop = chart.align(y(b[2]))
      box(wickAt(i), wickTop, wick, Math.max(hair, chart.align(y(b[3])) - wickTop), tip)
      box(bodyAt(i), Math.min(open, close), body, Math.max(hair, Math.abs(close - open)), corner)
    }
    c.fillStyle = color
    c.fill()
  }
}

function paintLine(chart: Chart, drawn: (i: number) => Candle, top: number) {
  const { c, opts, first, last, x, y, bottom } = chart
  c.beginPath()
  for (let i = first; i <= last; i++) c.lineTo(x(i), y(drawn(i)[4]))
  c.strokeStyle = ink
  c.lineWidth = 1.5
  c.stroke()
  if (opts.type !== 'area') return
  c.lineTo(x(last), bottom)
  c.lineTo(x(first), bottom)
  const g = c.createLinearGradient(0, top, 0, bottom)
  g.addColorStop(0, ink + '26')
  g.addColorStop(1, ink + '00')
  c.fillStyle = g
  c.fill()
}

// Where the price pane starts, and how tall its volume is. `newest` is the last candle as drawn,
// while it is still moving to a new price.
export interface Pane {
  top: number
  volume: number
  mostVolume: number
  newest: Candle
}

// Everything inside the price pane, from the volume at the back to the averages in front.
export function paintCandles(chart: Chart, { top, volume, mostVolume, newest }: Pane) {
  const { c, W, bottom, bars, ind, opts } = chart
  const drawn = (i: number) => (i === bars.length - 1 ? newest : bars[i])
  c.save()
  c.beginPath()
  c.rect(0, 0, W, bottom)
  c.clip()
  if (volume) paintVolume(chart, drawn, volume, mostVolume)
  if (ind.bands) paintBands(chart)
  if (opts.type === 'candles') paintBodies(chart, drawn)
  else paintLine(chart, drawn, top)
  for (const k of ['bands', 'sma', 'slow', 'fast', 'vwap'] as const)
    if (ind[k]) paintSeries(chart, ind[k], studies[k][1], k === 'bands' ? 1 : 1.3)
  c.restore()
}
