import { reducedMotionQuery } from '../shared/motion.ts'
import { palette } from '../shared/palette.ts'
import type { Drawing, Point } from '../chart/drawings.ts'
import type { Chart } from '../chart/chart.ts'
import { type Room, type Cursor, point, shape } from './protocol.ts'
import { playback } from './playback.ts'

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

// Keep the end of a drawing on the cursor that holds it, which plays a moment behind.
function follow(line: Drawing, newest: Point, shown: Point): Drawing {
  const end = line.points.at(-1)!
  if (end[0] !== newest[0] || end[1] !== newest[1]) return line
  return { ...line, points: [...line.points.slice(0, -1), shown] }
}

// Separate surface keeps remote cursors off both the candle and local crosshair paths.
export function pointers(chart: Chart, room: Room) {
  const layer = document.createElement('canvas')
  layer.className = 'peers'
  chart.el.append(layer)
  const c = layer.getContext('2d')!
  const states = new Map<
    string,
    Pick<Cursor, 'symbol' | 'line'> & {
      track: ReturnType<typeof playback>
      at: number
      sprite?: ReturnType<typeof sprite>
    }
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
      if (!user || s.symbol !== chart.sym || now - s.at > 3200) {
        states.delete(id)
        continue
      }
      // A quiet cursor fades instead of blinking out.
      const alpha = Math.min(1, (3200 - now + s.at) / 400)
      nextExpiry = Math.min(nextExpiry, s.at + (alpha < 1 ? 3210 : 2810))
      if (alpha < 1 && !reduced.matches) redraw()
      // A brush stroke arrives whole, so its tip and the cursor both show the newest sample.
      const newest = s.track.latest()
      const { p, moving } =
        s.line?.kind === 'brush' || reduced.matches ? { p: newest, moving: false } : s.track.at(now)
      if (moving) redraw()
      const x = tx(p[0])
      const py = y(p[1])
      if (!Number.isFinite(x + py)) continue
      if (user.draw && s.line && !chart.hidden) {
        preview = true
        chart.draw(c, follow(s.line, newest, p))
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
      t: Number.isFinite(cursor.t) ? cursor.t : undefined,
    }
    const at = performance.now()
    const uid = cursor.line?.uid
    if (data.line && typeof uid === 'string' && /^[a-f0-9-]{36}$/.test(uid)) {
      data.line.uid = uid
      if (!chart.drawings.some((l) => l.uid === uid))
        finishing.set(id, { line: data.line, symbol: chart.sym, until: at + 1600 })
    }
    const state = states.get(id)
    const { p, symbol, line, t } = data
    const track = state?.symbol === symbol ? state.track : playback()
    track.push(p, at, t)
    // The finished drawing takes over from the one in hand, and the cursor stays.
    states.set(id, { symbol, line: line?.uid ? undefined : line, track, at, sprite: state?.sprite })
    redraw()
    return data
  }
  return {
    receive,
    redraw,
    count: () => states.size,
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
  return { p, symbol: chart.sym, line, t: performance.now() } satisfies Cursor
}
