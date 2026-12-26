import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { outstanding, previous, submitOnce, checkOrder } from '../src/trading/intent.ts'

const q = {
  taker: '1'.repeat(32),
  requestId: '1',
  intent: 'first-intent',
  signBy: Number.MAX_SAFE_INTEGER,
}
const other = { ...q, requestId: '2', intent: 'second-intent' }
const receipt = { status: 'Success', signature: 'fixture' }
const sign = async () => ({ bytes: new Uint8Array(), signature: 'fixture' })
const run = (send, approve = sign, quote = q, started = 1) =>
  submitOnce({ ...quote, started }, approve, send)

beforeEach(() => {
  const entries = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      get length() {
        return entries.size
      },
      key: (i) => [...entries.keys()][i],
      getItem: (k) => entries.get(k),
      setItem: (k, v) => entries.set(k, v),
    },
  })
})
// Answer the read-only check that follows a lost order.
function answers(t, reply) {
  return t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    assert.equal(url, '/api/trade')
    assert.equal(JSON.parse(body).op, 'status')
    return Response.json(reply(JSON.parse(body)))
  })
}
function lost() {
  throw Error('timeout')
}

test('parallel approvals, stale reviews and replay after a reload dispatch only once', async (t) => {
  const pending = Promise.withResolvers()
  const inFlight = Promise.withResolvers()
  const send = t.mock.fn(() => {
    inFlight.resolve()
    return pending.promise
  })
  const approve = t.mock.fn(sign)
  const first = run(send, approve)
  await inFlight.promise
  await Promise.all(
    Array.from({ length: 100 }, (_, i) =>
      assert.rejects(run(send, approve, { ...q, requestId: String(i) }), /still going through/),
    ),
  )
  assert.equal(previous(q.taker).signature, 'fixture')
  pending.resolve(receipt)
  await first
  const { submitOnce: reloaded } = await import('../src/trading/intent.ts?reload')
  const again = { ...q, started: Date.now() + 5 }
  await assert.rejects(reloaded(again, approve, send), /just finished/)
  await assert.rejects(run(send, approve, other), /just finished/)
  assert.equal(send.mock.callCount(), 1)
  assert.equal(approve.mock.callCount(), 1)
})

test('a lost order blocks new approvals until a read-only check says how it ended', async (t) => {
  await assert.rejects(run(lost), /timeout/)
  await assert.rejects(run(assert.fail, assert.fail, other), /still going through/)
  assert.equal(outstanding().address, q.taker)
  let reply
  answers(t, ({ intent, signature }) => {
    assert.deepEqual([intent, signature], [q.intent, 'fixture'])
    return reply
  })
  for (reply of [
    { state: 'pending' },
    { state: 'missing' },
    { state: 'confirmed' },
    { state: 'confirmed', signature: 'other' },
  ]) {
    assert.equal(await checkOrder(q.taker, q.requestId, true), undefined)
    await assert.rejects(run(assert.fail, assert.fail, other), /still going through/)
  }
  reply = { state: 'confirmed', signature: 'fixture' }
  assert.equal(await checkOrder(q.taker, q.requestId), 'confirmed')
  assert.equal(outstanding(), undefined)
  await assert.rejects(run(assert.fail, assert.fail, other), /just finished/)
  assert.equal((await run(() => receipt, sign, other, Date.now() + 1)).signature, 'fixture')
})

test('an order that failed, or never arrived, makes way for the next one', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  let state = 'failed'
  answers(t, () => ({ state }))
  await assert.rejects(run(lost), /timeout/)
  assert.equal(await checkOrder(q.taker, q.requestId), 'failed')
  await assert.rejects(run(lost, sign, other, Date.now() + 1), /timeout/)
  state = 'missing'
  assert.equal(await checkOrder(q.taker, other.requestId), undefined)
  t.mock.timers.tick(180_000)
  assert.equal(await checkOrder(q.taker, other.requestId), 'failed')
  assert.equal(outstanding(), undefined)
})

test('a refused or repeated order leaves nothing to follow up', async () => {
  for (const [status, reason] of [
    ['Refused', /turned down/],
    ['Repeated', /just placed/],
  ]) {
    const quote = { ...q, requestId: status, intent: status }
    await assert.rejects(
      run(() => ({ status }), sign, quote, Date.now() + 1),
      (e) => e.reason === 'failed' && reason.test(e.message),
    )
    assert.equal(outstanding(), undefined)
  }
})

test('a market maker’s signature is kept as soon as it is known', async (t) => {
  const unsigned = () => ({ bytes: new Uint8Array() })
  await assert.rejects(
    run(() => ({ status: 'Unconfirmed', signature: 'maker' }), unsigned),
    { reason: 'unknown' },
  )
  assert.equal(previous(q.taker).signature, 'maker')
  answers(t, ({ signature }) => ({ state: 'confirmed', signature }))
  assert.equal(await checkOrder(q.taker, q.requestId), 'confirmed')
})

test('canceled or expired approval allows safe retry. Storage failure blocks dispatch', async () => {
  const rejected = () => {
    throw Error('rejected')
  }
  await assert.rejects(run(assert.fail, rejected), /rejected/)
  await assert.rejects(run(assert.fail, assert.fail, { ...q, signBy: 0 }), /expired/)
  assert.equal(previous(q.taker), undefined)
  localStorage.setItem = () => {}
  await assert.rejects(run(assert.fail), /store data/)
})

test('a person who checked their wallet can move on, but only from that order', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 200 })
  answers(t, () => ({ state: 'pending' }))
  await assert.rejects(run(lost), /timeout/)
  assert.equal(await checkOrder(q.taker, q.requestId, true), undefined)
  t.mock.timers.tick(180_001)
  assert.equal(await checkOrder(q.taker, 'other', true), 'closed')
  await assert.rejects(run(assert.fail), /still going through/)
  assert.equal(await checkOrder(q.taker, q.requestId, true), 'closed')
  await assert.rejects(run(assert.fail, assert.fail, q, Date.now() + 1), /just finished/)
})

test('a receipt for another transaction leaves the order open', async () => {
  await assert.rejects(
    run(() => ({ status: 'Success', signature: 'wrong' })),
    { reason: 'unknown' },
  )
  assert.equal(outstanding().address, q.taker)
})

test('confirmation is still shown if recording completion fails. Another dispatch stays blocked', async (t) => {
  const send = t.mock.fn(() => {
    localStorage.setItem = () => {
      throw Error('quota')
    }
    return receipt
  })
  assert.equal((await run(send)).signature, 'fixture')
  await assert.rejects(run(send), /still going through/)
  assert.equal(send.mock.callCount(), 1)
})

test('a corrupted completion cannot unlock a wallet', async (t) => {
  const approve = t.mock.fn(sign)
  const send = t.mock.fn()
  const record = JSON.stringify({ id: 'previous', at: 1, closed: 'unknown' })
  for (const value of [record, '']) {
    localStorage.setItem('wyklo:execution:' + q.taker, value)
    await assert.rejects(run(send, approve), /store data/)
  }
  assert.equal(approve.mock.callCount(), 0)
  assert.equal(send.mock.callCount(), 0)
})

test('an expired quote neither asks for approval nor dispatches after a slow approval', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100 })
  const send = t.mock.fn(async () => receipt)
  const approve = t.mock.fn(async () => {
    t.mock.timers.tick(10)
    return sign()
  })
  for (const signBy of [100, NaN, Infinity, '110']) {
    await assert.rejects(run(send, approve, { ...q, signBy }), /expired/)
  }
  assert.equal(approve.mock.callCount(), 0)
  await assert.rejects(run(send, approve, { ...q, signBy: 110 }), /expired/)
  assert.equal(previous(q.taker), undefined)
  assert.equal(send.mock.callCount(), 0)
  await run(send, approve, { ...q, signBy: 200 })
  assert.equal(send.mock.callCount(), 1)
})
