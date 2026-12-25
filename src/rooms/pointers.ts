import { reducedMotionQuery } from '../shared/motion.ts'
import { palette } from '../shared/palette.ts'
import { clamp } from '../shared/format.ts'
import type { Drawing, Point } from '../chart/drawings.ts'
import type { Chart } from '../chart/chart.ts'
import { type Room, type Cursor, point, shape } from './protocol.ts'

// Cache the arrow and name on one small sheet, even when the label flips at an edge.
function sprite(name: string, dpr: number) {
  const image = document.createElement('canvas')
  const c = image.getContext('2d')!
  const font = '500 11px Inter,sans-serif'
  c.font = font
  const width = Math.ceil(c.measureText(name).width) + 16
  image.width = Math.ceil((width + 20) * dpr)
  image.height = Math.ceil(22 * dpr)
  c.scale(dpr, dpr)
  c.beginPath()
  c.moveTo(2, 2)
  c.lineTo(6, 18)
  c.lineTo(10, 11)
  c.lineTo(17, 8)
  c.closePath()
  c.fillStyle = palette.ink
  c.strokeStyle = palette.bg
  c.lineWidth = 1.8
  c.stroke()
  c.fill()
  c.beginPath()
  c.roundRect(20, 0, width, 22, 11)
  c.fill()
  c.font = font
  c.fillStyle = palette.bg
  c.fillText(name, 28, 15)
  return { image, width, dpr }
}

// Samples arrive less often than the screen draws, and unevenly. Travel to each one in about the
// time the next takes to come, so the cursor moves at a steady pace instead of in steps.
interface Glide {
  from: Point
  to: Point
  start: number
  gap: number
}
export function glideAt({ from, to, start, gap }: Glide, now: number): Point {
  const k = clamp((now - start) / (gap * 1.1), 0, 1)
  return [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k]
}
export function glideTo(last: Glide | undefined, to: Point, now: number): Glide {
  if (!last) return { from: to, to, start: now, gap: 16 }
  const wait = now - last.start
  // A longer wait means the hand stopped, which says nothing about the next sample.
  const gap = wait < 300 ? last.gap + (Math.min(wait, 120) - last.gap) * 0.25 : last.gap
  return { from: glideAt(last, now), to, start: now, gap }
}

// Separate surface keeps remote cursors off both the candle and local crosshair paths.
export function pointers(chart: Chart, room: Room) {
  const layer = document.createElement('canvas')
  layer.className = 'peers'
  chart.el.append(layer)
  const c = layer.getContext('2d')!
  const states = new Map<
    string,
    Omit<Cursor, 'p'> & { glide: Glide; sprite?: ReturnType<typeof sprite> }
  >()
  // Hold a bounded, non-authoritative preview across the gap between pen-up and sync.
  const finishing = new Map<string, { line: Drawing; symbol: Chart['sym']; until: number }>()
  const reduced = matchMedia(reducedMotionQuery)
  let frame = 0
  let expiry: number
  let preview = false
  const dirty: { x: number; y: number; width: number }[] = []
  function redraw(project = false) {
    if (!preview && !dirty.length && !states.size && !finishing.size) return
    if (project) {
      cancelAnimationFrame(frame)
      paint(performance.now())
    } else if (!frame) frame = requestAnimationFrame(paint)
  }
  function paint(now: number) {
    frame = 0
    const { W, bottom, tx, y } = chart
    if (!tx || !chart.bars.length) {
      layer.hidden = true
      return
    }
    if (layer.hidden) layer.hidden = false
    const dpr = devicePixelRatio || 1
    const w = Math.round(chart.w * dpr)
    const h = Math.round(chart.h * dpr)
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
    let nextExpiry = Infinity
    for (const [id, draft] of finishing) {
      if (
        draft.until <= now ||
        draft.symbol !== chart.sym ||
        !room.people.some((p) => p.id === id && p.draw)
      ) {
        finishing.delete(id)
        continue
      }
      nextExpiry = Math.min(nextExpiry, draft.until)
      if (!chart.hidden) {
        preview = true
        chart.draw(c, draft.line)
      }
    }
    for (const [id, s] of states) {
      const user = room.people.find((p) => p.id === id)
      if (!user || s.symbol !== chart.sym || now - s.glide.start > 3200) {
        states.delete(id)
        continue
      }
      // A quiet cursor fades instead of blinking out.
      const alpha = Math.min(1, (3200 - now + s.glide.start) / 400)
      nextExpiry = Math.min(nextExpiry, s.glide.start + (alpha < 1 ? 3210 : 2810))
      if (alpha < 1 && !reduced.matches) redraw()
      const { to } = s.glide
      const p = s.line || reduced.matches ? to : glideAt(s.glide, now)
      if (p[0] !== to[0] || p[1] !== to[1]) redraw()
      const x = tx(p[0])
      const py = y(p[1])
      if (!Number.isFinite(x + py)) continue
      if (user.draw && s.line && !chart.hidden) {
        preview = true
        chart.draw(c, s.line)
      }
      if (x < 0 || x > W || py < 0 || py > bottom) continue
      if (s.sprite?.dpr !== dpr) s.sprite = sprite(user.name, dpr)
      const { width, image } = s.sprite
      const left = x + width + 10 > W ? -width - 5 : 9
      const top = py + 36 > bottom ? -25 : 11
      const px = Math.round(x * dpr) / dpr
      const sy = Math.round(py * dpr) / dpr
      c.globalAlpha = reduced.matches ? 1 : alpha
      c.drawImage(image, 0, 0, 20 * dpr, 20 * dpr, px - 2, sy - 2, 20, 20)
      c.drawImage(image, 20 * dpr, 0, width * dpr, 22 * dpr, px + left, sy + top, width, 22)
      c.globalAlpha = 1
      dirty.push({
        x: Math.floor(x + Math.min(left, 0)) - 4,
        y: Math.floor(py) - 28,
        width: Math.ceil(width) + 32,
      })
    }
    c.restore()
    if (!frame) {
      clearTimeout(expiry)
      if (nextExpiry < Infinity) expiry = setTimeout(redraw, Math.max(1, nextExpiry - now))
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
    const at = performance.now()
    const uid = cursor.line?.uid
    if (data.line && typeof uid === 'string' && /^[a-f0-9-]{36}$/.test(uid)) {
      data.line.uid = uid
      states.delete(id)
      if (!chart.drawings.some((l) => l.uid === uid))
        finishing.set(id, { line: data.line, symbol: chart.sym, until: at + 1600 })
      redraw()
      return data
    }
    const state = states.get(id)
    const { p, symbol, line } = data
    const last = state?.symbol === symbol ? state.glide : undefined
    states.set(id, { symbol, line, glide: glideTo(last, p, at), sprite: state?.sprite })
    redraw()
    return data
  }
  return {
    receive,
    redraw,
    reconcile() {
      for (const [id, draft] of finishing)
        if (chart.drawings.some((l) => l.uid === draft.line.uid)) {
          finishing.delete(id)
          redraw()
        }
    },
    close() {
      clearTimeout(expiry)
      cancelAnimationFrame(frame)
      layer.remove()
    },
  }
}
// Keep the entire gesture visible on the wire, with exact endpoints.
export function sample(points: Point[], limit: number) {
  return points.length <= limit
    ? points
    : Array.from(
        { length: limit },
        (_, i) => points[Math.round((i * (points.length - 1)) / (limit - 1))],
      )
}
export function position(chart: Chart) {
  if (!chart.cursor || !chart.timeAt || !chart.bars.length) return null
  const [x, y] = chart.cursor
  if (x < 0 || x > chart.W || y < 0 || y > chart.bottom) return null
  const p: Point = chart.snapped?.point ?? [chart.timeAt(x), chart.value(y)]
  const { points, preview, tool } = chart
  const line =
    points.length && preview && tool !== 'cross'
      ? {
          kind: tool,
          points:
            tool === 'brush'
              ? sample(points, 64)
              : tool === 'horizontal'
                ? [preview]
                : [points[0], preview],
        }
      : undefined
  return { p, symbol: chart.sym, line } satisfies Cursor
}
