import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Market, stats, normalize, windowStart } from '../src/market/market.ts'
import { assets } from '../src/market/assets.ts'

const row = (time) => [time, 10, 12, 9, 11, 200]
const quote = (time) => ({ time, open: 10, high: 12, low: 9, close: 11, volume: 200 })
const midnight = 1800057600
function setup(t, seconds, payload) {
  t.mock.method(Date, 'now', () => seconds * 1000)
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

test('a clean install gets quotes before history without inventing daily statistics', async (t) => {
  const info = { usdPrice: 25, blockId: 500, priceChange24h: 25 }
  const { market } = setup(t, midnight, (url) =>
    url.includes('charts/')
      ? { candles: [quote(midnight)] }
      : { [assets.BTC.mint]: info, [assets.ETH.mint]: { usdPrice: 9 } },
  )
  await market.poll()
  assert.equal(market.quotes.BTC.price, 25)
  assert.equal(market.quotes.BTC.open, 20)
  assert.equal(market.quotes.BTC.tickTime, midnight * 1000)
  assert.ok(Number.isNaN(market.quotes.BTC.volume))
  assert.ok(Number.isNaN(market.quotes.ETH.open))
  await market.load('ETH', '15m')
  assert.equal(market.quotes.ETH.open, 10)
  assert.equal(market.quotes.ETH.price, 9)
  assert.equal(market.quotes.ETH.volume, 200)
})
