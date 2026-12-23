import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Market, fresh, stats, normalize, windowStart } from '../src/market/market.ts'
import { assets, usdc } from '../src/market/assets.ts'

const row = (time) => [time, 10, 12, 9, 11, 200]
const quote = (time) => ({ time, open: 10, high: 12, low: 9, close: 11, volume: 200 })
const midnight = 1800057600
function setup(t, seconds, payload) {
  t.mock.timers.enable({ apis: ['Date'], now: seconds * 1000 })
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => Response.json(payload(url)))
  globalThis.document = { hidden: false }
  t.after(() => delete globalThis.document)
  const tick = t.mock.fn(),
    update = t.mock.fn()
  const market = new Market(update, tick)
  Object.assign(market, { symbol: 'SOL', frame: '1m', key: 'SOL1m' })
  market.quotes.SOL = { open: 10, price: 11, high: 12, low: 9 }
  market.cache.set('SOL1m', { bars: [row(seconds - 60)], updated: 1 })
  return { market, fetch, tick, update }
}

test('bad feed inputs cannot produce synthetic or unordered bars', () => {
  for (const bad of [
    [1, 0, 1, 1, 1, 0],
    [1, 1, 1, 2, 1, 0],
    [1, 1, 1, 1, 1, -1],
    row(NaN),
    row(1.5),
    [],
    null,
  ]) {
    assert.equal(normalize([bad], 60), false)
  }
  for (const t of [60, 120, 121]) assert.equal(normalize([row(120), row(t)], 60), false)
  const bars = [[60, 2, 8, 4, 9, 3], row(240)]
  assert.ok(normalize(bars, 60))
  assert.deepEqual(bars[0], [60, 2, 9, 2, 9, 3])
})
test('24h summary and range cutoffs respect missing intervals', () => {
  const history = [[midnight, 1, 1000, 1, 1, 1e8], row(midnight + 900), row(midnight + 86400)]
  assert.equal(windowStart(history), 1)
  assert.deepEqual(stats(history), { open: 10, high: 12, low: 9, price: 11, volume: 400 })
  assert.equal(windowStart(history, 3600), 2)
})
test('late ticks attach to their source candle, retain intrasecond extremes and reject regressions', async (t) => {
  let candle = { ...quote(midnight - 1), high: 15, low: 7 }
  const { market, tick, update } = setup(t, midnight, () => ({ candles: [candle] }))
  await market.latest()
  assert.deepEqual(market.bars, [[midnight - 60, 10, 15, 7, 11, 200]])
  assert.equal(update.mock.callCount(), 1)
  candle = { ...quote(midnight), open: 15, high: 17, low: 10 }
  await market.latest()
  assert.deepEqual(market.bars[1], [midnight, 15, 17, 10, 11, 0])
  for (const time of [midnight - 1, midnight - 10, midnight + 30, undefined]) {
    candle = { ...quote(time), close: 100 }
    await market.latest()
  }
  assert.equal(market.quotes.SOL.price, 11)
  assert.equal(tick.mock.callCount(), 2)
  assert.equal(update.mock.callCount(), 2)
})
test('a lagging history request cannot apply a new tick to a closed candle', async (t) => {
  const data = [quote(midnight - 60)]
  const { market } = setup(t, midnight, () => ({ candles: data }))
  market.applyPrice('SOL', 15)
  await market.load('SOL', '1m', true)
  assert.deepEqual(market.bars, [row(midnight - 60), [midnight, 11, 15, 11, 15, 0]])
  const original = market.bars
  data.push(quote(midnight))
  await market.load('SOL', '1m', true)
  assert.equal(market.bars, original)
  assert.deepEqual(market.bars[1], [midnight, 10, 15, 9, 15, 200])
  data[0].volume = 300
  await market.load('SOL', '1m', true)
  assert.notEqual(market.bars, original)
  assert.equal(market.bars[0][5], 300)
})
test('invalid percent changes cannot poison the 24-hour opening price', async (t) => {
  const info = { usdPrice: 25, blockId: 500, priceChange24h: -100 }
  const { market } = setup(t, midnight, () => ({ [assets.SOL.mint]: info }))
  await market.poll()
  assert.equal(market.quotes.SOL.open, 10)
  info.priceChange24h = 25
  await market.poll()
  assert.equal(market.quotes.SOL.open, 20)
  info.blockId = 499
  info.usdPrice = 80
  await market.poll()
  assert.equal(market.quotes.SOL.price, 25)
})
test('one-minute VWAP retrieves missing history once and keeps it on refresh', async (t) => {
  assert.equal(midnight % 86400, 0)
  const now = midnight + 1439 * 60
  const { market, fetch } = setup(t, now, (url) => {
    const to = Date.parse(new URL(url).searchParams.get('to'))
    const end = Math.floor(to / 60000) * 60
    return { candles: Array.from({ length: 400 }, (_, i) => quote(end - (399 - i) * 60)) }
  })
  await market.load('SOL', '1m', true)
  assert.equal(market.bars.length, 400)
  await Promise.all([market.extendSession(), market.extendSession()])
  assert.equal(market.bars.length, 1440)
  assert.equal(market.bars[0][0], midnight)
  assert.equal(fetch.mock.callCount(), 4)
  const bars = market.bars
  await market.load('SOL', '1m', true)
  await market.extendSession()
  assert.equal(market.bars, bars)
  assert.equal(fetch.mock.callCount(), 5)
})

test('returning to the tab checks prices immediately but reuses fresh chart history', async (t) => {
  const requests = []
  const { market } = setup(t, midnight, (url) => {
    const interval = new URL(url).searchParams.get('interval')
    requests.push(interval || 'prices')
    return interval ? { candles: [quote(midnight)] } : {}
  })
  globalThis.document = Object.assign(new EventTarget(), { hidden: false })
  globalThis.__SNAPSHOTS__ = false
  t.after(() => delete globalThis.__SNAPSHOTS__)
  t.mock.method(globalThis, 'setInterval', () => {})
  market.current.updated = Date.now()
  market.cache.set('SOL15m', { bars: [row(midnight)], updated: Date.now() })
  market.start(() => [])
  await new Promise(setImmediate)
  async function resume() {
    requests.length = 0
    for (const hidden of [true, false]) {
      document.hidden = hidden
      document.dispatchEvent(new Event('visibilitychange'))
    }
    await new Promise(setImmediate)
    return requests
  }
  for (const ms of [1000, 1000, 12999]) {
    t.mock.timers.tick(ms)
    assert.deepEqual(await resume(), ['prices', '1_SECOND'])
  }
  t.mock.timers.tick(1)
  assert.deepEqual(await resume(), ['prices', '1_SECOND', '1_MINUTE', '15_MINUTE'])
  market.current.updated = 0
  assert.deepEqual(await resume(), ['prices', '1_SECOND', '1_MINUTE'])
  market.cache.delete('SOL1m')
  assert.deepEqual(await resume(), ['prices', '1_SECOND', '1_MINUTE'])
  requests.length = 0
  await market.load('SOL', '1m', true)
  assert.deepEqual(requests, ['1_MINUTE'])
})

test('background rollovers retain a VWAP session without trimming the active chart', (t) => {
  const now = midnight + 1439 * 60
  const { market } = setup(t, now, () => ({}))
  market.quotes.BTC = { ...market.quotes.SOL }
  const seed = (key, step, count) =>
    market.cache.set(key, {
      bars: Array.from({ length: count }, (_, i) => row(now - (count - i) * step)),
      updated: Date.now(),
    })
  seed('SOL1m', 60, 1440)
  seed('BTC1m', 60, 1440)
  seed('BTC15m', 900, 400)
  const visible = market.bars
  market.applyPrice('SOL', 11)
  market.applyPrice('BTC', 11)
  assert.equal(market.bars, visible)
  assert.equal(market.bars[0][0], midnight - 60)
  const bars = market.cache.get('BTC1m').bars
  assert.equal(bars.length, 1440)
  assert.equal(bars[0][0], midnight)
  assert.equal(market.cache.get('BTC15m').bars.length, 400)
  market.applyPrice('BTC', 15)
  assert.equal(market.cache.get('BTC1m').bars, bars)
  assert.deepEqual(bars.at(-1), [Date.now() / 1000, 11, 15, 11, 15, 0])
  assert.equal(fresh(market.quotes.BTC), 15)
})

test('only advancing blocks renew each mark, including cash, across history refreshes', async (t) => {
  const sol = { usdPrice: 25, priceChange24h: 25 }
  const cash = { usdPrice: 1 }
  const { market, tick } = setup(t, midnight, (url) =>
    url.includes('price/v3') ? { [assets.SOL.mint]: sol, [usdc]: cash } : { candles: [quote(midnight)] },
  )
  const marks = () => [fresh(market.quotes.SOL), fresh(market.cash)]
  for (const block of [undefined, null, -1, 0, 1.1, '5', Number.MAX_SAFE_INTEGER + 1]) {
    sol.blockId = cash.blockId = block
    await market.poll()
    assert.deepEqual(marks(), [undefined, undefined])
  }
  sol.blockId = cash.blockId = 5
  await market.poll()
  assert.deepEqual(marks(), [25, 1])
  t.mock.timers.tick(5000)
  sol.usdPrice = 75
  cash.usdPrice = 2
  await market.poll()
  assert.deepEqual(marks(), [25, 1])
  assert.equal(market.quotes.SOL.open, 20)
  t.mock.timers.tick(10000)
  await market.poll()
  assert.deepEqual(marks(), [undefined, undefined])
  await market.load('SOL', '15m')
  await market.poll()
  assert.deepEqual(marks(), [undefined, undefined])
  assert.equal(market.quotes.SOL.open, 10)
  assert.equal(tick.mock.callCount(), 1)
  sol.blockId = 4
  cash.blockId = 6
  await market.poll()
  assert.deepEqual(marks(), [undefined, 2])
  sol.blockId = 6
  cash.blockId = 5
  cash.usdPrice = 3
  await market.poll()
  assert.deepEqual(marks(), [75, 2])
})

test('a live second candle cannot keep a saved or expired 24h reference alive', async (t) => {
  const sol = { usdPrice: 25, blockId: 100, priceChange24h: 25 }
  const { market } = setup(t, midnight, (url) =>
    url.includes('price/v3') ? { [assets.SOL.mint]: sol } : { candles: [quote(midnight)] },
  )
  market.quotes.SOL.open = 5
  market.applyPrice('SOL', 12, Date.now(), row(midnight))
  await market.load('SOL', '15m')
  assert.equal(market.quotes.SOL.open, 10)
  await market.poll()
  await market.load('SOL', '15m', true)
  assert.equal(market.quotes.SOL.open, 20)
  t.mock.timers.tick(16000)
  market.applyPrice('SOL', 14, Date.now(), row(midnight + 16))
  await market.poll()
  await market.load('SOL', '15m', true)
  assert.equal(market.quotes.SOL.open, 10)
  assert.equal(fresh(market.quotes.SOL), 14)
})

test('switching symbols supersedes a slow read without delaying or cancelling the next one', async (t) => {
  const { market, fetch } = setup(t, midnight, () => ({ candles: [quote(midnight)] }))
  market.load = () => {}
  market.quotes.BTC = { ...market.quotes.SOL }
  const old = Promise.withResolvers(),
    next = Promise.withResolvers()
  fetch.mock.mockImplementationOnce(() => old.promise)
  fetch.mock.mockImplementationOnce(() => next.promise, 1)
  const previous = market.latest()
  const signal = fetch.mock.calls[0].arguments[1].signal
  market.select('BTC', '15m')
  assert.equal(signal.aborted, true)
  assert.ok(fetch.mock.calls[1].arguments[0].includes(assets.BTC.mint))
  old.reject(new Error('offline'))
  await previous
  market.select('BTC', '1m')
  await market.latest()
  assert.equal(fetch.mock.callCount(), 2)
  next.resolve(Response.json({ candles: [{ ...quote(midnight), close: 15 }] }))
  await new Promise(setImmediate)
  assert.equal(market.quotes.BTC.price, 15)
  await market.latest()
  assert.equal(fetch.mock.callCount(), 3)
})

test('a failed active history notifies after pending clears, including a later failed snapshot', async (t) => {
  const { market, fetch, update } = setup(t, midnight, () => ({ candles: [] }))
  const snapshot = Promise.withResolvers()
  market.cache.clear()
  fetch.mock.mockImplementationOnce(() => snapshot.promise)
  const states = []
  update.mock.mockImplementation(() =>
    states.push([market.pending.has(market.key), market.snapshots.has(market.key)]),
  )
  await market.load('SOL', '1m')
  assert.deepEqual(states, [[false, true]])
  snapshot.reject(new Error('offline'))
  await new Promise(setImmediate)
  assert.deepEqual(states.at(-1), [false, false])
})

test('a clean install gets quotes before history without inventing daily statistics', async (t) => {
  const info = { usdPrice: 25, blockId: 500, priceChange24h: 25 }
  const { market, fetch } = setup(t, midnight, (url) =>
    url.includes('charts/')
      ? { candles: [quote(midnight)] }
      : {
          [assets.BTC.mint]: info,
          [assets.ETH.mint]: { usdPrice: 9, blockId: 510 },
          [assets.JUP.mint]: { usdPrice: 4 },
        },
  )
  globalThis.__SNAPSHOTS__ = false
  t.after(() => delete globalThis.__SNAPSHOTS__)
  await market.poll()
  assert.equal(market.quotes.JUP, undefined)
  assert.equal(market.quotes.BTC.price, 25)
  assert.equal(market.quotes.BTC.open, 20)
  assert.equal(market.quotes.BTC.tickTime, midnight * 1000)
  assert.ok(Number.isNaN(market.quotes.BTC.volume))
  assert.ok(Number.isNaN(market.quotes.ETH.open))
  await market.load('ETH', '15m')
  assert.equal(fetch.mock.callCount(), 2)
  assert.equal(market.quotes.ETH.open, 10)
  assert.equal(market.quotes.ETH.price, 9)
  assert.equal(market.quotes.ETH.volume, 200)
})

test('without snapshots, a failed first load clears loading and the retry can populate the chart', async (t) => {
  globalThis.__SNAPSHOTS__ = false
  t.after(() => delete globalThis.__SNAPSHOTS__)
  const { market, fetch, update } = setup(t, midnight, () => ({ candles: [quote(midnight)] }))
  market.cache.clear()
  market.quotes = {}
  fetch.mock.mockImplementationOnce(async () => {
    throw new Error('offline')
  })
  await market.load('SOL', '1m')
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(update.mock.callCount(), 1)
  assert.equal(market.pending.size, 0)
  assert.equal(market.snapshots.size, 0)
  assert.deepEqual(market.bars, [])
  await market.load('SOL', '1m')
  assert.deepEqual(market.bars, [row(midnight)])
  assert.equal(fetch.mock.callCount(), 2)
})
