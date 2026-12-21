import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SolPreview } from '../src/home/preview.ts'
import { fresh } from '../src/market/market.ts'
import { assets } from '../src/market/assets.ts'

const start = 1800057600
const mint = assets.SOL.mint
const bar = (time) => ({ time, open: 10, high: 13, low: 9, close: 11, volume: 100 })
const price = (time, close = 15) => Response.json({ candles: [{ ...bar(time), close }] })

function setup(t, fetch) {
  t.mock.timers.enable({ apis: ['Date'], now: start * 1000 })
  t.mock.method(globalThis, 'fetch', fetch)
  return new SolPreview()
}

test('homepage requests only SOL and merges a quote that beat history to the screen', async (t) => {
  const { promise, resolve } = Promise.withResolvers()
  const market = setup(t, async (url) => (url.includes('1_SECOND') ? price(start) : promise))
  const loading = market.load()
  await market.poll()
  assert.equal(fresh(market.tick), 15)
  const requests = fetch.mock.calls.map(({ arguments: [url] }) => new URL(url))
  assert.ok(requests.every((url) => url.pathname === '/v2/charts/' + mint))
  assert.deepEqual(
    requests.map((url) => url.searchParams.get('interval')),
    ['15_MINUTE', '1_SECOND'],
  )
  assert.equal(market.change(), undefined)
  resolve(Response.json({ candles: [bar(start - 900)] }))
  await loading
  assert.deepEqual(market.chartBars(), [
    [start - 900, 10, 13, 9, 11, 100],
    [start, 11, 15, 11, 15, 0],
  ])
})

test('replayed and older seconds cannot renew a quote or change historical prices', async (t) => {
  let seconds = start
  const market = setup(t, async (url) => (url.includes('1_SECOND') ? price(seconds) : price(start, 11)))
  await market.load()
  await market.poll()
  assert.equal(market.chartBars().at(-1)[4], 15)
  t.mock.timers.tick(5000)
  await market.poll()
  seconds--
  await market.poll()
  assert.equal(market.tick.tickTime, start * 1000)
  t.mock.timers.tick(10000)
  await market.poll()
  assert.equal(fresh(market.tick), undefined)
  assert.deepEqual(market.chartBars(), [[start, 10, 13, 9, 11, 100]])
  seconds = start + 14
  await market.poll()
  assert.equal(fresh(market.tick), 15)
})

test('only a recent valid candle can start the live preview and expiry uses its timestamp', async (t) => {
  const replies = [
    price(start - 8),
    price(start + 20),
    price(start, 0),
    new Response(null, { status: 429 }),
    price(start - 3, 11),
  ]
  const market = setup(t, async () => replies.shift())
  while (replies.length > 1) {
    await market.poll()
    assert.equal(market.tick, undefined)
  }
  await market.poll()
  assert.equal(fresh(market.tick), 11)
  assert.equal(market.change(), undefined)
  t.mock.timers.tick(12000)
  assert.equal(fresh(market.tick), undefined)
})

test('daily change requires a fresh price and the matching 15-minute reference across intervals', async (t) => {
  const market = setup(t, async (url) =>
    url.includes('1_SECOND')
      ? price(start)
      : Response.json({ candles: [bar(start - 86400), bar(start)] }),
  )
  await market.load()
  await market.poll()
  assert.equal(market.change(), 50)
  market.frame = '1h'
  assert.equal(market.change(), 50)
  t.mock.timers.tick(15000)
  assert.equal(market.change(), undefined)
})

test('interval changes isolate in-flight requests and expire old chart data', async (t) => {
  const { promise, resolve } = Promise.withResolvers()
  const market = setup(t, async (url) =>
    url.includes('15_MINUTE') ? promise : Response.json({ candles: [bar(start)] }),
  )
  const first = market.load()
  market.frame = '1m'
  await market.load()
  resolve(Response.json({ candles: [bar(start - 900)] }))
  assert.equal(await first, false)
  assert.equal(market.chartBars()[0][0], start)
  market.frame = '15m'
  await market.load()
  assert.equal(globalThis.fetch.mock.callCount(), 2)
  assert.equal(market.chartBars()[0][0], start - 900)
  t.mock.timers.tick(90000)
  assert.equal(market.chartBars(), undefined)
})
