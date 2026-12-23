import { createCanvas, GlobalFonts, type SKRSContext2D } from '@napi-rs/canvas'
import { palette } from '../src/shared/palette.ts'
import { random, strands } from '../src/home/strands.ts'

if (!GlobalFonts.registerFromPath('public/inter.woff2', 'Inter')) throw Error('Missing brand font')

const { ink, bg, up, down } = palette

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

// A schematic, never a room screenshot or historical price series.
function candles(c: SKRSContext2D, seed: number) {
  const rand = random(seed)
  let previous = 526
  for (let x = 2; x < 1200; x += 16) {
    const end = 535 - 0.12 * x + 29 * Math.sin(x / 63) + 14 * Math.sin(x / 27) + rand() * 56
    const top = Math.min(end, previous),
      height = Math.abs(previous - end)
    c.fillStyle = end < previous ? up : down
    c.fillRect(x, top, 10, Math.max(3, height))
    c.fillRect(x + 4, top - 12, 2, height + 20 + rand() * 13)
    previous = end
  }
}

function cursor(c: SKRSContext2D, x: number, y: number, color: string) {
  c.save()
  c.translate(x, y)
  c.fillStyle = color
  c.strokeStyle = bg
  c.lineWidth = 4
  c.lineJoin = 'round'
  c.beginPath()
  c.moveTo(0, 0)
  c.lineTo(55, 34)
  c.lineTo(26, 40)
  c.lineTo(12, 65)
  c.closePath()
  c.stroke()
  c.fill()
  c.restore()
}

export function card(title: string, style: string, seed = 22) {
  const canvas = createCanvas(1200, 630)
  const c = canvas.getContext('2d')
  c.fillStyle = bg
  c.fillRect(0, 0, 1200, 630)
  function line(content: string, y: number, px: number, weight: number, color = ink) {
    c.textAlign = 'center'
    c.fillStyle = color
    c.font = weight + ' ' + px + 'px Inter'
    c.letterSpacing = -px * 0.052 + 'px'
    c.fillText(content, 600, y, 1080)
  }
  if (style === 'home') {
    c.save()
    c.translate(0, -20)
    strands(c, 1200, 440)
    c.restore()
    c.fillStyle = ink
    c.font = '400 92px Inter'
    c.letterSpacing = '-5.4px'
    title.split(/(?<=\.) /).forEach((text, i) => c.fillText(text, 68, 478 + i * 92))
    c.font = '540 34px Inter'
    c.letterSpacing = '-1.7px'
    c.textAlign = 'right'
    c.fillText('Wyklo', 1130, 570)
  } else {
    line('Wyklo', 114, 48, 600)
    line(title, 252, title.length > 19 ? 75 : 89, 480)
    if (style === 'room') line('Chart room', 327, 38, 450, '#aaaab0')
    else candles(c, seed)
    if (style === 'room' || style === 'chart-rooms') {
      c.strokeStyle = ink
      c.lineWidth = 3
      c.beginPath()
      c.moveTo(315, 543)
      c.lineTo(908, 427)
      c.stroke()
      cursor(c, 365, 409, ink)
      cursor(c, 856, 450, '#b6b6bf')
    }
  }
  return canvas.toBuffer('image/jpeg', style === 'home' ? 91 : style === 'room' ? 79 : 86)
}
