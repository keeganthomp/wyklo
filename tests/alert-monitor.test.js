import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import { generateVAPIDKeys, setVapidDetails } from 'web-push'
import { assets, symbols, usdc } from '../src/market/assets.ts'
import { poolReply } from './pools.js'
import { alertMonitor, deliver, monitorServer } from '../server/alert-monitor.ts'

const heliusKey = 'secret'
const rpc = 'https://mainnet.helius-rpc.com/'
const price = () => ({ id: randomUUID(), s: 'SOL', target: 100, above: true, waiting: false })
const sale = (amount = '123456789') => ({ ...price(), amount })
const candidate = (...rules) => ({ device: randomBytes(32).toString('hex'), rules })
const mark = 101.25
const mint = assets.SOL.mint

function setup(t, devices) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const pause = async (ms) => t.mock.timers.tick(ms)
  const responses = {
    rpc: (request) => poolReply(request, { SOL: mark }),
    quote: { inputMint: mint, outputMint: usdc, outAmount: '12000000' },
  }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname, searchParams } = new URL(url)
    calls.push({ url, options, time: Date.now() })
    if (url.startsWith(rpc)) return Response.json(responses.rpc(JSON.parse(options.body)))
    if (pathname === '/swap/v2/order') {
      return Response.json({ inAmount: searchParams.get('amount'), ...responses.quote })
    }
    return new Response(null, { status: 201 })
  })
  const observed = []
  const store = {
    due: async (limit) => devices.slice(0, limit),
    record: async (device, refs) => {
      observed.push({ device, refs })
      return []
    },
    delivered: t.mock.fn(),
  }
  return { calls, responses, store, observed, run: alertMonitor(store, heliusKey, pause) }
}

test('one read of prices and one anonymous fixed-size quote serve multiple devices', async (t) => {
  const a = price()
  const b = sale()
  const c = { ...sale(), target: 5, above: false }
  const { calls: all, observed, run } = setup(t, [candidate(a, b), candidate(c)])
  const start = Date.now()
  const result = await run()
  assert.equal(result.checked, 2)
  // One read of the pools and one of the share counts, then the quote.
  const calls = all.slice(1)
  assert.equal(calls.length, 2)
  for (const { options } of all.slice(0, 2))
    assert.equal(JSON.parse(options.body).method, 'getMultipleAccounts')
  assert.equal(
    calls[1].url,
    'https://api.jup.ag/swap/v2/order?inputMint=' +
      mint +
      '&outputMint=' +
      usdc +
      '&amount=' +
      b.amount +
      '&excludeRouters=jupiterz',
  )
  const { value, ...times } = observed[0].refs.get(a.id)
  assert.equal(value.toFixed(6), '101.250000')
  assert.deepEqual(times, { observedAt: start, validUntil: start + 15000 })
  assert.deepEqual(observed[0].refs.get(b.id), {
    value: 12,
    observedAt: calls[1].time,
    validUntil: calls[1].time + 8000,
  })
  assert.deepEqual(observed[0].refs.get(b.id), observed[1].refs.get(c.id))
})

test('stale or inconsistent data never substitutes a chart price for a missing exit quote', async (t) => {
  const a = price()
  const b = sale()
  const { responses, observed, run } = setup(t, [candidate(a, b)])
  const pools = responses.rpc
  for (const broken of [
    ({ id }) => ({ jsonrpc: '2.0', id, error: { code: -32005, message: 'Node is behind' } }),
    ({ id }) => ({
      jsonrpc: '2.0',
      id,
      result: { context: { slot: 500 }, value: Array(symbols.length).fill(null) },
    }),
  ]) {
    responses.rpc = broken
    assert.equal((await run()).unavailable, 2)
    assert.equal(observed.at(-1).refs.size, 0)
  }
  responses.rpc = pools
  const good = responses.quote
  for (const mismatch of [
    { inAmount: '9' },
    { outputMint: mint },
    { expireAt: '2001-01-01T00:00:00Z' },
    { errorCode: 1 },
  ]) {
    responses.quote = { ...good, ...mismatch }
    assert.equal((await run()).unavailable, 1)
    assert.deepEqual([...observed.at(-1).refs.keys()], [a.id])
  }
})

test('max-size devices rotate in due order with bounded requests and no partial updates', async (t) => {
  const devices = Array.from({ length: 12 }, (_, i) =>
    candidate(...[1, 2, 3].map((n) => sale(String(i * 3 + n)))),
  )
  const { run, calls, observed } = setup(t, devices)
  for (let i = 0; i < 4; i++) {
    const result = await run()
    assert.equal(result.checked, 3)
    assert.equal(result.deferred, 9)
    assert.equal(result.unavailable, 0)
    devices.push(...devices.splice(0, 3))
    t.mock.timers.tick(60000)
  }
  const upstream = calls.filter(({ url }) => !url.startsWith(rpc))
  assert.equal(upstream.length, 36)
  assert.ok(upstream.every(({ time }, i) => !i || time - upstream[i - 1].time >= 2000))
  assert.deepEqual(
    observed.map((o) => o.device.device),
    devices.map((d) => d.device),
  )
  assert.ok(observed.every((o) => o.refs.size === 3))
})

function delivery() {
  const keys = generateVAPIDKeys()
  setVapidDetails('mailto:alerts@example.invalid', keys.publicKey, keys.privateKey)
  const rule = sale()
  return {
    message: { id: rule.id, at: Date.now(), s: rule.s, sale: true },
    subscription: {
      endpoint: 'https://fcm.googleapis.com/fcm/send/' + 'x'.repeat(24),
      keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') },
    },
  }
}

test('push retries reuse one topic, never follow redirects and retire invalid subscriptions', async (t) => {
  const item = delivery()
  let status
  const post = t.mock.method(globalThis, 'fetch', async () => {
    if (!status) throw Error('offline')
    return new Response(null, { status })
  })
  for (const [code, result] of [
    [201, 'sent'],
    [301, 'failed'],
    [401, 'failed'],
    [404, 'gone'],
    [410, 'gone'],
    [429, 'retry'],
    [500, 'retry'],
    [0, 'retry'],
  ]) {
    status = code
    assert.equal(await deliver(item), result)
    const [url, init] = post.mock.calls.at(-1).arguments
    assert.equal(url, item.subscription.endpoint)
    assert.equal(init.redirect, 'manual')
    assert.equal(init.method, 'POST')
    assert.equal(init.headers.Topic, item.message.id.replaceAll('-', ''))
    assert.equal(Number(init.headers.TTL), 120)
    assert.equal(init.headers['Content-Encoding'], 'aes128gcm')
    assert.ok(init.headers.Authorization)
    assert.ok(!Buffer.from(init.body).includes(item.message.id))
  }
  const count = post.mock.callCount()
  item.message.at -= 301000
  assert.equal(await deliver(item), 'failed')
  item.subscription.endpoint = 'https://example.invalid/'
  assert.equal(await deliver(item), 'gone')
  assert.equal(post.mock.callCount(), count)
})

test('a pending notification keeps the original event and needs no new market data', async (t) => {
  const { store, calls, run } = setup(t, [candidate()])
  const item = delivery()
  store.record = async () => [item]
  assert.equal((await run()).sent, 1)
  assert.deepEqual(store.delivered.mock.calls[0].arguments, [item, 'sent'])
  assert.deepEqual(
    calls.map((c) => c.url),
    [item.subscription.endpoint],
  )
})

test('the scheduler endpoint accepts only an empty POST and limits repeats', async (t) => {
  const start = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const tick = t.mock.fn(async () => {
    start.resolve()
    return finish.promise
  })
  const info = t.mock.method(console, 'info', () => {})
  const server = monitorServer(tick)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port + '/tick'
  const send = async (path = '', body) => (await fetch(url + path, { method: 'POST', body })).status
  assert.equal((await fetch(url)).status, 404)
  assert.equal(await send('?extra=1'), 404)
  assert.equal(await send('', '{}'), 400)
  const first = send()
  await start.promise
  assert.equal(await send(), 429)
  finish.resolve({ checked: 1 })
  assert.equal(await first, 204)
  assert.equal(await send(), 429)
  assert.equal(tick.mock.callCount(), 1)
  assert.equal(info.mock.callCount(), 1)
})

const emulator = process.env.FIRESTORE_EMULATOR_HOST
test(
  'two monitor replicas send one grouped push for 25 hits and retry it without repricing',
  { skip: !emulator },
  async (t) => {
    const port = /^(?:127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})$/.exec(emulator)?.[1]
    assert.ok(port && Number(port) <= 65535, 'Use a disposable loopback Firestore emulator')
    const { Firestore } = await import('@google-cloud/firestore')
    const { alertStore } = await import('../server/alert-store.ts')
    const projectId = 'demo-alert-' + randomBytes(6).toString('hex')
    const db = new Firestore({ projectId })
    const replica = new Firestore({ projectId })
    t.after(() => Promise.all([db.terminate(), replica.terminate()]))
    const store = alertStore(db)
    const { subscription } = delivery()
    const { device, rules } = candidate(
      price(),
      { ...sale(), target: 10 },
      ...Array.from({ length: 23 }, price),
    )
    const request = { op: 'sync', revision: 1, rules, subscription }
    await store.sync(device, request)
    const messages = []
    const mock = t.mock.method(globalThis, 'fetch', async (url, init) => {
      if (url.startsWith(rpc)) return Response.json(poolReply(JSON.parse(init.body), { SOL: mark }))
      if (url === subscription.endpoint) {
        const topic = init.headers.Topic
        const fail = !messages.length
        messages.push(topic)
        return new Response(null, { status: fail ? 503 : 201 })
      }
      return Response.json({
        inputMint: mint,
        outputMint: usdc,
        inAmount: rules[1].amount,
        outAmount: '12000000',
      })
    })
    async function pause() {}
    const run = alertMonitor(store, heliusKey, pause)
    await Promise.all([run(), alertMonitor(alertStore(replica), heliusKey, pause)()])
    const { events } = await store.sync(device, request)
    assert.deepEqual(
      events.map((e) => Number(e.value.toFixed(6))),
      [101.25, 12, ...Array(23).fill(101.25)],
    )
    assert.equal(messages.length, 1)
    assert.ok(rules.every((r) => r.id.replaceAll('-', '') !== messages[0]))
    await db.collection('alertDevices').doc(device).update({ nextCheck: 0 })
    const count = mock.mock.callCount()
    assert.equal((await run()).sent, 1)
    assert.equal(mock.mock.callCount(), count + 1)
    assert.deepEqual(messages, [messages[0], messages[0]])
    assert.deepEqual((await store.sync(device, request)).events, events)
    assert.deepEqual(await store.due(12), [])
    await store.remove(device)
  },
)
