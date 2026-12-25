import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCanvas } from '@napi-rs/canvas'
import { Chart } from '../src/chart/chart.ts'
import { bindControls, candleWidths } from '../src/chart/controls.ts'
import { studies } from '../src/chart/indicators.ts'
import { timeLabels } from '../src/chart/time-axis.ts'
import { inPage, layoutFor, pageFit } from '../src/home/snapshot.ts'
import { frames } from '../src/market/timeline.ts'
import { fixtureBars } from './fixtures.js'

const whole = (v) => Math.abs(v - Math.round(v)) < 1e-6
const day = 86400

function setup(t, { dpr = 2, calm = false, options } = {}) {
  let now = 0
  const queue = []
  t.mock.method(performance, 'now', () => now)
  Object.assign(globalThis, {
    matchMedia: () => ({ matches: calm }),
    requestAnimationFrame: (paint) => queue.push(paint),
    cancelAnimationFrame() {},
  })
  t.after(() => {
    for (const key of ['matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame'])
      delete globalThis[key]
  })
  const context = () => {
    const c = createCanvas(780 * dpr, 480 * dpr).getContext('2d')
    c.scale(dpr, dpr)
    return c
  }
  const el = { style: {}, setPointerCapture() {} }
  const chart = Object.assign(Object.create(Chart.prototype), {
    dpr,
    el,
    c: context(),
    o: context(),
    opts: { type: 'candles', grid: true, enabled: ['volume'], ...options },
    ticks: new Map(),
    w: 780,
    h: 480,
    offset: 0,
    scale: 1,
    panY: 0,
    events: { custom() {} },
    latest: {},
    tool: 'cross',
    pinned: null,
    points: [],
    hover() {},
  })
  const bars = fixtureBars()
  chart.setData('SOL', '15m', bars)
  // Run frames until the chart rests, and count them.
  function run(limit = 100) {
    let count = 0
    while (queue.length && count < limit) {
      now += 8
      count++
      for (const paint of queue.splice(0)) paint(now)
    }
    return count
  }
  run()
  return { chart, bars, el, run }
}

test('every wick is centered in its body, with a gap between candles, at any zoom and density', () => {
  for (const dpr of [1, 1.25, 1.5, 2, 2.625, 3])
    for (let dx = 0.4; dx < 60; dx += 0.07) {
      const [wick, body] = candleWidths(dx, dpr).map((v) => v * dpr)
      assert.ok(whole(wick) && whole(body) && wick >= 1 && body >= wick)
      assert.ok(whole((body - wick) / 2), `${dx} at ${dpr}`)
      if (dx * dpr >= 2) assert.ok(body <= dx * dpr - 1 + 1e-6 || body === wick, `${dx} at ${dpr}`)
    }
})

test('candles, volume and histograms fill whole screen pixels while panning', (t) => {
  for (const dpr of [1, 1.5, 2, 3]) {
    const { chart } = setup(t, { dpr, options: { enabled: Object.keys(studies) } })
    chart.panelLabels = () => ['', '']
    const { c } = chart
    const candles = []
    const fills = []
    const radii = new Set()
    c.rect = (...box) => candles.push(box)
    c.roundRect = (x, y, w, h, radius) => {
      if (w >= 20) return
      candles.push([x, y, w, h])
      radii.add(radius)
      assert.ok(radius <= w / 2 && radius <= h / 2 && radius <= 2)
    }
    c.fillRect = (x, y, w, h) => w < 20 && fills.push([x, y, w, h])
    for (let i = 0; i < 12; i++) {
      chart.offset = 20 + i * 0.137
      candles.length = fills.length = 0
      chart.paint()
      assert.ok(radii.size)
      const boxes = candles.filter(([, , w]) => w < 20)
      assert.ok(boxes.length > 100 && fills.length > 100)
      for (const box of [...boxes, ...fills])
        for (const v of box) assert.ok(whole(v * dpr), `${box} at ${dpr}`)
      for (let j = 0; j < boxes.length; j += 2) {
        const [wick, body] = [boxes[j], boxes[j + 1]]
        assert.ok(Math.abs(wick[0] + wick[2] / 2 - body[0] - body[2] / 2) < 1e-6)
      }
    }
  }
})

test('time labels fall on round times that hold still while panning', () => {
  const start = Date.UTC(2025, 10, 20, 0, 7) / 1000
  const read = (frame, spacing, first, last, from = start) => {
    const step = frames[frame]
    const base = Math.floor(from / step) * step
    return timeLabels(first, last, step, spacing, (i) => base + i * step).map(([, text]) => text)
  }
  assert.deepEqual(read('1m', 9 * 60, 0, 45), ['00:10', '00:20', '00:30', '00:40', '00:50'])
  assert.deepEqual(read('15m', 5 * 3600, 1, 96), ['06:00', '12:00', '18:00', '21 Nov'])
  assert.deepEqual(read('4h', 5 * 3600, 1, 12), ['12:00', '21 Nov', '12:00', '22 Nov'])
  assert.deepEqual(read('1D', 6 * day, 0, 45), ['22 Nov', '1 Dec', '8 Dec', '15 Dec', '22 Dec', '2026'])
  assert.deepEqual(read('1D', 20 * day, 0, 120), ['Dec', '2026', 'Feb', 'Mar'])
  assert.deepEqual(read('1D', 200 * day, 0, 900), ['2026', '2027', '2028'])
  // The same candle keeps its label wherever the view starts.
  const all = timeLabels(0, 400, 900, 5 * 3600, (i) => start - (start % 900) + i * 900)
  for (let first = 1; first < 90; first++) {
    const seen = timeLabels(first, 400, 900, 5 * 3600, (i) => start - (start % 900) + i * 900)
    assert.deepEqual(
      seen,
      all.filter(([i]) => i >= first),
    )
  }
})

test('on the homepage the chart takes over exactly where the drawing left it', (t) => {
  const { chart, bars, run } = setup(t)
  for (const w of [320, 390, 430, 780, 1440, 1639, 1920]) {
    Object.assign(chart, { inPage, w, axisChars: 0 })
    chart.paint()
    const layout = layoutFor(w)
    assert.ok(Math.abs(chart.dx - layout.spacing) < 1e-9)
    assert.equal(chart.w - chart.W, layout.axis)
    const { mid, span } = pageFit(bars, layout)
    assert.ok(
      Math.abs(chart.fit.mid / mid - 1) < 1e-9 && Math.abs(chart.fit.span / span - 1) < 1e-9,
      `${w}`,
    )
  }
  run()
})

test('the live candle glides to each price while its label is exact at once', (t) => {
  const { chart, bars, run } = setup(t)
  const y = () => chart.y(chart.live?.bar[4] ?? bars.at(-1)[4])
  const from = bars.at(-1)[4]
  bars.at(-1)[4] = bars.at(-1)[2]
  chart.setData('SOL', '15m', bars)
  assert.ok(chart.lastPrice.includes(bars.at(-1)[4].toFixed(2)))
  run(1)
  const part = chart.live.bar[4]
  assert.ok(part > from && part < bars.at(-1)[4])
  // Another price midway carries on from where the candle is.
  bars.at(-1)[4] = from
  chart.setData('SOL', '15m', bars)
  assert.equal(chart.live.bar[4], part)
  assert.ok(run() < 40)
  assert.equal(chart.live, undefined)
  assert.equal(y(), chart.y(from))
})

test('a new candle slides in from the edge, unless someone has scrolled back', (t) => {
  const { chart, bars, run } = setup(t)
  const add = () => {
    const [time, , , , close] = bars.at(-1)
    bars.push([time + 900, close, close, close, close, 0])
    chart.setData('SOL', '15m', bars)
  }
  const settled = chart.start
  add()
  run(1)
  assert.ok(chart.start > settled && chart.start < settled + 1)
  run()
  assert.equal(chart.start, settled + 1)
  chart.offset = 30
  chart.render()
  run()
  const { start } = chart
  add()
  run(1)
  assert.equal(chart.start, start)
  run()
})

test('reduced motion moves the live candle, wheel and latest view at once', (t) => {
  const { chart, bars, run } = setup(t, { calm: true })
  bars.at(-1)[4] = bars.at(-1)[2]
  chart.setData('SOL', '15m', bars)
  assert.equal(chart.live, undefined)
  chart.glideZoom(0.5)
  chart.offset = 10
  chart.goLatest()
  assert.equal(chart.offset, 0)
  assert.equal(run(), 1)
})

test('a wheel notch glides to the same zoom around the pointer, and a pinch follows the fingers', (t) => {
  const { chart, el, run } = setup(t)
  bindControls(chart)
  let timeStamp = 0
  const wheel = (init) =>
    el.onwheel({
      target: el,
      offsetX: 300,
      offsetY: 100,
      deltaX: 0,
      deltaY: 0,
      timeStamp: (timeStamp += 8),
      preventDefault() {},
      ...init,
    })
  chart.offset = 50
  chart.render()
  run()
  const count = chart.visible
  const time = chart.timeAt(300)
  wheel({ deltaY: -100 })
  run(1)
  assert.ok(chart.visible < count && chart.visible > count * Math.exp(-0.16))
  run()
  assert.ok(Math.abs(chart.count - count * Math.exp(-0.16)) < 1e-6)
  assert.ok(Math.abs(chart.timeAt(300) - time) < 1)
  // Spreading two fingers by a tenth widens candles by a tenth, in the next frame.
  const before = chart.count
  wheel({ deltaY: -10, ctrlKey: true })
  assert.ok(Math.abs(chart.count - before * Math.exp(-0.1)) < 1e-9)
  assert.equal(run(), 1)
  // A sideways swipe that drifts keeps panning.
  timeStamp += 1000
  const zoomed = chart.count
  wheel({ deltaX: 6, deltaY: 1 })
  wheel({ deltaX: 3, deltaY: 5 })
  assert.equal(chart.count, zoomed)
  timeStamp += 1000
  wheel({ deltaX: 3, deltaY: 5 })
  assert.notEqual(chart.count, zoomed)
  // On a longer page an upright scroll belongs to the page. A pinch and a sideways swipe don't.
  run()
  Object.assign(chart, { inPage })
  timeStamp += 1000
  const preventDefault = t.mock.fn()
  const held = chart.count
  wheel({ deltaY: 100, preventDefault })
  assert.equal(chart.count, held)
  assert.equal(preventDefault.mock.callCount(), 0)
  wheel({ deltaX: 6, deltaY: 1, preventDefault })
  wheel({ deltaY: -10, ctrlKey: true, preventDefault })
  assert.equal(preventDefault.mock.callCount(), 2)
  assert.notEqual(chart.count, held)
})

test('quick wheel notches add up to the same zoom as slow ones, on either axis', (t) => {
  const { chart, el, run } = setup(t)
  bindControls(chart)
  const wheel = (offsetX) =>
    el.onwheel({ target: el, offsetX, deltaX: 0, deltaY: -100, timeStamp: 0, preventDefault() {} })
  const count = chart.visible
  for (let i = 0; i < 5; i++) {
    wheel(300)
    run(1)
  }
  run()
  assert.ok(Math.abs(chart.count - count * Math.exp(-0.8)) < 1e-6)
  for (let i = 0; i < 3; i++) wheel(chart.W + 10)
  run(1)
  assert.ok(chart.scale > 1 && chart.scale < Math.exp(0.6))
  run()
  assert.ok(Math.abs(chart.scale - Math.exp(0.6)) < 1e-9)
})

test('reset glides back to the opening view, which still follows the width of the pane', (t) => {
  const { chart, run } = setup(t)
  chart.unpin = chart.deselect = () => {}
  const count = chart.visible
  Object.assign(chart, { count: count / 2, offset: 20, scale: 2, panY: 0.2 })
  chart.render()
  run()
  assert.equal(chart.auto, false)
  chart.home()
  assert.equal(chart.auto, true)
  run(3)
  assert.ok(chart.offset > 0 && chart.offset < 20 && chart.scale > 1 && chart.scale < 2)
  run()
  assert.deepEqual([chart.visible, chart.offset, chart.scale, chart.panY], [count, 0, 1, 0])
  assert.equal(chart.count, undefined)
})

test('in a page, only an upright swipe over the candles scrolls it', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { chart, el, run } = setup(t)
  const listeners = {}
  el.addEventListener = (kind, listener) => (listeners[kind] = listener)
  chart.inPage = inPage
  chart.paint()
  bindControls(chart)
  let timeStamp = 0
  // Whether the page may scroll, after one finger goes from one point to another.
  function swipe(from, to, wait = 16) {
    const event = ([offsetX, offsetY]) => {
      return { target: el, pointerId: 1, pointerType: 'touch', offsetX, offsetY, timeStamp }
    }
    timeStamp += 1000
    el.onpointerdown(event(from))
    timeStamp += wait
    t.mock.timers.tick(wait)
    const reading = !!chart.cursor
    el.onpointermove(event(to))
    const preventDefault = t.mock.fn()
    listeners.touchmove({ timeStamp, preventDefault })
    el.onpointerup(event(to))
    run()
    return { scrolls: !preventDefault.mock.callCount(), reading }
  }
  const still = { scrolls: false, reading: false }
  const { visible } = chart
  assert.deepEqual(swipe([300, 200], [320, 120]), { scrolls: true, reading: false })
  assert.deepEqual([chart.offset, chart.scale, chart.latest.hidden], [0, 1, true])
  // The price axis stretches prices, and the button that undoes it appears.
  assert.deepEqual(swipe([chart.W + 20, 200], [chart.W + 20, 120]), still)
  assert.ok(chart.scale > 1)
  assert.equal(chart.latest.hidden, false)
  assert.deepEqual(swipe([300, chart.H + 10], [360, chart.H + 12]), still)
  assert.ok(chart.visible < visible)
  assert.deepEqual(swipe([300, 200], [380, 210]), still)
  assert.ok(chart.offset > 0)
  // Holding first reads a candle, whichever way the finger then goes.
  assert.deepEqual(swipe([300, 200], [300, 120], 200), { scrolls: false, reading: true })
})

test('dragging the time axis zooms, and double-clicking the price axis only fits prices', (t) => {
  const { chart, el, run } = setup(t)
  bindControls(chart)
  const mouse = (offsetX, offsetY) => ({
    target: el,
    pointerId: 1,
    pointerType: 'mouse',
    offsetX,
    offsetY,
  })
  const { visible } = chart
  el.onpointermove(mouse(300, chart.H + 10))
  assert.equal(el.style.cursor, 'ew-resize')
  el.onpointerdown(mouse(300, chart.H + 10))
  el.onpointermove(mouse(360, chart.H + 10))
  el.onpointerup(mouse(360, chart.H + 10))
  run()
  assert.ok(chart.visible < visible)
  assert.equal(chart.offset, 0)
  const zoomed = chart.visible
  chart.scale = 2
  chart.panY = 0.1
  el.ondblclick(mouse(chart.W + 5, 100))
  run()
  assert.deepEqual([chart.scale, chart.panY, chart.visible], [1, 0, zoomed])
})
