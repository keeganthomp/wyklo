import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import { generateVAPIDKeys, setVapidDetails } from 'web-push'
import { assets, symbols, usdc } from '../src/market/assets.ts'
import { connect, withFirestore } from './firestore.mjs'
import { poolReply } from './pools.js'
import { alertStore } from '../server/alerts/store.ts'
import { alertMonitor, deliver, monitorServer } from '../server/alerts/monitor.ts'

const heliusKey = 'secret'
const rpc = 'https://mainnet.helius-rpc.com/'
const price = (props) => ({
  id: randomUUID(),
  s: 'SOL',
  target: 100,
  above: true,
  waiting: false,
  ...props,
})
const sale = (amount = '123456789') => price({ amount, target: 10 })
const browser = (...rules) => [
  randomBytes(32).toString('hex'),
  { rules, events: [], ready: [], pending: [] },
]
const mark = 101.25
const mint = assets.SOL.mint

function setup(t, ...browsers) {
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
  const recorded = []
  const store = {
    watched: async () => new Map(browsers),
    record: async (device, marks) => {
      recorded.push([device, ...marks.keys()])
      return []
    },
    delivered: t.mock.fn(),
    beat: t.mock.fn(),
  }
  return { calls, responses, store, recorded, run: alertMonitor(store, heliusKey, pause) }
}
const quotes = (calls) => calls.filter(({ url }) => url.startsWith('https://api.jup.ag/'))

test('one read of prices and one quote for each sale serve everyone, and only hits touch storage', async (t) => {
  const near = browser(price(), sale())
  const far = browser(price({ target: 1000 }), { ...sale(), target: 5000 })
  const { calls, recorded, store, run } = setup(t, near, far)
  const result = await run()
  assert.deepEqual(result, { browsers: 2, sales: 1, sent: 0, retry: 0, gone: 0, failed: 0 })
  // The pools, the share counts, then the one quote.
  assert.equal(calls.length, 3)
  const [{ url }] = quotes(calls)
  assert.equal(
    url,
    'https://api.jup.ag/swap/v2/order?inputMint=' +
      mint +
      '&outputMint=' +
      usdc +
      '&amount=123456789&excludeRouters=jupiterz',
  )
  assert.equal(recorded.length, 2)
  assert.ok(recorded.every(([device]) => device === near[0]))
  assert.ok(recorded[0].includes('SOL:'))
  assert.deepEqual(recorded[1], [near[0], 'SOL:123456789'])
  assert.equal(store.beat.mock.callCount(), 1)
})

test('nobody waiting costs nothing, and still shows that checks run', async (t) => {
  const { calls, store, run } = setup(t)
  await run()
  assert.equal(calls.length, 0)
  assert.equal(store.beat.mock.callCount(), 1)
})

test('missing or inconsistent prices fire nothing, and a failed check is never called healthy', async (t) => {
  const { responses, recorded, store, run } = setup(t, browser(price(), sale()))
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
    await assert.rejects(run(), /Prices unavailable/)
  }
  assert.equal(recorded.length, 0)
  assert.equal(store.beat.mock.callCount(), 0)
  responses.rpc = pools
  const good = responses.quote
  for (const mismatch of [
    { inAmount: '9' },
    { outputMint: mint },
    { expireAt: '2001-01-01T00:00:00Z' },
    { errorCode: 1 },
  ]) {
    responses.quote = { ...good, ...mismatch }
    recorded.length = 0
    await run()
    // Only the price alert. The market's price never stands in for a sale.
    assert.equal(recorded.length, 1)
  }
})

test('many sales take turns within the quote limit', async (t) => {
  const { run, calls } = setup(
    t,
    ...Array.from({ length: 5 }, (_, i) => browser(...[1, 2, 3].map((n) => sale(String(i * 3 + n))))),
  )
  const amounts = () => quotes(calls).map(({ url }) => new URL(url).searchParams.get('amount'))
  for (let i = 0; i < 3; i++) {
    await run()
    t.mock.timers.tick(60000)
  }
  const asked = quotes(calls)
  assert.equal(asked.length, 18)
  assert.equal(new Set(amounts().slice(0, 15)).size, 15)
  assert.ok(asked.every(({ time }, i) => !i || time - asked[i - 1].time >= 2000))
})

function delivery() {
  const keys = generateVAPIDKeys()
  setVapidDetails('mailto:alerts@example.invalid', keys.publicKey, keys.privateKey)
  return {
    message: { id: randomUUID(), at: Date.now(), s: 'SOL', above: true, target: 100 },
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

test('a notification still waiting is sent again without new prices', async (t) => {
  const waiting = browser()
  waiting[1].pending.push({ message: {}, ids: [], attempt: 1, triedAt: 0 })
  const { store, calls, run } = setup(t, waiting)
  const item = delivery()
  store.record = async () => [item]
  assert.equal((await run()).sent, 1)
  assert.deepEqual(store.delivered.mock.calls[0].arguments, [item, 'sent'])
  assert.deepEqual(
    calls.map((c) => c.url),
    [item.subscription.endpoint],
  )
})

test('the scheduler endpoint accepts only an empty POST and one check at a time', async (t) => {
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
  assert.equal(await send(), 204)
  assert.equal(tick.mock.callCount(), 2)
  assert.equal(info.mock.callCount(), 2)
})

test('two checks at once send one grouped push for 25 hits, then retry it', withFirestore, async (t) => {
  const projectId = 'demo-alert-' + randomBytes(6).toString('hex')
  const db = await connect(projectId)
  const replica = await connect(projectId)
  t.after(() => Promise.all([db.terminate(), replica.terminate()]))
  const store = alertStore(db)
  const { subscription } = delivery()
  const device = randomBytes(32).toString('hex')
  const rules = Array.from({ length: 25 }, (_, i) => price({ target: 100 - i }))
  const request = { op: 'sync', revision: 1, rules, subscription }
  await store.sync(device, request)
  const topics = []
  const fetched = t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.startsWith(rpc)) return Response.json(poolReply(JSON.parse(init.body), { SOL: mark }))
    topics.push(init.headers.Topic)
    return new Response(null, { status: topics.length > 1 ? 201 : 503 })
  })
  const run = alertMonitor(store, heliusKey)
  await Promise.all([run(), alertMonitor(alertStore(replica), heliusKey)()])
  const { events, checkedAt } = await store.sync(device, request)
  assert.equal(events.length, 25)
  assert.ok(checkedAt > 0 && checkedAt <= Date.now())
  assert.equal(topics.length, 1)
  // Let a minute pass for the notification that failed.
  const ref = db.doc('alertDevices/' + device)
  const { pending } = (await ref.get()).data()
  await ref.update({ pending: pending.map((entry) => ({ ...entry, triedAt: entry.triedAt - 60000 })) })
  const count = fetched.mock.callCount()
  assert.equal((await run()).sent, 1)
  assert.equal(fetched.mock.callCount(), count + 1)
  assert.deepEqual(topics, [topics[0], topics[0]])
  assert.equal((await run()).sent, 0)
  assert.deepEqual((await store.sync(device, request)).events, events)
})
