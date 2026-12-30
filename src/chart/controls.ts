import { reducedMotion } from '../shared/motion.ts'
import { hitAnchor, hitStroke, inside } from './anchors.ts'
import type { Chart, Pixel } from './chart.ts'
import { candleIndex, type Candle } from '../market/timeline.ts'
import { assets } from '../market/assets.ts'
import { hitDot } from './dots.ts'
import type { Point } from './drawings.ts'
import { clamp, levelInput, price } from '../shared/format.ts'

const levels = ['', 'Open', 'High', 'Low', 'Close']
const holdMs = 175
// A wheel or trackpad gesture ends after this long without an event.
const wheelPauseMs = 150
const clickRadius = 2
export const clampScale = (scale: number) => clamp(scale, 0.3, 6)
// Whole screen pixels, both odd or both even, so every wick sits in the exact middle of its body.
export function candleWidths(dx: number, dpr = 1): [wick: number, body: number] {
  const width = dx * dpr * 0.66
  const wick = Math.max(1, Math.min(Math.floor(dpr), Math.round(width)))
  let body = wick + 2 * Math.max(0, Math.round((width - wick) / 2))
  if (body > wick && body > dx * dpr - 1) body -= 2
  return [wick / dpr, body / dpr]
}

// Compare both axes in pixels. A body edge can be nearer than a wick at the exact pointer price.
function nearestLevel(
  bar: Candle,
  y: number,
  project: (price: number) => number,
  chart?: Chart,
  dx = 0,
) {
  const candles = !chart || chart.opts.type === 'candles'
  const body = chart && candles ? Math.max(0, dx - candleWidths(chart.dx, chart.dpr)[1] / 2) : dx
  let best = 0
  let distance = chart ? (chart.touching ? 14 : 8) ** 2 : Infinity
  for (let i = candles ? 1 : 4; i <= 4; i++) {
    const py = project(bar[i]!)
    if (chart && (py < 0 || py >= chart.bottom)) continue
    const d = (py - y) ** 2 + (i === 1 || i === 4 ? body : dx) ** 2
    if (d < distance || (!best && d === distance)) {
      best = i
      distance = d
    }
  }
  return best
}

export function snapPrice(bar: Candle, y: number, project: (price: number) => number) {
  return bar[nearestLevel(bar, y, project)]
}

// Resolve only the candle under the pointer. Clamp neither time nor price to a
// distant bar. The same pixels define a hit on linear and logarithmic scales.
export function snapTarget(chart: Chart, [x, y]: Pixel) {
  const tool = chart.selection?.moving ? chart.selection.line.kind : chart.tool
  if (
    !chart.snap ||
    chart.bypass ||
    tool === 'cross' ||
    tool === 'brush' ||
    tool === 'text' ||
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
  const index = nearestLevel(b, y, chart.y, chart, Math.abs(center - x))
  if (!index) return null
  const value = b[index]!
  return { point: [b[0], value] as Point, level: levels[index], x: center, y: chart.y(value) }
}

// Keyboard users can inspect actual observations across gaps. Announce only
// deliberate steps or requests, never a stream of background price ticks.
function inspectKey(chart: Chart, e: KeyboardEvent) {
  const { key } = e
  if (
    e.target !== chart.el ||
    e.altKey ||
    e.metaKey ||
    e.ctrlKey ||
    e.isComposing ||
    chart.tool !== 'cross' ||
    chart.selection ||
    chart.awaitingProjection ||
    !chart.bars.length ||
    !chart.x ||
    !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter'].includes(key)
  )
    return
  e.preventDefault()
  const { bars, pinned, sym, cursor } = chart
  let i = pinned
    ? candleIndex(bars, pinned[0])
    : cursor && cursor[0] >= 0 && cursor[0] < chart.W
      ? clamp(Math.floor(chart.start + cursor[0] / chart.dx), chart.first, chart.last)
      : chart.last
  const readout = chart.el.ownerDocument.getElementById('chartReadout')!
  const step = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0
  if (pinned && bars[i]?.[0] !== pinned[0] && !step) {
    readout.textContent = 'This candle is no longer available.'
    return
  }
  i = clamp(i + step, 0, bars.length - 1)
  const bar = bars[i]
  // Hitting the first or last candle must not reset an adjusted target.
  let value = pinned && pinned[0] === bar[0] ? pinned[1] : bar[4]
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    const unit = 10 ** assets[sym].digits
    const ticks = Math.round(Number(levelInput(sym, value)) * unit)
    const delta = (key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1)
    value = Math.max(1, ticks + delta) / unit
  }
  if (!levelInput(sym, value)) return
  chart.stopMotion()
  chart.cursor = null
  // Keep the cursor visible at either edge without disturbing manual zoom.
  const x = chart.x(i)
  if (x < 0 || x >= chart.W) {
    chart.room?.detach?.()
    const target = x < 0 ? chart.dx : chart.W - chart.dx
    const max = bars.length - chart.visible
    chart.offset = clamp(max - i - 0.5 + target / chart.dx, 0, max)
    chart.events.custom()
    chart.render()
  }
  if (!pinned || pinned[0] !== bar[0] || pinned[1] !== value) chart.pinPrice(bar[0], value)
  chart.hover()
  const time = new Date(bar[0] * 1000).toISOString().slice(0, 16).replace('T', ' ')
  const detail =
    key === 'Enter'
      ? levels
          .slice(1)
          .map((label, j) => label + ' ' + price(sym, bar[j + 1]))
          .join(', ')
      : ''
  readout.textContent = `${sym} ${time} UTC, ${price(sym, value)}. ${detail}`
}

export function bindControls(chart: Chart) {
  const el = chart.el
  const touches = new Map<number, Pixel>()
  let dragState: ReturnType<typeof beginDrag> | null = null
  let hoverFrame = 0
  let drawingClick = false
  let wheeled = { at: -Infinity, sideways: false }
  el.onkeydown = (e) => {
    if (!touches.size) inspectKey(chart, e)
  }
  function refresh() {
    if (hoverFrame) cancelAnimationFrame(hoverFrame)
    hoverFrame = 0
    chart.hover()
  }
  function discardGesture() {
    dragState = null
    if (chart.selection) chart.deselect()
    chart.cursor = null
    chart.points = []
    chart.preview = null
    refresh()
  }
  const beginDrag = (p: Pixel, time: number, touch: boolean) => ({
    selection: chart.selection,
    // A finger left over from a pinch can pan but cannot start a hold.
    inspectAt: Infinity,
    click: false,
    view: chart.viewRevision,
    moving: false,
    finishing: chart.points.length > 0,
    p,
    time,
    touch,
    lastX: p[0],
    velocity: 0,
    panX: p[0],
    scale: chart.scale,
    pan: chart.panY,
  })
  // A swipe that scrolls the page would flash a reading on its way, so wait for the hold.
  function showWhenHeld(drag: ReturnType<typeof beginDrag>) {
    chart.cursor = null
    setTimeout(() => {
      if (dragState !== drag || drag.moving || drag.inspectAt === Infinity) return
      chart.cursor = drag.p
      refresh()
    }, holdMs)
  }
  // These sit on the chart but keep their own clicks.
  const onControl = ({ target }: Event) =>
    target === chart.latest || !!(target as Element).closest?.('.dataCredit, #sharedChart')
  function pos(e: MouseEvent): Pixel {
    if (e.target === el || (e.target as HTMLElement).id === 'overlay') return [e.offsetX, e.offsetY]
    const r = el.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }
  // On a longer page an upright swipe over the candles scrolls it. Every other touch is the chart's,
  // so the page has to stay still under it.
  if (chart.inPage) {
    el.addEventListener(
      'touchmove',
      (e) => {
        const drag = dragState
        const held = drag && (drag.moving || drag.p[0] >= chart.W || e.timeStamp >= drag.inspectAt)
        if (held || touches.size > 1) e.preventDefault()
      },
      { passive: false },
    )
  }
  const free = ([x, y]: Pixel): Point => [chart.timeAt(x), chart.value(y)]
  function pointer(e: PointerEvent) {
    chart.touching = e.pointerType === 'touch'
    chart.bypass = e.altKey
  }
  const point = (p: Pixel) => snapTarget(chart, p)?.point ?? free(p)
  function modifier(e: KeyboardEvent) {
    if (
      e.key !== 'Alt' ||
      e.repeat ||
      (chart.tool === 'cross' && !chart.selection?.moving) ||
      !chart.cursor
    )
      return
    chart.bypass = e.altKey
    refresh()
  }
  el.ownerDocument?.addEventListener('keydown', modifier)
  el.ownerDocument?.addEventListener('keyup', modifier)
  el.onwheel = (e) => {
    if (chart.inPage && !e.ctrlKey && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) return
    e.preventDefault()
    if (!chart.dx || !chart.bars.length || chart.awaitingProjection) return
    if (chart.selection?.moving) return
    chart.room?.detach?.()
    const clearOverlay = chart.selection || chart.pinned
    if (chart.selection) chart.deselect()
    if (chart.pinned) chart.unpin(false)
    const [x] = pos(e)
    // Keep to the direction a swipe started in, so a slightly crooked pan never zooms.
    const across = Math.abs(e.deltaX)
    const along = Math.abs(e.deltaY)
    const bias = e.timeStamp - wheeled.at < wheelPauseMs ? (wheeled.sideways ? 3 : 1 / 3) : 1
    wheeled = { at: e.timeStamp, sideways: across * bias > along }
    // A mouse reports a few big steps, and a trackpad many small ones.
    const steps = !!chart.zooming || (along >= 40 && !e.ctrlKey)
    if (x > chart.W) {
      const factor = Math.exp(-e.deltaY * 0.002)
      if (steps) chart.glideStretch(factor)
      else chart.stretch(factor)
    } else if (wheeled.sideways) {
      chart.stopMotion()
      // A zoom earlier in the same wheel burst can still be waiting for paint.
      const count = clamp(chart.count ?? chart.visible, 12, chart.most)
      const offset = clamp(chart.offset - e.deltaX / chart.dx, 0, chart.bars.length - count)
      if (offset !== chart.offset) {
        chart.offset = offset
        chart.render()
      }
    } else {
      // Browsers report a trackpad pinch as a wheel with Ctrl held, in hundredths of its scale.
      const factor = Math.exp(clamp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0016), -0.45, 0.45))
      if (steps) chart.glideZoom(factor, x)
      else chart.zoom(factor, x)
    }
    // Scrolling into a boundary can still dismiss a pin or drawing handles.
    if (clearOverlay && !chart.queued) refresh()
  }
  el.ondblclick = (e) => {
    if (drawingClick || chart.tool !== 'cross' || onControl(e)) return
    if (pos(e)[0] >= chart.W) return chart.autoScale()
    chart.home()
    chart.events.custom()
  }
  // Safari reports a trackpad pinch as its own gesture. On touch screens the pointers cover it.
  let pinch = 1
  el.addEventListener?.('gesturestart', (e) => {
    e.preventDefault()
    pinch = 1
  })
  el.addEventListener?.('gesturechange', (e) => {
    e.preventDefault()
    const { scale } = e as Event & { scale: number }
    if (touches.size || !chart.dx || chart.awaitingProjection) return
    chart.zoom(pinch / scale, pos(e as MouseEvent)[0])
    pinch = scale
  })
  // The drawing under a press, and the event if it was on a dot.
  function pick(p: Pixel): Chart['selection'] {
    if (chart.tool !== 'cross' || !chart.drawings?.length) return
    const anchor = hitAnchor(chart, p, chart.touching)
    const index = anchor?.index ?? hitStroke(chart, p, chart.touching)
    const stroke = chart.drawings[index]
    const dot = hitDot(chart, p, chart.touching, stroke)
    const line = dot?.line ?? stroke
    if (!line) return
    const reveal = !!dot?.away
    const held = line === stroke && !reveal ? anchor : null
    // The event being read may only exist as of when it was chosen.
    const kept = dot?.chosen ? chart.selection?.reading : undefined
    const reading = kept ?? (dot && { visit: dot.visit, confirmed: chart.confirmed })
    return { line, anchor: held, moving: false, reading, reveal }
  }
  el.onpointerdown = (e) => {
    if (!chart.bars.length || !chart.x || chart.awaitingProjection) return
    if (onControl(e) || touches.size >= 2 || e.button > 0) return
    chart.stopMotion()
    const p = pos(e)
    drawingClick = chart.tool !== 'cross'
    if (!touches.size && drawingClick && (p[0] >= chart.W || p[1] >= chart.bottom)) return
    el.setPointerCapture(e.pointerId)
    touches.set(e.pointerId, p)
    if (touches.size > 1) return discardGesture()
    if (chart.pinned) chart.unpin(false)
    chart.cursor = p
    pointer(e)
    // Letting go of a drawing hides its older dots, so look at what was pressed first, and keep hold
    // of the same one so they don't blink.
    const picked = pick(p)
    // A gesture that clears a drawing can still pan or select another stroke,
    // but must not also pin a price on release.
    if (chart.selection || picked) drawingClick = true
    if (picked?.line !== chart.selection?.line) chart.deselect()
    chart.selection = picked
    dragState = beginDrag(p, e.timeStamp, e.pointerType === 'touch' && chart.tool === 'cross')
    if (!drawingClick && inside(chart, ...p)) {
      if (dragState.touch) dragState.inspectAt = e.timeStamp + holdMs
      else dragState.click = e.pointerType === 'mouse' && !e.ctrlKey && !e.metaKey && !e.altKey
    }
    if (chart.inPage && dragState.touch) showWhenHeld(dragState)
    // Preview immediately, but wait for release to commit in case a second finger starts a pinch.
    if (chart.tool !== 'cross') {
      const pt = point(p)
      if (!dragState.finishing) chart.points = [pt]
      chart.preview = dragState.finishing || chart.tool === 'horizontal' ? pt : null
    }
    refresh()
  }
  el.onpointermove = (e) => {
    if (!chart.bars.length || !chart.x || chart.awaitingProjection) return
    const prev = touches.get(e.pointerId)
    if (!prev && (touches.size || e.pointerType === 'touch')) return
    const p = pos(e)
    if (!prev) el.style.cursor = p[0] >= chart.W ? 'ns-resize' : p[1] >= chart.H ? 'ew-resize' : ''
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
    if (!drag && (e.pointerType === 'touch' || chart.pinned)) return
    if (drag && drag.view !== chart.viewRevision) return
    if (drag?.click) {
      // Returning to the original pixel after panning is still a drag.
      if (Math.hypot(p[0] - drag.p[0], p[1] - drag.p[1]) <= clickRadius) return
      drag.click = false
    }
    if (drag?.selection) {
      const selected = drag.selection
      if (chart.selection !== selected) return
      if (selected.anchor) {
        pointer(e)
        chart.cursor = p
        if (!selected.moving && Math.hypot(p[0] - drag.p[0], p[1] - drag.p[1]) > (drag.touch ? 5 : 2)) {
          selected.moving = true
          chart.updateDrawings()
        }
        if (!hoverFrame && !chart.queued) hoverFrame = requestAnimationFrame(refresh)
        return
      }
      if (Math.hypot(p[0] - drag.p[0], p[1] - drag.p[1]) < 4) return
      chart.deselect()
      drag.selection = undefined
    }
    // A short hold locks inspection instead of panning.
    const inspect = drag && !drag.moving && e.timeStamp >= drag.inspectAt
    if (drag?.touch && !inspect) {
      const across = Math.abs(p[0] - drag.p[0])
      const along = Math.abs(p[1] - drag.p[1])
      if (!drag.moving && Math.hypot(across, along) < 4) return
      chart.cursor = null
      // Leave the page its swipe, however crooked.
      if (chart.inPage && !drag.moving && along > across && drag.p[0] < chart.W) {
        dragState = null
        return refresh()
      }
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
        panX,
        pan,
      } = drag
      // Only moving the chart leaves the host's view. Drawing, pinning and reading stay with it.
      if (x >= chart.W) {
        chart.room?.detach?.()
        chart.scale = clampScale(scale * Math.exp((y - p[1]) * 0.006))
      } else if (y >= chart.H && (!drag.touch || chart.inPage)) {
        chart.zoom(Math.exp((panX - p[0]) * 0.005))
        drag.panX = p[0]
        return
      } else {
        const next = clamp(chart.offset + (p[0] - panX) / chart.dx, 0, chart.bars.length - chart.visible)
        drag.panX = p[0]
        if (next === chart.offset && chart.scale === 1) {
          if (drag.touch && chart.overlayDirty) refresh()
          if (!drag.touch && !hoverFrame) hoverFrame = requestAnimationFrame(refresh)
          return
        }
        chart.room?.detach?.()
        chart.offset = next
        if (chart.scale !== 1) chart.panY = pan + (p[1] - y) / chart.priceHeight
      }
      chart.render()
      return
    }
    if (!hoverFrame && !chart.queued) hoverFrame = requestAnimationFrame(refresh)
  }
  el.onpointerup = (e) => {
    if (!touches.delete(e.pointerId)) return
    const drag = dragState
    if (drag && drag.view !== chart.viewRevision) {
      dragState = null
      if (e.pointerType === 'touch' && chart.cursor) {
        chart.cursor = null
        refresh()
      }
      return
    }
    // Compare timestamps on release too. A stationary hold has no move events
    // and needs no timer per touch. A pan never turns into a hold on a pause.
    if (drag && !drag.moving && (drag.click || e.timeStamp >= drag.inspectAt)) {
      const p = pos(e)
      dragState = null
      if (drag.click && Math.hypot(p[0] - drag.p[0], p[1] - drag.p[1]) > clickRadius) return
      chart.cursor = null
      chart.pin(p)
      refresh()
      return
    }
    if (drag?.selection) {
      dragState = null
      if (chart.selection !== drag.selection) return
      const p = pos(e)
      if (p[0] < 0 || p[0] >= chart.W || p[1] < 0 || p[1] >= chart.bottom) return discardGesture()
      pointer(e)
      if (drag.selection.anchor) {
        if (Math.hypot(p[0] - drag.p[0], p[1] - drag.p[1]) > (drag.touch ? 5 : 2))
          drag.selection.moving = true
        chart.finishEdit(point(p))
        chart.room?.viewport?.()
      }
      chart.selected()
      if (chart.selection?.reveal) chart.showVisit()
      chart.cursor = chart.touching ? null : p
      refresh()
      return
    }
    if (
      drag?.moving &&
      drag.p[0] < chart.W &&
      e.timeStamp - drag.time < 64 &&
      Math.abs(drag.velocity) > 0.18 &&
      !reducedMotion()
    ) {
      chart.glide = {
        start: performance.now(),
        offset: chart.offset,
        velocity: clamp(drag.velocity, -3, 3),
      }
      chart.render()
    }
    if (chart.points.length && drag && chart.tool !== 'cross') {
      const [x, y] = pos(e)
      const [a, b] = drag.p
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
