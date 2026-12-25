import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getBase58Decoder } from '@solana/codecs-strings'
import { trade, claim } from '../worker/trading.ts'
import { database } from './db.mjs'
import { emptyMessage } from './transaction.mjs'
import { budget, sample, metrics, measureReceipt } from '../src/trading/execution.ts'
import { positions, updateBasis } from '../src/trading/positions.ts'
import { assets, usdc } from '../src/market/assets.ts'
import { triggerTarget, termsFor, createTrigger, cancelTrigger } from '../src/trading/triggers.ts'

const random = () => crypto.getRandomValues(new Uint8Array(32))
// Random ephemeral key and inert messages, with as many addresses as a long route. No outbound requests.
async function fixture() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify'])
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', publicKey))
  const taker = getBase58Decoder().decode(pub)
  return async () => {
    const msg = emptyMessage(pub, random(), Array.from({ length: 63 }, random))
    const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', privateKey, msg))
    const wire = Uint8Array.from([...msg, ...sig])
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
test('independent clients with matching terms dispatch exactly once despite fresh quotes', async (t) => {
  const env = { DB: database() }
  const create = await fixture()
  const orders = await Promise.all(Array.from({ length: 100 }, create))
  const post = t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    assert.equal(url, 'https://api.jup.ag/swap/v2/execute')
    const { signedTransaction } = JSON.parse(body)
    const { signature } = orders.find((o) => o.body.signedTransaction === signedTransaction)
    return Response.json({ signature, status: 'Success', code: 0 })
  })
  const results = await Promise.all(orders.map((o) => trade(env, o.body)))
  assert.equal(results.filter((r) => r.blocked).length, 99)
  const winner = orders[results.findIndex((r) => r.signature)]
  const receipt = await trade(env, { op: 'status', intent: winner.body.intent })
  assert.deepEqual(receipt, { confirmed: true, signature: winner.signature })
  assert.equal(post.mock.callCount(), 1)
  const row = await env.DB.prepare('SELECT * FROM intents').bind().first()
  for (const field of ['taker', 'intent', 'requestId', 'signedTransaction'])
    assert.ok(!JSON.stringify(row).includes(winner.body[field]))
})
test('lost response cannot be replayed by intent, message or request, even with changed metadata', async (t) => {
  const env = { DB: database() }
  const create = await fixture()
  const { body } = await create()
  const post = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('dropped')
  })
  await assert.rejects(trade(env, body), /dropped/)
  for (const field of ['intent', 'signedTransaction', 'requestId']) {
    const other = (await create()).body
    const result = await trade(env, { ...other, [field]: body[field], cents: 4000 })
    assert.equal(result.blocked, true)
  }
  assert.equal(post.mock.callCount(), 1)
})
test('unsigned payloads, arbitrary upstream URLs and RPC methods fail before network', async (t) => {
  const env = { DB: database() }
  const { body } = await (await fixture())()
  const wire = Buffer.from(body.signedTransaction, 'base64')
  wire[1] ^= 1
  const post = t.mock.method(globalThis, 'fetch', () => assert.fail())
  for (const bad of [
    { ...body, signedTransaction: Buffer.from(wire).toString('base64') },
    { op: 'trigger', path: 'https://example.org' },
    { op: 'rpc', address: body.taker, method: 'sendTransaction' },
  ])
    await assert.rejects(trade(env, bad), (e) => e.status === 400)
  assert.equal(post.mock.callCount(), 0)
})
test('distinct deliberate orders can proceed after cooldown, but original IDs are still retired', async () => {
  const db = database()
  const entry = (i) => ({ id: 'i' + i, request: 'r' + i, message: 'm' + i, fingerprint: 'same' })
  assert.ok(await claim(db, entry(1), 10))
  await db.prepare('UPDATE intents SET completed=100').bind().run()
  assert.equal(await claim(db, entry(2), 2000), false)
  assert.ok(await claim(db, entry(2), 3101))
  assert.equal(await claim(db, entry(1), 999999), false)
})
test('wallet-bound quick budget counts cents, releases once and expires', () => {
  const cap = budget('a', 20)
  const q = { taker: 'a', value: 20, minimum: 20, feeBps: 5, expires: Date.now() + 10000 }
  const spend = (dollars, changes) => cap.reserve({ ...q, ...changes }, { dollars })
  const release = spend(9.95)
  assert.equal(cap.remaining, 10.05)
  assert.throws(() => spend(10.06))
  release()
  release()
  assert.equal(cap.remaining, 20)
  for (const bad of [{ taker: 'b' }, { value: 5 }, { expires: 0 }, { feeBps: 51 }, { minimum: 0 }])
    assert.throws(() => spend(10, bad))
  spend(20)
  assert.throws(() => spend(1))
  assert.throws(() => budget('a', 1, 0).reserve(q, { dollars: 1 }))
})
test('execution metrics keep only the last 100 observations', () => {
  for (let i = 1; i <= 125; i++) sample('test', i)
  const row = metrics().find((m) => m.name === 'test')
  assert.deepEqual([row.count, row.median, row.p95], [100, 75, 120])
})
test('receipt timings separate the durable claim and confirmation from the browser round trip', async (t) => {
  const { body, signature } = await (await fixture())()
  const DB = database()
  let clock = 100
  t.mock.method(performance, 'now', () => clock)
  const prepare = DB.prepare
  t.mock.method(DB, 'prepare', (sql) => {
    clock += 17
    return prepare(sql)
  })
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    assert.equal(url, 'https://api.jup.ag/swap/v2/execute')
    assert.equal(headers['x-api-key'], 'test-only')
    clock += 213
    return Response.json({
      status: 'Success',
      code: 0,
      signature,
      timing: { submissionMs: 9, confirmationMs: 99 },
    })
  })
  const receipt = await trade({ DB, JUPITER_API_KEY: 'test-only' }, body)
  assert.ok(!JSON.stringify(receipt).includes('test-only'))
  assert.deepEqual(receipt.timing, { submissionMs: 17, confirmationMs: 213 })

  t.mock.method(performance, 'measure', () => {
    throw Error('Unavailable')
  })
  clock = 400
  measureReceipt(100, receipt)
  for (const timing of [
    undefined,
    { submissionMs: -1, confirmationMs: 1 },
    { submissionMs: 5, confirmationMs: 50000 },
    { submissionMs: '2', confirmationMs: 100 },
  ])
    measureReceipt(100, { timing })
  const rows = Object.fromEntries(metrics().map(({ name, count, median }) => [name, [count, median]]))
  assert.deepEqual(rows.Submission, [1, 17])
  assert.deepEqual(rows.Confirmation, [1, 213])
  assert.deepEqual(rows['Signed to receipt'], [5, 300])
})
test('average cost and open P&L only apply to matching balances', () => {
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
  const position = (amount) =>
    positions(
      0,
      [{ account: { data: { parsed: { info: { mint: assets.ETH.mint, tokenAmount: { amount } } } } } }],
      book,
      () => 2100,
    )[0]
  assert.equal(position('100000000').pnl, 100)
  assert.equal(position('110000000').cost, undefined)
})
test('price triggers use the exact displayed precision and reject invalid drafts before wallet access', async (t) => {
  const order = { symbol: 'SOL', buy: true, dollars: 10, target: 49.123, mark: 50 }
  assert.equal(triggerTarget(order, '49.123'), 49.123)
  assert.equal(termsFor(order, 'wallet').triggerPriceUsd, 49.123)
  assert.equal(triggerTarget({ ...order, symbol: 'BONK', target: 1e-9 }, '.000000001'), 1e-9)
  assert.throws(() => triggerTarget(order, '49.123000000000001'), /decimal/)
  assert.throws(() => triggerTarget({ ...order, dollars: 9.99 }), /\$10/)
  assert.throws(() => triggerTarget({ ...order, target: 50 }), /below/)
  assert.throws(() => triggerTarget({ ...order, buy: false }), /above/)
  assert.throws(() => triggerTarget({ ...order, mark: NaN }), /fresh/)
  const call = t.mock.method(globalThis, 'fetch', () => assert.fail('Invalid trigger reached the API'))
  await assert.rejects(
    createTrigger({ account: {} }, { ...order, target: 49.1234 }, () => true),
    /decimal/,
  )
  assert.equal(call.mock.callCount(), 0)
})

test('Jupiter triggers validate direction, deposit receiver, mint, amount and withdrawal ID', async (t) => {
  const order = {
    buy: true,
    symbol: 'SOL',
    inputMint: usdc,
    outputMint: assets.SOL.mint,
    amount: '50000000',
    dollars: 50,
    target: 49,
    mark: 51,
  }
  const conn = { account: { address: 'wallet' }, auth: { until: Infinity, token: 'fixture' } }
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const terms = termsFor(order, 'wallet')
  assert.equal(terms.triggerCondition, 'below')
  assert.equal(terms.slippageBps, 50)
  assert.equal(terms.expiresAt, Date.now() + 7 * 86400000)
  assert.throws(() => termsFor({ ...order, target: 55 }, 'wallet'))
  assert.throws(() => termsFor({ ...order, dollars: 1 }, 'wallet'))
  let receiver = 'foreign'
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    const { path } = JSON.parse(body)
    if (path === 'vault') return Response.json({ vaultPubkey: 'vault', userPubkey: 'wallet' })
    if (path === 'deposit/craft')
      return Response.json({
        transaction: 'fixture',
        requestId: 'deposit-id',
        receiverAddress: receiver,
        amount: order.amount,
        mint: usdc,
      })
    return Response.json({ transaction: 'fixture', requestId: 'cancel-id', id: 'different' })
  })
  await assert.rejects(
    createTrigger(conn, order, () => true),
    /changed/,
  )
  receiver = 'vault'
  assert.equal((await createTrigger(conn, order, () => true)).op, 'price')
  await assert.rejects(
    cancelTrigger(conn, { orderId: 'order-id' }, () => true),
    /withdrawal/,
  )
})

test('a disconnected client leaves the worker saving its receipt without storing signed bytes', async (t) => {
  const env = { DB: database() }
  const { body, signature } = await (await fixture())()
  const queued = []
  const network = Promise.withResolvers()
  const sent = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', async () => {
    sent.resolve()
    return network.promise
  })
  const request = trade(env, body, null, { waitUntil: (task) => queued.push(task) })
  await sent.promise
  assert.ok(queued.length)
  assert.equal((await trade(env, { op: 'status', intent: body.intent })).confirmed, false)
  network.resolve(
    Response.json({ status: 'Success', code: 0, signature, signedTransaction: body.signedTransaction }),
  )
  await queued[0]
  await Promise.all(queued)
  assert.equal((await trade(env, { op: 'status', intent: body.intent })).confirmed, true)
  assert.equal((await request).signedTransaction, undefined)
})
test('provider credentials stay on the worker and refresh tokens never reach the client', async (t) => {
  const token = crypto.randomUUID()
  const key = crypto.randomUUID()
  const env = { DB: database(), JUPITER_API_KEY: key }
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(opts.headers['x-api-key'], key)
    assert.equal(new URL(url).hostname, 'api.jup.ag')
    return Response.json({ accessToken: token, refreshToken: crypto.randomUUID(), expiresAt: 'soon' })
  })
  const result = await trade(env, { op: 'trigger', path: 'auth/verify', data: {} })
  assert.deepEqual(result, { accessToken: token, expiresAt: 'soon' })
})
test('trigger creation and withdrawal are separate signed intents and never counted as a market fill', async (t) => {
  const env = { DB: database() }
  const create = await fixture()
  const first = await create()
  const second = await create()
  const orderId = crypto.randomUUID()
  const calls = []
  const bearer = 'Bearer ' + crypto.randomUUID()
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push(url)
    assert.equal(opts.headers.Authorization, bearer)
    const payload = JSON.parse(opts.body)
    if (payload.depositSignedTx) {
      assert.equal(payload.depositRequestId, first.body.requestId)
      return Response.json({ id: orderId, depositConfirmed: true, txSignature: first.signature })
    }
    assert.equal(payload.cancelRequestId, second.body.requestId)
    return Response.json({ id: orderId, txSignature: second.signature })
  })
  const terms = termsFor(
    {
      symbol: 'SOL',
      buy: true,
      dollars: 50,
      amount: '50000000',
      inputMint: usdc,
      outputMint: assets.SOL.mint,
      target: 40,
      mark: 50,
    },
    first.body.taker,
  )
  const price = { ...first.body, op: 'price', target: 40, terms }
  const cancel = { ...second.body, op: 'cancel', target: 40, orderId }
  for (const inputAmount of [50000000, '18446744073709551616']) {
    await assert.rejects(
      trade(env, { ...price, terms: { ...terms, inputAmount } }, bearer),
      (e) => e.status === 400,
    )
  }
  assert.equal(calls.length, 0)
  const trigger = await trade(env, price, bearer)
  assert.equal(trigger.signature, first.signature)
  assert.equal(trigger.timing, undefined)
  assert.equal((await trade(env, price, bearer)).blocked, true)
  assert.equal((await trade(env, cancel, bearer)).signature, second.signature)
  assert.equal(calls.length, 2)
})

test('portfolio matches exact units above 2^53 and preserves earlier realized gains when coverage is lost', () => {
  const book = {}
  const order = { symbol: 'BONK', buy: true }
  const raw = 9007199254740993n
  const account = (n) => ({
    account: {
      data: { parsed: { info: { mint: assets.BONK.mint, tokenAmount: { amount: String(n) } } } },
    },
  })
  const cost = (n) => positions(0, [account(n - 2n), account(2n)], book, () => 0.000001)[0].cost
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
test('legacy positions migrate on the first fill, and quick mode rejects invalid math', () => {
  const book = { SOL: { units: 0.3, cost: 30, realized: 1 } }
  updateBasis(
    book,
    { symbol: 'SOL', buy: false },
    { totalInputAmount: '100000000', totalOutputAmount: '20000000' },
  )
  assert.deepEqual(book.SOL, { atoms: '200000000', cost: 20, realized: 11 })
  const cap = budget('me', 10)
  const q = { taker: 'me', minimum: 10, value: 10, feeBps: 0, expires: Date.now() + 10000 }
  assert.ok(!cap.allowed(q, { dollars: 9.999 }))
  for (const key of ['minimum', 'value', 'feeBps']) {
    for (const bad of [NaN, Infinity, null, '10'])
      assert.ok(!cap.allowed({ ...q, [key]: bad }, { dollars: 10 }))
  }
  assert.equal(cap.remaining, 10)
})
