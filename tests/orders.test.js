import { test } from 'node:test'
import assert from 'node:assert/strict'
import { holdingUnits } from '../src/trading/units.ts'
import { assets, usdc } from '../src/market/assets.ts'
import { available, newAccount, place, paperSize } from '../src/trading/paper.ts'
import { money, price as formatPrice } from '../src/shared/format.ts'
import {
  prepareOrder,
  proceeds,
  reviewOrder,
  liveOrder,
  getOrder,
  watchQuote,
  estimate,
  saleValue,
  marketOrder,
} from '../src/trading/orders.ts'
import { dispatch as execute } from '../src/trading/execution.ts'
import { signOrder, signing } from '../src/trading/wallet.ts'
import { blockhashAt, emptyMessage } from './transaction.mjs'

const signal = new AbortController().signal
const order = liveOrder('BTC', true, '100', 50000)
const buyQuote = {
  inputMint: usdc,
  outputMint: assets.BTC.mint,
  inAmount: '100000000',
  outAmount: '199999',
}
const account = { address: '1'.repeat(32) }
const taker = { address: account.address, signsV1: true }
// Never transmit a transaction in tests.
const message = emptyMessage(new Uint8Array(32))
const wire = Uint8Array.from([...message, ...new Uint8Array(64)])
const firm = {
  ...buyQuote,
  swapMode: 'ExactIn',
  taker: account.address,
  signatureFeePayer: account.address,
  requestId: 'fixture',
  transaction: btoa(String.fromCharCode(...wire)),
  otherAmountThreshold: '199000',
}
const wallet = (signTransaction) => ({
  account,
  wallet: { accounts: [account], features: { [signing]: { signTransaction } } },
})
// A provider's own deadline, in Unix seconds.
const seconds = (at) => String(at / 1000)

test('both sides accept dollars and round down with different decimals', () => {
  assert.equal(order.amount, '100000000')
  assert.equal(liveOrder('BTC', false, '100', 50001).amount, '199996')
  assert.equal(liveOrder('SOL', false, '30.55', 50).amount, '611000000')
  assert.equal(liveOrder('ETH', true, '100.05', 3000).amount, '100050000')
  assert.equal(liveOrder('BONK', false, '1', 0.00000123).amount, '81300813008')
  // One token counts as two shares, so half as many are sold and each is worth twice as much.
  const split = liveOrder('NVDA', false, '100', 50, undefined, 2)
  assert.equal(split.amount, '100000000')
  assert.equal(proceeds({ ...split, buy: true }, '100000000'), 100)
  assert.equal(holdingUnits('NVDA', 2, 2), '100000000')
  assert.throws(() => liveOrder('BTC', true, '10.222', 50000))
  assert.throws(() => liveOrder('BTC', false, '1', undefined))
  assert.throws(() => liveOrder('SOL', true, '1', 0))
  assert.equal(money(1010.65), '$1,010.65')
  assert.equal(formatPrice('BTC', 50000), '$50,000.00')
})

test('paper sales reserve by dollar value at the limit, and sell all leaves no dust', () => {
  const a = newAccount()
  a.funds.SOL = 2.12345678
  const size = (d, p, f) => paperSize(false, d, p, available(a, 'SOL'), f)
  place(a, { symbol: 'SOL', buy: false, amount: size(75, 75), limit: 75 }, 50)
  assert.equal(available(a, 'SOL'), a.funds.SOL - 1)
  place(a, { symbol: 'SOL', buy: false, amount: size(10, 50), limit: 0 }, 50)
  assert.equal(a.funds.USD, 10010)
  place(a, { symbol: 'SOL', buy: false, amount: size(0, 50, 1), limit: 0 }, 50)
  assert.equal(available(a, 'SOL'), 0)
})

test('anonymous preview requests only the pair and exact input, and returns dollar proceeds', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
    const params = new URL(url).searchParams
    const isBuy = params.get('inputMint') === usdc
    const [inputMint, outputMint, amount] = isBuy
      ? [usdc, assets.BTC.mint, '100000000']
      : [assets.SOL.mint, usdc, '2000000000']
    assert.deepEqual(Object.fromEntries(params), {
      inputMint,
      outputMint,
      amount,
      excludeRouters: 'jupiterz',
    })
    return Response.json({
      inputMint,
      outputMint,
      inAmount: amount,
      outAmount: isBuy ? buyQuote.outAmount : '99880000',
    })
  })
  const q = await getOrder(order, signal)
  assert.equal(q.value, 99.9995)
  assert.ok(q.expires > Date.now() && q.expires <= Date.now() + 8000)
  assert.equal((await getOrder(liveOrder('SOL', false, '100', 50), signal)).value, 99.88)
  assert.equal(fetch.mock.callCount(), 2)
})

test('binding review rejects wrong pair, signer, amount, expired price and missing protection', async (t) => {
  // Isolate the 429 cooldown from real-time tests.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2025, 0, 1) })
  const get = () => getOrder(order, signal, taker)
  let response
  t.mock.method(globalThis, 'fetch', async () => response)
  for (const bad of [
    { inputMint: assets.ETH.mint },
    { outputMint: usdc },
    { inAmount: '10' },
    { outAmount: '-10' },
    { outAmount: '0' },
    { errorCode: 1 },
    { expireAt: 'invalid' },
    { expireAt: '1577836800' },
    { otherAmountThreshold: '0' },
    { otherAmountThreshold: '200000' },
    { taker: 'different' },
    { transaction: '' },
    { signatureFeePayer: 'sponsor' },
    { swapMode: 'ExactOut' },
  ]) {
    response = Response.json({ ...firm, ...bad })
    await assert.rejects(get())
  }
  response = new Response(null, { status: 429 })
  await assert.rejects(get())
})

test('edits cancel queued previews and mode changes discard in-flight responses', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = Promise.withResolvers()
  const fetch = t.mock.method(globalThis, 'fetch', () => pending.promise)
  const show = t.mock.fn()
  const cancel = watchQuote(() => order, show)
  t.mock.timers.tick(150)
  cancel()
  const stop = watchQuote(() => order, show)
  t.mock.timers.tick(159)
  assert.equal(fetch.mock.callCount(), 0)
  t.mock.timers.tick(1)
  assert.equal(fetch.mock.callCount(), 1)
  stop()
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true)
  pending.resolve(Response.json(buyQuote))
  await new Promise((resolve) => setImmediate(resolve))
  t.mock.timers.tick(10000)
  assert.equal(show.mock.callCount(), 0)
  assert.equal(fetch.mock.callCount(), 1)
})

test('changed wallets, unsigned and expired orders fail closed, and an adapted one is declared', async (t) => {
  const q = { ...firm, signBy: Date.now() + 15000 }
  const silent = wallet(() => assert.fail('unexpected signing prompt'))
  await assert.rejects(signOrder(silent, { ...q, signBy: 0 }), /expired/)
  await assert.rejects(signOrder(silent, { ...q, taker: 'other' }), /wallet changed/)
  const shared = emptyMessage(new Uint8Array(32), undefined, [new Uint8Array(32).fill(1)])
  shared[1] = 2
  const both = btoa(String.fromCharCode(...shared, ...new Uint8Array(128)))
  await assert.rejects(signOrder(silent, { ...q, transaction: both }), /Unexpected signer/)
  const answer = (signedTransaction) =>
    signOrder(
      wallet(() => [{ signedTransaction }]),
      q,
    )
  await assert.rejects(answer(wire), /didn't sign/)
  const changed = wire.slice()
  changed[message.length] = 1
  changed[blockhashAt] = 1
  // A wallet's own checks are judged by the server, which gets both versions.
  const signed = await answer(changed)
  assert.equal(signed.adapted, true)
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ status: 'Changed' }))
  await execute(q, signed, order)
  const body = JSON.parse(fetch.mock.calls[0].arguments[1].body)
  assert.equal(body.transaction, firm.transaction)
  assert.notEqual(body.signedTransaction, firm.transaction)
})

test('mock wallet review to execution sends only the matched signed order once', async (t) => {
  const sign = t.mock.fn(({ transaction }) => {
    transaction[message.length] = 1
    return [{ signedTransaction: transaction }]
  })
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.includes('/order?')) {
      const { searchParams } = new URL(url)
      assert.equal(searchParams.get('taker'), account.address)
      assert.equal(searchParams.get('maxSupportedTransactionVersion'), '1')
      assert.equal(searchParams.get('broadcastFeeType'), 'maxCap')
      assert.equal(searchParams.get('priorityFeeLamports'), '200000')
      return Response.json(firm)
    }
    assert.equal(url, '/api/trade')
    const body = JSON.parse(options.body)
    assert.equal(body.requestId, firm.requestId)
    assert.equal(body.transaction, undefined)
    assert.equal(atob(body.signedTransaction).charCodeAt(message.length), 1)
    return Response.json({ status: 'Success', code: 0, signature: 'fixture' })
  })
  const q = await getOrder(order, signal, taker)
  assert.equal(sign.mock.callCount(), 0)
  const signed = await signOrder(wallet(sign), q)
  assert.equal(signed.adapted, false)
  assert.match(signed.signature, /^[1-9A-HJ-NP-Za-km-z]{64,88}$/)
  assert.equal((await execute(q, signed, order)).status, 'Success')
  assert.equal(sign.mock.callCount(), 1)
  assert.equal(fetch.mock.callCount(), 2)
})

test('only an answer given before the order is read counts as a refusal', async (t) => {
  let status
  const send = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status }))
  for (status of [400, 403, 429])
    assert.deepEqual(await execute(firm, { bytes: wire }, order), { status: 'Refused' })
  for (status of [500, 502, 503]) await assert.rejects(execute(firm, { bytes: wire }, order))
  assert.equal(send.mock.callCount(), 6)
})

test('a market maker sets its deadline in seconds, and the wallet gets most of that time', async (t) => {
  quoteClock(t)
  const now = Date.now()
  let reply = { ...firm, expireAt: seconds(now + 40_000) }
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(reply))
  assert.equal((await getOrder(order, signal, taker)).signBy, now + 35_000)
  // Without one, the transaction itself lasts about a minute.
  reply = firm
  const older = { ...taker, signsV1: false }
  assert.equal((await getOrder(order, signal, older)).signBy, now + 45_000)
  const versions = fetch.mock.calls.map(({ arguments: [url] }) =>
    new URL(url).searchParams.get('maxSupportedTransactionVersion'),
  )
  assert.deepEqual(versions, ['1', null])
})

test('a connected wallet can take a matching in-flight order once without a second request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = Promise.withResolvers()
  const fetch = t.mock.method(globalThis, 'fetch', () => pending.promise)
  const show = t.mock.fn()
  const stop = watchQuote(
    () => order,
    show,
    () => taker,
  )
  t.mock.timers.tick(5000)
  const candidate = stop(true)
  assert.ok(candidate?.taker)
  assert.equal(stop(true), undefined)
  const review = reviewOrder(candidate, order, signal, taker)
  pending.resolve(Response.json(firm))
  const q = await review
  assert.equal(q.transaction, firm.transaction)
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(show.mock.callCount(), 0)
  assert.equal(fetch.mock.calls[0].arguments[1].priority, 'high')
})

test('review measures only quote time and ignores provider-supplied telemetry', async (t) => {
  let now = 100
  t.mock.method(performance, 'now', () => now)
  t.mock.method(globalThis, 'fetch', async () => {
    now += 42
    return Response.json({ ...firm, quoteMs: -123, reused: true })
  })
  const q = await reviewOrder(undefined, order, signal, taker)
  assert.equal(q.quoteMs, 42)
  assert.equal(q.reused, false)
})

test('recheck wallet, dollar amount, mint, units and freshness before accepting a prepared order', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(firm))
  const prepared = prepareOrder(order, signal, taker)
  const q = await prepared.result
  const review = (candidate) => reviewOrder(candidate, order, signal, taker)
  await review({ ...prepared })
  assert.equal(fetch.mock.callCount(), 1)
  for (const changed of [
    { taker: undefined },
    { taker: { ...taker } },
    { started: performance.now() - 6000 },
    { requested: Date.now() - 6000 },
    { started: performance.now() + 60000 },
    { requested: Date.now() + 60000 },
    { order: { ...order, buy: false } },
    { order: { ...order, symbol: 'ETH' } },
    { order: { ...order, validUntil: Date.now() + 2000 } },
    { order: { ...order, amount: '1' } },
    { order: { ...order, dollars: 101 } },
    { order: { ...order, inputMint: assets.ETH.mint } },
    { order: { ...order, outputMint: assets.SOL.mint } },
    { result: Promise.resolve({ ...q, expires: Date.now() + 2000 }) },
  ]) {
    const previous = fetch.mock.callCount()
    await review({ ...prepared, ...changed })
    assert.equal(fetch.mock.callCount(), previous + 1)
  }
})

test('reuse lasts up to refresh, reprices proceeds, and never extends a provider deadline', async (t) => {
  quoteClock(t)
  const now = Date.now()
  const expireAt = seconds(now + 9000)
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...firm, expireAt }))
  const prepared = prepareOrder({ ...order, validUntil: now + 12000 }, signal, taker)
  const current = { ...order, mark: 51000, validUntil: now + 11000 }
  t.mock.timers.tick(5999)
  const review = () => reviewOrder(prepared, current, signal, taker)
  const first = review()
  await assert.rejects(review(), /already reviewed/)
  const q = await first
  assert.equal(q.value, 101.99949)
  assert.equal(q.reused, true)
  assert.equal(q.quoteMs, (await prepared.result).quoteMs)
  assert.equal(q.expires, now + 9000)
  assert.equal(fetch.mock.callCount(), 1)
})

test('stale in-flight price refreshes once, stale dollar inputs fail before any extra request', async (t) => {
  quoteClock(t)
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(firm))
  function review(input) {
    const prepared = prepareOrder(order, signal, taker)
    const result = reviewOrder(prepared, input, signal, taker)
    t.mock.timers.tick(6000)
    return result
  }
  const validUntil = Date.now() + 12500
  const q = await review({ ...order, validUntil })
  assert.equal(q.requested, Date.now())
  assert.equal(q.reused, false)
  assert.equal(q.expires, validUntil)
  assert.equal(fetch.mock.callCount(), 2)
  await assert.rejects(review({ ...order, validUntil }), /expired/)
  assert.equal(fetch.mock.callCount(), 3)
  await assert.rejects(reviewOrder(undefined, { ...order, validUntil }, signal, taker), /expired/)
  assert.equal(fetch.mock.callCount(), 3)
})

test('provider quotes with only the signing buffer left are never offered for approval', async (t) => {
  quoteClock(t)
  const expireAt = seconds(Date.now() + 3000)
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...firm, expireAt }))
  const prepared = prepareOrder(order, signal, taker)
  await assert.rejects(reviewOrder(prepared, order, signal, taker), /expired/)
  assert.equal(fetch.mock.callCount(), 2)
})

test('closing review cancels the adopted request and a dropped preview never silently retries', async (t) => {
  quoteClock(t)
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    (url, { signal: request }) =>
      new Promise((_, reject) => request.addEventListener('abort', () => reject(request.reason))),
  )
  const controller = new AbortController()
  const prepared = prepareOrder(order, signal, taker)
  const review = reviewOrder(prepared, order, controller.signal, taker)
  controller.abort()
  await assert.rejects(review, { name: 'AbortError' })
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true)
  fetch.mock.mockImplementation(async () => {
    throw new TypeError('Connection lost')
  })
  const dropped = prepareOrder(order, signal, taker)
  await assert.rejects(reviewOrder(dropped, order, signal, taker), /Connection lost/)
  assert.equal(fetch.mock.callCount(), 2)
})

test('live inputs floor exactly once at the quoted decimal for every asset on both sides', () => {
  let cases = 0
  for (const [symbol, asset] of Object.entries(assets)) {
    for (const buy of [false, true]) {
      const scale = 10n ** BigInt(buy ? 6 : asset.decimals)
      for (const [rate, numerator, denominator] of [
        [1.00000000000049, 100000000000049n, 100000000000000n],
        [0.00000123456789123, 123456789123n, 100000000000000000n],
        [9.17e-8, 917n, 10000000000n],
        [1.05, 105n, 100n],
        [63123.96, 6312396n, 100n],
      ]) {
        for (const cents of [1n, 100n, 9134n, 700000n]) {
          const input = (Number(cents) / 100).toFixed(2)
          const build = () => liveOrder(symbol, buy, input, rate)
          // A dollar buys one USDC, whatever the asset costs.
          const budget = cents * scale * (buy ? 1n : denominator)
          const price = (buy ? 1n : numerator) * 100n
          if (budget < price || budget / price > (1n << 64n) - 1n) assert.throws(build)
          else {
            const units = BigInt(build().amount)
            assert.ok(units * price <= budget && (units + 1n) * price > budget)
          }
          cases++
        }
      }
    }
  }
  assert.equal(cases, 40 * Object.keys(assets).length)
  assert.throws(() => liveOrder('SOL', false, '90071992547409.93', 50000))
  assert.throws(() => liveOrder('SOL', null, '1', 1))
})
test('paper reservation dust cannot block spending the available balance or create value', () => {
  const a = newAccount()
  a.funds.USD = 0.3
  const buy = { buy: true, symbol: 'SOL', amount: 0.1, limit: 1 }
  place(a, buy, 2)
  place(a, { ...buy, amount: 0.2, limit: 0 }, 2)
  assert.equal(available(a, 'USD'), 0)
  assert.throws(() => place(a, { ...buy, amount: 0.01 }, 2))
  const before = structuredClone(a)
  assert.throws(() => place(a, { ...buy, symbol: 'USD' }, 2))
  assert.throws(() => place(a, { ...buy, buy: false, amount: 0.05, limit: 0 }, Number.MIN_VALUE))
  assert.deepEqual(a, before)
})

test('fill price uses both quoted legs and subtracts network costs once', () => {
  const q = {
    taker: account.address,
    value: 99,
    feeBps: 100,
    signatureFeeLamports: 5000,
    prioritizationFeeLamports: 95000,
    rentFeeLamports: 0,
  }
  const paid = estimate(order, q, 100)
  assert.equal(paid.fill, 50000 * (100 / 99))
  assert.equal(paid.network, 0.01)
  assert.equal(paid.net, 98.99)
  assert.equal(money(paid.difference), '-$1.01')
  const sale = liveOrder('SOL', false, '100', 50)
  const exit = estimate(sale, q, 100)
  assert.equal(exit.fill, 49.5)
  assert.equal(exit.net, paid.net)
  assert.equal(exit.input, 100)
  for (const partial of [
    { ...q, taker: undefined },
    { ...q, rentFeeLamports: undefined },
    { ...q, signatureFeeLamports: -1 },
  ]) {
    const fees = estimate(order, partial, 100)
    assert.ok(Number.isNaN(fees.network))
    assert.equal(fees.net, 99)
  }
  assert.throws(() => estimate(order, { value: 0 }))
})

const feed = (price) => ({ quotes: { SOL: { price, tickTime: Date.now() } } })
test('sale alerts pin exact units through mark moves, without wallet or signature', async (t) => {
  const alert = { s: 'SOL', dollars: 100, amount: holdingUnits('SOL', 2) }
  const market = feed(65)
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
    const params = new URL(url).searchParams
    assert.equal(params.has('taker'), false)
    assert.equal(params.get('amount'), '2000000000')
    return Response.json({
      inputMint: assets.SOL.mint,
      outputMint: usdc,
      inAmount: alert.amount,
      outAmount: '130000000',
    })
  })
  assert.equal(await saleValue(market, alert), 130)
  assert.equal(holdingUnits('BTC', 1.2345678999), '123456789')
  assert.equal(holdingUnits('SOL', 1.09e-7), '109')
  assert.throws(() => marketOrder(market, 'SOL', true, '100', alert.amount))
  await assert.rejects(saleValue(market, { ...alert, amount: '0' }))
  market.quotes.SOL.tickTime -= 16000
  await assert.rejects(saleValue(market, alert))
  assert.equal(fetch.mock.callCount(), 1)
})

const flush = () => new Promise((resolve) => setImmediate(resolve))
// Start each case beyond the previous rolling request window.
let start = Date.now()
function quoteClock(t) {
  start += 120000
  start -= start % 1000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
}
test('edits bypass the old cooldown and late results cannot replace the active size', async (t) => {
  const first = Promise.withResolvers()
  const fetch = t.mock.method(globalThis, 'fetch', async (url) =>
    new URL(url).searchParams.get('amount') === order.amount
      ? first.promise
      : Response.json({ ...buyQuote, inAmount: '200000000', outAmount: '398000' }),
  )
  quoteClock(t)
  const show = t.mock.fn()
  const cancel = watchQuote(() => order, show)
  t.mock.timers.tick(160)
  cancel()
  const stop = watchQuote(() => liveOrder('BTC', true, '200', 50000), show)
  t.mock.timers.tick(160)
  await flush()
  assert.equal(fetch.mock.callCount(), 2)
  assert.equal(show.mock.calls[0].arguments[0].value, 199)
  first.resolve(Response.json(buyQuote))
  await flush()
  assert.equal(show.mock.callCount(), 1)
  stop()
})

test('a slow refresh clears a guide at the dollar feed deadline and never reuses a stale price', async (t) => {
  quoteClock(t)
  const market = feed(50)
  market.quotes.SOL.tickTime -= 11000
  const pending = Promise.withResolvers()
  const q = {
    inputMint: usdc,
    outputMint: assets.SOL.mint,
    inAmount: order.amount,
    outAmount: '1980000000',
  }
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => (++calls === 1 ? Response.json(q) : pending.promise))
  const show = t.mock.fn()
  const stop = watchQuote(() => marketOrder(market, 'SOL', true, '100'), show)
  t.mock.timers.tick(160)
  await flush()
  assert.equal(show.mock.calls[0].arguments[0].expires, market.quotes.SOL.tickTime + 15000)
  t.mock.timers.tick(2000)
  assert.equal(calls, 2)
  t.mock.timers.tick(1840)
  assert.equal(show.mock.calls.at(-1).arguments[0], null)
  pending.resolve(Response.json(q))
  await flush()
  assert.equal(show.mock.calls.at(-1).arguments[0], null)
  stop()
})

test('a wallet change while pricing discards the preview and prevents handoff', async (t) => {
  quoteClock(t)
  let current = taker
  t.mock.method(globalThis, 'fetch', async () => Response.json(firm))
  const show = t.mock.fn()
  const stop = watchQuote(
    () => order,
    show,
    () => current,
  )
  t.mock.timers.tick(160)
  current = { ...taker, address: 'other' }
  await flush()
  assert.equal(show.mock.calls[0].arguments[0], null)
  assert.equal(stop(true), undefined)
})

test('background pricing backs off on provider throttling and caps a burst at twelve per minute', async (t) => {
  quoteClock(t)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () =>
    ++calls === 1 ? new Response(null, { status: 429 }) : Response.json(buyQuote),
  )
  const show = t.mock.fn()
  const stop = watchQuote(() => order, show)
  t.mock.timers.tick(160)
  await flush()
  assert.equal(show.mock.calls[0].arguments[0], null)
  t.mock.timers.tick(5000)
  t.mock.timers.tick(9999)
  assert.equal(calls, 1)
  t.mock.timers.tick(1)
  await flush()
  assert.equal(show.mock.calls.at(-1).arguments[0].value, 99.9995)
  stop()
  for (let i = 0; i < 14; i++) {
    const end = watchQuote(() => order, show)
    t.mock.timers.tick(160)
    await flush()
    end()
  }
  assert.equal(calls, 12)
  assert.equal(show.mock.calls.at(-1).arguments[0], null)
  assert.equal((await reviewOrder(null, order, signal)).value, 99.9995)
  assert.equal(calls, 13)
})

test('sale alerts share the preview budget and release slots after a minute', async (t) => {
  quoteClock(t)
  const alert = { s: 'SOL', dollars: 100, amount: holdingUnits('SOL', 2) }
  const sale = {
    inputMint: assets.SOL.mint,
    outputMint: usdc,
    inAmount: alert.amount,
    outAmount: '99000000',
  }
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(sale))
  const market = feed(50)
  for (let i = 0; i < 12; i++) assert.equal(await saleValue(market, alert), 99)
  assert.equal(await saleValue(market, alert), undefined)
  const show = t.mock.fn()
  const stop = watchQuote(() => marketOrder(feed(50), 'SOL', false, '100'), show)
  t.mock.timers.tick(59999)
  await flush()
  assert.equal(fetch.mock.callCount(), 12)
  assert.equal(show.mock.calls.at(-1).arguments[0], null)
  t.mock.timers.tick(1)
  await flush()
  assert.equal(show.mock.calls.at(-1).arguments[0].value, 99)
  stop()
})
