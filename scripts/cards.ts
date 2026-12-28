import { readFile } from 'node:fs/promises'
import { createCanvas, GlobalFonts, Path2D, type SKRSContext2D } from '@napi-rs/canvas'
import { cardHeight, cardWidth, drawCandles, startCard } from '../server/market/card.ts'
import type { Candle } from '../src/market/timeline.ts'
import { palette } from '../src/shared/palette.ts'
import { findScene } from '../src/home/scene.ts'
import { sketches } from '../src/home/figure.ts'
import { strands } from '../src/home/strands.ts'

if (!GlobalFonts.registerFromPath('public/inter.woff2', 'Inter')) throw Error('Missing brand font')

const { ink, bg, gray, quiet } = palette

// Every raster icon is drawn from the favicon. Platforms add their own corners.
const mark = await readFile('public/wyklo.svg', 'utf8')
const strokes = [...mark.matchAll(/<path d="([^"]+)" stroke="([^"]+)" stroke-width="([^"]+)"/g)]
if (!strokes.length) throw Error('Missing lines in the favicon')

export function icon(size: number) {
  const canvas = createCanvas(size, size)
  const c = canvas.getContext('2d')
  c.scale(size / 32, size / 32)
  c.fillStyle = bg
  c.fillRect(0, 0, 32, 32)
  for (const [, line, color, width] of strokes) {
    c.strokeStyle = color
    c.lineWidth = Number(width)
    c.stroke(new Path2D(line))
  }
  return canvas.toBuffer('image/png')
}

type Sketch = (typeof sketches)[number]
function figure(c: SKRSContext2D, { main, other, dotted, ring }: Sketch) {
  c.save()
  c.translate(500, 10)
  c.scale(1.05, 1.05)
  c.lineWidth = 4
  c.lineCap = 'round'
  c.strokeStyle = quiet
  if (dotted) c.setLineDash([0.1, 13])
  c.stroke(new Path2D(other))
  c.setLineDash([])
  c.strokeStyle = ink
  c.stroke(new Path2D(main))
  c.beginPath()
  c.arc(...ring, 11, 0, 2 * Math.PI)
  c.fillStyle = bg
  c.fill()
  c.stroke()
  c.restore()
}

// Made-up candles. The seed is fixed so every build draws the same ones.
function candles(c: SKRSContext2D) {
  const count = 38
  let seed = 11
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const course = (i: number) =>
    130 * (i / count) - 46 * Math.sin(i / 3.4) - 20 * Math.sin(i / 1.3 + 1) - 290
  let open = course(0)
  const bars = Array.from({ length: count }, (_, i): Candle => {
    const close = course(i + 1) + (random() - 0.5) * 34
    const high = Math.max(open, close) + 6 + random() * 26
    const low = Math.min(open, close) - 6 - random() * 26
    const bar: Candle = [i, open, high, low, close, 0]
    open = close
    return bar
  })
  drawCandles(c, bars, (value) => -value)
  return bars
}
// Two people drawing at once, as on the homepage. See src/home/together.ts.
function together(c: SKRSContext2D) {
  const bars = candles(c)
  // Leave room for a name on the right.
  const scene = findScene(bars.slice(0, -7))
  if (!scene) throw Error('The card has nothing to draw')
  const x = (i: number) => ((i + 0.5) * cardWidth) / bars.length
  c.save()
  c.fillStyle = ink
  c.font = '500 26px Inter'
  for (const [name, [from, to], above] of [
    ['Friend', scene.highs, true],
    ['You', scene.lows, false],
  ] as const) {
    c.strokeStyle = ink
    c.lineWidth = 4
    c.beginPath()
    c.moveTo(x(from[0]), -from[1])
    c.lineTo(x(to[0]), -to[1])
    c.stroke()
    c.save()
    c.translate(x(to[0]) - 5, -to[1] - 5)
    const arrow = new Path2D('M5 5 15 45 25 27.5 42.5 20Z')
    c.strokeStyle = bg
    c.lineWidth = 7
    c.stroke(arrow)
    c.fill(arrow)
    c.beginPath()
    c.roundRect(48, above ? -46 : 10, c.measureText(name).width + 38, 52, 26)
    c.fill()
    c.fillStyle = bg
    c.fillText(name, 67, above ? -11 : 45)
    c.restore()
  }
  c.restore()
}

export const drawings: Record<string, Sketch> = {
  'chart-rooms': sketches[0],
  room: sketches[0],
  charts: sketches[1],
  'paper-trading': sketches[2],
}

// Feeds shrink these to a few hundred pixels, so lines are heavier here than on the page.
export function card(title: string, style: string, caption: string) {
  const canvas = createCanvas(cardWidth, cardHeight)
  const c = canvas.getContext('2d')
  startCard(c)
  if (drawings[style]) figure(c, drawings[style])
  else if (style === 'app') candles(c)
  else if (style === 'home') together(c)
  else {
    c.save()
    c.translate(0, -40)
    c.scale(2, 2)
    strands(c, 600, 210)
    c.restore()
  }
  c.fillStyle = ink
  c.font = '400 92px Inter'
  c.letterSpacing = '-5.4px'
  const lines = title.split(/(?<=\.) /)
  lines.forEach((text, i) => c.fillText(text, 68, 500 - (lines.length - 1 - i) * 92))
  c.fillStyle = gray
  c.font = '400 34px Inter'
  c.letterSpacing = '-0.8px'
  c.fillText(caption, 72, 566)
  return canvas.toBuffer('image/jpeg', style === 'room' ? 79 : 90)
}
