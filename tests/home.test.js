import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SolPreview } from '../src/home/preview.ts'
import { fresh } from '../src/market/market.ts'
import { assets } from '../src/market/assets.ts'

const start = 1800057600
const mint = assets.SOL.mint
const bar = (time) => ({ time, open: 10, high: 13, low: 9, close: 11, volume: 100 })
const price = (blockId, usdPrice = 15) =>
  Response.json({ [mint]: { blockId, usdPrice, priceChange24h: -2.5 } })

function setup(t, fetch) {
  t.mock.timers.enable({ apis: ['Date'], now: start * 1000 })
  t.mock.method(globalThis, 'fetch', fetch)
  return new SolPreview()
}

test('homepage requests only SOL and merges a quote that beat history to the screen', async (t) => {
  const { promise, resolve } = Promise.withResolvers()
  const market = setup(t, async (url) =>
    new URL(url).searchParams.get('ids') === mint ? price(100) : promise,
  )
  const loading = market.load()
  await market.poll()
  assert.equal(fresh(market.tick), 15)
  assert.equal(market.tick.change, -2.5)
  resolve(Response.json({ candles: [bar(start - 900)] }))
  await loading
  assert.deepEqual(market.chartBars(), [
    [start - 900, 10, 13, 9, 11, 100],
    [start, 11, 15, 11, 15, 0],
  ])
})

test('unchanged or older blocks cannot keep a stale quote live', async (t) => {
  let block = 10
  const market = setup(t, async (url) =>
    url.includes('charts/') ? Response.json({ candles: [bar(start - 60)] }) : price(block),
  )
  await market.poll()
  t.mock.timers.tick(5000)
  await market.poll()
  block--
  t.mock.timers.tick(10000)
  await market.poll()
  assert.equal(fresh(market.tick), undefined)
  block += 2
  await market.poll()
  assert.equal(fresh(market.tick), 15)
})

test('a rate-limited preview can use a fresh second candle without inventing a day change', async (t) => {
  let seconds = start + 20
  const market = setup(t, async (url) =>
    url.includes('1_SECOND')
      ? Response.json({ candles: [bar(seconds)] })
      : new Response(null, { status: 429 }),
  )
  await market.poll()
  assert.equal(market.tick, undefined)
  seconds = start - 3
  await market.poll()
  assert.equal(fresh(market.tick), 11)
  assert.equal(market.tick?.change, undefined)
  t.mock.timers.tick(12000)
  assert.equal(fresh(market.tick), undefined)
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
