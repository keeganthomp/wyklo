import { clamp } from '../shared/format.ts'
import type { Chart, Pixel } from './chart.ts'
import type { Drawing, Point } from './drawings.ts'

export const fibLevels = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1] as const

// A box corner can take time from one endpoint and price from the other.
export interface Anchor {
  index: number
  x: number
  y: number
}

export function inside(chart: Chart, x: number, y: number) {
  return x >= 0 && x < chart.W && y >= 0 && y < chart.bottom
}

function editable({ room }: Chart, line: Drawing) {
  return !room || !!(room.allowed && 'me' in room && room.me && 'id' in line && line.id === room.me)
}

export function eachAnchor(
  chart: Chart,
  drawing: Drawing,
  visit: (px: number, py: number, x: number, y: number) => void,
) {
  const { kind, points } = drawing
  if (chart.hidden || !editable(chart, drawing) || kind === 'brush' || !points.length) return
  const cursor = chart.snapped?.x ?? chart.cursor?.[0] ?? chart.W / 2
  const x =
    kind === 'horizontal'
      ? cursor >= 0 && cursor < chart.W
        ? cursor
        : chart.W / 2
      : chart.tx(points[0][0])
  const y = chart.y(points[0][1])
  if (inside(chart, x, y)) visit(x, y, 0, 0)
  if (!points[1]) return
  const a = chart.tx(points[1][0])
  const b = chart.y(points[1][1])
  if (inside(chart, a, b)) visit(a, b, 1, 1)
  if (kind === 'rect' || kind === 'ruler') {
    if (inside(chart, x, b)) visit(x, b, 0, 1)
    if (inside(chart, a, y)) visit(a, y, 1, 0)
  }
}

export function hitAnchor(chart: Chart, [px, py]: Pixel, touch: boolean): Anchor | null {
  const { drawings } = chart
  if (chart.hidden || !drawings?.length || !inside(chart, px, py)) return null
  const radius2 = (touch ? 22 : 10) ** 2
  let best = Infinity
  let index = -1
  let x = 0
  let y = 0
  let level = -1
  let gap = touch ? 10 : 5
  let i = drawings.length
  function check(a: number, b: number, tx: number, price: number) {
    const d = (a - px) ** 2 + (b - py) ** 2
    if (d <= radius2 && d < best) {
      best = d
      index = i
      x = tx
      y = price
    }
  }
  // Reverse paint order breaks ties. A horizontal line never obscures a handle.
  while (i--) {
    const line = drawings[i]
    if (line.kind !== 'horizontal') {
      eachAnchor(chart, line, check)
      if (best === 0) break
    } else if (index < 0 && line.points.length && editable(chart, line)) {
      const row = chart.y(line.points[0][1])
      const d = Math.abs(row - py)
      if (inside(chart, px, row) && (d < gap || (level < 0 && d === gap))) {
        level = i
        gap = d
      }
    }
  }
  if (index < 0) index = level
  return index < 0 ? null : { index, x, y }
}

// Test the painted segments only on press, never during crosshair movement.
// A press in the middle of a box should still start a normal chart pan.
export function hitStroke(chart: Chart, [px, py]: Pixel, touch: boolean): number {
  const { drawings, W, bottom } = chart
  if (chart.hidden || !drawings?.length || !inside(chart, px, py)) return -1
  const radius2 = (touch ? 10 : 5) ** 2
  let index = -1
  let best = Infinity
  let i = drawings.length
  function segment(x: number, y: number, a: number, b: number) {
    if (Math.max(x, a) < 0 || Math.min(x, a) >= W || Math.max(y, b) < 0 || Math.min(y, b) >= bottom)
      return
    const dx = a - x
    const dy = b - y
    // Clamp the projection to the portion inside the pane. Diagonals can
    // pass near a corner without ever crossing the visible chart.
    const start = Math.max(
      0,
      dx ? (dx > 0 ? -x : W - x) / dx : 0,
      dy ? (dy > 0 ? -y : bottom - y) / dy : 0,
    )
    const end = Math.min(
      1,
      dx ? (dx > 0 ? W - x : -x) / dx : 1,
      dy ? (dy > 0 ? bottom - y : -y) / dy : 1,
    )
    if (start > end) return
    const t = clamp(((px - x) * dx + (py - y) * dy) / (dx * dx + dy * dy || 1), start, end)
    const d = (px - x - t * dx) ** 2 + (py - y - t * dy) ** 2
    if (d <= radius2 && d < best) {
      best = d
      index = i
    }
  }
  while (i-- && best > 0) {
    const line = drawings[i]
    const { points, kind } = line
    if (!editable(chart, line) || kind === 'brush' || !points.length) continue
    const y = chart.y(points[0][1])
    if (kind === 'horizontal') {
      segment(0, y, W, y)
      continue
    }
    const x = chart.tx(points[0][0])
    if (kind === 'text') {
      segment(x, y, x + (chart.ink?.measureText(line.text || '').width ?? 0), y)
      continue
    }
    if (!points[1]) continue
    const a = chart.tx(points[1][0])
    const b = chart.y(points[1][1])
    if (kind === 'trend') segment(x, y, a, b)
    else if (kind === 'fib') {
      for (const level of fibLevels) {
        const row = y + (b - y) * level
        segment(x, row, a, row)
      }
    } else {
      segment(x, y, a, y)
      segment(x, b, a, b)
      segment(x, y, x, b)
      segment(a, y, a, b)
    }
  }
  return index
}

export function moveAnchor(line: Drawing, { x, y }: Anchor, [time, price]: Point): Drawing {
  const { points, kind } = line
  if (kind === 'brush' || !points[x] || !points[y]) return line
  if (x !== y && kind !== 'rect' && kind !== 'ruler') return line
  if (kind === 'horizontal') time = points[0][0]
  if (
    !Number.isFinite(time) ||
    !Number.isFinite(price) ||
    Math.abs(time) >= 1e12 ||
    price <= 0 ||
    price >= 1e12
  )
    return line
  if (points[x][0] === time && points[y][1] === price) return line
  if (points.length === 2) {
    const sameTime = points[1 - x][0] === time
    const samePrice = points[1 - y][1] === price
    if ((sameTime && samePrice) || ((kind === 'rect' || kind === 'fib') && (sameTime || samePrice)))
      return line
  }

  const next = points.slice()
  if (x === y) next[x] = [time, price]
  else {
    next[x] = [time, points[x][1]]
    next[y] = [points[y][0], price]
  }
  return { ...line, points: next }
}
