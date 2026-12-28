import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { getBase58Decoder } from '@solana/codecs-strings'
import { assets, usdc } from '../src/market/assets.ts'
import { outstanding } from '../src/trading/intent.ts'
import { liveOrder } from '../src/trading/orders.ts'
import { limitDesk, readLimit, stranded } from '../src/trading/trigger.ts'
import { hasLimits } from '../src/trading/limit-wallets.ts'
import { liveLimits } from '../src/ui/live-limits.ts'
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
const addressOf = (fill) => base58.decode(new Uint8Array(32).fill(fill))
const address = addressOf(1)
const vault = addressOf(7)
const signature = new Uint8Array(64).fill(2)
const message = emptyMessage(new Uint8Array(32).fill(1))
const unsigned = Buffer.from([...message, ...new Uint8Array(64)]).toString('base64')
const order = liveOrder('SOL', true, '100', 50)
const id = '7f1c4d5e-0000-4000-8000-000000000001'
const row = {
  id,
  orderType: 'single',
  orderState: 'open',
  inputMint: usdc,
  outputMint: assets.SOL.mint,
  triggerMint: assets.SOL.mint,
  triggerCondition: 'below',
  triggerPriceUsd: 50,
  remainingInputAmount: '100000000',
  expiresAt: 2e12,
}
const one = () => 1
const declined = Object.assign(Error('User rejected the request.'), { code: 4001 })

// Jupiter, as far as a wallet's limit orders go. `answers` replaces one path's answer.
function setup(t, answers = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  // Waits between tries pass at once.
  const clock = setInterval(() => t.mock.timers.tick(1000), 1)
  t.after(() => clearInterval(clock))
  const wallet = { accounts: [], features: {} }
  const account = { address }
  wallet.accounts.push(account)
  const sign = t.mock.fn(async ({ transaction }) => {
    transaction.set(signature, message.length)
    return [{ signedTransaction: transaction }]
  })
  const say = t.mock.fn(async ({ message: words }) => [
    { signedMessage: words, signature: new Uint8Array(64).fill(3) },
  ])
  wallet.features['solana:signTransaction'] = { signTransaction: sign }
  wallet.features['solana:signMessage'] = { signMessage: say }
  // Orders in the same millisecond count as one tap, so time moves on with every look.
  let now = Date.now()
  t.mock.method(Date, 'now', () => ++now)
  const calls = []
  let tokens = 0
  const usual = {
    'POST /auth/challenge': () => ({
      challenge: `Sign this message to authenticate with Jupiter that you are the owner of ${address}.`,
    }),
    'POST /auth/verify': () => ({ accessToken: 'access' + ++tokens, refreshToken: 'refresh' + tokens }),
    'POST /auth/refresh': () => ({ accessToken: 'access' + ++tokens, refreshToken: 'refresh' + tokens }),
    'GET /vault': () => ({ vaultPubkey: vault }),
    'POST /deposit/craft': ({ inputMint, amount }) => ({
      transaction: unsigned,
      requestId: 'deposit-' + calls.length,
      receiverAddress: vault,
      mint: inputMint,
      amount,
    }),
    'POST /orders/price': () => ({ id, txSignature: base58.decode(signature) }),
    'GET /orders/history': () => ({ orders: [], pagination: { total: 0 } }),
    'POST /orders/price/cancel': () => ({ transaction: unsigned, requestId: 'back-1' }),
    'POST /orders/price/confirm-cancel': () => ({ id }),
    'PATCH /orders/price': () => ({ id }),
  }
  t.mock.method(globalThis, 'fetch', async (url, { method, body, headers }) => {
    const { pathname, searchParams } = new URL(url)
    const path = method + ' ' + pathname.slice('/trigger/v2'.length).replace('/' + id, '')
    const given = body && JSON.parse(body)
    calls.push({ path, body: given, token: headers.Authorization })
    const answer = await (answers[path] ?? usual[path])(given, searchParams, headers)
    return answer instanceof Response ? answer : Response.json(answer)
  })
  const connection = { wallet, account, taker: { address, signsV1: true } }
  const desk = limitDesk(connection)
  const asking = t.mock.fn()
  const sent = t.mock.fn()
  return {
    desk,
    connection,
    calls,
    sign: sign.mock,
    say: say.mock,
    steps: { asking, sent },
    sent: sent.mock,
    asked: () => asking.mock.calls.map((c) => c.arguments[0]),
    count: (path) => calls.filter((c) => c.path === path).length,
    wallet,
  }
}
const no = (error, status) => Response.json({ error }, { status })
const drop = () => {
  throw TypeError('Failed to fetch')
}

test('the first order signs in, approves once and waits below the market', async (t) => {
  const { desk, calls, steps, asked, say } = setup(t)
  const before = Date.now()
  const placed = await desk.place(order, steps)
  assert.deepEqual(asked(), ['sign in', 'approve'])
  const { expires, ...rest } = placed
  assert.deepEqual(rest, { id, symbol: 'SOL', buy: true, amount: 100, limit: 50, state: 'open' })
  assert.ok(expires >= before + 30 * 86_400_000)
  const { body } = calls.find((c) => c.path === 'POST /orders/price')
  assert.equal(body.triggerCondition, 'below')
  assert.equal(body.triggerMint, assets.SOL.mint)
  assert.equal(body.triggerPriceUsd, 50)
  assert.equal(body.inputAmount, '100000000')
  assert.equal(outstanding(), undefined)
  // The next one only needs its approval.
  await desk.place({ ...order, amount: '50000000' }, steps)
  assert.equal(say.callCount(), 1)
  // Nothing that could act for the wallet is ever saved.
  assert.doesNotMatch(JSON.stringify([...saved]), /access|refresh/)
})

test('a sale waits above the market', async (t) => {
  const { desk, calls, steps } = setup(t)
  const sale = liveOrder('SOL', false, '100', 50)
  assert.equal((await desk.place(sale, steps)).amount, 2)
  const { body } = calls.find((c) => c.path === 'POST /orders/price')
  assert.equal(body.triggerCondition, 'above')
  assert.equal(body.triggerMint, body.inputMint)
})

test('a deposit made while typing is used once, and only for the same order', async (t) => {
  const { desk, count, steps } = setup(t)
  await desk.signIn(steps)
  desk.prepare(order)
  desk.prepare(order)
  await desk.place(order, steps)
  assert.equal(count('POST /deposit/craft'), 1)
  await desk.place(order, steps)
  assert.equal(count('POST /deposit/craft'), 2)
  desk.prepare(order)
  await desk.place({ ...order, amount: '50000000' }, steps)
  assert.equal(count('POST /deposit/craft'), 4)
})

test('a lost answer is asked for again with the same signature, never a second one', async (t) => {
  let tries = 0
  const { desk, calls, steps, sign } = setup(t, {
    'POST /orders/price': () =>
      ++tries < 3 ? drop() : { id, txSignature: base58.decode(signature), message: 'Already created' },
  })
  await desk.place(order, steps)
  const sends = calls.filter((c) => c.path === 'POST /orders/price')
  assert.equal(sends.length, 3)
  assert.deepEqual(sends[0].body, sends[2].body)
  assert.equal(sign.callCount(), 1)
})

test('only a first refusal means no money moved', async (t) => {
  const refused = setup(t, { 'POST /orders/price': () => no('Order must be at least 10 USD', 400) })
  await assert.rejects(refused.desk.place(order, refused.steps), {
    reason: 'failed',
    message: 'Order must be at least 10 USD.',
  })
  assert.equal(outstanding(), undefined)
})

test('a refusal after a lost answer leaves the order open to checking', async (t) => {
  let tries = 0
  const lost = setup(t, {
    'POST /orders/price': () => (++tries === 1 ? drop() : no('Deposit request already used', 400)),
  })
  await assert.rejects(lost.desk.place(order, lost.steps), { reason: 'unknown' })
  assert.equal(outstanding().entry.signature, base58.decode(signature))
})

test('a deposit that goes elsewhere never reaches the wallet', async (t) => {
  for (const change of [{ receiverAddress: addressOf(9) }, { mint: assets.BTC.mint }, { amount: '1' }]) {
    const { desk, steps, sign } = setup(t, {
      'POST /deposit/craft': ({ inputMint, amount }) => ({
        transaction: unsigned,
        requestId: 'deposit',
        receiverAddress: vault,
        mint: inputMint,
        amount,
        ...change,
      }),
    })
    await assert.rejects(desk.place(order, steps), { reason: 'failed' })
    assert.equal(sign.callCount(), 0)
    t.mock.reset()
  }
})

test('a wallet only signs in with words about itself', async (t) => {
  const { desk, steps, say } = setup(t, {
    'POST /auth/challenge': () => ({
      challenge: 'Sign to authenticate with Jupiter as ' + addressOf(9),
    }),
  })
  await assert.rejects(desk.signIn(steps), { reason: 'failed' })
  assert.equal(say.callCount(), 0)
})

test('canceling takes one approval, and a late answer is asked for again', async (t) => {
  let tries = 0
  const { desk, calls, steps } = setup(t, {
    'POST /orders/price/confirm-cancel': () => (++tries === 1 ? drop() : { id }),
  })
  await desk.cancel({ id }, steps)
  const confirms = calls.filter((c) => c.path === 'POST /orders/price/confirm-cancel')
  assert.equal(confirms.length, 2)
  assert.deepEqual(confirms[0].body, confirms[1].body)
  assert.equal(confirms[0].body.cancelRequestId, 'back-1')
})

test('money comes back even when Jupiter has to sign for it too', async (t) => {
  // The other signer is first, as the one that pays.
  const shared = emptyMessage(new Uint8Array(32).fill(7), undefined, [new Uint8Array(32).fill(1)])
  shared[1] = 2
  const transaction = Buffer.from([...shared, ...new Uint8Array(128)]).toString('base64')
  const { desk, steps, wallet, count } = setup(t, {
    'POST /orders/price/cancel': () => ({ transaction, requestId: 'back-1' }),
  })
  wallet.features['solana:signTransaction'].signTransaction = async ({ transaction: given }) => {
    given.set(signature, shared.length + 64)
    return [{ signedTransaction: given }]
  }
  await desk.cancel({ id }, steps)
  assert.equal(count('POST /orders/price/confirm-cancel'), 1)
})

test('an interrupted cancel can be finished later', async (t) => {
  const { desk, steps, wallet, count } = setup(t)
  const { signTransaction } = wallet.features['solana:signTransaction']
  wallet.features['solana:signTransaction'].signTransaction = async () => {
    throw declined
  }
  await assert.rejects(desk.cancel({ id }, steps), { reason: 'canceled' })
  assert.equal(count('POST /orders/price/confirm-cancel'), 0)
  wallet.features['solana:signTransaction'].signTransaction = signTransaction
  await desk.cancel({ id }, steps)
  assert.equal(count('POST /orders/price/cancel'), 2)
})

test('an old sign-in renews itself once, however many ask', async (t) => {
  const { desk, count, steps } = setup(t, {
    'GET /orders/history': (_, __, { Authorization }) =>
      Authorization === 'Bearer access1'
        ? no('Unauthorized', 401)
        : { orders: [row], pagination: { total: 1 } },
  })
  await desk.signIn(steps)
  const { orders } = await desk.open(one, [], true)
  assert.equal(orders.length, 1)
  assert.equal(count('POST /auth/refresh'), 1)
  assert.ok(desk.signedIn)
})

test('every order that holds money is listed, on every page and after a failure', async (t) => {
  const many = Array.from({ length: 130 }, (_, i) => ({ ...row, id: id.slice(0, -3) + String(100 + i) }))
  const deposit = { type: 'deposit', state: 'success' }
  const stuck = { ...row, id: id.slice(0, -3) + '900', orderState: 'failed', events: [deposit] }
  const other = { ...row, id: id.slice(0, -3) + '901', orderType: 'oco' }
  const { desk, steps } = setup(t, {
    'GET /orders/history': (_, q) => {
      const all = q.get('state') === 'active' ? [...many, other] : [stuck]
      const at = Number(q.get('offset'))
      return { orders: all.slice(at, at + 100), pagination: { total: all.length } }
    },
  })
  await desk.signIn(steps)
  const { orders, others } = await desk.open(one, [], true)
  assert.equal(orders.length, 131)
  assert.equal(others, 1)
  assert.equal(orders.at(-1).state, 'returning')
})

test('an order reads the same way it was placed, or not at all', () => {
  assert.deepEqual(readLimit(row, one), {
    id,
    symbol: 'SOL',
    buy: true,
    amount: 100,
    limit: 50,
    expires: 2e12,
    state: 'open',
  })
  assert.equal(readLimit({ ...row, orderState: 'pending_withdraw' }, one).state, 'returning')
  // A state Jupiter adds later must never hide an order.
  assert.equal(readLimit({ ...row, orderState: 'something new' }, one).state, 'open')
  const stock = { ...row, inputMint: assets.NVDA.mint, outputMint: usdc, triggerMint: assets.NVDA.mint }
  const sale = { ...stock, triggerCondition: 'above' }
  assert.equal(readLimit(sale, () => 2).amount, 2)
  for (const change of [
    { id: '<img>' },
    { orderType: 'oco' },
    { trailingBps: 100 },
    { triggerCondition: 'above' },
    { triggerPriceUsd: '50' },
    { outputMint: addressOf(9) },
    { remainingInputAmount: '-1' },
  ])
    assert.equal(readLimit({ ...row, ...change }, one), undefined)
  const deposit = { type: 'deposit', state: 'success' }
  assert.ok(stranded({ orderState: 'failed', events: [deposit] }))
  assert.ok(!stranded({ orderState: 'failed', events: [] }))
  const back = { type: 'withdrawal', state: 'success' }
  assert.ok(!stranded({ orderState: 'failed', events: [deposit, back] }))
})

// The list a person sees, over the same Jupiter.
function listed(t, answers) {
  globalThis.document = Object.assign(new EventTarget(), { hidden: true })
  t.after(() => delete globalThis.document)
  const jupiter = setup(t, answers)
  const ended = t.mock.fn()
  const returned = t.mock.fn()
  const changed = t.mock.fn()
  const limits = liveLimits({
    connection: () => jupiter.connection,
    shares: one,
    mark: () => 60,
    changed,
    ended,
    returned,
  })
  return { ...jupiter, limits, ended: ended.mock, returned: returned.mock, changed: changed.mock }
}
const pages = (lists) => (_, q) => {
  const orders = lists[q.get('state')]
  return { orders, pagination: { total: orders.length } }
}

test('an order stays listed until Jupiter says how it ended', async (t) => {
  const lists = { active: [row], past: [] }
  const { limits, steps, ended } = listed(t, { 'GET /orders/history': pages(lists) })
  await limits.show(steps)
  const [first] = limits.orders
  await limits.refresh()
  // Unchanged orders keep their identity, so a sheet that is open on one stays valid.
  assert.equal(limits.orders[0], first)
  lists.active = []
  await limits.refresh()
  assert.equal(limits.orders[0], first)
  assert.equal(ended.callCount(), 0)
  assert.ok(hasLimits(address))
  lists.past = [{ ...row, orderState: 'filled', inputUsed: '100000000', outputAmount: '2000000000' }]
  await limits.refresh()
  await limits.refresh()
  assert.equal(limits.orders.length, 0)
  assert.deepEqual(
    ended.calls.map((c) => c.arguments),
    [[first, { state: 'filled', input: '100000000', output: '2000000000' }]],
  )
  assert.ok(!hasLimits(address))
})

test('watching an order costs one request, and money stuck elsewhere is still found', async (t) => {
  const lists = { active: [], past: [] }
  const { limits, steps, count } = listed(t, { 'GET /orders/history': pages(lists) })
  // Placing first must not stand in for a look through the past.
  const placed = await limits.place(order, steps)
  lists.active = [row]
  const events = [{ type: 'deposit', state: 'success' }]
  lists.past = [{ ...row, id: id.slice(0, -3) + '900', orderState: 'failed', events }]
  assert.equal(placed.id, row.id)
  await limits.refresh()
  assert.deepEqual(
    limits.orders.map((o) => o.state),
    ['open', 'returning'],
  )
  lists.past = []
  lists.active.push({ ...row, id: id.slice(0, -3) + '900', orderState: 'pending_withdraw' })
  await limits.refresh()
  const before = count('GET /orders/history')
  await limits.refresh()
  assert.equal(count('GET /orders/history'), before + 1)
})

test('a busy Jupiter delays a cancel or an order, and never stops it', async (t) => {
  const busy = (then) => {
    let tries = 0
    return (...given) => (++tries < 4 ? no('Too many requests', 429) : then(...given))
  }
  const { desk, steps, count, sign } = setup(t, {
    'POST /orders/price': busy(() => ({ id, txSignature: base58.decode(signature) })),
    'POST /orders/price/cancel': busy(() => ({ transaction: unsigned, requestId: 'back-1' })),
    'POST /orders/price/confirm-cancel': busy(() => ({ id })),
  })
  const placed = await desk.place(order, steps)
  await desk.cancel(placed, steps)
  assert.equal(count('POST /orders/price'), 4)
  assert.equal(count('POST /orders/price/confirm-cancel'), 4)
  assert.equal(sign.callCount(), 2)
})

test('a failed read never empties the list', async (t) => {
  let down = false
  const list = pages({ active: [row], past: [] })
  const { limits, steps } = listed(t, {
    'GET /orders/history': (...q) => (down ? no('Internal error', 500) : list(...q)),
  })
  await limits.show(steps)
  down = true
  await assert.rejects(limits.refresh())
  assert.equal(limits.orders.length, 1)
})

test('a cancel that stops halfway shows money to take back, and finishing it clears the list', async (t) => {
  const lists = { active: [row], past: [] }
  const { limits, steps, returned, wallet } = listed(t, {
    'GET /orders/history': pages(lists),
    'POST /orders/price/cancel': () => {
      lists.active = [{ ...row, orderState: 'pending_withdraw' }]
      return { transaction: unsigned, requestId: 'back-1' }
    },
  })
  await limits.show(steps)
  const feature = wallet.features['solana:signTransaction']
  const { signTransaction } = feature
  feature.signTransaction = async () => {
    throw declined
  }
  await assert.rejects(limits.cancel(limits.orders[0], steps), { reason: 'canceled' })
  assert.equal(limits.orders[0].state, 'returning')
  assert.equal(returned.callCount(), 0)
  feature.signTransaction = signTransaction
  await limits.cancel(limits.orders[0], steps)
  assert.equal(limits.orders.length, 0)
  assert.equal(returned.callCount(), 1)
})

test('this browser remembers a wallet has orders before the first one is sent', async (t) => {
  let known
  const { limits, steps } = listed(t, {
    'POST /orders/price': () => {
      known = hasLimits(address)
      return no('Jupiter is down', 503)
    },
  })
  await assert.rejects(limits.place(order, steps), { reason: 'unknown' })
  assert.ok(known)
  assert.ok(hasLimits(address))
})

test('a limit only moves to a price the market has not reached', async (t) => {
  const { limits, steps, count } = listed(t, {
    'GET /orders/history': pages({ active: [row], past: [] }),
  })
  await limits.show(steps)
  await assert.rejects(limits.move(limits.orders[0], 61), /Set a price below \$60/)
  assert.equal(count('PATCH /orders/price'), 0)
  await limits.move(limits.orders[0], 55)
  assert.equal(limits.orders[0].limit, 55)
})
