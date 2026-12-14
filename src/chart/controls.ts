import type { Chart, Pixel } from './chart.ts'
import type { Candle } from '../market/timeline.ts'
import type { Point } from './drawings.ts'
import { clamp } from '../shared/format.ts'

// Pixel distance preserves log-scale snapping. In a tie prefer the first OHLC value.
export function snapPrice(bar: Candle, y: number, project: (price: number) => number) {
  let best = bar[1],
    distance = Math.abs(project(best) - y)
  for (let i = 2; i <= 4; i++) {
    const d = Math.abs(project(bar[i]) - y)
    if (d < distance) {
      best = bar[i]
      distance = d
    }
  }
  return best
}

// Resolve only the candle under the pointer. Clamp neither time nor price to a
// distant bar. The same pixels define a hit on linear and logarithmic scales.
export function snapTarget(chart: Chart, [x, y]: Pixel) {
  if (
    !chart.snap ||
    chart.bypass ||
    chart.tool === 'cross' ||
    chart.tool === 'brush' ||
    chart.tool === 'text' ||
    x < 0 ||
    x >= chart.W ||
    y < 0 ||
    y >= chart.bottom
  )
    return null
  const i = Math.floor(chart.start + x / chart.dx)
  if (i < chart.first || i > chart.last) return null
  const b = chart.bars[i]
  const center = chart.x(i)
  if (!b || center < 0 || center >= chart.W) return null
  const candles = chart.opts.type === 'candles'
  const value = candles ? snapPrice(b, y, chart.y) : b[4]
  const py = chart.y(value)
  const radius = chart.touching ? 14 : 8
  const body = candles && (value === b[1] || value === b[4])
  const dx = Math.max(0, Math.abs(center - x) - (body ? chart.dx * 0.33 : 0))
  if (py < 0 || py >= chart.bottom || dx * dx + (py - y) ** 2 > radius * radius) return null
  const level = !candles
    ? 'Close'
    : value === b[1]
      ? 'Open'
      : value === b[2]
        ? 'High'
        : value === b[3]
          ? 'Low'
          : 'Close'
  return { point: [b[0], value] as Point, level, x: center, y: py }
}

export function bindControls(chart: Chart) {
  const el = chart.el
  const touches = new Map<number, Pixel>()
  let dragState: ReturnType<typeof beginDrag> | null = null
  let hoverFrame = 0
  let drawingClick = false
  function refresh() {
    if (hoverFrame) cancelAnimationFrame(hoverFrame)
    hoverFrame = 0
    chart.hover()
  }
  function discardGesture() {
    dragState = null
    chart.cursor = null
    chart.points = []
    chart.preview = null
    refresh()
  }
  const beginDrag = (p: Pixel, time: number, touch: boolean) => ({
    moving: false,
    finishing: chart.points.length > 0,
    p,
    time,
    touch,
    lastX: p[0],
    velocity: 0,
    offset: chart.offset,
    scale: chart.scale,
    pan: chart.panY,
  })
  const pos = (e: MouseEvent): Pixel => {
    if (e.target === el || (e.target as HTMLElement).id === 'overlay') return [e.offsetX, e.offsetY]
    const r = el.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }
  const free = ([x, y]: Pixel): Point => [chart.timeAt(x), chart.value(y)]
  function pointer(e: PointerEvent) {
    chart.touching = e.pointerType === 'touch'
    chart.bypass = e.altKey
  }
  const point = (p: Pixel) => snapTarget(chart, p)?.point ?? free(p)
  function modifier(e: KeyboardEvent) {
    if (e.key !== 'Alt' || e.repeat || chart.tool === 'cross' || !chart.cursor) return
    chart.bypass = e.altKey
    refresh()
  }
  el.ownerDocument?.addEventListener('keydown', modifier)
  el.ownerDocument?.addEventListener('keyup', modifier)
  el.onwheel = (e) => {
    e.preventDefault()
    if (!chart.dx || !chart.bars.length) return
    chart.stopMotion()
    const [x] = pos(e)
    if (x > chart.W) {
      chart.scale = clamp(chart.scale * Math.exp(-e.deltaY * 0.002), 0.3, 6)
      chart.render()
    } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      chart.offset -= e.deltaX / chart.dx
      chart.render()
    } else chart.zoom(Math.exp(clamp(e.deltaY * 0.0016, -0.45, 0.45)), x)
  }
  el.ondblclick = (e) => {
    if (drawingClick || chart.tool !== 'cross' || e.target === chart.latest) return
    chart.reset()
    chart.events.custom()
  }
  el.onpointerdown = (e) => {
    if (!chart.bars.length || !chart.x) return
    if (e.target === chart.latest || touches.size >= 2 || e.button > 0) return
    chart.stopMotion()
    const p = pos(e)
    drawingClick = chart.tool !== 'cross'
    if (!touches.size && drawingClick && (p[0] >= chart.W || p[1] >= chart.bottom)) return
    el.setPointerCapture(e.pointerId)
    touches.set(e.pointerId, p)
    if (touches.size > 1) return discardGesture()
    chart.cursor = p
    dragState = beginDrag(p, e.timeStamp, e.pointerType === 'touch' && chart.tool === 'cross')
    // Preview immediately, but wait for release to commit in case a second finger starts a pinch.
    if (chart.tool !== 'cross') {
      pointer(e)
      const pt = point(p)
      if (!dragState.finishing) chart.points = [pt]
      chart.preview = dragState.finishing || chart.tool === 'horizontal' ? pt : null
    }
    refresh()
  }
  el.onpointermove = (e) => {
    if (!chart.bars.length || !chart.x) return
    const prev = touches.get(e.pointerId)
    if (!prev && (touches.size || e.pointerType === 'touch')) return
    const p = pos(e)
    if (prev) {
      touches.set(e.pointerId, p)
      if (touches.size === 2) {
        const [a, b] = touches.values()
        const other = a === p ? b : a
        const old = Math.hypot(prev[0] - other[0], prev[1] - other[1])
        const next = Math.hypot(p[0] - other[0], p[1] - other[1])
        if (old > 5 && next > 5) chart.zoom(old / next, (prev[0] + other[0]) / 2, (p[0] + other[0]) / 2)
        return
      }
    }
    const drag = dragState
    if (!drag && e.pointerType === 'touch') return
    // A short hold locks inspection instead of panning.
    const inspect = drag?.touch && !drag.moving && e.timeStamp - drag.time >= 175
    if (drag?.touch && !inspect) {
      if (!drag.moving && Math.hypot(p[0] - drag.p[0], p[1] - drag.p[1]) < 4) return
      chart.cursor = null
      drag.moving = true
      const dt = e.timeStamp - drag.time
      if (dt > 0) {
        const speed = (p[0] - drag.lastX) / dt
        drag.velocity += (speed - drag.velocity) * Math.min(1, dt / 30)
        drag.time = e.timeStamp
        drag.lastX = p[0]
      }
    } else {
      chart.cursor = p
      if (chart.tool !== 'cross') pointer(e)
    }
    if (chart.points.length) {
      if (chart.tool === 'brush' && drag) {
        // Recover curves sampled between frames without painting for each sample.
        const samples = e.getCoalescedEvents?.()
        if (samples) {
          for (let i = 0; i < samples.length - 1; i++) {
            const sample = samples[i]
            chart.points.push(
              free([p[0] + sample.clientX - e.clientX, p[1] + sample.clientY - e.clientY]),
            )
          }
        }
        chart.preview = free(p)
        chart.points.push(chart.preview)
      }
    } else if (drag && !inspect) {
      const {
        p: [x, y],
        scale,
        offset,
        pan,
      } = drag
      if (x >= chart.W) chart.scale = clamp(scale * Math.exp((y - p[1]) * 0.006), 0.3, 6)
      else {
        const next = clamp(offset + (p[0] - x) / chart.dx, 0, chart.bars.length - chart.visible)
        if (next === chart.offset && chart.scale === 1) {
          if (drag.touch && chart.overlayDirty) refresh()
          if (!drag.touch && !hoverFrame) hoverFrame = requestAnimationFrame(refresh)
          return
        }
        chart.offset = next
        if (chart.scale !== 1) chart.panY = pan + (p[1] - y) / chart.bottom
      }
      chart.render()
      return
    }
    if (!hoverFrame && !chart.queued) hoverFrame = requestAnimationFrame(refresh)
  }
  el.onpointerup = (e) => {
    if (!touches.delete(e.pointerId)) return
    const drag = dragState
    if (
      drag?.moving &&
      drag.p[0] < chart.W &&
      e.timeStamp - drag.time < 64 &&
      Math.abs(drag.velocity) > 0.18 &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      chart.glide = {
        start: performance.now(),
        offset: chart.offset,
        velocity: clamp(drag.velocity, -1.6, 1.6),
      }
      chart.render()
    }
    if (chart.points.length && drag && chart.tool !== 'cross') {
      const [x, y] = pos(e),
        [a, b] = drag.p
      if (x < 0 || x >= chart.W || y < 0 || y >= chart.bottom) return discardGesture()
      pointer(e)
      const pt = point([x, y])
      if (chart.tool === 'text') {
        const room = chart.room
        discardGesture()
        chart.events.text((text) => {
          if (chart.room === room) chart.add({ points: [pt], kind: 'text', text })
        })
        return
      }
      if (chart.tool === 'horizontal') chart.add({ points: [pt], kind: 'horizontal' })
      else if (chart.tool === 'brush') chart.add({ points: [...chart.points, pt], kind: 'brush' })
      else {
        const first = chart.points[0]
        const moved = Math.hypot(x - a, y - b) > (chart.touching ? 6 : 3)
        if ((drag.finishing || moved) && (first[0] !== pt[0] || first[1] !== pt[1]))
          chart.add({ points: [first, pt], kind: chart.tool })
        else chart.preview = null
      }
    }
    dragState = null
    if (touches.size === 1 && chart.tool === 'cross') {
      const [p] = touches.values()
      dragState = beginDrag(p, e.timeStamp, true)
    }
    if (e.pointerType === 'touch') {
      chart.cursor = null
      refresh()
    }
  }
  el.onpointercancel = el.onlostpointercapture = (e) => {
    if (!touches.has(e.pointerId)) return
    touches.clear()
    discardGesture()
  }
  el.onpointerleave = () => {
    if (!chart.cursor || touches.size) return
    chart.cursor = null
    chart.preview = null
    refresh()
  }
}
