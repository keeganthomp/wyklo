import type { SKRSContext2D } from '@napi-rs/canvas'
import type { Candle } from '../../src/market/timeline.ts'
import { palette } from '../../src/shared/palette.ts'

// What every link preview shares, whether the build draws it or the server does.
export const cardWidth = 1200
export const cardHeight = 630

export function startCard(c: SKRSContext2D) {
  c.fillStyle = palette.bg
  c.fillRect(0, 0, cardWidth, cardHeight)
  c.save()
  c.fillStyle = palette.ink
  c.font = '540 38px Inter'
  c.letterSpacing = '-1.9px'
  c.textAlign = 'right'
  c.fillText('Wyklo', 1130, 566)
  c.restore()
}

// Candles from edge to edge, brighter toward the newest. Feeds shrink these, so wicks are heavy.
export function drawCandles(
  c: SKRSContext2D,
  bars: Candle[],
  y: (price: number) => number,
  count = bars.length,
) {
  const step = cardWidth / count
  const body = Math.round(step * 0.29) * 2
  c.save()
  c.lineWidth = 2.5
  bars.forEach(([, open, high, low, close], i) => {
    const slot = count - bars.length + i
    const x = (slot + 0.5) * step
    const top = y(Math.max(open, close))
    const bottom = Math.max(top + 3, y(Math.min(open, close)))
    c.globalAlpha = 0.25 + (0.75 * slot) / count
    c.fillStyle = c.strokeStyle = close >= open ? palette.up : palette.down
    c.beginPath()
    // Stop at the body, or a faded wick would show through it.
    c.moveTo(x, y(high))
    c.lineTo(x, top)
    c.moveTo(x, bottom)
    c.lineTo(x, Math.max(bottom, y(low)))
    c.stroke()
    c.beginPath()
    c.roundRect(x - body / 2, top, body, bottom - top, 2)
    c.fill()
  })
  c.restore()
}
