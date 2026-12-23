import { readFile } from 'node:fs/promises'
import { createCanvas, GlobalFonts, Path2D, type SKRSContext2D } from '@napi-rs/canvas'
import { palette } from '../src/shared/palette.ts'
import { sketches } from '../src/home/figure.ts'
import { strands } from '../src/home/strands.ts'

if (!GlobalFonts.registerFromPath('public/inter.woff2', 'Inter')) throw Error('Missing brand font')

const { ink, bg, quiet } = palette

// Every raster icon is drawn from the favicon. Platforms add their own corners.
const mark = await readFile('public/wyklo.svg', 'utf8')
const attribute = (name: string) => mark.match(new RegExp(` ${name}="([^"]+)"`))![1]
const letter = new Path2D(attribute('d'))

export function icon(size: number) {
  const canvas = createCanvas(size, size)
  const c = canvas.getContext('2d')
  c.scale(size / 32, size / 32)
  c.fillStyle = bg
  c.fillRect(0, 0, 32, 32)
  c.strokeStyle = ink
  c.lineWidth = Number(attribute('stroke-width'))
  c.lineCap = c.lineJoin = 'round'
  c.stroke(letter)
  return canvas.toBuffer('image/png')
}

type Sketch = (typeof sketches)[number]
function figure(c: SKRSContext2D, { main, other, dotted, ring }: Sketch) {
  c.save()
  c.translate(500, 10)
  c.scale(1.05, 1.05)
  c.lineWidth = 2
  c.lineCap = 'round'
  c.strokeStyle = quiet
  if (dotted) c.setLineDash([0.1, 10])
  c.stroke(new Path2D(other))
  c.setLineDash([])
  c.strokeStyle = ink
  c.stroke(new Path2D(main))
  c.beginPath()
  c.arc(...ring, 8, 0, 2 * Math.PI)
  c.fillStyle = bg
  c.fill()
  c.stroke()
  c.restore()
}

export const drawings: Record<string, Sketch> = {
  charts: sketches[0],
  'paper-trading': sketches[1],
  'chart-rooms': sketches[2],
  room: sketches[2],
}

export function card(title: string, style: string) {
  const canvas = createCanvas(1200, 630)
  const c = canvas.getContext('2d')
  c.fillStyle = bg
  c.fillRect(0, 0, 1200, 630)
  if (drawings[style]) figure(c, drawings[style])
  else {
    c.translate(0, -20)
    strands(c, 1200, 440)
    c.translate(0, 20)
  }
  c.fillStyle = ink
  c.font = '400 92px Inter'
  c.letterSpacing = '-5.4px'
  const lines = title.split(/(?<=\.) /)
  lines.forEach((text, i) => c.fillText(text, 68, 570 - (lines.length - 1 - i) * 92))
  c.font = '540 34px Inter'
  c.letterSpacing = '-1.7px'
  c.textAlign = 'right'
  c.fillText('Wyklo', 1130, 570)
  return canvas.toBuffer('image/jpeg', style === 'room' ? 79 : 90)
}
