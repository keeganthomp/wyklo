import type { Ticker } from '../market/assets.ts'
import { read, save } from '../shared/storage.ts'
import type { Chart } from './chart.ts'

export const drawingModes = {
  cross: 'Crosshair',
  trend: 'Trend line',
  horizontal: 'Horizontal line',
  fib: 'Fibonacci retracement',
  rect: 'Rectangle',
  brush: 'Brush',
  text: 'Text',
  ruler: 'Measure',
}
export type Tool = keyof typeof drawingModes
export type Point = [time: number, price: number]
export interface Drawing {
  kind: Exclude<Tool, 'cross'>
  points: Point[]
  text?: string
  // When a watched drawing was drawn or last moved, in milliseconds. Never leaves this browser.
  at?: number
  // Names a private drawing through every edit, so its alert can follow it. Never leaves this browser.
  key?: string
  uid?: string
  rev?: number
}

export const keyed = (line: Drawing): Drawing =>
  line.key ? line : { ...line, key: crypto.randomUUID() }

// Drawings from before they had keys get one the first time they are read. Saved at once, so
// that two tabs can't name the same line differently.
export function savedLines(symbol: Ticker) {
  const saved = read<Drawing[]>('lines' + symbol, [])
  if (saved.every((l) => l.key)) return saved
  const lines = saved.map(keyed)
  save('lines' + symbol, lines)
  return lines
}

// Server acknowledgements replace local objects. A rejected optimistic move
// can share a revision with the winning edit. Brushes are immutable.
type Stroke = Drawing & { id?: string; symbol?: string }
export function sameStroke(a: Stroke, b: Stroke) {
  return (
    a === b ||
    (!!a.uid &&
      a.uid === b.uid &&
      a.id === b.id &&
      a.symbol === b.symbol &&
      (a.rev ?? 0) === (b.rev ?? 0) &&
      a.kind === b.kind &&
      a.text === b.text &&
      (a.points === b.points ||
        a.kind === 'brush' ||
        (a.points.length === b.points.length &&
          a.points.every(([t, v], i) => t === b.points[i][0] && v === b.points[i][1]))))
  )
}

// Evenly spaced points, with both ends.
export function sample(points: Point[], limit: number) {
  return points.length <= limit
    ? points
    : Array.from(
        { length: limit },
        (_, i) => points[Math.round((i * (points.length - 1)) / (limit - 1))],
      )
}

// Allow for stroke width and antialiasing. Check label bounds separately for annotated shapes.
export function outside(chart: Chart, x: number, y: number, a: number, b: number) {
  return (
    (x < -2 && a < -2) ||
    (x > chart.W + 2 && a > chart.W + 2) ||
    (y < -2 && b < -2) ||
    (y > chart.bottom + 2 && b > chart.bottom + 2)
  )
}

// Completed strokes are immutable. Their chart-space bounds survive pan, zoom and log switches.
const bounds = new WeakMap<Point[], [number, number, number, number]>()
export function brushOutside(chart: Chart, points: Point[]) {
  let box = bounds.get(points)
  if (!box) {
    let [left, low] = points[0]
    let right = left
    let high = low
    for (const [time, price] of points) {
      left = Math.min(left, time)
      right = Math.max(right, time)
      low = Math.min(low, price)
      high = Math.max(high, price)
    }
    box = [left, low, right, high]
    bounds.set(points, box)
  }
  const [left, low, right, high] = box
  return outside(chart, chart.tx(left), chart.y(low), chart.tx(right), chart.y(high))
}

// Pointer samples append until release. A changed chart transform invalidates the projected path.
const previews = new WeakMap<Point[], { tx: Chart['tx']; y: Chart['y']; path: Path2D; count: number }>()
export function brushPreview({ tx, y, points }: Chart) {
  let cached = previews.get(points)
  if (!cached || cached.tx !== tx || cached.y !== y) {
    cached = { tx, y, path: new Path2D(), count: 0 }
    previews.set(points, cached)
  }
  while (cached.count < points.length) {
    const [t, p] = points[cached.count++]
    cached.path.lineTo(tx(t), y(p))
  }
  return cached.path
}
