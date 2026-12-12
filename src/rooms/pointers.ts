import type { Point } from '../chart/drawings.ts'
import type { Chart } from '../chart/chart.ts'
import { type Room, type Cursor, point, shape } from './protocol.ts'

// Separate surface keeps remote cursors off both the candle and local crosshair paths.
export function pointers(chart: Chart, room: Room) {
  const layer = document.createElement('canvas')
  layer.className = 'peers'
  chart.el.append(layer)
  const c = layer.getContext('2d')!
  const states = new Map<string, Cursor & { x: number; y: number; at: number; width?: number }>()
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let frame = 0,
    expiry: number,
    lastTime = 0,
    preview = false
  const dirty: { x: number; y: number; width: number }[] = []
  function redraw() {
    if (!frame && (preview || dirty.length || states.size)) frame = requestAnimationFrame(paint)
  }
  function paint() {
    frame = 0
    const { W, bottom, tx, y } = chart
    if (!tx || !chart.bars.length) {
      layer.hidden = true
      return
    }
    if (layer.hidden) layer.hidden = false
    const dpr = devicePixelRatio || 1
    const w = Math.round(chart.w * dpr),
      h = Math.round(chart.h * dpr)
    if (layer.width !== w || layer.height !== h) {
      layer.width = w
      layer.height = h
    }
    c.setTransform(dpr, 0, 0, dpr, 0, 0)
    // Clear only the previous cursor/label footprints unless a preview spanned the chart.
    if (preview) c.clearRect(0, 0, chart.w, chart.h)
    else for (const r of dirty) c.clearRect(r.x, r.y, r.width, 68)
    dirty.length = 0
    preview = false
    c.save()
    c.beginPath()
    c.rect(0, 0, W, bottom)
    c.clip()
    const now = performance.now()
    const ease = reduced.matches ? 1 : 1 - Math.exp(-(now - lastTime) / 26)
    lastTime = now
    let nextExpiry = Infinity
    for (const [id, s] of states) {
      const user = room.people.find((p) => p.id === id)
      if (!user || s.symbol !== chart.sym || now - s.at > 3200) {
        states.delete(id)
        continue
      }
      nextExpiry = Math.min(nextExpiry, s.at + 3210)
      const x = tx(s.p[0]),
        py = y(s.p[1])
      if (!Number.isFinite(x + py)) continue
      if (user.draw && s.line && !chart.hidden) {
        preview = true
        chart.draw(c, s.line)
      }
      if (x < 0 || x > W || py < 0 || py > bottom) continue
      s.x = Number.isFinite(s.x) ? s.x + (x - s.x) * ease : x
      s.y = Number.isFinite(s.y) ? s.y + (py - s.y) * ease : py
      if (Math.abs(x - s.x) + Math.abs(py - s.y) > 0.4) redraw()
      c.save()
      c.translate(s.x, s.y)
      c.beginPath()
      c.moveTo(0, 0)
      c.lineTo(4, 16)
      c.lineTo(8, 9)
      c.lineTo(15, 6)
      c.closePath()
      c.fillStyle = '#f4f4f5'
      c.strokeStyle = '#18181a'
      c.lineWidth = 1.8
      c.stroke()
      c.fill()
      c.font = '550 11px Inter,sans-serif'
      const width = (s.width ??= c.measureText(user.name).width + 16)
      const left = x + width + 10 > W ? -width - 5 : 9,
        top = py + 36 > bottom ? -25 : 11
      dirty.push({
        x: Math.floor(s.x + Math.min(left, 0)) - 4,
        y: Math.floor(s.y) - 28,
        width: Math.ceil(width) + 32,
      })
      c.beginPath()
      c.roundRect(left, top, width, 22, 7)
      c.fill()
      c.fillStyle = '#171719'
      c.fillText(user.name, left + 8, top + 15)
      c.restore()
    }
    c.restore()
    if (!frame) {
      clearTimeout(expiry)
      if (states.size) expiry = setTimeout(redraw, nextExpiry - now)
    }
  }
  function receive(id: string, cursor: Cursor | null) {
    const user = room.people.find((p) => p.id === id)
    if (!user || id === room.me) return
    if (!cursor) {
      if (states.delete(id)) redraw()
      return null
    }
    if (!point(cursor.p) || cursor.symbol !== chart.sym) return
    const data = {
      p: cursor.p,
      symbol: chart.sym,
      line: user.draw ? shape(cursor.line, true) : undefined,
    }
    states.set(id, { ...(states.get(id) ?? { x: NaN, y: NaN }), ...data, at: performance.now() })
    redraw()
    return data
  }
  return {
    receive,
    redraw,
    close() {
      clearTimeout(expiry)
      cancelAnimationFrame(frame)
      layer.remove()
    },
  }
}
export function position(chart: Chart) {
  if (!chart.cursor || !chart.timeAt || !chart.bars.length) return null
  const [x, y] = chart.cursor
  if (x < 0 || x > chart.W || y < 0 || y > chart.bottom) return null
  const p: Point = [chart.timeAt(x), chart.value(y)]
  const { points, preview, tool } = chart
  const line =
    points.length && preview && tool !== 'cross'
      ? { kind: tool, points: tool === 'brush' ? points.slice(-64) : [points[0], preview] }
      : undefined
  return { p, symbol: chart.sym, line } satisfies Cursor
}
