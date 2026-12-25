import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCanvas } from '@napi-rs/canvas'
import { Chart } from '../src/chart/chart.ts'
import {
  applyBounds,
  describe,
  fragment,
  locationToken,
  parseChart,
  parseLocation,
  pinnedLocation,
  revealLocation,
  viewBounds,
} from '../src/chart/location.ts'
import { fixtureBars } from './fixtures.js'

function chartAt(width, bars = fixtureBars()) {
  const chart = Object.assign(Object.create(Chart.prototype), {
    dpr: 1,
    c: createCanvas(width, 420).getContext('2d'),
    opts: { type: 'candles', grid: true, enabled: [] },
    ticks: new Map(),
    w: width,
    h: 420,
    offset: 0,
    scale: 1,
    panY: 0,
    events: { custom() {} },
    latest: {},
    points: [],
    tool: 'cross',
    hover() {},
    render() {},
  })
  chart.setData('SOL', '15m', bars)
  return chart
}

test('chart links contain only the market, interval and optional exact UTC level', () => {
  const chart = { sym: 'SOL', frame: '15m', selection: { anchor: [10, 20] } }
  assert.equal(pinnedLocation(chart), undefined)
  chart.pinned = [1733263200, 96.98049]
  const level = pinnedLocation(chart)
  assert.deepEqual(level, { symbol: 'SOL', frame: '15m', time: 1733263200, price: 96.98 })
  assert.equal(locationToken(level), 'SOL:15m:1733263200:96.980')
  assert.equal(fragment(level), '#chart=SOL:15m:1733263200:96.980')
  assert.equal(describe(level), 'SOL · 15m · $96.980')
  assert.deepEqual(parseLocation(locationToken(level)), level)
  assert.equal(parseLocation('SOL:15m'), undefined)
  assert.deepEqual(parseChart('SOL:15m'), { symbol: 'SOL', frame: '15m' })
  assert.equal(parseLocation('BONK:1W:1733263200:0.000000001').price, 1e-9)
  for (const token of [
    'constructor:15m',
    'SOL:toString',
    'SOL:15m:1733263200',
    'SOL:15m:1733263200000:96.980',
    'SOL:15m:-3:96.980',
    'SOL:15m:1733263200:1e3',
    'SOL:15m:1733263200:0.000',
    'SOL:15m:1733263200:0.0001',
    'SOL:15m:1733263200:Infinity',
    'SOL:15m:1733263200:96.980:buy',
    'SOL:15m:1733263200:96.980&room=private',
    'SOL:15m:1733263200:96.980#trade=now',
  ])
    assert.equal(parseChart(token), undefined, token)
})

test('a shared level centers on first paint and never substitutes a neighboring candle', () => {
  const bars = fixtureBars()
  const [missing] = bars.splice(134, 1)
  const chart = chartAt(390, bars)
  const level = { symbol: 'SOL', frame: '15m', time: bars[170][0], price: 60.004 }
  assert.equal(revealLocation(chart, level), true)
  chart.paint()
  assert.deepEqual(pinnedLocation(chart), level)
  assert.ok(Math.abs(chart.tx(level.time) - chart.W / 2) < 0.01)
  for (const changes of [
    { time: missing[0] },
    { time: level.time + 1 },
    { symbol: 'ETH' },
    { frame: '1h' },
  ]) {
    assert.equal(revealLocation(chart, { ...level, ...changes }), false)
    assert.deepEqual(pinnedLocation(chart), level)
  }
  chart.count = bars.length
  chart.paint()
  level.time = bars[250][0]
  assert.ok(revealLocation(chart, level))
  chart.paint()
  assert.equal(chart.visible, 136)
  assert.ok(Math.abs(chart.tx(level.time) - chart.W / 2) < 0.01)
})

test('following fits a desktop UTC window on mobile without detaching or overwriting a draft', () => {
  const bars = fixtureBars()
  bars.splice(233, 2)
  const host = chartAt(1240, bars)
  host.offset = 100.5
  host.paint()
  const bounds = viewBounds(host)
  const guest = chartAt(360, bars.slice(20))
  assert.equal(viewBounds(guest), undefined)
  assert.equal(applyBounds(guest, bounds), false)
  guest.paint()
  let detaches = 0
  guest.room = {
    detach() {
      detaches++
    },
    redraw() {},
  }
  guest.points = [[11, 20]]
  assert.equal(applyBounds(guest, bounds), false)
  assert.deepEqual(guest.points, [[11, 20]])
  guest.points = []
  assert.equal(applyBounds(guest, bounds), true)
  guest.paint()
  assert.deepEqual(viewBounds(guest), bounds)
  assert.equal(detaches, 0)
  assert.equal(applyBounds(guest, [0, 100]), false)
  guest.zoom(0.8)
  assert.equal(detaches, 1)
  const level = { symbol: 'SOL', frame: '15m', time: bars[250][0], price: 60.004 }
  assert.equal(revealLocation(guest, { ...level, time: level.time + 1 }), false)
  assert.equal(detaches, 1)
  assert.ok(revealLocation(guest, level))
  assert.equal(detaches, 2)
})

test('manual interruption cancels animated movement and reduced motion applies immediately', (t) => {
  const chart = chartAt(800)
  chart.paint()
  let frame
  globalThis.requestAnimationFrame = (fn) => {
    frame = fn
    return 1
  }
  globalThis.matchMedia = () => ({ matches: false })
  t.after(() => {
    delete globalThis.requestAnimationFrame
    delete globalThis.matchMedia
  })
  delete chart.render
  const start = performance.now()
  const bounds = [chart.bars[260][0], chart.bars[339][0]]
  applyBounds(chart, bounds)
  frame(start + 90)
  const offset = chart.offset
  assert.ok(offset > 0 && offset < 60)
  chart.stopMotion()
  frame(start + 300)
  assert.equal(chart.offset, offset)
  applyBounds(chart, bounds)
  const last = chart.bars.at(-1).slice()
  last[0] += 900
  chart.setData('SOL', '15m', [...chart.bars.slice(1), last])
  frame(performance.now() + 300)
  assert.deepEqual(viewBounds(chart), bounds)
  globalThis.matchMedia = () => ({ matches: true })
  applyBounds(chart, [chart.bars[320][0], last[0]])
  assert.equal(chart.offset, 0)
})
