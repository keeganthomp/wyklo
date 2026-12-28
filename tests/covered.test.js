import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { getBase58Decoder } from '@solana/codecs-strings'
import {
  compileTransactionMessage,
  getCompiledTransactionMessageEncoder,
} from '@solana/transaction-messages'
import { accountBudget } from '../server/trading/account-spending.ts'
import { feeWallet } from '../server/trading/kora.ts'
import { assets, usdc } from '../src/market/assets.ts'
import { dayMs } from '../src/market/timeline.ts'
import { coveredAccounts } from '../src/shared/limits.ts'
import { sqlClaims } from '../server/trading/claims.ts'
import { trade } from '../server/trading/trade.ts'
import { database } from './db.mjs'

// Orders whose network fee Wyklo pays, up to where Kora signs. infra/kora tests the real one.
const base58 = getBase58Decoder()
const random = () => base58.decode(crypto.getRandomValues(new Uint8Array(32)))
async function signer() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify'])
  return {
    address: base58.decode(new Uint8Array(await crypto.subtle.exportKey('raw', publicKey))),
    sign: async (bytes) => new Uint8Array(await crypto.subtle.sign('Ed25519', privateKey, bytes)),
  }
}
const [kora, person] = await Promise.all([signer(), signer()])
const [exchange, pool, account] = [random(), random(), random()]
const system = '11111111111111111111111111111111'
const associated = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
const lighthouse = 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95'

// Roles: 0 reads, 1 writes, 3 signs and writes.
const step = (programAddress, accounts, ...data) => ({
  programAddress,
  accounts: accounts.map(([address, role]) => ({ address, role })),
  data: Uint8Array.from(data),
})
const wallet = [person.address, 3]
const payer = [kora.address, 3]
const swap = step(exchange, [wallet, [pool, 1]], 9)
const open = (owner = person.address) =>
  step(associated, [payer, [account, 1], [owner, 0], [pool, 0], [system, 0]], 1)
const pay = (from, to) => step(system, [from, to], 2, 0, 0, 0, 1, 2, 3, 0, 0, 0, 0, 0)
const guard = step(lighthouse, [wallet], 5)

function message(instructions, { fee = 20_000n, payedBy = kora.address } = {}) {
  const lifetimeConstraint = { blockhash: random(), lastValidBlockHeight: 1n }
  const config = { computeUnitLimit: 200_000, priorityFeeLamports: fee }
  const made = { version: 1, instructions, feePayer: { address: payedBy }, lifetimeConstraint, config }
  return new Uint8Array(getCompiledTransactionMessageEncoder().encode(compileTransactionMessage(made)))
}
const wire = (bytes, ...signatures) =>
  Buffer.from([...bytes, ...signatures.flatMap((s) => [...s])]).toString('base64')
const blank = new Uint8Array(64)

const settings = {
  COVER_NETWORK_FEES: 'true',
  KORA_URL: 'https://kora.test',
  KORA_WALLET: kora.address,
  KORA_API_KEY: 'key',
  KORA_HMAC_SECRET: 'secret',
}

// A server that covers fees, with Jupiter, Solana and Kora all played by the test.
function setup(t, { steps = [swap], quote, balance = 1e9, refuses = false, ...changes } = {}) {
  const calls = { jupiter: [], kora: [] }
  const asked = message(steps)
  t.mock.method(globalThis, 'fetch', async (url, { body, headers }) => {
    if (url.startsWith('https://api.jup.ag/swap/v2/order?')) {
      calls.jupiter.push(new URL(url).searchParams)
      return Response.json({
        transaction: wire(asked, blank, blank),
        signatureFeePayer: kora.address,
        outAmount: '100000000',
        feeBps: 10,
        signatureFeeLamports: 10_000,
        prioritizationFeeLamports: 20_000,
        rentFeeLamports: 0,
        ...quote,
      })
    }
    const { method, params } = JSON.parse(body)
    if (method === 'getBalance') return Response.json({ result: { value: balance } })
    assert.equal(url, settings.KORA_URL)
    const mac = createHmac('sha256', 'secret').update(headers['x-timestamp'] + body)
    assert.equal(headers['x-hmac-signature'], mac.digest('hex'))
    assert.equal(headers['x-api-key'], 'key')
    calls.kora.push(method)
    if (method === 'getPayerSigner') return Response.json({ result: { signer_address: kora.address } })
    assert.equal(params.user_id, person.address)
    if (refuses) return Response.json({ error: { code: -32050 } })
    const bytes = Buffer.from(params.transaction, 'base64')
    const at = bytes.length - 128
    bytes.set(await kora.sign(bytes.subarray(0, at)), at)
    return Response.json({ result: { signed_transaction: bytes.toString('base64') } })
  })
  const report = t.mock.fn()
  const env = {
    claims: sqlClaims(database()),
    barred: () => false,
    country: 'CH',
    solPrice: 60,
    sponsor: feeWallet(settings),
    report,
    ...changes,
  }
  const order = (body) =>
    trade(env, {
      op: 'order',
      taker: person.address,
      signsV1: true,
      symbol: 'PUMP',
      buy: true,
      amount: '5000000',
      ...body,
    })
  // What the browser sends back once the wallet has signed `after`.
  async function cover({ cover: { until, opens, seal } }, after = asked, body = {}) {
    return trade(env, {
      op: 'cover',
      taker: person.address,
      until,
      opens,
      seal,
      signedTransaction: wire(after, blank, await person.sign(after)),
      ...(after !== asked && { transaction: wire(asked, blank, blank) }),
      ...body,
    })
  }
  return { env, calls, order, cover, asked, report: report.mock }
}
const status = (code) => (e) => e.status === code

test('Wyklo asks for an order it pays for, and says what that costs', async (t) => {
  const { order, calls } = setup(t)
  const { cover, signatureFeePayer } = await order()
  assert.equal(cover.lamports, 30_000)
  assert.equal(signatureFeePayer, kora.address)
  const [asked] = calls.jupiter
  assert.equal(asked.get('payer'), kora.address)
  assert.equal(asked.get('taker'), person.address)
  assert.equal(asked.get('inputMint'), usdc)
  assert.equal(asked.get('outputMint'), assets.PUMP.mint)
  // Kora is only asked now and then whether it can pay.
  await order()
  assert.deepEqual(calls.kora, ['getPayerSigner'])
})

test('nothing is offered when Wyklo can’t or won’t pay', async (t) => {
  for (const [options, body] of [
    [{ sponsor: undefined }],
    [{ balance: 9_999_999 }],
    [{}, { amount: '999999' }],
    [{ quote: { outAmount: '999999' } }, { buy: false }],
    // Jupiter had somebody else pay, or made nothing to sign.
    [{ quote: { signatureFeePayer: person.address } }],
    [{ quote: { transaction: null } }],
    [{ quote: { prioritizationFeeLamports: 1_100_000 } }],
    [{ quote: { prioritizationFeeLamports: undefined } }],
  ]) {
    const { order } = setup(t, options)
    assert.equal(await order(body), null, JSON.stringify([options, body]))
    t.mock.restoreAll()
  }
  await assert.rejects(setup(t, { barred: () => true }).order(), status(451))
  t.mock.restoreAll()
  await assert.rejects(setup(t, { country: 'US' }).order({ symbol: 'NVDA' }), status(451))
})

test('past the allowance, a deposit is only paid when keeping it would cost more in fees', async (t) => {
  // About $0.045 to open an account, against 0.1% of the trade.
  const rent = { rentFeeLamports: 754_475 }
  const lamports = 30_000 + 754_475
  for (const [amount, quote, solPrice, expected] of [
    ['5000000', rent, 60, undefined],
    ['45000000', rent, 60, undefined],
    ['46000000', rent, 60, lamports],
    ['46000000', rent, 120, undefined],
    // Without a fee or a price for SOL, nobody can say.
    ['9000000000', { ...rent, feeBps: 0 }, 60, undefined],
    ['9000000000', rent, undefined, undefined],
    // Jupiter's figures have to agree with what its transaction does.
    ['9000000000', { rentFeeLamports: 0 }, 60, undefined],
  ]) {
    const { order } = setup(t, { steps: [open(), swap], quote, solPrice })
    assert.equal((await order({ amount }))?.cover.lamports, expected, amount)
    t.mock.restoreAll()
  }
  // Wrapping SOL borrows the same deposit and gives it back.
  const { order } = setup(t, { steps: [open(), swap, pay(wallet, payer)] })
  assert.equal((await order()).cover.lamports, 30_000)
})

test('the first buy of a token is covered until the allowance runs out, and counts once it is signed', async (t) => {
  const budget = accountBudget()
  const opens = (address, take) => budget.opens('home', address, take)
  const { order, cover, env, calls } = setup(t, {
    steps: [open(), swap],
    quote: { rentFeeLamports: 754_475 },
    opens,
  })
  const quote = await order()
  assert.equal(quote.cover.lamports, 784_475)
  // Asking for prices uses nothing up.
  for (let i = 0; i < 20; i++) assert.ok(await order())
  for (let i = 0; i < coveredAccounts.wallet.burst; i++) assert.ok((await cover(quote)).transaction)
  assert.equal(await order(), null)
  assert.deepEqual(await cover(quote), { status: 'Refused' })
  assert.equal(calls.kora.filter((method) => method === 'signTransaction').length, 5)
  // A trade that opens nothing is still covered, and so is one that costs more than the deposit.
  assert.equal((await order({ amount: '46000000' })).cover.opens, false)
  assert.ok(await setup(t, { opens: env.opens }).order())
})

test('two accounts in one trade are never covered', async (t) => {
  const { order } = setup(t, {
    steps: [open(), open(), swap],
    quote: { rentFeeLamports: 754_475 },
    opens: () => true,
  })
  assert.equal(await order({ amount: '9000000000' }), null)
})

test('new wallets don’t get around the network’s share, or new networks around everyone’s', (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { network, everyone } = coveredAccounts
  const budget = accountBudget()
  const spend = (from, tries) =>
    Array.from({ length: tries }, () => budget.opens(from(), random(), true)).filter(Boolean).length
  assert.equal(
    spend(() => 'home', 50),
    network.burst,
  )
  assert.equal(budget.opens('elsewhere', person.address), true)
  assert.equal(spend(random, 200), everyone.burst - network.burst)
  assert.equal(budget.opens('elsewhere', person.address), false)
  now += everyone.everyMs
  assert.equal(spend(random, 200), 1)
  // Someone who used up theirs gets one back after a few hours.
  now += 86_400_000
  for (let i = 0; i < coveredAccounts.wallet.burst; i++)
    assert.ok(budget.opens(random(), person.address, true))
  assert.equal(budget.opens(random(), person.address), false)
  now += coveredAccounts.wallet.everyMs
  assert.equal(budget.opens(random(), person.address), true)
})

test('a trade that reaches the fee wallet in any other way is never offered', async (t) => {
  const spare = [pool, 1]
  for (const steps of [
    [swap, pay(payer, spare)],
    [swap, pay(payer, wallet)],
    // Handed to an exchange, which could then spend from it.
    [step(exchange, [wallet, spare, payer], 9)],
    [open(random()), swap],
    [step(associated, [payer, payer, [person.address, 0]], 1), swap],
    // Recovering a nested account, or anything else that isn't opening one.
    [step(associated, [payer, [account, 1], [person.address, 0]], 2), swap],
    [swap, pay(spare, payer), pay(wallet, spare)],
    [swap, step(system, [wallet, payer], 1, 0, 0, 0)],
  ]) {
    const { order } = setup(t, { steps, quote: { rentFeeLamports: 754_475 } })
    assert.equal(await order({ amount: '9000000000' }), null)
    t.mock.restoreAll()
  }
})

test('Kora signs what the wallet signed, and the order then goes to Jupiter', async (t) => {
  const { env, order, cover, asked } = setup(t)
  const { transaction } = await cover(await order())
  const signature = await kora.sign(asked)
  assert.equal(transaction, wire(asked, signature, await person.sign(asked)))
  const receipt = { status: 'Success', code: 0, signature: base58.decode(signature) }
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    assert.equal(url, 'https://api.jup.ag/swap/v2/execute')
    assert.equal(JSON.parse(body).signedTransaction, transaction)
    return Response.json(receipt)
  })
  const body = {
    op: 'market',
    intent: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    taker: person.address,
    signedTransaction: transaction,
    symbol: 'PUMP',
    buy: true,
    cents: 500,
  }
  // The fee wallet's signature is what Solana knows the order by.
  assert.equal((await trade(env, body)).signature, receipt.signature)
  // Anyone else's second signature is still refused, and so is a missing one.
  const fresh = { ...body, intent: crypto.randomUUID(), requestId: crypto.randomUUID() }
  await assert.rejects(trade({ ...env, sponsor: undefined }, fresh), status(400))
  const unpaid = wire(asked, blank, await person.sign(asked))
  await assert.rejects(trade(env, { ...fresh, signedTransaction: unpaid }), status(400))
})

test('a covered SOL order reports what the wallet got, not what the fee wallet paid', async (t) => {
  const { env, asked, order, cover } = setup(t)
  const after = message([swap, guard])
  const { transaction } = await cover(await order({ symbol: 'SOL' }), after)
  const held = (amount) => [
    { accountIndex: 2, mint: usdc, owner: person.address, uiTokenAmount: { amount } },
  ]
  const meta = {
    err: null,
    fee: 30_000,
    preBalances: [1_000_000, 500, 7],
    postBalances: [970_000, 80_000_500, 7],
    preTokenBalances: held('5000000'),
    postTokenBalances: held('0'),
  }
  t.mock.method(globalThis, 'fetch', async (_, { body }) =>
    Response.json({ result: JSON.parse(body).method === 'getTransaction' ? { meta } : 'sent' }),
  )
  const result = await trade(env, {
    op: 'market',
    intent: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    taker: person.address,
    transaction: wire(asked, blank, blank),
    signedTransaction: transaction,
    symbol: 'SOL',
    buy: true,
    cents: 500,
  })
  assert.equal(result.totalInputAmount, '5000000')
  assert.equal(result.totalOutputAmount, '80000000')
})

test('nothing but an offered order is ever signed', async (t) => {
  const { order, cover, asked, calls, report } = setup(t)
  const quote = await order()
  const sealed = quote.cover
  const drain = message([swap, pay(payer, wallet)])
  const signs = async (bytes) => ({ signedTransaction: wire(bytes, blank, await person.sign(bytes)) })
  for (const [offer, body] of [
    // Made up, or from another order.
    [sealed, await signs(drain)],
    [sealed, { transaction: wire(drain, blank, blank), ...(await signs(drain)) }],
    [{ ...sealed, seal: '0'.repeat(64) }],
    [{ ...sealed, seal: '' }],
    [{ ...sealed, until: sealed.until + 1 }],
    // Trying to keep it out of the daily allowance.
    [{ ...sealed, opens: !sealed.opens }],
    [{ ...sealed, opens: undefined }],
    [{ ...sealed, until: Date.now() - 1 }],
    [sealed, { taker: random() }],
    // Not signed by the wallet it was offered to.
    [sealed, { signedTransaction: wire(asked, blank, blank) }],
    [sealed, { signedTransaction: wire(asked, blank, await kora.sign(asked)) }],
  ])
    await assert.rejects(cover({ cover: offer }, asked, body), status(400))
  // Offered, but changed by the wallet in a way that isn't a check of its own.
  for (const after of [
    drain,
    message([swap, open()]),
    message([swap, guard], { fee: 200_001n }),
    message([swap], { payedBy: pool }),
  ])
    assert.deepEqual(await cover(quote, after), { status: 'Changed' })
  assert.equal(report.callCount(), 4)
  assert.ok(!calls.kora.includes('signTransaction'))
  // A wallet's own checks are fine.
  assert.ok((await cover(quote, message([swap, guard]))).transaction)
})

test('when Kora refuses, nothing is signed and the reason stays on the server', async (t) => {
  const { order, cover, report } = setup(t, { refuses: true })
  assert.deepEqual(await cover(await order()), { status: 'Refused' })
  assert.doesNotMatch(report.calls[0].arguments[0], new RegExp(person.address))
})

test('a low fee wallet is logged once a day, and still pays', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const info = t.mock.method(console, 'info', () => {})
  assert.ok(await setup(t, { balance: 50_000_000 }).order())
  assert.equal(info.mock.callCount(), 0)
  const { order } = setup(t, { balance: 49_999_999 })
  assert.ok(await order())
  t.mock.timers.tick(60_000)
  assert.ok(await order())
  assert.deepEqual(
    info.mock.calls.map((call) => call.arguments),
    [['The fee wallet is low.']],
  )
  t.mock.timers.tick(dayMs)
  await order()
  assert.equal(info.mock.callCount(), 2)
})

test('covering fees is off unless every setting is right', () => {
  assert.equal(feeWallet({}), undefined)
  assert.equal(feeWallet({ ...settings, COVER_NETWORK_FEES: 'false' }), undefined)
  for (const wrong of [
    { COVER_NETWORK_FEES: 'yes' },
    { KORA_URL: undefined },
    { KORA_URL: 'kora' },
    { KORA_WALLET: 'nobody' },
    { KORA_API_KEY: '' },
    { KORA_HMAC_SECRET: undefined },
  ])
    assert.throws(() => feeWallet({ ...settings, ...wrong }))
})
