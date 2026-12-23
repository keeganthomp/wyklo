import assert from 'node:assert/strict'
import { createECDH, createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import { createAppServer } from '../server/http.ts'
import { alertApi, isSubscription } from '../server/alert-api.ts'
import { isAlertSync } from '../src/shared/alert.ts'

const random = (n = 32) => randomBytes(n).toString('base64url')
const point = () => createECDH('prime256v1').generateKeys().toString('base64url')
const subscription = () => ({
  endpoint: 'https://fcm.googleapis.com/fcm/send/' + random(),
  keys: { auth: random(16), p256dh: point() },
})
const rule = (props = {}) => ({
  id: randomUUID(),
  s: 'SOL',
  target: 100,
  above: true,
  waiting: false,
  ...props,
})
const sync = (...rules) => ({ op: 'sync', revision: 1, rules, subscription: subscription() })

async function serve(t, alerts, env = { rooms: assert.fail }) {
  const app = { fetch: () => new Response('<html><head></head></html>') }
  const server = createAppServer(app, env, { alerts })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    page: async () => (await fetch(origin + '/app')).text(),
    post: (data, headers = {}, path = '/api/alerts') =>
      fetch(origin + path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          origin,
          authorization: 'Bearer ' + random(),
          ...headers,
        },
        body: data?.op ? JSON.stringify(data) : data,
        duplex: 'half',
      }),
  }
}

test('only configured Paper exposes the validated public key and the private device endpoint', async (t) => {
  assert.throws(() => alertApi(Buffer.alloc(65, 4).toString('base64url'), assert.fail))
  const key = point()
  const token = random()
  const id = createHash('sha256').update(token).digest('hex')
  const calls = []
  const api = alertApi(key, async () => ({
    async sync(device, body) {
      calls.push([device, body])
      return { revision: body.revision, checkedAt: 0, expiresAt: Date.now(), events: [], ready: [] }
    },
    async remove(device) {
      calls.push([device])
    },
  }))
  for (const app of [await serve(t), await serve(t, api, { DB: {} })]) {
    assert.doesNotMatch(await app.page(), /wyklo-alerts-key/)
    assert.equal((await app.post(sync())).status, 404)
  }
  const app = await serve(t, api)
  assert.ok((await app.page()).includes('<meta name="wyklo-alerts-key" content="' + key + '">'))
  assert.equal((await app.post('{}', {}, '/api/trade')).status, 403)
  const headers = { authorization: 'Bearer ' + token }
  const request = sync(rule(), rule({ amount: '1000' }))
  const response = await app.post(request, headers)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.has('content-encoding'), false)
  assert.ok(isAlertSync(await response.json()))
  assert.deepEqual(await (await app.post({ op: 'remove' }, headers)).json(), { ok: true })
  assert.deepEqual(calls, [[id, request], [id]])
})

test('alert HTTP admission rejects invalid origins, malformed credentials and oversized chunks before storage', async (t) => {
  let opens = 0
  const app = await serve(
    t,
    alertApi(point(), async () => {
      opens++
    }),
  )
  for (const [headers, status] of [
    [{ origin: 'null' }, 403],
    [{ origin: 'https://example.invalid' }, 403],
    [{ 'Sec-Fetch-Site': 'same-site' }, 403],
    [{ 'Content-Type': 'text/plain' }, 415],
    [{ 'Content-Encoding': 'gzip' }, 415],
    [{ authorization: 'Basic ' + random() }, 403],
    [{ authorization: 'Bearer ' + 'x'.repeat(43) }, 403],
    [{ authorization: '' }, 403],
  ])
    assert.equal((await app.post(sync(), headers)).status, status)
  async function* chunks() {
    yield '"'
    yield 'é'.repeat(4096)
    yield '"'
  }
  assert.equal((await app.post(chunks())).status, 413)
  assert.equal((await app.post('x'.repeat(8193))).status, 413)
  assert.equal((await app.post(Buffer.from([0xff]))).status, 400)
  assert.equal(opens, 0)
})

test('only browser subscription routes, canonical key material and bounded rule snapshots pass validation', async () => {
  const sub = subscription()
  for (const path of [
    'fcm.googleapis.com/wp/',
    'updates.push.services.mozilla.com/wpush/v2/',
    'web.push.apple.com/',
    'wns2-test.notify.windows.com/w/?token=',
  ])
    assert.ok(isSubscription({ ...sub, endpoint: 'https://' + path + random() }))
  for (const endpoint of [
    'https://localhost/' + random(),
    'https://web.push.apple.com.example.invalid/' + random(),
    'https://fcm.googleapis.com:8443/fcm/send/' + random(),
    'https://user@fcm.googleapis.com/fcm/send/' + random(),
    sub.endpoint + '?x=y',
    sub.endpoint + '#fragment',
    sub.endpoint.replace('https:', 'http:'),
    sub.endpoint + '/..',
    sub.endpoint + 'x'.repeat(2048),
  ])
    assert.ok(!isSubscription({ ...sub, endpoint }))
  for (const keys of [
    { ...sub.keys, auth: random(15) },
    { ...sub.keys, p256dh: Buffer.alloc(65, 4).toString('base64url') },
    { ...sub.keys, unknown: 'field' },
  ])
    assert.ok(!isSubscription({ ...sub, keys }))
  assert.ok(!isSubscription({ ...sub, expirationTime: 1 }))
  let opens = 0
  const api = alertApi(point(), async () => {
    opens++
  })
  const repeated = rule()
  const invalid = [
    { ...sync(), revision: -1 },
    { ...sync(), extra: 1 },
    { ...sync(), subscription: {} },
    { op: 'remove', alerts: [] },
    sync(rule({ target: 0 })),
    sync(rule({ wallet: 'private' })),
    sync(rule({ s: 'X' })),
    sync(rule({ id: 'unsafe' })),
    sync(rule({ amount: '0' })),
    sync(repeated, repeated),
    sync(...Array.from({ length: 26 }, () => rule())),
    sync(...['1', '2', '3', '4'].map((amount) => rule({ amount }))),
  ]
  for (const body of invalid) {
    const response = await api.handle(
      new Request('https://example.org/api/alerts', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: {
          origin: 'https://example.org',
          'Content-Type': 'application/json',
          authorization: 'Bearer ' + random(),
        },
      }),
    )
    assert.equal(response.status, 400)
  }
  assert.equal(opens, 0)
})

test('same-device alert traffic is bounded and internal errors stay private', async (t) => {
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  let calls = 0
  const app = await serve(
    t,
    alertApi(point(), async () => {
      calls++
      throw Error('internal diagnostic')
    }),
  )
  const headers = { authorization: 'Bearer ' + random() }
  for (let i = 0; i < 8; i++) {
    const response = await app.post(sync(rule()), headers)
    assert.equal(response.status, 503)
    assert.equal(await response.text(), '')
  }
  const limited = await app.post(sync(), headers)
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '1')
  assert.equal(calls, 8)
  assert.equal((await app.post(sync())).status, 503)
})

const emulator = process.env.FIRESTORE_EMULATOR_HOST
const denied = (status) => (e) => e instanceof Response && e.status === status

test('account-free alert storage across Firestore replicas', { skip: !emulator }, async (t) => {
  const port = /^(?:127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})$/.exec(emulator)?.[1]
  assert.ok(port && Number(port) <= 65535, 'Use a disposable loopback Firestore emulator')
  const { Firestore } = await import('@google-cloud/firestore')
  const { alertStore } = await import('../server/alert-store.ts')
  const projectId = 'demo-alerts-' + randomBytes(5).toString('hex')
  const db = new Firestore({ projectId })
  const replica = new Firestore({ projectId })
  t.after(() => Promise.all([db.terminate(), replica.terminate()]))
  const first = alertStore(db, () => now)
  const second = alertStore(replica, () => now)
  const id = () => randomBytes(32).toString('hex')
  let now = Date.now()
  const tick = (ms = 60000) => {
    now += ms
  }
  const observe = (ruleId, value) =>
    new Map([[ruleId, { value, observedAt: now, validUntil: now + 8000 }]])

  await t.test(
    'one event survives competing checks, retries and stale revisions until acknowledged',
    async () => {
      const device = id()
      const r = rule()
      const original = sync(r)
      const ref = db.doc('alertDevices/' + device)
      const empty = await first.sync(device, original)
      assert.deepEqual(empty, {
        revision: 1,
        events: [],
        ready: [],
        checkedAt: 0,
        expiresAt: now + 7 * 86400000,
      })
      const version = (await ref.get()).updateTime
      assert.deepEqual(await second.sync(device, original), empty)
      assert.ok(version.isEqual((await ref.get()).updateTime))
      await assert.rejects(second.sync(id(), original), denied(410))
      const [item] = await first.due(12)
      const bad = observe(r.id, 101)
      bad.get(r.id).validUntil = now
      assert.deepEqual(await first.record(item, bad), [])
      assert.deepEqual(await first.sync(device, original), empty)
      tick()
      const [due] = await first.due(12)
      const value = observe(r.id, 101)
      const claims = (await Promise.all([first.record(due, value), second.record(due, value)])).flat()
      assert.equal(claims.length, 1)
      const event = { id: r.id, value: 101, at: now }
      assert.deepEqual(claims[0].message, { id: r.id, at: now, s: 'SOL', sale: false })
      await first.delivered(claims[0], 'retry')
      assert.deepEqual(await first.due(12), [])
      const updated = { ...original, revision: 2 }
      const state = await second.sync(device, updated)
      assert.equal(state.checkedAt, now)
      assert.deepEqual(state.events, [event])
      assert.deepEqual(await second.sync(device, original), state)
      tick()
      const [retry] = await first.due(12)
      assert.equal(retry.rules.length, 0)
      const [again] = await second.record(retry, new Map())
      assert.equal(again.attempt, 2)
      assert.deepEqual(again.message, claims[0].message)
      await first.delivered(claims[0], 'gone')
      await first.delivered(again, 'sent')
      assert.deepEqual(await first.sync(device, updated), state)
      tick()
      assert.deepEqual(await first.due(12), [])
      const ack = { ...updated, rules: [], revision: 3 }
      assert.deepEqual((await second.sync(device, ack)).events, [event])
      assert.deepEqual((await first.sync(device, ack)).events, [])
      assert.deepEqual((await first.sync(device, updated)).events, [])
      await second.remove(device)
      await first.remove(device)
      await assert.rejects(first.sync(device, original), denied(410))
      assert.deepEqual(Object.keys((await ref.get()).data()).sort(), ['expiresAt', 'revoked'])
    },
  )

  await t.test(
    'reset requires an opposite observation and rotation prevents stale writes and acknowledgments',
    async () => {
      const device = id()
      const r = rule({ waiting: true, above: false, amount: '314159' })
      const original = sync(r)
      await first.sync(device, original)
      const check = async (value) => {
        const [candidate] = await first.due(12)
        const deliveries = await second.record(candidate, observe(r.id, value))
        tick()
        return deliveries
      }
      assert.deepEqual(await check(100), [])
      assert.deepEqual(await check(90), [])
      assert.deepEqual((await first.sync(device, original)).ready, [])
      assert.deepEqual(await check(101), [])
      assert.deepEqual((await first.sync(device, original)).ready, [r.id])
      const [stale] = await first.due(12)
      const replacement = { ...original, subscription: subscription() }
      await assert.rejects(first.sync(device, replacement), denied(409))
      replacement.revision++
      assert.deepEqual((await second.sync(device, replacement)).ready, [r.id])
      assert.deepEqual(await first.record(stale, observe(r.id, 99)), [])
      const [delivery] = await check(99)
      assert.deepEqual(delivery.subscription, replacement.subscription)
      await first.delivered(delivery, 'gone')
      await assert.rejects(second.sync(device, replacement), denied(410))
    },
  )

  await t.test('removal, simultaneous opt-in and expiry never authorize a stale candidate', async () => {
    const device = id()
    const original = sync(rule())
    await second.remove(device)
    await assert.rejects(first.sync(device, original), denied(410))
    const active = id()
    await first.sync(active, original)
    const [candidate] = await first.due(1)
    await second.remove(active)
    assert.deepEqual(await first.record(candidate, observe(candidate.rules[0].id, 100)), [])
    const expiring = id()
    const initial = await first.sync(expiring, original)
    tick(86400000)
    const extended = await second.sync(expiring, original)
    assert.equal(extended.expiresAt, initial.expiresAt + 86400000)
    tick(7 * 86400000)
    await assert.rejects(first.sync(expiring, original), denied(410))
    assert.deepEqual(await first.due(12), [])
    const racing = id()
    await Promise.all([
      first.sync(racing, original).catch((error) => assert.ok(denied(410)(error))),
      second.remove(racing),
    ])
    await assert.rejects(first.sync(racing, original), denied(410))
  })

  await t.test('all 25 hits share one private push, one stable topic and one retry budget', async () => {
    const device = id()
    const request = sync(...Array.from({ length: 25 }, (_, i) => rule(i % 2 ? { amount: '1000' } : {})))
    const marks = new Map(request.rules.map((r) => [r.id, observe(r.id, 101).get(r.id)]))
    marks.get(request.rules[1].id).observedAt -= 1000
    await first.sync(device, request)
    const [initial] = await second.due(12)
    const batch = (
      await Promise.all([first.record(initial, marks), second.record(initial, marks)])
    ).flat()
    assert.equal(batch.length, 1)
    const [delivery] = batch
    const { message } = delivery
    assert.equal(delivery.attempt, 1)
    assert.deepEqual(message, { id: message.id, at: now - 1000, count: 25 })
    assert.match(message.id, /^[0-9a-f-]{36}$/)
    assert.ok(!marks.has(message.id))
    const { events } = await second.sync(device, request)
    assert.deepEqual(
      events.map((event) => event.id),
      [...marks.keys()],
    )
    const partial = { ...request, rules: request.rules.slice(1), revision: 2 }
    assert.deepEqual((await first.sync(device, partial)).events, events)
    assert.deepEqual((await second.sync(device, partial)).events, events.slice(1))
    tick()
    const [retry] = await second.due(12)
    assert.deepEqual(retry.rules, [])
    const next = await first.record(retry, new Map())
    assert.deepEqual(next, [{ ...delivery, attempt: 2 }])
    await first.delivered(delivery, 'gone')
    await second.delivered(next[0], 'retry')
    tick()
    const [final] = await second.due(12)
    const tries = await first.record(final, new Map())
    assert.deepEqual(tries, [{ ...delivery, attempt: 3 }])
    await first.delivered(tries[0], 'retry')
    tick()
    assert.deepEqual(await first.due(12), [])
    assert.deepEqual((await second.sync(device, partial)).events, events.slice(1))
    await second.remove(device)
  })

  await t.test('later hits get a different notification while a prior group retries', async () => {
    const device = id()
    const request = sync(rule(), rule(), rule({ amount: '200' }))
    const [a, b, c] = request.rules
    const marks = new Map([...observe(a.id, 100), ...observe(b.id, 105), ...observe(c.id, 99)])
    await first.sync(device, request)
    const [initial] = await second.due(12)
    const [group] = await first.record(initial, marks)
    assert.equal(group.message.count, 2)
    tick()
    const [next] = await first.due(12)
    const sends = await second.record(next, observe(c.id, 100))
    assert.equal(sends.length, 2)
    assert.deepEqual(sends[0].message, { id: c.id, at: now, s: c.s, sale: true })
    assert.deepEqual(sends[1], { ...group, attempt: 2 })
    await Promise.all([first.delivered(sends[0], 'sent'), second.delivered(sends[1], 'sent')])
    tick()
    assert.deepEqual(await first.due(12), [])
    assert.equal((await second.sync(device, request)).events.length, 3)
    await second.remove(device)
  })

  await t.test('registration and per-device changes are bounded across replicas', async () => {
    const firstDevice = id()
    const request = sync(rule())
    for (let i = 1; i <= 8; i++)
      await (i % 2 ? first : second).sync(firstDevice, { ...request, revision: i })
    await assert.rejects(first.sync(firstDevice, { ...request, revision: 9 }), denied(429))
    for (let i = 1; i < 11; i++) await (i % 2 ? first : second).sync(id(), sync(rule()))
    const applicants = await Promise.allSettled([
      first.sync(id(), sync(rule())),
      second.sync(id(), sync(rule())),
    ])
    assert.equal(applicants.filter((result) => result.status === 'fulfilled').length, 1)
    assert.ok(applicants.some((result) => result.status === 'rejected' && denied(429)(result.reason)))
    await assert.rejects(second.sync(id(), sync(rule())), denied(429))
    assert.equal((await first.due(100)).length, 12)
    const idle = id()
    const empty = sync()
    assert.equal((await second.sync(idle, empty)).events.length, 0)
    assert.equal((await db.doc('alertDevices/' + idle).get()).exists, false)
    tick()
    await first.sync(firstDevice, { ...request, revision: 9, rules: [] })
    const signup = { ...empty, revision: 2, rules: [rule()] }
    await second.sync(idle, signup)
    await assert.rejects(first.sync(firstDevice, { ...request, revision: 10 }), denied(429))
    await second.remove(idle)
    await first.sync(firstDevice, { ...request, revision: 10 })
    assert.equal((await second.due(100)).length, 12)
  })
})
