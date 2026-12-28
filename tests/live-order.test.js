import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { getWallets } from '@wallet-standard/app'
import { getBase58Decoder } from '@solana/codecs-strings'
import { outstanding } from '../src/trading/intent.ts'
import { placeOrder } from '../src/trading/live.ts'
import { liveOrder } from '../src/trading/orders.ts'
import { walletLink } from '../src/trading/wallet.ts'
import { emptyMessage } from './transaction.mjs'

const saved = new Map()
beforeEach(() => {
  saved.clear()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      get length() {
        return saved.size
      },
      key: (i) => [...saved.keys()][i],
      getItem: (k) => saved.get(k) ?? null,
      setItem: (k, v) => saved.set(k, v),
    },
  })
})

const base58 = getBase58Decoder()
const chains = ['solana:mainnet']
const accountOf = (fill) => ({
  address: base58.decode(new Uint8Array(32).fill(fill)),
  chains,
  features: ['solana:signTransaction'],
})
const account = accountOf(1)
// Only the signature bytes change.
const signature = new Uint8Array(64).fill(2)
const message = emptyMessage(new Uint8Array(32).fill(1))
const unsigned = Buffer.from([...message, ...new Uint8Array(64)]).toString('base64')

// A wallet that has met Wyklo before, and signs once `approval` resolves.
function mockWallet(t, approval) {
  let change
  const wallet = {
    name: 'Mock',
    accounts: [],
    chains,
    features: {
      'standard:connect': {
        connect: t.mock.fn(async () => {
          wallet.accounts = [account]
          return wallet
        }),
      },
      'standard:events': {
        on(_, listener) {
          change = listener
          return () => (change = undefined)
        },
      },
      'solana:signTransaction': {
        supportedTransactionVersions: ['legacy', 0, 1],
        signTransaction: t.mock.fn(async ({ transaction }) => {
          await approval
          transaction.set(signature, message.length)
          return [{ signedTransaction: transaction }]
        }),
      },
    },
  }
  t.after(getWallets().register(wallet))
  return {
    connect: wallet.features['standard:connect'].connect.mock,
    sign: wallet.features['solana:signTransaction'].signTransaction.mock,
    switchTo(accounts) {
      wallet.accounts = accounts
      change({ accounts })
    },
  }
}

const order = liveOrder('SOL', true, '100', 50)
const quote = {
  ...order,
  transaction: unsigned,
  taker: account.address,
  signatureFeePayer: account.address,
  requestId: 'request-1',
  swapMode: 'ExactIn',
  inAmount: order.amount,
  outAmount: '2000000000',
  otherAmountThreshold: '1990000000',
}
const receipt = { status: 'Success', signature: base58.decode(signature) }

async function setup(t, approval, dispatch = async () => receipt) {
  const wallet = mockWallet(t, approval)
  const link = walletLink(() => {})
  await link.connect(link.candidates()[0])
  const send = t.mock.fn(dispatch)
  t.mock.method(globalThis, 'fetch', async (url) =>
    Response.json(url === '/api/trade' ? await send() : quote),
  )
  const cancel = new AbortController()
  const sent = t.mock.fn()
  const asking = t.mock.fn()
  const place = (agreed = () => true) =>
    placeOrder(link.current, order, undefined, { agreed, asking, sent, cancel: cancel.signal })
  return { wallet, link, send: send.mock, sent: sent.mock, cancel, place }
}

test('one tap and one approval place an order, and its cost is remembered', async (t) => {
  const { place, send, sent, wallet } = await setup(t)
  assert.deepEqual(await place(), receipt)
  assert.deepEqual([wallet.sign.callCount(), sent.callCount(), send.callCount()], [1, 1, 1])
  assert.equal(outstanding(), undefined)
  assert.ok(saved.has('wyklo:basis:' + account.address))
})

test('a price the person did not agree to never reaches their wallet', async (t) => {
  const { place, send, wallet } = await setup(t)
  await assert.rejects(
    place((q) => q.value > 100),
    { reason: 'failed', message: /just changed/ },
  )
  assert.equal(wallet.sign.callCount() + send.callCount(), 0)
})

test('canceling throws away a signature that comes later', async (t) => {
  const approval = Promise.withResolvers()
  const { place, send, cancel, wallet } = await setup(t, approval.promise)
  const placed = place()
  await t.waitFor(() => assert.equal(wallet.sign.callCount(), 1))
  cancel.abort()
  await assert.rejects(placed, { reason: 'canceled' })
  approval.resolve()
  await navigator.locks.request('wyklo:execution:' + account.address, () => {})
  assert.equal(send.callCount(), 0)
  assert.equal(outstanding(), undefined)
})

test('once an order is on its way, canceling changes nothing and losing track says so', async (t) => {
  const reply = Promise.withResolvers()
  const { place, send, cancel } = await setup(t, undefined, () => reply.promise)
  const placed = place()
  await t.waitFor(() => assert.equal(send.callCount(), 1))
  cancel.abort()
  reply.reject(Error('dropped'))
  await assert.rejects(placed, { reason: 'unknown' })
  assert.equal(outstanding().address, account.address)
})

test('a wallet comes back without asking, follows account changes and forgets on request', async (t) => {
  const wallet = mockWallet(t)
  const changed = t.mock.fn()
  const link = walletLink(changed)
  await link.reconnect()
  assert.equal(link.current, undefined)
  assert.equal(wallet.connect.callCount(), 0)
  await link.connect(link.candidates()[0])
  assert.deepEqual(link.current.taker, { address: account.address, signsV1: true })

  const next = walletLink(changed)
  await next.reconnect()
  assert.deepEqual(wallet.connect.calls[1].arguments, [{ silent: true }])
  const { taker } = next.current
  const other = accountOf(3)
  wallet.switchTo([other, account])
  assert.equal(next.current.taker.address, taker.address)
  wallet.switchTo([other])
  assert.equal(next.current.taker.address, other.address)
  wallet.switchTo([])
  assert.equal(next.current, undefined)

  next.disconnect()
  await walletLink(changed).reconnect()
  assert.equal(wallet.connect.callCount(), 2)
})

// The same order with a second signer ahead of the wallet, who pays the fee.
const payer = new Uint8Array(32).fill(7)
const shared = emptyMessage(payer, undefined, [new Uint8Array(32).fill(1)])
shared[1] = 2
const paidBy = new Uint8Array(64).fill(4)
const covered = {
  ...quote,
  signatureFeePayer: base58.decode(payer),
  transaction: Buffer.from([...shared, ...new Uint8Array(128)]).toString('base64'),
  cover: { lamports: 14_000, until: Date.now() + 60_000, opens: true, seal: 'sealed' },
}
// A wallet that signs in second place, and a server that covers fees unless told otherwise.
async function coveredSetup(t, answers = {}) {
  const wallet = mockWallet(t)
  const link = walletLink(() => {}, true)
  await link.connect(link.candidates()[0])
  t.mock.method(
    link.current.wallet.features['solana:signTransaction'],
    'signTransaction',
    async ({ transaction }) => {
      transaction.set(signature, shared.length + 64)
      return [{ signedTransaction: transaction }]
    },
  )
  const asked = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url !== '/api/trade') return asked.push('jupiter') && Response.json(quote)
    const body = JSON.parse(options.body)
    asked.push(body.op)
    if (body.op in answers) return answers[body.op](body)
    if (body.op === 'order') return Response.json(covered)
    const bytes = Buffer.from(body.signedTransaction, 'base64')
    if (body.op === 'market') {
      assert.deepEqual([...bytes.subarray(shared.length)], [...paidBy, ...signature])
      return Response.json({ status: 'Success', signature: base58.decode(paidBy) })
    }
    assert.equal(body.seal, 'sealed')
    assert.equal(body.opens, true)
    bytes.set(paidBy, shared.length)
    return Response.json({ transaction: bytes.toString('base64') })
  })
  const place = (agreed = () => true) =>
    placeOrder(link.current, order, undefined, {
      agreed,
      asking() {},
      sent() {},
      cancel: new AbortController().signal,
    })
  return { asked, place, wallet }
}

test('a covered order is signed by the wallet, then by Wyklo, and followed by Wyklo’s signature', async (t) => {
  const { asked, place } = await coveredSetup(t)
  const { signature: known } = await place((q) => q.cover.lamports === 14_000)
  assert.equal(known, base58.decode(paidBy))
  assert.deepEqual(asked, ['order', 'cover', 'market'])
  assert.equal(outstanding(), undefined)
})

test('trouble covering a fee never stops a trade, and never sends one', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  // This order isn't covered, so the wallet is asked to pay.
  const uncovered = await coveredSetup(t, { order: () => Response.json(null) })
  await assert.rejects(uncovered.place((q) => q.cover))
  assert.deepEqual(uncovered.asked, ['order', 'jupiter'])
  t.mock.restoreAll()
  for (const answer of [
    () => Response.json({ status: 'Refused' }),
    () => {
      throw Error('dropped')
    },
  ]) {
    const refused = await coveredSetup(t, { cover: answer })
    await assert.rejects(refused.place(), { reason: 'failed', message: /couldn’t cover/ })
    assert.deepEqual(refused.asked, ['order', 'cover'])
    assert.equal(outstanding(), undefined)
    // The next try goes straight to Jupiter for a while.
    await assert.rejects(refused.place((q) => q.cover))
    assert.equal(refused.asked.at(-1), 'jupiter')
    t.mock.timers.tick(20_001)
    t.mock.restoreAll()
  }
})
