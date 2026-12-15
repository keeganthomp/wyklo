import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { createAppServer } from '../server/http.ts'
import { database } from './db.mjs'

const html = '<!doctype html><html><head></head><body>' + 'x'.repeat(2048) + '</body></html>'
const paper = html.replace('<head>', '<head><meta name="wyklo-paper-only" content="true">')
globalThis.__FILES__ = { 'index.html': ['text/html', '<h1>Wyklo</h1>'], 'app.html': ['text/html', html] }
const { default: worker } = await import('../worker/index.ts')
delete globalThis.__FILES__

async function serve(t, app = worker, options) {
  const server = createAppServer(app, { DB: database() }, options)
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
  assert.equal(await page.text(), paper)
  const plain = await fetch(base + '/app.html', { headers: { 'accept-encoding': 'gzip;q=0' } })
  assert.equal(plain.headers.has('content-encoding'), false)
  assert.equal(await plain.text(), paper)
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
  const plain = await serve(t, app),
    edge = await serve(t, app, { trustedEdge: true })
  const headers = {
    'cf-connecting-ip': '192.0.2.1',
    'x-forwarded-for': '192.0.2.2',
    'x-wyklo-client-ip': '192.0.2.3',
  }
  assert.equal(await (await post(plain + '/api/room', '{}', headers)).text(), '127.0.0.1')
  assert.equal(await (await post(edge + '/api/room', '{}', headers)).text(), '192.0.2.3')
  assert.equal((await post(edge + '/api/room', '{}', { 'x-wyklo-client-ip': 'invalid' })).status, 400)
})

test('the direct Firestore service is Paper only and shares admission behind Cloud Run', async (t) => {
  const calls = []
  const env = {
    async rooms(body, client) {
      calls.push([body.op, client])
      return { ok: true }
    },
  }
  const server = createAppServer(worker, env, { liveTrading: true })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  assert.equal(await (await fetch(base + '/app')).text(), paper)
  assert.equal((await post(base + '/api/trade', '{}')).status, 403)
  assert.equal((await worker.fetch(new Request(base + '/api/trade'), env, {})).status, 403)
  const url = base + '/api/room'
  const data = JSON.stringify({ op: 'create' })
  assert.equal((await post(url, data, { origin: 'https://elsewhere.invalid' })).status, 403)
  assert.equal((await post(url, '{"op":"invalid"}')).status, 400)
  assert.equal(
    (
      await post(url, data, {
        'cf-connecting-ip': '192.0.2.1',
        'x-forwarded-for': '192.0.2.2',
        'x-wyklo-client-ip': '192.0.2.3',
      })
    ).status,
    200,
  )
  assert.deepEqual(calls, [['create', 'shared']])
})
