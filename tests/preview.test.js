import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { loadImage } from '@napi-rs/canvas'
import { createAppServer } from '../server/http.ts'
import { demoMarket } from './demo-market.mjs'

const font = await readFile('public/inter.woff2')
const page = `<head><meta property="og:image" content="https://wyklo.com/old.0123abcd.jpg"><meta name="twitter:image" content="https://wyklo.com/old.0123abcd.jpg"><script type="application/ld+json">{"image":"https://wyklo.com/old.0123abcd.jpg"}</script></head>`
const app = {
  async fetch({ url }) {
    const { pathname } = new URL(url)
    if (pathname === '/inter.woff2') return new Response(font)
    const image = pathname.endsWith('.jpg')
    return new Response(image ? 'still ' + pathname : page, {
      headers: { 'content-type': image ? 'image/jpeg' : 'text/html', 'cache-control': 'no-cache' },
    })
  },
}
async function serve(t, market) {
  const server = createAppServer(app, {}, { market })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => (server.closeAllConnections(), server.close()))
  return (path) => fetch(`http://127.0.0.1:${server.address().port}${path}`)
}
const named = (html) =>
  [...html.matchAll(/:image" content="https:\/\/wyklo\.com(\/[^"]+)"/g)].map((m) => m[1])

test('charts, rooms and markets preview their own candles, under a new address each minute', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const get = await serve(t, demoMarket())
  for (const [path, name] of [
    ['/chart/SOL/15m', 'markets-sol-15m'],
    ['/room/BTC/4h', 'room-BTC-4h'],
    ['/markets/nvda', 'markets-nvda-1D'],
  ]) {
    const html = await (await get(path)).text()
    const [image, twitter] = named(html)
    assert.equal(image, twitter)
    assert.match(image, new RegExp(`^/${name}\\.[0-9a-f]{8}\\.jpg$`))
    // Search engines keep the lasting picture.
    assert.match(html, /"image":"https:\/\/wyklo\.com\/old\.0123abcd\.jpg"/)
    const response = await get(image)
    assert.equal(response.headers.get('content-type'), 'image/jpeg')
    assert.equal(response.headers.get('cache-control'), 'public,max-age=86400')
    assert.equal(response.headers.get('x-robots-tag'), path.startsWith('/room/') ? 'noindex' : null)
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'cross-origin')
    const { width, height } = await loadImage(Buffer.from(await response.arrayBuffer()))
    assert.deepEqual([width, height], [1200, 630])
    now += 60_000
    assert.notEqual(named(await (await get(path)).text())[0], image)
  }
  // A made-up version must not leave an old price waiting under a later minute.
  assert.equal((await get('/room-BTC-4h.ffffffff.jpg')).headers.get('cache-control'), 'no-cache')
  assert.deepEqual(named(await (await get('/')).text()), ['/old.0123abcd.jpg', '/old.0123abcd.jpg'])
})

test('a minute of requests shares one drawing', async (t) => {
  const market = demoMarket()
  const read = t.mock.method(market.history, 'read')
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const get = await serve(t, market)
  await Promise.all(['0123abcd', '0123abce', '0123abcf'].map((v) => get(`/markets-sol-1h.${v}.jpg`)))
  assert.equal(read.mock.callCount(), 1)
})

test('without recent candles the picture from the build stands in, and nothing keeps it', async (t) => {
  const market = demoMarket()
  const read = market.history.read
  const failures = [
    () => Promise.reject(Error('offline')),
    () => new Promise(() => {}),
    async (...args) => ({ ...(await read(...args)), updated: Date.now() - 2 * 86400e3 }),
    async (...args) => ({ ...(await read(...args)), bars: [] }),
  ]
  let fail
  market.history.read = (...args) => (fail ?? read)(...args)
  const get = await serve(t, market)
  for (const [i, frame] of ['1m', '5m', '15m', '1h'].entries()) {
    fail = failures[i]
    // The page never waits for candles.
    assert.equal(named(await (await get('/chart/SOL/' + frame)).text()).length, 2)
    const response = await get(`/markets-sol-${frame}.0123abcd.jpg`)
    assert.equal(await response.text(), 'still /markets-sol.jpg')
    assert.equal(response.headers.get('cache-control'), 'no-store')
  }
  // The next person gets the real one.
  fail = undefined
  assert.notEqual((await get('/markets-sol-1m.0123abcd.jpg')).headers.get('cache-control'), 'no-store')
})
