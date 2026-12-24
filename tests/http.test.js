import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { createAppServer } from '../server/http.ts'
import { paperRooms } from '../server/room-access.ts'
import { database } from './db.mjs'

const html = '<!doctype html><html><head></head><body>' + 'x'.repeat(2048) + '</body></html>'
const paper = html.replace('<head>', '<head><meta name="wyklo-paper-only" content="true">')
globalThis.__FILES__ = { 'index.html': ['text/html', '<h1>Wyklo</h1>'], 'app.html': ['text/html', html] }
const { default: worker } = await import('../worker/index.ts')
delete globalThis.__FILES__

async function serve(t, app = worker, options, env = { DB: database() }) {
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

test('the preview serves protected compressed static assets without caching API replies', async (t) => {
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
  const room = JSON.stringify({
    op: 'create',
    secret: crypto.randomUUID(),
    name: 'Test',
    symbol: 'SOL',
    frame: '15m',
  })
  const reply = await post(base + '/api/room', room, { origin: base })
  assert.equal(reply.status, 200)
  assert.equal(reply.headers.get('cache-control'), 'no-store')
  assert.equal(reply.headers.has('content-encoding'), false)
  assert.equal((await reply.json()).board.symbol, 'SOL')
  assert.equal((await post(base + '/api/trade', '{}')).status, 403)
})

test('both APIs reject foreign origins, malformed JSON and oversized chunked UTF-8', async (t) => {
  const base = await serve(t, worker, { liveTrading: true })
  assert.equal(await (await fetch(base + '/app')).text(), html)
  for (const path of ['/api/room', '/api/trade']) {
    const url = base + path
    assert.equal((await post(url, '{}', { origin: 'https://example.org' })).status, 403)
    assert.equal((await post(url, '{}', { 'sec-fetch-site': 'same-site' })).status, 403)
    assert.equal((await post(url, '{}', { 'content-type': 'application/jsonp' })).status, 415)
    assert.equal((await post(url, '{')).status, 400)
    assert.equal((await post(url, '[]')).status, 400)
    assert.equal((await post(url, 'x'.repeat(64001))).status, 413)
    async function* streamed() {
      yield '{"value":"'
      yield 'é'.repeat(32000)
      yield '"}'
    }
    assert.equal((await post(url, streamed())).status, 413)
  }
})

test('live requests require opt-in and internal errors and sensitive request metadata stay private', async (t) => {
  const calls = []
  const base = await serve(
    t,
    {
      async fetch(request) {
        calls.push({
          url: request.url,
          auth: request.headers.get('authorization'),
          cookie: request.headers.get('cookie'),
        })
        throw Error('internal diagnostic')
      },
    },
    { liveTrading: true },
  )
  for (const path of ['/api/room', '/api/trade']) {
    const response = await post(base + path + '?discard', '{}', {
      authorization: 'Bearer fixture',
      cookie: 'fixture',
    })
    assert.equal(response.status, 503)
    assert.equal(await response.text(), '')
  }
  assert.deepEqual(calls, [
    { url: base + '/api/room', auth: null, cookie: null },
    { url: base + '/api/trade', auth: 'Bearer fixture', cookie: null },
  ])
})

test('the Node adapter ignores forwarded identities and accepts only the configured edge header', async (t) => {
  const app = {
    async fetch(req) {
      return new Response(req.headers.get('cf-connecting-ip'))
    },
  }
  const plain = await serve(t, app)
  const edge = await serve(t, app, { trustedEdge: true })
  const headers = {
    'cf-connecting-ip': '192.0.2.1',
    'x-forwarded-for': '192.0.2.2',
    'x-wyklo-client-ip': '192.0.2.3',
  }
  assert.equal(await (await post(plain + '/api/room', '{}', headers)).text(), '127.0.0.1')
  assert.equal(await (await post(edge + '/api/room', '{}', headers)).text(), '192.0.2.3')
  assert.equal((await post(edge + '/api/room', '{}', { 'x-wyklo-client-ip': 'invalid' })).status, 400)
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
      if (pending.length >= 24) return new Response('unexpected dispatch')
      const work = Promise.withResolvers()
      pending.push(work)
      if (pending.length === 24) full.resolve()
      return work.promise
    },
  }
  const base = await serve(t, app, {}, { rooms: assert.fail })
  const send = () => post(base + '/api/room', '{}', { origin: base })
  const batch = () => Array.from({ length: 24 }, send)
  const first = batch()
  await Promise.race([full.promise, ...first])
  assert.equal(pending.length, 24)
  const busy = await send()
  assert.equal(busy.status, 429)
  assert.equal(busy.headers.get('retry-after'), '1')
  assert.equal(busy.headers.get('cache-control'), 'no-store')
  assert.equal(pending.length, 24)
  assert.equal(await (await fetch(base + '/app')).text(), 'chart')
  assert.equal(await (await fetch(base + '/healthz')).text(), 'ok')
  assert.equal((await post(base + '/app', '{}')).status, 405)
  pending.forEach((task, i) => (i % 2 ? task.reject(Error()) : task.resolve(new Response('ok'))))
  const results = await Promise.all(first)
  assert.equal(results.filter((r) => r.status === 503).length, 12)
  assert.equal(results.filter((r) => r.status === 200).length, 12)
  // A second full batch must fit even if the previous one had failed calls.
  pending.length = 0
  full = Promise.withResolvers()
  const second = batch()
  await Promise.race([full.promise, ...second])
  pending.forEach((task) => task.resolve(new Response('ok')))
  assert.equal(pending.length, 24)
  assert.ok((await Promise.all(second)).every((r) => r.status === 200))
})

test('public charts reject unauthorized room and trade calls before storage', async (t) => {
  const calls = []
  let opens = 0
  const hostCode = randomBytes(32).toString('base64url')
  const digest = createHash('sha256').update(hostCode).digest('base64url')
  const env = paperRooms(randomBytes(32).toString('base64url'), [digest], async () => {
    opens++
    return {
      async store(body, client) {
        calls.push([body.op, client])
        return { room: crypto.randomUUID() }
      },
      async close() {},
    }
  })
  const server = createAppServer(worker, env, { liveTrading: true })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const page = await (await fetch(base + '/app')).text()
  assert.equal(page, paper.replace('</head>', '<meta name="wyklo-locked-rooms" content="true"></head>'))
  assert.ok(!page.includes(hostCode) && !page.includes(digest))
  assert.equal((await post(base + '/api/trade', '{}')).status, 403)
  assert.equal((await worker.fetch(new Request(base + '/api/trade'), env, {})).status, 403)
  const url = base + '/api/room'
  const create = { op: 'create', secret: crypto.randomUUID() }
  const data = JSON.stringify({ ...create, hostCode })
  assert.equal((await post(url, data)).status, 403)
  assert.equal((await post(url, data, { origin: 'https://elsewhere.invalid' })).status, 403)
  assert.equal((await post(url, JSON.stringify(create), { origin: base })).status, 403)
  assert.equal((await post(url, '{"op":"invalid"}', { origin: base })).status, 403)
  assert.equal(calls.length, 0)
  assert.equal(opens, 0)
  assert.equal(
    (
      await post(url, data, {
        origin: base,
        'cf-connecting-ip': '192.0.2.1',
        'x-forwarded-for': '192.0.2.2',
        'x-wyklo-client-ip': '192.0.2.3',
      })
    ).status,
    200,
  )
  assert.equal(calls.length, 1)
  assert.equal(opens, 1)
  assert.equal(calls[0][0], 'create')
  assert.match(calls[0][1], /^[a-f0-9]{32}$/)

  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const responses = await Promise.all(
    Array.from({ length: 200 }, () => post(url, JSON.stringify(create), { origin: base })),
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
