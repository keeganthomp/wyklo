import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixtureBars } from './fixtures.js'
import { existsSync, readFileSync } from 'node:fs'
import { createSeries, studies } from '../src/chart/indicators.ts'
import { symbols } from '../src/market/assets.ts'
import { frames, timeline } from '../src/market/timeline.ts'
import { Market, intervalName, normalize } from '../src/market/market.ts'

const enabled = Object.keys(studies)
const candles = (prices) => prices.map((p, i) => [86400 + i * 60, p, p, p, p, 1])
const total = (a) => a.reduce((s, v) => s + v, 0)
const mean = (a) => total(a) / a.length

// Deliberately independent batch calculation. Direct window sums, centered
// population variance, separate smoothing passes, and explicit session slices.
function reference(bars) {
  const close = bars.map((b) => b[4])
  const ema = (values, n) => {
    const result = [values[0]],
      k = 2 / (n + 1)
    for (const v of values.slice(1)) result.push(k * v + (1 - k) * result.at(-1))
    return result
  }
  const a = ema(close, 12),
    b = ema(close, 26)
  const macd = a.map((v, i) => v - b[i])
  const r = {
    fast: ema(close, 9),
    slow: ema(close, 21),
    macd,
    signal: ema(macd, 9),
    rsi: [],
    bands: [],
    upper: [],
    lower: [],
    sma: [],
    vwap: [],
  }
  const diffs = close.slice(1).map((v, i) => v - close[i])
  const wilder = (side) => {
    const changes = diffs.map((v) => Math.max(side * v, 0))
    const result = []
    result[14] = mean(changes.slice(0, 14))
    for (let i = 15; i < close.length; i++)
      result[i] = result[i - 1] + (changes[i - 1] - result[i - 1]) / 14
    return result
  }
  const gains = wilder(1),
    losses = wilder(-1)
  let start = 0
  for (let i = 0; i < bars.length; i++) {
    const end = i + 1
    const window = close.slice(Math.max(0, end - 20), end)
    const mid = window.length === 20 ? mean(window) : NaN
    const width = 2 * Math.sqrt(mean(window.map((v) => (v - mid) ** 2)))
    r.bands.push(mid)
    r.upper.push(mid + width)
    r.lower.push(mid - width)
    r.sma.push(end < 50 ? NaN : mean(close.slice(end - 50, end)))
    r.rsi.push(
      i < 14 ? NaN : losses[i] === 0 ? (gains[i] ? 100 : 50) : 100 - 100 / (1 + gains[i] / losses[i]),
    )
    if (bars[i][0] - (bars[i][0] % 86400) > bars[start][0]) start = i
    const session = bars.slice(start, end)
    const prices = session.map((bar) => mean(bar.slice(2, 5)))
    const weights = session.map((bar, j) => bar[5] / prices[j])
    r.vwap.push(total(prices.map((v, j) => v * weights[j])) / total(weights))
  }
  return r
}
function compare(bars, name) {
  const actual = createSeries(bars, enabled).values
  const ref = reference(bars)
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(ref).sort())
  for (const [key, series] of Object.entries(ref)) {
    if (bars.length >= 50) assert.ok(Number.isFinite(actual[key].at(-1)))
    series.forEach((expected, i) => {
      const v = actual[key][i]
      const scale = key === 'rsi' ? 100 : Math.max(bars[i][4], Math.abs(expected))
      if (Number.isNaN(expected) ? !Number.isNaN(v) : !(Math.abs(v - expected) <= scale * 1e-11))
        assert.fail(name + ' ' + key + '[' + i + '] ' + v + ' vs ' + expected)
    })
  }
}
function checkSeries(bars, name, step) {
  assert.ok(bars.length >= 80)
  compare(bars, name)
  const axis = timeline(bars, step)
  bars.forEach(([time, o, h, l, c, volume], i) => {
    assert.ok(i === 0 || time > bars[i - 1][0])
    assert.ok(l > 0 && volume >= 0)
    assert.ok(h >= Math.max(o, c) && l <= Math.min(o, c))
    assert.equal(axis.time(i), time)
    assert.equal(axis.index(time), i)
    assert.equal(axis.index(axis.time(i + 0.5)), i + 0.5)
  })

  return bars.length
}

test('every market and interval agrees with batch references and round-trips timestamps', async (t) => {
  let snapshot
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(snapshot))
  const market = new Market(
    () => {},
    () => {},
  )
  let count = 0
  for (const symbol of symbols)
    for (const [frame, step] of Object.entries(frames)) {
      snapshot = fixtureBars(symbol, frame)
      await market.warm(symbol, frame)
      const path = './data/' + symbol + '-' + intervalName(frame) + '.json'
      assert.equal(fetch.mock.calls.at(-1).arguments[0], path)
      const { bars } = market.cache.get(symbol + frame)
      count += checkSeries(bars, symbol + ' ' + frame, step)
      const local = 'public/' + path
      if (existsSync(local)) {
        const saved = JSON.parse(readFileSync(local))
        assert.ok(normalize(saved, step))
        count += checkSeries(saved, local, step)
      }
    }
  t.diagnostic(count + ' candles, 10 computed outputs per candle')
})
test('Wilder seed, warmup and flat markets have defined behavior', () => {
  const data = candles([
    44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28,
    46.28, 46,
  ])
  const { rsi } = createSeries(data, ['rsi']).values
  assert.ok(rsi.slice(0, 14).every(Number.isNaN))
  assert.equal(rsi[14].toFixed(6), '70.464135')
  assert.equal(rsi[15].toFixed(2), '66.25')
  for (const [slope, expected] of [
    [0, 50],
    [-1, 0],
    [1, 100],
  ]) {
    const bars = candles(Array.from({ length: 200 }, (_, i) => 201 + i * slope))
    assert.equal(createSeries(bars, ['rsi']).values.rsi.at(-1), expected)
    compare(bars, 'trend ' + slope)
  }
})
test('zero volume cannot create a VWAP and UTC midnight starts a new sum', () => {
  const bars = [
    [86340, 3, 3, 3, 3, 9],
    [86400, 5, 5, 5, 5, 0],
    [86460, 10, 10, 10, 10, 20],
    [86520, 20, 20, 20, 20, 20],
    [86580, 12, 12, 12, 12, 0],
  ]
  assert.deepEqual([...createSeries(bars, ['vwap']).values.vwap], [3, NaN, 10, 40 / 3, 40 / 3])
})
test('every rolling window boundary replays ticks without counting them twice', () => {
  const bars = candles(Array.from({ length: 140 }, (_, i) => 0.000003 + i * 1e-12))
  for (let n = 1; n <= bars.length; n++) {
    const history = bars.slice(0, n)
    const series = createSeries(history, enabled)
    const bar = history.at(-1)
    for (const close of [0.0000031, 0.0000027, bar[1]]) {
      bar[4] = close
      bar[2] = Math.max(bar[1], close)
      bar[3] = Math.min(bar[1], close)
      bar[5] = close === bar[1] ? 1 : 0
      series.refresh()
      assert.deepEqual(series.values, createSeries(history, enabled).values)
    }
  }
  compare(bars, 'small spread')
})
test('a price spike leaves the SMA and band windows completely', () => {
  const bars = candles(Array.from({ length: 130 }, (_, i) => (i === 34 ? 54321.135 : 0.00523)))
  compare(bars, 'spike')
})

test('single open bar, near-flat quotes and a long rolling history stay within tolerance', () => {
  for (const p of [0.00000123, 80503.11]) {
    const data = candles(Array.from({ length: 1300 }, (_, i) => p * (1 + (i % 17) * 1e-10)))
    compare(data, 'small changes')
    const spike = Array.from({ length: 200 }, (_, i) => (i % 61 === 10 ? p * 1200 : p))
    compare(candles(spike), 'spikes')
  }
})
