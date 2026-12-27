import assert from 'node:assert/strict'
import { test } from 'node:test'
import { historyCache } from '../server/market/history.ts'
import { recentPrices } from '../server/market/recent.ts'
import { sharedCharts } from '../server/market/shared.ts'
import { assets, listed } from '../src/market/assets.ts'
import { frames } from '../src/market/timeline.ts'
import { oneShare } from './demo-market.mjs'
import { connect, withFirestore } from './firestore.mjs'

const now = 1800057600
const settle = () => new Promise(setImmediate)
// Packing a chart happens on another thread, so wait for its result.
async function until(done) {
  for (let i = 0; i < 5000 && !done(); i++) await settle()
  assert.ok(done())
}

// Just enough of Firestore for one document per chart.
function memory() {
  const docs = new Map()
  const counts = { reads: 0 }
  const db = {
    collection: () => ({
      doc: (id) => ({
        async get() {
          counts.reads++
          return { data: () => docs.get(id) }
        },
        async set(data) {
          docs.set(id, data)
        },
      }),
    }),
  }
  return { docs, counts, open: async () => db }
}

function setup(t, apis = ['Date']) {
  t.mock.timers.enable({ apis, now: now * 1000 + 30000 })
  t.mock.method(console, 'error', () => {})
  const info = t.mock.method(console, 'info', () => {})
  const store = memory()
  // A server of its own, with its own provider allowance.
  function server({ open = store.open, shares = oneShare, dailyBudget = 1_200_000 } = {}) {
    const calls = []
    const source = {
      dailyBudget,
      cost: (n) => n,
      async candles(symbol, frame, from, to) {
        calls.push(Math.round((to - from) / frames[frame]))
        const step = frames[frame]
        const first = Math.ceil(from / step) * step
        return Array.from({ length: Math.floor((to - first) / step) + 1 }, (_, i) => [
          first + i * step,
          1.2,
          2,
          1,
          1.5,
          calls.length,
          1.4,
        ])
      },
    }
    const recent = recentPrices()
    return { calls, recent, ...historyCache(source, recent, shares, sharedCharts(open)) }
  }
  return { ...store, info, server }
}

test('a new release starts with every chart the last one read, for free', async (t) => {
  const { server, docs } = setup(t)
  const before = server()
  const chart = await before.read('SOL', '1h')
  await before.fill('1h')
  await until(() => docs.size === listed.length)

  // Even with nothing to spend.
  const after = server({ dailyBudget: 1 })
  assert.deepEqual((await after.read('SOL', '1h')).bars, chart.bars)
  await after.fill('1h')
  assert.ok(listed.every((symbol) => after.held(symbol, '1h')))
  assert.ok(await after.anticipate('SOL', '1h'))
  assert.equal(after.calls.length, 0)
})

test('a chart that is due only reads its newest candles, and the other server gets them too', async (t) => {
  const { server, docs } = setup(t)
  const [one, two] = [server(), server()]
  await one.read('SOL', '1h')
  await until(() => docs.size === 1)
  const [[id, first]] = docs
  t.mock.timers.tick(600000)
  await two.read('SOL', '1h')
  assert.deepEqual(two.calls, [99])
  await until(() => docs.get(id) !== first)
  const { updated } = two.held('SOL', '1h')
  t.mock.timers.tick(1000)
  assert.equal((await one.read('SOL', '1h')).updated, updated)
  assert.deepEqual(one.calls, [650])
})

test('a thousand readers look for a shared copy once, and a missing one is not asked for again at once', async (t) => {
  const { server, counts } = setup(t)
  const { read, anticipate } = server({ dailyBudget: 4 })
  const all = await Promise.allSettled(Array.from({ length: 1000 }, () => read('SOL', '1h')))
  assert.ok(all.every((r) => r.status === 'rejected'))
  assert.equal(await anticipate('SOL', '1h'), undefined)
  assert.equal(counts.reads, 1)
  t.mock.timers.tick(30000)
  await anticipate('SOL', '1h')
  assert.equal(counts.reads, 2)
})

test('every candle is read again after a day, and an older copy is ignored', async (t) => {
  const { server, docs } = setup(t)
  const one = server()
  await one.read('SOL', '1D')
  await until(() => docs.size === 1)
  const [stored] = docs.values()
  assert.equal(stored.expiresAt - stored.whole, 86400000)
  t.mock.timers.tick(43200000)
  await one.read('SOL', '1D')
  t.mock.timers.tick(43200000)
  const two = server({ dailyBudget: 1 })
  // The refresh halfway did not make the older candles any newer.
  await assert.rejects(two.read('SOL', '1D'), /budget/)
  await one.read('SOL', '1D')
  assert.deepEqual(one.calls, [650, 99, 650])
})

test('a copy from before a split, or for another token, is never shown', async (t) => {
  const { server, docs } = setup(t)
  const one = server()
  await one.read('NVDA', '1h')
  await until(() => docs.size === 1)
  assert.deepEqual([...docs.keys()], [assets.NVDA.mint + '-1h'])
  const two = server({ shares: { ...oneShare, per: () => 10 } })
  assert.equal((await two.read('NVDA', '1h')).bars[0][4], 0.15)
  assert.deepEqual(two.calls, [650])
})

test('a damaged copy or a failing database costs one ordinary read and no error', async (t) => {
  const { server, docs, info } = setup(t)
  await server().read('SOL', '1h')
  await until(() => docs.size === 1)
  const [[id, stored]] = docs
  docs.set(id, { ...stored, body: Buffer.from('not a chart') })
  const damaged = server()
  assert.equal((await damaged.read('SOL', '1h')).bars.length, 400)
  assert.equal(damaged.calls.length, 1)

  info.mock.resetCalls()
  const open = t.mock.fn(() => Promise.reject(Error('secret address')))
  const broken = server({ open })
  for (const symbol of ['SOL', 'BTC', 'ETH']) assert.ok(await broken.read(symbol, '1h'))
  assert.equal(broken.calls.length, 3)
  // The others do not wait for it, and the reason stays out of the logs.
  assert.equal(open.mock.callCount(), 1)
  assert.deepEqual(info.mock.calls[0].arguments, ['Shared charts are unavailable.'])
  assert.equal(info.mock.callCount(), 1)
  assert.equal(console.error.mock.callCount(), 0)
  t.mock.timers.tick(10000)
  await broken.read('JUP', '1h')
  assert.equal(open.mock.callCount(), 2)
})

test('a database that never answers holds a chart up once, for a moment', async (t) => {
  const { server } = setup(t, ['Date', 'setTimeout'])
  const stuck = server({ open: () => new Promise(() => {}) })
  const reading = stuck.read('SOL', '1h')
  await settle()
  assert.equal(stuck.calls.length, 0)
  t.mock.timers.tick(1500)
  assert.equal((await reading).bars.length, 400)
  assert.equal((await stuck.read('BTC', '1h')).bars.length, 400)
})

test('a slow save in the background never stops the next chart loading', async (t) => {
  const { server, docs, open, info } = setup(t, ['Date', 'setTimeout'])
  await server().read('SOL', '1h')
  await until(() => docs.size === 1)
  const db = await open()
  // It reads like any other, but a save never finishes.
  const slow = {
    collection: () => ({
      doc: (id) => ({ ...db.collection().doc(id), set: () => new Promise(() => {}) }),
    }),
  }
  const next = server({ open: async () => slow })
  await next.read('BTC', '1h')
  t.mock.timers.tick(2000)
  await settle()
  await next.read('SOL', '1h')
  assert.equal(next.calls.length, 1)
  assert.equal(info.mock.callCount(), 0)
})

test('Firestore keeps the exact chart between servers', withFirestore, async (t) => {
  const db = await connect()
  t.after(() => db.terminate())
  const charts = sharedCharts(async () => db)
  const time = Math.floor(Date.now() / 60000) * 60
  // The longest chart there is.
  const bars = Array.from({ length: 1440 }, (_, i) => {
    const price = 100 + Math.random()
    return [time - (1439 - i) * 60, price, price + 1, price - 1, price, Math.random() * 1e6, price]
  })
  const warmup = Array.from({ length: 250 }, () => 100 + Math.random())
  const copy = { updated: Date.now(), whole: Date.now() - 1000, per: 1.0374, bars, warmup }
  await charts.save('SOL', '1m', copy)
  assert.deepEqual(await charts.load('SOL', '1m'), copy)
  assert.equal(await charts.load('BTC', '1m'), undefined)
  const doc = await db
    .collection('charts')
    .doc(assets.SOL.mint + '-1m')
    .get()
  assert.equal(doc.get('expiresAt').toMillis(), copy.whole + 86400000)
})
