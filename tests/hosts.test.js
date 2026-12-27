import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { discover } from '../scripts/discovery.ts'
import { createAppServer } from '../server/http.ts'
import { apiOrigin, apiUrl, siteOrigin } from '../src/shared/hosts.ts'
import { demoMarket } from './demo-market.mjs'

const page =
  '<head><link rel="preload" as="fetch" href="/api/candles/BTC/15m" crossorigin></head><body></body>'

async function serve(t) {
  const seen = []
  const app = {
    async fetch(req) {
      seen.push([req.url, req.headers.get('sec-fetch-site')])
      return new URL(req.url).pathname === '/api/room' ? Response.json({}) : new Response(page)
    },
  }
  // A provider takes a moment, so a page can go out before the first chart is in.
  const market = demoMarket()
  const { read } = market.history
  market.history.read = async (...chart) => {
    await wait(100)
    return read(...chart)
  }
  const server = createAppServer(app, { rooms: {} }, { market })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => (server.closeAllConnections(), server.close()))
  // fetch cannot set Host, so send these the way Cloud Run does.
  async function send(origin, path, { method = 'GET', ...headers } = {}) {
    const req = request({
      port: server.address().port,
      host: '127.0.0.1',
      path,
      method,
      headers: { host: new URL(origin).host, ...headers },
    })
    req.end(method === 'POST' ? '{}' : undefined)
    const [res] = await once(req, 'response')
    if (res.headers['content-type'] === 'text/event-stream') res.destroy()
    let body = ''
    if (!res.destroyed) for await (const chunk of res) body += chunk
    return { status: res.statusCode, headers: res.headers, body }
  }
  return { send, seen }
}

test('canonical links, previews and the sitemap name the production site wherever they are served', () => {
  const files = {
    'app.html': ['text/html', '<head><!-- discovery --></head>'],
    'index.html': ['text/html', '<head><!-- discovery --></head><!-- footer -->'],
  }
  discover(files, 'home.css')
  assert.ok(files['app.html'][1].includes(`rel="canonical" href="${siteOrigin}/app"`))
  assert.ok(files['index.html'][1].includes(`property="og:image" content="${siteOrigin}/`))
  assert.ok(files['sitemap.xml'][1].includes(`<loc>${siteOrigin}/app</loc>`))
  assert.ok(files['robots.txt'][1].includes(`Sitemap: ${siteOrigin}/sitemap.xml`))
})

test('only production pages call the API host', (t) => {
  assert.equal(apiUrl('/api/room'), '/api/room')
  t.after(() => delete globalThis.location)
  for (const [origin, expected] of [
    [siteOrigin, apiOrigin + '/api/room'],
    ['https://wyklo.example.run.app', '/api/room'],
    ['http://127.0.0.1:4173', '/api/room'],
  ]) {
    globalThis.location = { origin }
    assert.equal(apiUrl('/api/room'), expected)
  }
})

test('the API host serves production pages and nobody else', async (t) => {
  const { send, seen } = await serve(t)
  const own = { origin: siteOrigin, 'sec-fetch-site': 'same-site' }
  for (const path of ['/api/prices', '/api/candles/SOL/15m']) {
    const reply = await send(apiOrigin, path, own)
    assert.equal(reply.status, 200, path)
    assert.equal(reply.headers['access-control-allow-origin'], siteOrigin)
    assert.equal(reply.headers['cross-origin-resource-policy'], 'same-site')
    assert.equal(reply.headers.vary, 'Origin')
  }
  const post = { method: 'POST', 'content-type': 'application/json' }
  assert.equal((await send(apiOrigin, '/api/room', { ...post, ...own })).status, 200)
  assert.deepEqual(seen, [[siteOrigin + '/api/room', 'same-origin']])

  const preflight = await send(apiOrigin, '/api/room', { method: 'OPTIONS', ...own })
  assert.equal(preflight.status, 204)
  assert.match(preflight.headers['access-control-allow-headers'], /Authorization, Content-Type/)

  for (const origin of [
    'https://example.org',
    'https://wyklo.com.example.org',
    apiOrigin,
    'null',
    undefined,
  ])
    for (const method of ['GET', 'POST', 'OPTIONS']) {
      const headers = origin ? { origin } : {}
      const reply = await send(apiOrigin, '/api/room', { ...post, method, ...headers })
      assert.equal(reply.status, 403)
      assert.equal(reply.headers['access-control-allow-origin'], undefined)
    }
  // A refusal is readable, so the page can report it and wait as asked.
  const trade = await send(apiOrigin, '/api/trade', { ...post, ...own })
  assert.equal(trade.status, 403)
  assert.equal(trade.headers['access-control-allow-origin'], siteOrigin)
  for (const path of ['/', '/app']) assert.equal((await send(apiOrigin, path, own)).status, 404)
  assert.equal((await send(apiOrigin, '/healthz')).status, 200)
  assert.equal(seen.length, 1)
})

test('production pages preload history from the API host and other addresses keep one origin', async (t) => {
  const { send } = await serve(t)
  const preview = 'https://wyklo.example.run.app'
  for (const [origin, href] of [
    [siteOrigin, apiOrigin + '/api/candles/BTC/15m'],
    [preview, '/api/candles/BTC/15m'],
  ]) {
    const { body, headers } = await send(origin, '/app')
    assert.ok(body.includes(`href="${href}"`))
    assert.ok(headers['content-security-policy'].includes(`connect-src 'self' ${apiOrigin} `))
    assert.equal(headers['access-control-allow-origin'], undefined)
  }
  // Once the server holds the first chart, the page brings it along instead.
  await send(preview, '/api/candles/BTC/15m')
  const { body } = await send(siteOrigin, '/app')
  assert.doesNotMatch(body, /preload/)
  const [, chart] = /<script type="application\/json" id="firstChart">(.+?)<\/script>/.exec(body)
  assert.equal(JSON.parse(chart).bars.length, 400)
  assert.ok((await send(siteOrigin, '/')).body.includes(chart))
  // Past due, the app still opens on it and asks for a newer one early.
  const { now } = Date
  t.mock.method(Date, 'now', () => now() + 10 * 60_000)
  const late = (await send(siteOrigin, '/app')).body
  assert.match(late, /id="firstChart"/)
  assert.ok(late.includes(`href="${apiOrigin}/api/candles/BTC/15m"`))
  Date.now.mock.restore()
  // Pages never gain cross-origin access through the site host itself.
  const foreign = { origin: siteOrigin, 'sec-fetch-site': 'cross-site' }
  assert.equal((await send(preview, '/api/candles/BTC/15m', foreign)).status, 403)
})
