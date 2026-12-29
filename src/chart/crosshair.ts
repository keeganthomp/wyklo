import { clamp, price } from '../shared/format.ts'
import { palette } from '../shared/palette.ts'
import { eachAnchor, inside, moveAnchor } from './anchors.ts'
import type { Chart, Pixel } from './chart.ts'
import { snapTarget } from './controls.ts'
import type { Point } from './drawings.ts'
import { studies } from './indicators.ts'
import { block, label } from './ink.ts'
import { panelLabels } from './panels.ts'
import { fullTime } from './time-axis.ts'

const { bg, raise, ink, quiet } = palette
const dash = [2, 4]
type Context = CanvasRenderingContext2D
type Hit = Chart['snapped']

function handle(c: Context, x: number, y: number, snapped: boolean) {
  c.beginPath()
  c.arc(x, y, snapped ? 4.5 : 3, 0, Math.PI * 2)
  c.fillStyle = bg
  c.fill()
  c.strokeStyle = ink
  c.lineWidth = snapped ? 1.5 : 1.25
  c.stroke()
}

// Only mask the axis on the overlay. The base (including exported images) always
// keeps its original prices, and neither price line moves when the two cross.
function clearLabelSpace(chart: Chart, y: number) {
  const { o, w, W, axisLabels = [], axisBadges = 1 } = chart
  for (let i = 0; i < axisLabels.length; i++) {
    const half = i < axisBadges ? 12 : 8 // the current price and drawn levels, then plain tick labels
    const gap = Math.abs(y - axisLabels[i]) - half - 12
    if (gap < 8) {
      o.fillStyle = bg
      o.globalAlpha = 1 - Math.max(0, gap) / 8
      o.fillRect(W - 1, axisLabels[i] - half, w - W + 1, half * 2)
      o.globalAlpha = 1
    }
  }
}

// Clear the previous cross and label strips. Tool previews may span the entire surface.
export function clearCrosshair(chart: Chart) {
  const { o, w, h, W, H, bottom, panelHeight, cross } = chart
  if (!cross) {
    if (chart.overlayDirty) o.clearRect(0, 0, w, h)
    return
  }
  const [x, y] = cross
  o.clearRect(x - 8, y - 8, 16, 16)
  // The furthest mask reaches 32 + 12px from the inspected label. A snapped
  // label may be offset another 22px to leave room for the drawing handle.
  const extent = chart.snapped ? 68 : 46
  o.clearRect(W - 45, clamp(y, 12, bottom - 12) - extent, w - W + 45, extent * 2)
  o.clearRect(x - 2, 0, 4, h)
  o.clearRect(0, y - 2, w, 4)
  // Includes any whole labels hidden beside the time.
  o.clearRect(clamp(x - 55, 0, W - 110) - 52, H - 1, 214, h - H + 1)
  if (panelHeight) for (let base = bottom; base < H; base += panelHeight) o.clearRect(0, base, 260, 30)
  chart.cross = null
}

// Studies under the chart show their values at the cursor over their latest ones.
function paintPanelValues(chart: Chart, i: number) {
  const { o, bottom, panelHeight, panelLeft, panels, last } = chart
  const values = panelLabels(chart, i)
  panels.forEach((k, j) => {
    const base = bottom + j * panelHeight
    o.fillStyle = bg
    o.fillRect(panelLeft - 3, base + 4, 4 + o.measureText(panelLabels(chart, last)[j]).width, 22)
    label(o, values[j], panelLeft, base + 15, studies[k][1])
  })
}

function paintPrice(chart: Chart, [px, py]: Pixel, hit: Hit) {
  const { o, w, W, bottom, sym, pinned: pin } = chart
  const text = price(sym, pin?.[1] ?? hit?.point[1] ?? chart.value(py))
  let y = clamp(py, 12, bottom - 12)
  if (hit && px > W - 51) y = clamp(y + (y < 40 ? 22 : -22), 12, bottom - 12)
  clearLabelSpace(chart, y)
  if (hit) {
    const width = w - W + 42
    block(o, hit.level + '  ' + text, w - width, y, ink, bg, width)
  } else if (pin) {
    const inPrice = py >= 0 && py < bottom
    const prefix = inPrice ? '' : py < 0 ? '↑ ' : '↓ '
    const left = inPrice ? W : W - 16
    block(o, prefix + text, left, y, ink, bg, w - left)
  } else block(o, text, W, y, raise, ink, w - W)
}

function paintTime(chart: Chart, cx: number, time: number) {
  const { o, W, H } = chart
  const left = clamp(cx - 55, 0, W - 110)
  // Hide a label the time would otherwise cut in half.
  o.fillStyle = bg
  for (const at of chart.timeLabels ?? [])
    if (Math.abs(at - left - 55) < 81) o.fillRect(at - 22, H + 4, 44, 24)
  block(o, fullTime(time), left, H + 16, raise, ink, 110)
}

// Follow the cursor, or stay on a pinned price. Returns the candle being read.
function paintCross(chart: Chart, [px, py]: Pixel, drawing: boolean, hit: Hit) {
  const { o, W, H, bottom, bars, last, pinned: pin, points } = chart
  const inTime = px >= 0 && px < W
  const inPrice = py >= 0 && py < bottom
  if (!pin && !(inTime && py >= 0 && py < H)) return last
  let i = inTime ? clamp(Math.floor(chart.start + px / chart.dx), chart.first, last) : last
  // A rolling window may move the pinned candle offscreen or drop it.
  // Keep the price line without showing OHLC from a different candle.
  if (pin && bars[i][0] !== pin[0]) i = last
  if (points.length && chart.tool !== 'brush' && py < bottom) {
    const end: Point = hit?.point ?? [chart.timeAt(px), chart.value(py)]
    if (chart.tool === 'horizontal' || chart.tool === 'text') points[0] = end
    chart.preview =
      chart.tool === 'horizontal' || end[0] !== points[0][0] || end[1] !== points[0][1] ? end : null
  }
  if (i !== last && chart.panelHeight) paintPanelValues(chart, i)
  const cx = drawing || pin ? px : chart.x(i)
  if (!points.length && !chart.selection && inTime && (!pin || inPrice)) chart.cross = [cx, py]
  if (inTime) chart.upright(o, cx, H, quiet, dash)
  if (!pin || inPrice) chart.across(o, py, W, quiet, dash)
  if (pin && chart.cross) handle(o, cx, py, true)
  if (pin || (inPrice && chart.value(py) > 0)) paintPrice(chart, [px, py], hit)
  if (inTime)
    paintTime(chart, cx, pin?.[0] ?? (drawing ? (hit?.point[0] ?? chart.timeAt(px)) : bars[i][0]))
  return i
}

// A drawing before its last point is down.
function paintDraft(chart: Chart, hit: Hit) {
  const { o, tool, points, preview } = chart
  if (!points.length || tool === 'cross') return
  const [time, value] = points[0]
  if (tool === 'brush' || tool === 'horizontal') chart.draw(o, { kind: tool, points })
  else if (preview) chart.draw(o, { kind: tool, points: [points[0], preview] })
  if (tool !== 'brush' && (!hit || hit.point[0] !== time || hit.point[1] !== value))
    handle(o, chart.tx(time), chart.y(value), false)
}

function paintSelection(chart: Chart, hit: Hit) {
  const { o, W, bottom, selection, cursor } = chart
  if (!selection) return
  const { line: original, anchor, moving } = selection
  let draft = original
  o.save()
  o.beginPath()
  o.rect(0, 0, W, bottom)
  o.clip()
  if (moving && anchor && cursor) {
    const [x, y] = cursor
    if (inside(chart, x, y))
      draft = moveAnchor(original, anchor, hit?.point ?? [chart.timeAt(x), chart.value(y)])
    chart.draw(o, draft)
  }
  // A resting line has no ring, which would read as one of its dots. It drags from anywhere.
  if (moving || draft.kind !== 'horizontal')
    eachAnchor(chart, draft, (x, y, a, b) => handle(o, x, y, anchor?.x === a && anchor.y === b))
  o.restore()
}

// A finger hides what it is placing, so repeat it clear of the hand.
function paintTouched(chart: Chart, [x, y]: Pixel, hit: Hit) {
  const { o, w, bottom, sym } = chart
  if (!inside(chart, x, y)) return
  const [time, value] = hit?.point ?? [chart.timeAt(x), chart.value(y)]
  const info = fullTime(time) + ' UTC  ·  ' + price(sym, value)
  const width = Math.ceil(o.measureText(info).width) + 20
  const left = clamp(x - width / 2, 4, w - width - 4)
  block(o, info, left, y > 80 ? y - 60 : Math.min(bottom - 14, y + 58), ink, bg, width)
}

// Everything above the candles that follows the pointer. Returns the candle being read.
export function paintCrosshair(chart: Chart) {
  const { selection, pinned: pin, tool } = chart
  const cursor: Pixel | null | undefined = pin ? [chart.tx(pin[0]), chart.y(pin[1])] : chart.cursor
  chart.overlayDirty = !!cursor || chart.points.length > 0 || !!selection
  const drawing = selection?.moving || (!!tool && tool !== 'cross')
  const hit = (chart.snapped = drawing && chart.cursor ? snapTarget(chart, chart.cursor) : null)
  const at: Pixel | null = cursor ? [hit?.x ?? cursor[0], hit?.y ?? cursor[1]] : null
  const i = at ? paintCross(chart, at, drawing, hit) : chart.last
  paintDraft(chart, hit)
  if (selection) paintSelection(chart, hit)
  else if (hit) handle(chart.o, hit.x, hit.y, true)
  if (chart.touching && drawing && chart.cursor && tool !== 'brush')
    paintTouched(chart, chart.cursor, hit)
  return i
}
