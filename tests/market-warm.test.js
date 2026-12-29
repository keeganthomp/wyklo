import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Market, fresh, rememberBars, savedPath } from '../src/market/market.ts'

const time = 1800057600
const candle = (close) => [time, 10, 12, 9, close, 200]

function setup(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: time * 1000 })
  globalThis.document = { hidden: false }
  const connection = { saveData: false }
  Object.defineProperty(navigator, 'connection', { value: connection, configurable: true })
  t.after(() => {
    delete globalThis.document
    delete navigator.connection
  })
  const requests = []
  // Intentionally allow even an aborted fetch to resolve after its replacement.
  t.mock.method(globalThis, 'fetch', (url, { signal, priority }) => {
    const { promise, resolve } = Promise.withResolvers()
    const interval = url.split('/').at(-1)
    const send = (close) => resolve(Response.json({ updated: Date.now(), bars: [candle(close)] }))
    requests.push({ signal, priority, interval, send })
    return promise
  })
  const update = t.mock.fn()
  const tick = t.mock.fn()
  const market = new Market(update, tick)
  // Batches have tests of their own.
  t.mock.method(market, 'prepare', () => {})
  market.cache.set('SOL15m', { bars: [[time, 10, 12, 9, 11, 200]], updated: Date.now() })
  market.select('SOL', '15m')
  return { market, requests, update, tick, connection }
}

function disk(t) {
  const responses = new Map()
  const cache = {
    match: async (path) => responses.get(path)?.clone(),
    put: async (path, response) => responses.set(path, response),
  }
  globalThis.caches = { open: async () => cache }
  t.after(() => delete globalThis.caches)
  return { cache, responses }
}

test('a previously saved chart can paint while reloading without repricing anything', async (t) => {
  const { market, requests, tick } = setup(t)
  const { responses } = disk(t)
  await rememberBars('SOL', '15m', [[time, 10, 12, 9, 10, 200]])
  market.cache.clear()
  market.select('SOL', '15m')
  const pending = market.load('SOL', '15m')
  await new Promise(setImmediate)
  assert.equal(market.bars[0][4], 10)
  assert.equal(market.current.updated, 0)
  assert.deepEqual(market.quotes, {})
  assert.equal(tick.mock.callCount(), 0)
  assert.equal(requests.length, 1)
  requests[0].send(12)
  await pending
  assert.equal(market.bars[0][4], 12)
  assert.equal(market.current.updated, Date.now())
  assert.equal(fresh(market.quotes.SOL), undefined)
  assert.equal(tick.mock.callCount(), 0)
  assert.equal(responses.size, 1)
  assert.equal((await responses.values().next().value.json()).bars[0][4], 12)
})

test('selecting an in-flight warm request can still paint saved bars without a second fetch', async (t) => {
  const { market, requests, tick } = setup(t)
  disk(t)
  await rememberBars('SOL', '5m', [[time, 10, 12, 9, 10, 200]])
  const warming = market.warm('SOL', '5m', true)
  market.select('SOL', '5m')
  await new Promise(setImmediate)
  assert.equal(requests.length, 1)
  assert.equal(market.current.updated, 0)
  assert.equal(market.bars[0][4], 10)
  requests[0].send(12)
  await warming
  assert.equal(market.bars[0][4], 12)
  assert.equal(tick.mock.callCount(), 0)
})

test('restoring a pinned view can wait for complete history', async (t) => {
  const { market, requests } = setup(t)
  disk(t)
  await rememberBars('SOL', '5m', [[time, 10, 12, 9, 10, 200]])
  market.select('SOL', '5m', time)
  await new Promise(setImmediate)
  assert.deepEqual(market.bars, [])
  requests[0].send(12)
  await market.load('SOL', '5m')
  assert.equal(market.bars[0][4], 12)
})

test('a slow disk read cannot overwrite a network response, even on a rapid return', async (t) => {
  const { market, requests, tick } = setup(t)
  const { cache } = disk(t)
  const slow = Promise.withResolvers()
  cache.match = () => slow.promise
  market.select('SOL', '5m')
  requests[0].send(12)
  await market.load('SOL', '5m')
  market.select('SOL', '15m')
  market.select('SOL', '5m')
  slow.resolve(Response.json({ saved: Date.now(), bars: [[time, 1, 1, 1, 1, 0]] }))
  await new Promise(setImmediate)
  assert.equal(market.bars[0][4], 12)
  assert.equal(tick.mock.callCount(), 0)
})

test('saved history is bounded, isolated by symbol and interval, expires and fails open to the feed', async (t) => {
  const { market, requests } = setup(t)
  const { responses } = disk(t)
  const path = savedPath('BTC', '5m')
  const bars = Array.from({ length: 800 }, (_, i) => [time - 300 * (799 - i), 1, 2, 1, 2, 0])
  await rememberBars('BTC', '5m', bars)
  const kept = await responses.get(path).clone().json()
  assert.equal(kept.bars.length, 400)
  assert.deepEqual(kept.warmup, Array(250).fill(2))
  for (const data of [
    { saved: Date.now() - 3600000, bars: bars.slice(-1) },
    { saved: Date.now() + 1, bars: bars.slice(-1) },
    { saved: Date.now(), bars: [[time, 1, 2, 1, -1, 0]] },
    { saved: Date.now(), bars: bars.slice(0, 20) },
    { saved: Date.now(), bars },
    null,
  ]) {
    responses.set(path, Response.json(data))
    market.select('BTC', '5m')
    await new Promise(setImmediate)
    assert.deepEqual(market.bars, [])
    assert.equal(market.cache.has('BTC15m'), false)
  }
  globalThis.caches.open = async () => {
    throw Error('storage blocked')
  }
  market.select('SOL', '1h')
  requests.at(-1).send(11)
  await market.load('SOL', '1h')
  assert.equal(market.bars[0][4], 11)
})

test('toolbar dwell warms only the final intent and selection reuses its in-flight history', async (t) => {
  const { market, requests, update } = setup(t)
  market.warm('SOL', '1m')
  t.mock.timers.tick(89)
  market.cancelWarm()
  t.mock.timers.tick(100)
  market.warm('SOL', '5m')
  t.mock.timers.tick(70)
  market.warm('SOL', '1h')
  t.mock.timers.tick(89)
  assert.equal(requests.length, 0)
  t.mock.timers.tick(1)
  assert.equal(requests[0].interval, '1h')
  assert.equal(requests[0].priority, 'low')
  market.select('SOL', '1h')
  assert.equal(update.mock.callCount(), 2)
  const loading = market.load('SOL', '1h')
  assert.equal(loading, market.load('SOL', '1h', true))
  assert.equal(requests.length, 1)
  assert.equal(requests[0].signal.aborted, false)
  requests[0].send(12)
  await loading
  assert.equal(market.bars[0][4], 12)
  assert.equal(update.mock.callCount(), 3)
  assert.equal(market.pending.size, 0)
  market.select('SOL', '15m')
  market.warm('SOL', '1h', true)
  market.select('SOL', '1h')
  assert.equal(requests.length, 1)
})

test('rapid switches cannot clear newer pending work or paint an obsolete response', async (t) => {
  const { market, requests, update } = setup(t)
  market.select('SOL', '5m')
  const obsolete = market.load('SOL', '5m')
  market.select('SOL', '1m')
  market.select('SOL', '5m')
  const selected = market.load('SOL', '5m')
  assert.equal(requests.length, 3)
  assert.deepEqual(
    requests.map((r) => r.signal.aborted),
    [true, true, false],
  )
  requests[0].send(99)
  requests[1].send(100)
  await obsolete
  assert.equal(update.mock.callCount(), 4)
  assert.equal(market.current, undefined)
  assert.equal(market.load('SOL', '5m'), selected)
  requests[2].send(11)
  await selected
  assert.equal(market.bars[0][4], 11)
  assert.equal(market.cache.has('SOL1m'), false)
  assert.equal(market.pending.size, 0)
})

test('pointerdown speculation is bounded, skips hidden tabs and never delays an explicit selection', async (t) => {
  const { market, requests, connection } = setup(t)
  market.warm('SOL', '1m')
  connection.saveData = true
  t.mock.timers.tick(100)
  market.watch(['BTC', 'ETH'])
  market.warm('BTC', '1m', true)
  connection.saveData = false
  document.hidden = true
  market.warm('ETH', '1m', true)
  market.watch(['BTC'])
  document.hidden = false
  assert.equal(requests.length, 0)
  for (const f of ['1m', '1m', '5m', '1h', '4h', '1W']) market.warm('SOL', f, true)
  assert.equal(requests.length, 4)
  assert.deepEqual(
    requests.map((r) => r.signal.aborted),
    [true, true, true, false],
  )
  assert.equal(market.pending.size, 1)
  market.select('SOL', '1W')
  assert.equal(requests[3].signal.aborted, true)
  assert.equal(requests[4].priority, 'high')
  requests[4].send(11)
  await market.load('SOL', '1W')
  t.mock.timers.tick(15000)
  market.warm('SOL', '5m', true)
  assert.equal(requests.length, 6)
})

test('watchlist limits sparkline work and promotes only the chosen market on close', async (t) => {
  const { market, requests } = setup(t)
  market.watch(['SOL', 'BTC', 'ETH', 'JUP', 'RAY'])
  assert.equal(requests.length, 2)
  requests[0].send(12)
  await new Promise(setImmediate)
  assert.equal(requests.length, 3)
  assert.ok(requests.every((r) => r.interval === '15m' && r.priority === 'low'))
  market.warm('ETH', '15m', true)
  market.select('ETH', '15m')
  market.watch([])
  assert.equal(requests[1].signal.aborted, false)
  assert.equal(requests[2].signal.aborted, true)
  requests[1].send(8)
  await market.load('ETH', '15m')
  assert.equal(market.bars[0][4], 8)
  assert.equal(requests.length, 3)
  assert.equal(market.pending.size, 0)
})

test('watchlist restores even queued rows before the network without creating live prices', async (t) => {
  const { market, requests, tick } = setup(t)
  disk(t)
  const rows = ['BTC', 'ETH', 'JUP']
  const bars = [[time, 10, 12, 9, 11, 200]]
  await rememberBars('JUP', '15m', bars)
  market.watch(rows)
  await new Promise(setImmediate)
  assert.deepEqual([...market.pending.keys()], ['BTC15m', 'ETH15m'])
  assert.deepEqual(market.cache.get('JUP15m'), { bars, warmup: [], updated: 0, known: 0, confirmed: 0 })
  assert.equal(market.quotes.JUP, undefined)

  requests[0].send(12)
  await new Promise(setImmediate)
  assert.equal(requests.length, 3)
  requests[2].send(9)
  await new Promise(setImmediate)
  assert.equal(market.cache.get('JUP15m').bars[0][4], 9)
  assert.equal(fresh(market.quotes.JUP), undefined)
  assert.equal(tick.mock.callCount(), 0)

  const next = new Market(() => {}, tick)
  next.watch(rows)
  await new Promise(setImmediate)
  assert.equal(next.cache.get('JUP15m').bars[0][4], 9)
  assert.equal(next.cache.get('BTC15m').bars[0][4], 12)
  assert.deepEqual(next.quotes, {})
})

test('missing watchlist charts load before refreshes of existing rows', async (t) => {
  const { market } = setup(t)
  market.cache.set('BTC15m', { bars: [[time, 10, 12, 9, 11, 200]], updated: 0 })
  market.watch(['SOL', 'BTC', 'ETH', 'JUP'], () => '15m')
  assert.deepEqual([...market.pending.keys()], ['ETH15m', 'JUP15m'])
})

test('pressing Watchlist starts only the first batch and opening reuses those requests', async (t) => {
  const { market, requests, connection } = setup(t)
  const rows = ['SOL', 'ETH', 'JUP', 'BTC']
  connection.saveData = true
  market.primeWatch(rows)
  connection.saveData = false
  document.hidden = true
  market.primeWatch(rows)
  document.hidden = false
  assert.equal(requests.length, 0)
  market.primeWatch(rows)
  assert.deepEqual([...market.pending.keys()], ['ETH15m', 'JUP15m'])
  market.watch([])
  assert.ok(requests.every((r) => r.signal.aborted))
  market.primeWatch(rows)
  market.watch(rows, () => '15m')
  assert.equal(requests.length, 4)
  requests[2].send(10)
  await new Promise(setImmediate)
  assert.deepEqual([...market.pending.keys()], ['JUP15m', 'BTC15m'])
  requests[3].send(12)
  requests[4].send(9)
  await new Promise(setImmediate)
  assert.equal(requests.length, 5)
  assert.equal(market.pending.size, 0)
})

test('opening retries a missing active chart within the same request limit', async (t) => {
  const { market, requests } = setup(t)
  market.cache.clear()
  const rows = ['SOL', 'ETH', 'JUP', 'BTC']
  market.primeWatch(rows)
  market.watch(rows, () => '15m')
  assert.equal(requests.length, 2)
  requests[0].send(12)
  await new Promise(setImmediate)
  assert.deepEqual([...market.pending.keys()], ['JUP15m', 'SOL15m'])
  market.watch([])
  assert.deepEqual([...market.pending.keys()], ['SOL15m'])
  requests[2].send(11)
  await market.load('SOL', '15m')
  assert.equal(market.bars[0][4], 11)
})

test('watchlist prioritizes adjacent return intervals and promotes the chosen chart without a second read', async (t) => {
  const { market, requests, tick } = setup(t)
  const frameFor = (s) => (s === 'ETH' ? '1h' : '5m')
  market.watch(['JUP', 'BTC', 'SOL', 'ETH', 'RAY'], frameFor)
  assert.deepEqual([...market.pending.keys()], ['ETH1h', 'BTC5m'])
  market.warm('ETH', '1h', true)
  assert.equal(requests.length, 2)
  market.select('ETH', '1h')
  market.watch([])
  assert.deepEqual([...market.pending.keys()], ['ETH1h', 'ETH15m'])
  assert.equal(requests[1].signal.aborted, true)
  requests.forEach((request) => request.send(12))
  await new Promise(setImmediate)
  assert.equal(requests.length, 3)
  assert.equal(market.cache.has('BTC5m'), false)
  assert.equal(market.current.bars[0][4], 12)
  assert.equal(fresh(market.quotes.ETH), undefined)
  assert.equal(tick.mock.callCount(), 0)
})

test('watchlist neighbours respect the speculation budget, privacy settings and two-read cap', async (t) => {
  const { market, requests, connection } = setup(t)
  const rows = ['BTC', 'SOL', 'ETH']
  const open = () => market.watch(rows, () => '5m')
  document.hidden = true
  open()
  document.hidden = false
  connection.saveData = true
  open()
  connection.saveData = false
  assert.equal(requests.length, 0)
  for (let i = 0; i < 2; i++) {
    open()
    assert.equal(market.pending.size, 2)
    market.watch([])
  }
  assert.equal(requests.length, 4)
  assert.ok(requests.every((r) => r.signal.aborted && r.interval === '5m'))
  open()
  assert.deepEqual([...market.pending.keys()], ['BTC15m', 'ETH15m'])
  requests.slice(-2).forEach((r) => r.send(11))
  await new Promise(setImmediate)
  assert.equal(market.pending.size, 0)
  market.warm('SOL', '1h', true)
  assert.equal(requests.length, 6)
  t.mock.timers.tick(15000)
  market.watch(rows)
  assert.deepEqual([...market.pending.keys()], ['BTC15m', 'ETH15m'])
})

test('closing the watchlist cancels queued and in-flight rows, leaving the visible chart alone', async (t) => {
  const { market, requests } = setup(t)
  market.select('SOL', '1h')
  market.watch(['SOL', 'BTC', 'ETH'])
  assert.equal(requests.length, 2)
  market.watch([])
  assert.equal(requests[0].signal.aborted, false)
  assert.equal(requests[1].signal.aborted, true)
  requests[1].send(20)
  requests[0].send(13)
  await market.load('SOL', '1h')
  assert.equal(requests.length, 2)
  assert.equal(market.bars[0][4], 13)
  assert.equal(market.quotes.BTC, undefined)
  assert.equal(market.pending.size, 0)
})

test('a bad speculative response never blocks a foreground retry, including in data saver', async (t) => {
  const { market, requests, connection } = setup(t)
  const warming = market.warm('SOL', '5m', true)
  requests[0].send(-10)
  await warming
  assert.equal(market.cache.has('SOL5m'), false)
  connection.saveData = true
  market.select('SOL', '5m')
  assert.equal(requests.length, 2)
  requests[1].send(11)
  await market.load('SOL', '5m')
  assert.equal(market.bars[0][4], 11)
})

test('warm history never generates a tick, refreshes a mark or replaces a newer price', async (t) => {
  const { market, requests, tick } = setup(t)
  const warming = market.warm('ETH', '15m', true)
  t.mock.timers.tick(100)
  const tickTime = Date.now()
  market.quotes.ETH = { price: 13, tickTime }
  t.mock.timers.tick(6000)
  requests[0].send(9)
  await warming
  market.select('ETH', '15m')
  assert.equal(requests.length, 1)
  assert.equal(market.bars[0][4], 13)
  assert.equal(market.quotes.ETH.tickTime, tickTime)
  assert.equal(fresh(market.quotes.ETH), 13)
  t.mock.timers.tick(9000)
  assert.equal(fresh(market.quotes.ETH), undefined)
  assert.equal(tick.mock.callCount(), 0)
})

test('a page with a single chart never asks for the others', async (t) => {
  setup(t)
  const market = new Market(() => {}, undefined, true)
  const prepare = t.mock.method(market, 'prepare', () => {})
  market.select('SOL', '15m')
  t.mock.timers.tick(5000)
  assert.equal(prepare.mock.callCount(), 0)
})

test('a market with lines is read again once per finished candle, on the interval it opens at', async (t) => {
  const { market, requests } = setup(t)
  assert.equal(market.behind('ETH', '1h'), true)
  market.keepUp('ETH', '1h')
  market.keepUp('ETH', '1h')
  assert.equal(requests.length, 1)
  market.cache.set('ETH1h', {
    bars: [],
    warmup: [],
    updated: 1,
    known: 0,
    confirmed: Date.now() - 7200_000,
  })
  assert.equal(market.behind('ETH', '1h'), true)
  market.cache.get('ETH1h').confirmed = Date.now()
  assert.equal(market.behind('ETH', '1h'), false)
})
