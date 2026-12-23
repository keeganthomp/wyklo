import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  disablePush,
  enablePush,
  onPush,
  pushSupport,
  PushConflict,
  PushReset,
  syncPush,
} from '../src/ui/alert-push.ts'

const origin = 'https://alerts.example'
const scriptURL = origin + '/alert-worker.js'
const key = 'wyklo:alert-device'
const rule = { id: crypto.randomUUID(), s: 'SOL', target: 123, above: true, waiting: false }
const sale = { ...rule, id: crypto.randomUUID(), amount: '9007199254740993' }
const sync = { revision: 1, events: [], ready: [], expiresAt: Date.now() + 60000, checkedAt: 0 }
const endpoint = 'https://push.example/device'
const keys = { p256dh: 'fixture', auth: 'fixture' }

function browser(t) {
  const value = new Uint8Array(65).fill(4)
  const meta = { content: Buffer.from(value).toString('base64url') }
  const storage = new Map()
  const sub = {
    options: { applicationServerKey: value.buffer },
    toJSON: () => ({ endpoint, keys, private: 'never send' }),
    unsubscribe: t.mock.fn(async () => true),
  }
  const manager = {
    subscribe: t.mock.fn(async () => sub),
    getSubscription: t.mock.fn(async () => sub),
  }
  const registration = { active: { scriptURL }, pushManager: manager }
  const worker = {
    register: t.mock.fn(async () => registration),
    ready: Promise.resolve(registration),
    getRegistration: async () => registration,
    addEventListener: t.mock.fn(),
  }
  const requestPermission = t.mock.fn(async () => (Notification.permission = 'granted'))
  Object.assign(globalThis, {
    location: { origin },
    isSecureContext: true,
    document: { querySelector: () => meta },
    window: { setTimeout },
    Notification: { permission: 'default', requestPermission },
    PushManager: class {},
  })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (name) => storage.get(name) ?? null,
      setItem: (name, v) => storage.set(name, v),
      removeItem: (name) => storage.delete(name),
    },
  })
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { serviceWorker: worker, userActivation: { isActive: true } },
  })
  const send = t.mock.method(globalThis, 'fetch', async (_, { body }) =>
    Response.json(JSON.parse(body).op === 'remove' ? { ok: true } : sync),
  )
  return { value, meta, manager, worker, sub, storage, send, requestPermission }
}

test('no prompt or sale data leaves the browser without an explicit supported opt-in', async (t) => {
  const { send, storage, meta, requestPermission, worker } = browser(t)
  assert.equal(pushSupport(), '')
  await assert.rejects(syncPush(1, [sale]), PushReset)
  Notification.permission = 'granted'
  await assert.rejects(syncPush(1, [sale]), PushReset)
  Notification.permission = 'default'
  navigator.userActivation.isActive = false
  await assert.rejects(enablePush(), /Tap/)
  navigator.userActivation.isActive = true
  Notification.permission = 'denied'
  await assert.rejects(enablePush(), /settings/)
  globalThis.Notification = undefined
  await assert.rejects(enablePush(), /browser/)
  for (const content of ['', 'invalid', 'A'.repeat(87)]) {
    meta.content = content
    await assert.rejects(enablePush(), /server/)
  }
  assert.equal(requestPermission.mock.callCount(), 0)
  assert.equal(worker.register.mock.callCount(), 0)
  assert.equal(send.mock.callCount(), 0)
  assert.equal(storage.size, 0)
})

test('denial, blocked storage and failed registration do not enable push', async (t) => {
  const { requestPermission, worker, storage, send } = browser(t)
  requestPermission.mock.mockImplementationOnce(async () => 'denied')
  await assert.rejects(enablePush(), /settings/)
  const save = localStorage.setItem
  localStorage.setItem = () => {}
  await assert.rejects(enablePush(), /storage/)
  assert.equal(worker.register.mock.callCount(), 0)
  localStorage.setItem = save
  worker.register.mock.mockImplementationOnce(async () => {
    throw Error(endpoint)
  })
  await assert.rejects(enablePush(), /Could not register/)
  assert.equal(storage.size, 0)
  assert.equal(send.mock.callCount(), 0)
})

test('opt-in persists 32 random bytes and sends an exact, isolated snapshot only to this origin', async (t) => {
  const { send, manager, worker, storage, requestPermission, value } = browser(t)
  const enabling = enablePush()
  assert.equal(requestPermission.mock.callCount(), 1)
  await enabling
  const token = storage.get(key)
  assert.equal(Buffer.from(token, 'base64url').byteLength, 32)
  assert.equal(Buffer.from(token, 'base64url').toString('base64url'), token)
  assert.equal(worker.register.mock.calls[0].arguments[0], '/alert-worker.js')
  assert.deepEqual(manager.subscribe.mock.calls[0].arguments[0], {
    applicationServerKey: value,
    userVisibleOnly: true,
  })
  assert.equal(send.mock.callCount(), 0)
  await assert.rejects(syncPush(1, [{ ...sale, dollars: 99 }]), /Check/)
  await assert.rejects(syncPush(1, [rule, rule]), /Check/)
  await assert.rejects(
    syncPush(
      1,
      [1, 2, 3, 4].map((n) => ({ ...rule, id: crypto.randomUUID(), amount: String(n) })),
    ),
    /Check/,
  )
  assert.equal(send.mock.callCount(), 0)
  const rules = [rule, sale]
  const request = syncPush(1, rules)
  rules.push({ wallet: 'private' })
  assert.deepEqual(await request, sync)
  const [path, config] = send.mock.calls[0].arguments
  assert.equal(path, '/api/alerts')
  assert.equal(config.headers.Authorization, 'Bearer ' + token)
  assert.equal(config.mode, 'same-origin')
  assert.equal(config.referrerPolicy, 'origin')
  assert.equal(config.credentials, 'omit')
  assert.equal(config.redirect, 'error')
  assert.equal(config.cache, 'no-store')
  assert.deepEqual(JSON.parse(config.body), {
    op: 'sync',
    revision: 1,
    rules: [rule, sale],
    subscription: { endpoint, keys },
  })
})

test('sync distinguishes conflicts and revoked subscriptions, rejects stale or malformed receipts', async (t) => {
  const { send, manager, requestPermission, sub } = browser(t)
  await enablePush()
  for (const [status, error] of [
    [409, PushConflict],
    [410, PushReset],
    [429, /Too many/],
    [503, /Could not/],
  ]) {
    send.mock.mockImplementationOnce(async () => new Response(endpoint, { status }))
    await assert.rejects(syncPush(1, [rule]), error)
  }
  send.mock.mockImplementationOnce(async () =>
    Response.json({ ...sync, events: [{ id: rule.id, at: 1, value: -1 }] }),
  )
  await assert.rejects(syncPush(1, [rule]), /Could not/)
  await assert.rejects(syncPush(2, [rule]), /Could not/)
  const count = send.mock.callCount()
  manager.getSubscription.mock.mockImplementationOnce(async () => null)
  await assert.rejects(syncPush(1, [sale]), PushReset)
  sub.options.applicationServerKey = new ArrayBuffer(65)
  await assert.rejects(syncPush(1, [sale]), PushReset)
  Notification.permission = 'denied'
  await assert.rejects(syncPush(1, [sale]), PushReset)
  assert.equal(requestPermission.mock.callCount(), 1)
  assert.equal(send.mock.callCount(), count)
})

test('offline opt-out revokes browser push, retries remote deletion, then rotates the credential', async (t) => {
  const { send, storage, sub, meta } = browser(t)
  await enablePush()
  const token = storage.get(key)
  const publicKey = meta.content
  Notification.permission = 'denied'
  meta.content = ''
  send.mock.mockImplementationOnce(async () => {
    throw Error(endpoint)
  })
  await assert.rejects(disablePush(), /confirm removal/)
  assert.equal(storage.get(key), token)
  assert.equal(sub.unsubscribe.mock.callCount(), 1)
  send.mock.mockImplementationOnce(async () => new Response(null, { status: 410 }))
  await disablePush()
  assert.equal(storage.has(key), false)
  for (const {
    arguments: [, config],
  } of send.mock.calls) {
    assert.deepEqual(JSON.parse(config.body), { op: 'remove' })
    assert.equal(config.headers.Authorization, 'Bearer ' + token)
  }
  meta.content = publicKey
  Notification.permission = 'granted'
  await assert.rejects(syncPush(1, [sale]), PushReset)
  await enablePush()
  assert.notEqual(storage.get(key), token)
})

test('sync cannot send an old device snapshot after token rotation or expose push errors', async (t) => {
  const { send, storage, manager, sub } = browser(t)
  await enablePush()
  const token = storage.get(key)
  manager.getSubscription.mock.mockImplementationOnce(async () => ({
    ...sub,
    toJSON() {
      throw Error(endpoint + token)
    },
  }))
  await assert.rejects(syncPush(1, [sale]), {
    message: 'Could not check browser notifications. Try again.',
  })
  manager.getSubscription.mock.mockImplementationOnce(async () => ({ ...sub, expirationTime: 1 }))
  await assert.rejects(syncPush(1, [sale]), PushReset)
  const stale = syncPush(1, [sale])
  storage.delete(key)
  await assert.rejects(stale, PushConflict)
  assert.equal(send.mock.callCount(), 0)
})

test('only the Wyklo notification worker can request an in-app sync', (t) => {
  const { worker } = browser(t)
  const callback = t.mock.fn()
  onPush(callback)
  const [type, receive] = worker.addEventListener.mock.calls[0].arguments
  assert.equal(type, 'message')
  const data = 'wyklo:alert-sync'
  receive({ data, source: null })
  receive({ data, source: { scriptURL: origin + '/other.js' } })
  receive({ data: { data }, source: { scriptURL } })
  receive({ data, source: { scriptURL } })
  assert.equal(callback.mock.callCount(), 1)
})
