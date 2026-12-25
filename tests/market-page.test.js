import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { createAppServer } from '../server/http.ts'
import { drawHome, marketQuote } from '../server/market/page.ts'
import { layouts, sliceSize } from '../src/home/snapshot.ts'
import { daySeconds, frames, latestCandle } from '../src/market/timeline.ts'
import { demoMarket } from './demo-market.mjs'

const midnight = Date.UTC(2026, 11, 23) / 1000
const now = (midnight + 3600) * 1000
const history = (count, close = 110) => ({
  updated: now - 60000,
  warmup: [],
  bars: Array.from({ length: count }, (_, i) => {
    const last = i === count - 1
    return [midnight - (count - 1 - i) * daySeconds, 100, 120, 90, last ? close : 100, 2e6]
  }),
})

test('a market page states the price, its time and only the changes its history covers', () => {
  const html = marketQuote('SOL', history(31), now)
  assert.match(html, /id="price">\$110\.000</)
  assert.match(html, /datetime="2026-12-23T00:59:00\.000Z"/)
  assert.match(html, /<dt>7 days<\/dt><dd class="up">\+10\.00%/)
  assert.match(html, /<dt>30 days/)
  assert.match(html, /<a [^>]*href="https:\/\/birdeye\.so"[^>]*>Data by Birdeye<\/a>/)
  assert.doesNotMatch(html, /1 year|NaN|—/)
  assert.match(marketQuote('SOL', history(31, 95), now), /<dt>7 days<\/dt><dd class="down">-5\.00%/)
})

test('a quiet market makes no claim about today, and old figures are left out', () => {
  const quiet = history(31)
  quiet.bars.pop()
  assert.doesNotMatch(marketQuote('BONK', quiet, now), /oday|00:00 UTC/)
  assert.equal(marketQuote('SOL', history(31), now + 2 * daySeconds * 1000), '')
  assert.equal(marketQuote('SOL', { updated: now, bars: [], warmup: [] }, now), '')
})

test('market pages carry fresh figures and still load when the provider fails', async (t) => {
  const app = {
    fetch: async () =>
      new Response('<main><h1>Solana</h1><!--quote--></main>', {
        headers: { 'content-type': 'text/html', 'cache-control': 'no-cache' },
      }),
  }
  const market = demoMarket()
  let reads = 0
  const read = market.history.read
  let fail = false
  market.history.read = async (...args) => {
    reads++
    if (fail) throw Error('offline')
    return read(...args)
  }
  const server = createAppServer(app, { rooms: {} }, { market })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => (server.closeAllConnections(), server.close()))
  const get = async (path) => (await fetch(`http://127.0.0.1:${server.address().port}${path}`)).text()
  assert.match(await get('/markets/sol'), /id="price">\$/)
  // Nothing is kept between requests, so the next reader sees the outage.
  fail = true
  assert.equal(await get('/markets/sol'), '<main><h1>Solana</h1></main>')
  assert.equal(reads, 2)
  assert.match(await get('/charts'), /<!--quote-->/)
  assert.equal(reads, 2)
})

test('the homepage waits a moment for new candles, but never on a slow provider', async (t) => {
  const page = '<div id="plot"><div id="snapshot" aria-hidden="true"></div></div>'
  const app = { fetch: async () => new Response(page, { headers: { 'content-type': 'text/html' } }) }
  const chart = (age) => {
    const last = latestCandle(Date.now() / 1000, frames['15m']) - age * frames['15m']
    const bars = Array.from({ length: 60 }, (_, i) => [
      last - (59 - i) * 900,
      100,
      120,
      90,
      100 + age,
      1,
    ])
    return { updated: Date.now(), read: Date.now(), bars, warmup: [] }
  }
  let held = chart(3)
  let next = async () => chart(0)
  const read = t.mock.fn(() => next())
  const market = { ...demoMarket(), history: { read, held: () => held } }
  const server = createAppServer(app, { rooms: {} }, { market })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => (server.closeAllConnections(), server.close()))
  const get = async () => (await fetch(`http://127.0.0.1:${server.address().port}/`)).text()
  assert.match(await get(), /<b>\$100\.00<\/b><\/p>/)
  next = () => new Promise(() => {})
  assert.match(await get(), /<b>\$103\.00<\/b><\/p>/)
  next = () => Promise.reject(Error('offline'))
  assert.match(await get(), /<b>\$103\.00<\/b><\/p>/)
  // With the newest candle already here, there is nothing to wait for.
  held = chart(0)
  assert.match(await get(), /<b>\$100\.00<\/b><\/p>/)
  assert.equal(read.mock.callCount(), 3)
})

test('the homepage arrives with its chart drawn, and without old prices', () => {
  const page =
    '<div id="plot"><div id="snapshot" aria-hidden="true"></div><b id="price"></b><span id="change"></span></div>'
  const drawn = drawHome(page, history(400), now)
  assert.match(drawn, /id="plot" class="drawn"/)
  assert.match(drawn, /id="price">\$110\.00<.*class="positive">\+10\.00%/)
  // Every candle is there once for each layout, in slices that rise together.
  for (const { sent } of Object.values(layouts)) {
    const slices = Math.ceil(sent / sliceSize)
    assert.ok(drawn.includes(`--back:${slices - 1}"`))
  }
  // So are both axes and the current price.
  assert.equal(drawn.split('<b>$110.00</b></p>').length - 1, Object.keys(layouts).length)
  assert.match(drawn, /class="times"><b style="--back:[\d.]+">\d+ \w{3}</)
  assert.match(drawn, /class="prices"><b style="top:[\d.]+%">\$\d+\.00</)
  assert.doesNotMatch(drawn, /NaN|Infinity|undefined/)
  assert.equal(drawHome(page, history(400), now + 2 * daySeconds * 1000), page)
})
