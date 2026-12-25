import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCanvas } from '@napi-rs/canvas'
import { Chart } from '../src/chart/chart.ts'
import { frames, latestCandle, periods } from '../src/market/timeline.ts'
import { fixtureBars } from './fixtures.js'

const now = Date.UTC(2026, 11, 24, 5, 7) / 1000

function pendingChart(width, height, options) {
  const c = createCanvas(width, height).getContext('2d')
  return Object.assign(Object.create(Chart.prototype), {
    dpr: 1,
    c,
    o: c,
    opts: { type: 'candles', grid: true, enabled: ['rsi'] },
    ticks: new Map(),
    axisChars: 0,
    bars: [],
    w: width,
    h: height,
    offset: 0,
    scale: 1,
    panY: 0,
    events: {},
    latest: {},
    points: [],
    legend: { replaceChildren() {} },
    tool: 'cross',
    paintDrawings() {},
    panelLabels: () => [''],
    hover() {},
    render() {},
    ...options,
  })
}
// Every vertical line, the axis rule and the times below it, in the order they were drawn.
function timeAxis(chart) {
  const { c, h, w } = chart
  const drawn = []
  let from
  c.moveTo = (x, y) => (from = [x, y])
  c.lineTo = (x, y) => {
    if (from[0] === x || (from[0] === 0 && x === w && y === h - 30.5))
      drawn.push([c.strokeStyle, ...from, x, y])
  }
  c.fillText = (text, x, y) => y > h - 31 && drawn.push([text, x, y])
  chart.paint()
  return drawn
}
function history(symbol, frame) {
  const step = frames[frame]
  const bars = fixtureBars(symbol, frame)
  const end = latestCandle(now, step)
  return bars.map(([, ...rest], i) => [end - step * (bars.length - 1 - i), ...rest])
}
function compare(symbol, frame, width, options) {
  const chart = pendingChart(width, 480, options)
  const bars = history(symbol, frame)
  chart.setData(symbol, frame, [], [], bars.at(-1)[4])
  const pending = timeAxis(chart)
  chart.setData(symbol, frame, bars)
  assert.ok(pending.length > 3)
  assert.deepEqual(timeAxis(chart), pending, [symbol, frame, width].join(' '))
}

test('the loading grid sits exactly where the chart draws it', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 })
  for (const symbol of ['SOL', 'BTC', 'BONK'])
    for (const frame of Object.keys(frames))
      for (const width of [320, 390, 980, 1500]) compare(symbol, frame, width)
  for (const [frame, count] of Object.values(periods))
    if (frame !== '1W') compare('SOL', frame, 980, { count })
})

test('the loading grid already shows a restored view', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 })
  for (const inspection of [
    { time: now - 80 * 900, fraction: 0.5 },
    { time: now - 80 * 900, fraction: 0.3, value: 60 },
    { time: now, fraction: 0.1 },
  ])
    compare('SOL', '15m', 980, { switching: true, inspection, count: 50 })
})

test('all of history leaves its unknown spacing out of the loading grid', () => {
  const chart = pendingChart(980, 480, { count: periods.All[1] })
  chart.setData('SOL', '1W', [])
  assert.equal(timeAxis(chart).length, 1)
})
