import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCanvas } from '@napi-rs/canvas'
import { bindControls } from '../src/chart/controls.ts'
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

test('brush captures inter-frame pen samples but submits one preview per frame', (t) => {
  const flush = frames(t)
  const el = { setPointerCapture() {} }
  const chart = {
    el,
    bars: [1],
    x: () => 1,
    timeAt: (x) => 2 * x,
    value: (y) => y,
    points: [],
    tool: 'brush',
    stopMotion() {},
    hover: t.mock.fn(),
  }
  bindControls(chart)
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
  for (const cursor of [[4, 1], [350, 77.2], [660, 202], [370, 350], [700, 401], null]) {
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
