import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { outstanding, previous, submitOnce, checkOrder } from '../src/trading/intent.ts'

const q = { taker: '1'.repeat(32), requestId: '1', expires: Number.MAX_SAFE_INTEGER }
const sign = async () => ({ bytes: new Uint8Array(), signature: 'fixture' })
const run = (send, approve = sign, quote = q, start = 1) => submitOnce(quote, start, approve, send)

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
      assert.rejects(run(send, approve, { ...q, requestId: String(i) }), /progress/),
    ),
  )
  assert.equal(previous(q.taker).signature, 'fixture')
  pending.resolve({ status: 'Success', signature: 'fixture' })
  await first
  const { submitOnce: reloaded } = await import('../src/trading/intent.ts?reload')
  await assert.rejects(reloaded(q, Date.now() + 5, approve, send), /completed/)
  await assert.rejects(run(send, approve, { ...q, requestId: 'other' }), /completed/)
  assert.equal(send.mock.callCount(), 1)
  assert.equal(approve.mock.callCount(), 1)
})
test('a timeout blocks new approvals until a read-only check resolves the original', async (t) => {
  const send = t.mock.fn(() => {
    throw Error('timeout')
  })
  await assert.rejects(run(send), /timeout/)
  const other = { ...q, requestId: '2' }
  await assert.rejects(run(send, sign, other), /progress/)
  let status = null
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    assert.equal(JSON.parse(body).method, 'getSignatureStatuses')
    assert.equal(JSON.parse(body).signature, 'fixture')
    return Response.json({ value: [status] })
  })
  assert.equal(await checkOrder(q.taker, q.requestId, true), undefined)
  status = { confirmationStatus: 'processed', err: null }
  await checkOrder(q.taker, q.requestId)
  await assert.rejects(run(send, sign, other), /progress/)
  status.confirmationStatus = 'finalized'
  assert.equal(await checkOrder(q.taker, q.requestId), 'confirmed')
  assert.equal(send.mock.callCount(), 1)
  await assert.rejects(run(send, sign, other), /completed/)
  assert.equal(
    (await run(() => ({ signature: 'fixture' }), sign, other, Date.now() + 1)).signature,
    'fixture',
  )
})
test('canceled or expired approval allows safe retry. Storage failure blocks dispatch', async (t) => {
  const send = t.mock.fn()
  await assert.rejects(
    run(send, () => {
      throw Error('rejected')
    }),
    /rejected/,
  )
  await assert.rejects(run(send, sign, { ...q, expires: 0 }), /expired/)
  assert.equal(previous(q.taker), undefined)
  localStorage.setItem = () => {}
  await assert.rejects(run(send), /storage/)
  assert.equal(send.mock.callCount(), 0)
})
test('a manual check retires the order and cannot dismiss a different pending transaction', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 200 })
  const unknown = () => {
    throw Error('offline')
  }
  await assert.rejects(run(unknown, () => ({ bytes: [] })))
  assert.equal(await checkOrder(q.taker, q.requestId, true), undefined)
  t.mock.timers.tick(180001)
  assert.equal(await checkOrder(q.taker, 'other', true), 'changed')
  await assert.rejects(run(unknown), /progress/)
  assert.equal(await checkOrder(q.taker, q.requestId, true), 'reviewed')
  await assert.rejects(run(unknown, sign, q, Date.now() + 1), /completed/)
})

test('mismatched receipt survives reopen for recovery. Final failure releases only a new review', async (t) => {
  await assert.rejects(
    run(() => ({ signature: 'wrong' })),
    /receipt/,
  )
  assert.equal(outstanding().address, q.taker)
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      value: [{ confirmationStatus: 'finalized', err: { InstructionError: 1 } }],
    }),
  )
  assert.equal(await checkOrder(q.taker, q.requestId), 'failed')
  assert.equal(outstanding(), undefined)
  await assert.rejects(
    run(() => assert.fail('duplicate')),
    /completed/,
  )
})
test('confirmation is still shown if recording completion fails. Another dispatch stays blocked', async (t) => {
  const send = t.mock.fn(() => {
    localStorage.setItem = () => {
      throw Error('quota')
    }
    return { signature: 'fixture' }
  })
  assert.equal((await run(send)).signature, 'fixture')
  await assert.rejects(run(send), /progress/)
  assert.equal(send.mock.callCount(), 1)
})

test('a corrupted completion cannot unlock a wallet', async (t) => {
  const approve = t.mock.fn(sign)
  const send = t.mock.fn()
  const record = JSON.stringify({ id: 'previous', at: 1, closed: 'unknown' })
  for (const value of [record, '']) {
    localStorage.setItem('wyklo:execution:' + q.taker, value)
    await assert.rejects(run(send, approve), /storage/)
  }
  assert.equal(approve.mock.callCount(), 0)
  assert.equal(send.mock.callCount(), 0)
})

test('an expired quote neither asks for approval nor dispatches after a slow approval', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100 })
  const send = t.mock.fn(async () => ({ signature: 'fixture' }))
  const approve = t.mock.fn(async () => {
    t.mock.timers.tick(10)
    return sign()
  })
  for (const expires of [100, NaN, Infinity, '110']) {
    await assert.rejects(run(send, approve, { ...q, expires }), /expired/)
  }
  assert.equal(approve.mock.callCount(), 0)
  await assert.rejects(run(send, approve, { ...q, expires: 110 }), /expired/)
  assert.equal(previous(q.taker), undefined)
  assert.equal(send.mock.callCount(), 0)
  await run(send, approve, { ...q, expires: 200 })
  assert.equal(send.mock.callCount(), 1)
})

test('a dropped sponsored submission stays locked across reloads until a complete receipt arrives', async (t) => {
  const quote = { ...q, intent: crypto.randomUUID() }
  const approve = t.mock.fn(async () => ({ bytes: new Uint8Array() }))
  const send = t.mock.fn(async () => {
    throw Error('disconnected')
  })
  await assert.rejects(run(send, approve, quote), /disconnected/)
  const reopened = await import('../src/trading/intent.ts?reconnect')
  const replacement = { ...quote, requestId: 'fresh' }
  const retry = () => reopened.submitOnce(replacement, Date.now() + 1, approve, send)
  let response
  const lookup = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/trade')
    assert.deepEqual(JSON.parse(options.body), { op: 'status', intent: quote.intent })
    if (!response) throw Error('offline')
    return Response.json(response)
  })
  const check = () => reopened.checkOrder(q.taker, quote.requestId)
  for (response of [null, { confirmed: 'false', signature: 'server' }, { confirmed: true }]) {
    assert.equal(await check(), undefined)
    await assert.rejects(retry(), /progress/)
  }
  response = { confirmed: true, signature: 'server' }
  assert.equal(await check(), 'confirmed')
  assert.equal(lookup.mock.callCount(), 4)
  assert.equal(outstanding(), undefined)
  await assert.rejects(retry(), /completed/)
  assert.equal(approve.mock.callCount(), 1)
  assert.equal(send.mock.callCount(), 1)
})
