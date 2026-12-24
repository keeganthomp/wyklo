import { readFile } from 'node:fs/promises'
import { createCanvas, GlobalFonts, Path2D, type SKRSContext2D } from '@napi-rs/canvas'
import { palette } from '../src/shared/palette.ts'
import { sketches } from '../src/home/figure.ts'
import { strands } from '../src/home/strands.ts'

if (!GlobalFonts.registerFromPath('public/inter.woff2', 'Inter')) throw Error('Missing brand font')

const { ink, bg, gray, quiet, up, down } = palette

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

// Made-up candles for the app's card. The seed is fixed so every build draws the same ones.
function candles(c: SKRSContext2D) {
  const count = 38
  const step = 1200 / count
  let seed = 11
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const course = (i: number) =>
    290 - 130 * (i / count) + 46 * Math.sin(i / 3.4) + 20 * Math.sin(i / 1.3 + 1)
  let open = course(0)
  c.save()
  c.lineWidth = 2.5
  for (let i = 0; i < count; i++) {
    const close = course(i + 1) + (random() - 0.5) * 34
    const x = (i + 0.5) * step
    c.globalAlpha = 0.25 + (0.75 * i) / count
    c.fillStyle = c.strokeStyle = close <= open ? up : down
    c.beginPath()
    c.moveTo(x, Math.min(open, close) - 6 - random() * 26)
    c.lineTo(x, Math.max(open, close) + 6 + random() * 26)
    c.stroke()
    c.beginPath()
    c.roundRect(x - 9, Math.min(open, close), 18, Math.max(3, Math.abs(close - open)), 2)
    c.fill()
    open = close
  }
  c.restore()
}

export const drawings: Record<string, Sketch> = {
  charts: sketches[0],
  'paper-trading': sketches[1],
  'chart-rooms': sketches[2],
  room: sketches[2],
}

// Feeds shrink these to a few hundred pixels, so lines are heavier here than on the page.
export function card(title: string, style: string, caption: string) {
  const canvas = createCanvas(1200, 630)
  const c = canvas.getContext('2d')
  c.fillStyle = bg
  c.fillRect(0, 0, 1200, 630)
  if (drawings[style]) figure(c, drawings[style])
  else if (style === 'app') candles(c)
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
  c.fillStyle = ink
  c.font = '540 38px Inter'
  c.letterSpacing = '-1.9px'
  c.textAlign = 'right'
  c.fillText('Wyklo', 1130, 566)
  return canvas.toBuffer('image/jpeg', style === 'room' ? 79 : 90)
}
