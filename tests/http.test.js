import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { createAppServer } from '../server/http.ts'
import { paperRooms } from '../server/room-access.ts'
import { demoMarket } from './demo-market.mjs'

const html = '<!doctype html><html><head></head><body>' + 'x'.repeat(2048) + '</body></html>'
const paper = html.replace('<head>', '<head><meta name="wyklo-paper-only" content="true">')
globalThis.__FILES__ = { 'index.html': ['text/html', '<h1>Wyklo</h1>'], 'app.html': ['text/html', html] }
const { default: worker } = await import('../worker/index.ts')
delete globalThis.__FILES__
// A server that takes real orders. Nothing here may reach its order book.
const trading = { claims: { claim: assert.fail }, barred: () => false }

async function serve(t, app = worker, options, env = {}) {
  const server = createAppServer(app, env, options)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return 'http://127.0.0.1:' + server.address().port
}
function post(url, data, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: data,
    duplex: 'half',
  })
}

test('health checks bypass app work and the adapter drains nested receipt writes', async (t) => {
  const steps = []
  const base = await serve(t, {
    async fetch(request, env, ctx) {
      steps.push('request')
      ctx.waitUntil(
        new Promise((resolve) =>
          setImmediate(() => {
            ctx.waitUntil(
              new Promise((finish) =>
                setImmediate(() => {
                  steps.push('receipt')
                  finish()
                }),
              ),
            )
            resolve()
          }),
        ),
      )
      return new Response('ok')
    },
  })
  assert.equal((await fetch(base + '/healthz')).status, 200)
  assert.deepEqual(steps, [])
  assert.equal((await fetch(base)).status, 200)
  assert.deepEqual(steps, ['request', 'receipt'])
})

test('the preview serves protected compressed static assets and has no rooms or orders', async (t) => {
  const base = await serve(t)
  assert.equal(await (await fetch(base)).text(), '<h1>Wyklo</h1>')
  const page = await fetch(base + '/app')
  assert.equal(page.headers.get('content-encoding'), 'gzip')
  assert.equal(page.headers.get('vary'), 'Accept-Encoding')
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff')
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.match(
    page.headers.get('content-security-policy'),
    /script-src 'self' https:\/\/static\.cloudflareinsights\.com;/,
  )
  assert.equal(await page.text(), paper)
  for (const [accepted, zipped] of [
    ['gzip;q=0', false],
    ['br, GZIP ; Q = 0.5', true],
    ['gzip;q=invalid', false],
    ['gzip' + ' '.repeat(8000) + 'x', false],
  ]) {
    const reply = await fetch(base + '/app.html', { headers: { 'accept-encoding': accepted } })
    assert.equal(reply.headers.get('content-encoding'), zipped ? 'gzip' : null, accepted.slice(0, 30))
    assert.equal(await reply.text(), paper)
  }
  for (const path of ['/api/room', '/api/trade']) {
    const reply = await post(base + path, '{}', { origin: base })
    assert.equal(reply.status, 403)
    assert.equal(reply.headers.get('cache-control'), 'no-store')
  }
})

test('both APIs reject foreign origins, malformed JSON and oversized chunked UTF-8', async (t) => {
  const live = await serve(t, worker, {}, { trading })
  assert.equal(await (await fetch(live + '/app')).text(), html)
  const paperOnly = await serve(t, worker, {}, { rooms: assert.fail })
  for (const [base, path] of [
    [paperOnly, '/api/room'],
    [live, '/api/trade'],
  ]) {
    const url = base + path
    const send = (data, headers) => post(url, data, { origin: base, ...headers })
    assert.equal((await send('{}', { origin: 'https://example.org' })).status, 403)
    assert.equal((await send('{}', { 'sec-fetch-site': 'same-site' })).status, 403)
    assert.equal((await send('{}', { 'content-type': 'application/jsonp' })).status, 415)
    assert.equal((await send('{')).status, 400)
    assert.equal((await send('[]')).status, 400)
    assert.equal((await send('x'.repeat(64001))).status, 413)
    async function* streamed() {
      yield '{"value":"'
      yield 'é'.repeat(32000)
      yield '"}'
    }
    assert.equal((await send(streamed())).status, 413)
  }
})

test('internal errors, client addresses and sensitive headers stay private', async (t) => {
  const calls = []
  const app = {
    async fetch(request) {
      const { 'content-length': _, ...headers } = Object.fromEntries(request.headers)
      calls.push({ path: new URL(request.url).pathname, headers })
      throw Error('internal diagnostic')
    },
  }
  const live = await serve(t, app, {}, { trading })
  const paperOnly = await serve(t, app, {}, { rooms: assert.fail })
  for (const [base, path] of [
    [paperOnly, '/api/room'],
    [live, '/api/trade'],
  ]) {
    const response = await post(base + path + '?discard', '{}', {
      origin: base,
      authorization: 'Bearer fixture',
      cookie: 'fixture',
      'cf-connecting-ip': '192.0.2.1',
      'x-forwarded-for': '192.0.2.2',
    })
    assert.equal(response.status, 503)
    assert.equal(await response.text(), '')
  }
  const shared = { 'content-type': 'application/json' }
  assert.deepEqual(calls, [
    { path: '/api/room', headers: { ...shared, origin: paperOnly } },
    { path: '/api/trade', headers: { ...shared, origin: live } },
  ])
})

test('Paper meters static downloads after compression without blocking rooms or health', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const asset = Buffer.alloc(1024 * 1024)
  const base = await serve(
    t,
    {
      async fetch(request) {
        if (request.method === 'POST') return new Response('sync')
        return new Response(asset, { headers: { 'cache-control': 'public' } })
      },
    },
    {},
    { rooms: assert.fail },
  )
  async function load(encoding = 'identity', method = 'GET') {
    const response = await fetch(base + '/asset.js', {
      method,
      headers: { 'accept-encoding': encoding },
    })
    await response.arrayBuffer()
    return response
  }
  assert.equal((await load('identity', 'HEAD')).status, 200)
  for (let i = 0; i < 8; i++) assert.equal((await load()).status, 200)
  const limited = await load()
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('cache-control'), 'no-store')
  assert.equal(limited.headers.get('retry-after'), '1')
  assert.equal((await fetch(base + '/healthz')).status, 200)
  assert.equal((await post(base + '/api/room', '{}', { origin: base })).status, 200)
  now += 250
  assert.equal((await load()).status, 200)
  assert.equal((await load()).status, 429)
  now += 10
  for (let i = 0; i < 10; i++) assert.equal((await load('gzip')).status, 200)
})

test('busy Paper rooms leave chart capacity and release slots after success and failure', async (t) => {
  let full = Promise.withResolvers()
  const pending = []
  const app = {
    async fetch(request) {
      if (request.method === 'GET') return new Response('chart')
      await request.text()
      if (pending.length >= 64) return new Response('unexpected dispatch')
      const work = Promise.withResolvers()
      pending.push(work)
      if (pending.length === 64) full.resolve()
      return work.promise
    },
  }
  const base = await serve(t, app, {}, { rooms: assert.fail })
  const send = () => post(base + '/api/room', '{}', { origin: base })
  const batch = () => Array.from({ length: 64 }, send)
  const first = batch()
  await Promise.race([full.promise, ...first])
  assert.equal(pending.length, 64)
  const busy = await send()
  assert.equal(busy.status, 429)
  assert.equal(busy.headers.get('retry-after'), '1')
  assert.equal(busy.headers.get('cache-control'), 'no-store')
  assert.equal(pending.length, 64)
  assert.equal(await (await fetch(base + '/app')).text(), 'chart')
  assert.equal(await (await fetch(base + '/healthz')).text(), 'ok')
  assert.equal((await post(base + '/app', '{}')).status, 405)
  pending.forEach((task, i) => (i % 2 ? task.reject(Error()) : task.resolve(new Response('ok'))))
  const results = await Promise.all(first)
  assert.equal(results.filter((r) => r.status === 503).length, 32)
  assert.equal(results.filter((r) => r.status === 200).length, 32)
  // A second full batch must fit even if the previous one had failed calls.
  pending.length = 0
  full = Promise.withResolvers()
  const second = batch()
  await Promise.race([full.promise, ...second])
  pending.forEach((task) => task.resolve(new Response('ok')))
  assert.equal(pending.length, 64)
  assert.ok((await Promise.all(second)).every((r) => r.status === 200))
})

test('public charts reject unauthorized room and trade calls before storage', async (t) => {
  const calls = []
  let opens = 0
  const env = paperRooms(randomBytes(32).toString('base64url'), async () => {
    opens++
    return {
      async store(body, network) {
        calls.push([body.op, network])
        return { room: crypto.randomUUID() }
      },
      async close() {},
    }
  })
  const server = createAppServer(worker, env, { network: 'local' })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const page = await (await fetch(base + '/app')).text()
  assert.equal(page, paper.replace('</head>', '<meta name="wyklo-locked-rooms" content="true"></head>'))
  assert.equal((await post(base + '/api/trade', '{}')).status, 403)
  assert.equal((await worker.fetch(new Request(base + '/api/trade'), env, {})).status, 403)
  const url = base + '/api/room'
  const create = { op: 'create', secret: crypto.randomUUID() }
  const data = JSON.stringify(create)
  const unsigned = JSON.stringify({ ...create, op: 'join', room: crypto.randomUUID() })
  assert.equal((await post(url, data)).status, 403)
  assert.equal((await post(url, data, { origin: 'https://elsewhere.invalid' })).status, 403)
  assert.equal((await post(url, unsigned, { origin: base })).status, 403)
  assert.equal((await post(url, '{"op":"invalid"}', { origin: base })).status, 403)
  assert.equal(calls.length, 0)
  assert.equal(opens, 0)
  const created = await post(url, data, { origin: base })
  assert.equal(created.status, 200)
  assert.equal(created.headers.get('cache-control'), 'no-store')
  assert.equal(created.headers.has('content-encoding'), false)
  assert.equal(calls.length, 1)
  assert.equal(opens, 1)
  assert.deepEqual(calls, [['create', 'local']])

  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const responses = await Promise.all(
    Array.from({ length: 600 }, () => post(url, unsigned, { origin: base })),
  )
  assert.ok(
    responses.every(
      (r) => r.status === 403 || (r.status === 429 && r.headers.get('retry-after') === '1'),
    ),
  )
  assert.ok(responses.some((r) => r.status === 429))
  assert.equal(calls.length, 1)
  assert.equal((await fetch(base + '/app')).status, 200)
})

test('one server can host rooms and take orders, and one network cannot use up either', async (t) => {
  const edgeKey = 'k'.repeat(43)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const base = await serve(t, worker, { edgeKey }, { rooms: async () => ({}), trading })
  const from = (address) => ({ 'x-wyklo-edge': edgeKey, 'cf-connecting-ip': address, origin: base })
  const page = await (await fetch(base + '/app', { headers: from('192.0.2.1') })).text()
  assert.match(page, /wyklo-locked-rooms/)
  assert.doesNotMatch(page, /wyklo-paper-only/)
  // An empty order is refused before anything is claimed.
  const send = async (address, path = '/api/trade') =>
    (await post(base + path, '{}', from(address))).status
  const replies = await Promise.all(Array.from({ length: 80 }, () => send('192.0.2.1')))
  assert.equal(replies.filter((status) => status === 400).length, 60)
  assert.equal(replies.filter((status) => status === 429).length, 20)
  assert.equal(await send('192.0.2.2'), 400)
  // Cloudflare says which country an order comes from, and stocks follow it.
  const closed = async (country) => {
    const headers = { ...from('192.0.2.3'), ...(country && { 'cf-ipcountry': country }) }
    return (await post(base + '/api/trade', JSON.stringify({ op: 'closed' }), headers)).json()
  }
  assert.deepEqual(await closed('CH'), [])
  assert.ok((await closed('US')).includes('NVDA'))
  assert.deepEqual(await closed(), await closed('US'))
  assert.equal(await send('192.0.2.1', '/api/room'), 200)
})

test('other sites can embed link previews but not pages', async (t) => {
  const base = await serve(t, {
    async fetch(request) {
      const type = request.url.endsWith('.jpg') ? 'image/jpeg' : 'text/html'
      return new Response('x', { headers: { 'content-type': type } })
    },
  })
  for (const [path, policy] of [
    ['/wyklo-home.jpg', 'cross-origin'],
    ['/', 'same-origin'],
  ])
    assert.equal((await fetch(base + path)).headers.get('cross-origin-resource-policy'), policy)
})

test('with an edge key, only requests that came through Cloudflare are answered', async (t) => {
  const edgeKey = 'k'.repeat(43)
  const server = createAppServer({ fetch: () => new Response('app') }, {}, { edgeKey })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const get = async (path, headers) =>
    (await fetch('http://127.0.0.1:' + server.address().port + path, { headers })).status
  assert.equal(await get('/app'), 403)
  assert.equal(await get('/api/prices', { 'x-wyklo-edge': 'k'.repeat(42) }), 403)
  assert.equal(await get('/app', { 'x-wyklo-edge': edgeKey }), 200)
  assert.equal(await get('/healthz'), 200)
})

test('behind Cloudflare, one network cannot take every price stream or room request', async (t) => {
  const edgeKey = 'k'.repeat(43)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const app = { fetch: async () => new Response('ok') }
  const market = demoMarket()
  const base = await serve(t, app, { edgeKey, market }, { rooms: assert.fail })
  const aborted = new AbortController()
  t.after(() => aborted.abort())
  const from = (address) => ({ 'x-wyklo-edge': edgeKey, 'cf-connecting-ip': address, origin: base })
  async function statuses(count, send) {
    const replies = await Promise.all(Array.from({ length: count }, (_, i) => send(i)))
    return replies.filter((r) => r.status === 200).length
  }
  const watch = (address) =>
    fetch(base + '/api/prices', { headers: from(address), signal: aborted.signal })
  // Addresses in one IPv6 range count together, however they are split up.
  // Everyone past the limit still gets the current prices, up to a point.
  const crowd = (i) => watch(`2001:db8:1:2${(i % 90) + 10}:${i}::1`)
  assert.equal(await statuses(70, crowd), 70)
  assert.equal(market.prices.viewers, 60)
  assert.equal(await statuses(120, crowd), 110)
  assert.equal((await watch('2001:db8:1:3300::1')).status, 200)
  assert.equal(market.prices.viewers, 61)
  assert.equal((await watch('192.0.2.1')).status, 200)
  const room = (address) => post(base + '/api/room', '{}', from(address))
  let allowed = 0
  for (let i = 0; i < 10; i++) allowed += await statuses(20, () => room('192.0.2.1'))
  assert.equal(allowed, 142)
  assert.equal((await room('192.0.2.2')).status, 200)
})

test('one network cannot use up page loads or downloads for everyone else', async (t) => {
  const edgeKey = 'k'.repeat(43)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const body = Buffer.alloc(256 * 1024)
  const app = {
    fetch: async ({ url }) =>
      url.endsWith('.js') ? new Response(null, { status: 404 }) : new Response(body),
  }
  const base = await serve(t, app, { edgeKey }, { rooms: assert.fail })
  async function load(path, address) {
    const headers = {
      'x-wyklo-edge': edgeKey,
      'cf-connecting-ip': address,
      'accept-encoding': 'identity',
    }
    const response = await fetch(base + path, { headers })
    await response.arrayBuffer()
    return response.status
  }
  async function count(times, wanted, path, address) {
    let seen = 0
    for (let i = 0; i < times; i++) seen += (await load(path, address)) === wanted
    return seen
  }
  assert.equal(await count(360, 404, '/none.js', '192.0.2.1'), 300)
  assert.equal(await load('/app', '192.0.2.2'), 200)
  now += 60_000
  assert.equal(await count(20, 200, '/app', '192.0.2.1'), 8)
  assert.equal(await load('/app', '192.0.2.2'), 200)
  now += 250
  assert.equal(await load('/app', '192.0.2.1'), 200)
})
