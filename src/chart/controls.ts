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

export function bindControls(chart: Chart) {
  const el = chart.el
  const touches = new Map<number, Pixel>()
  let dragState: ReturnType<typeof beginDrag> | null = null
  let hoverFrame = 0
  function refresh() {
    if (hoverFrame) cancelAnimationFrame(hoverFrame)
    hoverFrame = 0
    chart.hover()
  }
  const beginDrag = (p: Pixel, time: number, touch: boolean) => ({
    moving: false,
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
  const point = ([x, y]: Pixel): Point => {
    if (!chart.snap) return [chart.timeAt(x), chart.value(y)]
    const b = chart.bars[clamp(Math.floor(chart.start + x / chart.dx), chart.first, chart.last)]
    return [b[0], snapPrice(b, y, chart.y)]
  }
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
  el.ondblclick = () => {
    chart.reset()
    chart.events.custom()
  }
  el.onpointerdown = (e) => {
    if (!chart.bars.length || !chart.x) return
    if (e.target === chart.latest || touches.size >= 2) return
    chart.stopMotion()
    el.setPointerCapture(e.pointerId)
    const p = pos(e)
    touches.set(e.pointerId, p)
    if (touches.size > 1) {
      dragState = null
      chart.cursor = null
      refresh()
      return
    }
    const touch = e.pointerType === 'touch' && chart.tool === 'cross'
    chart.cursor = p
    dragState = beginDrag(p, e.timeStamp, touch)
    // Touch shows a price immediately. A short hold locks inspection instead of panning.
    if (touch) return refresh()
    if (chart.tool !== 'cross') {
      const pt = point(p)
      if (chart.tool === 'text') {
        dragState = null
        const room = chart.room
        chart.events.text((text) => {
          if (chart.room === room) chart.add({ points: [pt], kind: 'text', text })
        })
        return
      }
      if (chart.tool === 'horizontal') {
        chart.add({ points: [pt], kind: 'horizontal' })
        dragState = null
        return
      }
      if (chart.points.length) {
        chart.add({ points: [chart.points[0], pt], kind: chart.tool })
        dragState = null
        return
      }
      chart.points = [pt]
    }
    refresh()
  }
  el.onpointermove = (e) => {
    if (!chart.bars.length || !chart.x) return
    const p = pos(e)
    if (touches.has(e.pointerId)) {
      const prev = touches.get(e.pointerId)!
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
    } else if (e.pointerType !== 'touch' || drag || chart.points.length) chart.cursor = p
    if (chart.points.length) {
      chart.preview = point(p)
      if (chart.tool === 'brush' && drag) {
        // Recover curves sampled between frames without painting for each sample.
        const samples = e.getCoalescedEvents?.()
        if (samples) {
          for (let i = 0; i < samples.length - 1; i++) {
            const sample = samples[i]
            chart.points.push(
              point([p[0] + sample.clientX - e.clientX, p[1] + sample.clientY - e.clientY]),
            )
          }
        }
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
    if (chart.points.length && dragState && chart.tool !== 'cross') {
      const [x, y] = pos(e),
        [a, b] = dragState.p
      if (Math.hypot(x - a, y - b) > 3 || chart.tool === 'brush')
        chart.add({ points: [...chart.points, point([x, y])], kind: chart.tool })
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
  el.onpointercancel = () => {
    touches.clear()
    chart.cursor = null
    dragState = null
    chart.setTool('cross')
  }
  el.onpointerleave = () => {
    if (!chart.cursor) return
    chart.cursor = null
    refresh()
  }
}
