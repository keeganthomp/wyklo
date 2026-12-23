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
  const header = Math.round(48 * scale)
  out.width = base.width
  out.height = base.height + header
  const ctx = out.getContext('2d')
  if (!ctx) throw Error('Chart image unavailable.')
  ctx.fillStyle = palette.bg
  ctx.fillRect(0, 0, out.width, header)
  ctx.font = '500 ' + 14 * scale + 'px Inter, sans-serif'
  ctx.fillStyle = palette.ink
  ctx.fillText(
    brand + '   ·   ' + sym + '/USD   ·   ' + frame + '   ·   Jupiter',
    16 * scale,
    30 * scale,
    out.width - 32 * scale,
  )
  ctx.drawImage(base, 0, header)
  if (drawings && !chart.hidden) {
    chart.paintDrawings()
    if (chart.ink) ctx.drawImage(chart.ink.canvas, 0, header)
  }
  const name = [brand.toLowerCase(), sym, frame].join('-') + '.png'
  return new Promise<File>((resolve, reject) =>
    out.toBlob((blob) => {
      if (!blob) return reject(Error('Could not save the chart. Try again.'))
      resolve(new File([blob], name, { type: blob.type }))
    }, 'image/png'),
  )
}
