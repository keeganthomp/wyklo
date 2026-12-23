import { createCanvas, GlobalFonts, type SKRSContext2D } from '@napi-rs/canvas'
import { palette } from '../src/shared/palette.ts'
import { poses, type Pose } from '../src/home/figure.ts'
import { strands } from '../src/home/strands.ts'

if (!GlobalFonts.registerFromPath('public/inter.woff2', 'Inter')) throw Error('Missing brand font')

const { ink, bg, quiet } = palette

export function icon(size: number) {
  const canvas = createCanvas(size, size)
  const c = canvas.getContext('2d')
  c.scale(size / 32, size / 32)
  c.fillStyle = bg
  c.fillRect(0, 0, 32, 32)
  c.strokeStyle = ink
  c.lineWidth = 3.5
  c.lineJoin = 'round'
  c.beginPath()
  c.moveTo(5.5, 8.5)
  c.lineTo(10.5, 23.5)
  c.lineTo(16, 8.5)
  c.lineTo(21.5, 23.5)
  c.lineTo(26.5, 8.5)
  c.stroke()
  return canvas.toBuffer('image/png')
}

function figure(c: SKRSContext2D, { main, mainRange, other, otherRange, dotted, ring }: Pose) {
  const [left, top, width, height] = [500, 24, 632, 400]
  const place = (x: number, y: number) => [left + x * width, top + y * height] as const
  const stroke = (curve: Pose['main'], [from, to]: Pose['mainRange'], color: string) => {
    c.beginPath()
    for (let i = 0; i <= 96; i++) {
      const x = from + ((to - from) * i) / 96
      c.lineTo(...place(x, curve(x)))
    }
    c.strokeStyle = color
    c.stroke()
  }
  c.lineWidth = 2
  c.lineCap = 'round'
  if (dotted) c.setLineDash([0.1, 10])
  stroke(other, otherRange, quiet)
  c.setLineDash([])
  stroke(main, mainRange, ink)
  c.beginPath()
  c.arc(...place(ring, main(ring)), 8, 0, 2 * Math.PI)
  c.fillStyle = bg
  c.fill()
  c.stroke()
}

const drawings: Record<string, Pose> = {
  charts: poses[0],
  'paper-trading': poses[1],
  'chart-rooms': poses[2],
  room: poses[2],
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
