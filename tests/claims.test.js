import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sqlClaims } from '../server/trading/claims.ts'
import { database } from './db.mjs'
import { connect, withFirestore } from './firestore.mjs'

const uuid = () => crypto.randomUUID()
const now = Date.now()
const order = (fingerprint = uuid(), started = now) => ({
  id: uuid(),
  request: uuid(),
  message: uuid(),
  fingerprint,
  started,
})

// Both stores promise the same thing, so both answer the same questions.
async function check(t, first, second) {
  await t.test('of many copies sent at once, exactly one goes through', async () => {
    const fingerprint = uuid()
    const orders = Array.from({ length: 12 }, () => order(fingerprint))
    const taken = await Promise.all(orders.map((o, i) => (i % 2 ? first : second).claim(o, now)))
    assert.equal(taken.filter(Boolean).length, 1)
    const winner = orders[taken.indexOf(true)]
    for (const key of ['id', 'request', 'message'])
      assert.equal(await first.claim({ ...order(), [key]: winner[key] }, now), false)
    assert.equal(await second.claim(order(), now), true)
  })

  await t.test('the same order waits until the last one is over and seen', async () => {
    const fingerprint = uuid()
    const one = order(fingerprint)
    assert.equal(await first.claim(one, now), true)
    assert.equal((await second.find(one.id)).signature, null)
    assert.equal(await second.claim(order(fingerprint), now + 60_000), false)
    await second.complete(one.id, 'signature')
    assert.equal((await first.find(one.id)).signature, 'signature')
    // Tapped before the first one ended, so it was not a second thought.
    const later = Date.now() + 4000
    assert.equal(await first.claim(order(fingerprint, now - 1), later), false)
    assert.equal(await first.claim(order(fingerprint, later), later), true)
    assert.equal(await first.claim(one, later + 1_000_000), false)
  })

  await t.test('an order that never moved money gives its place back', async () => {
    const fingerprint = uuid()
    const one = order(fingerprint)
    await first.claim(one, now)
    await second.release(one.id)
    assert.equal(await first.find(one.id), undefined)
    const two = order(fingerprint)
    assert.equal(await first.claim(two, now), true)
    // A late word about the first order leaves the second alone.
    await first.release(one.id)
    await first.complete(one.id, 'late')
    assert.equal(await first.claim(order(fingerprint), now + 1000), false)
    assert.equal((await second.find(two.id)).signature, null)
  })

  await t.test('an answer that never came stops holding up new orders after a while', async () => {
    const fingerprint = uuid()
    await first.claim(order(fingerprint), now)
    assert.equal(await first.claim(order(fingerprint), now + 179_000), false)
    assert.equal(await first.claim(order(fingerprint), now + 181_000), true)
  })
}

test('SQL order claims', async (t) => {
  const claims = sqlClaims(database())
  await check(t, claims, claims)
})

test('Firestore order claims across servers', withFirestore, async (t) => {
  const { firestoreClaims } = await import('../server/trading/firestore-claims.ts')
  const stores = await Promise.all([connect(), connect()])
  t.after(() => Promise.all(stores.map((db) => db.terminate())))
  const [first, second] = stores.map((db) => firestoreClaims(async () => db))
  await check(t, first, second)

  await t.test('stored orders say nothing about the person, and expire', async () => {
    const one = order()
    await first.claim(one, now)
    const orders = stores[0].collection('orders')
    const doc = await orders.doc(one.id).get()
    assert.deepEqual(Object.keys(doc.data()).sort(), ['expiresAt', 'fingerprint', 'signature'])
    for (const key of [one.id, 'request-' + one.request, 'message-' + one.message])
      assert.ok((await orders.doc(key).get()).get('expiresAt').toMillis() > now)
  })
})
