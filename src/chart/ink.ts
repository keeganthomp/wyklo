import { palette } from '../shared/palette.ts'
import { percent } from '../shared/format.ts'
import { fibLevels } from './anchors.ts'
import { badgeHeight } from './level-labels.ts'
import type { Drawing } from './drawings.ts'

// Marks shared by the chart and the server's link previews.
type Context = CanvasRenderingContext2D
const { bg, ink, quiet } = palette

export function line(
  c: Context,
  x: number,
  y: number,
  a: number,
  b: number,
  color: string,
  width = 1,
  dashes: number[] = [],
) {
  c.beginPath()
  c.strokeStyle = color
  c.lineWidth = width
  if (dashes.length) c.setLineDash(dashes)
  c.moveTo(x, y)
  c.lineTo(a, b)
  c.stroke()
  if (dashes.length) c.setLineDash([])
}
export function label(
  c: Context,
  text: string | number,
  x: number,
  y: number,
  color = quiet,
  align: CanvasTextAlign = 'left',
) {
  c.fillStyle = color
  c.textAlign = align
  c.fillText(String(text), x, y)
}
export function block(
  c: Context,
  text: string,
  x: number,
  y: number,
  color: string,
  tone = bg,
  w = c.measureText(text).width + 14,
) {
  c.fillStyle = color
  c.beginPath()
  c.roundRect(x, y - badgeHeight / 2, w, badgeHeight, 4)
  c.fill()
  label(c, text, x + w / 2, y + 0.5, tone, 'center')
}

// Where times and prices land on a surface, and how wide one candle and the whole pane are.
interface Surface {
  tx(time: number): number
  y(price: number): number
  dx: number
  W: number
}
export function paintStroke(c: Context, { kind, points, text }: Drawing, { tx, y: at, dx, W }: Surface) {
  if (kind === 'brush') {
    c.strokeStyle = ink
    c.lineWidth = 1.5
    c.beginPath()
    for (const [t, p] of points) c.lineTo(tx(t), at(p))
    return c.stroke()
  }
  const y = at(points[0][1])
  if (kind === 'horizontal') return line(c, 0, y, W, y, ink, 1.5)
  const x = tx(points[0][0])
  if (kind === 'text') return label(c, text || '', x, y, 'white')
  const [time, value] = points.at(-1)!
  const a = tx(time)
  const b = at(value)
  if (kind === 'trend') line(c, x, y, a, b, ink, 1.8)
  if (kind === 'rect' || kind === 'ruler') {
    c.fillStyle = ink + '1a'
    c.strokeStyle = ink
    c.lineWidth = 1
    c.fillRect(x, y, a - x, b - y)
    c.strokeRect(x, y, a - x, b - y)
    if (kind === 'ruler')
      block(
        c,
        percent((value / points[0][1] - 1) * 100) + ' · ' + Math.round(Math.abs(a - x) / dx) + ' bars',
        Math.min(a, W - 129),
        b - 15,
        ink,
      )
  }
  if (kind === 'fib')
    for (const level of fibLevels) {
      const py = y + (b - y) * level
      line(c, x, py, a, py, ink)
      label(c, level, Math.min(x, a) + 4, py - 8, ink)
    }
}
