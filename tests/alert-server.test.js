import assert from 'node:assert/strict'
import { createECDH, createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import { createAppServer } from '../server/http.ts'
import { alertApi, isSubscription } from '../server/alerts/api.ts'
import { alertStore, markKey } from '../server/alerts/store.ts'
import { isAlertSync } from '../src/shared/alert.ts'
import { closedAlerts } from '../src/shared/limits.ts'
import { connect, withFirestore } from './firestore.mjs'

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
  const server = createAppServer(app, env, { alerts, network: 'local' })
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
  for (const app of [await serve(t), await serve(t, api, {})]) {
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
      'local',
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

const denied = (status) => (e) => e instanceof Response && e.status === status

test('one network can only add so many browsers, and a storage retry counts once', async () => {
  const { burst } = closedAlerts.network
  const api = alertApi(point(), async () => ({
    async sync(_device, body, admit) {
      admit()
      admit()
      return { revision: body.revision, checkedAt: 0, expiresAt: Date.now(), events: [], ready: [] }
    },
  }))
  const join = async (network) => {
    const request = new Request('https://example.org/api/alerts', {
      method: 'POST',
      body: JSON.stringify(sync(rule())),
      headers: {
        origin: 'https://example.org',
        'Content-Type': 'application/json',
        authorization: 'Bearer ' + random(),
      },
    })
    return (await api.handle(request, network)).status
  }
  for (let i = 0; i < burst; i++) assert.equal(await join('a'), 200)
  assert.equal(await join('a'), 429)
  assert.equal(await join('b'), 200)
})

test('alert storage across servers', withFirestore, async (t) => {
  const projectId = 'demo-alerts-' + randomBytes(5).toString('hex')
  const db = await connect(projectId)
  const replica = await connect(projectId)
  t.after(() => Promise.all([db.terminate(), replica.terminate()]))
  let now = Date.now()
  const first = alertStore(db, () => now)
  const second = alertStore(replica, () => now)
  const id = () => randomBytes(32).toString('hex')
  const tick = (ms = 60000) => (now += ms)
  // What the market, or one exact sale, is worth.
  const at = (value, amount) =>
    new Map([[markKey({ s: 'SOL', amount }), { value, observedAt: now, validUntil: now + 8000 }]])
  const both = async (device, marks) =>
    (await Promise.all([first.record(device, marks), second.record(device, marks)])).flat()

  await t.test('one hit is sent once, retried and kept until the browser has it', async () => {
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
      expiresAt: now + closedAlerts.days * 86400000,
    })
    const version = (await ref.get()).updateTime
    assert.deepEqual(await second.sync(device, original), empty)
    // A price that changes nothing, or is too old, writes nothing.
    const old = at(101)
    old.get('SOL:').validUntil = now
    for (const marks of [new Map(), at(99), old]) assert.deepEqual(await first.record(device, marks), [])
    assert.ok(version.isEqual((await ref.get()).updateTime))
    // Another browser can't take over this one's subscription.
    await assert.rejects(second.sync(id(), original), denied(410))

    const [sent, ...rest] = await both(device, at(101))
    assert.deepEqual(rest, [])
    const event = { id: r.id, value: 101, at: now }
    assert.deepEqual(sent.message, { id: r.id, at: now, s: 'SOL', above: true, target: 100 })
    await first.delivered(sent, 'retry')
    assert.deepEqual(await both(device, at(101)), [])
    await second.beat()
    const updated = { ...original, revision: 2 }
    const state = await second.sync(device, updated)
    assert.equal(state.checkedAt, now)
    assert.deepEqual(state.events, [event])
    assert.deepEqual(await second.sync(device, original), state)

    tick()
    const [again, ...none] = await both(device, new Map())
    assert.deepEqual(none, [])
    assert.deepEqual(again, { ...sent, attempt: 2 })
    // A late answer about the first try changes nothing.
    await first.delivered(sent, 'gone')
    await first.delivered(again, 'sent')
    tick()
    assert.deepEqual(await both(device, new Map()), [])
    const ack = { ...updated, rules: [], revision: 3 }
    assert.deepEqual((await second.sync(device, ack)).events, [event])
    assert.deepEqual((await first.sync(device, ack)).events, [])
    await second.remove(device)
    await first.remove(device)
    await assert.rejects(first.sync(device, original), denied(410))
    assert.deepEqual(Object.keys((await ref.get()).data()).sort(), ['changed', 'expiresAt', 'revoked'])
  })

  await t.test('a rearmed alert waits for the other side, even through a new subscription', async () => {
    const device = id()
    const amount = '314159'
    const r = rule({ waiting: true, above: false, amount })
    const original = sync(r)
    await first.sync(device, original)
    assert.deepEqual(await first.record(device, at(90, amount)), [])
    assert.deepEqual((await first.sync(device, original)).ready, [])
    // The market's price says nothing about this sale.
    assert.deepEqual(await first.record(device, at(101)), [])
    assert.deepEqual((await first.sync(device, original)).ready, [])
    assert.deepEqual(await second.record(device, at(101, amount)), [])
    assert.deepEqual((await first.sync(device, original)).ready, [r.id])
    const replacement = { ...original, subscription: subscription() }
    await assert.rejects(first.sync(device, replacement), denied(409))
    replacement.revision++
    assert.deepEqual((await second.sync(device, replacement)).ready, [r.id])
    const [delivery] = await first.record(device, at(99, amount))
    assert.deepEqual(delivery.subscription, replacement.subscription)
    assert.deepEqual(delivery.message, { id: r.id, at: now, s: 'SOL', sale: true })
    await first.delivered(delivery, 'gone')
    await assert.rejects(second.sync(device, replacement), denied(410))
  })

  await t.test('alerts at the same price share one push that names it', async () => {
    const device = id()
    const request = sync(rule(), rule(), rule({ target: 200 }))
    await first.sync(device, request)
    const [{ message }, ...rest] = await first.record(device, at(101))
    assert.deepEqual(rest, [])
    assert.deepEqual(message, { id: request.rules[0].id, at: now, s: 'SOL', above: true, target: 100 })
    // Both still count as reached.
    assert.equal((await second.sync(device, request)).events.length, 2)
    await second.remove(device)
  })

  await t.test('hits together share one push, and later ones get their own', async () => {
    const device = id()
    const amount = '1000'
    const request = sync(
      ...Array.from({ length: 24 }, (_, i) => rule({ target: 100 - i })),
      rule({ amount }),
    )
    await first.sync(device, request)
    const [group, ...rest] = await both(device, at(101))
    assert.deepEqual(rest, [])
    assert.deepEqual(group.message, { id: group.message.id, at: now, count: 24 })
    assert.ok(request.rules.every((r) => r.id !== group.message.id))
    tick()
    const sends = await second.record(device, at(100, amount))
    const last = request.rules.at(-1)
    assert.deepEqual(
      sends.map((s) => s.message),
      [{ id: last.id, at: now, s: 'SOL', sale: true }, group.message],
    )
    await first.delivered(sends[0], 'sent')
    tick()
    const [final, ...none] = await first.record(device, new Map())
    assert.deepEqual([final, none], [{ ...group, attempt: 3 }, []])
    await first.delivered(final, 'retry')
    tick()
    assert.deepEqual(await first.record(device, new Map()), [])
    assert.equal((await second.sync(device, request)).events.length, 25)
    await second.remove(device)
  })

  await t.test('memory follows every change', async () => {
    const [a, b, idle] = [id(), id(), id()]
    const request = sync(rule())
    await first.sync(a, request)
    // It only takes a slot once there is something to watch.
    await first.sync(idle, sync())
    const monitor = alertStore(replica, () => now)
    assert.deepEqual([...(await monitor.watched()).keys()], [a])
    const more = { ...request, revision: 2, rules: [...request.rules, rule({ target: 200 })] }
    await first.sync(a, more)
    await first.sync(b, sync(rule()))
    const held = await monitor.watched()
    assert.deepEqual(new Set(held.keys()), new Set([a, b]))
    assert.equal(held.get(a).rules.length, 2)
    await first.remove(b)
    await first.sync(a, { ...more, revision: 3, rules: [] })
    assert.equal((await monitor.watched()).size, 0)
  })

  await t.test('visiting keeps a browser for longer, and an old or removed one stays gone', async () => {
    const device = id()
    const original = sync(rule())
    const initial = await first.sync(device, original)
    tick(86400000)
    assert.equal((await second.sync(device, original)).expiresAt, initial.expiresAt + 86400000)
    assert.ok((await second.watched()).has(device))
    tick(closedAlerts.days * 86400000)
    await assert.rejects(first.sync(device, original), denied(410))
    assert.deepEqual(await first.record(device, at(101)), [])
    assert.ok(!(await second.watched()).has(device))
    const racing = id()
    await Promise.all([
      first.sync(racing, original).catch((error) => assert.ok(denied(410)(error))),
      second.remove(racing),
    ])
    await assert.rejects(first.sync(racing, original), denied(410))
  })

  await t.test('changes for one browser, and browsers in all, are bounded', async () => {
    const device = id()
    const request = sync(rule())
    for (let i = 1; i <= 8; i++) await (i % 2 ? first : second).sync(device, { ...request, revision: i })
    await assert.rejects(first.sync(device, { ...request, revision: 9 }), denied(429))
    const pool = db.doc('alertLimits/installations')
    const { members } = (await pool.get()).data()
    for (let i = Object.keys(members).length; i < closedAlerts.browsers; i++)
      members[id()] = { endpoint: id(), until: now + 60000 }
    await pool.update({ members })
    await assert.rejects(second.sync(id(), sync(rule())), denied(429))
    tick(2000)
    await first.sync(device, { ...request, revision: 9, rules: [] })
    const next = id()
    await second.sync(next, sync(rule()))
    await assert.rejects(first.sync(device, { ...request, revision: 10 }), denied(429))
    await second.remove(next)
    await first.sync(device, { ...request, revision: 10 })
  })
})
