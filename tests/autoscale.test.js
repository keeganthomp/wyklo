import assert from 'node:assert/strict'
import { test } from 'node:test'
import { autoRange } from '../src/chart/autoscale.ts'
import { Chart } from '../src/chart/chart.ts'
import { defaults } from '../src/chart/options.ts'
import { fixtureBars } from './fixtures.js'

// Exercise the actual chart projection, independent of installed fonts and
// browser paint timings. A fixed price label width gives 334 px for candles.
function replay(bars, log) {
  function noop() {}
  const chart = Object.assign(Object.create(Chart.prototype), {
    dpr: 1,
    count: 42,
    opts: { ...defaults, log },
    c: new Proxy({ measureText: () => ({ width: 40 }) }, { get: (obj, key) => obj[key] ?? noop }),
    w: 390,
    h: 480,
    ticks: new Map(),
    offset: 0,
    scale: 1,
    panY: 0,
    latest: {},
    events: {},
    render: noop,
  })
  chart.setData('SOL', '15m', bars)
  chart.paint()
  const distance = Math.floor((bars.length - chart.visible) * chart.dx)
  const center = chart.bottom / 2
  const shifts = []
  for (let px = 1; px <= distance; px++) {
    const price = chart.value(center)
    chart.offset = px / chart.dx
    chart.paint()
    shifts.push(Math.abs(chart.y(price) - center))
    for (let i = chart.first; i <= chart.last; i++) {
      assert.ok(chart.y(bars[i][2]) >= 0 && chart.y(bars[i][3]) <= chart.bottom)
    }
  }
  shifts.sort((a, b) => a - b)
  return { distance, worst: shifts.at(-1), p99: shifts[Math.ceil(distance * 0.99) - 1] }
}

test('one-pixel pans ease extrema into view without clipping wicks', (t) => {
  const series = fixtureBars()
  const spike = series.map(([time], i) => [time, 100, i === 250 ? 105 : 101, 99, 100.5, 1])
  for (const log of [false, true]) {
    for (const bars of [series, spike]) {
      const { distance, worst, p99 } = replay(bars, log)
      t.diagnostic(
        `${log ? 'log' : 'linear'} ${bars === series ? 'SOL' : 'spike'}: ${distance} steps, p99 ${p99.toFixed(2)} px, worst ${worst.toFixed(2)} px`,
      )
      assert.equal(distance, 2657)
      assert.ok(worst <= 5)
    }
  }
})

test('flat markets, partial overlays and volume stay finite and fully in range', () => {
  const bars = Array.from({ length: 20 }, (_, i) => [i, 100, 100, 100, 100, i === 8 ? 999 : 1])
  const overlay = new Float64Array(20).fill(NaN)
  overlay[6] = -1
  overlay[8] = 120
  overlay[11] = 70
  for (const log of [false, true]) {
    const flat = autoRange(bars, [], log, 0, 3, 2)
    assert.ok(Number.isFinite(flat.mid) && flat.span > 0)
    assert.equal(flat.maxV, 1)
    const { mid, span, maxV } = autoRange(bars, [overlay], log, 6.1, 11.2, 2)
    assert.ok(Math.abs(mid + span / 2 - (log ? Math.log(120) : 120)) < 1e-10)
    assert.ok(Math.abs(mid - span / 2 - (log ? Math.log(70) : -1)) < 1e-10)
    assert.ok(Math.abs(maxV - 999) < 1e-10)
  }
})
