import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Market, fresh, stats, windowStart } from '../src/market/market.ts'
import { serverTime, setServerTime } from '../src/shared/clock.ts'
import { normalize } from '../src/market/timeline.ts'

const row = (time) => [time, 10, 12, 9, 11, 200]
const midnight = 1800057600

// A stand-in for the browser's stream. Tests push messages and errors by hand.
class Stream {
  static CLOSED = 2
  static all = []
  readyState = 1
  constructor(url) {
    this.url = url
    Stream.all.push(this)
  }
  addEventListener(type, listener) {
    this['on' + type] = listener
  }
  send(prices, type = 'message') {
    this['on' + type]({ data: JSON.stringify(prices) })
  }
  fail() {
    this.readyState = Stream.CLOSED
    this.onerror()
  }
  close() {
    this.readyState = Stream.CLOSED
  }
}

function setup(t, seconds, reply = () => []) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: seconds * 1000 })
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
    const bars = reply(url)
    return Response.json(Array.isArray(bars) ? { updated: Date.now(), bars } : bars)
  })
  setServerTime(Date.now())
  globalThis.document = Object.assign(new EventTarget(), { hidden: false })
  globalThis.EventSource = Stream
  Stream.all = []
  t.mock.method(globalThis, 'setInterval', () => {})
  t.after(() => {
    delete globalThis.document
    delete globalThis.EventSource
  })
  const tick = t.mock.fn()
  const update = t.mock.fn()
  const market = new Market(update, tick)
  Object.assign(market, { symbol: 'SOL', frame: '1m', key: 'SOL1m' })
  const bars = [row(seconds - 60)]
  market.cache.set('SOL1m', { bars, warmup: [], updated: Date.now(), known: seconds })
  return { market, fetch, tick, update }
}

test('bad feed inputs cannot produce synthetic or unordered bars', () => {
  for (const bad of [
    [1, 0, 1, 1, 1, 0],
    [1, 1, 1, 2, 1, 0],
    [1, 1, 1, 1, 1, -1],
    [1, 10, 12, 9, 11, 1, 13],
    row(NaN),
    row(1.5),
    [],
    null,
  ]) {
    assert.equal(normalize([bad], 60), false)
  }
  for (const t of [60, 120, 121]) assert.equal(normalize([row(120), row(t)], 60), false)
  const bars = [[60, 2, 8, 4, 9, 3], row(240)]
  assert.ok(normalize(bars, 60))
  assert.deepEqual(bars[0], [60, 2, 9, 2, 9, 3])
})
test('a split replaces the saved candles, and an unchanged share count leaves them alone', async (t) => {
  const { market, fetch } = setup(t, midnight, () => [row(midnight - 900)])
  market.select('NVDA', '15m')
  await market.pending.get('NVDA15m').done
  market.reconnect()
  const [stream] = Stream.all
  stream.send({ NVDA: 1.01 }, 'shares')
  stream.send({ NVDA: 11 })
  assert.equal(market.quotes.NVDA.shares, 1.01)
  const { bars } = market
  stream.send({ NVDA: 1.01 }, 'shares')
  assert.equal(market.bars, bars)
  const reads = fetch.mock.callCount()
  stream.send({ NVDA: 10.1 }, 'shares')
  assert.equal(market.bars.length, 0)
  await market.pending.get('NVDA15m').done
  assert.equal(fetch.mock.callCount(), reads + 1)
  assert.equal(market.bars.length, 1)
  stream.send({ NVDA: 1.1 })
  assert.equal(market.quotes.NVDA.shares, 10.1)
})
test('24h summary and range cutoffs respect missing intervals', () => {
  const history = [[midnight, 1, 1000, 1, 1, 1e8], row(midnight + 900), row(midnight + 86400)]
  assert.equal(windowStart(history), 1)
  assert.deepEqual(stats(history), { open: 10, high: 12, low: 9, price: 11, volume: 400 })
  assert.equal(windowStart(history, 3600), 2)
})

test('streamed prices update every market at once and ignore anything invalid', (t) => {
  const { market, tick, update } = setup(t, midnight)
  market.start(() => [])
  const [stream] = Stream.all
  assert.equal(stream.url, '/api/prices')
  stream.send({ SOL: 14, BTC: 60000, HNT: 5, ETH: -1, JUP: null, RAY: 'NaN' })
  assert.equal(fresh(market.quotes.SOL), 14)
  assert.equal(fresh(market.quotes.BTC), 60000)
  assert.deepEqual(Object.keys(market.quotes), ['SOL', 'BTC'])
  assert.equal(tick.mock.callCount(), 2)
  assert.equal(update.mock.callCount(), 1)
  assert.deepEqual(market.bars.at(-1), [midnight, 11, 14, 11, 14, 0])
  // Without news, a price expires instead of looking live.
  t.mock.timers.tick(15000)
  assert.equal(fresh(market.quotes.SOL), undefined)
  stream.send({ SOL: 14 })
  assert.equal(fresh(market.quotes.SOL), 14)
})

test('every market knows its 24-hour start before its chart loads, in whichever order it arrives', (t) => {
  const { market, fetch } = setup(t, midnight)
  market.start(() => [])
  const [stream] = Stream.all
  const requests = fetch.mock.callCount()
  stream.send({ BTC: 60000 })
  assert.ok(Number.isNaN(market.quotes.BTC.open))
  stream.send({ BTC: 50000, ETH: 1500, HNT: 5, JUP: -1, RAY: null }, 'opens')
  stream.send({ ETH: 1800, JUP: 1, RAY: 1 })
  assert.equal(market.quotes.BTC.open, 50000)
  assert.equal(market.quotes.ETH.open, 1500)
  assert.ok(Number.isNaN(market.quotes.JUP.open))
  assert.ok(Number.isNaN(market.quotes.RAY.open))
  // The window moves on without new history.
  stream.send({ BTC: 55000 }, 'opens')
  assert.equal(market.quotes.BTC.open, 55000)
  assert.equal(market.quotes.BTC.price, 60000)
  assert.equal(fetch.mock.callCount(), requests)
})

test('the stream closes with the tab, reopens on return and retries after an HTTP error', (t) => {
  const { market } = setup(t, midnight)
  market.start(() => [])
  function show(hidden) {
    document.hidden = hidden
    document.dispatchEvent(new Event('visibilitychange'))
  }
  show(true)
  assert.equal(Stream.all[0].readyState, Stream.CLOSED)
  show(false)
  assert.equal(Stream.all.length, 2)
  // The browser retries a dropped connection. Only a refusal needs a new stream.
  Stream.all[1].readyState = 0
  Stream.all[1].onerror()
  t.mock.timers.tick(7000)
  assert.equal(Stream.all.length, 2)
  Stream.all[1].fail()
  t.mock.timers.tick(2999)
  assert.equal(Stream.all.length, 2)
  t.mock.timers.tick(4001)
  assert.equal(Stream.all.length, 3)
  Stream.all[2].fail()
  show(true)
  t.mock.timers.tick(10000)
  assert.equal(Stream.all.length, 3)
})

test('a quiet market skips empty intervals, but a stale history never hides missing candles', (t) => {
  const { market } = setup(t, midnight)
  const entry = market.current
  t.mock.timers.tick(200000)
  market.applyPrice('SOL', 13)
  assert.deepEqual(market.bars, [row(midnight - 60)])
  entry.known = midnight + 130
  market.applyPrice('SOL', 13)
  assert.deepEqual(market.bars[1], [midnight + 180, 11, 13, 11, 13, 0])
  market.applyPrice('SOL', 9, (midnight + 100) * 1000)
  assert.equal(market.bars.at(-1)[4], 13)
})

test('candles open by the server’s clock when this device’s is wrong', async (t) => {
  const { market } = setup(t, midnight, () => ({ updated: midnight * 1000, bars: [row(midnight - 60)] }))
  market.start(() => [])
  const [stream] = Stream.all
  // Five minutes fast. Half a minute into the server's day, one candle has opened, not six.
  t.mock.timers.setTime((midnight + 330) * 1000)
  stream.send((midnight + 30) * 1000, 'time')
  stream.send({ SOL: 13 })
  assert.deepEqual(market.bars, [row(midnight - 60), [midnight, 11, 13, 11, 13, 0]])
  assert.equal(fresh(market.quotes.SOL), 13)
  assert.equal(serverTime(), (midnight + 30) * 1000)
  // Nor does fresh history look like an outage.
  await market.load('SOL', '1m', true)
  assert.ok(market.current.updated)
})

test('a lagging history keeps the live price on its own candle', async (t) => {
  const data = [row(midnight - 60)]
  const { market } = setup(t, midnight, () => data)
  market.applyPrice('SOL', 15)
  await market.load('SOL', '1m', true)
  assert.deepEqual(market.bars, [row(midnight - 60), [midnight, 11, 15, 11, 15, 0]])
  const original = market.bars
  data.push(row(midnight))
  t.mock.timers.tick(1000)
  await market.load('SOL', '1m', true)
  assert.equal(market.bars, original)
  assert.deepEqual(market.bars[1], [midnight, 10, 15, 9, 15, 200])
  data[0][5] = 300
  t.mock.timers.tick(1000)
  await market.load('SOL', '1m', true)
  assert.notEqual(market.bars, original)
  assert.equal(market.bars[0][5], 300)
})

test('daily statistics come from history alone and never renew a price', async (t) => {
  const { market } = setup(t, midnight, () => [row(midnight)])
  market.applyPrice('BTC', 25)
  assert.ok(Number.isNaN(market.quotes.BTC.open))
  await market.load('BTC', '15m')
  assert.deepEqual(
    [market.quotes.BTC.price, market.quotes.BTC.open, market.quotes.BTC.high, market.quotes.BTC.volume],
    [25, 10, 25, 200],
  )
  t.mock.timers.tick(16000)
  await market.load('BTC', '15m', true)
  assert.equal(market.quotes.BTC.price, 11)
  assert.equal(fresh(market.quotes.BTC), undefined)
})

test('history from a provider outage is shown as saved, and never replaces a good copy', async (t) => {
  const { market, tick } = setup(t, midnight, () => ({
    updated: (midnight - 3600) * 1000,
    bars: [row(midnight - 3600)],
  }))
  await market.load('SOL', '1m', true)
  assert.deepEqual(market.bars, [row(midnight - 60)])
  market.cache.clear()
  await market.load('SOL', '1m')
  assert.equal(market.current.updated, 0)
  market.applyPrice('SOL', 20)
  assert.deepEqual(market.bars, [row(midnight - 3600)])
  assert.equal(tick.mock.callCount(), 1)
})

test('returning to the tab reuses fresh history and reloads it after fifteen seconds', async (t) => {
  const { market, fetch } = setup(t, midnight, () => [row(midnight)])
  market.cache.set('SOL15m', { bars: [row(midnight)], warmup: [], updated: Date.now(), known: midnight })
  t.mock.method(market, 'prepare', () => {})
  market.start(() => [])
  async function resume() {
    fetch.mock.resetCalls()
    for (const hidden of [true, false]) {
      document.hidden = hidden
      document.dispatchEvent(new Event('visibilitychange'))
    }
    await new Promise(setImmediate)
    return fetch.mock.calls.map((c) => c.arguments[0])
  }
  t.mock.timers.tick(14999)
  assert.deepEqual(await resume(), [])
  t.mock.timers.tick(1)
  assert.deepEqual(await resume(), ['/api/candles/SOL/1m', '/api/candles/SOL/15m'])
})

test('an open chart ignores an unchanged reply, and reads in full after a break in prices', async (t) => {
  let updated = midnight * 1000
  const bars = [row(midnight - 60)]
  const { market, fetch } = setup(t, midnight, () => ({ updated, bars }))
  market.reconnect()
  const [stream] = Stream.all
  const hear = () => stream.send(Date.now(), 'time')
  hear()
  const refresh = async () => {
    await market.load('SOL', '1m', true)
    return fetch.mock.calls.at(-1).arguments[1].cache
  }
  assert.equal(await refresh(), 'no-cache')
  stream.send({ SOL: 20 })
  stream.send({ SOL: 11 })
  // The high since the last read exists only in this tab until the server reads again.
  t.mock.timers.tick(4000)
  hear()
  assert.equal(await refresh(), 'no-cache')
  assert.equal(market.bars.at(-1)[2], 20)
  assert.equal(market.current.updated, Date.now())
  t.mock.timers.tick(20000)
  hear()
  updated = Date.now()
  bars.push(row(midnight))
  assert.equal(await refresh(), 'reload')
  assert.equal(await refresh(), 'no-cache')
})

test('charts brought ahead open at once, follow live prices and never replace a full read', async (t) => {
  const { market, fetch } = setup(t, midnight, (url) =>
    url.startsWith('/api/charts/')
      ? {
          '1m': { updated: Date.now(), bars: [row(midnight - 120)], warmup: [] },
          '5m': { updated: Date.now(), bars: [row(midnight)], warmup: [] },
          '1h': { updated: Date.now(), bars: [[midnight, -1, 0, 0, 0, 0]], warmup: [] },
          '2h': { updated: Date.now(), bars: [row(midnight)], warmup: [] },
        }
      : [row(midnight)],
  )
  t.mock.timers.reset()
  document.hidden = true
  await market.prepare('SOL')
  document.hidden = false
  assert.equal(fetch.mock.callCount(), 0)
  await Promise.all([market.prepare('SOL'), market.prepare('SOL')])
  assert.deepEqual(
    fetch.mock.calls.map((c) => c.arguments[0]),
    ['/api/charts/SOL'],
  )
  assert.deepEqual([...market.cache.keys()], ['SOL1m', 'SOL5m'])
  assert.equal(market.bars[0][0], midnight - 60)
  market.applyPrice('SOL', 15, midnight * 1000)
  assert.equal(market.cache.get('SOL5m').bars[0][4], 15)
  market.select('SOL', '5m')
  t.after(() => clearTimeout(market.prepareTimer))
  assert.equal(market.bars.length, 1)
  assert.deepEqual(
    [fetch.mock.calls[1].arguments[0], fetch.mock.calls[1].arguments[1].cache],
    ['/api/candles/SOL/5m', 'reload'],
  )
})

test('a batch that came back short is asked for once more, after the server had time to read', async (t) => {
  let ready = ['SOL', 'BTC']
  const { market, fetch } = setup(t, midnight, (url) =>
    url.startsWith('/api/charts/')
      ? Object.fromEntries(
          ready.map((s) => [s, { updated: Date.now(), bars: [row(midnight)], warmup: [] }]),
        )
      : [row(midnight)],
  )
  t.mock.timers.reset()
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const batches = () => fetch.mock.calls.filter((c) => c.arguments[0] === '/api/charts/1h').length
  market.frame = '1h'
  market.key = 'SOL1h'
  async function refresh() {
    market.refresh([])
    await Promise.all(market.prepared.values())
  }
  await refresh()
  assert.ok(market.cache.has('BTC1h'))
  assert.ok(!market.cache.has('ETH1h'))
  await refresh()
  assert.equal(batches(), 1)
  ready = ['SOL', 'BTC', 'ETH']
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(30000)
    await refresh()
  }
  assert.ok(market.cache.has('ETH1h'))
  assert.equal(batches(), 2)
})

test('background rollovers retain a VWAP session without trimming the active chart', (t) => {
  const now = midnight + 1439 * 60
  const { market } = setup(t, now)
  const seed = (key, step, count) =>
    market.cache.set(key, {
      bars: Array.from({ length: count }, (_, i) => row(now - (count - i) * step)),
      warmup: [7, 8],
      updated: Date.now(),
      known: now,
    })
  seed('SOL1m', 60, 1440)
  seed('BTC1m', 60, 1440)
  seed('BTC15m', 900, 400)
  const visible = market.bars
  market.applyPrice('SOL', 11)
  market.applyPrice('BTC', 11)
  assert.equal(market.bars, visible)
  assert.equal(market.bars[0][0], midnight - 60)
  assert.deepEqual(market.warmup, [7, 8])
  const { bars, warmup } = market.cache.get('BTC1m')
  assert.deepEqual(warmup, [7, 8, 11])
  assert.equal(bars.length, 1440)
  assert.equal(bars[0][0], midnight)
  assert.equal(market.cache.get('BTC15m').bars.length, 400)
  market.applyPrice('BTC', 15)
  assert.equal(market.cache.get('BTC1m').bars, bars)
  assert.deepEqual(bars.at(-1), [Date.now() / 1000, 11, 15, 11, 15, 0])
})

test('a failed first load clears loading and the retry can populate the chart', async (t) => {
  const { market, fetch, update } = setup(t, midnight, () => [row(midnight)])
  market.cache.clear()
  fetch.mock.mockImplementationOnce(async () => {
    throw new Error('offline')
  })
  await market.load('SOL', '1m')
  assert.equal(update.mock.callCount(), 1)
  assert.equal(market.pending.size, 0)
  assert.deepEqual(market.bars, [])
  await market.load('SOL', '1m')
  assert.deepEqual(market.bars, [row(midnight)])
  assert.equal(fetch.mock.callCount(), 2)
})
