import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getBase58Decoder, getBase58Encoder } from '@solana/codecs-strings'
import {
  compileTransactionMessage,
  compressTransactionMessageUsingAddressLookupTables,
  getCompiledTransactionMessageEncoder,
} from '@solana/transaction-messages'
import { changedTrade } from '../server/trading/guards.ts'
import { trade } from '../server/trading/trade.ts'
import { sqlClaims } from '../server/trading/claims.ts'
import { assets, usdc } from '../src/market/assets.ts'
import { database } from './db.mjs'

const base58 = getBase58Decoder()
const random = () => base58.decode(crypto.getRandomValues(new Uint8Array(32)))
const lighthouse = 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95'
const { publicKey, privateKey } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify'])
const taker = base58.decode(new Uint8Array(await crypto.subtle.exportKey('raw', publicKey)))
const [exchange, pool, vault, table] = [random(), random(), random(), random()]

// Roles: 0 reads, 1 writes, 3 signs and writes.
const step = (programAddress, accounts, ...data) => ({
  programAddress,
  accounts: accounts.map(([address, role]) => ({ address, role })),
  data: Uint8Array.from(data),
})
const swap = step(
  exchange,
  [
    [taker, 3],
    [pool, 1],
    [vault, 0],
  ],
  9,
  1,
  2,
  3,
)
const tidy = step(
  exchange,
  [
    [taker, 3],
    [pool, 1],
  ],
  4,
)
const guard = step(lighthouse, [[taker, 0]], 5, 4, 0, 0)
const budget = (kind, value, size) => {
  const data = new Uint8Array(1 + size)
  data[0] = kind
  new DataView(data.buffer).setUint32(1, value, true)
  return step('ComputeBudget111111111111111111111111111111', [], ...data)
}
const limits = [budget(2, 200000, 4), budget(3, 1000000, 8)]

const tables = { [table]: [vault, random(), pool] }
const stored = Uint8Array.from([
  ...new Uint8Array(56),
  ...tables[table].flatMap((a) => [...getBase58Encoder().encode(a)]),
])
const read = async (addresses) => {
  assert.deepEqual(addresses, [table])
  return new Map([[table, stored]])
}
function message(instructions, { version = 1, config, payer = taker, lookup = false } = {}) {
  let made = {
    version,
    instructions,
    feePayer: { address: payer },
    lifetimeConstraint: { blockhash: random(), lastValidBlockHeight: 1n },
    ...(version === 1 && {
      config: { computeUnitLimit: 200000, priorityFeeLamports: 200000n, ...config },
    }),
  }
  if (lookup) made = compressTransactionMessageUsingAddressLookupTables(made, tables)
  return new Uint8Array(getCompiledTransactionMessageEncoder().encode(compileTransactionMessage(made)))
}
const before = message([swap, tidy])

test('a wallet may add its own checks, a newer blockhash and a fair fee', async () => {
  for (const after of [
    message([swap, tidy]),
    message([swap, tidy, guard, guard]),
    message([guard, swap, guard, tidy]),
    message([swap, tidy, guard], { config: { computeUnitLimit: 400000, priorityFeeLamports: 900000n } }),
  ])
    assert.equal(await changedTrade(before, after, read), undefined)
  // Older transactions, whose addresses can move in and out of a table when a wallet rebuilds them.
  const old = { version: 0 }
  for (const lookup of [true, false])
    assert.equal(
      await changedTrade(
        message([...limits, swap], { ...old, lookup }),
        message([budget(2, 300000, 4), limits[1], swap, guard], { ...old, lookup: !lookup }),
        read,
      ),
      undefined,
    )
})

test('any other change to the trade is refused, with the reason', async () => {
  const other = random()
  const drain = step(
    '11111111111111111111111111111111',
    [
      [taker, 3],
      [other, 1],
    ],
    2,
    0,
    0,
    0,
  )
  const smaller = { ...swap, data: Uint8Array.of(9, 1, 2, 2) }
  const elsewhere = {
    ...swap,
    accounts: [swap.accounts[0], { address: other, role: 1 }, swap.accounts[2]],
  }
  const cosigned = step(lighthouse, [[other, 2]], 5)
  for (const [after, reason] of [
    [message([swap, tidy, drain]), /^step for 1{32}$/],
    [message([smaller, tidy]), /^step for/],
    [message([elsewhere, tidy]), /^step for/],
    [message([tidy, swap]), /^step for/],
    [message([swap, swap, tidy]), /^step for/],
    [message([swap, guard]), /^missing step$/],
    [message([swap, tidy, cosigned]), /^signer$/],
    [message([swap, tidy], { payer: other }), /^signer$/],
    [message([swap, tidy], { config: { priorityFeeLamports: 1000001n } }), /^fee$/],
    [message([...limits.slice(1), swap, tidy], { version: 0 }), /^fee$/],
  ])
    assert.match(await changedTrade(before, after, read), reason)
  // A table that can't be read says nothing about the trade.
  const hidden = message([swap], { version: 0, lookup: true })
  await assert.rejects(changedTrade(hidden, hidden, async () => new Map()))
})

async function guarded(steps = [swap, tidy, guard]) {
  const signed = message(steps)
  const signature = new Uint8Array(await crypto.subtle.sign('Ed25519', privateKey, signed))
  const wire = (bytes, end) => Buffer.from([...bytes, ...end]).toString('base64')
  return {
    signature: base58.decode(signature),
    body: {
      op: 'market',
      intent: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
      taker,
      transaction: wire(before, new Uint8Array(64)),
      signedTransaction: wire(signed, signature),
      symbol: 'BTC',
      buy: true,
      cents: 100,
    },
  }
}
function setup(t, answer) {
  const report = t.mock.fn()
  const env = { claims: sqlClaims(database()), barred: () => false, report }
  const fetch = t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    assert.equal(url, 'https://api.mainnet-beta.solana.com')
    const { method, params } = JSON.parse(body)
    return Response.json(await answer(method, params))
  })
  return { env, fetch: fetch.mock }
}
const state = (env, { intent }) => trade(env, { op: 'status', intent }).then((r) => r.state)

test('an order with wallet checks goes to Solana once, and its receipt comes from Solana', async (t) => {
  const { body, signature } = await guarded()
  const held = (mint, amount, owner = taker) => ({
    accountIndex: 1,
    mint,
    owner,
    uiTokenAmount: { amount },
  })
  const meta = {
    err: null,
    fee: 205000,
    preBalances: [10_000_000, 0],
    postBalances: [9_795_000, 0],
    preTokenBalances: [held(usdc, '5000000'), held(usdc, '1', pool)],
    postTokenBalances: [held(usdc, '4000000'), held(assets.BTC.mint, '1999'), held(usdc, '9', pool)],
  }
  const { env, fetch } = setup(t, (method, params) => {
    if (method === 'getTransaction') return { result: { meta } }
    assert.equal(method, 'sendTransaction')
    assert.equal(params[0], body.signedTransaction)
    return { result: signature }
  })
  assert.deepEqual(await trade(env, body), {
    status: 'Success',
    signature,
    totalInputAmount: '1000000',
    totalOutputAmount: '1999',
  })
  assert.equal(await state(env, body), 'confirmed')
  assert.deepEqual(await trade(env, body), { status: 'Repeated' })
  assert.equal(fetch.callCount(), 2)

  // SOL is the wallet's own balance, without the network fee.
  const sol = await guarded()
  Object.assign(meta, { postBalances: [29_795_000, 0], postTokenBalances: [held(usdc, '4000000')] })
  const { env: next } = setup(t, (method) =>
    method === 'getTransaction' ? { result: { meta } } : { result: sol.signature },
  )
  const receipt = await trade(next, { ...sol.body, symbol: 'SOL' })
  assert.equal(receipt.totalOutputAmount, '20000000')
})

test('a changed trade is never sent, and one Solana turns down can be placed again', async (t) => {
  const changed = await guarded([tidy, swap])
  const { env, fetch } = setup(t, () => ({ error: { code: -32002 } }))
  assert.deepEqual(await trade(env, changed.body), { status: 'Changed' })
  assert.equal(fetch.callCount(), 0)
  assert.equal(await state(env, changed.body), 'missing')
  assert.deepEqual(env.report.mock.calls[0].arguments, [
    `A wallet changed a trade: step for ${exchange}`,
  ])

  const { body } = await guarded()
  assert.deepEqual(await trade(env, body), { status: 'Refused' })
  assert.deepEqual(await trade(env, (await guarded()).body), { status: 'Refused' })
})

test('an order that fails on Solana stays open for a later check', async (t) => {
  const failed = await guarded()
  const { env } = setup(t, (method) =>
    method === 'getTransaction' ? { result: { meta: { err: {} } } } : { result: failed.signature },
  )
  assert.deepEqual(await trade(env, failed.body), { status: 'Unconfirmed' })
  assert.equal(await state(env, failed.body), 'pending')
})
