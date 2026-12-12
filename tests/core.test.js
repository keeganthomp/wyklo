import { renderShell } from '../scripts/shell.ts'
import { drawingModes } from '../src/chart/drawings.ts'
import { snapPrice } from '../src/chart/controls.ts'
import { Chart } from '../src/chart/chart.ts'
import { editDecimal } from '../src/ui/keypad.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { available, place, settle, newAccount } from '../src/trading/paper.ts'
import { createSeries, studies } from '../src/chart/indicators.ts'
import { read } from '../src/shared/storage.ts'
import { chartOptions, defaults } from '../src/chart/options.ts'
import { isFrame } from '../src/market/timeline.ts'
import { assets, baseUnits, isTicker } from '../src/market/assets.ts'
import { Market, stats } from '../src/market/market.ts'
test('converts decimal input to exact base units and rejects overprecision', () => {
  assert.equal(baseUnits('100', 6), '100000000')
  assert.equal(baseUnits('.000000001', 9), '1')
  for (const [sym, d] of Object.entries({
    SOL: 9,
    BTC: 8,
    ETH: 8,
    JTO: 9,
    BONK: 5,
    JUP: 6,
    RAY: 6,
    PYTH: 6,
    WIF: 6,
    HNT: 8,
  })) {
    assert.equal(baseUnits('1.01', assets[sym].decimals), '101' + '0'.repeat(d - 2))
    assert.throws(() => baseUnits('0.' + '0'.repeat(d) + '1', d))
  }
  for (const s of ['0', '1e6', '2,500', '', '-1', 'NaN', '11111111111111111111111111'])
    assert.throws(() => baseUnits(s, 6))
})
test('market fills and reserved limit funds', () => {
  const a = newAccount(),
    o = { buy: true, symbol: 'SOL', amount: 2000, limit: 40 }
  place(a, o, 50)
  assert.equal(available(a, 'USD'), 8000)
  assert.throws(() => place(a, { ...o, amount: 8001 }, 50))
  assert.equal(settle(a, 'ETH', 38), 0)
  assert.equal(settle(a, 'SOL', 40), 1)
  assert.equal(available(a, 'SOL'), 50)
  assert.equal(settle(a, 'SOL', 39), 0)
  place(a, { ...o, amount: 10, buy: false, limit: 55 }, 45)
  assert.equal(available(a, 'SOL'), 40)
  assert.equal(settle(a, 'SOL', 56), 1)
  assert.equal(available(a, 'USD'), 8560)
  place(a, { ...o, amount: 40, buy: false, limit: 0 }, 60)
  assert.equal(a.funds.USD, 10960)
  assert.throws(() => place(a, { ...o, amount: 1, buy: false, limit: 0 }, 60))
})
test('24h data, Wilder RSI, daily VWAP and average bands', () => {
  const bars = Array.from({ length: 100 }, (_, i) => [i * 900, i + 1, i + 1, i + 1, i + 1, 1])
  const all = createSeries(bars, Object.keys(studies)).values
  assert.equal(stats(bars).volume, 96)
  assert.equal(all.vwap[96], 97)
  assert.equal(all.sma.at(-1), 75.5)
  assert.equal(all.bands.at(-1), 90.5)
  assert.equal(all.rsi.at(-1), 100)
  assert.ok(Math.abs(all.fast.at(-1) - 96) < 1e-6)
})
test('keypad keeps decimal precision and replaces selected presets', () => {
  const type = (keys) => [...keys].reduce((v, k) => editDecimal(v, k), '')
  assert.equal(type('00042.00'), '42.00')
  assert.equal(type('.00000001'), '0.00000001')
  assert.equal(type('0.5.'), '0.5')
  assert.equal(editDecimal('45.22', '3', true), '3')
  assert.equal(editDecimal('45.22', '.', true), '0.')
  assert.equal(editDecimal('45.22', 'Backspace', true), '45.2')
  assert.equal(editDecimal('', 'Backspace'), '')
})

test('pinch follows the midpoint and keyboard zoom stays at latest', () => {
  const chart = Object.assign(Object.create(Chart.prototype), {
    bars: Array(400),
    W: 800,
    visible: 80,
    offset: 50,
    render() {},
    events: { custom() {} },
  })
  const candleAt = (px, count) =>
    400 - count - chart.offset + (px * (count + Math.max(3, count * 0.047))) / chart.W
  const before = candleAt(250, 80)
  chart.zoom(0.62, 250, 300)
  assert.ok(Math.abs(candleAt(300, chart.count) - before) < 1e-8)
  chart.offset = 0
  chart.zoom(0.82)
  assert.equal(chart.offset, 0)
  chart.zoom(100)
  assert.equal(chart.count, 400)
  assert.equal(chart.offset, 0)
})

test('ticks extend fresh candles once and leave offline snapshots alone', (t) => {
  t.mock.method(Date, 'now', () => 900000)
  const market = new Market(
    () => {},
    () => {},
  )
  market.quotes.SOL = { price: 21, high: 21, low: 20 }
  const bars = [[840, 20, 23, 20, 21, 5]]
  const snapshot = structuredClone(bars)
  market.cache.set('SOL1m', { bars, updated: 1 })
  market.cache.set('SOL15m', { bars: snapshot, updated: 0 })
  market.applyPrice('SOL', 19)
  market.applyPrice('SOL', 25)
  assert.equal(bars.length, 2)
  assert.deepEqual(bars[1], [900, 21, 25, 19, 25, 0])
  assert.deepEqual(snapshot, [bars[0]])
})

test('a history response preserves a more recent quote and coalesces requests', async (t) => {
  const now = 1800000000
  t.mock.method(Date, 'now', () => now * 1000)
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({ candles: [{ time: now, open: 10, high: 15, low: 8, close: 11, volume: 99 }] }),
  }))
  const market = new Market(
    () => {},
    () => {},
  )
  market.cache.set('SOL15m', { bars: [], updated: 0 })
  market.quotes.SOL = { price: 19, open: 9, tickTime: Date.now(), slot: 100 }
  await Promise.all([market.load('SOL', '15m'), market.load('SOL', '15m')])
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(market.quotes.SOL.price, 19)
  assert.equal(market.quotes.SOL.open, 9)
  assert.deepEqual(market.cache.get('SOL15m').bars[0], [now, 10, 19, 8, 19, 99])
})

test('drawing confirmations skip paint, appends only paint new strokes, undo and pan rebuild once', () => {
  let clears = 0,
    strokes = 0
  const ink = {
    canvas: { width: 1000, height: 500, hidden: false },
    clearRect() {
      clears++
    },
    save() {},
    beginPath() {},
    rect() {},
    clip() {},
    restore() {},
  }
  const chart = Object.assign(Object.create(Chart.prototype), {
    bars: [[1]],
    tx: (t) => t,
    ink,
    c: { canvas: { width: 1000, height: 500 } },
    draw() {
      strokes++
    },
    render() {
      assert.fail('unexpected candle redraw')
    },
    drawings: Array.from({ length: 200 }, (_, uid) => ({ uid: String(uid) })),
    projection: [1],
  })
  chart.paintDrawings()
  chart.drawings = structuredClone(chart.drawings)
  chart.paintDrawings()
  assert.deepEqual([strokes, clears], [200, 0])
  chart.drawings = [...chart.drawings, { uid: 'new' }]
  chart.paintDrawings()
  assert.deepEqual([strokes, clears], [201, 0])
  chart.drawings = chart.drawings.slice(0, -1)
  chart.paintDrawings()
  chart.projection = [2]
  chart.paintDrawings()
  assert.deepEqual([strokes, clears], [601, 2])
})

test('live ticks reuse buffers, leave history untouched and rebuild at candle boundaries', () => {
  const bars = JSON.parse(readFileSync('public/data/SOL-15_MINUTE.json'))
  const opts = { enabled: Object.keys(studies) }
  let paints = 0
  const chart = Object.assign(Object.create(Chart.prototype), {
    opts,
    ticks: new Map(),
    render() {
      paints++
    },
  })
  const update = () => chart.setData('SOL', '15m', bars)
  update()
  const original = chart.ind
  update()
  assert.equal(paints, 1)
  for (const price of [58, 62, 51, 59, 58]) {
    const bar = bars.at(-1)
    bar[4] = price
    bar[2] = Math.max(price, bar[2])
    bar[3] = Math.min(price, bar[3])
    update()
    assert.equal(chart.ind, original)
    assert.deepEqual(chart.ind, createSeries(bars, opts.enabled).values)
  }
  bars.push([bars.at(-1)[0] + 900, 58, 59, 55, 56, 50])
  update()
  assert.notEqual(chart.ind, original)
  assert.deepEqual(chart.ind, createSeries(bars, opts.enabled).values)
  opts.enabled = ['volume']
  update()
  assert.deepEqual(chart.ind, {})
})

test('an unopened watchlist does not fetch background market histories', async (t) => {
  const calls = [],
    timers = []
  t.mock.method(globalThis, 'setInterval', (fn, delay) => timers.push({ fn, delay }))
  const market = new Market(
    () => {},
    () => {},
  )
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')
  globalThis.document = { hidden: false, addEventListener() {} }
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'document', descriptor)
    else delete globalThis.document
  })
  market.load = (s, f) => calls.push(s + f)
  market.poll = () => {}
  let watch = []
  market.select('SOL', '15m')
  market.start(() => watch)
  const refresh = timers.find((timer) => timer.delay === 30000).fn
  refresh()
  assert.deepEqual(calls, ['SOL15m', 'SOL15m'])
  watch = ['SOL', 'BTC']
  refresh()
  assert.deepEqual(calls.slice(2), ['SOL15m', 'BTC15m'])
  document.hidden = true
  refresh()
  assert.equal(calls.length, 4)
})

test('sparse drawings and room pointers round-trip on linear and logarithmic charts with negative bands', () => {
  const bars = Array.from({ length: 60 }, (_, i) => {
    const value = i === 38 ? 200 : 0.000002
    return [86400 + 60 * (i + (i >= 34 ? 4 : 0)), value, value, value, value, 55]
  })
  const path = (...p) => assert.ok(p.every(Number.isFinite))
  const c = new Proxy(
    { measureText: () => ({ width: 60 }), lineTo: path, moveTo: path, rect: path, fillRect: path },
    { get: (target, k) => target[k] ?? (() => {}) },
  )
  const chart = Object.assign(Object.create(Chart.prototype), {
    opts: { enabled: Object.keys(studies), type: 'candles', grid: true },
    ticks: new Map(),
    w: 900,
    h: 650,
    count: 60,
    offset: 0,
    scale: 1,
    panY: 0,
    drawings: [],
    events: {},
    latest: {},
    c,
    render() {},
  })
  chart.setData('SOL', '1m', bars)
  assert.ok(chart.ind.lower[38] < 0)
  for (const log of [true, false]) {
    chart.opts.log = log
    chart.paint()
    for (let i = 0; i < bars.length; i++) {
      const time = bars[i][0]
      assert.ok(Math.abs(chart.tx(time) - chart.x(i)) < 1e-8)
      assert.ok(Math.abs(chart.timeAt(chart.x(i)) - time) < 1e-8)
    }
    for (const px of [-5, 10, 125.5, 700, 850, 930])
      assert.ok(Math.abs(chart.tx(chart.timeAt(px)) - px) < 1e-8)
    for (const p of [0.000002, 1, 55, 200]) assert.ok(Math.abs(chart.value(chart.y(p)) - p) < 1e-10)
  }
  chart.setData('SOL', '1D', bars)
  assert.equal(chart.ind.vwap, undefined)
  chart.setData('SOL', '1m', bars)
  assert.ok(chart.ind.vwap)
})

test('volume, MACD and RSI read the visible edge and then follow the same crosshair', () => {
  const text = []
  const o = new Proxy(
    { measureText: () => ({ width: 80 }), fillText: (s) => text.push(s) },
    { get: (target, k) => target[k] ?? (() => {}) },
  )
  const bars = Array.from({ length: 100 }, (_, i) => [
    86400 + i * 60,
    110 - i,
    110 - i,
    110 - i,
    110 - i,
    i + 1,
  ])
  const activeStudies = ['volume', 'macd', 'rsi']
  const chart = Object.assign(Object.create(Chart.prototype), {
    bars,
    sym: 'SOL',
    activeStudies,
    legendStudies: activeStudies,
    keys: ['volume'],
    legend: { classList: { toggle() {} }, style: { setProperty() {} } },
    ind: createSeries(bars, activeStudies).values,
    readouts: [],
    panelValues: [],
    panels: ['rsi', 'macd'],
    values: Array.from({ length: 6 }, () => ({})),
    points: [],
    o,
    first: 0,
    last: 52,
    start: 0,
    dx: 10,
    x: (i) => 10 * i + 5,
    W: 530,
    H: 300,
    bottom: 180,
    panelHeight: 60,
  })
  chart.hover()
  assert.equal(chart.values[5].data, '$53.00')
  chart.last = 51
  chart.hover()
  assert.equal(chart.values[5].data, '$52.00')
  chart.cursor = [305, 200]
  chart.hover()
  assert.equal(chart.values[5].data, '$31.00')
  assert.deepEqual(text.slice(0, 2), chart.panelLabels(30))
  assert.match(text[1], /^MACD\s+-\$/)
  chart.cursor = null
  chart.hover()
  assert.equal(chart.values[5].data, '$52.00')
})

test('the initial HTML contains all static icons and fails on unknown names', () => {
  const source = readFileSync('src/index.html', 'utf8')
  const html = renderShell(source)
  for (const [, name] of source.matchAll(/data-i="([^"]+)"/g))
    assert.ok(html.includes('class="i ' + name + '"'))
  for (const key of ['magnet', 'eye', 'undo', 'trash']) assert.ok(html.includes('id="t-' + key + '"'))
  for (const mode of Object.keys(drawingModes)) assert.ok(html.includes('value="' + mode + '"'))
  assert.match(html, /aria-label="Delete digit"/)
  assert.equal(html.match(/<button>[0-9.]<\/button>/g).length, 11)
  assert.doesNotMatch(html, /data-i="/)
  assert.throws(() => renderShell('<i data-i="unknown"></i>'), /Unknown icon/)
})

test('snapping uses the closest displayed OHLC level, excludes volume and keeps exact ties stable', () => {
  const bar = Object.freeze([1000, 10, 100, 8, 12, 42])
  assert.equal(
    snapPrice(bar, 11, (x) => x),
    10,
  )
  assert.equal(
    snapPrice(bar, 42, (x) => x),
    12,
  )
  assert.equal(snapPrice(bar, Math.log(42), Math.log), 100)
  assert.equal(
    snapPrice(bar, -7, (x) => -x),
    8,
  )
})

test('chart preferences keep valid choices and discard stale or inherited names', () => {
  assert.deepEqual(
    chartOptions({ type: 'constructor', enabled: null, log: 'false', trades: 'yes' }),
    defaults,
  )
  assert.deepEqual(
    chartOptions({ type: 'line', enabled: ['rsi', 'old', 'toString', null], grid: false }),
    {
      ...defaults,
      type: 'line',
      enabled: ['rsi'],
      grid: false,
    },
  )
  assert.deepEqual(chartOptions({ enabled: [] }).enabled, [])
})

test('invalid saved selection falls back without overwriting a newer setting', (t) => {
  const entries = new Map([
    ['wyklo:symbol', '"constructor"'],
    ['vt:symbol', '"BTC"'],
    ['vt:frame', '"1h"'],
    ['wyklo:watch', '{}'],
    ['wyklo:options', '{'],
  ])
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor)
    else delete globalThis.localStorage
  })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => entries.get(k) ?? null,
      setItem: (k, v) => entries.set(k, v),
      removeItem: (k) => entries.delete(k),
    },
  })
  assert.equal(read('symbol', 'SOL', isTicker), 'SOL')
  assert.equal(entries.get('wyklo:symbol'), '"constructor"')
  assert.equal(read('frame', '15m', isFrame), '1h')
  assert.equal(entries.has('vt:frame'), false)
  assert.equal(entries.get('wyklo:frame'), '"1h"')
  entries.set('wyklo:frame', '"toString"')
  assert.equal(read('frame', '15m', isFrame), '15m')
  assert.deepEqual(read('watch', []), [])
  assert.deepEqual(read('options', {}), {})
})
