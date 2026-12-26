import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { AlertStore } from '../src/ui/alert-book.ts'
import { monitor } from '../src/ui/alert-sync.ts'

const rule = (extra = {}) => ({
  id: crypto.randomUUID(),
  s: 'SOL',
  target: 50,
  above: true,
  waiting: false,
  ...extra,
})
const receipt = (revision, fields = {}) =>
  Response.json({
    revision,
    events: [],
    ready: [],
    checkedAt: Date.now(),
    expiresAt: Date.now() + 3600000,
    ...fields,
  })

// Real coordinator, alert book and transport. Only the browser, clock and
// HTTP endpoint are simulated. Each 'load' replaces the page's listeners.
async function setup(t) {
  globalThis.indexedDB = new IDBFactory()
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000000 })
  const storage = new Map()
  const origin = 'https://alerts.example'
  const active = { scriptURL: origin + '/alert-worker.js' }
  const listeners = {}
  function addEventListener(name, callback) {
    listeners[name] = callback
  }
  const publicKey = Buffer.alloc(65, 4).toString('base64url')
  let subscription
  const unsubscribe = t.mock.fn(async () => {
    subscription = null
    return true
  })
  const pushManager = {
    subscribe: async () => {
      subscription = {
        unsubscribe,
        toJSON: () => ({ endpoint: 'https://push.example/test', keys: { auth: 'a', p256dh: 'b' } }),
      }
      return subscription
    },
    getSubscription: async () => subscription,
  }
  const registration = { active, pushManager }
  const serviceWorker = {
    addEventListener,
    register: async () => registration,
    ready: Promise.resolve(registration),
    getRegistration: async () => registration,
  }
  // The monitor holds this lock through the IndexedDB read, HTTP request and
  // final transaction. Wait on that work instead of assuming an event-loop count.
  let cycle
  const locks = {
    busy: false,
    request(name, options, action) {
      if (!action) return options({ name })
      cycle = action(options.ifAvailable && locks.busy ? null : { name })
      return cycle
    },
  }
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks, serviceWorker } })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
  })
  const permission = t.mock.fn(async () => (Notification.permission = 'granted'))
  Object.assign(globalThis, {
    isSecureContext: true,
    location: { origin },
    Notification: { permission: 'default', requestPermission: permission },
    PushManager: class {},
    document: { addEventListener, hidden: false, querySelector: () => ({ content: publicKey }) },
    window: { addEventListener, setTimeout },
  })
  const requests = []
  const reply = t.mock.fn(async ({ op, revision }) =>
    op === 'remove' ? Response.json({ ok: true }) : receipt(revision),
  )
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    const request = JSON.parse(body)
    requests.push(request)
    return reply(request)
  })
  const clicked = t.mock.fn()
  async function load() {
    const store = new AlertStore()
    const push = monitor(store, () => {}, clicked)
    store.changed = push.changed
    await store.init()
    push.schedule(true)
    return { store, push }
  }
  async function tick(ms = 50) {
    t.mock.timers.tick(ms)
    // The coordinator handles failed cycles and chooses when to retry.
    await Promise.allSettled([cycle])
  }
  async function pendingSync() {
    const pending = Promise.withResolvers()
    const started = Promise.withResolvers()
    reply.mock.mockImplementationOnce(() => {
      started.resolve()
      return pending.promise
    })
    t.mock.timers.tick(50)
    await started.promise
    return pending
  }
  const signal = (data = 'wyklo:alert-sync') => listeners.message({ source: active, data })
  return {
    ...(await load()),
    load,
    permission,
    unsubscribe,
    storage,
    listeners,
    locks,
    requests,
    reply,
    clicked,
    tick,
    pendingSync,
    signal,
  }
}

test('local alerts stay private until permission and durable consent, including canceled or repeated clicks', async (t) => {
  const { store, push, permission, requests, tick, signal } = await setup(t)
  const sale = rule({ amount: '9007199254740993' })
  await store.add(sale)
  signal()
  await tick(60000)
  assert.equal(permission.mock.callCount(), 0)
  permission.mock.mockImplementationOnce(async () => 'default')
  await push.toggle()
  assert.equal(store.book.push, 'off')
  assert.ok(push.status().message)
  await tick()
  assert.equal(requests.length, 0)
  const enabled = push.toggle()
  assert.ok(push.status().requesting)
  await Promise.all([enabled, push.toggle()])
  assert.equal(permission.mock.callCount(), 2)
  assert.equal(store.book.push, 'on')
  assert.equal(requests.length, 0)
  await tick()
  assert.deepEqual(requests[0].rules, [sale])
  assert.equal(store.book.synced, store.book.revision)
  assert.deepEqual(push.status(), { requesting: false, message: '' })
})

test('excess sale sizes block consent before prompting, including a change while the prompt is open', async (t) => {
  const { store, push, permission, requests, unsubscribe, storage, tick } = await setup(t)
  const sales = ['1', '2', '3', '4'].map((amount) => rule({ amount }))
  for (const sale of sales) await store.add(sale)
  await push.toggle()
  assert.equal(permission.mock.callCount(), 0)
  assert.match(push.status().message, /sale sizes/)
  await store.remove(sales[3].id)
  const pending = Promise.withResolvers()
  permission.mock.mockImplementationOnce(() => pending.promise)
  const enabling = push.toggle()
  await new AlertStore().add(sales[3])
  Notification.permission = 'granted'
  pending.resolve('granted')
  await enabling
  await tick()
  assert.equal(store.book.push, 'off')
  assert.equal(storage.has('wyklo:alert-device'), false)
  assert.equal(unsubscribe.mock.callCount(), 1)
  assert.deepEqual(requests, [{ op: 'remove' }])
})

test('offline opt-out survives reload and retries only removal when back online', async (t) => {
  const { store, push, storage, permission, unsubscribe, requests, tick, reply, load, listeners } =
    await setup(t)
  const local = rule()
  await store.add(local)
  await push.toggle()
  await tick()
  const token = storage.get('wyklo:alert-device')
  await push.toggle()
  assert.equal(store.book.push, 'removing')
  reply.mock.mockImplementationOnce(async () => {
    throw Error('offline')
  })
  await tick()
  assert.match(push.status().message, /removal/)
  assert.equal(unsubscribe.mock.callCount(), 1)
  assert.equal(storage.get('wyklo:alert-device'), token)
  const reloaded = await load()
  assert.equal(reloaded.store.book.push, 'removing')
  await reloaded.store.add(rule({ amount: '100' }))
  listeners.online()
  await tick()
  assert.equal(reloaded.store.book.push, 'off')
  assert.equal(reloaded.store.book.active.length, 2)
  assert.equal(reloaded.store.book.checkedAt, 0)
  assert.equal(reloaded.store.book.synced, 0)
  assert.equal(reloaded.store.book.expiresAt, 0)
  assert.equal(storage.has('wyklo:alert-device'), false)
  await tick(60000)
  assert.deepEqual(
    requests.map((r) => r.op),
    ['sync', 'remove', 'remove'],
  )
  assert.equal(permission.mock.callCount(), 1)
})

test('a stale tab reads another tab’s committed opt-out before sending any new rules', async (t) => {
  const { store, push, tick, requests, signal } = await setup(t)
  await push.toggle()
  await tick()
  const sibling = new AlertStore()
  await sibling.update((book) => {
    book.push = 'removing'
    return true
  })
  const local = rule({ amount: '999999999' })
  await sibling.add(local)
  assert.equal(store.book.push, 'on')
  signal()
  await tick()
  assert.deepEqual(
    requests.map((r) => r.op),
    ['sync', 'remove'],
  )
  assert.deepEqual(store.book.active, [local])
  assert.equal(store.book.push, 'off')
})

test('busy lock, conflict and temporary outage back off, retry latest revision and merge exactly once', async (t) => {
  const { store, push, locks, requests, tick, reply } = await setup(t)
  const hit = rule()
  const rearmed = rule({ target: 60, waiting: true })
  await store.add(hit)
  await store.add(rearmed)
  await push.toggle()
  const revision = store.book.revision
  locks.busy = true
  await tick()
  locks.busy = false
  await tick(2999)
  assert.equal(requests.length, 0)
  reply.mock.mockImplementationOnce(async () => new Response(null, { status: 409 }))
  await tick(1)
  assert.equal(store.book.revision, revision + 1)
  assert.equal(store.book.synced, 0)
  await tick(4999)
  assert.equal(requests.length, 1)
  reply.mock.mockImplementationOnce(async () => new Response(null, { status: 503 }))
  await tick(1)
  assert.equal(requests[1].revision, revision + 1)
  const late = rule({ target: 70 })
  await store.add(late)
  await tick(9999)
  assert.equal(requests.length, 2)
  reply.mock.mockImplementationOnce(async (r) =>
    receipt(r.revision, {
      events: [{ id: hit.id, at: Date.now(), value: 55 }],
      ready: [rearmed.id],
    }),
  )
  await tick(1)
  assert.deepEqual(requests[2].rules, [hit, rearmed, late])
  assert.deepEqual(store.book.active, [{ ...rearmed, waiting: false }, late])
  assert.equal(store.book.history.length, 1)
  assert.ok(store.book.history[0].remote)
  assert.equal(push.status().message, '')
  await tick()
  assert.deepEqual(requests[3].rules, store.book.active)
  assert.equal(store.book.synced, store.book.revision)
  assert.equal(store.book.history.length, 1)
})

test('revoked device stops uploads and removes monitoring without asking to re-enable', async (t) => {
  const { store, push, permission, tick, reply, requests } = await setup(t)
  await store.add(rule())
  await push.toggle()
  reply.mock.mockImplementationOnce(async () => new Response(null, { status: 410 }))
  await tick()
  assert.equal(store.book.push, 'removing')
  await tick(100)
  assert.equal(store.book.push, 'off')
  await tick(60000)
  assert.deepEqual(
    requests.map((r) => r.op),
    ['sync', 'remove'],
  )
  assert.equal(permission.mock.callCount(), 1)
})

test('opting out during a pending sync ignores its reply and keeps the local alert', async (t) => {
  const { store, push, tick, pendingSync, requests } = await setup(t)
  const active = rule()
  await store.add(active)
  await push.toggle()
  const pending = await pendingSync()
  await push.toggle()
  assert.equal(store.book.push, 'removing')
  pending.resolve(
    receipt(requests[0].revision, { events: [{ id: active.id, at: Date.now(), value: 55 }] }),
  )
  await tick(0)
  await tick()
  assert.equal(store.book.push, 'off')
  assert.deepEqual(store.book.active, [active])
  assert.deepEqual(store.book.history, [])
  assert.deepEqual(
    requests.map((r) => r.op),
    ['sync', 'remove'],
  )
})

test('pushes received during an older sync survive lock contention and coalesce into one fresh read', async (t) => {
  const { store, push, requests, locks, pendingSync, tick, signal } = await setup(t)
  const alert = rule()
  await store.add(alert)
  await push.toggle()
  const pending = await pendingSync()
  document.hidden = true
  signal()
  signal('wyklo:alert-click')
  assert.equal(requests.length, 1)
  pending.resolve(receipt(requests[0].revision))
  await tick(0)
  assert.equal(store.book.synced, store.book.revision)
  locks.busy = true
  await tick()
  locks.busy = false
  await tick(2999)
  assert.equal(requests.length, 1)
  await tick(1)
  assert.equal(requests.length, 2)
  await tick(60000)
  assert.equal(requests.length, 2)
})

test('a hidden tab sleeps until notified, clicks open history and reconcile once', async (t) => {
  const { store, push, requests, tick, listeners, clicked, signal, reply } = await setup(t)
  const sale = rule({ amount: '9007199254740993' })
  await store.add(sale)
  await push.toggle()
  await tick()
  document.hidden = true
  listeners.visibilitychange()
  await tick(120000)
  assert.equal(requests.length, 1)
  signal()
  await tick()
  assert.equal(requests.length, 2)
  assert.equal(clicked.mock.callCount(), 0)
  reply.mock.mockImplementationOnce(async ({ revision }) =>
    receipt(revision, {
      events: [{ id: sale.id, value: 52, at: Date.now() }],
    }),
  )
  signal('wyklo:alert-click')
  await tick()
  assert.equal(clicked.mock.callCount(), 1)
  assert.equal(requests.length, 3)
  assert.deepEqual(store.book.history[0].rule, sale)
  assert.equal(store.book.history[0].remote, true)
  await tick()
  assert.deepEqual(requests[3].rules, [])
})

test('a failed push refresh in a hidden synced tab retries twice, then sleeps until reconnect', async (t) => {
  const { push, requests, tick, listeners, signal, reply } = await setup(t)
  await push.toggle()
  await tick()
  document.hidden = true
  listeners.visibilitychange()
  signal()
  for (const delay of [50, 5000, 10000]) {
    reply.mock.mockImplementationOnce(async () => new Response(null, { status: 503 }))
    await tick(delay)
  }
  assert.equal(requests.length, 4)
  await tick(300000)
  assert.equal(requests.length, 4)
  listeners.online()
  await tick()
  assert.equal(requests.length, 5)
  assert.equal(push.status().message, '')
})

test('a full service leaves local monitoring intact and respects the five minute retry', async (t) => {
  const { store, push, requests, tick, reply } = await setup(t)
  const alert = rule()
  await store.add(alert)
  await push.toggle()
  reply.mock.mockImplementationOnce(
    async () => new Response(null, { status: 429, headers: { 'Retry-After': '300' } }),
  )
  await tick()
  assert.match(push.status().message, /Too many people/)
  assert.deepEqual(store.book.active, [alert])
  await tick(299999)
  assert.equal(requests.length, 1)
  await tick(1)
  assert.equal(requests.length, 2)
  assert.equal(push.status().message, '')
  assert.equal(store.book.synced, store.book.revision)
})
