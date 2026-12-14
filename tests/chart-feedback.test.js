import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCanvas } from '@napi-rs/canvas'
import { bindControls, snapTarget } from '../src/chart/controls.ts'
import { position } from '../src/rooms/pointers.ts'
import { Chart } from '../src/chart/chart.ts'
import { read, saveLater } from '../src/shared/storage.ts'
import { fixtureBars } from './fixtures.js'
import { studies } from '../src/chart/indicators.ts'

function frames(t) {
  const queue = new Map()
  let id = 0
  globalThis.requestAnimationFrame = (cb) => {
    queue.set(++id, cb)
    return id
  }
  globalThis.cancelAnimationFrame = (k) => queue.delete(k)
  t.after(() => {
    delete globalThis.requestAnimationFrame
    delete globalThis.cancelAnimationFrame
  })
  return () => {
    const list = [...queue.values()]
    queue.clear()
    list.forEach((cb) => cb(0))
    return list.length
  }
}

test('touch has immediate price feedback and distinguishes pan from held inspection', (t) => {
  const flush = frames(t)
  const el = { setPointerCapture() {} }
  const chart = {
    el,
    bars: Array(60),
    x: () => 1,
    W: 480,
    visible: 40,
    dx: 10,
    scale: 1,
    offset: 1,
    points: [],
    tool: 'cross',
    stopMotion() {},
    render: t.mock.fn(),
    hover: t.mock.fn(),
  }
  bindControls(chart)
  const tap = (offsetX, timeStamp) => ({
    target: el,
    offsetX,
    offsetY: 80,
    timeStamp,
    pointerId: 1,
    pointerType: 'touch',
  })
  el.onpointerdown(tap(80, 0))
  assert.deepEqual(chart.cursor, [80, 80])
  assert.equal(chart.hover.mock.callCount(), 1)
  el.onpointermove(tap(130, 12))
  assert.equal(chart.cursor, null)
  assert.equal(chart.offset, 6)
  el.onpointerup(tap(130, 100))
  el.onpointerdown(tap(80, 200))
  el.onpointermove(tap(130, 410))
  el.onpointermove(tap(140, 411))
  assert.equal(flush(), 1)
  assert.deepEqual(chart.cursor, [140, 80])
  assert.equal(chart.offset, 6)
})

function drawingGesture(t, tool) {
  const el = { setPointerCapture() {} }
  const chart = {
    el,
    bars: [1],
    x: () => 1,
    timeAt: (x) => x,
    value: (y) => y,
    points: [],
    tool,
    stopMotion() {},
    hover: t.mock.fn(),
    zoom: t.mock.fn(),
    add: t.mock.fn(),
    events: { text: t.mock.fn() },
  }
  bindControls(chart)
  const touch = (offsetX, pointerId = 1) => ({
    target: el,
    pointerType: 'touch',
    pointerId,
    offsetX,
    offsetY: 80,
  })
  return { chart, el, touch }
}

test('brush captures inter-frame pen samples but submits one preview per frame', (t) => {
  const flush = frames(t)
  const { chart, el } = drawingGesture(t, 'brush')
  chart.timeAt = (x) => 2 * x
  const e = {
    target: el,
    pointerType: 'pen',
    pointerId: 7,
    offsetX: 2,
    offsetY: 3,
    clientX: 12,
    clientY: 13,
  }
  el.onpointerdown(e)
  el.onpointermove({
    ...e,
    offsetX: 6,
    clientX: 16,
    getCoalescedEvents: () => [
      { clientX: 14, clientY: 12 },
      { clientX: 16, clientY: 13 },
    ],
  })
  el.onpointermove({ ...e, offsetX: 8, clientX: 18 })
  assert.equal(flush(), 1)
  assert.deepEqual(chart.points, [
    [4, 3],
    [8, 2],
    [12, 3],
    [16, 3],
  ])
  assert.equal(chart.hover.mock.callCount(), 2)
})

test('pinching, cancellation and unexpected capture loss discard unfinished strokes', (t) => {
  const flush = frames(t)
  for (const interrupt of ['pinch', 'onpointercancel', 'onlostpointercapture']) {
    const { chart, el, touch } = drawingGesture(t, 'brush')
    el.onpointerdown(touch(10))
    el.onpointermove(touch(20))
    if (interrupt === 'pinch') {
      el.onpointerdown(touch(60, 2))
      el.onpointermove(touch(100, 2))
      assert.deepEqual(chart.zoom.mock.calls[0].arguments, [0.5, 40, 60])
      el.onpointerup(touch(100, 2))
    } else el[interrupt](touch(20))
    el.onpointermove(touch(30))
    el.onpointerup(touch(30))
    assert.equal(flush(), 0)
    assert.equal(chart.tool, 'brush')
    assert.deepEqual(chart.points, [])
    assert.equal(chart.preview, null)
    assert.equal(chart.cursor, null)
    el.onpointerdown(touch(50))
    el.onpointerup(touch(70))
    assert.equal(chart.add.mock.callCount(), 1)
    assert.deepEqual(chart.add.mock.calls[0].arguments[0].points, [
      [50, 80],
      [70, 80],
    ])
  }
})

test('a pinch cannot commit a tool or open the text editor on the first finger down', (t) => {
  for (const tool of ['horizontal', 'text', 'trend']) {
    const { chart, el, touch } = drawingGesture(t, tool)
    if (tool === 'trend') {
      el.onpointerdown(touch(10))
      el.onpointerup(touch(10))
    }
    el.onpointerdown(touch(20))
    el.onpointerdown(touch(80, 2))
    el.onpointerup(touch(80, 2))
    el.onpointerup(touch(20))
    assert.equal(chart.add.mock.callCount(), 0)
    assert.equal(chart.events.text.mock.callCount(), 0)
    assert.deepEqual(chart.points, [])
  }
})

test('single-point tools commit at release and normal capture loss preserves a first anchor', (t) => {
  for (const tool of ['horizontal', 'text', 'trend']) {
    const { chart, el, touch } = drawingGesture(t, tool)
    if (tool === 'trend') {
      el.onpointerdown(touch(10))
      el.onpointerup(touch(10))
      el.onlostpointercapture(touch(10))
    }
    el.onpointerdown(touch(20))
    el.onpointerup(touch(21))
    if (tool === 'text') chart.events.text.mock.calls[0].arguments[0]('note')
    assert.equal(chart.add.mock.callCount(), 1)
    const [drawing] = chart.add.mock.calls[0].arguments
    assert.equal(drawing.kind, tool)
    assert.deepEqual(
      drawing.points,
      tool === 'trend'
        ? [
            [10, 80],
            [21, 80],
          ]
        : [[21, 80]],
    )
  }
})

test('drawing writes coalesce after the frame and read back immediately', (t) => {
  const flush = frames(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const writes = []
  globalThis.localStorage = { setItem: (k, v) => writes.push([k, v]) }
  t.after(() => delete globalThis.localStorage)
  saveLater('linesSOL', [1])
  saveLater('linesSOL', [1, 2])
  assert.deepEqual(read('linesSOL', []), [1, 2])
  assert.equal(flush(), 1)
  assert.equal(writes.length, 0)
  t.mock.timers.tick(1)
  assert.deepEqual(writes, [['wyklo:linesSOL', '[1,2]']])
})

test('partial crosshair clears match a fresh overlay at edges and indicator panels', () => {
  const w = 780,
    h = 450
  const context = () => {
    const c = createCanvas(w, h).getContext('2d')
    c.font = '12px sans-serif'
    c.textBaseline = 'middle'
    return c
  }
  const chart = Object.assign(Object.create(Chart.prototype), {
    c: context(),
    o: context(),
    opts: { type: 'candles', grid: true, enabled: Object.keys(studies) },
    panelLeft: 62,
    ticks: new Map(),
    w,
    h,
    offset: 0,
    scale: 1,
    panY: 0,
    events: {},
    latest: {},
    points: [],
    legend: { style: { setProperty() {} }, classList: { toggle() {} } },
    values: Array.from({ length: 12 }, () => ({})),
    render() {},
  })
  chart.setData('SOL', '15m', fixtureBars())
  chart.legendStudies = chart.activeStudies
  chart.keys = ['fast', 'slow', 'sma', 'vwap', 'bands', 'volume']
  chart.paint()
  const overlay = chart.o
  chart.tool = 'trend'
  chart.snap = true
  const wick = [chart.x(chart.last), chart.y(chart.bars[chart.last][2])]
  for (const cursor of [[4, 1], [350, 77.2], wick, [660, 202], [370, 350], [700, 401], null]) {
    chart.cursor = cursor
    chart.hover()
    chart.o = context()
    chart.cross = null
    chart.overlayDirty = false
    chart.hover()
    assert.ok(
      Buffer.from(overlay.getImageData(0, 0, w, h).data).equals(
        Buffer.from(chart.o.getImageData(0, 0, w, h).data),
      ),
    )
    chart.o = overlay
  }
})

function priceChart(t, tool) {
  const fixture = drawingGesture(t, tool)
  Object.assign(fixture.chart, {
    snap: true,
    opts: { type: 'candles' },
    bars: [
      [1000, 60, 100, 20, 80, 999],
      [1900, 75, 95, 10, 40, 999],
    ],
    W: 130,
    bottom: 240,
    start: 0,
    dx: 40,
    first: 0,
    last: 1,
    x: (i) => 20 + i * 40,
    y: (v) => 240 - 2 * v,
    value: (y) => (240 - y) / 2,
    timeAt: (x) => 1000 + (900 * (x - 20)) / 40,
  })
  return fixture
}

test('magnet targets the visible body and wick prices, on linear and logarithmic scales', (t) => {
  const { chart } = priceChart(t, 'trend')
  for (const y of [chart.y, (v) => 240 - 50 * Math.log(v)]) {
    chart.y = y
    for (const [i, label] of ['Open', 'High', 'Low', 'Close'].entries()) {
      const v = chart.bars[0][i + 1]
      const hit = snapTarget(chart, [22, y(v) + 1])
      assert.equal(hit.level, label)
      assert.deepEqual(hit.point, [1000, v])
    }
  }
})

test('snap respects hit area, visible prices and free placement', (t) => {
  const { chart } = priceChart(t, 'horizontal')
  assert.equal(snapTarget(chart, [20, 30]), null)
  chart.touching = true
  assert.equal(snapTarget(chart, [20, 30]).level, 'High')
  for (const p of [
    [20, 5],
    [97, 50],
    [132, 40],
    [-1, 120],
    [20, 240],
  ])
    assert.equal(snapTarget(chart, p), null)
  for (const type of ['area', 'line']) {
    chart.opts.type = type
    assert.equal(snapTarget(chart, [20, 40]), null)
    assert.equal(snapTarget(chart, [20, 80]).level, 'Close')
  }
  for (const tool of ['brush', 'text', 'cross'])
    assert.equal(snapTarget({ ...chart, tool }, [20, 80]), null)
  assert.equal(snapTarget({ ...chart, snap: false }, [20, 80]), null)
  assert.equal(snapTarget({ ...chart, bypass: true }, [20, 80]), null)
})

test('preview, room cursor, and release agree for touch, mouse, and two-tap tools', (t) => {
  const flush = frames(t)
  for (const tool of ['trend', 'rect', 'fib', 'ruler', 'horizontal']) {
    for (const pointerType of ['mouse', 'touch']) {
      const { chart, el, touch } = priceChart(t, tool)
      const start = { ...touch(21), pointerType, offsetY: 41 }
      const end = { ...touch(62), pointerType, offsetY: 161 }
      const o = createCanvas(250, 280).getContext('2d')
      Object.assign(chart, {
        o,
        w: 250,
        h: 280,
        H: 240,
        sym: 'SOL',
        ind: {},
        legendKey: 0,
        tx: (time) => 20 + ((time - 1000) / 900) * 40,
        hover: Chart.prototype.hover,
        draw: Chart.prototype.draw,
        legend: { classList: { toggle() {} }, style: { setProperty() {} } },
        values: Array.from({ length: 5 }, () => ({})),
        readouts: [],
        keys: [],
        room: { move() {} },
      })
      el.onpointerdown(start)
      assert.deepEqual(chart.points[0], [1000, 100])
      if (pointerType === 'touch' && tool !== 'horizontal') {
        el.onpointerup(start)
        el.onpointerdown(end)
      } else {
        el.onpointermove(end)
        flush()
      }
      const expected =
        tool === 'horizontal'
          ? [[1900, 40]]
          : [
              [1000, 100],
              [1900, 40],
            ]
      assert.deepEqual(chart.preview, [1900, 40])
      const remote = position(chart)
      assert.deepEqual(remote.p, chart.preview)
      assert.deepEqual(remote.line.points, expected)
      el.onpointerup(end)
      assert.deepEqual(chart.add.mock.calls[0].arguments[0].points, expected)
    }
  }
})

test('Alt bypasses the magnet and a second tap on the same anchor never saves an empty line', (t) => {
  const { chart, el, touch } = priceChart(t, 'trend')
  const tap = { ...touch(22), offsetY: 42 }
  for (let i = 0; i < 2; i++) {
    el.onpointerdown(tap)
    el.onpointerup(tap)
  }
  assert.equal(chart.add.mock.callCount(), 0)
  const free = { ...tap, altKey: true }
  el.onpointerdown(free)
  el.onpointerup(free)
  assert.deepEqual(chart.add.mock.calls[0].arguments[0].points, [
    [1000, 100],
    [1045, 99],
  ])
})
