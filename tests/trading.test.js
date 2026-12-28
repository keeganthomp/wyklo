import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getProgramDerivedAddress } from '@solana/addresses'
import { getBase58Decoder, getBase58Encoder } from '@solana/codecs-strings'
import { trade } from '../server/trading/trade.ts'
import { sqlClaims } from '../server/trading/claims.ts'
import { sanctions } from '../server/trading/sanctions.ts'
import { assets, listed, nameParts, symbols } from '../src/market/assets.ts'
import { closedIn } from '../server/trading/regions.ts'
import { database } from './db.mjs'
import { emptyMessage } from './transaction.mjs'
import { balancesAfter, positions, updateBasis } from '../src/trading/positions.ts'

const random = () => crypto.getRandomValues(new Uint8Array(32))
const status = (code) => (e) => e.status === code
function trading(changes) {
  const db = database()
  return { db, claims: sqlClaims(db), barred: () => false, ...changes }
}
const state = (env, body) => trade(env, { op: 'status', intent: body.intent })
// Random ephemeral key and inert messages, with as many addresses as a long route. No outbound requests.
async function fixture() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify'])
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', publicKey))
  const taker = getBase58Decoder().decode(pub)
  return async (cosigned = false) => {
    const msg = emptyMessage(pub, random(), Array.from({ length: 63 }, random))
    if (cosigned) msg[1] = 2
    const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', privateKey, msg))
    const wire = Uint8Array.from([...msg, ...sig, ...(cosigned ? new Uint8Array(64) : [])])
    return {
      signature: getBase58Decoder().decode(sig),
      body: {
        op: 'market',
        intent: crypto.randomUUID(),
        requestId: crypto.randomUUID(),
        taker,
        signedTransaction: Buffer.from(wire).toString('base64'),
        symbol: 'SOL',
        buy: true,
        cents: 5000,
      },
    }
  }
}
const single = async () => (await fixture())()

test('independent clients with matching terms dispatch exactly once despite fresh quotes', async (t) => {
  const env = trading()
  const create = await fixture()
  const orders = await Promise.all(Array.from({ length: 100 }, create))
  const post = t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    assert.equal(url, 'https://api.jup.ag/swap/v2/execute')
    const { signedTransaction } = JSON.parse(body)
    const { signature } = orders.find((o) => o.body.signedTransaction === signedTransaction)
    return Response.json({ signature, status: 'Success', code: 0 })
  })
  const results = await Promise.all(orders.map((o) => trade(env, o.body)))
  assert.equal(results.filter((r) => r.status === 'Repeated').length, 99)
  const winner = orders[results.findIndex((r) => r.status === 'Success')]
  assert.deepEqual(await state(env, winner.body), { state: 'confirmed', signature: winner.signature })
  assert.equal(post.mock.callCount(), 1)
  const row = await env.db.prepare('SELECT * FROM intents').bind().first()
  for (const field of ['taker', 'intent', 'requestId', 'signedTransaction'])
    assert.ok(!JSON.stringify(row).includes(winner.body[field]))
})

test('lost response cannot be replayed by intent, message or request, even with changed metadata', async (t) => {
  const env = trading()
  const create = await fixture()
  const { body } = await create()
  const post = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('dropped')
  })
  await assert.rejects(trade(env, body), /dropped/)
  for (const field of ['intent', 'signedTransaction', 'requestId']) {
    const other = (await create()).body
    const result = await trade(env, { ...other, [field]: body[field], cents: 4000 })
    assert.deepEqual(result, { status: 'Repeated' })
  }
  assert.equal(post.mock.callCount(), 1)
})

test('unsigned or shared payloads, unknown markets and unknown calls fail before network', async (t) => {
  const env = trading()
  const create = await fixture()
  const { body } = await create()
  const wire = Buffer.from(body.signedTransaction, 'base64')
  wire[1] ^= 1
  t.mock.method(globalThis, 'fetch', () => assert.fail())
  for (const bad of [
    { ...body, signedTransaction: Buffer.from(wire).toString('base64') },
    (await create(true)).body,
    { ...body, symbol: 'NOPE' },
    { ...body, cents: 0 },
    { ...body, cents: 1.5 },
    { op: 'rpc', address: body.taker, method: 'sendTransaction' },
    { op: 'balances', address: 'nobody' },
    { op: 'status', intent: 'short' },
  ])
    await assert.rejects(trade(env, bad), status(400))
})

test('a barred wallet can neither read balances nor place an order', async (t) => {
  const { body } = await single()
  const env = trading({ barred: (address) => address === body.taker })
  t.mock.method(globalThis, 'fetch', () => assert.fail())
  await assert.rejects(trade(env, body), status(451))
  await assert.rejects(trade(env, { op: 'balances', address: body.taker }), status(451))
  assert.equal((await state(env, body)).state, 'missing')
})

test('stocks trade only where their issuer allows them, and everything else trades anywhere', async (t) => {
  const { body } = await single()
  t.mock.method(globalThis, 'fetch', () => assert.fail())
  const stocks = symbols.filter((s) => assets[s].stock)
  // Nobody can say where these are.
  for (const country of [undefined, '', 'XX', 'T1']) assert.deepEqual(closedIn(country), stocks)
  assert.deepEqual(closedIn('US'), stocks)
  assert.deepEqual(closedIn('PR'), stocks)
  assert.deepEqual(closedIn('CH'), [])
  const issuers = (country) => new Set(closedIn(country).map((s) => nameParts(s)[1]))
  assert.deepEqual(issuers('CA'), new Set(['xStocks']))
  assert.deepEqual(issuers('JP'), new Set(['Backpack Securities']))
  // An issuer without rules would be closed here too.
  assert.ok(!closedIn('CH').some((s) => listed.includes(s)))

  const env = trading({ country: 'US' })
  assert.deepEqual(await trade(env, { op: 'closed' }), stocks)
  for (const buy of [true, false])
    await assert.rejects(trade(env, { ...body, symbol: 'NVDA', buy }), status(451))
  assert.equal((await state(env, body)).state, 'missing')
})

test('the sanctions list starts with known wallets and only takes a sound update', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1 })
  const [old, fresh] = ['42RLPACwZPx3vYYmxSueqsogfynBDqXK298EDsNoyoHi', '1'.repeat(32)]
  const answers = [
    () => Promise.reject(Error('offline')),
    () => new Response('<html>'),
    () => new Response(''),
    () => new Response(old + '\n' + fresh, { status: 500 }),
    () => new Response(fresh + '\n'),
  ]
  const load = t.mock.method(globalThis, 'fetch', async () => answers.shift()())
  const barred = sanctions()
  const settle = () => new Promise(setImmediate)
  while (answers.length) {
    await settle()
    assert.ok(barred(old) && !barred(fresh))
    t.mock.timers.tick(10 * 60_000)
    barred(old)
  }
  await settle()
  assert.ok(barred(fresh) && !barred(old))
  // The next one is a day away.
  t.mock.timers.tick(23 * 3600_000)
  barred(old)
  assert.equal(load.mock.callCount(), 5)
})

test('only a clear refusal frees an order to be placed again', async (t) => {
  const key = crypto.randomUUID()
  const env = trading({ JUPITER_API_KEY: key })
  const create = await fixture()
  let reply
  t.mock.method(globalThis, 'fetch', async (_, { headers }) => {
    assert.equal(headers['x-api-key'], key)
    return reply()
  })
  for (const refused of [
    () => Response.json({ status: 'Failed', code: -2 }),
    () => new Response(null, { status: 400 }),
    () => new Response(null, { status: 429 }),
  ]) {
    reply = refused
    const { body } = await create()
    assert.deepEqual(await trade(env, body), { status: 'Refused' })
    assert.deepEqual(await state(env, body), { state: 'missing' })
  }
  // It may have been sent, so the same order has to wait until someone knows.
  reply = () => Response.json({ status: 'Failed', code: -1000 })
  const { body } = await create()
  assert.deepEqual(await trade(env, body), { status: 'Unconfirmed' })
  assert.deepEqual(await state(env, body), { state: 'pending' })
  assert.deepEqual(await trade(env, (await create()).body), { status: 'Repeated' })
  // A receipt for some other transaction is no receipt.
  reply = () => Response.json({ status: 'Success', code: 0, signature: 'other' })
  const { body: larger } = await create()
  await assert.rejects(trade(env, { ...larger, cents: 6000 }), status(502))
  assert.deepEqual(await state(env, larger), { state: 'pending' })
})

test('Solana settles an order that Jupiter lost track of', async (t) => {
  const env = trading()
  const create = await fixture()
  const limit = 1000
  let height
  let landed
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.includes('jup.ag')) throw Error('dropped')
    const { method, params } = JSON.parse(options.body)
    if (method === 'getBlockHeight') {
      assert.equal(params[0].commitment, 'finalized')
      return Response.json({ result: height })
    }
    assert.equal(method, 'getSignatureStatuses')
    return Response.json({ result: { value: [landed] } })
  })
  async function lost(cents) {
    const { body, signature } = await create()
    await assert.rejects(trade(env, { ...body, cents }))
    const ask = () =>
      trade(env, { op: 'status', intent: body.intent, signature, lastValidBlockHeight: limit })
    return { body, signature, ask }
  }
  const first = await lost(100)
  // Not seen yet, and there is still time for it to land.
  ;[height, landed] = [limit + 40, null]
  assert.deepEqual(await first.ask(), { state: 'pending' })
  // Seen, but it could still be undone.
  landed = { confirmationStatus: 'confirmed', err: null }
  assert.deepEqual(await first.ask(), { state: 'pending' })
  landed = { confirmationStatus: 'finalized', err: null }
  const confirmed = { state: 'confirmed', signature: first.signature }
  assert.deepEqual(await first.ask(), confirmed)
  assert.deepEqual(await state(env, first.body), confirmed)

  const failed = await lost(200)
  landed = { confirmationStatus: 'finalized', err: { InstructionError: [0, 'Custom'] } }
  assert.deepEqual(await failed.ask(), { state: 'failed' })
  const expired = await lost(300)
  ;[height, landed] = [limit + 41, null]
  assert.deepEqual(await expired.ask(), { state: 'failed' })
  for (const bad of ['', 'nope', 5])
    await assert.rejects(
      trade(env, { op: 'status', intent: first.body.intent + 'x', signature: bad }),
      status(400),
    )
})

test('balances come from one read of the accounts a wallet would hold them in', async (t) => {
  const env = trading({ HELIUS_API_KEY: 'test-only' })
  const { body } = await single()
  const calls = []
  let asked
  const amount = (n) => {
    const bytes = Buffer.alloc(8)
    bytes.writeBigUInt64LE(n)
    return { lamports: 2039280, data: [bytes.toString('base64'), 'base64'] }
  }
  let accounts
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const { method, params } = JSON.parse(options.body)
    calls.push(method)
    const [addresses, { dataSlice }] = params
    assert.equal(addresses[0], body.taker)
    asked = [...addresses]
    assert.equal(new Set(addresses).size, addresses.length)
    assert.deepEqual(dataSlice, { offset: 64, length: 8 })
    return Response.json({ result: { value: Object.assign(addresses.fill(null), accounts) } })
  })
  const read = () => trade(env, { op: 'balances', address: body.taker })
  accounts = [{ lamports: 1500000000, data: ['', 'base64'] }, amount(9007199254740993n)]
  const held = await read()
  assert.equal(held.SOL, '1500000000')
  assert.equal(held.USD, '9007199254740993')
  assert.equal(held.BTC, '0')
  // Newer tokens are held in accounts of their own program.
  const encode = getBase58Encoder().encode
  const accountOf = async (symbol, program) => {
    const seeds = [body.taker, program, assets[symbol].mint].map((key) => encode(key))
    const programAddress = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
    return (await getProgramDerivedAddress({ programAddress, seeds }))[0]
  }
  const newer = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
  for (const symbol of ['NVDA', 'PUMP'])
    assert.ok(asked.includes(await accountOf(symbol, newer)), symbol)
  const original = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
  assert.ok(asked.includes(await accountOf('JUP', original)))
  for (const symbol of symbols) assert.ok(symbol in held, symbol)
  // A new wallet has no accounts at all.
  accounts = []
  assert.ok(Object.values(await read()).every((units) => units === '0'))
  assert.deepEqual(calls, ['getMultipleAccounts', 'getMultipleAccounts'])
})

test('distinct deliberate orders can proceed after cooldown, but original IDs are still retired', async () => {
  const { db, claims } = trading()
  const entry = (i) => ({ id: 'i' + i, request: 'r' + i, message: 'm' + i, fingerprint: 'same' })
  assert.ok(await claims.claim(entry(1), 10))
  await db.prepare('UPDATE intents SET completed=100').bind().run()
  assert.equal(await claims.claim(entry(2), 2000), false)
  assert.ok(await claims.claim(entry(2), 3101))
  assert.equal(await claims.claim(entry(1), 999999), false)
})

test('a disconnected client leaves the server saving its receipt without storing signed bytes', async (t) => {
  const env = trading()
  const { body, signature } = await single()
  const queued = []
  const network = Promise.withResolvers()
  const sent = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', async () => {
    sent.resolve()
    return network.promise
  })
  const request = trade(env, body, { waitUntil: (task) => queued.push(task) })
  await sent.promise
  assert.ok(queued.length)
  assert.equal((await state(env, body)).state, 'pending')
  network.resolve(
    Response.json({ status: 'Success', code: 0, signature, signedTransaction: body.signedTransaction }),
  )
  await Promise.all(queued)
  assert.equal((await state(env, body)).state, 'confirmed')
  assert.equal((await request).signedTransaction, undefined)
})

test('average cost only applies to matching balances', () => {
  const book = {}
  const order = { symbol: 'ETH', buy: true }
  updateBasis(book, order, { inputAmountResult: '1500000000', outputAmountResult: '100000000' })
  updateBasis(book, order, { inputAmountResult: '2500000000', outputAmountResult: '100000000' })
  updateBasis(
    book,
    { ...order, buy: false },
    { inputAmountResult: '100000000', outputAmountResult: '2400000000' },
  )
  assert.deepEqual(book.ETH, { atoms: '100000000', cost: 2000, realized: 400 })
  const position = (ETH) => positions({ ETH }, book, () => ({ mark: 2100, per: 1 }))[0]
  assert.equal(position('100000000').cost, 2000)
  assert.equal(position('100000000').value, 2100)
  assert.equal(position('110000000').cost, undefined)
})

test('a receipt moves the balances it names, and nothing else', () => {
  const held = { USD: '100000000', SOL: '5', NVDA: '7' }
  const receipt = { totalInputAmount: '40000000', totalOutputAmount: '30' }
  const buy = { symbol: 'NVDA', buy: true }
  assert.deepEqual(balancesAfter(held, buy, receipt), { USD: '60000000', SOL: '5', NVDA: '37' })
  const sold = { totalInputAmount: '9', totalOutputAmount: '30' }
  const after = balancesAfter(held, { ...buy, buy: false }, sold)
  assert.deepEqual(after, { USD: '100000030', SOL: '5', NVDA: '0' })
  assert.equal(balancesAfter(held, buy, {}), held)
})

test('a stock is held in shares, and a split changes neither its cost nor its worth', () => {
  const book = {}
  const order = { symbol: 'NVDA', buy: true }
  updateBasis(book, order, { inputAmountResult: '200000000', outputAmountResult: '100000000' })
  const position = (mark, per) => positions({ NVDA: '100000000' }, book, () => ({ mark, per }))[0]
  for (const [mark, per] of [
    [200, 1.05],
    [20, 10.5],
  ]) {
    const { units, value, cost } = position(mark, per)
    assert.deepEqual([units, value, cost], [per, 210, 200])
  }
})

test('portfolio matches exact units above 2^53 and preserves earlier realized gains when coverage is lost', () => {
  const book = {}
  const order = { symbol: 'BONK', buy: true }
  const raw = 9007199254740993n
  const cost = (n) => positions({ BONK: String(n) }, book, () => ({ mark: 0.000001, per: 1 }))[0].cost
  updateBasis(book, order, { totalInputAmount: '1000000000', totalOutputAmount: String(raw) })
  assert.equal(cost(raw), 1000)
  assert.equal(cost(raw - 1n), undefined)
  const sale = { ...order, buy: false }
  updateBasis(book, sale, { totalInputAmount: String(raw - 1n), totalOutputAmount: '1800000000' })
  assert.equal(book.BONK.atoms, '1')
  assert.ok(cost(1n) > 0)
  const gain = book.BONK.realized
  assert.ok(Math.abs(gain - 800) < 1e-10)
  updateBasis(book, sale, { totalInputAmount: '5', totalOutputAmount: '1' })
  assert.equal(book.BONK.realized, gain)
  assert.equal(cost(1n), undefined)
})

test('legacy positions migrate on the first fill', () => {
  const book = { SOL: { units: 0.3, cost: 30, realized: 1 } }
  updateBasis(
    book,
    { symbol: 'SOL', buy: false },
    { totalInputAmount: '100000000', totalOutputAmount: '20000000' },
  )
  assert.deepEqual(book.SOL, { atoms: '200000000', cost: 20, realized: 11 })
})
