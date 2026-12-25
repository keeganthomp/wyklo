import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getWallets } from '@wallet-standard/app'
import { getBase58Decoder } from '@solana/codecs-strings'
import { liveOrder } from '../src/trading/orders.ts'
import { emptyMessage } from './transaction.mjs'

// Replacing the modal disconnects the previous receipt, just like the browser.
function reviewDialog(t) {
  let pane
  const dialog = Object.assign(new EventTarget(), {
    open: true,
    dataset: {},
    querySelector: (selector) => (selector === '.receipt' ? pane : null),
  })
  const content = {
    set innerHTML(_) {
      if (pane) pane.isConnected = false
      pane = {
        isConnected: true,
        lastElementChild: { isConnected: true },
        querySelector() {},
        append(button) {
          this.wallet = button
        },
      }
    },
  }
  globalThis.window = new EventTarget()
  globalThis.document = Object.assign(new EventTarget(), {
    querySelector: () => null,
    getElementById: (id) => ({ dialog, content })[id] ?? { querySelector() {} },
    createElement: () => ({}),
  })
  t.after(() => {
    delete globalThis.window
    delete globalThis.document
  })
  return () => pane
}

test('market changes discard late quotes and signatures but preserve an in-flight receipt', async (t) => {
  const pane = reviewDialog(t)
  const entries = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k) => entries.get(k), setItem: (k, v) => entries.set(k, v) },
  })
  t.after(() => delete globalThis.localStorage)
  const { default: live } = await import('../src/trading/live.ts')
  const order = liveOrder('SOL', true, '100', 50)
  const filled = t.mock.fn()
  const review = () => live.openReview(order, { build: () => order, changed() {}, clear() {}, filled })

  // Only the signature bytes change.
  const pub = new Uint8Array(32).fill(1)
  const signature = new Uint8Array(64).fill(2)
  const message = emptyMessage(pub)
  const unsigned = Buffer.from([...message, ...new Uint8Array(64)]).toString('base64')
  const base58 = getBase58Decoder()
  const address = base58.decode(pub)
  const chains = ['solana:mainnet']
  const accounts = [{ address, chains, features: ['solana:signTransaction'] }]
  const approval = Promise.withResolvers()
  const signTransaction = t.mock.fn(async ({ transaction }) => {
    await approval.promise
    transaction.set(signature, message.length)
    return [{ signedTransaction: transaction }]
  })
  t.after(
    getWallets().register({
      accounts,
      chains,
      features: {
        'standard:connect': { connect: async () => ({ accounts }) },
        'solana:signTransaction': { signTransaction, supportedTransactionVersions: ['legacy', 0, 1] },
      },
    }),
  )

  let signal
  let receipt
  const quote = Promise.withResolvers()
  const dispatch = t.mock.fn(() => receipt?.promise ?? Response.json({ blocked: true }))
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/api/trade') return dispatch()
    signal = options.signal
    await quote.promise
    return Response.json({
      ...order,
      transaction: unsigned,
      taker: address,
      requestId: crypto.randomUUID(),
      swapMode: 'ExactIn',
      inAmount: order.amount,
      outAmount: '2000000000',
      otherAmountThreshold: '1990000000',
    })
  })
  const switchDuringQuote = review()
  await pane().wallet.onclick()
  switchDuringQuote()
  assert.ok(signal.aborted)
  quote.resolve()

  async function approve() {
    const switchMarket = review()
    await t.waitFor(() => assert.equal(pane().lastElementChild.disabled, false))
    pane().lastElementChild.onclick()
    return switchMarket
  }
  const switchDuringSigning = await approve()
  await t.waitFor(() => assert.equal(signTransaction.mock.callCount(), 1))
  switchDuringSigning()
  approval.resolve()
  await navigator.locks.request('wyklo:execution:' + address, () => {})
  assert.equal(dispatch.mock.callCount(), 0)
  assert.equal(entries.size, 0)

  receipt = Promise.withResolvers()
  const switchAfterSending = await approve()
  await t.waitFor(() => assert.equal(dispatch.mock.callCount(), 1))
  switchAfterSending()
  receipt.resolve(Response.json({ status: 'Success', code: 0, signature: base58.decode(signature) }))
  await t.waitFor(() => assert.equal(filled.mock.callCount(), 1))
  assert.match(pane().innerHTML, /Order confirmed/)
})
