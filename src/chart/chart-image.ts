import { dataCredit } from '../shared/credit.ts'
import { palette } from '../shared/palette.ts'
import type { Chart } from './chart.ts'

// Drawings require an explicit choice, including inside a shared room.
// Order previews, trade markers, chat and cursors are separate layers.
export function chartImage(chart: Chart, brand: string, drawings = false) {
  const { c, sym, frame, w, bars } = chart
  if (!c || !bars.length || !w) throw Error('Wait for the chart to load.')
  const base = c.canvas
  const out = document.createElement('canvas')
  const scale = base.width / w
  const header = Math.round(64 * scale)
  out.width = base.width
  out.height = base.height + header
  const ctx = out.getContext('2d')
  if (!ctx) throw Error('Chart image unavailable.')
  ctx.fillStyle = palette.bg
  ctx.fillRect(0, 0, out.width, header)
  const write = (text: string, x: number, color: string, weight = 400) => {
    ctx.font = `${weight} ${18 * scale}px Inter, sans-serif`
    ctx.letterSpacing = -0.6 * scale + 'px'
    ctx.fillStyle = color
    ctx.fillText(text, x, 38 * scale)
    return ctx.measureText(text).width
  }
  const left = 16 * scale
  const pair = write(sym + '/USD', left, palette.ink)
  write(frame, left + pair + 10 * scale, palette.quiet)
  ctx.textAlign = 'right'
  write(brand, out.width - left, palette.ink, 540)
  // Drawn prices sit on the axis, so leaving the drawings out has to leave those out too.
  const { hidden } = chart
  chart.hidden = hidden || !drawings
  chart.paint()
  ctx.drawImage(base, 0, header)
  if (!chart.hidden) {
    chart.paintDrawings()
    if (chart.ink) ctx.drawImage(chart.ink.canvas, 0, header)
  }
  chart.hidden = hidden
  chart.paint()
  // Where the live chart shows it, clear of the prices.
  ctx.font = `${12 * scale}px Inter, sans-serif`
  ctx.letterSpacing = '0px'
  ctx.fillStyle = palette.faint
  ctx.fillText(dataCredit, out.width - 95 * scale, header + 26 * scale)
  const name = [brand.toLowerCase(), sym, frame].join('-') + '.png'
  return new Promise<File>((resolve, reject) =>
    out.toBlob((blob) => {
      if (!blob) return reject(Error('Could not save the chart. Try again.'))
      resolve(new File([blob], name, { type: blob.type }))
    }, 'image/png'),
  )
}
