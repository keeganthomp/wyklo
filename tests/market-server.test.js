import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { test } from 'node:test'
import { birdeye } from '../server/market/birdeye.ts'
import { heliusPrices } from '../server/market/helius.ts'
import { historyCache, SpentError } from '../server/market/history.ts'
import { marketData } from '../server/market/index.ts'
import { priceBoard } from '../server/market/pools.ts'
import { dailyOpens } from '../server/market/opens.ts'
import { traffic } from '../src/shared/limits.ts'
import { priceHub } from '../server/market/prices.ts'
import { marketRoutes } from '../server/market/routes.ts'
import { recentPrices } from '../server/market/recent.ts'
import { createAppServer } from '../server/http.ts'
import { assets, listed, symbols } from '../src/market/assets.ts'
import { stats } from '../src/market/market.ts'
import { frames, pageOf, pageSize, pageStart } from '../src/market/timeline.ts'
import { readScale, shareCounts, sharesIn } from '../server/market/shares.ts'
import { demoMarket, oneShare } from './demo-market.mjs'
import { mintAccount, poolAccount, poolReply } from './pools.js'

const now = 1800057600
const settle = () => new Promise(setImmediate)
const near = (a, b) => assert.ok(Math.abs(a / b - 1) < 1e-9, a + ' is not ' + b)

test('pool accounts become dollar prices in either token order, and SOL moves everything quoted in it', () => {
  const seen = []
  const apply = priceBoard((symbol, usd) => seen.push([symbol, usd]))
  apply('BTC', 5n, poolAccount('BTC', 800))
  assert.deepEqual(seen, [])
  apply('SOL', 5n, poolAccount('SOL', 58.5))
  assert.deepEqual(
    seen.map(([s]) => s),
    ['SOL', 'BTC'],
  )
  near(seen[0][1], 58.5)
  near(seen[1][1], 800 * 58.5)
  for (const flip of [false, true]) {
    apply('RAY', 6n, poolAccount('RAY', flip ? 0.03 : 0.02, { flip }))
    near(seen.at(-1)[1], (flip ? 0.03 : 0.02) * 58.5)
  }
  apply('BONK', 6n, poolAccount('BONK', 3.2e-8))
  near(seen.at(-1)[1], 3.2e-8 * 58.5)
  const count = seen.length
  // An older slot arriving late, or an unchanged price, says nothing new.
  apply('SOL', 4n, poolAccount('SOL', 90))
  apply('SOL', 9n, poolAccount('SOL', 58.5))
  assert.equal(seen.length, count)
  assert.throws(() => apply('SOL', 10n, poolAccount('SOL', 58, { owner: 'other' })))
  assert.throws(() => apply('ETH', 10n, poolAccount('ETH', 1, { quote: assets.JUP.mint })))
  assert.throws(() => apply('SOL', 10n, poolAccount('SOL', 0)))
})

test('two RPC calls price every asset, and a stock by the share', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, { body }) =>
    Response.json(poolReply(JSON.parse(body), { SOL: 60, BTC: 800, NVDA: 3 }, { NVDA: { now: 1.5 } })),
  )
  const prices = await heliusPrices('secret')
  assert.deepEqual([...prices.keys()].sort(), [...symbols].sort())
  near(prices.get('BTC'), 48000)
  near(prices.get('NVDA'), 120)
  assert.equal(fetch.mock.callCount(), 2)
})

test('a scheduled split changes the share count on time, and a failed read keeps the last one', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 })
  t.mock.method(console, 'error', () => {})
  const scale = readScale(
    Buffer.from(mintAccount({ now: 1.01, next: 10.1, at: now + 60 }).data[0], 'base64'),
  )
  assert.deepEqual(scale, { now: 1.01, next: 10.1, at: now + 60 })
  assert.equal(sharesIn(readScale(Buffer.alloc(82))), 1)
  const read = t.mock.fn(async () => new Map([['NVDA', scale]]))
  const shares = shareCounts(read)
  assert.equal(shares.per('NVDA'), 1)
  await Promise.all([shares.ready(), shares.ready()])
  assert.equal(read.mock.callCount(), 1)
  assert.deepEqual([shares.per('NVDA'), shares.per('SOL')], [1.01, 1])
  read.mock.mockImplementation(() => Promise.reject(Error('down')))
  t.mock.timers.tick(60000)
  await shares.ready()
  await settle()
  assert.equal(read.mock.callCount(), 2)
  assert.deepEqual(shares.current(), { NVDA: 10.1 })
  await assert.rejects(shareCounts(read).ready(), /down/)
})

test('a split adjusts live prices and every candle together, and tells the browser first', async (t) => {
  let per = 1
  const shares = { ready: async () => {}, per: () => per, current: () => ({ NVDA: per }) }
  const { source, recent } = history(t, 100000, ['Date', 'setTimeout', 'setInterval'])
  const { read } = historyCache(source, recent, shares)
  let on
  const stream = (signal, handlers) => {
    on = handlers
    return new Promise((resolve) => signal.addEventListener('abort', resolve))
  }
  const seen = []
  const hub = priceHub({ stream }, { current: () => ({}), refresh: async () => {} }, recent, shares)
  hub.watch((m) => seen.push(m))
  await settle()
  on.price('NVDA', 100)
  t.mock.timers.tick(50)
  assert.equal((await read('NVDA', '1h')).bars[5][4], 1.5)
  const page = pageOf(now, 3600) - 1
  assert.equal((await read('NVDA', '1h', page)).bars[5][4], 1.5)
  seen.length = 0
  per = 10
  on.price('NVDA', 101)
  t.mock.timers.tick(50)
  assert.deepEqual(seen, ['event: shares\ndata: {"NVDA":10}\n\n', 'data: {"NVDA":10.1}\n\n'])
  const { bars } = await read('NVDA', '1h')
  // Dollar volume stays as it was.
  assert.deepEqual([bars[5][4], bars[5][5]], [0.15, 3])
  assert.ok(bars.every((b) => b[2] <= 0.2))
  assert.equal((await read('NVDA', '1h', page)).bars[5][4], 0.15)
})

function live(opens = { current: () => ({}), refresh: async () => {} }) {
  const runs = []
  const source = {
    stream: (signal, on) =>
      new Promise((resolve, reject) => {
        runs.push({ signal, on, reject })
        signal.addEventListener('abort', resolve)
      }),
  }
  const recent = recentPrices()
  return { runs, recent, hub: priceHub(source, opens, recent, oneShare) }
}
const parse = (message) => JSON.parse(message.slice(6))
const isPrice = (message) => message.startsWith('data:')

test('a stock chart leaves out stray trades and the days before it had a real price', async (t) => {
  const { read, source } = history(t)
  const day = Date.parse(assets.GME.since) / 1000
  source.candles.mock.mockImplementation(async () => [
    [day - 86400, 25900, 25900, 25800, 25900, 60, 25850],
    [day, 20, 50000, 19, 22, 100, 900],
    [day + 86400, 22, 40, 1, 21, 100, 21],
    [day + 2 * 86400, 21, 22, 20, 21, 100, 21],
  ])
  const clean = [
    [day, 20, 22, 19, 22, 100, 22],
    [day + 86400, 22, 40, 21, 21, 100, 21],
    [day + 2 * 86400, 21, 22, 20, 21, 100, 21],
  ]
  assert.deepEqual((await read('GME', '1D')).bars, clean)
  assert.deepEqual((await read('GME', '1D', pageOf(day + 86400, 86400))).bars, clean)
  // A coin can crash and recover within a candle, so its trades are left alone.
  assert.equal((await read('SOL', '1D')).bars[1][2], 50000)
})

test('any number of viewers share one upstream connection, which closes after the last leaves', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: now * 1000 })
  const { runs, hub } = live()
  const inbox = Array.from({ length: 500 }, () => [])
  const leave = inbox.map((box) => hub.watch((m) => isPrice(m) && box.push(m)))
  await settle()
  assert.equal(runs.length, 1)
  runs[0].on.price('SOL', 58.123456789)
  runs[0].on.price('BTC', 60000)
  runs[0].on.price('SOL', 58.2)
  t.mock.timers.tick(50)
  assert.ok(inbox.every((box) => box.length === 1))
  assert.deepEqual(parse(inbox[499][0]), { SOL: 58.2, BTC: 60000 })
  // A newcomer sees every current price at once.
  const late = []
  leave.push(hub.watch((m) => isPrice(m) && late.push(parse(m))))
  assert.deepEqual(late, [{ SOL: 58.2, BTC: 60000 }])
  leave.splice(1).forEach((fn) => fn())
  for (let i = 0; i < 5; i++) {
    runs[0].on.alive()
    t.mock.timers.tick(4000)
  }
  assert.equal(runs[0].signal.aborted, false)
  // A reload within ten seconds keeps the same connection.
  leave[0]()
  runs[0].on.alive()
  t.mock.timers.tick(7000)
  const back = hub.watch(() => {})
  runs[0].on.alive()
  t.mock.timers.tick(7000)
  assert.equal(runs[0].signal.aborted, false)
  assert.equal(runs.length, 1)
  back()
  t.mock.timers.tick(10000)
  assert.ok(runs[0].signal.aborted)
  assert.equal(hub.viewers, 0)
})

test('quiet prices renew only while the connection is alive, and a silent one is replaced', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: now * 1000 })
  t.mock.method(console, 'error', () => {})
  t.mock.method(Math, 'random', () => 0)
  const { runs, hub } = live()
  const seen = []
  const leave = hub.watch((m) => seen.push(m))
  t.after(leave)
  await settle()
  runs[0].on.price('SOL', 58)
  await new Promise((resolve) => setTimeout(resolve, 60))
  seen.length = 0
  runs[0].on.alive()
  t.mock.timers.tick(4000)
  assert.deepEqual(seen.filter(isPrice).map(parse), [{ SOL: 58 }])
  assert.ok(seen.includes(`event: time\ndata: ${Date.now()}\n\n`))
  t.mock.timers.tick(4000)
  // Eight silent seconds. Stop vouching for the price and reconnect.
  assert.equal(seen.at(-1), ':\n\n')
  assert.ok(runs[0].signal.aborted)
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.equal(runs.length, 2)
  runs[1].reject(new Error('https://key'))
  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.equal(runs.length, 3)
  assert.deepEqual(
    console.error.mock.calls.map((c) => c.arguments),
    [['Live prices disconnected. Reconnecting.']],
  )
})

function history(t, dailyBudget = 100000, apis = ['Date']) {
  t.mock.timers.enable({ apis, now: now * 1000 + 30000 })
  t.mock.method(console, 'error', () => {})
  const calls = []
  const source = {
    dailyBudget,
    cost: (n) => n,
    candles: t.mock.fn(async (symbol, frame, from, to) => {
      calls.push(to - from)
      const step = frames[frame]
      const end = Math.floor(to / step) * step
      const first = Math.ceil(from / step) * step
      return Array.from({ length: (end - first) / step + 1 }, (_, i) => [
        first + i * step,
        1.23456789012,
        2,
        1,
        1.5,
        calls.length,
      ])
    }),
  }
  const recent = recentPrices()
  return { source, calls, recent, ...historyCache(source, recent, oneShare) }
}

test('a thousand simultaneous readers cost one request, and a refresh only reads the tail', async (t) => {
  const { read, calls } = history(t)
  const all = await Promise.all(Array.from({ length: 1000 }, () => read('SOL', '1h')))
  assert.equal(calls.length, 1)
  assert.ok(all.every((h) => h === all[0]))
  assert.equal(all[0].bars.length, 400)
  assert.equal(all[0].warmup.length, 250)
  assert.equal(all[0].bars[0][1], 1.23456789)
  t.mock.timers.tick(299999)
  assert.equal(await read('SOL', '1h'), all[0])
  t.mock.timers.tick(1)
  const next = await read('SOL', '1h')
  assert.equal(calls.length, 2)
  assert.equal(calls[1], 99 * 3600)
  assert.equal(next.bars.length, 400)
  assert.equal(next.warmup.length, 250)
  // The whole tail is reread, so trades indexed late still reach closed candles.
  assert.deepEqual([next.bars.at(-100)[5], next.bars.at(-2)[5], next.bars.at(-1)[5]], [1, 2, 2])
})

test('one read of each market gives its 24-hour start for half a day, matching the chart', async (t) => {
  const { source, recent } = history(t)
  // Give every candle its own open.
  const { read: get } = historyCache(
    {
      ...source,
      candles: async (...args) =>
        (await source.candles(...args)).map(([time]) => [time, time / 1e6, time / 1e6, 1, 1.5, 1]),
    },
    recent,
    oneShare,
  )
  const opens = dailyOpens({ read: get })
  const loaded = t.mock.fn()
  assert.deepEqual(opens.current(), {})
  await Promise.all([opens.refresh(loaded), opens.refresh(loaded)])
  assert.equal(source.candles.mock.callCount(), symbols.length)
  assert.equal(loaded.mock.callCount(), symbols.length)
  assert.deepEqual(Object.keys(opens.current()), symbols)
  assert.equal(opens.current().WIF, stats((await get('WIF', '15m')).bars).open)
  // The window advances every 15 minutes without another request.
  const before = opens.current().WIF
  t.mock.timers.tick(12 * 3600000 - 1)
  await opens.refresh(loaded)
  assert.equal(source.candles.mock.callCount(), symbols.length)
  near(opens.current().WIF - before, (48 * 900) / 1e6)
  t.mock.timers.tick(300000)
  await opens.refresh(loaded)
  assert.equal(source.candles.mock.callCount(), 2 * symbols.length)
  assert.equal(opens.current().WIF, stats((await get('WIF', '15m')).bars).open)
  // Too old to know. Say nothing instead of guessing.
  t.mock.timers.tick(25 * 3600000)
  assert.equal(JSON.stringify(opens.current()), '{}')
})

test('one market without history does not hold back the others, and is retried sparingly', async (t) => {
  const { source, read } = history(t)
  const btc = t.mock.fn(() => Promise.reject(Error('down')))
  const opens = dailyOpens({
    read: (symbol, frame) => (symbol === 'BTC' ? btc() : read(symbol, frame)),
  })
  await opens.refresh(() => {})
  assert.deepEqual(
    Object.keys(opens.current()),
    symbols.filter((s) => s !== 'BTC'),
  )
  t.mock.timers.tick(299999)
  await opens.refresh(() => {})
  assert.equal(btc.mock.callCount(), 1)
  t.mock.timers.tick(1)
  await opens.refresh(() => {})
  assert.equal(btc.mock.callCount(), 2)
  assert.equal(source.candles.mock.callCount(), symbols.length - 1)
})

test('24-hour starts reach current viewers when they change and newcomers at once', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let values = {}
  let loaded
  const { hub } = live({ current: () => values, refresh: async (on) => (loaded = on) })
  const seen = []
  t.after(hub.watch((m) => m.startsWith('event: opens') && seen.push(JSON.parse(m.split('data: ')[1]))))
  values = { SOL: 60 }
  loaded()
  t.mock.timers.tick(4000)
  values = { SOL: 61, BTC: 50000 }
  t.mock.timers.tick(8000)
  assert.deepEqual(seen, [{}, { SOL: 60 }, { SOL: 61, BTC: 50000 }])
  const late = []
  t.after(hub.watch((m) => late.push(m)))
  assert.equal(late.length, 3)
  assert.ok(late[2].includes('50000'))
})

test('a chart that cannot load is asked for once every few seconds, however many people try', async (t) => {
  const { read, source } = history(t, undefined, ['Date', 'setTimeout'])
  const failed = source.candles.mock
  failed.mockImplementation(() => Promise.reject(Error('down')))
  for (let i = 0; i < 50; i++) await assert.rejects(read('SOL', '1h'), /down/)
  assert.equal(failed.callCount(), 1)
  t.mock.timers.tick(5000)
  await assert.rejects(read('SOL', '1h'), /down/)
  assert.equal(failed.callCount(), 2)
})

test('everyone scrolling back shares one read of each page, which is kept once it can no longer change', async (t) => {
  const { read, source } = history(t)
  const open = pageOf(now, 3600)
  const [first, second] = await Promise.all([read('SOL', '1h', open - 1), read('SOL', '1h', open - 1)])
  assert.equal(first, second)
  assert.equal(source.candles.mock.callCount(), 1)
  assert.equal(first.bars.length, pageSize)
  assert.equal(first.bars[0][0], pageStart(open - 1, 3600))
  assert.ok(first.settled)
  // The page being written now is read again before a chart could need what it lacks.
  assert.ok(!(await read('SOL', '1h', open)).settled)
  t.mock.timers.tick(86400000)
  await read('SOL', '1h', open)
  await read('SOL', '1h', open - 1)
  assert.equal(source.candles.mock.callCount(), 3)
})

test('an empty page is checked again the next day', async (t) => {
  const { read, source } = history(t)
  source.candles.mock.mockImplementation(async () => [])
  const page = pageOf(now, 3600) - 9
  assert.deepEqual((await read('SOL', '1h', page)).bars, [])
  await read('SOL', '1h', page)
  assert.equal(source.candles.mock.callCount(), 1)
  t.mock.timers.tick(86400000)
  await read('SOL', '1h', page)
  assert.equal(source.candles.mock.callCount(), 2)
})

test('scrolling back forever spends a quarter of the budget and never blocks a live chart', async (t) => {
  const { source, recent } = history(t)
  const { cost, dailyBudget } = birdeye('secret')
  let units = 0
  async function spent(symbol, frame, from, to) {
    const candles = await source.candles(symbol, frame, from, to)
    units += cost(candles.length)
    return candles
  }
  const { read } = historyCache({ candles: spent, cost, dailyBudget }, recent, oneShare)
  let page = pageOf(now, 60)
  for (let hour = 0; hour < 24; hour++) {
    for (let i = 0; i < 60; i++)
      await read('SOL', '1m', --page).catch((error) => assert.ok(error instanceof SpentError))
    t.mock.timers.tick(3600000)
  }
  // Running out is expected, so it must not set off the error alerts.
  assert.equal(console.error.mock.callCount(), 0)
  const allowed = (dailyBudget / 4) * 1.25
  assert.ok(units > allowed * 0.9 && units <= allowed, 'spent ' + units)
  assert.equal((await read('BTC', '1h')).bars.length, 400)
})

test('one-minute history covers a whole UTC day and settles just after each candle closes', async (t) => {
  const { read, calls } = history(t)
  assert.equal((await read('SOL', '1m')).bars.length, 1440)
  t.mock.timers.tick(31999)
  await read('SOL', '1m')
  assert.equal(calls.length, 1)
  t.mock.timers.tick(1)
  const { bars } = await read('SOL', '1m')
  assert.equal(calls.length, 2)
  assert.equal(bars.at(-1)[0], now + 60)
  assert.equal(bars.length, 1440)
})

test('an outage or a spent budget keeps the last good history', async (t) => {
  const { read, source, calls } = history(t, 4000)
  const good = await read('SOL', '1h')
  source.candles.mock.mockImplementationOnce(async () => {
    throw Error('Birdeye returned HTTP 500')
  })
  t.mock.timers.tick(300000)
  assert.equal(await read('SOL', '1h'), good)
  await assert.rejects(read('BTC', '1m'), /budget/)
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(300000)
    await read('SOL', '1h')
  }
  // 650 for the first read, then tails of 100 until only the reserve is left.
  assert.ok(calls.length <= 6)
  t.mock.timers.tick(86400000)
  assert.ok((await read('SOL', '1h')).updated > good.updated)
})

test('live prices carry a chart forward between reads, until exact candles replace them', async (t) => {
  const { read, calls, recent } = history(t)
  recent.record('SOL', 1.5)
  t.mock.timers.tick(1000)
  const first = await read('SOL', '15m')
  t.mock.timers.tick(20000)
  recent.record('SOL', 1.7)
  t.mock.timers.tick(20000)
  recent.record('SOL', 1.6)
  const moved = await read('SOL', '15m')
  assert.deepEqual(moved.bars.at(-1).slice(0, 6), [now, 1.23456789, 2, 1, 1.6, 1])
  assert.equal(moved.updated, Date.now())
  // The copy as read stays intact, and readers a moment later share this one.
  assert.equal(first.bars.at(-1)[4], 1.5)
  recent.record('SOL', 1.61)
  assert.equal(await read('SOL', '15m'), moved)
  assert.equal(calls.length, 1)
  const minute = await read('SOL', '1m')
  // A new candle opens at the last close, as it does in the browser.
  t.mock.timers.tick(25000)
  recent.record('SOL', 1.61)
  t.mock.timers.tick(25000)
  recent.record('SOL', 2.5)
  const next = await read('SOL', '1m')
  assert.deepEqual(next.bars.at(-1), [now + 120, 1.61, 2.5, 1.61, 2.5, 0])
  assert.equal(next.bars.length, 1440)
  assert.equal(next.bars[0][0], minute.bars[1][0])
  assert.equal(calls.length, 2)
})

test('a break in live prices needs a new read instead of leaving a hole', async (t) => {
  const { read, calls, recent } = history(t)
  recent.record('SOL', 1.5)
  t.mock.timers.tick(1000)
  const first = await read('SOL', '1h')
  t.mock.timers.tick(30001)
  recent.record('SOL', 9)
  assert.equal(await read('SOL', '1h'), first)
  t.mock.timers.tick(300000)
  assert.equal((await read('SOL', '1h')).bars.at(-1)[4], 1.5)
  assert.equal(calls.length, 2)
})

test('six hours with every market open on four intervals stays within budget and never shows an old price', async (t) => {
  const { source, recent } = history(t)
  const { cost, dailyBudget } = birdeye('secret')
  let units = 0
  async function spent(symbol, frame, from, to) {
    units += cost((to - from) / frames[frame])
    return source.candles(symbol, frame, from, to)
  }
  const { read } = historyCache({ candles: spent, cost, dailyBudget }, recent, oneShare)
  const charts = symbols.flatMap((s) => ['1m', '15m', '1h', '1D'].map((f) => [s, f]))
  let oldest = 0
  for (let minute = 0; minute < 360; minute++) {
    for (const [symbol] of charts) recent.record(symbol, 1.5)
    t.mock.timers.tick(30000)
    for (const [symbol] of charts) recent.record(symbol, 1.5)
    for (const [symbol, frame] of charts) {
      const { bars, updated } = await read(symbol, frame)
      if (minute > 0) oldest = Math.max(oldest, Date.now() - updated)
      assert.ok(bars.at(-1)[0] + frames[frame] > Date.now() / 1000, frame)
    }
    t.mock.timers.tick(30000)
  }
  assert.ok(oldest <= 30000, 'oldest ' + oldest)
  // Six hours of refill, and the allowance a new server starts with.
  assert.ok(units > dailyBudget * 0.3 && units <= dailyBudget * 0.5, 'spent ' + units)
})

test('Birdeye requests exact ranges, keeps the key in a header and reports dollar volume', async (t) => {
  const item = { unix_time: now, o: 1, h: 3, l: 1, c: 2, v: 5, v_usd: 10 }
  const reply = { success: true, data: { items: [item] } }
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(reply))
  const source = birdeye('secret')
  assert.deepEqual(await source.candles('WIF', '4h', now - 60, now), [[now, 1, 3, 1, 2, 10, 2]])
  // Volumes that disagree with the candle fall back to its typical price.
  for (const v of [0, 0.5, 50]) {
    reply.data.items = [{ ...item, v }]
    assert.equal((await source.candles('WIF', '4h', now - 60, now))[0][6], 2)
  }
  const [url, { headers }] = fetch.mock.calls[0].arguments
  assert.equal(new URL(url).searchParams.get('type'), '4H')
  assert.equal(new URL(url).searchParams.get('address'), assets.WIF.mint)
  assert.ok(!url.includes('secret'))
  assert.equal(headers['X-API-KEY'], 'secret')
  assert.deepEqual([100, 101, 400, 1440, 5001].map(source.cost), [25, 30, 40, 75, Infinity])
  reply.success = false
  await assert.rejects(source.candles('WIF', '4h', 1, 2))
  assert.throws(() => marketData({ HELIUS_API_KEY: 'only one' }))
})

test('a burst over the Birdeye rate limit waits its turn instead of failing', async (t) => {
  let last = -Infinity
  const sent = []
  t.mock.method(globalThis, 'fetch', async () => {
    const time = performance.now()
    sent.push(time)
    if (time - last < 1000) return new Response(null, { status: 429 })
    last = time
    return Response.json({ success: true, data: { items: [] } })
  })
  const source = birdeye('secret')
  await Promise.all(['SOL', 'BTC', 'ETH', 'JUP'].map((s) => source.candles(s, '15m', 1, 2)))
  // One got through, three were refused, then each of those took a separate turn.
  assert.equal(sent.length, 7)
})

test('one network cannot spend the history budget for everyone else', async (t) => {
  const { read } = history(t, 1_200_000)
  const open = pageOf(now, 60)
  async function refused(reads) {
    const results = await Promise.allSettled(reads)
    const errors = results.filter((r) => r.status === 'rejected').map((r) => r.reason)
    assert.ok(errors.every((error) => error instanceof SpentError))
    return errors.length
  }
  const scroll = (network) =>
    Array.from({ length: 30 }, (_, i) => read('SOL', '1m', open - 1 - i, network))
  assert.equal(await refused(scroll('one')), 10)
  // Pages the server already holds are free, even for a network with nothing left.
  assert.equal((await read('SOL', '1m', open - 1, 'one')).bars.length, pageSize)
  assert.equal(await refused(scroll('two')), 0)

  // Anyone can open any chart until the budget is half spent. Then each network has a share.
  const every = symbols.flatMap((symbol) => Object.keys(frames).map((frame) => [symbol, frame]))
  const loaded = every.length - (await refused(every.map(([s, f]) => read(s, f, undefined, 'one'))))
  assert.ok(loaded > 100 && loaded < 200, 'loaded ' + loaded)
  assert.equal((await read(...every[0], undefined, 'one')).bars.length, 1440)
  assert.equal(await refused(every.slice(-30).map(([s, f]) => read(s, f, undefined, 'two'))), 0)
  assert.equal(console.error.mock.callCount(), 0)
})

test('charts sent ahead are read once per market, and never once the budget runs low', async (t) => {
  const { read, held, anticipate, calls } = history(t, 10000)
  assert.equal(held('SOL', '1h'), undefined)
  assert.equal((await anticipate('SOL', '1h')).bars.length, 400)
  t.mock.timers.tick(3600000)
  // Past due, so only someone opening it is worth another read.
  assert.equal(held('SOL', '1h', true), undefined)
  assert.equal((await anticipate('SOL', '1h')).bars.length, 400)
  assert.equal(calls.length, 1)
  await read('BTC', '1h')
  await read('ETH', '1h')
  assert.equal(await anticipate('JUP', '1h'), undefined)
  assert.equal(calls.length, 3)
})

test('an interval in use fills in its other markets one at a time, within the budget', async (t) => {
  const everyone = history(t, 1_200_000)
  const loaded = ({ held }) => listed.filter((symbol) => held(symbol, '1h')).length
  everyone.fill('1h')
  everyone.fill('1h')
  await settle()
  assert.equal(loaded(everyone), listed.length)
  assert.equal(everyone.calls.length, listed.length)
  // Nothing is read twice, even once it is past due.
  t.mock.timers.tick(3600000)
  everyone.fill('1h')
  await settle()
  assert.equal(everyone.calls.length, listed.length)
})

test('filling in an interval leaves budget for the market someone opens, and carries on after', async (t) => {
  const { read, held, anticipate, fill, calls } = history(t, 10000)
  fill('1h')
  await settle()
  const first = calls.length
  assert.ok(first > 0 && first < listed.length, 'read ' + first)
  fill('1h')
  await settle()
  assert.equal(calls.length, first)
  assert.ok(await anticipate('BTC', '5m'))
  t.mock.timers.tick(6 * 3600000)
  await read('SOL', '1h')
  fill('1h')
  await settle()
  assert.ok(calls.length > first + 2)
  assert.ok(held(listed[first], '1h'))
})

test('a spent budget for older candles asks visitors to wait, and is not a server error', async (t) => {
  const market = demoMarket()
  const spent = async () => {
    throw new SpentError()
  }
  const server = createAppServer(
    { fetch: () => new Response('app') },
    {},
    { market: { ...market, history: { ...market.history, read: spent } } },
  )
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => (server.closeAllConnections(), server.close()))
  const page = pageOf(Date.now() / 1000, 900) - 1
  const url = `http://127.0.0.1:${server.address().port}/api/candles/SOL/15m/${page}`
  const { status, headers } = await fetch(url, { headers: { 'sec-fetch-site': 'same-origin' } })
  assert.equal(status, 429)
  assert.equal(headers.get('retry-after'), '5')
})

test('the server streams prices and serves compressed, revalidated history to its own pages only', async (t) => {
  const market = demoMarket()
  const server = createAppServer({ fetch: () => new Response('app') }, {}, { market })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => (server.closeAllConnections(), server.close()))
  const base = 'http://127.0.0.1:' + server.address().port
  const own = { 'sec-fetch-site': 'same-origin' }
  const stream = await fetch(base + '/api/prices', { headers: own })
  assert.equal(stream.headers.get('content-type'), 'text/event-stream')
  assert.equal(stream.headers.get('cache-control'), 'no-store')
  let text = ''
  const sent = {}
  for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
    text += chunk
    for (const [, event = 'prices', data] of text.matchAll(/(?:event: (\w+)\n)?data: ({.+)\n\n/g))
      sent[event] = Object.keys(JSON.parse(data)).sort()
    if (sent.prices && sent.opens?.length === symbols.length) break
  }
  const every = [...symbols].sort()
  assert.deepEqual(sent, {
    shares: every.filter((s) => assets[s].stock),
    prices: every,
    opens: every,
  })

  const path = base + '/api/candles/SOL/15m'
  const first = await fetch(path, { headers: own })
  assert.equal(first.headers.get('content-encoding'), 'gzip')
  const { bars, averages, warmup, updated } = await first.json()
  assert.ok(bars.every((b) => b.length === 6))
  assert.equal(averages.length, 400)
  assert.equal(warmup.length, 250)
  assert.equal(bars.length, 400)
  assert.ok(Date.now() - updated < 5000)
  const headers = { ...own, 'if-none-match': first.headers.get('etag') }
  assert.equal((await fetch(path, { headers })).status, 304)
  assert.equal(first.headers.get('cache-control'), 'no-cache')
  // Cloudflare compresses replies again and drops any tag that isn't weak.
  assert.match(first.headers.get('etag'), /^W\//)

  const ahead = async (name) => (await fetch(base + '/api/charts/' + name, { headers: own })).json()
  const intervals = await ahead('BTC')
  assert.deepEqual(Object.keys(intervals), Object.keys(frames))
  assert.ok(Object.values(intervals).every((c) => c.bars.length === 160 && c.warmup.length === 250))
  // Only what the server already has. It reads the rest for the next reply.
  assert.deepEqual(Object.keys(await ahead('1m')), ['BTC'])
  await settle()
  assert.deepEqual(
    listed.filter((symbol) => !market.history.held(symbol, '1m')),
    [],
  )

  const page = pageOf(bars[0][0], 900) - 1
  const older = await fetch(path + '/' + page, { headers: own })
  assert.match(older.headers.get('cache-control'), /max-age/)
  assert.equal((await older.json()).bars.at(-1)[0] + 900, pageStart(page + 1, 900))
  for (const [target, options, status] of [
    ['/api/candles/HNT/15m', {}, 404],
    ['/api/candles/SOL/2m', {}, 404],
    ['/api/candles/SOL/15m', { method: 'POST' }, 405],
    ['/api/prices', { headers: { 'sec-fetch-site': 'cross-site' } }, 403],
    ['/api/charts/SOL', { headers: { 'sec-fetch-site': 'cross-site' } }, 403],
    ['/api/charts/HNT', {}, 404],
    ['/api/candles/SOL/15m/x', {}, 200],
    // Before Solana existed, and in the future.
    ['/api/candles/SOL/15m/1', {}, 404],
    ['/api/candles/SOL/15m/999999', {}, 404],
  ])
    assert.equal((await fetch(base + target, options)).status, status, target)
  await settle()
})

test('a price stream ends within minutes, at its own moment, and asks the browser straight back', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const chances = [0, 0.5, 0]
  t.mock.method(Math, 'random', () => chances.shift() ?? 0)
  const viewers = new Set()
  const prices = {
    get viewers() {
      return viewers.size
    },
    watch(send) {
      viewers.add(send)
      return () => viewers.delete(send)
    },
  }
  const route = marketRoutes({ prices })
  const open = () => {
    const req = Object.assign(new EventEmitter(), { method: 'GET', headers: {} })
    const res = Object.assign(new EventEmitter(), {
      writableLength: 0,
      writeHead: () => res,
      write: () => true,
      end: t.mock.fn(() => assert.equal(viewers.has(res.send), false)),
    })
    const before = new Set(viewers)
    route(req, res, '/api/prices')
    res.send = [...viewers].find((send) => !before.has(send))
    return res
  }
  const later = open()
  const sooner = open()
  t.mock.timers.tick(2 * 60_000 - 1)
  assert.equal(sooner.end.mock.callCount(), 0)
  t.mock.timers.tick(1)
  assert.deepEqual(sooner.end.mock.calls[0].arguments, ['retry: 250\n\n'])
  assert.equal(later.end.mock.callCount(), 0)
  t.mock.timers.tick(3 * 60_000)
  assert.equal(later.end.mock.callCount(), 1)
  // Someone who left has nothing to end.
  const gone = open()
  gone.emit('close')
  t.mock.timers.tick(5 * 60_000)
  assert.equal(gone.end.mock.callCount(), 0)
})

test('a full server hands over current prices and asks the browser back in a few seconds', (t) => {
  t.mock.method(Math, 'random', () => 0.5)
  const leave = t.mock.fn()
  const prices = {
    viewers: traffic.priceStreams,
    watch(send) {
      send('data: {"SOL":150}\n\n')
      return leave
    },
  }
  const sent = []
  const res = {
    writeHead: (code) => sent.push(code),
    write: (text) => sent.push(text),
    end: t.mock.fn(),
  }
  marketRoutes({ prices })({ method: 'GET', headers: {} }, res, '/api/prices')
  assert.deepEqual(sent, [200, 'retry: 4000\n\n', 'data: {"SOL":150}\n\n'])
  assert.equal(leave.mock.callCount(), 1)
  assert.equal(res.end.mock.callCount(), 1)
})
