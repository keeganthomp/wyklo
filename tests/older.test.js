import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSeries } from '../src/chart/indicators.ts'
import { Market } from '../src/market/market.ts'
import { pageOf, pageSize, pageStart, trim } from '../src/market/timeline.ts'

const step = 900
const now = 1800057600
const settle = () => new Promise(setImmediate)
const price = (time) => 100 + 10 * Math.sin(time / 50000) + 3 * Math.sin(time / 7000)
const bar = (time) => [time, price(time - step), 200, 50, price(time), 10]
const range = (from, to) => Array.from({ length: (to - from) / step }, (_, i) => bar(from + i * step))

// One market whose first candle is at `born`, behind the same paths the server answers.
function setup(t, { born = now - 5000 * step } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: now * 1000 })
  globalThis.document = { hidden: false }
  t.after(() => delete globalThis.document)
  const pages = []
  const state = { fail: false }
  t.mock.method(globalThis, 'fetch', async (url) => {
    const page = url.split('/')[5]
    const end = Math.floor(Date.now() / 1000 / step) * step + step
    if (page === undefined) {
      const all = range(Math.max(born, end - 650 * step), end)
      return Response.json({ updated: Date.now(), ...trim(all, [], 400) })
    }
    pages.push(Number(page))
    if (state.fail) return new Response(null, { status: 503 })
    const from = Math.max(born, Math.ceil(pageStart(Number(page), step) / step) * step)
    const to = Math.min(end, pageStart(Number(page) + 1, step))
    return Response.json({ updated: Date.now(), bars: from < to ? range(from, to) : [], warmup: [] })
  })
  const update = t.mock.fn()
  const market = new Market(update, () => {})
  return { market, pages, state, update, born }
}
async function scrollBack(market) {
  market.older()
  while (market.olderState === 'loading') await settle()
}
function unbroken({ bars }) {
  for (let i = 1; i < bars.length; i++) assert.equal(bars[i][0] - bars[i - 1][0], step)
}

test('scrolling back reaches the first candle without gaps, with every average exact on the way', async (t) => {
  const { market, pages, born } = setup(t)
  market.select('SOL', '15m')
  await market.load('SOL', '15m')
  assert.equal(market.bars.length, 400)
  const full = createSeries(range(born, now + step), ['slow', 'rsi', 'macd']).values
  let size = 400
  for (let i = 0; i < 12 && !market.current.whole; i++) {
    market.older()
    // Painting again meanwhile starts nothing new.
    market.older()
    while (market.olderState) await settle()
    unbroken(market)
    assert.ok(market.current.whole || market.bars.length >= size + 250)
    size = market.bars.length
    const { values } = createSeries(market.bars, ['slow', 'rsi', 'macd'], market.warmup)
    for (const key of ['slow', 'rsi', 'macd'])
      assert.ok(Math.abs(values[key][0] - full[key].at(-size)) < 1e-6 || market.current.whole, key)
  }
  assert.ok(market.current.whole)
  assert.equal(market.bars[0][0], born)
  assert.deepEqual(market.warmup, [])
  // Only the market's first page is read twice, to see that nothing comes before it.
  const read = pages.length
  assert.ok(read <= new Set(pages).size + 1)
  await scrollBack(market)
  assert.equal(pages.length, read)
})

test('refreshes and other markets keep the candles someone scrolled back to', async (t) => {
  const { market } = setup(t)
  market.select('SOL', '15m')
  await market.load('SOL', '15m')
  await scrollBack(market)
  const [first] = market.bars
  t.mock.timers.tick(3 * step * 1000)
  await market.load('SOL', '15m', true)
  unbroken(market)
  assert.equal(market.bars[0], first)
  assert.equal(market.bars.at(-1)[0], now + 3 * step)
  // An unchanged refresh keeps the same array, so the chart keeps its averages.
  const { bars } = market
  await market.load('SOL', '15m', true)
  assert.equal(market.bars, bars)
  market.select('BTC', '15m')
  await market.load('BTC', '15m')
  t.mock.timers.tick(step * 1000)
  market.applyPrice('SOL', 100)
  market.select('SOL', '15m')
  assert.equal(market.bars[0], first)
  await market.load('SOL', '15m')
  // After a long sleep the new candles no longer join up, so start over.
  t.mock.timers.tick(900 * step * 1000)
  await market.load('SOL', '15m', true)
  unbroken(market)
  assert.equal(market.bars.length, 400)
})

test('a failed read waits before trying again, and switching charts forgets it', async (t) => {
  const { market, pages, state } = setup(t)
  market.select('SOL', '15m')
  await market.load('SOL', '15m')
  state.fail = true
  await scrollBack(market)
  const tried = pages.length
  assert.equal(market.olderState, 'failed')
  market.older()
  assert.equal(pages.length, tried)
  assert.equal(market.bars.length, 400)
  state.fail = false
  t.mock.timers.tick(5000)
  await scrollBack(market)
  assert.ok(market.bars.length > 400)
  market.older()
  market.select('BTC', '15m')
  assert.equal(market.olderState, undefined)
  await market.load('BTC', '15m')
  assert.equal(market.bars.length, 400)
})

test('a chart opened at an earlier time appears once it goes back that far', async (t) => {
  const { market, pages } = setup(t)
  const time = now - 2000 * step
  market.select('SOL', '15m', time)
  while (!market.bars.length) await settle()
  unbroken(market)
  assert.ok(market.bars[0][0] <= time - 200 * step)
  assert.ok(market.bars[0][0] >= time - (450 + pageSize) * step)
  // A held chart is extended in place, or reopened at the time.
  market.cache.clear()
  market.select('SOL', '15m')
  await market.load('SOL', '15m')
  assert.equal(await market.reach(time), true)
  assert.ok(market.bars[0][0] <= time)
  market.cache.clear()
  market.select('SOL', '15m')
  await market.load('SOL', '15m')
  market.select('SOL', '15m', time)
  assert.equal(market.bars.length, 0)
  while (!market.bars.length) await settle()
  assert.ok(market.bars[0][0] <= time)
  // Too far for one jump. Open at the nearest time without reading anything.
  const read = pages.length
  market.cache.clear()
  market.select('SOL', '15m', now - 9000 * step)
  await market.load('SOL', '15m')
  assert.equal(market.bars.length, 400)
  assert.equal(await market.reach(now - 9000 * step), false)
  assert.equal(pages.length, read)
})

test('a market younger than one page ends at its first candle', async (t) => {
  const { market, born } = setup(t, { born: now - 420 * step })
  market.select('SOL', '15m')
  await market.load('SOL', '15m')
  await scrollBack(market)
  assert.ok(market.current.whole)
  assert.equal(market.bars[0][0], born)
  assert.ok(pageOf(born, step) > 0)
})
